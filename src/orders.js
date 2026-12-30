// A waiter's order from the phone, instead of the notebook: it goes on the guest's or the table's open bill at once, and
// reception sees it arrive (public/js/alerts.js) until somebody has looked at it. Nothing is printed. The waiter sends
// products and quantities only: prices are the menu's, and money is taken on the sales screen as before.
import crypto from 'node:crypto';
import { db, tx } from './db.js';
import { HttpError, str, int, cents, nowStamp } from './util.js';
import { can } from './auth.js';
import { bill, full, waiters } from './pos.js';
import { activeStays, addHours, openShift } from './shifts.js';

db.exec(`
CREATE TABLE IF NOT EXISTS pos_orders (
  id INTEGER PRIMARY KEY, uid TEXT NOT NULL UNIQUE, check_id INTEGER NOT NULL REFERENCES pos_checks(id),
  at TEXT NOT NULL, by TEXT NOT NULL DEFAULT '', waiter TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  seen_at TEXT, seen_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_pos_orders_new ON pos_orders(seen_at, check_id);
CREATE INDEX IF NOT EXISTS idx_pos_lines_order ON pos_lines(order_id);
CREATE TABLE IF NOT EXISTS pos_requests (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES pos_orders(id), line_uid TEXT NOT NULL,
  was_qty INTEGER NOT NULL, was_note TEXT NOT NULL DEFAULT '', qty INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL, by TEXT NOT NULL DEFAULT '', done_at TEXT, done_by TEXT, result TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_pos_requests_order ON pos_requests(order_id);
`);
// pos_requests: what a waiter wanted changed after sending (qty 0 = taken off). result: '' waiting, 'ok', 'no', 'old' (asked anew).
if (!db.prepare('PRAGMA table_info(pos_orders)').all().some((c) => c.name === 'ready_at')) db.exec('ALTER TABLE pos_orders ADD COLUMN ready_at TEXT; ALTER TABLE pos_orders ADD COLUMN ready_by TEXT;');
// bill_state: '' | 'asked' (the waiter wants the bill printed) | 'given' (reception has printed it).
if (!db.prepare('PRAGMA table_info(pos_checks)').all().some((c) => c.name === 'bill_state')) {
  db.exec("ALTER TABLE pos_checks ADD COLUMN bill_state TEXT NOT NULL DEFAULT ''; ALTER TABLE pos_checks ADD COLUMN bill_at TEXT; ALTER TABLE pos_checks ADD COLUMN bill_by TEXT;");
}

const UID = /^[0-9a-f]{16,40}$/;
const placeName = (c) => (c.room_number ? `Otaq ${c.room_number}` : c.place || 'Otaqsız');
/** An order with its bill's place and its lines as they are now. */
function shape(o) {
  const c = full(db.prepare('SELECT * FROM pos_checks WHERE id = ?').get(o.check_id));
  const lines = db.prepare(`SELECT l.uid, l.name, l.qty, l.price, l.note, l.state, l.sent_qty, COALESCE(i.station, n.station, 'kitchen') AS station
    FROM pos_lines l LEFT JOIN (SELECT m.id, COALESCE(m.station, k.station) AS station FROM menu_items m JOIN menu_categories k ON k.id = m.category_id) i ON i.id = l.item_id
      LEFT JOIN (SELECT name, MAX(station) AS station FROM menu_categories GROUP BY name) n ON n.name = l.category
    WHERE l.order_id = ? ORDER BY l.check_id, l.pos`).all(o.id);
  return { uid: o.uid, at: o.at, by: o.by, waiter: o.waiter, note: o.note, seen_at: o.seen_at, ready_at: o.ready_at, check_uid: c.uid, check_status: c.status, place: placeName(c),
    status: statusOf(o, c, lines), lines: lines.map(({ station, sent_qty, ...l }) => l) };
}
/** How far an order is: sent → seen (taken in) → printed (the kitchen and the bar have it) → ready; or closed, gone. */
function statusOf(o, c, lines) {
  const live = lines.filter((l) => l.state !== 'void');
  if (!live.length || c.status === 'void') return 'gone';
  if (c.status === 'closed') return 'closed';
  if (o.ready_at) return 'ready';
  const told = live.filter((l) => l.station);
  if (told.length && told.every((l) => l.sent_qty >= l.qty)) return 'printed';
  return o.seen_at ? 'seen' : 'sent';
}
/** What was asked to be changed in an order, the newest of each line. */
const requestsOf = (o) => db.prepare(`SELECT r.id, r.line_uid, r.was_qty, r.was_note, r.qty, r.note, r.at, r.done_at, r.result, l.name FROM pos_requests r JOIN pos_lines l ON l.uid = r.line_uid
  WHERE r.order_id = ? AND r.result != 'old' ORDER BY r.id`).all(o.id);
