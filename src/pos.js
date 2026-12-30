// The restaurant's sales screen (POS): the menu, open bills by room or table, and closing them.
// A bill is sent whole every time (its lines, discount and, when closing, the money), so it can be written without
// internet and sent later like the desk's other entries (public/js/outbox.js). `rev` counts the saves: two computers
// can't overwrite each other. Money goes where restaurant money always went: 'income'/'Restoran' in the open shift,
// or a 'charge' on the guest's bill, with transactions.check_id pointing here.
import { db, tx } from './db.js';
import { HttpError, str, int, cents, date, nowStamp, isLate } from './util.js';
import { can } from './auth.js';
import { billTotal, billText, lineSum } from '../public/js/posMath.js';
import { RESTAURANT, requireOpenShift, assertOnDuty, currentShiftId, orderPaid, deskLimit } from './shifts.js';
import { foldName } from './staff.js';

db.exec(`
CREATE TABLE IF NOT EXISTS menu_categories (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES menu_categories(id),
  name       TEXT    NOT NULL,
  price      INTEGER NOT NULL DEFAULT 0,
  open_price INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1,
  sort       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pos_checks (
  id INTEGER PRIMARY KEY,
  uid            TEXT    NOT NULL UNIQUE,
  rev            INTEGER NOT NULL DEFAULT 1,
  status         TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','void')),
  place          TEXT    NOT NULL DEFAULT '',
  stay_id        INTEGER REFERENCES stays(id),
  reservation_id INTEGER REFERENCES reservations(id),
  persons        INTEGER NOT NULL DEFAULT 1,
  note           TEXT    NOT NULL DEFAULT '',
  discount_pct   INTEGER NOT NULL DEFAULT 0,
  discount_sum   INTEGER NOT NULL DEFAULT 0,
  unpaid         INTEGER NOT NULL DEFAULT 0,
  reason         TEXT    NOT NULL DEFAULT '',
  shift_id       INTEGER REFERENCES shifts(id),
  opened_at      TEXT    NOT NULL,
  opened_by      TEXT    NOT NULL DEFAULT '',
  closed_at      TEXT,
  closed_by      TEXT
);
CREATE INDEX IF NOT EXISTS idx_pos_checks_status ON pos_checks(status, closed_at);
CREATE TABLE IF NOT EXISTS pos_lines (
  uid        TEXT    PRIMARY KEY,
  check_id   INTEGER NOT NULL REFERENCES pos_checks(id),
  pos        INTEGER NOT NULL,
  item_id    INTEGER,
  name       TEXT    NOT NULL,
  category   TEXT    NOT NULL DEFAULT '',
  price      INTEGER NOT NULL,
  menu_price INTEGER,
  qty        INTEGER NOT NULL,
  note       TEXT    NOT NULL DEFAULT '',
  state      TEXT    NOT NULL DEFAULT 'ok' CHECK (state IN ('ok','treat','void')),
  reason     TEXT    NOT NULL DEFAULT '',
  sent       INTEGER NOT NULL DEFAULT 0,
  at         TEXT    NOT NULL,
  by         TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_pos_lines_check ON pos_lines(check_id);
CREATE TABLE IF NOT EXISTS pos_waiter_moves (
  id INTEGER PRIMARY KEY, check_id INTEGER NOT NULL REFERENCES pos_checks(id),
  from_name TEXT NOT NULL, to_name TEXT NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL DEFAULT ''
);
`);
// Whose table it is. The name is kept on the bill: it stays right when the person leaves the staff list.
if (!db.prepare('PRAGMA table_info(pos_checks)').all().some((c) => c.name === 'waiter')) {
  db.exec("ALTER TABLE pos_checks ADD COLUMN waiter_id INTEGER; ALTER TABLE pos_checks ADD COLUMN waiter TEXT NOT NULL DEFAULT '';");
}
// How much of a line the kitchen has been told to make: the difference with qty is what the next slip says, also when it
// is less (sent stays for pages opened before). order_id: the waiter's order a line came with (src/orders.js).
{
  const cols = db.prepare('PRAGMA table_info(pos_lines)').all().map((c) => c.name);
  if (!cols.includes('sent_qty')) db.exec("ALTER TABLE pos_lines ADD COLUMN sent_qty INTEGER NOT NULL DEFAULT 0; UPDATE pos_lines SET sent_qty = qty WHERE sent = 1 AND state != 'void'");
  if (!cols.includes('order_id')) db.exec('ALTER TABLE pos_lines ADD COLUMN order_id INTEGER');
}
// 1: the discount was given by somebody who may give any.
if (!db.prepare('PRAGMA table_info(pos_checks)').all().some((c) => c.name === 'discount_ok')) db.exec('ALTER TABLE pos_checks ADD COLUMN discount_ok INTEGER NOT NULL DEFAULT 0');
// Prices the menu had, and until when: what was sold without internet at yesterday's price is still right.
db.exec(`
CREATE TABLE IF NOT EXISTS menu_old_prices (item_id INTEGER NOT NULL, price INTEGER NOT NULL, until_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_menu_old_prices ON menu_old_prices(item_id);
CREATE TRIGGER IF NOT EXISTS menu_price_changed AFTER UPDATE OF price ON menu_items WHEN OLD.price != NEW.price
  BEGIN INSERT INTO menu_old_prices VALUES (OLD.id, OLD.price, unixepoch()); END;
CREATE TRIGGER IF NOT EXISTS menu_item_gone AFTER DELETE ON menu_items
  BEGIN INSERT INTO menu_old_prices VALUES (OLD.id, OLD.price, unixepoch()); END;`);
