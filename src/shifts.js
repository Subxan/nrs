// The shift sheet: what the hotel used to keep in Excel, one sheet per 24-hour shift (08:00 → 08:00).
// - 12-hour stays (walk-in guests, paid at the desk, the same room sold several times a day)
// - restaurant sales (on a guest's row or on their own), daily expenses and wages
// - opening and counted cash, and the totals at the bottom of the sheet
// Money is kept in the shared `transactions` table, so the Maliyyə reports include it:
//   room payments  = income / 'Otaq'      (stay_id set)
//   restaurant     = income / 'Restoran'  (stay_id set when it goes on a guest's row)
//   wages          = expense / 'Əmək haqqı' (staff_id set when paid to someone on the staff list)
import { disconnectPhoneOf } from './phone.js';
import { readinessAlerts, readinessText } from './readiness.js';
import { db, tx, getSettings } from './db.js';
import { HttpError, nowStamp, writtenAt, phoneNo, finNo, str, int, cents, oneOf, date } from './util.js';
import { can } from './auth.js';
import { initGuests, resolveGuest, assertNotBlacklisted, assertNotAlike, autoRegular, correctGuest, setFin, guestSummary } from './guests.js';
import { filesOfGuest, isReception } from './files.js';

db.exec(`
CREATE TABLE IF NOT EXISTS shifts (
  id           INTEGER PRIMARY KEY,
  opened_at    TEXT    NOT NULL,
  opened_by    TEXT    NOT NULL DEFAULT '',
  opening_cash INTEGER NOT NULL DEFAULT 0,
  closed_at    TEXT,
  closed_by    TEXT,
  counted_cash INTEGER,
  notes        TEXT    NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS stays (
  id         INTEGER PRIMARY KEY,
  shift_id   INTEGER REFERENCES shifts(id),
  room_id    INTEGER NOT NULL REFERENCES rooms(id),
  guest_name TEXT    NOT NULL,
  phone      TEXT    NOT NULL DEFAULT '',
  regular    INTEGER NOT NULL DEFAULT 0,
  persons    INTEGER NOT NULL DEFAULT 1,
  started_at TEXT    NOT NULL,
  due_at     TEXT    NOT NULL,
  ended_at   TEXT,
  price      INTEGER NOT NULL DEFAULT 0,
  status     TEXT    NOT NULL DEFAULT 'in' CHECK (status IN ('in','out','void')),
  notes      TEXT    NOT NULL DEFAULT '',
  created_by TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_stays_room ON stays(room_id, status);
CREATE INDEX IF NOT EXISTS idx_stays_shift ON stays(shift_id);
CREATE TABLE IF NOT EXISTS staff (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  role       TEXT    NOT NULL DEFAULT '',
  daily_wage INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1
);
`);
const txCols = db.prepare('PRAGMA table_info(transactions)').all().map((c) => c.name);
if (!txCols.includes('shift_id')) {
  db.exec(`ALTER TABLE transactions ADD COLUMN shift_id INTEGER REFERENCES shifts(id);
           ALTER TABLE transactions ADD COLUMN stay_id INTEGER REFERENCES stays(id);
           ALTER TABLE transactions ADD COLUMN staff_id INTEGER REFERENCES staff(id);
           CREATE INDEX IF NOT EXISTS idx_tx_shift ON transactions(shift_id);
           CREATE INDEX IF NOT EXISTS idx_tx_stay ON transactions(stay_id);`);
}
// A restaurant order may be paid at check-out: it is written on the stay as a 'charge' (no money yet), and the money
// that settles it later is an 'income' with settles = 1, in the shift that took it.
// Money taken on the restaurant's sales screen belongs to its bill (src/pos.js).
if (!txCols.includes('check_id')) db.exec('ALTER TABLE transactions ADD COLUMN check_id INTEGER; CREATE INDEX IF NOT EXISTS idx_tx_check ON transactions(check_id)');
if (!txCols.includes('settles')) db.exec('ALTER TABLE transactions ADD COLUMN settles INTEGER NOT NULL DEFAULT 0');
// What should have been in the drawer when it was counted. The difference stays what it was that day; an entry
// corrected afterwards shows beside it (later_change).
const shiftCols = db.prepare('PRAGMA table_info(shifts)').all().map((c) => c.name);
if (!shiftCols.includes('closed_expected')) db.exec('ALTER TABLE shifts ADD COLUMN closed_expected INTEGER');
db.exec(`
-- Cash that left the drawer without being spent (given to the owner) or was put into it (change): not income, not an expense.
CREATE TABLE IF NOT EXISTS cash_moves (
  id INTEGER PRIMARY KEY, shift_id INTEGER NOT NULL REFERENCES shifts(id), kind TEXT NOT NULL CHECK (kind IN ('out','in')),
  amount INTEGER NOT NULL CHECK (amount > 0), note TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, by TEXT NOT NULL DEFAULT '',
  voided INTEGER NOT NULL DEFAULT 0, voided_at TEXT, voided_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_cash_moves ON cash_moves(shift_id);
CREATE TABLE IF NOT EXISTS shift_changes (
  id INTEGER PRIMARY KEY, shift_id INTEGER NOT NULL REFERENCES shifts(id), at TEXT NOT NULL, by TEXT NOT NULL DEFAULT '',
  old_value INTEGER, new_value INTEGER, reason TEXT NOT NULL DEFAULT ''
);`);
// What the stay would cost at the hotel's prices (the room, and the added hours): a sale below it shows in the report.
if (!db.prepare('PRAGMA table_info(stays)').all().some((c) => c.name === 'full_price')) db.exec('ALTER TABLE stays ADD COLUMN full_price INTEGER NOT NULL DEFAULT 0');
initGuests();

// Who changed what on a 12-hour stay (price, name, time…), like reservation_changes.
db.exec(`CREATE TABLE IF NOT EXISTS stay_changes (
  id        INTEGER PRIMARY KEY,
  stay_id   INTEGER NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  at        TEXT    NOT NULL,
  by        TEXT    NOT NULL DEFAULT '',
  field     TEXT    NOT NULL,
  old_value TEXT    NOT NULL DEFAULT '',
  new_value TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_stay_changes ON stay_changes(stay_id);`);
const logStayChange = (stayId, by, field, from, to) =>
  db.prepare('INSERT INTO stay_changes(stay_id, at, by, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)')
    .run(stayId, nowStamp(), by, field, String(from ?? ''), String(to ?? ''));
function logStayChanges(before, after, by) {
  for (const f of ['price', 'due_at', 'guest_name', 'phone', 'persons', 'notes']) {
    if (String(before[f] ?? '') === String(after[f] ?? '')) continue;
    logStayChange(after.id, by, f, before[f], after[f]);
  }
}

export const WAGE = 'Əmək haqqı';
export const ROOM = 'Otaq';
export const RESTAURANT = 'Restoran';
const METHODS = ['cash', 'card', 'transfer'];

// ---- time stamps are local "YYYY-MM-DD HH:MM" strings, like the rest of the app
const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
export function addHours(stamp, h) {
  const d = new Date(stamp.replace(' ', 'T') + ':00Z');
  d.setUTCMinutes(d.getUTCMinutes() + Math.round(h * 60));
  return d.toISOString().slice(0, 16).replace('T', ' ');
}
function stampInput(v, name) {
  const s = str(v, 20).replace('T', ' ').slice(0, 16);
  if (!STAMP.test(s) || isNaN(Date.parse(s.replace(' ', 'T') + ':00Z'))) throw new HttpError(400, `${name} düzgün vaxt olmalıdır`);
  return s;
}
export const stayHours = () => Math.max(1, Math.min(72, Number(getSettings().stay_hours) || 12));
/** Blind count: reception counts the drawer without being told what should be in it (on unless turned off). */
export const blindCount = () => getSettings().blind_count !== '0';
/**
 * Price of one extra hour. Set in Settings; if not set, the room's rate spread over the stay length,
 * rounded up to 50 qəpik (30 ₼ / 12 saat → 2,50 ₼).
 */
