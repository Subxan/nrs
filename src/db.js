import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const DB_PATH = process.env.DB_PATH || path.join(process.cwd(), 'data', 'hotel.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
/** The folder that holds the database; uploaded files go in its uploads/ subfolder. */
export const DATA_DIR = path.dirname(DB_PATH);

export const db = new DatabaseSync(DB_PATH);
// busy_timeout: when another process (a command-line script, the old version during a deploy) is writing,
// wait up to 5 seconds instead of failing at once.
db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

// All money is stored as integer cents (qəpik) to avoid rounding errors.
db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  id           INTEGER PRIMARY KEY,
  number       TEXT    NOT NULL UNIQUE,
  floor        INTEGER NOT NULL DEFAULT 1,
  type         TEXT    NOT NULL DEFAULT 'Standart',
  capacity     INTEGER NOT NULL DEFAULT 2,
  rate         INTEGER NOT NULL DEFAULT 0,
  housekeeping TEXT    NOT NULL DEFAULT 'clean' CHECK (housekeeping IN ('clean','dirty','out_of_order')),
  notes        TEXT    NOT NULL DEFAULT '',
  map_row      INTEGER,
  map_col      INTEGER,
  map_span     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS reservations (
  id             INTEGER PRIMARY KEY,
  room_id        INTEGER NOT NULL REFERENCES rooms(id),
  guest_name     TEXT    NOT NULL,
  phone          TEXT    NOT NULL DEFAULT '',
  email          TEXT    NOT NULL DEFAULT '',
  id_document    TEXT    NOT NULL DEFAULT '',
  adults         INTEGER NOT NULL DEFAULT 1,
  children       INTEGER NOT NULL DEFAULT 0,
  check_in       TEXT    NOT NULL,
  check_out      TEXT    NOT NULL,
  rate           INTEGER NOT NULL DEFAULT 0,
  status         TEXT    NOT NULL DEFAULT 'booked'
                 CHECK (status IN ('booked','checked_in','checked_out','cancelled','no_show')),
  notes          TEXT    NOT NULL DEFAULT '',
  checked_in_at  TEXT,
  checked_out_at TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  CHECK (check_out > check_in)
);
CREATE INDEX IF NOT EXISTS idx_res_room_dates ON reservations(room_id, check_in, check_out);
CREATE INDEX IF NOT EXISTS idx_res_status ON reservations(status);

CREATE TABLE IF NOT EXISTS transactions (
  id             INTEGER PRIMARY KEY,
  reservation_id INTEGER REFERENCES reservations(id),
  type           TEXT    NOT NULL CHECK (type IN ('charge','payment','refund','income','expense')),
  category       TEXT    NOT NULL DEFAULT '',
  description    TEXT    NOT NULL DEFAULT '',
  amount         INTEGER NOT NULL CHECK (amount > 0),
  method         TEXT    NOT NULL DEFAULT '',
  date           TEXT    NOT NULL,
  is_room_charge INTEGER NOT NULL DEFAULT 0,
  voided         INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_tx_res ON transactions(reservation_id);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
`);

// Databases created before the floor-plan layout existed get the new columns.
const roomCols = db.prepare('PRAGMA table_info(rooms)').all().map((c) => c.name);
if (!roomCols.includes('map_row')) {
  db.exec(`ALTER TABLE rooms ADD COLUMN map_row INTEGER;
           ALTER TABLE rooms ADD COLUMN map_col INTEGER;
           ALTER TABLE rooms ADD COLUMN map_span INTEGER NOT NULL DEFAULT 1;`);
}

// An extra hour costs 10 ₼. A blank price saved before this default existed is set to it once.
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'hour_rate_10'").get()) {
  tx(() => {
    db.exec("DELETE FROM settings WHERE key = 'hour_rate' AND value = ''");
    db.exec("INSERT INTO settings(key, value) VALUES ('hour_rate_10', '1')");
  });
}

// A nightly guest staying on by the hour: until when ("YYYY-MM-DD HH:MM"); empty = the usual check-out time.
if (!db.prepare('PRAGMA table_info(reservations)').all().some((c) => c.name === 'late_until')) {
  db.exec(`ALTER TABLE reservations ADD COLUMN late_until TEXT NOT NULL DEFAULT ''`);
}

// Where a booking came from (walk-in, phone, Booking.com…), for reports.
if (!db.prepare('PRAGMA table_info(reservations)').all().some((c) => c.name === 'source')) {
  db.exec(`ALTER TABLE reservations ADD COLUMN source TEXT NOT NULL DEFAULT ''`);
}

// Who wrote and who voided each money entry. Names are stored as text so they survive deleting the account.
const txCols = db.prepare('PRAGMA table_info(transactions)').all().map((c) => c.name);
if (!txCols.includes('created_by')) {
  db.exec(`ALTER TABLE transactions ADD COLUMN created_by TEXT NOT NULL DEFAULT '';
           ALTER TABLE transactions ADD COLUMN voided_by TEXT;
           ALTER TABLE transactions ADD COLUMN voided_at TEXT;`);
}

// hour_rate: price of one extra hour, in qəpik (10 ₼). checkout_time: when a nightly booking's last day ends.
const DEFAULT_SETTINGS = { hotel_name: 'NRS Hotel', currency: 'AZN', hour_rate: '1000', checkout_time: '12:00',
  desk_discount_max: '50' }; // how many percent below the price reception may go without a manager (rooms and restaurant)

// The name the program came with before the hotel's own.
db.exec("DELETE FROM settings WHERE key = 'hotel_name' AND value = 'Otelim'");

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const s = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (!r.key.startsWith('last_id_')) s[r.key] = r.value;
  return s;
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

/** An id nobody had before: SQLite gives a deleted row's number out again, and old papers would point at somebody new. */
export function freshId(table) {
  const key = `last_id_${table}`;
  const last = Number(db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || 0);
  const id = Math.max(last, db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${table}`).get().n) + 1;
  setSetting(key, id);
  return id;
}

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// First run: create the hotel's room layout (edit types/rates later in Settings).
if (db.prepare('SELECT COUNT(*) AS n FROM rooms').get().n === 0) {
  const numbers = [
    ...range(101, 106),
    ...range(201, 208), ...range(211, 216),
    ...range(301, 313),
  ];
  const insert = db.prepare('INSERT INTO rooms(number, floor, type, capacity, rate) VALUES (?, ?, ?, ?, ?)');
  tx(() => {
    for (const n of numbers) insert.run(String(n), Math.floor(n / 100), 'Standart', 2, 3000);
  });
}