const wasPrice = (itemId, price) => !!db.prepare('SELECT 1 FROM menu_old_prices WHERE item_id = ? AND price = ? AND until_at > ?')
  .get(itemId, price, Math.floor(new Date(nowStamp().replace(' ', 'T')) / 1000) - 86400);

/** The people of the staff list whose role is waiter, however it is spelled ("Ofisiant", "ofisant", "Baş offisiant"). */
export const waiters = () => db.prepare('SELECT id, name, role FROM staff WHERE active = 1 ORDER BY name').all()
  .filter((s) => /of[a-z]{0,6}ant|garson|waiter/.test(foldName(s.role))).map(({ id, name }) => ({ id, name }));

// The groups of the hotel's present POS; the products are written on the "Menyu" tab.
const CATEGORIES = ['Səhər yeməyi', 'Kabablar', 'İsti yeməklər', 'Soyuq qəlyanaltılar', 'Məzələr', 'Sular və çay', 'Enerji içkiləri',
  'Spirtli içkilər', 'Mətbəx extra', 'Bar extra', 'Servis (qab seti)', 'Marojna'];
// Made-up products and prices to try the screen with.
const SAMPLE = {
  'Səhər yeməyi': [['Səhər yeməyi (1 nəfər)', 800], ['Qayğanaq', 400], ['Pomidor-yumurta', 500], ['Pendir, yağ, bal', 600]],
  Kabablar: [['Lülə kabab', 600], ['Tikə kabab', 900], ['Toyuq kabab', 600], ['Tərəvəz kabab', 400]],
  'İsti yeməklər': [['Mərci şorbası', 350], ['Toyuq sac', 1800], ['Ət sac', 2400], ['Plov', 900]],
  'Soyuq qəlyanaltılar': [['Çoban salatı', 400], ['Sezar salatı', 700], ['Pendir assorti', 800]],
  Məzələr: [['Turşu assorti', 400], ['Zeytun', 300], ['Çərəz', 500]],
  'Sular və çay': [['Çay (stəkan)', 100], ['Çaynik çay', 400], ['Su 0,5 l', 100], ['Mineral su', 150], ['Kola 0,33 l', 200]],
  'Enerji içkiləri': [['Red Bull', 500], ['Hell', 300]],
  'Spirtli içkilər': [['Pivə 0,5 l', 400], ['Araq 50 qr', 300], ['Şərab (qədəh)', 600]],
  'Servis (qab seti)': [['Qab seti', 100]],
  Marojna: [['Marojna', 250]],
};
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'pos_menu_v1'").get()) {
  const ins = db.prepare('INSERT INTO menu_categories(name, sort) VALUES (?, ?)');
  CATEGORIES.forEach((c, i) => ins.run(c, i));
  db.prepare("INSERT INTO settings(key, value) VALUES ('pos_menu_v1', '1')").run();
}
// Where a category's orders are printed: the kitchen, the bar, or nowhere (''). First as the hotel's old POS had it.
const STATIONS = ['kitchen', 'bar', ''];
if (!db.prepare('PRAGMA table_info(menu_categories)').all().some((c) => c.name === 'station')) {
  db.exec("ALTER TABLE menu_categories ADD COLUMN station TEXT NOT NULL DEFAULT 'kitchen'");
  const set = db.prepare('UPDATE menu_categories SET station = ? WHERE name = ?');
  for (const c of ['Sular və çay', 'Enerji içkiləri', 'Spirtli içkilər', 'Bar extra']) set.run('bar', c);
  for (const c of ['Servis (qab seti)', 'Marojna']) set.run('', c);
}
// A product may go elsewhere than the rest of its category (NULL: with the category). The hotel keeps its cigarettes among
// the snacks: those, the crisps, the peas and the lemon come from the bar, not from the cook.
if (!db.prepare('PRAGMA table_info(menu_items)').all().some((c) => c.name === 'station')) {
  db.exec('ALTER TABLE menu_items ADD COLUMN station TEXT');
  const set = db.prepare("UPDATE menu_items SET station = 'bar' WHERE id = ?");
  for (const i of db.prepare("SELECT i.id, i.name FROM menu_items i JOIN menu_categories c ON c.id = i.category_id WHERE c.station = 'kitchen'").all()) {
    if (/^(siqaret|sigaret|alisqan|sobranie|winston|parliament|marlboro|(cipsi|noxud|limon)$)/.test(foldName(i.name))) set.run(i.id);
  }
}

const UID = /^[0-9a-f]{16,40}(-\d+)?$/;
const uidOf = (v) => { if (typeof v !== 'string' || !UID.test(v)) throw new HttpError(400, 'Hesabın nömrəsi düzgün deyil'); return v; };
export const bill = (uid) => db.prepare('SELECT * FROM pos_checks WHERE uid = ?').get(uidOf(uid));
const linesOf = (id) => db.prepare('SELECT * FROM pos_lines WHERE check_id = ? ORDER BY pos, at, uid').all(id);