const unseen = () => db.prepare(`SELECT o.* FROM pos_orders o JOIN pos_checks c ON c.id = o.check_id WHERE o.seen_at IS NULL AND c.status = 'open' ORDER BY o.id`).all()
  .map(shape).filter((o) => o.lines.some((l) => l.state !== 'void'));
const text = (o) => o.lines.filter((l) => l.state !== 'void').map((l) => `${l.qty === 100 ? '' : `${String(l.qty / 100).replace('.', ',')} × `}${l.name}`).join(', ');

/** What waiters ask of the desk: changes to orders it has taken in, bills to print. */
const deskList = () => ({
  requests: db.prepare(`SELECT r.id, r.at, r.qty, r.note, l.qty AS was_qty, l.note AS was_note, l.name, l.sent_qty > 0 AS sent, l.check_id, o.waiter FROM pos_requests r JOIN pos_orders o ON o.id = r.order_id
    JOIN pos_lines l ON l.uid = r.line_uid JOIN pos_checks c ON c.id = l.check_id WHERE r.result = '' AND l.state != 'void' AND c.status = 'open' ORDER BY r.id`).all()
    .map(({ check_id, ...r }) => { const c = full(db.prepare('SELECT * FROM pos_checks WHERE id = ?').get(check_id)); return { ...r, check_uid: c.uid, place: placeName(c) }; }),
  bills: db.prepare("SELECT * FROM pos_checks WHERE status = 'open' AND bill_state = 'asked' ORDER BY bill_at").all().map(full).map((c) => ({ check_uid: c.uid, place: placeName(c), at: c.bill_at, by: c.bill_by, total: c.total })),
});

/** Reception hears of orders; the owner only while they run the desk themselves. */
const atDesk = (user) => { const s = openShift(); return can(user, 'shift') && (!user || !can(user, 'finance') || !s || s.opened_by === user.username); };

/** For the phone app: new orders for whoever is at the desk, and "taken in" for the waiter who sent one. */
export function orderAlerts(user) {
  if (atDesk(user)) {
    const d = deskList();
    return [...unseen().map((o) => ({ key: `order|${o.uid}`, title: `Yeni sifariş: ${o.place}`, text: text(o), url: '#/pos' })),
      ...d.bills.map((b) => ({ key: `bill|${b.check_uid}|${b.at}`, title: `Hesab istəyir: ${b.place}`, text: `Ofisiant: ${b.by}`, url: '#/pos' })),
      ...d.requests.map((r) => ({ key: `ask|${r.id}`, title: `${r.qty ? 'Dəyişiklik' : 'Ləğv'} sorğusu: ${r.place}`, text: `${r.name} · ${r.waiter}`, url: '#/pos' }))];
  }
  if (!can(user, 'orders') || !user) return [];
  const lately = addHours(nowStamp(), -1);
  return db.prepare('SELECT * FROM pos_orders WHERE by = ? AND (seen_at > ? OR ready_at > ?) ORDER BY id DESC LIMIT 10').all(user.username, lately, lately).map(shape).filter((o) => o.status !== 'gone')
    .map((o) => (o.ready_at ? { key: `cooked|${o.uid}`, title: `Hazırdır: ${o.place}`, text: text(o), url: '#/order' }
      : { key: `seen|${o.uid}`, title: `Sifariş qəbul edildi: ${o.place}`, text: text(o), url: '#/order' }));
}