// The first version seeded every room at 50.00; the hotel's real price is 30.00. Rooms still all at the
// untouched seed price are moved to 30.00 once. Prices anyone has changed are left alone.
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'rate_30'").get()) {
  tx(() => {
    const r = db.prepare('SELECT COUNT(*) AS n, SUM(rate = 5000) AS seed FROM rooms').get();
    if (r.n > 0 && r.n === r.seed) db.exec('UPDATE rooms SET rate = 3000');
    db.exec("INSERT INTO settings(key, value) VALUES ('rate_30', '1')");
  });
}

// Rooms 311–313 (connecting rooms) cost 60.00. Set once, only where nobody has changed the price yet.
// Their type stays "Standart": the hotel doesn't want "Connector" shown. An early version of this step set
// it, so that is undone once too.
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'rate_connector_60'").get()) {
  tx(() => {
    db.exec(`UPDATE rooms SET rate = 6000 WHERE number IN ('311', '312', '313') AND rate = 3000`);
    db.exec("INSERT INTO settings(key, value) VALUES ('rate_connector_60', '1')");
  });
}
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'connector_type_off'").get()) {
  tx(() => {
    db.exec(`UPDATE rooms SET type = 'Standart' WHERE type = 'Connector'`);
    db.exec("INSERT INTO settings(key, value) VALUES ('connector_type_off', '1')");
  });
}

// Position of each room on the floor plan (row within its floor, column 1–8, width in cells),
// copied from the hotel's paper/Excel map.
const DEFAULT_LAYOUT = {
  ...Object.fromEntries(range(101, 106).map((n) => [n, [1, n - 100, 1]])),
  ...Object.fromEntries(range(201, 208).map((n) => [n, [1, n - 200, 1]])),
  ...Object.fromEntries(range(211, 216).map((n) => [n, [2, n - 208, 1]])),
  ...Object.fromEntries(range(301, 308).map((n) => [n, [1, n - 300, 1]])),
  309: [2, 1, 1],
  310: [2, 2, 1],
  311: [2, 3, 2],
  312: [2, 5, 2],
  313: [2, 7, 2],
};

if (db.prepare('SELECT COUNT(*) AS n FROM rooms WHERE map_row IS NOT NULL').get().n === 0) {
  const update = db.prepare('UPDATE rooms SET map_row = ?, map_col = ?, map_span = ? WHERE number = ?');
  tx(() => {
    for (const [number, [row, col, span]] of Object.entries(DEFAULT_LAYOUT)) update.run(row, col, span, number);
  });
}

// One-time switch of the built-in English labels already stored in the database to Azerbaijani.
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'lang_az'").get()) {
  tx(() => db.exec(`
    UPDATE rooms SET type = 'Standart' WHERE type = 'Standard';
    UPDATE transactions SET category = 'Otaq' WHERE category = 'Room';
    UPDATE transactions SET category = 'Beh' WHERE category = 'Deposit';
    UPDATE transactions SET description = 'Beh' WHERE description = 'Deposit';
    UPDATE transactions SET category = 'Yekun ödəniş' WHERE category = 'Settlement';
    UPDATE transactions SET category = 'Ödəniş' WHERE category = 'Payment';
    UPDATE transactions SET category = 'Geri qaytarma' WHERE category = 'Refund';
    UPDATE transactions SET description = 'Çıxışda ödəniş' WHERE description = 'Payment at check-out';
    UPDATE transactions SET description = REPLACE(REPLACE(REPLACE(description, 'Room ', 'Otaq '), ' nights ', ' gecə '), ' night ', ' gecə ')
      WHERE is_room_charge = 1;
    UPDATE transactions SET description = substr(description, 1, length(description) - 3) || ',' || substr(description, -2)
      WHERE is_room_charge = 1 AND description GLOB '*.[0-9][0-9]';
    INSERT INTO settings(key, value) VALUES ('lang_az', '1');`));
}

// Rooms added without a type were called "Standard".
db.exec("UPDATE rooms SET type = 'Standart' WHERE type = 'Standard'");

function range(a, b) {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}