/** A bill as the screen shows it, with its lines, sums, and where the money went. */
export function full(c) {
  const lines = linesOf(c.id).map(({ check_id, pos, ...l }) => l);
  const who = c.stay_id ? db.prepare('SELECT s.guest_name, r.number FROM stays s JOIN rooms r ON r.id = s.room_id WHERE s.id = ?').get(c.stay_id)
    : c.reservation_id ? db.prepare('SELECT v.guest_name, r.number FROM reservations v JOIN rooms r ON r.id = v.room_id WHERE v.id = ?').get(c.reservation_id) : null;
  const paid = { cash: 0, card: 0, transfer: 0, room: 0 };
  for (const t of db.prepare('SELECT type, method, amount FROM transactions WHERE check_id = ? AND voided = 0').all(c.id)) paid[t.type === 'charge' ? 'room' : t.method] += t.amount;
  return { ...c, room_number: who?.number ?? null, guest_name: who?.guest_name ?? '', lines, ...billTotal({ ...c, lines }), paid };
}

/** The unfinished bill of a guest (their room can't be left with it): { n, sum } or null. */
export function openBillOf(field, id) {
  const list = db.prepare(`SELECT * FROM pos_checks WHERE ${field} = ? AND status = 'open'`).all(id);
  return list.length ? { n: list.length, sum: list.reduce((a, c) => a + full(c).total, 0) } : null;
}

/** Every bill not closed yet: { n, sum }. */
export function openBills() {
  const list = db.prepare("SELECT * FROM pos_checks WHERE status = 'open'").all();
  return { n: list.length, sum: list.reduce((a, c) => a + full(c).total, 0) };
}

