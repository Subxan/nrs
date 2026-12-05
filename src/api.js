import { db, tx, getSettings, setSetting } from './db.js';
import {
  HttpError, today, nowStamp, addDays, nightsBetween,
  str, int, date, oneOf,
} from './util.js';
import {
  authEnabled, checkLogin, createSession, currentUser, destroySession, sessionCookie,
  clientKey, assertNotLocked, recordFailure, clearFailures,
  listUsers, createUser, setPassword, deleteUser, setUserGroup, changeOwnPassword,
  listGroups, createGroup, updateGroup, deleteGroup, can,
} from './auth.js';

// ---------------------------------------------------------------- router
// Patterns like '/api/rooms/:id' are matched segment by segment. Each route names the permission it needs:
// one from PERMISSIONS in auth.js, 'any' (every signed-in person) or 'admin'.
const routes = [];
function route(method, pattern, perm, handler) {
  routes.push({ method, parts: pattern.split('/'), perm, handler });
}
const forbidden = () => new HttpError(403, 'Bu əməliyyat üçün icazəniz yoxdur', 'forbidden');
function requirePerm(user, perm) {
  if (!can(user, perm)) throw forbidden();
}
function matchRoute(parts, pathParts) {
  if (parts.length !== pathParts.length) return null;
  const params = {};
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith(':')) {
      if (!pathParts[i]) return null;
      params[parts[i].slice(1)] = decodeURIComponent(pathParts[i]);
    } else if (parts[i] !== pathParts[i]) return null;
  }
  return params;
}

export async function handleApi(req, res, url) {
  const send = (status, data) => {
    // Guest data must never be kept by a proxy or CDN.
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  try {
    if (url.pathname.startsWith('/api/auth/')) return await handleAuth(req, res, url, send);
    const user = currentUser(req);
    if (!user && authEnabled()) throw new HttpError(401, 'Daxil olmaq lazımdır', 'unauthorized');
    let found = null;
    const pathParts = url.pathname.split('/');
    for (const r of routes) {
      const params = r.method === req.method ? matchRoute(r.parts, pathParts) : null;
      if (params) { found = { r, params }; break; }
    }
    if (!found) throw new HttpError(404, 'Tapılmadı');
    requirePerm(user, found.r.perm);
    const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req) : {};
    const query = Object.fromEntries(url.searchParams);
    const result = await found.r.handler({ params: found.params, query, body, user });
    send(200, result ?? { ok: true });
  } catch (e) {
    if (e instanceof HttpError) send(e.status, { error: e.message, code: e.code });
    else { console.error(e); send(500, { error: 'Serverdə xəta baş verdi' }); }
  }
}

// ---------------------------------------------------------------- login
async function handleAuth(req, res, url, send) {
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/auth/me') {
    const enabled = authEnabled();
    const user = enabled ? currentUser(req) : null;
    return send(200, { auth_enabled: enabled, logged_in: !enabled || !!user, user, hotel_name: getSettings().hotel_name });
  }
  if (route === 'POST /api/auth/login') {
    const key = clientKey(req);
    assertNotLocked(key);
    const { username, password } = await readJson(req);
    const user = checkLogin(username, password);
    if (!user) {
      recordFailure(key);
      throw new HttpError(401, 'İstifadəçi adı və ya şifrə yanlışdır', 'bad_password');
    }
    clearFailures(key);
    res.setHeader('Set-Cookie', sessionCookie(req, createSession(user.id)));
    return send(200, { ok: true, user });
  }
  if (route === 'POST /api/auth/password') {
    const user = currentUser(req);
    if (!user) throw new HttpError(401, 'Daxil olmaq lazımdır', 'unauthorized');
    const key = clientKey(req);
    assertNotLocked(key);
    const { current, password } = await readJson(req);
    try { changeOwnPassword(user, current, password); } catch (e) {
      if (e.code === 'bad_password') recordFailure(key);
      throw e;
    }
    // Every session ended with the change; keep this one signed in.
    res.setHeader('Set-Cookie', sessionCookie(req, createSession(user.id)));
    return send(200, { ok: true });
  }
  if (route === 'POST /api/auth/logout') {
    destroySession(req);
    res.setHeader('Set-Cookie', sessionCookie(req, null));
    return send(200, { ok: true });
  }
  throw new HttpError(404, 'Tapılmadı');
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) { reject(new HttpError(413, 'Sorğu çox böyükdür')); req.destroy(); }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch { reject(new HttpError(400, 'Yanlış məlumat formatı')); }
    });
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------- constants
const METHODS = ['cash', 'card', 'transfer', 'other'];
const TX_TYPES = ['charge', 'payment', 'refund', 'income', 'expense'];
const GUEST_TX = ['charge', 'payment', 'refund'];
const HOUSEKEEPING = ['clean', 'dirty', 'out_of_order'];
const money = (v, name) => int(v, name, { min: 0 });

