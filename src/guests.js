// Guests: one row per person, linked from every 12-hour stay and reservation they had.
// - A guest is recognised by their ID document (FİN / passport) or phone number, not by name: two people can
//   share a name. Without either, a name matches only a guest who has no phone or document either.
// - Signals reception sees when picking a returning guest: visit count, regular (DM), blacklist with reason,
//   and a note ("siqaretsiz otaq").
// - Reception only searches (a few letters at least, a handful of results). The full list, spending, history,
//   blacklisting and export need the 'guests' permission (administrator, manager).
// Who did what: reservations keep created_by, checked_in_by (+ the shift), checked_out_by, status_by;
// 12-hour stays keep created_by (already) and ended_by.
import { db, tx } from './db.js';
import { HttpError, nowStamp, str, int, foldText, limited, phoneNo, finNo, isLate } from './util.js';
import { can } from './auth.js';
import { filesOfGuest } from './files.js';

/** Tables and columns, then (once) guests from what was recorded so far. Called by shifts.js after it has
 * created the stays table. */
export function initGuests() {
db.exec(`
CREATE TABLE IF NOT EXISTS guests (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL,
  phone            TEXT    NOT NULL DEFAULT '',
  phone_key        TEXT    NOT NULL DEFAULT '',
  id_document      TEXT    NOT NULL DEFAULT '',
  doc_key          TEXT    NOT NULL DEFAULT '',
  email            TEXT    NOT NULL DEFAULT '',
  regular          INTEGER NOT NULL DEFAULT 0,
  blacklisted      INTEGER NOT NULL DEFAULT 0,
  blacklist_reason TEXT    NOT NULL DEFAULT '',
  notes            TEXT    NOT NULL DEFAULT '',
  created_at       TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  created_by       TEXT    NOT NULL DEFAULT '',
  updated_at       TEXT,
  updated_by       TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_guests_phone ON guests(phone_key);
CREATE INDEX IF NOT EXISTS idx_guests_doc ON guests(doc_key);
`);
const addCols = (table, cols) => {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const [name, def] of cols) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
};
// name_key: the name as it is searched (see foldText); filled for guests recorded before it existed.
// fin: the personal code; stays the same when the card is renewed, so it recognises a guest best.
addCols('guests', [['name_key', "TEXT NOT NULL DEFAULT ''"], ['fin', "TEXT NOT NULL DEFAULT ''"]]);
db.exec('CREATE INDEX IF NOT EXISTS idx_guests_fin ON guests(fin)');
db.exec('CREATE INDEX IF NOT EXISTS idx_guests_name ON guests(name_key)');
const unkeyed = db.prepare(`SELECT id, name FROM guests WHERE name_key = '' AND name != ''`).all();
if (unkeyed.length) tx(() => {
  const set = db.prepare('UPDATE guests SET name_key = ? WHERE id = ?');
  for (const g of unkeyed) set.run(foldText(g.name), g.id);
});
addCols('stays', [['guest_id', 'INTEGER REFERENCES guests(id)'], ['ended_by', "TEXT NOT NULL DEFAULT ''"]]);
addCols('reservations', [
  ['guest_id', 'INTEGER REFERENCES guests(id)'],
  ['created_by', "TEXT NOT NULL DEFAULT ''"],
  ['checked_in_by', "TEXT NOT NULL DEFAULT ''"],
  ['checkin_shift_id', 'INTEGER'],
  ['checked_out_by', "TEXT NOT NULL DEFAULT ''"],
  ['status_by', "TEXT NOT NULL DEFAULT ''"],
  ['status_at', 'TEXT'],
]);
db.exec('CREATE INDEX IF NOT EXISTS idx_stays_guest ON stays(guest_id); CREATE INDEX IF NOT EXISTS idx_res_guest ON reservations(guest_id);');
importExisting();
}