export function hourRate(roomRate) {
  const set = Number(getSettings().hour_rate); // 10 ₼ unless changed in Settings
  if (set > 0) return set;
  return Math.ceil(roomRate / stayHours() / 50) * 50;
}

// ---- shifts
export const openShift = () => db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1').get() || null;
export const currentShiftId = () => openShift()?.id ?? null;

/**
 * One drawer, one person: money goes only into the shift of whoever opened it. Finance (owner, manager,
 * accountant) and the no-accounts mode are not limited. Anyone else must take the shift over first.
 */
const sameName = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
export const privileged = (user) => !user || can(user, 'finance');
export function ownsShift(user, shift = openShift()) {
  return !shift || privileged(user) || (!!shift.opened_by && sameName(shift.opened_by, user.username));
}
export function assertOnDuty(user) {
  const s = openShift();
  // Money taken with no open shift would be on nobody's sheet. (Finance may: it shows on the Maliyyə page.)
  if (!s && !privileged(user)) throw new HttpError(409, 'Növbə açılmayıb. Pul yazmaq üçün əvvəlcə növbəni açın.', 'no_shift');
  if (!ownsShift(user, s)) {
    throw new HttpError(403, `Hazırda növbə ${s.opened_by || 'başqa işçi'}-dədir. Pul yazmaq üçün əvvəlcə növbəni təhvil alın.`, 'not_on_duty');
  }
}
/** Shifts a person may look at: their own (opened or closed by them); finance sees all. */
const mayView = (user, shift) => privileged(user) || sameName(shift.opened_by, user.username) || sameName(shift.closed_by, user.username);

export function requireOpenShift(user) {
  const s = openShift();
  if (!s) throw new HttpError(409, 'Növbə açılmayıb. Əvvəlcə növbəni açın.', 'no_shift');
  if (user !== undefined) assertOnDuty(user);
  return s;
}

function shiftById(id) {
  const s = db.prepare('SELECT * FROM shifts WHERE id = ?').get(id);
  if (!s) throw new HttpError(404, 'Növbə tapılmadı');
  return s;
}

const lastCounted = () =>
  db.prepare('SELECT counted_cash FROM shifts WHERE closed_at IS NOT NULL ORDER BY id DESC LIMIT 1').get()?.counted_cash ?? 0;

function stayById(id) {
  const s = db.prepare('SELECT * FROM stays WHERE id = ?').get(id);
  if (!s) throw new HttpError(404, 'Qalma tapılmadı');
  return s;
}

/** Who is in the room right now: an open 12-hour stay or a checked-in reservation. */
export function roomOccupant(roomId, excludeStayId = 0) {
  const stay = db.prepare(`SELECT guest_name FROM stays WHERE room_id = ? AND status = 'in' AND id != ?`).get(roomId, excludeStayId);
  if (stay) return stay.guest_name;
  return db.prepare(`SELECT guest_name FROM reservations WHERE room_id = ? AND status = 'checked_in'`).get(roomId)?.guest_name || null;
}

/** What stay s owes for restaurant orders left to be paid at check-out, and for everything (room and restaurant). */
const RES_DUE = `COALESCE((SELECT SUM(CASE WHEN t.type = 'charge' THEN t.amount WHEN t.settles = 1 THEN -t.amount ELSE 0 END)
  FROM transactions t WHERE t.stay_id = s.id AND t.voided = 0 AND t.category = 'Restoran'), 0)`;
const DUE = `(s.price - COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.stay_id = s.id AND t.voided = 0
  AND t.type = 'income' AND t.category = 'Otaq'), 0) + ${RES_DUE})`;
const owed = (stayId) => {
  const { due, res_due, status } = db.prepare(`SELECT ${DUE} AS due, ${RES_DUE} AS res_due, s.status FROM stays s WHERE s.id = ?`).get(stayId);
  return status === 'void' ? { due: 0, res_due: 0 } : { due, res_due };
};

// The price reception may go down to; below it a manager decides.
export const deskLimit = () => Math.min(100, Math.max(0, Number(getSettings().desk_discount_max)));
export function assertPrice(user, price, full, what = 'Qiymət') {
  if (can(user, 'finance') || price >= Math.floor((full * (100 - deskLimit())) / 100)) return;
  throw new HttpError(403, `${what} tarifdən (${(full / 100).toFixed(2).replace('.', ',')}) çox aşağıdır. Resepşn ən çox ${deskLimit()}% güzəşt edə bilər, artığını rəhbər yazmalıdır.`, 'price_low');
}

/** Guests of 12-hour stays who left owing something, the latest first. */
export const stayDebts = (guestId = 0) => db.prepare(`
  WITH t AS (SELECT stay_id, SUM(CASE WHEN type = 'charge' THEN amount WHEN type = 'income' AND (category = 'Otaq' OR settles = 1) THEN -amount ELSE 0 END) AS n
             FROM transactions WHERE stay_id IS NOT NULL AND voided = 0 GROUP BY stay_id)
  SELECT s.id, s.guest_id, s.guest_name, r.number AS room_number, s.started_at, s.ended_at, s.ended_by, s.price + COALESCE(t.n, 0) AS due
  FROM stays s JOIN rooms r ON r.id = s.room_id LEFT JOIN t ON t.stay_id = s.id
  WHERE s.status = 'out' AND s.price + COALESCE(t.n, 0) > 0 ${guestId ? 'AND s.guest_id = ?' : ''}
  ORDER BY s.ended_at DESC LIMIT 200`).all(...(guestId ? [guestId] : []));

/** Has the money for this unpaid restaurant order (a charge on a stay) been taken already? Then it can't simply be removed. */
export function orderPaid(t) {
  if (t.type !== 'charge' || !t.stay_id) return false;
  return owed(t.stay_id).res_due < t.amount;
}

/** Open 12-hour stays, newest first (for the map, the front desk and conflict checks). */
export const activeStays = () =>
  db.prepare(`SELECT s.*, r.number AS room_number, r.rate AS room_rate, ${DUE} AS due, ${RES_DUE} AS res_due
              FROM stays s JOIN rooms r ON r.id = s.room_id
              WHERE s.status = 'in' ORDER BY s.started_at`).all();

/** The group of a staff account ("Resepşn"), to show who is on duty; '' if unknown. */
const groupOf = (username) => (username
  ? db.prepare(`SELECT g.name FROM users u JOIN user_groups g ON g.id = u.group_id WHERE u.username = ? COLLATE NOCASE`).get(username)?.name || ''
  : '');

/**
 * A shift's totals, like the bottom of the Excel sheet. rows: its live (not voided) entries, one by one or
 * already added up by type, category and method — the sheet and the lists of shifts use the same arithmetic.
 */
function summarize(shift, rows, stayCount, moved = { out: 0, in: 0 }) {
  const sum = (list) => list.reduce((a, t) => a + t.amount, 0);
  // 'other': entries from before the methods were three.
  const byMethod = (list) => ({ ...Object.fromEntries(METHODS.map((m) => [m, sum(list.filter((t) => t.method === m))])),
    other: sum(list.filter((t) => !METHODS.includes(t.method))) });
  const of = (type, test = () => true) => rows.filter((t) => t.type === type && test(t.category));
  const roomTx = of('income', (c) => c === ROOM);
  const resTx = of('income', (c) => c === RESTAURANT);
  const otherTx = of('income', (c) => c !== ROOM && c !== RESTAURANT);
  const payTx = of('payment');
  const refundTx = of('refund');
  const expTx = of('expense', (c) => c !== WAGE);
  const wageTx = of('expense', (c) => c === WAGE);
  const ins = [...roomTx, ...resTx, ...otherTx, ...payTx];
  const income = sum(ins) - sum(refundTx);
  const inBy = byMethod(ins);
  const outBy = byMethod([...expTx, ...wageTx, ...refundTx]);
  const expected_cash = shift.opening_cash + inBy.cash - outBy.cash + moved.in - moved.out;
  const atClosing = shift.closed_expected ?? expected_cash;
  // Handover: what this shift started with against what the previous shift counted.
  const prev = db.prepare('SELECT counted_cash FROM shifts WHERE id < ? AND closed_at IS NOT NULL ORDER BY id DESC LIMIT 1').get(shift.id);
  return {
    room: sum(roomTx), room_by: byMethod(roomTx),
    restaurant: sum(resTx), restaurant_by: byMethod(resTx),
    other_income: sum(otherTx),
    reservations: sum(payTx) - sum(refundTx),
    income,
    expenses: sum(expTx),
    wages: sum(wageTx),
    net: income - sum(expTx) - sum(wageTx),
    in_by: inBy, out_by: outBy,
    opening_cash: shift.opening_cash,
    expected_cash,
    counted_cash: shift.counted_cash,
    taken_out: moved.out, put_in: moved.in,
    difference: shift.counted_cash == null ? null : shift.counted_cash - atClosing,
    closed_expected: atClosing,
    later_change: shift.counted_cash == null ? 0 : expected_cash - atClosing, // corrected after the drawer was counted
    stays: stayCount,
    handover_diff: prev && prev.counted_cash != null ? shift.opening_cash - prev.counted_cash : null,
  };
}