// ---------------------------------------------------------------- settings
route('GET', '/api/settings', 'any', () => getSettings());

route('PUT', '/api/settings', 'settings', ({ body }) => {
  if (body.hotel_name !== undefined) {
    const name = str(body.hotel_name, 100);
    if (!name) throw new HttpError(400, 'Otelin adı tələb olunur');
    setSetting('hotel_name', name);
  }
  if (body.currency !== undefined) {
    const cur = str(body.currency, 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) throw new HttpError(400, 'Valyuta 3 hərfli kod olmalıdır, məs. AZN, USD, EUR');
    setSetting('currency', cur);
  }
  return getSettings();
});

// ---------------------------------------------------------------- staff accounts and groups (administrators only)
route('GET', '/api/users', 'admin', () => listUsers());
route('POST', '/api/users', 'admin', ({ body }) =>
  createUser(body.username, body.password, body.group_id ? int(body.group_id, 'Qrup', { min: 1 }) : null));
route('PUT', '/api/users/:id/password', 'admin', ({ params, body }) => setPassword(int(params.id, 'id'), body.password));
route('PUT', '/api/users/:id/group', 'admin', ({ params, body, user }) =>
  setUserGroup(int(params.id, 'id'), int(body.group_id, 'Qrup', { min: 1 }), user?.id));
route('DELETE', '/api/users/:id', 'admin', ({ params, user }) => deleteUser(int(params.id, 'id'), user?.id));

route('GET', '/api/groups', 'admin', () => listGroups());
route('POST', '/api/groups', 'admin', ({ body }) => createGroup(body));
route('PUT', '/api/groups/:id', 'admin', ({ params, body }) => updateGroup(int(params.id, 'id'), body));
route('DELETE', '/api/groups/:id', 'admin', ({ params }) => deleteGroup(int(params.id, 'id')));

// ---------------------------------------------------------------- rooms
const allRooms = () =>
  db.prepare('SELECT * FROM rooms ORDER BY floor, CAST(number AS INTEGER), number').all();

function roomById(id) {
  const r = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id);
  if (!r) throw new HttpError(404, 'Otaq tapılmadı');
  return r;
}

function roomInput(b) {
  const number = str(b.number, 20);
  if (!number) throw new HttpError(400, 'Otaq nömrəsi tələb olunur');
  return {
    number,
    floor: int(b.floor, 'Mərtəbə', { min: -5, max: 200 }),
    type: str(b.type, 50) || 'Standard',
    capacity: int(b.capacity, 'Tutum', { min: 1, max: 50, def: 2 }),
    rate: money(b.rate, 'Qiymət'),
    notes: str(b.notes, 500),
    // Floor-plan position; leave row/column empty to place the room automatically.
    map_row: b.map_row === '' || b.map_row == null ? null : int(b.map_row, 'Xəritə sırası', { min: 1, max: 20 }),
    map_col: b.map_col === '' || b.map_col == null ? null : int(b.map_col, 'Xəritə sütunu', { min: 1, max: 20 }),
    map_span: int(b.map_span, 'Xəritə eni', { min: 1, max: 8, def: 1 }),
  };
}

function uniqueRoom(fn) {
  try { return fn(); } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Bu nömrəli otaq artıq mövcuddur');
    throw e;
  }
}

route('GET', '/api/rooms', 'any', () => allRooms());