/** "+994 50 123-45-67" and "050 123 45 67" are the same number: compare the last 9 digits. */
export const phoneKey = (p) => String(p || '').replace(/\D/g, '').slice(-9);
/** Part of a number typed in a search: "055 99" → "5599" (the trunk 0 and country code are not stored). */
const phonePart = (q) => String(q || '').replace(/\D/g, '').replace(/^(00994|994|0)/, '');
/** "aa 1234567" → "AA1234567"; Latin and Azerbaijani letters, digits only. */
export const docKey = (d) => String(d || '').toLocaleUpperCase('az').replace(/[^0-9A-ZƏÖÜÇŞĞİ]/g, '');
const nameKey = (n) => String(n || '').trim().toLocaleLowerCase('az').replace(/\s+/g, ' ');

/** The guest with this FİN (also where it was typed into the document field), or null. */
export const guestByFin = (fin) => (fin && db.prepare(`SELECT * FROM guests WHERE fin = ? OR (fin = '' AND doc_key = ?) ORDER BY fin = '' LIMIT 1`).get(fin, fin)) || null;
/** Reception corrected the FİN of this guest. */
export const setFin = (id, fin) => db.prepare('UPDATE guests SET fin = ? WHERE id = ? AND blacklisted = 0').run(fin, id);

const words = (n) => foldText(n).split(' ').filter((w) => w.length > 1);
const near = (a, b) => { // one letter written differently, in a word long enough for that to be a slip
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
};
/** Can these be one person's name? "Elvin" and "Elvin Əliyev" can, "Aydın" and "Vüqar" can't. */
export const sameMan = (a, b) => { const x = words(a); const y = words(b); return !x.length || !y.length || x.some((p) => y.some((q) => near(p, q))); };

function findGuest({ phone, id_document, name, fin }) {
  const byFin = guestByFin(fin);
  if (byFin) return byFin;
  const dk = docKey(id_document);
  if (dk.length >= 5) {
    const g = db.prepare('SELECT * FROM guests WHERE doc_key = ? ORDER BY id LIMIT 1').get(dk);
    if (g) return g;
  }
  const pk = phoneKey(phone);
  if (pk.length >= 7) {
    // A family or an office has one number: the guest is the one whose name fits. A blacklisted
    // guest's number stops reception under any name; the manager decides.
    const g = db.prepare('SELECT * FROM guests WHERE phone_key = ? ORDER BY id').all(pk).find((x) => x.blacklisted || sameMan(x.name, name));
    if (g) return g;
  }
  if (dk.length < 5 && pk.length < 7 && nameKey(name)) {
    // SQLite's lower() doesn't know Azerbaijani letters, so names are compared here.
    return db.prepare(`SELECT * FROM guests WHERE name_key = ? AND phone_key = '' AND doc_key = '' ORDER BY id`).all(foldText(name))
      .find((g) => nameKey(g.name) === nameKey(name)) || null;
  }
  return null;
}

/**
 * The guest for a stay or reservation: the one picked in the form (guest_id), else one recognised by document
 * or phone, else a new guest. Details the guest record lacks are filled in from the form; regular (DM) is
 * only ever turned on here (turning it off is done on the guest's page).
 */