/** The totals of many shifts at once (lists, reports): added up by the database, not sheet by sheet. */
function summaries(shifts) {
  if (!shifts.length) return new Map();
  const ids = shifts.map((s) => s.id);
  const range = [Math.min(...ids), Math.max(...ids)];
  const rows = new Map();
  for (const r of db.prepare(`SELECT shift_id, type, category, method, SUM(amount) AS amount FROM transactions
      WHERE shift_id BETWEEN ? AND ? AND voided = 0 GROUP BY shift_id, type, category, method`).all(...range)) {
    if (!rows.has(r.shift_id)) rows.set(r.shift_id, []);
    rows.get(r.shift_id).push(r);
  }
  const stays = new Map(db.prepare(`SELECT shift_id, COUNT(*) AS n FROM stays WHERE shift_id BETWEEN ? AND ? AND status != 'void' GROUP BY shift_id`)
    .all(...range).map((r) => [r.shift_id, r.n]));
  const moved = new Map();
  for (const m of db.prepare('SELECT shift_id, kind, SUM(amount) AS n FROM cash_moves WHERE voided = 0 AND shift_id BETWEEN ? AND ? GROUP BY shift_id, kind').all(...range)) {
    moved.set(m.shift_id, { out: 0, in: 0, ...moved.get(m.shift_id), [m.kind]: m.n });
  }
  return new Map(shifts.map((s) => [s.id, summarize(s, rows.get(s.id) || [], stays.get(s.id) || 0, moved.get(s.id))]));
}
// Shifts closed before the figure was kept: as it stands now.
{
  const old = db.prepare('SELECT * FROM shifts WHERE closed_at IS NOT NULL AND closed_expected IS NULL').all();
  const sums = summaries(old);
  tx(() => { for (const s of old) db.prepare('UPDATE shifts SET closed_expected = ? WHERE id = ?').run(sums.get(s.id).expected_cash, s.id); });
}

/** The latest thing written in a shift, and by whom — so the owner can see the desk is active. */
const lastActivity = (shiftId) => db.prepare(`SELECT created_at AS at, created_by AS by FROM transactions WHERE shift_id = ?
  UNION ALL SELECT created_at, created_by FROM stays WHERE shift_id = ? ORDER BY at DESC LIMIT 1`).get(shiftId, shiftId) || null;

// ---- the sheet: everything recorded in one shift, laid out like the Excel sheet
/** An order with no text of its own: "ad · otaq 101" is written for it (the name or room may have changed since). */
const plainOrder = (t) => / · otaq \S+$/.test(t.description);

function sheet(shiftId) {
  const shift = { ...shiftById(shiftId) };
  shift.opened_by_group = groupOf(shift.opened_by);
  shift.closed_by_group = groupOf(shift.closed_by);
  shift.last_activity = lastActivity(shiftId);
  const txs = db.prepare(`SELECT * FROM transactions WHERE shift_id = ? ORDER BY id`).all(shiftId);
  const live = txs.filter((t) => !t.voided);
  const sum = (list) => list.reduce((a, t) => a + t.amount, 0);

  // Stays started in this shift, plus earlier ones that were paid in it.
  const stays = db.prepare(`
    SELECT s.*, r.number AS room_number FROM stays s JOIN rooms r ON r.id = s.room_id
    WHERE s.shift_id = ? OR s.id IN (SELECT stay_id FROM transactions WHERE shift_id = ? AND stay_id IS NOT NULL)
    ORDER BY s.started_at, s.id`).all(shiftId, shiftId).map((s) => {
    const mine = live.filter((t) => t.stay_id === s.id);
    const by = (cat, m) => sum(mine.filter((t) => t.type === 'income' && t.category === cat && t.method === m));
    return {
      ...s,
      room_cash: by(ROOM, 'cash'), room_pos: by(ROOM, 'card'), room_transfer: by(ROOM, 'transfer'),
      res_cash: by(RESTAURANT, 'cash'), res_pos: by(RESTAURANT, 'card'), res_transfer: by(RESTAURANT, 'transfer'),
      total: sum(mine.filter((t) => t.type === 'income')),
      // What the guest ordered (each restaurant entry on their row), so the sheet shows more than a sum.
      orders: mine.filter((t) => t.category === RESTAURANT && !t.settles).map((t) => ({
        id: t.id, description: plainOrder(t) ? '' : t.description,
        amount: t.amount, method: t.method, created_at: t.created_at, created_by: t.created_by, on_account: t.type === 'charge',
      })),
      ...owed(s.id),
      earlier_shift: s.shift_id !== shiftId,
    };
  });

  const restaurant = txs.filter((t) => t.type === 'income' && t.category === RESTAURANT && !t.stay_id);
  const otherIncome = txs.filter((t) => t.type === 'income' && !t.stay_id && t.category !== RESTAURANT);
  const reservationMoney = txs.filter((t) => t.type === 'payment' || t.type === 'refund' || (t.type === 'charge' && !t.stay_id));
  const expenses = txs.filter((t) => t.type === 'expense' && t.category !== WAGE);
  const wages = txs.filter((t) => t.type === 'expense' && t.category === WAGE);

  const cash_moves = db.prepare('SELECT * FROM cash_moves WHERE shift_id = ? ORDER BY id').all(shiftId);
  const moved = (kind) => sum(cash_moves.filter((m) => m.kind === kind && !m.voided));
  const summary = summarize(shift, live, stays.filter((s) => !s.earlier_shift && s.status !== 'void').length, { out: moved('out'), in: moved('in') });
  const count_changes = db.prepare('SELECT at, by, old_value, new_value, reason FROM shift_changes WHERE shift_id = ? ORDER BY id').all(shiftId);
  return { cash_moves, count_changes, shift, stays, restaurant, other_income: otherIncome, reservation_money: reservationMoney, expenses, wages, summary };
}

// ---- staff (for paying daily wages from a list)