route('POST', '/api/rooms', 'rooms', ({ body }) => {
  const r = roomInput(body);
  const { lastInsertRowid } = uniqueRoom(() =>
    db.prepare(`INSERT INTO rooms(number, floor, type, capacity, rate, notes, map_row, map_col, map_span)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(r.number, r.floor, r.type, r.capacity, r.rate, r.notes, r.map_row, r.map_col, r.map_span));
  return roomById(lastInsertRowid);
});

route('PUT', '/api/rooms/:id', 'rooms', ({ params, body }) => {
  const id = int(params.id, 'id');
  roomById(id);
  const r = roomInput(body);
  uniqueRoom(() =>
    db.prepare(`UPDATE rooms SET number=?, floor=?, type=?, capacity=?, rate=?, notes=?,
                map_row=?, map_col=?, map_span=? WHERE id=?`)
      .run(r.number, r.floor, r.type, r.capacity, r.rate, r.notes, r.map_row, r.map_col, r.map_span, id));
  return roomById(id);
});

route('DELETE', '/api/rooms/:id', 'rooms', ({ params }) => {
  const id = int(params.id, 'id');
  roomById(id);
  const n = db.prepare('SELECT COUNT(*) AS n FROM reservations WHERE room_id = ?').get(id).n;
  if (n > 0) throw new HttpError(409, `Bu otağın ${n} rezervasiyası var, ona görə silinə bilməz. Əvəzində "xidmətdən kənar" kimi qeyd edin.`);
  db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
});

route('POST', '/api/rooms/:id/housekeeping', 'housekeeping', ({ params, body }) => {
  const id = int(params.id, 'id');
  roomById(id);
  db.prepare('UPDATE rooms SET housekeeping = ? WHERE id = ?').run(oneOf(body.status, HOUSEKEEPING, 'Status'), id);
  return roomById(id);
});

// ---------------------------------------------------------------- reservations
const RES_SELECT = `
  SELECT r.*, rm.number AS room_number, rm.type AS room_type, rm.floor AS room_floor,
    COALESCE((SELECT SUM(amount) FROM transactions t
              WHERE t.reservation_id = r.id AND t.voided = 0 AND t.type = 'charge'), 0) AS charges,
    COALESCE((SELECT SUM(CASE t.type WHEN 'payment' THEN t.amount ELSE -t.amount END) FROM transactions t
              WHERE t.reservation_id = r.id AND t.voided = 0 AND t.type IN ('payment','refund')), 0) AS paid
  FROM reservations r JOIN rooms rm ON rm.id = r.room_id`;

// Before check-in the room charge isn't posted yet, so "total" includes the expected room cost.
function decorate(r) {
  r.nights = nightsBetween(r.check_in, r.check_out);
  r.total = r.charges + (r.status === 'booked' ? r.nights * r.rate : 0);
  r.due = r.total - r.paid;
  return r;
}

function listReservations(where = '1=1', params = [], order = 'r.check_in, CAST(rm.number AS INTEGER)', limit = 1000) {
  return db.prepare(`${RES_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ${limit}`).all(...params).map(decorate);
}

function getReservation(id) {
  const r = db.prepare(`${RES_SELECT} WHERE r.id = ?`).get(id);
  if (!r) throw new HttpError(404, 'Rezervasiya tapılmadı');
  return decorate(r);
}

function rawReservation(id) {
  const r = db.prepare('SELECT * FROM reservations WHERE id = ?').get(id);
  if (!r) throw new HttpError(404, 'Rezervasiya tapılmadı');
  return r;
}

// A checked-in guest occupies the room until they actually leave, even past their planned date.
function conflicts(ci, co, excludeId = 0, roomId = null) {
  const sql = `
    SELECT id, room_id, guest_name, check_in, check_out, status FROM reservations
    WHERE status IN ('booked','checked_in') AND id != ?
      AND check_in < ?
      AND (CASE WHEN status = 'checked_in' THEN MAX(check_out, ?) ELSE check_out END) > ?
      ${roomId != null ? 'AND room_id = ?' : ''}`;
  const params = [excludeId, co, addDays(today(), 1), ci];
  if (roomId != null) params.push(roomId);
  return db.prepare(sql).all(...params);
}

function assertFree(room, ci, co, excludeId) {
  const c = conflicts(ci, co, excludeId, room.id)[0];
  if (c) {
    throw new HttpError(409,
      `Otaq ${room.number} bu tarixlərdə boş deyil — ${c.guest_name} (${c.check_in} → ${c.check_out}).`);
  }
}

function resInput(b) {
  const guest_name = str(b.guest_name, 120);
  if (!guest_name) throw new HttpError(400, 'Qonağın adı tələb olunur');
  const check_in = date(b.check_in, 'Giriş tarixi');
  const check_out = date(b.check_out, 'Çıxış tarixi');
  if (check_out <= check_in) throw new HttpError(400, 'Çıxış tarixi girişdən sonra olmalıdır');
  if (nightsBetween(check_in, check_out) > 365) throw new HttpError(400, 'Qalma müddəti ən çox 365 gecə ola bilər');
  return {
    guest_name,
    phone: str(b.phone, 50),
    email: str(b.email, 120),
    id_document: str(b.id_document, 80),
    adults: int(b.adults, 'Böyüklər', { min: 1, max: 50, def: 1 }),
    children: int(b.children, 'Uşaqlar', { min: 0, max: 50, def: 0 }),
    room_id: int(b.room_id, 'Otaq', { min: 1 }),
    check_in,
    check_out,
    rate: b.rate === undefined || b.rate === null || b.rate === '' ? null : money(b.rate, 'Qiymət'),
    notes: str(b.notes, 2000),
  };
}

// Keeps the single automatic "room" charge equal to nights × rate once the guest is checked in.
function syncRoomCharge(id) {
  const r = rawReservation(id);
  const existing = db.prepare(
    'SELECT id FROM transactions WHERE reservation_id = ? AND is_room_charge = 1 AND voided = 0').get(id);
  if (!['checked_in', 'checked_out'].includes(r.status)) return;
  const nights = nightsBetween(r.check_in, r.check_out);
  const amount = nights * r.rate;
  const room = roomById(r.room_id);
  const desc = `Otaq ${room.number} — ${nights} gecə × ${(r.rate / 100).toFixed(2).replace('.', ',')}`;
  if (amount <= 0) {
    if (existing) db.prepare('DELETE FROM transactions WHERE id = ?').run(existing.id);
  } else if (existing) {
    db.prepare('UPDATE transactions SET amount = ?, description = ?, date = ? WHERE id = ?')
      .run(amount, desc, r.check_in, existing.id);
  } else {
    db.prepare(`INSERT INTO transactions(reservation_id, type, category, description, amount, date, is_room_charge)
                VALUES (?, 'charge', 'Otaq', ?, ?, ?, 1)`).run(id, desc, amount, r.check_in);
  }
}

function folioBalance(id) {
  return db.prepare(`SELECT COALESCE(SUM(CASE type WHEN 'payment' THEN -amount ELSE amount END), 0) AS b
                     FROM transactions WHERE reservation_id = ? AND voided = 0 AND type IN ('charge','payment','refund')`)
    .get(id).b;
}

function insertTx({ reservation_id = null, type, category = '', description = '', amount, method = '', date: d }) {
  return db.prepare(`INSERT INTO transactions(reservation_id, type, category, description, amount, method, date)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(reservation_id, type, category, description, amount, method, d || today()).lastInsertRowid;
}

route('GET', '/api/reservations', 'reservations.view', ({ query }) => {
  const where = [];
  const params = [];
  if (query.status) {
    const list = query.status.split(',').filter(Boolean);
    where.push(`r.status IN (${list.map(() => '?').join(',')})`);
    params.push(...list);
  }
  if (query.q) {
    const q = `%${query.q.trim()}%`;
    where.push('(r.guest_name LIKE ? OR r.phone LIKE ? OR r.email LIKE ? OR r.id_document LIKE ? OR rm.number = ? OR CAST(r.id AS TEXT) = ?)');
    params.push(q, q, q, q, query.q.trim(), query.q.trim().replace(/^#/, ''));
  }
  if (query.from) { where.push('r.check_out > ?'); params.push(date(query.from, 'from')); }
  if (query.to) { where.push('r.check_in <= ?'); params.push(date(query.to, 'to')); }
  const order = query.order === 'desc'
    ? 'r.check_in DESC, CAST(rm.number AS INTEGER)'
    : 'r.check_in, CAST(rm.number AS INTEGER)';
  return listReservations(where.join(' AND ') || '1=1', params, order, 500);
});

route('GET', '/api/reservations/:id', 'reservations.view', ({ params }) => {
  const r = getReservation(int(params.id, 'id'));
  r.transactions = db.prepare('SELECT * FROM transactions WHERE reservation_id = ? ORDER BY date, id').all(r.id);
  return r;
});

route('POST', '/api/reservations', 'reservations.edit', ({ body, user }) => tx(() => {
  const d = resInput(body);
  const room = roomById(d.room_id);
  if (d.rate === null) d.rate = room.rate;
  assertFree(room, d.check_in, d.check_out, 0);
  const { lastInsertRowid: id } = db.prepare(`
    INSERT INTO reservations(room_id, guest_name, phone, email, id_document, adults, children, check_in, check_out, rate, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(d.room_id, d.guest_name, d.phone, d.email, d.id_document, d.adults, d.children, d.check_in, d.check_out, d.rate, d.notes);
  const deposit = body.deposit ? money(body.deposit, 'Beh') : 0;
  if (deposit > 0) {
    requirePerm(user, 'folio');
    insertTx({ reservation_id: id, type: 'payment', category: 'Beh', description: 'Beh',
      amount: deposit, method: oneOf(body.deposit_method || 'cash', METHODS, 'Ödəmə üsulu') });
  }
  return getReservation(id);
}));

route('PUT', '/api/reservations/:id', 'reservations.edit', ({ params, body }) => tx(() => {
  const id = int(params.id, 'id');
  const ex = rawReservation(id);
  const d = resInput({ ...ex, ...body });
  if (d.rate === null) d.rate = ex.rate;

  const stayChanged = d.room_id !== ex.room_id || d.check_in !== ex.check_in
    || d.check_out !== ex.check_out || d.rate !== ex.rate;
  if (['checked_out', 'cancelled', 'no_show'].includes(ex.status) && stayChanged) {
    throw new HttpError(400, 'Bu rezervasiya bağlanıb — yalnız qonaq məlumatları və qeydlər dəyişdirilə bilər.');
  }
  if (ex.status === 'checked_in' && d.check_in !== ex.check_in) {
    throw new HttpError(400, 'Qonaq artıq giriş edib, ona görə giriş tarixini dəyişmək olmaz.');
  }
  const room = roomById(d.room_id);
  if (stayChanged) assertFree(room, d.check_in, d.check_out, id);
  if (ex.status === 'checked_in' && d.room_id !== ex.room_id) {
    if (room.housekeeping === 'out_of_order') throw new HttpError(409, `Otaq ${room.number} xidmətdən kənardır.`);
    db.prepare(`UPDATE rooms SET housekeeping = 'dirty' WHERE id = ?`).run(ex.room_id); // room move
  }
  db.prepare(`UPDATE reservations SET room_id=?, guest_name=?, phone=?, email=?, id_document=?, adults=?, children=?,
              check_in=?, check_out=?, rate=?, notes=? WHERE id=?`)
    .run(d.room_id, d.guest_name, d.phone, d.email, d.id_document, d.adults, d.children,
      d.check_in, d.check_out, d.rate, d.notes, id);
  syncRoomCharge(id);
  return getReservation(id);
}));

route('POST', '/api/reservations/:id/checkin', 'checkinout', ({ params, body }) => tx(() => {
  const id = int(params.id, 'id');
  const r = rawReservation(id);
  if (r.status !== 'booked') throw new HttpError(400, 'Yalnız bron edilmiş rezervasiya üçün giriş etmək olar.');
  const t = today();
  if (r.check_in > t) {
    throw new HttpError(400, `Giriş tarixi: ${r.check_in}. Erkən giriş üçün rezervasiyada giriş tarixini bu günə dəyişin.`);
  }
  const room = roomById(r.room_id);
  if (room.housekeeping === 'out_of_order') throw new HttpError(409, `Otaq ${room.number} xidmətdən kənardır.`);
  const occ = db.prepare(`SELECT guest_name FROM reservations WHERE room_id = ? AND status = 'checked_in' AND id != ?`)
    .get(r.room_id, id);
  if (occ) throw new HttpError(409, `Otaq ${room.number} hələ doludur (${occ.guest_name}). Əvvəlcə həmin qonağın çıxışını edin.`);
  if (room.housekeeping === 'dirty' && !body.force) {
    throw new HttpError(409, `Otaq ${room.number} çirkli kimi qeyd olunub.`, 'room_dirty');
  }
  db.prepare(`UPDATE reservations SET status = 'checked_in', checked_in_at = ? WHERE id = ?`).run(nowStamp(), id);
  syncRoomCharge(id);
  return getReservation(id);
}));

// Same-day departure is billed as one night; staying past the planned date extends the bill.
function checkoutDate(r) {
  const t = today();
  return t <= r.check_in ? addDays(r.check_in, 1) : t;
}

route('GET', '/api/reservations/:id/checkout', 'checkinout', ({ params }) => {
  const r = getReservation(int(params.id, 'id'));
  if (r.status !== 'checked_in') throw new HttpError(400, 'Qonaq giriş etməyib.');
  const co = checkoutDate(r);
  const nights = nightsBetween(r.check_in, co);
  const posted = db.prepare(`SELECT COALESCE(SUM(amount),0) AS a FROM transactions
                             WHERE reservation_id = ? AND is_room_charge = 1 AND voided = 0`).get(r.id).a;
  const room_charge = nights * r.rate;
  const charges = r.charges - posted + room_charge;
  return { check_out: co, planned_check_out: r.check_out, nights, room_charge,
    extras: r.charges - posted, charges, paid: r.paid, balance: charges - r.paid };
});

route('POST', '/api/reservations/:id/checkout', 'checkinout', ({ params, body }) => tx(() => {
  const id = int(params.id, 'id');
  const r = rawReservation(id);
  if (r.status !== 'checked_in') throw new HttpError(400, 'Qonaq giriş etməyib.');
  const pay = body.payment && body.payment.amount ? money(body.payment.amount, 'Ödəniş') : 0;
  if (pay > 0) {
    insertTx({ reservation_id: id, type: 'payment', category: 'Yekun ödəniş', description: 'Çıxışda ödəniş',
      amount: pay, method: oneOf(body.payment.method || 'cash', METHODS, 'Ödəmə üsulu') });
  }
  db.prepare(`UPDATE reservations SET status = 'checked_out', check_out = ?, checked_out_at = ? WHERE id = ?`)
    .run(checkoutDate(r), nowStamp(), id);
  syncRoomCharge(id);
  const bal = folioBalance(id);
  if (bal > 0 && !body.force) {
    throw new HttpError(409, `Qonağın hələ ${(bal / 100).toFixed(2).replace('.', ',')} borcu var.`, 'balance_due'); // rolls back
  }
  db.prepare(`UPDATE rooms SET housekeeping = 'dirty' WHERE id = ?`).run(r.room_id);
  return getReservation(id);
}));

for (const [action, status] of [['cancel', 'cancelled'], ['no-show', 'no_show']]) {
  route('POST', `/api/reservations/:id/${action}`, 'reservations.edit', ({ params }) => {
    const id = int(params.id, 'id');
    const r = rawReservation(id);
    if (r.status !== 'booked') throw new HttpError(400, 'Bu əməliyyat yalnız hələ gəlməmiş (bron) rezervasiyalar üçündür.');
    db.prepare('UPDATE reservations SET status = ? WHERE id = ?').run(status, id);
    return getReservation(id);
  });
}

route('GET', '/api/availability', 'reservations.view', ({ query }) => {
  const ci = date(query.check_in, 'Giriş tarixi');
  const co = date(query.check_out, 'Çıxış tarixi');
  if (co <= ci) throw new HttpError(400, 'Çıxış tarixi girişdən sonra olmalıdır');
  const exclude = query.exclude ? int(query.exclude, 'exclude') : 0;
  const busy = conflicts(ci, co, exclude);
  return allRooms().map((rm) => {
    const c = busy.find((x) => x.room_id === rm.id);
    return { ...rm, available: !c, conflict: c || null };
  });
});

// ---------------------------------------------------------------- room map & front desk
// Everyone sees which rooms are taken; guest names and phones only with 'reservations.view'.
const anonymous = (r) => r && {
  status: r.status, check_in: r.check_in, check_out: r.check_out, adults: r.adults, children: r.children,
};

route('GET', '/api/map', 'any', ({ query, user }) => {
  const guests = can(user, 'reservations.view');
  const t = today();
  const d = query.date ? date(query.date, 'Tarix') : t;
  const res = db.prepare(`
    SELECT id, room_id, guest_name, phone, adults, children, check_in, check_out, status, checked_in_at
    FROM reservations
    WHERE status IN ('booked','checked_in','checked_out')
      AND ((check_in <= ? AND check_out >= ?) OR (status = 'checked_in' AND ? = ?))`).all(d, d, d, t);

  const rooms = allRooms().map((room) => {
    const mine = res.filter((r) => r.room_id === room.id);
    const covers = (r) => r.check_in <= d && r.check_out > d;
    const occupant =
      mine.find((r) => r.status === 'checked_in' && (d === t || covers(r))) ||
      mine.find((r) => r.status === 'checked_out' && covers(r)) || null;
    const booking = mine.find((r) => r.status === 'booked' && covers(r)) || null;
    const departing = occupant
      ? occupant.status === 'checked_in' && occupant.check_out <= d
      : d > t && mine.some((r) => r.status === 'booked' && r.check_out === d);
    const state = occupant ? 'occupied' : booking ? (booking.check_in === d ? 'arriving' : 'reserved') : 'available';
    return guests
      ? { ...room, state, occupant, booking, departing }
      : { ...room, state, occupant: anonymous(occupant), booking: anonymous(booking), departing };
  });
  return { date: d, today: t, rooms };
});

route('GET', '/api/frontdesk', 'reservations.view', ({ user }) => {
  const t = today();
  const rooms = allRooms();
  const inhouse = listReservations(`r.status = 'checked_in'`, [], 'CAST(rm.number AS INTEGER)');
  const occupied = new Set(inhouse.map((r) => r.room_id));
  const cash = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN type IN ('payment','income') THEN amount ELSE -amount END), 0) AS net
    FROM transactions WHERE voided = 0 AND date = ? AND type IN ('payment','income','refund','expense')`).get(t).net;
  return {
    today: t,
    arrivals: listReservations(`r.status = 'booked' AND r.check_in <= ?`, [t]),
    departures: listReservations(`r.status = 'checked_in' AND r.check_out <= ?`, [t], 'CAST(rm.number AS INTEGER)'),
    inhouse,
    dirty_rooms: rooms.filter((r) => r.housekeeping === 'dirty'),
    stats: {
      rooms: rooms.length,
      occupied: occupied.size,
      available: rooms.filter((r) => !occupied.has(r.id) && r.housekeeping === 'clean').length,
      dirty: rooms.filter((r) => r.housekeeping === 'dirty').length,
      out_of_order: rooms.filter((r) => r.housekeeping === 'out_of_order').length,
      guests: inhouse.reduce((s, r) => s + r.adults + r.children, 0),
      cash_today: can(user, 'finance') ? cash : null,
    },
  };
});

// ---------------------------------------------------------------- money
route('GET', '/api/transactions', 'finance', ({ query }) => {
  const where = ['1=1'];
  const params = [];
  if (query.from) { where.push('t.date >= ?'); params.push(date(query.from, 'from')); }
  if (query.to) { where.push('t.date <= ?'); params.push(date(query.to, 'to')); }
  if (query.type) { where.push('t.type = ?'); params.push(oneOf(query.type, TX_TYPES, 'type')); }
  if (query.include_voided !== '1') where.push('t.voided = 0');
  return db.prepare(`
    SELECT t.*, r.guest_name, rm.number AS room_number
    FROM transactions t
    LEFT JOIN reservations r ON r.id = t.reservation_id
    LEFT JOIN rooms rm ON rm.id = r.room_id
    WHERE ${where.join(' AND ')}
    ORDER BY t.date DESC, t.id DESC LIMIT 2000`).all(...params);
});

// Guest bills need 'folio'; the hotel's own income and expenses need 'finance'.
const txPermission = (type) => (GUEST_TX.includes(type) ? 'folio' : 'finance');

route('POST', '/api/transactions', 'any', ({ body, user }) => {
  const type = oneOf(body.type, TX_TYPES, 'Növ');
  requirePerm(user, txPermission(type));
  const amount = money(body.amount, 'Məbləğ');
  if (amount <= 0) throw new HttpError(400, 'Məbləğ sıfırdan böyük olmalıdır');
  const d = body.date ? date(body.date, 'Tarix') : today();
  let reservation_id = null;
  if (GUEST_TX.includes(type)) {
    reservation_id = int(body.reservation_id, 'Rezervasiya', { min: 1 });
    rawReservation(reservation_id);
  }
  const method = type === 'charge' ? '' : oneOf(body.method || 'cash', METHODS, 'Ödəmə üsulu');
  const category = str(body.category, 60) || (type === 'payment' ? 'Ödəniş' : type === 'refund' ? 'Geri qaytarma' : 'Digər');
  const id = insertTx({ reservation_id, type, category, description: str(body.description, 200), amount, method, date: d });
  return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
});

route('POST', '/api/transactions/:id/void', 'any', ({ params, user }) => {
  const id = int(params.id, 'id');
  const t = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  if (!t) throw new HttpError(404, 'Əməliyyat tapılmadı');
  requirePerm(user, txPermission(t.type));
  if (t.is_room_charge) throw new HttpError(400, 'Otaq haqqı rezervasiyaya bağlıdır — əvəzində qiyməti və ya tarixləri dəyişin.');
  db.prepare('UPDATE transactions SET voided = 1 WHERE id = ?').run(id);
});

route('GET', '/api/reports/summary', 'finance', ({ query }) => {
  const from = date(query.from, 'Başlanğıc tarix');
  const to = date(query.to, 'Son tarix');
  if (to < from) throw new HttpError(400, 'Son tarix başlanğıc tarixdən əvvəl ola bilməz');

  const rows = db.prepare(`
    SELECT type, category, method, SUM(amount) AS total, COUNT(*) AS count
    FROM transactions WHERE voided = 0 AND date BETWEEN ? AND ?
    GROUP BY type, category, method`).all(from, to);

  const revenue = { total: 0, byCategory: {} };
  const expenses = { total: 0, byCategory: {} };
  const cash = { in: 0, out: 0, byMethod: {} };
  for (const r of rows) {
    if (r.type === 'charge' || r.type === 'income') {
      revenue.total += r.total;
      revenue.byCategory[r.category] = (revenue.byCategory[r.category] || 0) + r.total;
    }
    if (r.type === 'expense') {
      expenses.total += r.total;
      expenses.byCategory[r.category] = (expenses.byCategory[r.category] || 0) + r.total;
    }
    if (r.type !== 'charge') {
      const m = (cash.byMethod[r.method] ||= { in: 0, out: 0 });
      if (r.type === 'payment' || r.type === 'income') { m.in += r.total; cash.in += r.total; }
      else { m.out += r.total; cash.out += r.total; }
    }
  }

  // Occupancy: room-nights sold inside the period vs. rooms available.
  const end = addDays(to, 1);
  const roomCount = db.prepare('SELECT COUNT(*) AS n FROM rooms').get().n;
  const stays = db.prepare(`SELECT check_in, check_out, rate FROM reservations
    WHERE status IN ('booked','checked_in','checked_out') AND check_in < ? AND check_out > ?`).all(end, from);
  let sold = 0;
  let roomRevenue = 0;
  for (const s of stays) {
    const n = nightsBetween(s.check_in > from ? s.check_in : from, s.check_out < end ? s.check_out : end);
    sold += n;
    roomRevenue += n * s.rate;
  }
  const days = nightsBetween(from, end);

  const outstanding = db.prepare(`SELECT * FROM (${RES_SELECT}) x
    WHERE x.status IN ('checked_in','checked_out','cancelled','no_show') AND x.charges - x.paid != 0
    ORDER BY x.check_out DESC LIMIT 200`).all().map(decorate);

  return {
    from, to, revenue, expenses, cash,
    net_cash: cash.in - cash.out,
    occupancy: {
      room_nights_sold: sold,
      room_nights_available: roomCount * days,
      rate: roomCount * days ? sold / (roomCount * days) : 0,
      adr: sold ? Math.round(roomRevenue / sold) : 0,
    },
    outstanding,
  };
});