export function registerPosRoutes({ route, requirePerm, insertTx, who, forbidden }) {
  const maySee = (user) => { if (!can(user, 'shift') && !can(user, 'finance')) throw forbidden(); };
  const priceOf = (v) => cents(v, 'Qiymət');

  // ---------------------------------------------------------------- the menu
  const menu = () => ({
    categories: db.prepare('SELECT * FROM menu_categories ORDER BY sort, id').all(),
    items: db.prepare('SELECT * FROM menu_items ORDER BY sort, id').all(),
  });
  const category = (id) => {
    const c = db.prepare('SELECT * FROM menu_categories WHERE id = ?').get(int(id, 'Kateqoriya', { min: 1 }));
    if (!c) throw new HttpError(404, 'Kateqoriya tapılmadı');
    return c;
  };
  const item = (id) => {
    const i = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(int(id, 'Məhsul', { min: 1 }));
    if (!i) throw new HttpError(404, 'Məhsul tapılmadı');
    return i;
  };
  const named = (v) => { const s = str(v, 80); if (!s) throw new HttpError(400, 'Adını yazın'); return s; };
  const stationOf = (v, was) => { if (v === undefined) return was; if (!STATIONS.includes(v)) throw new HttpError(400, 'Sifarişin gedəcəyi yer düzgün deyil'); return v; };
  const last = (table) => db.prepare(`SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM ${table}`).get().n;
  const addItem = (category_id, name, price, open = 0) => db.prepare('INSERT INTO menu_items(category_id, name, price, open_price, sort) VALUES (?, ?, ?, ?, ?)')
    .run(category_id, name, price, open, last('menu_items'));

  route('GET', '/api/pos/menu', 'any', ({ user }) => { maySee(user); return menu(); });
  route('POST', '/api/pos/menu/categories', 'finance', ({ body }) => {
    db.prepare('INSERT INTO menu_categories(name, station, sort) VALUES (?, ?, ?)').run(named(body.name), stationOf(body.station, 'kitchen'), last('menu_categories'));
    return menu();
  });
  route('PUT', '/api/pos/menu/categories/:id', 'finance', ({ params, body }) => {
    const c = category(params.id);
    db.prepare('UPDATE menu_categories SET name = ?, station = ? WHERE id = ?').run(named(body.name), stationOf(body.station, c.station), c.id);
    return menu();
  });
  route('DELETE', '/api/pos/menu/categories/:id', 'finance', ({ params }) => {
    const c = category(params.id);
    if (db.prepare('SELECT 1 FROM menu_items WHERE category_id = ? LIMIT 1').get(c.id)) throw new HttpError(400, 'Əvvəlcə bu kateqoriyanın məhsullarını silin və ya başqa kateqoriyaya keçirin.');
    db.prepare('DELETE FROM menu_categories WHERE id = ?').run(c.id);
    return menu();
  });
  route('POST', '/api/pos/menu/items', 'finance', ({ body }) => {
    addItem(category(body.category_id).id, named(body.name), priceOf(body.price), body.open_price ? 1 : 0);
    return menu();
  });
  route('PUT', '/api/pos/menu/items/:id', 'finance', ({ params, body }) => {
    const i = item(params.id);
    db.prepare('UPDATE menu_items SET category_id = ?, name = ?, price = ?, open_price = ?, active = ?, station = ? WHERE id = ?').run(
      body.category_id === undefined ? i.category_id : category(body.category_id).id, body.name === undefined ? i.name : named(body.name),
      body.price === undefined ? i.price : priceOf(body.price), body.open_price === undefined ? i.open_price : body.open_price ? 1 : 0,
      body.active === undefined ? i.active : body.active ? 1 : 0, body.station === null ? null : stationOf(body.station, i.station), i.id);
    return menu();
  });
  // Old bills keep the name and the price they were sold with.
  route('DELETE', '/api/pos/menu/items/:id', 'finance', ({ params }) => { db.prepare('DELETE FROM menu_items WHERE id = ?').run(item(params.id).id); return menu(); });
  // One place earlier in the list.
  route('POST', '/api/pos/menu/up', 'finance', ({ body }) => tx(() => {
    const cat = body.kind === 'category';
    const table = cat ? 'menu_categories' : 'menu_items';
    const row = cat ? category(body.id) : item(body.id);
    const list = db.prepare(`SELECT id FROM ${table} ORDER BY sort, id`).all().map((x) => x.id);
    const near = cat ? list : db.prepare('SELECT id FROM menu_items WHERE category_id = ? ORDER BY sort, id').all(row.category_id).map((x) => x.id);
    const before = near[near.indexOf(row.id) - 1];
    if (before) {
      list.splice(list.indexOf(row.id), 1);
      list.splice(list.indexOf(before), 0, row.id);
      const set = db.prepare(`UPDATE ${table} SET sort = ? WHERE id = ?`);
      list.forEach((id, n) => set.run(n, id));
    }
    return menu();
  }));
  // A pasted list, for one category or for several (by name, made when missing): new products are added, the price of
  // known ones is changed. `replace`: the list is the whole menu, products not on it go (old bills keep their lines).
  route('POST', '/api/pos/menu/bulk', 'finance', ({ body }) => tx(() => {
    const fold = (v) => v.toLocaleLowerCase('az');
    const parts = body.parts ?? [{ category_id: body.category_id, items: body.items }];
    if (!Array.isArray(parts) || !parts.length || parts.length > 100) throw new HttpError(400, 'Siyahı boşdur və ya çox uzundur');
    const result = { added: 0, changed: 0, removed: 0 };
    const listed = new Set();
    for (const part of parts) {
      if (!Array.isArray(part?.items) || !part.items.length || part.items.length > 500) throw new HttpError(400, 'Siyahı boşdur və ya çox uzundur');
      const find = () => db.prepare('SELECT * FROM menu_categories ORDER BY sort, id').all().find((c) => fold(c.name) === fold(named(part.name)));
      let c = part.category_id ? category(part.category_id) : find();
      if (!c) { db.prepare('INSERT INTO menu_categories(name, sort) VALUES (?, ?)').run(named(part.name), last('menu_categories')); c = find(); }
      for (const x of part.items) {
        const name = named(x?.name);
        const price = priceOf(x.price);
        const known = db.prepare('SELECT id, price FROM menu_items WHERE category_id = ? AND name = ?').get(c.id, name);
        if (!known) { listed.add(Number(addItem(c.id, name, price).lastInsertRowid)); result.added++; continue; }
        listed.add(known.id);
        if (known.price !== price) { db.prepare('UPDATE menu_items SET price = ? WHERE id = ?').run(price, known.id); result.changed++; }
      }
    }
    if (body.replace) {
      for (const { id } of db.prepare('SELECT id FROM menu_items').all()) if (!listed.has(id)) { db.prepare('DELETE FROM menu_items WHERE id = ?').run(id); result.removed++; }
    }
    return { ...menu(), ...result };
  }));
  route('POST', '/api/pos/menu/sample', 'finance', () => tx(() => {
    if (db.prepare('SELECT 1 FROM menu_items LIMIT 1').get()) throw new HttpError(400, 'Menyuda artıq məhsul var.');
    for (const [name, items] of Object.entries(SAMPLE)) {
      const c = db.prepare('SELECT id FROM menu_categories WHERE name = ?').get(name);
      if (c) for (const [n, p] of items) addItem(c.id, n, p);
    }
    return menu();
  }));

  // ---------------------------------------------------------------- bills
  route('GET', '/api/pos/checks', 'any', ({ user }) => {
    maySee(user);
    const shift = currentShiftId();
    return {
      waiters: waiters(),
      open: db.prepare("SELECT * FROM pos_checks WHERE status = 'open' ORDER BY id").all().map(full),
      closed: shift ? db.prepare("SELECT * FROM pos_checks WHERE status = 'closed' AND shift_id = ? ORDER BY closed_at DESC, id DESC LIMIT 100").all(shift).map(full) : [],
      closed_count: shift ? db.prepare("SELECT COUNT(*) AS n FROM pos_checks WHERE status = 'closed' AND shift_id = ?").get(shift).n : 0,
    };
  });
  // Closed bills, 100 at a time (before: the last number shown): of a period for finance, of the open shift for reception.
  route('GET', '/api/pos/closed', 'any', ({ query, user }) => {
    maySee(user);
    const before = query.before ? int(query.before, 'before', { min: 1 }) : Number.MAX_SAFE_INTEGER;
    if (!query.from) {
      return db.prepare("SELECT * FROM pos_checks WHERE status = 'closed' AND shift_id = ? AND id < ? ORDER BY id DESC LIMIT 100").all(currentShiftId() ?? 0, before).map(full);
    }
    requirePerm(user, 'finance');
    return db.prepare("SELECT * FROM pos_checks WHERE status = 'closed' AND closed_at >= ? AND closed_at <= ? AND id < ? ORDER BY id DESC LIMIT 100")
      .all(date(query.from, 'Başlanğıc tarix'), `${date(query.to, 'Son tarix')} 99`, before).map(full);
  });

  const same = (c, rev) => {
    if ((c?.rev ?? 0) !== rev) throw new HttpError(409, 'Bu hesab başqa yerdə dəyişdirilib.', 'check_changed');
    if (c && c.status !== 'open') throw new HttpError(409, 'Bu hesab artıq bağlanıb.', 'check_closed');
  };

  /** Writes the lines as sent. What was already saved never disappears: a line taken off (or made smaller) stays as removed. */
  function writeLines(c, sent, user) {
    const old = new Map(linesOf(c.id).map((l) => [l.uid, l]));
    const now = nowStamp();
    const put = db.prepare(`INSERT INTO pos_lines(uid, check_id, pos, item_id, name, category, price, menu_price, qty, note, state, reason, sent, at, by, sent_qty)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(uid) DO UPDATE SET pos = excluded.pos, price = excluded.price, qty = excluded.qty, note = excluded.note, state = excluded.state,
        reason = excluded.reason, sent = excluded.sent, sent_qty = excluded.sent_qty, by = CASE WHEN state = excluded.state THEN by ELSE excluded.by END`);
    const seen = new Set();
    sent.forEach((x, n) => {
      const uid = uidOf(x?.uid);
      if (seen.has(uid)) throw new HttpError(400, 'Hesabda eyni sətir iki dəfə yazılıb');
      seen.add(uid);
      const was = old.get(uid);
      if (was?.state === 'void') { // removed for good; the kitchen may have been told now
        if (x.sent_qty === 0 && was.sent_qty) db.prepare('UPDATE pos_lines SET sent_qty = 0 WHERE uid = ?').run(uid);
        return;
      }
      if (!was && db.prepare('SELECT 1 FROM pos_lines WHERE uid = ?').get(uid)) throw new HttpError(409, 'Bu hesab başqa yerdə dəyişdirilib.', 'check_changed');
      const state = ['ok', 'treat', 'void'].includes(x.state) ? x.state : 'ok';
      const qty = int(x.qty, 'Miqdar', { min: 1, max: 100000 });
      const price = priceOf(x.price);
      const m = x.item_id ? db.prepare('SELECT i.*, c.name AS category FROM menu_items i JOIN menu_categories c ON c.id = i.category_id WHERE i.id = ?').get(int(x.item_id, 'Məhsul')) : null;
      // Another price than the menu's: only for products sold at an open price, or by finance. What was written
      // without internet may have the price the menu had then.
      if (price !== (was?.price ?? m?.price) && !m?.open_price && !can(user, 'finance') && !(isLate() && x.item_id && wasPrice(int(x.item_id, 'Məhsul'), price))) {
        throw new HttpError(403, `${m ? m.name : 'Məhsul'}: qiyməti yalnız rəhbər dəyişə bilər. Menyu yenilənibsə, məhsulu silib yenidən əlavə edin.`, 'price');
      }
      const reason = str(x.reason, 120);
      if (state !== 'ok' && was && was.state !== state && !reason) throw new HttpError(400, 'Səbəbi yazın');
      const sentQty = x.sent_qty === undefined ? was?.sent_qty || (x.sent ? qty : 0) : int(x.sent_qty, 'Miqdar', { min: 0, max: 100000 });
      put.run(uid, c.id, n, was?.item_id ?? m?.id ?? null, was?.name ?? m?.name ?? named(x.name), was?.category ?? m?.category ?? str(x.category, 80), price,
        was ? was.menu_price : m && !m.open_price ? m.price : null, qty, str(x.note, 120), state, reason, sentQty || was?.sent ? 1 : 0, was?.at ?? now, who(user), sentQty);
      if (was && state !== 'void' && qty < was.qty) {
        put.run(`${uid.slice(0, 32)}-${c.rev}${String(n).padStart(3, '0')}`, c.id, n, was.item_id, was.name, was.category, was.price, was.menu_price, was.qty - qty, '', 'void', 'miqdar azaldıldı', was.sent, now, who(user), 0);
      }
    });
    for (const l of old.values()) {
      if (l.state !== 'void' && !seen.has(l.uid)) db.prepare("UPDATE pos_lines SET state = 'void', reason = 'silindi', by = ? WHERE uid = ?").run(who(user), l.uid);
    }
  }

  function takeMoney(c, close, user) {
    const { total, lines } = full(c);
    if (!lines.some((l) => l.state !== 'void')) throw new HttpError(400, 'Hesab boşdur');
    if (int(close.total, 'Yekun', { min: 0 }) !== total) throw new HttpError(409, 'Hesabın məbləği dəyişib. Yoxlayıb yenidən bağlayın.', 'check_changed');
    const pay = { cash: cents(close.cash, 'Nağd', { def: 0 }), card: cents(close.pos, 'POS', { def: 0 }), transfer: cents(close.transfer, 'Köçürmə', { def: 0 }) };
    const paid = pay.cash + pay.card + pay.transfer;
    if (close.unpaid) { // the house pays: staff meal, the owner's guest
      if (paid) throw new HttpError(400, 'Ödənməz hesaba pul yazılmır');
      if (!str(close.reason, 120)) throw new HttpError(400, 'Səbəbi yazın');
      return;
    }
    if (paid > total) throw new HttpError(400, 'Alınan pul hesabdan çoxdur');
    const rest = total - paid;
    if (rest && !close.to_room) throw new HttpError(400, 'Hesab tam ödənilməyib');
    const text = billText(lines);
    const entry = { category: RESTAURANT, by: who(user), stay_id: c.stay_id, check_id: c.id, description: (c.stay_id ? text : [placeOf(c), text].filter(Boolean).join(' · ')).slice(0, 200) };
    for (const [method, amount] of Object.entries(pay)) if (amount) insertTx({ ...entry, type: 'income', amount, method });
    if (!rest) return;
    if (c.stay_id) {
      if (db.prepare('SELECT status FROM stays WHERE id = ?').get(c.stay_id)?.status !== 'in') throw new HttpError(400, 'Qonaq artıq çıxış edib — hesab indi ödənilməlidir.');
      insertTx({ ...entry, type: 'charge', amount: rest });
    } else if (c.reservation_id) {
      if (db.prepare('SELECT status FROM reservations WHERE id = ?').get(c.reservation_id)?.status !== 'checked_in') throw new HttpError(400, 'Qonaq artıq çıxış edib — hesab indi ödənilməlidir.');
      insertTx({ ...entry, type: 'charge', category: 'Yemək və içki', reservation_id: c.reservation_id, amount: rest, description: text.slice(0, 200) });
    } else throw new HttpError(400, 'Otağa yazmaq üçün otağı seçin.');
  }
  const placeOf = (c) => { const f = full(c); return f.room_number ? `Otaq ${f.room_number}` : c.place; };

  /** Reception's discount goes only so far; one a manager has put on the bill stays. */
  function checkDiscount(c, before, user) {
    if (can(user, 'finance')) { db.prepare('UPDATE pos_checks SET discount_ok = ? WHERE id = ?').run(c.discount_pct || c.discount_sum ? 1 : 0, c.id); return; }
    const kept = before && before.discount_pct === c.discount_pct && before.discount_sum === c.discount_sum;
    if (kept && c.discount_ok) return;
    if (c.discount_ok) db.prepare('UPDATE pos_checks SET discount_ok = 0 WHERE id = ?').run(c.id);
    const { gross, discount } = full(c);
    if (discount > Math.ceil((gross * deskLimit()) / 100)) throw new HttpError(403, `Resepşn ən çox ${deskLimit()}% endirim edə bilər. Artığını rəhbər yazmalıdır.`, 'discount');
  }

  /** [id, name] for the bill. Not sent (a page opened before waiters came): as it was. */
  function waiterOf(body, c) {
    if (body.waiter_id === undefined) return [c?.waiter_id ?? null, c?.waiter ?? ''];
    // A waiter who orders from the phone but isn't on the staff list has a name only.
    if (!body.waiter_id) return [null, c && !c.waiter_id && body.waiter === c.waiter ? c.waiter : ''];
    const id = int(body.waiter_id, 'Ofisiant', { min: 1 });
    if (id === c?.waiter_id) return [id, c.waiter];
    const w = waiters().find((x) => x.id === id);
    if (w) return [id, w.name];
    if (isLate()) return [id, str(body.waiter, 80)]; // written without internet, taken off the list meanwhile
    throw new HttpError(400, 'Bu ofisiant siyahıda yoxdur. Başqasını seçin.');
  }

  // Opens, changes, closes ({ close }) or cancels ({ cancel: reason }) a bill.
  route('POST', '/api/pos/checks', 'shift', ({ body, user }) => tx(() => {
    const uid = uidOf(body.uid);
    let c = bill(uid);
    const before = c;
    same(c, int(body.rev, 'rev', { min: 0, def: 0 }));
    if (!Array.isArray(body.lines) || body.lines.length > 300) throw new HttpError(400, 'Yanlış məlumat formatı');
    if (!c && !body.lines.length) throw new HttpError(400, 'Hesab boşdur');
    if (body.close || body.cancel !== undefined) requireOpenShift(user);
    const stay_id = body.stay_id ? int(body.stay_id, 'Qalma', { min: 1 }) : null;
    const reservation_id = !stay_id && body.reservation_id ? int(body.reservation_id, 'Rezervasiya', { min: 1 }) : null;
    if (stay_id && stay_id !== c?.stay_id && db.prepare('SELECT status FROM stays WHERE id = ?').get(stay_id)?.status !== 'in' && !isLate()) throw new HttpError(400, 'Bu qonaq oteldə deyil.');
    if (reservation_id && reservation_id !== c?.reservation_id && db.prepare('SELECT status FROM reservations WHERE id = ?').get(reservation_id)?.status !== 'checked_in' && !isLate()) throw new HttpError(400, 'Bu qonaq oteldə deyil.');
    const pct = int(body.discount_pct, 'Endirim', { min: 0, max: 100, def: 0 });
    const f = [str(body.place, 40), stay_id, reservation_id, int(body.persons, 'Nəfər', { min: 1, max: 99, def: 1 }), str(body.note, 200), pct, pct ? 0 : cents(body.discount_sum, 'Endirim', { def: 0 }), ...waiterOf(body, c)];
    if (!c) {
      db.prepare(`INSERT INTO pos_checks(place, stay_id, reservation_id, persons, note, discount_pct, discount_sum, waiter_id, waiter, uid, opened_at, opened_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(...f, uid, nowStamp(), who(user));
    } else {
      const to = f.at(-1);
      if (c.waiter && to !== c.waiter) db.prepare('INSERT INTO pos_waiter_moves(check_id, from_name, to_name, at, by) VALUES (?, ?, ?, ?, ?)').run(c.id, c.waiter, to, nowStamp(), who(user));
      db.prepare('UPDATE pos_checks SET place = ?, stay_id = ?, reservation_id = ?, persons = ?, note = ?, discount_pct = ?, discount_sum = ?, waiter_id = ?, waiter = ?, rev = rev + 1 WHERE id = ?').run(...f, c.id);
    }
    c = bill(uid);
    writeLines(c, body.lines, user);
    if (body.cancel === undefined) checkDiscount(c, before, user);
    const end = (status, unpaid, reason) => db.prepare('UPDATE pos_checks SET status = ?, unpaid = ?, reason = ?, shift_id = ?, closed_at = ?, closed_by = ? WHERE id = ?')
      .run(status, unpaid, reason, currentShiftId(), nowStamp(), who(user), c.id);
    if (body.cancel !== undefined) {
      const reason = str(body.cancel, 120);
      if (!reason) throw new HttpError(400, 'Səbəbi yazın');
      end('void', 0, reason);
    } else if (body.close) {
      takeMoney(c, body.close, user);
      end('closed', body.close.unpaid ? 1 : 0, body.close.unpaid ? str(body.close.reason, 120) : '');
    }
    return full(bill(uid));
  }));

  // "Hesabı ayır": some lines (or a part of a line) go to a new bill of the same place.
  route('POST', '/api/pos/checks/:uid/split', 'shift', ({ params, body, user }) => tx(() => {
    const c = bill(params.uid);
    if (!c) throw new HttpError(404, 'Hesab tapılmadı');
    same(c, int(body.rev, 'rev'));
    const uid = uidOf(body.new_uid);
    if (bill(uid)) throw new HttpError(409, 'Bu hesab başqa yerdə dəyişdirilib.', 'check_changed');
    const lines = linesOf(c.id).filter((l) => l.state !== 'void');
    const take = (Array.isArray(body.lines) ? body.lines : []).map((x) => {
      const l = lines.find((y) => y.uid === x?.uid);
      if (!l) throw new HttpError(400, 'Sətir tapılmadı');
      return { l, qty: int(x.qty, 'Miqdar', { min: 1, max: l.qty }) };
    });
    if (!take.length) throw new HttpError(400, 'Ayrılacaq sətirləri seçin');
    if (take.reduce((a, x) => a + x.qty, 0) >= lines.reduce((a, l) => a + l.qty, 0)) throw new HttpError(400, 'Köhnə hesabda da bir şey qalmalıdır');
    const id = Number(db.prepare(`INSERT INTO pos_checks(uid, place, stay_id, reservation_id, persons, discount_pct, discount_ok, waiter_id, waiter, opened_at, opened_by) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`)
      .run(uid, c.place, c.stay_id, c.reservation_id, c.discount_pct, c.discount_ok, c.waiter_id, c.waiter, nowStamp(), who(user)).lastInsertRowid);
    take.forEach(({ l, qty }, n) => {
      if (qty === l.qty) { db.prepare('UPDATE pos_lines SET check_id = ? WHERE uid = ?').run(id, l.uid); return; }
      const told = Math.min(qty, l.sent_qty);
      db.prepare('UPDATE pos_lines SET qty = qty - ?, sent_qty = sent_qty - ? WHERE uid = ?').run(qty, told, l.uid);
      db.prepare(`INSERT INTO pos_lines(uid, check_id, pos, item_id, name, category, price, menu_price, qty, note, state, reason, sent, at, by, sent_qty, order_id)
        SELECT ?, ?, pos, item_id, name, category, price, menu_price, ?, note, state, reason, sent, at, by, ?, order_id FROM pos_lines WHERE uid = ?`).run(`${uid.slice(0, 32)}-${n}`, id, qty, told, l.uid);
    });
    db.prepare('UPDATE pos_checks SET rev = rev + 1 WHERE id = ?').run(c.id);
    return { from: full(bill(c.uid)), to: full(bill(uid)) };
  }));

  // A bill closed by mistake: its money is taken back (voided) and it is open again.
  route('POST', '/api/pos/checks/:uid/reopen', 'shift', ({ params, user }) => tx(() => {
    const c = bill(params.uid);
    if (!c) throw new HttpError(404, 'Hesab tapılmadı');
    if (c.status !== 'closed') throw new HttpError(400, 'Bu hesab bağlı deyil.');
    if (c.shift_id !== currentShiftId() && !can(user, 'finance')) throw new HttpError(403, 'Bu hesab bağlanmış növbəyə aiddir. Onu yalnız maliyyə icazəsi olan (menecer, administrator) geri aça bilər.', 'closed_shift');
    assertOnDuty(user);
    for (const t of db.prepare('SELECT * FROM transactions WHERE check_id = ? AND voided = 0').all(c.id)) {
      if (orderPaid(t)) throw new HttpError(400, 'Bu hesabın pulu qonaqdan alınıb. Əvvəlcə ödənişini ləğv edin.');
      if (t.reservation_id && db.prepare('SELECT status FROM reservations WHERE id = ?').get(t.reservation_id)?.status !== 'checked_in') requirePerm(user, 'finance');
      db.prepare('UPDATE transactions SET voided = 1, voided_by = ?, voided_at = ? WHERE id = ?').run(who(user), nowStamp(), t.id);
    }
    db.prepare("UPDATE pos_checks SET status = 'open', unpaid = 0, reason = '', shift_id = NULL, closed_at = NULL, closed_by = NULL, rev = rev + 1 WHERE id = ?").run(c.id);
    return full(bill(c.uid));
  }));

  // ---------------------------------------------------------------- what was sold
  route('GET', '/api/pos/report', 'finance', ({ query }) => {
    const from = date(query.from, 'Başlanğıc tarix');
    const to = date(query.to, 'Son tarix');
    if (to < from) throw new HttpError(400, 'Son tarix başlanğıc tarixdən əvvəl ola bilməz');
    const range = [from, `${to} 99`];
    const checks = db.prepare("SELECT * FROM pos_checks WHERE status = 'closed' AND closed_at >= ? AND closed_at <= ? ORDER BY id").all(...range).map(full);
    const sold = checks.filter((c) => !c.unpaid);
    const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
    const items = new Map();
    for (const l of sold.flatMap((c) => c.lines).filter((x) => x.state === 'ok')) {
      const k = `${l.category}\n${l.name}`;
      const x = items.get(k) || { category: l.category, name: l.name, qty: 0, sum: 0 };
      x.qty += l.qty; x.sum += lineSum(l);
      items.set(k, x);
    }
    const byWaiter = new Map();
    for (const c of sold) {
      const k = c.waiter; // not the id: a deleted person's id can come to somebody new
      const x = byWaiter.get(k) || { name: k, checks: 0, sum: 0 };
      x.checks++; x.sum += c.total;
      byWaiter.set(k, x);
    }
    const odd = db.prepare(`SELECT l.*, c.id AS check_no FROM pos_lines l JOIN pos_checks c ON c.id = l.check_id
      WHERE l.at >= ? AND l.at <= ? AND (l.state != 'ok' OR (l.menu_price IS NOT NULL AND l.menu_price != l.price)) ORDER BY l.at DESC LIMIT 500`).all(...range);
    return {
      checks: sold.length, gross: sum(sold, (c) => c.gross), discount: sum(sold, (c) => c.discount), total: sum(sold, (c) => c.total),
      paid: { cash: sum(sold, (c) => c.paid.cash), card: sum(sold, (c) => c.paid.card), transfer: sum(sold, (c) => c.paid.transfer), room: sum(sold, (c) => c.paid.room) },
      items: [...items.values()].sort((a, b) => b.sum - a.sum),
      waiters: [...byWaiter.values()].sort((a, b) => b.sum - a.sum),
      moves: db.prepare('SELECT m.*, m.check_id AS check_no FROM pos_waiter_moves m WHERE at >= ? AND at <= ? ORDER BY id DESC LIMIT 500').all(...range)
        .map((m) => ({ check_no: m.check_no, at: m.at, by: m.by, from: m.from_name, to: m.to_name, sum: full(db.prepare('SELECT * FROM pos_checks WHERE id = ?').get(m.check_id)).total })),
      lines: odd.map((l) => ({ check_no: l.check_no, at: l.at, by: l.by, name: l.name, qty: l.qty, price: l.price, menu_price: l.menu_price, state: l.state, reason: l.reason, sum: lineSum(l) })),
      discounts: sold.filter((c) => c.discount).map((c) => ({ check_no: c.id, at: c.closed_at, by: c.closed_by, pct: c.discount_pct, sum: c.discount })),
      unpaid: checks.filter((c) => c.unpaid).map((c) => ({ check_no: c.id, at: c.closed_at, by: c.closed_by, reason: c.reason, sum: c.total })),
      cancelled: db.prepare("SELECT * FROM pos_checks WHERE status = 'void' AND closed_at >= ? AND closed_at <= ? ORDER BY id").all(...range).map(full)
        .map((c) => ({ check_no: c.id, at: c.closed_at, by: c.closed_by, reason: c.reason, sum: c.total })),
    };
  });
}
