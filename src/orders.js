// A waiter's order from the phone, instead of the notebook: it goes on the guest's or the table's open bill at once, and
// reception sees it arrive (public/js/alerts.js) until somebody has looked at it. Nothing is printed. The waiter sends
// products and quantities only: prices are the menu's, and money is taken on the sales screen as before.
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
`);

const UID = /^[0-9a-f]{16,40}$/;
const placeName = (c) => (c.room_number ? `Otaq ${c.room_number}` : c.place || 'Otaqsız');
/** An order with its bill's place and its lines as they are now. */
function shape(o) {
  const c = full(db.prepare('SELECT * FROM pos_checks WHERE id = ?').get(o.check_id));
  return { uid: o.uid, at: o.at, by: o.by, waiter: o.waiter, note: o.note, seen_at: o.seen_at, check_uid: c.uid, check_status: c.status, place: placeName(c),
    lines: db.prepare('SELECT uid, name, qty, price, note, state FROM pos_lines WHERE order_id = ? ORDER BY check_id, pos').all(o.id) };
}
const unseen = () => db.prepare(`SELECT o.* FROM pos_orders o JOIN pos_checks c ON c.id = o.check_id WHERE o.seen_at IS NULL AND c.status = 'open' ORDER BY o.id`).all()
  .map(shape).filter((o) => o.lines.some((l) => l.state !== 'void'));
const text = (o) => o.lines.filter((l) => l.state !== 'void').map((l) => `${l.qty === 100 ? '' : `${String(l.qty / 100).replace('.', ',')} × `}${l.name}`).join(', ');

/** Reception hears of orders; the owner only while they run the desk themselves. */
const atDesk = (user) => { const s = openShift(); return can(user, 'shift') && (!user || !can(user, 'finance') || !s || s.opened_by === user.username); };

/** For the phone app: new orders for whoever is at the desk, and "taken in" for the waiter who sent one. */
export function orderAlerts(user) {
  if (atDesk(user)) return unseen().map((o) => ({ key: `order|${o.uid}`, title: `Yeni sifariş: ${o.place}`, text: text(o), url: '#/pos' }));
  if (!can(user, 'orders') || !user) return [];
  return db.prepare('SELECT * FROM pos_orders WHERE by = ? AND seen_at > ? ORDER BY id DESC LIMIT 10').all(user.username, addHours(nowStamp(), -1)).map(shape)
    .map((o) => ({ key: `seen|${o.uid}`, title: `Sifariş qəbul edildi: ${o.place}`, text: text(o), url: '#/order' }));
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
        waiter: c.waiter, total: c.total, lines: c.lines.filter((l) => l.state !== 'void').map(({ name, qty, note }) => ({ name, qty, note })) })),
      mine: db.prepare('SELECT * FROM pos_orders WHERE by = ? AND at > ? ORDER BY id DESC LIMIT 30').all(who(user), addHours(nowStamp(), -16)).map(shape),
    };
  });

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
    const fold = (s) => s.toLocaleLowerCase('az').replace(/\s+/g, ' ');
    return db.prepare("SELECT * FROM pos_checks WHERE status = 'open' AND stay_id IS NULL AND reservation_id IS NULL ORDER BY id DESC").all().find((c) => fold(c.place) === fold(place)) || null;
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
    } else db.prepare('UPDATE pos_checks SET rev = rev + 1 WHERE id = ?').run(c.id);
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

  route('GET', '/api/orders/new', 'shift', ({ query, user }) => (query.card && !atDesk(user) ? [] : unseen()));
  // Looked at: one order, or every order of a bill.
  route('POST', '/api/orders/seen', 'shift', ({ body, user }) => {
    const mark = "UPDATE pos_orders SET seen_at = ?, seen_by = ? WHERE seen_at IS NULL AND ";
    if (body.uid) db.prepare(`${mark} uid = ?`).run(nowStamp(), who(user), str(body.uid, 60));
    else db.prepare(`${mark} check_id = (SELECT id FROM pos_checks WHERE uid = ?)`).run(nowStamp(), who(user), str(body.check_uid, 60));
  });
}