export function resolveGuest({ guest_id, name, phone = '', id_document = '', email = '', regular = false, fin = '' }, by = '') {
  let g = guest_id ? db.prepare('SELECT * FROM guests WHERE id = ?').get(int(guest_id, 'Qonaq', { min: 1 })) : null;
  if (!g) g = findGuest({ phone, id_document, name, fin });
  // The number may be shared (a family, an agency): another FİN is another person.
  if (g && !guest_id && fin && g.fin && g.fin !== fin) g = null;
  if (!g) {
    const { lastInsertRowid } = db.prepare(`INSERT INTO guests(name, name_key, phone, phone_key, id_document, doc_key, email, regular, created_at, created_by, fin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(name, foldText(name), phone, phoneKey(phone), id_document, docKey(id_document), email, regular ? 1 : 0, nowStamp(), by, fin);
    return Number(lastInsertRowid);
  }
  const fill = {
    phone: g.phone || phone, id_document: g.id_document || id_document, email: g.email || email,
    regular: g.regular || (regular ? 1 : 0), fin: g.fin || fin,
  };
  db.prepare(`UPDATE guests SET phone = ?, phone_key = ?, id_document = ?, doc_key = ?, email = ?, regular = ?, fin = ? WHERE id = ?`)
    .run(fill.phone, phoneKey(fill.phone), fill.id_document, docKey(fill.id_document), fill.email, fill.regular, fill.fin, g.id);
  return g.id;
}

/**
 * Reception corrects the name, phone or document on a 12-hour stay. Returns the guest the stay belongs to:
 * - the new document or number is another known guest's → that guest;
 * - otherwise it is a correction of the same guest (their only visit, or the name is unchanged): their record
 *   is put right too, so the ID photos stay with them. A blacklisted guest's record is never rewritten here;
 * - a different name on a guest who has been here before → a new guest.
 * id_document undefined: not on the form.
 */
export function correctGuest(guestId, before, { name, phone, id_document, fin }, by = '') {
  const cur = guestId ? db.prepare('SELECT * FROM guests WHERE id = ?').get(guestId) : null;
  const changedDoc = id_document !== undefined && id_document !== (cur?.id_document ?? '');
  if (cur && name === before.guest_name && phone === before.phone && !changedDoc && (!fin || fin === cur.fin)) return cur.id;
  const match = findGuest({ phone, id_document, name, fin });
  if (!cur || (match && match.id !== cur.id)) return resolveGuest({ guest_id: match?.id, name, phone, id_document, fin }, by);
  if (cur.blacklisted) return cur.id;
  const uses = db.prepare('SELECT (SELECT COUNT(*) FROM stays WHERE guest_id = ?) + (SELECT COUNT(*) FROM reservations WHERE guest_id = ?) AS n').get(cur.id, cur.id).n;
  if (!match && uses > 1 && foldText(name) !== foldText(cur.name)) return resolveGuest({ name, phone, id_document, fin }, by);
  const next = {
    name: uses <= 1 ? name : cur.name,
    phone: phone !== before.phone && (phone || uses <= 1) ? phone : cur.phone,
    doc: changedDoc ? id_document : cur.id_document,
  };
  db.prepare('UPDATE guests SET name = ?, name_key = ?, phone = ?, phone_key = ?, id_document = ?, doc_key = ? WHERE id = ?')
    .run(next.name, foldText(next.name), next.phone, phoneKey(next.phone), next.doc, docKey(next.doc), cur.id);
  return cur.id;
}

/** A guest becomes regular (DM) by themselves on this visit: no button for it at reception. */
export const DM_VISITS = 3;

/**
 * Called after a 12-hour stay is written or a reservation is checked in: from the DM_VISITS-th visit on the
 * guest is marked regular, and the mark shows on their rows of the shift sheet. Returns the guest's DM mark.
 */
export function autoRegular(guestId) {
  if (!guestId) return 0;
  const g = db.prepare(`SELECT g.regular, ${VISITS} AS visits FROM guests g WHERE g.id = ?`).get(guestId);
  if (!g) return 0;
  if (!g.regular && g.visits >= DM_VISITS) {
    db.prepare('UPDATE guests SET regular = 1 WHERE id = ?').run(guestId);
    db.prepare('UPDATE stays SET regular = 1 WHERE guest_id = ?').run(guestId);
    return 1;
  }
  return g.regular;
}

/** "Do not rent": reception is stopped; administrator / manager / finance may still go ahead with force. */
export function assertNotBlacklisted(guestId, user, force = false) {
  const g = guestId && db.prepare('SELECT name, blacklisted, blacklist_reason FROM guests WHERE id = ?').get(guestId);
  if (!g || !g.blacklisted) return;
  const why = g.blacklist_reason ? ` Səbəb: ${g.blacklist_reason}.` : '';
  if (force && (can(user, 'guests') || can(user, 'finance'))) return;
  throw new HttpError(409, `${g.name} qara siyahıdadır.${why} Yerləşdirmək üçün rəhbərin icazəsi lazımdır.`, 'blacklisted');
}

/**
 * A guest written as new who may be somebody on the blacklist with another number: the same full name.
 * Reception is asked once; answering "başqa adamdır" goes on.
 */
export function assertNotAlike(guestId, user, answered = false) {
  if (answered || isLate()) return;
  const g = db.prepare('SELECT id, name, blacklisted FROM guests WHERE id = ?').get(guestId);
  if (!g || g.blacklisted || db.prepare(`SELECT ${VISITS} AS n FROM guests g WHERE g.id = ?`).get(g.id).n > 0) return;
  const key = (n) => words(n).sort().join(' ');
  const mine = key(g.name);
  const like = mine.includes(' ') && db.prepare('SELECT id, name, blacklist_reason FROM guests WHERE blacklisted = 1 AND id != ?').all(g.id)
    .find((b) => key(b.name) === mine);
  if (!like) return;
  throw new HttpError(409, `Qara siyahıda oxşar qonaq var: ${like.name}${like.blacklist_reason ? ` (${like.blacklist_reason})` : ''}.`, 'like_blacklisted');
}

// ---- once: guests from the stays and reservations recorded so far
function importExisting() {
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'guests_v1'").get()) return;
  tx(() => {
    const rows = [
      ...db.prepare(`SELECT 'stay' AS kind, id, guest_name AS name, phone, '' AS id_document, '' AS email, regular, started_at AS at, created_by
                     FROM stays WHERE guest_id IS NULL`).all(),
      ...db.prepare(`SELECT 'res' AS kind, id, guest_name AS name, phone, id_document, email, 0 AS regular, check_in AS at, '' AS created_by
                     FROM reservations WHERE guest_id IS NULL`).all(),
    ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const setStay = db.prepare('UPDATE stays SET guest_id = ? WHERE id = ?');
    const setRes = db.prepare('UPDATE reservations SET guest_id = ? WHERE id = ?');
    for (const r of rows) {
      // The Excel habit: "DM" written in the phone column instead of a number.
      const phone = /^\s*dm\s*$/i.test(r.phone || '') ? '' : r.phone || '';
      const id = resolveGuest({ name: r.name, phone, id_document: r.id_document, email: r.email, regular: !!r.regular }, r.created_by);
      (r.kind === 'stay' ? setStay : setRes).run(id, r.id);
    }
    db.exec("INSERT INTO settings(key, value) VALUES ('guests_v1', '1')");
  });
}

// ---- reading
const VISITS = `(SELECT COUNT(*) FROM stays s WHERE s.guest_id = g.id AND s.status != 'void')
  + (SELECT COUNT(*) FROM reservations r WHERE r.guest_id = g.id AND r.status IN ('checked_in','checked_out'))`;
const LAST = `MAX(COALESCE((SELECT MAX(started_at) FROM stays s WHERE s.guest_id = g.id AND s.status != 'void'), ''),
  COALESCE((SELECT MAX(check_in) FROM reservations r WHERE r.guest_id = g.id AND r.status IN ('checked_in','checked_out')), ''))`;
const SPENT = `(SELECT COALESCE(SUM(t.amount), 0) FROM transactions t JOIN stays s ON s.id = t.stay_id
                  WHERE s.guest_id = g.id AND t.voided = 0 AND t.type = 'income')
  + (SELECT COALESCE(SUM(CASE t.type WHEN 'payment' THEN t.amount ELSE -t.amount END), 0) FROM transactions t
     JOIN reservations r ON r.id = t.reservation_id WHERE r.guest_id = g.id AND t.voided = 0 AND t.type IN ('payment','refund'))`;

export function guestSummary(id) {
  return db.prepare(`SELECT g.*, ${VISITS} AS visits, ${LAST} AS last_visit, ${SPENT} AS spent FROM guests g WHERE g.id = ?`).get(id) || null;
}

const guestInput = (b, ex) => {
  const name = b.name === undefined ? ex.name : str(b.name, 120);
  if (!name) throw new HttpError(400, 'Qonağın adı tələb olunur');
  const pick = (k, n) => (b[k] === undefined ? ex[k] : str(b[k], n));
  const blacklisted = b.blacklisted === undefined ? ex.blacklisted : (b.blacklisted ? 1 : 0);
  const reason = pick('blacklist_reason', 300);
  if (blacklisted && !reason) throw new HttpError(400, 'Qara siyahıya salmağın səbəbini yazın');
  return {
    name, phone: b.phone === undefined ? ex.phone : phoneNo(b.phone, ex.phone), id_document: pick('id_document', 80), fin: b.fin === undefined ? ex.fin : finNo(b.fin), email: pick('email', 120), notes: pick('notes', 1000),
    regular: b.regular === undefined ? ex.regular : (b.regular ? 1 : 0), blacklisted, blacklist_reason: blacklisted ? reason : '',
  };
};

const bookedDebt = (guestId) => db.prepare(`SELECT COALESCE(SUM(CASE t.type WHEN 'payment' THEN -t.amount ELSE t.amount END), 0) AS n
  FROM transactions t JOIN reservations r ON r.id = t.reservation_id
  WHERE r.guest_id = ? AND r.status = 'checked_out' AND t.voided = 0 AND t.type IN ('charge','payment','refund')
  GROUP BY r.id HAVING n > 0`).all(guestId).reduce((a, r) => a + r.n, 0);
const MAX_LIST = 2000;
export function registerGuestRoutes({ route, forbidden, who, stayDebts }) {
  // Reception's search while filling in a stay or reservation: at least 2 characters, at most 8 guests.
  route('GET', '/api/guests/lookup', 'any', ({ query, user }) => {
    if (!can(user, 'checkinout') && !can(user, 'reservations.edit')) throw forbidden();
    const q = str(query.q, 60);
    if (q.length < 2) return [];
    const name = foldText(q);
    const pk = phonePart(q).slice(-9); // phone_key keeps the last nine digits
    const dk = docKey(q);
    return db.prepare(`
      SELECT g.id, g.name, g.phone, g.id_document, g.fin, g.email, g.regular, g.blacklisted, g.blacklist_reason, g.notes,
             ${VISITS} AS visits, ${LAST} AS last_visit
      FROM (SELECT * FROM guests
        WHERE (? != '' AND instr(name_key, ?) > 0) OR (length(?) >= 3 AND phone_key LIKE ?) OR (length(?) >= 3 AND doc_key LIKE ?) OR (length(?) >= 3 AND fin LIKE ?)
        -- a common word matches thousands: visits are counted only for the 60 likeliest
        ORDER BY blacklisted DESC, regular DESC, instr(name_key, ?) = 1 DESC, id DESC LIMIT 60) g
      ORDER BY g.blacklisted DESC, g.regular DESC, visits DESC, last_visit DESC LIMIT 8`)
      .all(name, name, pk, `%${pk}%`, dk, `%${dk}%`, dk, `%${dk}%`, name)
      // older callers read guest_name; due: what they left without paying
      .map((g) => ({ ...g, guest_name: g.name, due: stayDebts(g.id).reduce((a, s) => a + s.due, 0) + bookedDebt(g.id) }));
  });

  // The guest list: administrator / manager.
  route('GET', '/api/guests', 'guests', ({ query }) => {
    const where = ['1=1'];
    const params = [];
    const q = str(query.q, 60);
    if (q) {
      where.push('(instr(g.name_key, ?) > 0 OR g.phone LIKE ? OR g.id_document LIKE ? OR g.fin LIKE ? OR (? != \'\' AND g.phone_key LIKE ?))');
      params.push(foldText(q), `%${q}%`, `%${q}%`, `%${q}%`, phonePart(q), `%${phonePart(q)}%`);
    }
    if (query.filter === 'regular') where.push('g.regular = 1');
    if (query.filter === 'blacklisted') where.push('g.blacklisted = 1');
    // Visits are counted once for everybody; what each guest spent only for the rows shown.
    const rows = db.prepare(`
      WITH sv AS (SELECT guest_id, COUNT(*) AS n, MAX(started_at) AS last FROM stays WHERE status != 'void' GROUP BY guest_id),
           rv AS (SELECT guest_id, COUNT(*) AS n, MAX(check_in) AS last FROM reservations WHERE status IN ('checked_in','checked_out') GROUP BY guest_id)
      SELECT g.*, ${SPENT} AS spent FROM (
        SELECT g.*, COALESCE(sv.n, 0) + COALESCE(rv.n, 0) AS visits, MAX(COALESCE(sv.last, ''), COALESCE(rv.last, '')) AS last_visit
        FROM guests g LEFT JOIN sv ON sv.guest_id = g.id LEFT JOIN rv ON rv.guest_id = g.id
        WHERE ${where.join(' AND ')} ORDER BY last_visit DESC, g.id DESC LIMIT ${MAX_LIST + 1}) g
      ORDER BY g.last_visit DESC, g.id DESC`).all(...params);
    return limited(rows, MAX_LIST);
  });

  route('GET', '/api/guests/:id', 'guests', ({ params }) => {
    const g = guestSummary(int(params.id, 'id'));
    if (!g) throw new HttpError(404, 'Qonaq tapılmadı');
    g.stays = db.prepare(`SELECT s.id, s.started_at, s.ended_at, s.due_at, s.status, s.price, s.persons, s.created_by, s.ended_by, s.shift_id,
        r.number AS room_number,
        (SELECT COALESCE(SUM(amount), 0) FROM transactions t WHERE t.stay_id = s.id AND t.voided = 0 AND t.type = 'income') AS paid,
        (SELECT COUNT(*) FROM transactions t WHERE t.stay_id = s.id AND t.voided = 0 AND t.category = 'Restoran' AND t.settles = 0) AS orders,
        (SELECT COALESCE(SUM(amount), 0) FROM transactions t WHERE t.stay_id = s.id AND t.voided = 0 AND t.category = 'Restoran' AND t.settles = 0) AS orders_sum
      FROM stays s JOIN rooms r ON r.id = s.room_id WHERE s.guest_id = ? ORDER BY s.started_at DESC`).all(g.id);
    g.reservations = db.prepare(`SELECT r.id, r.check_in, r.check_out, r.status, r.rate, r.created_by, r.checked_in_by, r.checked_out_by,
        rm.number AS room_number,
        (SELECT COALESCE(SUM(CASE t.type WHEN 'payment' THEN t.amount ELSE -t.amount END), 0) FROM transactions t
          WHERE t.reservation_id = r.id AND t.voided = 0 AND t.type IN ('payment','refund')) AS paid
      FROM reservations r JOIN rooms rm ON rm.id = r.room_id WHERE r.guest_id = ? ORDER BY r.check_in DESC`).all(g.id);
    g.files = filesOfGuest(g.id);
    g.due = stayDebts(g.id).reduce((a, s) => a + s.due, 0) + bookedDebt(g.id);
    return g;
  });

  route('PUT', '/api/guests/:id', 'guests', ({ params, body, user }) => tx(() => {
    const ex = db.prepare('SELECT * FROM guests WHERE id = ?').get(int(params.id, 'id'));
    if (!ex) throw new HttpError(404, 'Qonaq tapılmadı');
    const d = guestInput(body, ex);
    db.prepare(`UPDATE guests SET name = ?, name_key = ?, phone = ?, phone_key = ?, id_document = ?, doc_key = ?, fin = ?, email = ?, notes = ?, regular = ?,
      blacklisted = ?, blacklist_reason = ?, updated_at = ?, updated_by = ? WHERE id = ?`)
      .run(d.name, foldText(d.name), d.phone, phoneKey(d.phone), d.id_document, docKey(d.id_document), d.fin, d.email, d.notes, d.regular,
        d.blacklisted, d.blacklist_reason, nowStamp(), who(user), ex.id);
    // The DM mark on stays follows the guest (the shift sheet shows it per row).
    db.prepare('UPDATE stays SET regular = ? WHERE guest_id = ?').run(d.regular, ex.id);
    return guestSummary(ex.id);
  }));
}