export function registerOrderRoutes({ route, who, forbidden }) {
  const mayOrder = (user) => { if (!can(user, 'orders') && !can(user, 'shift')) throw forbidden(); };

  // Everything the waiter's screen shows. Rooms by number: names stay at the desk.
  route('GET', '/api/orders/screen', 'any', ({ user }) => {
    mayOrder(user);
    const rooms = [
      ...activeStays().map((s) => ({ stay_id: s.id, number: s.room_number, persons: s.persons })),
      ...db.prepare(`SELECT v.id AS reservation_id, r.number, v.adults + v.children AS persons FROM reservations v JOIN rooms r ON r.id = v.room_id WHERE v.status = 'checked_in'`).all(),
    ].sort((a, b) => a.number.localeCompare(b.number, 'az', { numeric: true }));
    const items = db.prepare('SELECT id, category_id, name, price, open_price FROM menu_items WHERE active = 1 ORDER BY sort, id').all();
    const used = new Set(items.map((i) => i.category_id));
    return {
      rooms, items, categories: db.prepare('SELECT id, name FROM menu_categories ORDER BY sort, id').all().filter((c) => used.has(c.id)),
      open: db.prepare("SELECT * FROM pos_checks WHERE status = 'open' ORDER BY id DESC").all().map(full).map((c) => ({ uid: c.uid, place: placeName(c), stay_id: c.stay_id, reservation_id: c.reservation_id,
        waiter: c.waiter, total: c.total, bill_state: c.bill_state, bill_at: c.bill_at, lines: c.lines.filter((l) => l.state !== 'void').map(({ name, qty, note }) => ({ name, qty, note })) })),
      mine: db.prepare('SELECT * FROM pos_orders WHERE by = ? AND at > ? ORDER BY id DESC LIMIT 30').all(who(user), addHours(nowStamp(), -16)).map((o) => ({ ...shape(o), requests: requestsOf(o) })),
      // What is ordered most, for the first tab of the menu; tables waiters have served lately.
      often: db.prepare("SELECT item_id FROM pos_lines WHERE state != 'void' AND at > ? AND item_id IS NOT NULL GROUP BY item_id ORDER BY COUNT(*) DESC, item_id LIMIT 30")
        .all(addHours(nowStamp(), -24 * 30)).map((x) => x.item_id).filter((id) => items.some((i) => i.id === id)).slice(0, 12),
      tables: recentTables(),
    };
  });

  const foldPlace = (s) => s.toLocaleLowerCase('az').replace(/\s+/g, ' ');
  function recentTables() {
    const out = new Map();
    for (const { place } of db.prepare(`SELECT c.place FROM pos_orders o JOIN pos_checks c ON c.id = o.check_id
      WHERE c.stay_id IS NULL AND c.reservation_id IS NULL AND c.place != '' AND o.at > ? ORDER BY o.id DESC LIMIT 200`).all(addHours(nowStamp(), -24 * 14))) if (!out.has(foldPlace(place))) out.set(foldPlace(place), place);
    return [...out.values()].slice(0, 12).sort((a, b) => a.localeCompare(b, 'az', { numeric: true }));
  }

  /** The open bill this order belongs on, or null. */
  function billOf(body, place) {
    if (body.check_uid) {
      const c = bill(body.check_uid);
      if (c?.status !== 'open') throw new HttpError(409, 'Bu hesab artıq bağlanıb. Yeri yenidən seçin.', 'check_closed');
      return c;
    }
    const at = (field, id) => db.prepare(`SELECT * FROM pos_checks WHERE ${field} = ? AND status = 'open' ORDER BY id DESC LIMIT 1`).get(id) || null;
    if (body.stay_id) {
      const id = int(body.stay_id, 'Otaq', { min: 1 });
      if (db.prepare('SELECT status FROM stays WHERE id = ?').get(id)?.status !== 'in') throw new HttpError(409, 'Bu otağın qonağı çıxıb. Yeri yenidən seçin.', 'guest_left');
      return at('stay_id', id);
    }
    if (body.reservation_id) {
      const id = int(body.reservation_id, 'Otaq', { min: 1 });
      if (db.prepare('SELECT status FROM reservations WHERE id = ?').get(id)?.status !== 'checked_in') throw new HttpError(409, 'Bu otağın qonağı çıxıb. Yeri yenidən seçin.', 'guest_left');
      return at('reservation_id', id);
    }
    if (!place) throw new HttpError(400, 'Otağı və ya masanı seçin');
    return db.prepare("SELECT * FROM pos_checks WHERE status = 'open' AND stay_id IS NULL AND reservation_id IS NULL ORDER BY id DESC").all().find((c) => foldPlace(c.place) === foldPlace(place)) || null;
  }

  route('POST', '/api/orders', 'any', ({ body, user }) => tx(() => {
    mayOrder(user);
    if (typeof body.uid !== 'string' || !UID.test(body.uid)) throw new HttpError(400, 'Sifarişin nömrəsi düzgün deyil');
    // Sent again after a lost connection: it is there already.
    const known = db.prepare('SELECT * FROM pos_orders WHERE uid = ?').get(body.uid);
    if (known) return shape(known);
    if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > 100) throw new HttpError(400, 'Məhsul seçin');
    const place = str(body.place, 40);
    const staff = user && db.prepare('SELECT id, name FROM staff WHERE user_id = ?').get(user.id);
    const name = staff?.name || who(user);
    const now = nowStamp();
    let c = billOf(body, place);
    if (!c) {
      const id = db.prepare(`INSERT INTO pos_checks(uid, place, stay_id, reservation_id, persons, waiter_id, waiter, opened_at, opened_by) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`)
        .run(body.uid, body.stay_id || body.reservation_id ? '' : place, body.stay_id || null, body.stay_id ? null : body.reservation_id || null,
          ...(staff && waiters().some((w) => w.id === staff.id) ? [staff.id, name] : [null, can(user, 'shift') ? '' : name]), now, who(user)).lastInsertRowid;
      c = db.prepare('SELECT * FROM pos_checks WHERE id = ?').get(id);
    } else db.prepare("UPDATE pos_checks SET rev = rev + 1, bill_state = '' WHERE id = ?").run(c.id); // a bill asked for before is no longer the whole
    const orderId = db.prepare('INSERT INTO pos_orders(uid, check_id, at, by, waiter, note) VALUES (?, ?, ?, ?, ?, ?)')
      .run(body.uid, c.id, now, who(user), name, str(body.note, 200)).lastInsertRowid;
    const from = db.prepare('SELECT COALESCE(MAX(pos), -1) + 1 AS n FROM pos_lines WHERE check_id = ?').get(c.id).n;
    const put = db.prepare(`INSERT INTO pos_lines(uid, check_id, pos, item_id, name, category, price, menu_price, qty, note, at, by, order_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    body.lines.forEach((x, n) => {
      const m = db.prepare('SELECT i.*, k.name AS category FROM menu_items i JOIN menu_categories k ON k.id = i.category_id WHERE i.id = ? AND i.active = 1').get(int(x?.item_id, 'Məhsul', { min: 1 }));
      if (!m) throw new HttpError(409, 'Seçilən məhsullardan biri artıq menyuda yoxdur. Səhifəni yeniləyin.', 'item_gone');
      const asks = m.open_price && !m.price;
      const price = asks ? cents(x.price, `${m.name}: qiymət`, { def: 0 }) : m.price;
      if (asks && !price) throw new HttpError(400, `${m.name}: qiyməti yazın`);
      put.run(`${body.uid}-${n}`, c.id, from + n, m.id, m.name, m.category, price, m.open_price ? null : m.price, int(x.qty, 'Miqdar', { min: 1, max: 100000 }), str(x.note, 120), now, who(user), orderId);
    });
    return shape(db.prepare('SELECT * FROM pos_orders WHERE id = ?').get(orderId));
  }));

  // A mistake is taken back by the waiter while nobody at the desk has looked at the order yet.
  route('POST', '/api/orders/:uid/cancel', 'any', ({ params, body, user }) => tx(() => {
    mayOrder(user);
    const o = db.prepare('SELECT * FROM pos_orders WHERE uid = ? AND by = ?').get(params.uid, who(user));
    if (!o) throw new HttpError(404, 'Sifariş tapılmadı');
    const c = db.prepare('SELECT * FROM pos_checks WHERE id = ?').get(o.check_id);
    if (o.seen_at || c.status !== 'open') throw new HttpError(409, 'Resepşn bu sifarişi artıq qəbul edib. Dəyişmək üçün ona deyin.', 'order_seen');
    const lines = db.prepare("SELECT uid FROM pos_lines WHERE order_id = ? AND state != 'void'").all(o.id).filter((l) => !body.line || l.uid === body.line);
    if (!lines.length) throw new HttpError(404, 'Sətir tapılmadı');
    for (const l of lines) db.prepare("UPDATE pos_lines SET state = 'void', reason = 'ofisiant geri götürdü', by = ? WHERE uid = ?").run(who(user), l.uid);
    const empty = !db.prepare("SELECT 1 FROM pos_lines WHERE check_id = ? AND state != 'void'").get(c.id);
    db.prepare('UPDATE pos_checks SET rev = rev + 1 WHERE id = ?').run(c.id);
    if (empty) db.prepare("UPDATE pos_checks SET status = 'void', reason = 'ofisiant geri götürdü', closed_at = ?, closed_by = ? WHERE id = ?").run(nowStamp(), who(user), c.id);
    return shape(o);
  }));

  /** Writes a waiter's change into the bill. What the kitchen was told stays on the line, so the next slip says the difference. */
  function apply(r, user) {
    const l = db.prepare('SELECT * FROM pos_lines WHERE uid = ?').get(r.line_uid);
    const c = db.prepare('SELECT * FROM pos_checks WHERE id = ?').get(l.check_id);
    if (c.status !== 'open') throw new HttpError(409, 'Bu hesab artıq bağlanıb.', 'check_closed');
    if (l.state === 'void') throw new HttpError(409, 'Bu məhsul artıq hesabda yoxdur.', 'line_gone');
    const copy = (more) => {
      const row = { ...l, uid: crypto.randomBytes(16).toString('hex'), at: nowStamp(), by: who(user), sent: 0, sent_qty: 0, ...more };
      const cols = Object.keys(row);
      db.prepare(`INSERT INTO pos_lines(${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(row));
    };
    const off = (reason) => db.prepare("UPDATE pos_lines SET state = 'void', reason = ?, by = ? WHERE uid = ?").run(reason, who(user), l.uid);
    if (!r.qty) off('ofisiant ləğv etdi');
    else if (r.note !== l.note && l.sent_qty) { copy({ qty: r.qty, note: r.note }); off('ofisiant dəyişdi'); } // made another way: the old one is called off
    else {
      db.prepare('UPDATE pos_lines SET qty = ?, note = ? WHERE uid = ?').run(r.qty, r.note, l.uid);
      if (r.qty < l.qty) copy({ qty: l.qty - r.qty, note: '', state: 'void', reason: 'ofisiant azaltdı' });
    }
    db.prepare("UPDATE pos_checks SET rev = rev + 1, bill_state = '' WHERE id = ?").run(c.id);
    db.prepare('UPDATE pos_orders SET ready_at = NULL WHERE id = ? AND ready_at IS NOT NULL AND ? > ?').run(r.order_id, r.qty, l.qty);
    // Nothing left and the kitchen was told nothing: the bill goes too. Otherwise the desk still has a slip to print.
    if (!db.prepare("SELECT 1 FROM pos_lines WHERE check_id = ? AND (state != 'void' OR sent_qty > 0)").get(c.id)) {
      db.prepare("UPDATE pos_checks SET status = 'void', reason = 'ofisiant ləğv etdi', closed_at = ?, closed_by = ? WHERE id = ?").run(nowStamp(), who(user), c.id);
    }
  }
  const settle = (r, result, user) => db.prepare('UPDATE pos_requests SET result = ?, done_at = ?, done_by = ? WHERE id = ?').run(result, nowStamp(), who(user), r.id);

  // After sending: written at once while nobody has taken the order in, otherwise reception is asked. Both are kept.
  route('POST', '/api/orders/:uid/request', 'any', ({ params, body, user }) => tx(() => {
    mayOrder(user);
    const o = db.prepare('SELECT * FROM pos_orders WHERE uid = ? AND by = ?').get(params.uid, who(user));
    if (!o) throw new HttpError(404, 'Sifariş tapılmadı');
    if (!Array.isArray(body.changes) || body.changes.length > 100) throw new HttpError(400, 'Yanlış məlumat formatı');
    let n = 0;
    const ask = o.seen_at || db.prepare('SELECT 1 FROM pos_lines WHERE order_id = ? AND sent_qty > 0').get(o.id);
    for (const x of body.changes) {
      const l = db.prepare("SELECT l.*, c.status FROM pos_lines l JOIN pos_checks c ON c.id = l.check_id WHERE l.uid = ? AND l.order_id = ? AND l.state != 'void'").get(str(x?.line, 60), o.id);
      if (!l) throw new HttpError(409, 'Bu məhsul artıq hesabda yoxdur. Səhifəni yeniləyin.', 'line_gone');
      if (l.status !== 'open') throw new HttpError(409, 'Bu hesab artıq bağlanıb.', 'check_closed');
      const qty = int(x.qty, 'Miqdar', { min: 0, max: 100000 });
      const note = x.note === undefined ? l.note : str(x.note, 120);
      if (qty === l.qty && note === l.note) continue;
      db.prepare("UPDATE pos_requests SET result = 'old' WHERE line_uid = ? AND result = ''").run(l.uid);
      const id = db.prepare('INSERT INTO pos_requests(order_id, line_uid, was_qty, was_note, qty, note, at, by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(o.id, l.uid, l.qty, l.note, qty, note, nowStamp(), who(user)).lastInsertRowid;
      const r = db.prepare('SELECT * FROM pos_requests WHERE id = ?').get(id);
      if (!ask) { apply(r, user); settle(r, 'ok', user); }
      n++;
    }
    if (!n) throw new HttpError(400, 'Heç nə dəyişdirilməyib');
    return { applied: !ask };
  }));

  // What the desk has to do for the waiters: changes asked for, bills asked for, orders not brought out yet.
  route('GET', '/api/orders/desk', 'shift', () => ({ ...deskList(),
    cooking: db.prepare("SELECT o.* FROM pos_orders o JOIN pos_checks c ON c.id = o.check_id WHERE c.status = 'open' AND o.ready_at IS NULL AND o.at > ? ORDER BY o.id").all(addHours(nowStamp(), -6)).map(shape)
      .filter((o) => o.status === 'seen' || o.status === 'printed'),
  }));
  route('POST', '/api/orders/requests/:id', 'shift', ({ params, body, user }) => tx(() => {
    const r = db.prepare('SELECT * FROM pos_requests WHERE id = ?').get(int(params.id, 'Sorğu', { min: 1 }));
    if (!r) throw new HttpError(404, 'Sorğu tapılmadı');
    if (r.result) throw new HttpError(409, 'Bu sorğuya artıq baxılıb.', 'request_done');
    if (body.accept) apply(r, user);
    settle(r, body.accept ? 'ok' : 'no', user);
  }));
  route('POST', '/api/orders/:uid/ready', 'shift', ({ params, user }) => {
    const n = db.prepare('UPDATE pos_orders SET ready_at = ?, ready_by = ?, seen_at = COALESCE(seen_at, ?), seen_by = COALESCE(seen_by, ?) WHERE uid = ?').run(nowStamp(), who(user), nowStamp(), who(user), params.uid).changes;
    if (!n) throw new HttpError(404, 'Sifariş tapılmadı');
  });
  // The guest wants to pay: the waiter asks, reception prints (given).
  route('POST', '/api/orders/bill', 'any', ({ body, user }) => {
    mayOrder(user);
    const c = bill(body.check_uid);
    if (c?.status !== 'open') throw new HttpError(409, 'Bu hesab artıq bağlanıb.', 'check_closed');
    if (body.given) {
      if (!can(user, 'shift')) throw forbidden();
      db.prepare("UPDATE pos_checks SET bill_state = 'given', bill_at = ? WHERE id = ? AND bill_state = 'asked'").run(nowStamp(), c.id);
      return;
    }
    if (!full(c).lines.some((l) => l.state !== 'void')) throw new HttpError(400, 'Hesab boşdur');
    db.prepare("UPDATE pos_checks SET bill_state = 'asked', bill_at = ?, bill_by = ? WHERE id = ?").run(nowStamp(), who(user), c.id);
  });

  route('GET', '/api/orders/new', 'shift', ({ query, user }) => (query.card && !atDesk(user) ? [] : unseen()));
  // Looked at: one order, or every order of a bill.
  route('POST', '/api/orders/seen', 'shift', ({ body, user }) => {
    const mark = "UPDATE pos_orders SET seen_at = ?, seen_by = ? WHERE seen_at IS NULL AND ";
    if (body.uid) db.prepare(`${mark} uid = ?`).run(nowStamp(), who(user), str(body.uid, 60));
    else db.prepare(`${mark} check_id = (SELECT id FROM pos_checks WHERE uid = ?)`).run(nowStamp(), who(user), str(body.check_uid, 60));
  });
}