// ---- routes
export function registerShiftRoutes({ route, requirePerm, insertTx, roomById, who, forbidden, bookedGuests, assertNoOpenBill, openBills, daysSinceDownload }) {
  const canSee = (user) => can(user, 'shift') || can(user, 'checkinout') || can(user, 'finance');
  const money = (v, name) => cents(v, name, { def: 0 });

  // The open shift (with its sheet), or what the next one would start with.
  // With blind count on, while the shift is open only the finance permission sees what the drawer should
  // hold; reception counts first and sees the difference after closing.
  const forViewer = (data, user) => {
    if (!data.shift.closed_at && blindCount() && !can(user, 'finance')) {
      // Nor the totals the answer could be worked out from: they come after the count.
      const hide = (m) => m && { ...m, cash: null };
      const { in_by, out_by, room_by, restaurant_by } = data.summary;
      data.summary = { ...data.summary, expected_cash: null, difference: null, closed_expected: null, in_by: hide(in_by), out_by: hide(out_by), room_by: hide(room_by), restaurant_by: hide(restaurant_by),
        room: null, restaurant: null, other_income: null, reservations: null, income: null, expenses: null, wages: null, net: null };
      data.blind = true;
    }
    return data;
  };
  // Handover: the previous shift's note and who handed over, plus the guests still in the hotel.
  const handover = (beforeId) => {
    const prev = db.prepare(`SELECT id, closed_at, closed_by, counted_cash, notes FROM shifts
      WHERE closed_at IS NOT NULL ${beforeId ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT 1`).get(...(beforeId ? [beforeId] : [])) || null;
    return { previous: prev };
  };
  const extras = () => ({ stay_hours: stayHours(), blind_count: blindCount(), in_house: activeStays(),
    // Guests who came with a reservation are in the rooms too: the same list on the shift page.
    in_house_booked: bookedGuests().map((r) => ({ id: r.id, room_id: r.room_id, room_number: r.room_number, guest_name: r.guest_name,
      started_at: r.checked_in_at || `${r.check_in} 14:00`, due_at: r.late_until || `${r.check_out} ${getSettings().checkout_time || '12:00'}`, due: r.due })),
    debts: stayDebts() });

  route('GET', '/api/shift/current', 'any', ({ user }) => {
    if (!canSee(user)) throw forbidden();
    const s = openShift();
    if (s && !ownsShift(user, s)) {
      // Someone else's shift: who and since when, nothing of its money. They can take it over.
      const { shift } = sheet(s.id);
      return { open: true, mine: false, shift: { id: shift.id, opened_at: shift.opened_at, opened_by: shift.opened_by,
        opened_by_group: shift.opened_by_group }, ...extras() };
    }
    if (s) return { open: true, mine: true, ...forViewer(sheet(s.id), user), ...handover(s.id), ...extras() };
    // Blind count: the person taking over counts the drawer without being told what was handed over.
    const blind = blindCount() && !privileged(user);
    const h = handover(0);
    if (blind && h.previous) h.previous = { ...h.previous, counted_cash: null };
    return { open: false, suggested_opening_cash: blind ? null : lastCounted(), ...h, ...extras() };
  });

  // ---- the owner's dashboard: everything at a glance (finance permission)
  route('GET', '/api/dashboard', 'finance', ({ user }) => {
    const now = nowStamp();
    const day = now.slice(0, 10);
    const open = openShift();
    const cur = open ? sheet(open.id) : null;
    const stays = activeStays();

    // Rooms: occupied by a 12-hour stay or a checked-in reservation.
    const rooms = db.prepare(`SELECT id, number, type, housekeeping FROM rooms ORDER BY CAST(number AS INTEGER), number`).all();
    const resIn = db.prepare(`SELECT r.id, r.room_id, r.guest_name, r.check_out, r.late_until, rm.number AS room_number
      FROM reservations r JOIN rooms rm ON rm.id = r.room_id WHERE r.status = 'checked_in'`).all();
    const busy = new Set([...stays.map((x) => x.room_id), ...resIn.map((x) => x.room_id)]);
    const roomStats = {
      total: rooms.length, occupied: busy.size,
      free: rooms.filter((r) => !busy.has(r.id) && r.housekeeping === 'clean').length,
      dirty: rooms.filter((r) => r.housekeeping === 'dirty').length,
      out_of_order: rooms.filter((r) => r.housekeeping === 'out_of_order').length,
    };
    const roomState = rooms.map((r) => ({ number: r.number, state: busy.has(r.id) ? 'occupied' : r.housekeeping === 'clean' ? 'free' : r.housekeeping }));

    // Money, from the shared transactions table (all shifts and reservations).
    const flow = (from, to) => db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN type IN ('income','payment') THEN amount WHEN type = 'refund' THEN -amount ELSE 0 END), 0) AS income,
        COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expenses
      FROM transactions WHERE voided = 0 AND date >= ? AND date <= ?`).get(from, to);
    const back = (n) => { const d = new Date(day + 'T12:00'); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
    const todayFlow = flow(day, day);
    const monthFlow = flow(day.slice(0, 8) + '01', day);
    const week = Array.from({ length: 7 }, (_, i) => { const d = back(6 - i); return { date: d, ...flow(d, d) }; });

    // Reservations due today.
    const arrivals = db.prepare(`SELECT COUNT(*) AS n FROM reservations WHERE status = 'booked' AND check_in <= ?`).get(day).n;
    const departures = db.prepare(`SELECT COUNT(*) AS n FROM reservations WHERE status = 'checked_in' AND check_out <= ?`).get(day).n;

    // Recent shifts with their cash and handover gaps.
    const recentShifts = db.prepare('SELECT * FROM shifts WHERE closed_at IS NOT NULL ORDER BY id DESC LIMIT 6').all();
    const recentSums = summaries(recentShifts);
    const recent = recentShifts.map((shift) => {
      const { id } = shift;
      const m = recentSums.get(id);
      return { id, opened_at: shift.opened_at, opened_by: shift.opened_by, closed_at: shift.closed_at, closed_by: shift.closed_by,
        income: m.income, net: m.net, difference: m.difference, handover_diff: m.handover_diff };
    });

    // What needs attention.
    const alerts = [];
    const overdue = stays.filter((x) => x.due_at <= now);
    for (const x of overdue) alerts.push({ kind: 'overdue', level: 'bad', text: `Otaq ${x.room_number}: ${x.guest_name} — vaxtı ${x.due_at.slice(11)}-da bitib` });
    for (const x of stays.filter((x) => x.due > 0)) alerts.push({ kind: 'debt', level: 'warn', text: `Otaq ${x.room_number}: ${x.guest_name} — borc` , amount: x.due });
    const debts = stayDebts();
    if (debts.length) alerts.push({ kind: 'left_debt', level: 'warn', text: `${debts.length} qonaq borcla çıxıb`, amount: debts.reduce((a, x) => a + x.due, 0), href: '#/money' });
    for (const r of recent) {
      if (r.difference) alerts.push({ kind: 'cash', level: r.difference < 0 ? 'bad' : 'warn', text: `Növbə #${r.id} (${r.closed_by || 'naməlum'}): kassa fərqi`, amount: r.difference, href: `#/shift/${r.id}` });
      if (r.handover_diff) alerts.push({ kind: 'handover', level: 'warn', text: `Növbə #${r.id}: təhvil fərqi`, amount: r.handover_diff, href: `#/shift/${r.id}` });
    }
    if (cur && cur.shift.opened_at.slice(0, 10) < back(1)) alerts.push({ kind: 'long', level: 'warn', text: `Növbə #${cur.shift.id} 24 saatdan çoxdur açıqdır`, href: '#/shift' });
    if (!cur) alerts.push({ kind: 'noshift', level: 'warn', text: 'Hazırda açıq növbə yoxdur — pul yazıla bilməz', href: '#/shift' });
    const age = can(user, 'admin') ? daysSinceDownload() : 0;
    if (age === null || age > 7) alerts.push({ kind: 'backup', level: 'warn', text: age === null ? 'Bazanın nüsxəsi hələ heç vaxt yüklənməyib' : `Bazanın nüsxəsi ${age} gündür yüklənmir`, href: '#/settings' });
    // Today's guests whose room isn't ready (or is ready while they wait) come first.
    const ready = readinessAlerts(busy).map((x) => ({
      kind: `room_${x.level}`, level: x.level === 'arriving' ? 'warn' : x.level === 'ready' ? 'good' : 'bad', text: readinessText(x),
      href: x.level === 'ready' ? `#/reservations/${x.reservation_id}` : '#/housekeeping',
    }));
    alerts.unshift(...ready.filter((x) => x.level !== 'warn'));
    alerts.push(...ready.filter((x) => x.level === 'warn'));
    if (roomStats.dirty) alerts.push({ kind: 'dirty', level: 'info', text: `${roomStats.dirty} otaq təmizlənməlidir`, href: '#/housekeeping' });

    // Latest entries, with who made them.
    const activity = db.prepare(`SELECT t.id, t.type, t.category, t.description, t.amount, t.method, t.created_at, t.created_by, t.voided
      FROM transactions t ORDER BY t.id DESC LIMIT 10`).all();

    return {
      now,
      shift: cur ? { ...cur.shift, summary: cur.summary } : null,
      rooms: roomStats, room_state: roomState,
      guests: { stays: stays.length, reservations: resIn.length, arrivals, departures,
        soon: stays.filter((x) => x.due_at > now && x.due_at <= addHours(now, 1)).length, overdue: overdue.length },
      money: { today: todayFlow, month: monthFlow, week },
      recent_shifts: recent,
      alerts,
      activity,
    };
  });

  // For the calendar: 12-hour stays that touch these days.
  route('GET', '/api/stays/calendar', 'reservations.view', ({ query }) => {
    const day = (v) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) throw new HttpError(400, 'Tarix düzgün deyil'); return v; };
    return db.prepare(`SELECT id, room_id, guest_name, started_at, due_at, ended_at, status FROM stays WHERE status != 'void' AND started_at <= ? AND COALESCE(ended_at, due_at) >= ?
      ORDER BY started_at LIMIT 3000`).all(`${day(query.to)} 99`, day(query.from));
  });

  route('GET', '/api/stays/active', 'any', ({ user }) => {
    if (!canSee(user)) throw forbidden();
    return { now: nowStamp(), stays: activeStays() };
  });

  const counted = (body, label) => {
    if (body.counted_cash === undefined || body.counted_cash === '' || body.counted_cash === null) {
      throw new HttpError(400, 'Kassadakı nağd pulu sayıb yazın');
    }
    return money(body.counted_cash, label);
  };
  const openNew = (user, opening) => Number(db.prepare('INSERT INTO shifts(opened_at, opened_by, opening_cash) VALUES (?, ?, ?)')
    .run(nowStamp(), who(user), opening).lastInsertRowid);

  // Taking over after a normal close: the incoming person counts the drawer; that is their opening cash.
  // A gap with what the last shift counted shows as "Təhvil fərqi".
  route('POST', '/api/shift/open', 'shift', ({ body, user }) => tx(() => {
    if (openShift()) throw new HttpError(409, 'Növbə artıq açıqdır.');
    const opening = body.opening_cash === undefined || body.opening_cash === '' ? lastCounted() : money(body.opening_cash, 'Kassada olan nağd');
    return sheet(openNew(user, opening));
  }));

  const keepExpected = (id) => db.prepare('UPDATE shifts SET closed_expected = ? WHERE id = ?').run(sheet(id).summary.expected_cash, id);

  // A count typed wrong is put right by finance; what it was, who changed it and why stays on the sheet.
  route('POST', '/api/shifts/:id/count', 'finance', ({ params, body, user }) => tx(() => {
    const s = shiftById(int(params.id, 'id'));
    if (!s.closed_at) throw new HttpError(400, 'Növbə hələ bağlanmayıb.');
    const cash = counted(body, 'Sayılan nağd');
    const reason = str(body.reason, 200);
    if (!reason) throw new HttpError(400, 'Səbəbi yazın');
    if (cash === s.counted_cash) throw new HttpError(400, 'Məbləğ dəyişməyib');
    db.prepare('INSERT INTO shift_changes(shift_id, at, by, old_value, new_value, reason) VALUES (?, ?, ?, ?, ?, ?)').run(s.id, nowStamp(), who(user), s.counted_cash, cash, reason);
    db.prepare('UPDATE shifts SET counted_cash = ? WHERE id = ?').run(cash, s.id);
    return sheet(s.id);
  }));

  // Cash given to the owner, or change put into the drawer: moves the drawer, not the takings.
  route('POST', '/api/shift/cash-move', 'shift', ({ body, user }) => tx(() => {
    const s = requireOpenShift(user);
    const kind = oneOf(body.kind || 'out', ['out', 'in'], 'Növ');
    const note = str(body.note, 200);
    if (!note) throw new HttpError(400, kind === 'out' ? 'Pulun kimə verildiyini yazın' : 'Pulu kimin qoyduğunu yazın');
    const { lastInsertRowid } = db.prepare('INSERT INTO cash_moves(shift_id, kind, amount, note, at, by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(s.id, kind, positive(body.amount, 'Məbləğ'), note, nowStamp(), who(user));
    return db.prepare('SELECT * FROM cash_moves WHERE id = ?').get(lastInsertRowid);
  }));
  route('POST', '/api/shift/cash-move/:id/void', 'shift', ({ params, user }) => tx(() => {
    const m = db.prepare('SELECT * FROM cash_moves WHERE id = ?').get(int(params.id, 'id'));
    if (!m) throw new HttpError(404, 'Yazı tapılmadı');
    if (m.voided) throw new HttpError(400, 'Bu yazı artıq ləğv edilib.');
    if (m.shift_id !== currentShiftId()) requirePerm(user, 'finance');
    assertOnDuty(user);
    db.prepare('UPDATE cash_moves SET voided = 1, voided_at = ?, voided_by = ? WHERE id = ?').run(nowStamp(), who(user), m.id);
  }));

  // Only the person on duty (or finance) closes their shift.
  route('POST', '/api/shift/close', 'shift', ({ body, user }) => tx(() => {
    const s = requireOpenShift();
    if (!ownsShift(user, s)) {
      throw new HttpError(403, `Bu növbə ${s.opened_by || 'başqa işçi'}-dədir. Onu "Növbəni təhvil al" ilə qəbul edin.`, 'not_on_duty');
    }
    const cash = counted(body, 'Sayılan nağd');
    // A bill nobody closed is money nobody took: said once, then it goes to the next shift.
    const left = openBills();
    if (left.n && !body.force) throw new HttpError(409, `Restoranda bağlanmamış ${left.n} hesab var (${(left.sum / 100).toFixed(2).replace('.', ',')}).`, 'open_checks');
    db.prepare('UPDATE shifts SET closed_at = ?, closed_by = ?, counted_cash = ?, notes = ? WHERE id = ?')
      .run(nowStamp(), who(user), cash, str(body.notes, 2000), s.id);
    keepExpected(s.id);
    disconnectPhoneOf(s.opened_by);
    return sheet(s.id);
  }));

  // The other person left without closing: the incoming one counts the drawer, which closes that shift with
  // their count and opens theirs with the same money, in one step.
  route('POST', '/api/shift/takeover', 'shift', ({ body, user }) => tx(() => {
    const s = requireOpenShift();
    if (user && s.opened_by && sameName(s.opened_by, user.username)) throw new HttpError(400, 'Bu növbə onsuz da sizindir.');
    const cash = counted(body, 'Sayılan nağd');
    const note = [`Növbəni ${who(user) || '—'} təhvil aldı (bağlanmamışdı).`, str(body.notes, 1500)].filter(Boolean).join(' ');
    db.prepare('UPDATE shifts SET closed_at = ?, closed_by = ?, counted_cash = ?, notes = ? WHERE id = ?')
      .run(nowStamp(), who(user), cash, s.notes ? `${s.notes}\n${note}` : note, s.id);
    keepExpected(s.id);
    disconnectPhoneOf(s.opened_by);
    const old = sheet(s.id).summary;
    return { closed_id: s.id, handed_over_by: s.opened_by, difference: old.difference, ...sheet(openNew(user, cash)) };
  }));

  route('GET', '/api/shifts', 'any', ({ user }) => {
    if (!canSee(user)) throw forbidden();
    // Reception sees only their own shifts; finance sees everyone's.
    const shown = db.prepare('SELECT * FROM shifts ORDER BY id DESC LIMIT 90').all().filter((s) => mayView(user, s));
    const sums = summaries(shown);
    return shown.map((s) => {
      const { summary } = forViewer({ shift: s, summary: sums.get(s.id) }, user);
      return { ...s, income: summary.income, expenses: summary.expenses + summary.wages, net: summary.net,
        expected_cash: summary.expected_cash, difference: summary.difference, later_change: summary.later_change, stays: summary.stays,
        handover_diff: summary.handover_diff };
    });
  });

  // All shifts in a period with their totals, for the owner/administrator: one row per shift, the period's
  // totals, and per person (who closed the shift) how many shifts, the takings and the cash differences.
  route('GET', '/api/shifts/report', 'finance', ({ query }) => {
    const from = query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? query.from : '0000-00-00';
    const to = query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? query.to : '9999-12-31';
    const inPeriod = db.prepare(`SELECT * FROM shifts WHERE substr(opened_at, 1, 10) BETWEEN ? AND ? ORDER BY id DESC`).all(from, to);
    const sums = summaries(inPeriod);
    const groups = new Map([...new Set(inPeriod.map((sh) => sh.opened_by))].map((name) => [name, groupOf(name)]));
    const all = inPeriod.map((sh) => {
        const m = sums.get(sh.id);
        return {
          id: sh.id, opened_at: sh.opened_at, opened_by: sh.opened_by, closed_at: sh.closed_at, closed_by: sh.closed_by,
          opened_by_group: groups.get(sh.opened_by),
          notes: sh.notes, stays: m.stays, room: m.room, restaurant: m.restaurant, other: m.other_income + m.reservations,
          income: m.income, expenses: m.expenses, wages: m.wages, net: m.net,
          cash_in: m.in_by.cash, card_in: m.in_by.card - m.out_by.card, transfer_in: m.in_by.transfer - m.out_by.transfer,
          handover_diff: m.handover_diff, opening_cash: m.opening_cash, expected_cash: m.expected_cash, counted_cash: m.counted_cash, difference: m.difference, later_change: m.later_change, taken_out: m.taken_out,
          person: sh.closed_by || sh.opened_by || 'naməlum',
        };
      });
    // One employee's shifts (the one who closed it, or opened it while it is still open).
    const person = str(query.person, 60);
    const rows = person ? all.filter((r) => sameName(r.person, person)) : all;
    const keys = ['stays', 'room', 'restaurant', 'other', 'income', 'expenses', 'wages', 'net', 'cash_in', 'card_in', 'transfer_in'];
    keys.push('taken_out');
    const totals = Object.fromEntries(keys.map((k) => [k, rows.reduce((a, r) => a + r[k], 0)]));
    const closed = rows.filter((r) => r.closed_at);
    totals.shifts = rows.length;
    totals.difference = closed.reduce((a, r) => a + r.difference, 0);
    totals.shortages = closed.filter((r) => r.difference < 0).length;
    totals.surplus = closed.filter((r) => r.difference > 0).reduce((a, r) => a + r.difference, 0);
    totals.shortage = -closed.filter((r) => r.difference < 0).reduce((a, r) => a + r.difference, 0);
    totals.handover_diff = rows.reduce((a, r) => a + (r.handover_diff || 0), 0);
    // Every employee of the period (whatever the filter), with their cash differences.
    const people = new Map();
    for (const r of all) {
      const p = people.get(r.person) || { name: r.person, shifts: 0, open: 0, income: 0, difference: 0, shortage: 0, shortages: 0, surplus: 0, surpluses: 0, handover_diff: 0 };
      p.shifts += 1;
      p.income += r.income;
      p.handover_diff += r.handover_diff || 0;
      if (!r.closed_at) p.open += 1;
      else {
        p.difference += r.difference;
        if (r.difference < 0) { p.shortage += -r.difference; p.shortages += 1; }
        if (r.difference > 0) { p.surplus += r.difference; p.surpluses += 1; }
      }
      people.set(r.person, p);
    }
    // Rooms sold below their price, by whom.
    const low = db.prepare(`SELECT s.id, s.shift_id, s.started_at, s.guest_name, s.price, s.created_by, s.full_price, r.number AS room_number
      FROM stays s JOIN rooms r ON r.id = s.room_id WHERE s.status != 'void' AND s.price < s.full_price AND substr(s.started_at, 1, 10) BETWEEN ? AND ?
      ORDER BY s.id DESC LIMIT 500`).all(from, to).filter((x) => !person || sameName(x.created_by, person));
    return { from: query.from || '', to: query.to || '', person, rows, totals, low_prices: low, by_person: [...people.values()].sort((a, b) => b.shifts - a.shifts) };
  });

  // Everything paid out in a period, newest day first; who got how much in wages, and what the rest went on.
  route('GET', '/api/reports/expenses', 'finance', ({ query }) => {
    const from = date(query.from, 'Başlanğıc tarix');
    const to = date(query.to, 'Son tarix');
    const people = new Map();
    const categories = new Map();
    const rows = db.prepare(`SELECT t.id, t.date, t.created_at, t.created_by, t.category, t.description, t.amount, t.method, t.shift_id, t.staff_id,
        s.name AS staff_name, s.role, s.daily_wage
      FROM transactions t LEFT JOIN staff s ON s.id = t.staff_id
      WHERE t.type = 'expense' AND t.voided = 0 AND t.date BETWEEN ? AND ? ORDER BY t.date DESC, t.id DESC`).all(from, to).map((t) => {
      const { staff_name, role, daily_wage, staff_id, ...x } = t;
      if (t.category !== WAGE) {
        const c = categories.get(t.category) || { name: t.category, count: 0, total: 0 };
        c.count += 1; c.total += t.amount;
        categories.set(t.category, c);
        return { ...x, wage: false };
      }
      // Written as "ad" or "ad — qeyd".
      const cut = t.description.indexOf(' — ');
      const written = cut < 0 ? t.description : t.description.slice(0, cut);
      const key = staff_id ? `s${staff_id}` : `n${written.toLocaleLowerCase('az')}`;
      const p = people.get(key) || { key, name: staff_name || written, role: role || '', daily_wage: daily_wage || 0, dates: new Set(), total: 0, last: t.date };
      p.dates.add(t.date); p.total += t.amount;
      people.set(key, p);
      return { ...x, wage: true, person: p.name, person_key: key, note: cut < 0 ? '' : t.description.slice(cut + 3) };
    });
    return { from, to, rows, people: [...people.values()].map(({ dates, ...p }) => ({ ...p, days: dates.size })).sort((a, b) => b.total - a.total),
      categories: [...categories.values()].sort((a, b) => b.total - a.total) };
  });

  route('GET', '/api/shifts/:id', 'any', ({ params, user }) => {
    if (!canSee(user)) throw forbidden();
    const sh = shiftById(int(params.id, 'id'));
    if (!mayView(user, sh)) throw new HttpError(403, 'Bu başqa işçinin növbəsidir.', 'forbidden');
    return { ...forViewer(sheet(sh.id), user), stay_hours: stayHours() };
  });

  // ---- 12-hour stays
  // A room somebody may be put into now. Dirty or booked: refused with a question, `force` answers it.
  const assertUsable = (room, force) => {
    if (room.housekeeping === 'out_of_order') throw new HttpError(409, `Otaq ${room.number} xidmətdən kənardır.`);
    const occ = roomOccupant(room.id);
    if (occ) throw new HttpError(409, `Otaq ${room.number} doludur (${occ}). Əvvəlcə həmin qonağın çıxışını edin.`);
    if (room.housekeeping === 'dirty' && !force) throw new HttpError(409, `Otaq ${room.number} çirkli kimi qeyd olunub.`, 'room_dirty');
  };
  const assertNotBooked = (room, from, until, force) => {
    const booked = !force && db.prepare(`SELECT guest_name, check_in FROM reservations
      WHERE room_id = ? AND status = 'booked' AND check_in <= ? AND check_out > ? ORDER BY check_in LIMIT 1`)
      .get(room.id, until.slice(0, 10), from.slice(0, 10));
    if (booked) throw new HttpError(409, `Otaq ${room.number} ${booked.check_in} tarixinə ${booked.guest_name} üçün bron edilib.`, 'room_reserved');
  };
  const payment = (body) => ({ cash: money(body.cash, 'Nağd'), pos: money(body.pos, 'POS'), transfer: money(body.transfer, 'Köçürmə') });

  route('POST', '/api/stays', 'checkinout', ({ body, user }) => tx(() => {
    const shift = requireOpenShift(user);
    const room = roomById(int(body.room_id, 'Otaq', { min: 1 }));
    const guest_name = str(body.guest_name, 120);
    if (!guest_name) throw new HttpError(400, 'Qonağın adı tələb olunur');
    assertUsable(room, body.force);
    const now = nowStamp();
    const started = body.started_at ? stampInput(body.started_at, 'Giriş vaxtı') : now;
    if (started > addHours(now, 0.1)) throw new HttpError(400, 'Giriş vaxtı gələcəkdə ola bilməz');
    const hours = stayHours();
    const due = addHours(started, hours);
    assertNotBooked(room, started, due, body.force);
    const price = body.price === undefined || body.price === '' ? room.rate : money(body.price, 'Qiymət');
    assertPrice(user, price, room.rate);
    const phone = phoneNo(body.phone);
    const guest_id = resolveGuest({ guest_id: body.guest_id, name: guest_name, phone, id_document: str(body.id_document, 80), fin: finNo(body.fin), regular: !!body.regular }, who(user));
    assertNotBlacklisted(guest_id, user, !!body.force_blacklist);
    assertNotAlike(guest_id, user, !!body.not_same_person);
    const regular = db.prepare('SELECT regular FROM guests WHERE id = ?').get(guest_id).regular;
    const cash = money(body.cash, 'Nağd');
    const pos = money(body.pos, 'POS');
    const transfer = money(body.transfer, 'Köçürmə');
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO stays(shift_id, room_id, guest_name, phone, regular, persons, started_at, due_at, price, notes, created_by, guest_id, created_at, full_price)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(shift.id, room.id, guest_name, phone, regular,
        int(body.persons, 'Nəfər', { min: 1, max: 20, def: 1 }), started, due, price, str(body.notes, 500), who(user), guest_id, writtenAt(), room.rate);
    const id = Number(lastInsertRowid);
    autoRegular(guest_id); // the 3rd visit makes the guest DM
    payStay(id, { cash, pos, transfer }, user);
    return sheet(shift.id).stays.find((s) => s.id === id);
  }));

  /** Money from the guest: the room's debt first, then the restaurant orders left for check-out (public/js/outbox.js does the same). */
  function payStay(stayId, { cash = 0, pos = 0, transfer = 0 }, user) {
    const s = stayById(stayId);
    const description = `${s.guest_name} · otaq ${roomById(s.room_id).number}`;
    const { due, res_due } = owed(s.id);
    let roomLeft = Math.max(0, due - res_due);
    let resLeft = Math.max(0, res_due);
    for (const [method, amount] of [['cash', cash], ['card', pos], ['transfer', transfer]]) {
      const res = Math.min(resLeft, Math.max(0, amount - roomLeft));
      const room = amount - res; // more than is owed stays with the room, as before
      roomLeft = Math.max(0, roomLeft - room);
      resLeft -= res;
      const entry = { type: 'income', description, method, by: who(user), stay_id: s.id };
      if (room > 0) insertTx({ ...entry, category: ROOM, amount: room });
      if (res > 0) insertTx({ ...entry, category: RESTAURANT, amount: res, settles: 1 });
    }
  }

  route('POST', '/api/stays/:id/pay', 'checkinout', ({ params, body, user }) => tx(() => {
    requireOpenShift(user);
    const s = stayById(int(params.id, 'id'));
    if (s.status === 'void') throw new HttpError(400, 'Bu qalma ləğv edilib.');
    const amounts = payment(body);
    if (!(amounts.cash + amounts.pos + amounts.transfer > 0)) throw new HttpError(400, 'Sıfırdan böyük məbləğ daxil edin');
    payStay(s.id, amounts, user);
    return stayById(s.id);
  }));

  // One 12-hour stay with everything written on it: room payments, restaurant orders, voided entries (who, when).
  route('GET', '/api/stays/:id', 'any', ({ params, user }) => {
    if (!canSee(user) && !can(user, 'guests')) throw forbidden();
    const s = stayById(int(params.id, 'id'));
    const transactions = db.prepare(`SELECT id, type, category, description, amount, method, created_at, created_by, voided, voided_at, voided_by, shift_id, settles
      FROM transactions WHERE stay_id = ? ORDER BY id`).all(s.id);
    const live = transactions.filter((t) => !t.voided);
    const sum = (test) => live.filter(test).reduce((a, t) => a + t.amount, 0);
    const changes = db.prepare('SELECT at, by, field, old_value, new_value FROM stay_changes WHERE stay_id = ? ORDER BY id').all(s.id);
    const room = roomById(s.room_id);
    // Who the guest is and their documents: for reception, not for someone who only sees the money.
    const g = s.guest_id && isReception(user) ? guestSummary(s.guest_id) : null;
    const guest = g && { id: g.id, name: g.name, phone: g.phone, id_document: g.id_document, fin: g.fin, visits: g.visits, regular: g.regular,
      blacklisted: g.blacklisted, blacklist_reason: g.blacklist_reason, notes: g.notes, files: filesOfGuest(g.id) };
    return { ...s, room_number: room.number, room_rate: room.rate, guest, changes,
      transactions: transactions.map((t) => ({ ...t, plain: t.category === RESTAURANT && plainOrder(t) })),
      room_paid: sum((t) => t.category === ROOM), ...owed(s.id),
      restaurant: sum((t) => t.category === RESTAURANT && !t.settles), // ordered
      restaurant_paid: sum((t) => t.category === RESTAURANT && t.type === 'income') };
  });

  route('PUT', '/api/stays/:id', 'checkinout', ({ params, body, user }) => tx(() => {
    const s = stayById(int(params.id, 'id'));
    const price = body.price === undefined || s.status === 'void' ? s.price : money(body.price, 'Qiymət');
    // The price is the shift's money; a phone number can be corrected between shifts too.
    if (price !== s.price || openShift()) assertOnDuty(user);
    if (price < s.price) {
      assertPrice(user, price, s.full_price || roomById(s.room_id).rate);
      if (s.status === 'out' && s.shift_id !== currentShiftId() && !can(user, 'finance')) {
        throw new HttpError(403, 'Qonaq əvvəlki növbədə çıxıb. Onun qiymətini yalnız rəhbər azalda bilər.', 'closed_shift');
      }
    }
    const guest_name = body.guest_name === undefined ? s.guest_name : str(body.guest_name, 120);
    if (!guest_name) throw new HttpError(400, 'Qonağın adı tələb olunur');
    const phone = body.phone === undefined ? s.phone : phoneNo(body.phone, s.phone);
    const id_document = body.id_document === undefined ? undefined : str(body.id_document, 80);
    const fin = body.fin === undefined ? undefined : finNo(body.fin);
    const docOf = (id) => (id && db.prepare('SELECT id_document FROM guests WHERE id = ?').get(id)?.id_document) || '';
    const oldDoc = docOf(s.guest_id);
    // A corrected name, number or document may be another guest; otherwise the same guest is put right.
    const guest_id = body.guest_id ? resolveGuest({ guest_id: body.guest_id, name: guest_name, phone, id_document, fin }, who(user))
      : correctGuest(s.guest_id, s, { name: guest_name, phone, id_document, fin }, who(user));
    if (fin || (fin === '' && guest_id === s.guest_id)) setFin(guest_id, fin);
    if (guest_id !== s.guest_id) {
      assertNotBlacklisted(guest_id, user, !!body.force_blacklist);
      db.prepare('UPDATE guest_files SET guest_id = ? WHERE stay_id = ?').run(guest_id, s.id); // photos taken for this stay go along
    }
    if (docOf(guest_id) !== oldDoc) logStayChange(s.id, who(user), 'id_document', oldDoc, docOf(guest_id));
    db.prepare('UPDATE stays SET guest_id = ? WHERE id = ?').run(guest_id, s.id);
    // DM is the guest's (automatic from the 3rd visit, or set by a manager on the guest's page), not typed here.
    const regular = autoRegular(guest_id);
    db.prepare('UPDATE stays SET guest_name = ?, phone = ?, regular = ?, persons = ?, notes = ?, price = ? WHERE id = ?').run(
      guest_name,
      phone,
      regular,
      body.persons === undefined ? s.persons : int(body.persons, 'Nəfər', { min: 1, max: 20 }),
      body.notes === undefined ? s.notes : str(body.notes, 500),
      price,
      s.id);
    const after = stayById(s.id);
    logStayChanges(s, after, who(user));
    return after;
  }));

  // Another 12 hours: the price grows by the room's rate (or the given amount), paid now or later.
  route('POST', '/api/stays/:id/extend', 'checkinout', ({ params, body, user }) => tx(() => {
    requireOpenShift(user);
    const s = stayById(int(params.id, 'id'));
    if (s.status !== 'in') throw new HttpError(400, 'Yalnız oteldə olan qonağın qalmasını uzatmaq olar.');
    // By the hour (guest stays 2 more hours) or a whole stay; the price defaults to hours × hourly rate,
    // or the room rate for a whole stay, and can be given.
    const hours = body.hours === undefined || body.hours === '' ? stayHours() : int(body.hours, 'Saat', { min: 1, max: 72 });
    const rate = roomById(s.room_id).rate;
    const add = body.price === undefined || body.price === '' ? (hours === stayHours() ? rate : hours * hourRate(rate)) : money(body.price, 'Qiymət');
    const usual = hours === stayHours() ? rate : hours * hourRate(rate);
    assertPrice(user, add, usual, 'Uzatmanın qiyməti');
    const due = addHours(s.due_at, hours);
    // Somebody may be booked into the room for the added time: ask first, as when the stay is written.
    assertNotBooked(roomById(s.room_id), s.started_at, due, body.force);
    db.prepare('UPDATE stays SET due_at = ?, price = price + ?, full_price = full_price + ? WHERE id = ?').run(due, add, usual, s.id);
    logStayChanges(s, stayById(s.id), who(user));
    payStay(s.id, payment(body), user);
    return stayById(s.id);
  }));

  // The guest moves to another room: the room they leave needs cleaning (unless it was never used, a wrong
  // room picked at check-in), and the price may change with the room.
  route('POST', '/api/stays/:id/move', 'checkinout', ({ params, body, user }) => tx(() => {
    const s = stayById(int(params.id, 'id'));
    if (s.status !== 'in') throw new HttpError(400, 'Yalnız oteldə olan qonağın otağını dəyişmək olar.');
    const from = roomById(s.room_id);
    const room = roomById(int(body.room_id, 'Otaq', { min: 1 }));
    if (room.id === from.id) throw new HttpError(400, 'Qonaq onsuz da bu otaqdadır.');
    const price = body.price === undefined || body.price === '' ? s.price : money(body.price, 'Qiymət');
    if (price !== s.price || openShift()) assertOnDuty(user);
    if (price < s.price) assertPrice(user, price, s.full_price - from.rate + room.rate);
    assertUsable(room, body.force);
    assertNotBooked(room, nowStamp(), s.due_at, body.force);
    db.prepare('UPDATE stays SET room_id = ?, price = ?, full_price = CASE WHEN full_price > 0 THEN MAX(0, full_price - ? + ?) ELSE 0 END WHERE id = ?').run(room.id, price, from.rate, room.rate, s.id);
    if (!body.unused) db.prepare("UPDATE rooms SET housekeeping = 'dirty' WHERE id = ?").run(from.id);
    logStayChange(s.id, who(user), 'room', from.number, room.number);
    const after = stayById(s.id);
    logStayChanges(s, after, who(user));
    return { ...after, room_number: room.number };
  }));

  // What is still owed may be paid in the same step.
  route('POST', '/api/stays/:id/checkout', 'checkinout', ({ params, body, user }) => tx(() => {
    const s = stayById(int(params.id, 'id'));
    if (s.status !== 'in') throw new HttpError(400, 'Qonaq artıq çıxış edib.');
    assertNoOpenBill('stay_id', s.id);
    const paid = payment(body);
    if (paid.cash + paid.pos + paid.transfer > 0) {
      requireOpenShift(user);
      payStay(s.id, paid, user);
    }
    db.prepare(`UPDATE stays SET status = 'out', ended_at = ?, ended_by = ? WHERE id = ?`).run(nowStamp(), who(user), s.id);
    db.prepare(`UPDATE rooms SET housekeeping = 'dirty' WHERE id = ?`).run(s.room_id);
    return stayById(s.id);
  }));

  // A mistaken entry: the stay and its payments are voided (kept in history). Only within the open shift
  // for reception; afterwards it needs the finance permission.
  route('POST', '/api/stays/:id/void', 'checkinout', ({ params, user }) => tx(() => {
    const s = stayById(int(params.id, 'id'));
    if (s.status === 'void') throw new HttpError(400, 'Bu qalma artıq ləğv edilib.');
    if (s.shift_id !== currentShiftId()) requirePerm(user, 'finance');
    assertOnDuty(user);
    db.prepare(`UPDATE stays SET status = 'void', ended_at = COALESCE(ended_at, ?) WHERE id = ?`).run(nowStamp(), s.id);
    db.prepare(`UPDATE transactions SET voided = 1, voided_by = ?, voided_at = ? WHERE stay_id = ? AND voided = 0`)
      .run(who(user), nowStamp(), s.id);
    db.prepare("UPDATE pos_checks SET status = 'void', reason = 'giriş ləğv edildi', closed_at = COALESCE(closed_at, ?), closed_by = COALESCE(closed_by, ?) WHERE stay_id = ? AND status != 'void'")
      .run(nowStamp(), who(user), s.id);
    return stayById(s.id);
  }));

  // ---- restaurant, expenses and wages on the sheet
  const methodOf = (v) => oneOf(v || 'cash', METHODS, 'Ödəmə üsulu');
  const positive = (v, name) => {
    const a = money(v, name);
    if (a <= 0) throw new HttpError(400, 'Məbləğ sıfırdan böyük olmalıdır');
    return a;
  };

  route('POST', '/api/shift/restaurant', 'shift', ({ body, user }) => tx(() => {
    requireOpenShift(user);
    const amount = positive(body.amount, 'Məbləğ');
    let stay_id = null;
    let description = str(body.description, 200);
    const later = !!body.on_account; // paid at check-out: on the guest's bill, no money in the drawer yet
    if (later && !body.stay_id) throw new HttpError(400, 'Çıxışda ödəmək üçün qonağı seçin.');
    if (body.stay_id) {
      const s = stayById(int(body.stay_id, 'Qalma', { min: 1 }));
      if (s.status === 'void') throw new HttpError(400, 'Bu qalma ləğv edilib.');
      if (later && s.status !== 'in') throw new HttpError(400, 'Qonaq artıq çıxış edib — sifariş indi ödənilməlidir.');
      stay_id = s.id;
      description ||= `${s.guest_name} · otaq ${roomById(s.room_id).number}`;
    }
    const id = insertTx({ type: later ? 'charge' : 'income', category: RESTAURANT, description, amount, method: later ? '' : methodOf(body.method), by: who(user), stay_id });
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  }));

  route('POST', '/api/shift/expense', 'shift', ({ body, user }) => tx(() => {
    requireOpenShift(user);
    const category = str(body.category, 60) || 'Digər';
    if (category === WAGE) throw new HttpError(400, 'Əmək haqqını "Əmək haqqı" düyməsi ilə yazın');
    const id = insertTx({ type: 'expense', category, description: str(body.description, 200),
      amount: positive(body.amount, 'Məbləğ'), method: methodOf(body.method), by: who(user) });
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  }));

  route('POST', '/api/shift/wage', 'shift', ({ body, user }) => tx(() => {
    requireOpenShift(user);
    let staff_id = null;
    let name = str(body.name, 60);
    if (body.staff_id) {
      const st = db.prepare('SELECT * FROM staff WHERE id = ?').get(int(body.staff_id, 'İşçi', { min: 1 }));
      if (!st) throw new HttpError(404, 'İşçi tapılmadı');
      staff_id = st.id;
      name = st.name;
    }
    if (!name) throw new HttpError(400, 'Kimə verildiyini yazın');
    const note = str(body.description, 150);
    // Daily wages are always paid in cash from the drawer (never by POS).
    const id = insertTx({ type: 'expense', category: WAGE, description: note ? `${name} — ${note}` : name,
      amount: positive(body.amount, 'Məbləğ'), method: 'cash', by: who(user), staff_id });
    return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  }));

  // The staff list (İşçilər) and its logins: src/staff.js.
}

