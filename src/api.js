import { db, tx, getSettings, setSetting } from './db.js';
import {
  HttpError, today, nowStamp, addDays, nightsBetween,
  str, int, cents, date, oneOf, foldText, limited, withClock, writtenAt, isLate, isStamp, phoneNo, finNo } from './util.js';
import {
  authEnabled, checkLogin, createSession, currentUser, destroySession, sessionCookie,
  clientKey, accountKey, assertNotLocked, recordFailure, clearFailures,
  listUsers, createUser, setPassword, deleteUser, setUserGroup, changeOwnPassword,
  listGroups, createGroup, updateGroup, deleteGroup, can,
  knownDevice, deviceCookie, secondStepOn, checkCode, startSecondStep, turnOnSecondStep, turnOffSecondStep,
} from './auth.js';
import { resolveGuest, guestByFin, setFin, assertNotBlacklisted, assertNotAlike, registerGuestRoutes, autoRegular } from './guests.js';
import { registerStaffRoutes, ownName } from './staff.js';
import { readinessAlerts, readinessText, checkinTime, markRoom } from './readiness.js';
import { registerFileRoutes, filesOfReservation, RawFile, MAX_FILE } from './files.js';
import { registerPhoneRoutes, handlePhone } from './phone.js';
import { registerBackupRoutes, Download, daysSinceDownload } from './backup.js';
import { replay, remember } from './idempotency.js';
import { registerPosRoutes, openBillOf, openBills } from './pos.js';
import { registerOrderRoutes, orderAlerts } from './orders.js';
import { changed, waitForChange } from './live.js';
import { upkeep } from './upkeep.js';
import { registerShiftRoutes, orderPaid, currentShiftId, openShift, stayDebts, assertPrice, activeStays, roomOccupant, addHours, hourRate, assertOnDuty, ROOM } from './shifts.js';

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
      try { params[parts[i].slice(1)] = decodeURIComponent(pathParts[i]); } catch { throw new HttpError(400, 'Yanlış ünvan'); }
    } else if (parts[i] !== pathParts[i]) return null;
  }
  return params;
}

// What reception may write without internet (public/js/outbox.js): sent later with the time it happened.
const OFFLINE = /^\/api\/(stays(\/\d+\/(pay|extend|checkout))?|shift\/(restaurant|expense|wage)|reservations|pos\/checks)$/;
function happenedAt(req, path, body) {
  const at = req.headers['x-happened-at'];
  if (!at || req.method !== 'POST' || !OFFLINE.test(path)) return null;
  if (!isStamp(at)) throw new HttpError(400, 'Yazının vaxtı düzgün deyil');
  // The drawer of a closed shift has been counted: nothing is added to it afterwards.
  const shift = openShift();
  const money = path === '/api/reservations' ? body?.deposit : path !== '/api/pos/checks' || body?.close;
  if (money && shift && at < shift.opened_at.slice(0, 16)) {
    throw new HttpError(409, `Bu yazı (${at}) indiki növbə açılmazdan əvvələ aiddir, o növbənin kassası artıq sayılıb.`, 'old_shift');
  }
  const now = nowStamp();
  return at <= now ? at : null; // a computer whose clock is ahead
}

/** For a watching service outside: is the program up and the database answering? Says nothing about the hotel. */
function health() {
  db.prepare('SELECT 1 FROM settings LIMIT 1').get();
  return { ok: true };
}

export async function handleApi(req, res, url) {
  const send = (status, data) => {
    // Guest data must never be kept by a proxy or CDN.
    // A list cut at its limit says so (X-Truncated: the number of rows shown), so the page can tell the user.
    const extra = Array.isArray(data) && data.truncated ? { 'X-Truncated': String(data.length) } : {};
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
    res.end(JSON.stringify(data));
  };
  try {
    if (url.pathname.startsWith('/api/auth/')) return await handleAuth(req, res, url, send);
    if (url.pathname.startsWith('/api/phone/device/')) return await handlePhone(req, res, url, send, readJson);
    const user = currentUser(req);
    if (url.pathname === '/api/health') return send(200, health());
    if (!user && authEnabled()) throw new HttpError(401, 'Daxil olmaq lazımdır', 'unauthorized');
    if (req.method === 'GET' && url.pathname === '/api/changes') return waitForChange(req, res, url, user, send);
    let found = null;
    const pathParts = url.pathname.split('/');
    for (const r of routes) {
      const params = r.method === req.method ? matchRoute(r.parts, pathParts) : null;
      if (params) { found = { r, params }; break; }
    }
    if (!found) throw new HttpError(404, 'Tapılmadı');
    requirePerm(user, found.r.perm);
    // A file upload (a photo sent as base64) may be larger than an ordinary form.
    const max = url.pathname.endsWith('/files') ? Math.ceil(MAX_FILE * 1.4) + 4096 : 1e6;
    const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req, max) : {};
    const query = Object.fromEntries(url.searchParams);
    // The same form sent twice (a lost connection, then "Yadda saxla" again) is written once.
    const key = req.method === 'POST' ? req.headers['idempotency-key'] : null;
    const done = key && replay(key, user, url.pathname);
    if (done) return send(200, done);
    if (req.method === 'GET') upkeep();
    const at = happenedAt(req, url.pathname, body);
    const run = () => found.r.handler({ params: found.params, query, body, user });
    const result = at ? withClock(at, run) : await run();
    if (key) remember(key, user, url.pathname, result ?? { ok: true });
    if (req.method !== 'GET' && !url.pathname.startsWith('/api/phone/')) changed(req.headers['x-tab']);
    if (result instanceof Download) return await result.sendTo(res);
    if (result instanceof RawFile) {
      res.writeHead(200, {
        'Content-Type': result.mime, 'Content-Length': result.data.length, 'Cache-Control': 'no-store',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(result.name)}`,
      });
      return res.end(result.data);
    }
    send(200, result ?? { ok: true });
  } catch (e) {
    if (e instanceof HttpError) send(e.status, { error: e.message, code: e.code });
    else {
      console.error(e);
      if (res.headersSent) res.destroy(); // a download cut half-way: let the browser see it failed
      else send(500, { error: 'Serverdə xəta baş verdi' });
    }
  }
}

// ---------------------------------------------------------------- login
async function handleAuth(req, res, url, send) {
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/auth/me') {
    const enabled = authEnabled();
    const user = enabled ? currentUser(req) : null;
    return send(200, { auth_enabled: enabled, logged_in: !enabled || !!user, user: user && { ...user, name: ownName(user) }, second_step: !!user && secondStepOn(user.id), hotel_name: getSettings().hotel_name,
      ...(!enabled || user ? { settings: getSettings() } : {}) }); // with it the page opens a request sooner
  }
  if (route === 'POST /api/auth/login') {
    const { username, password, code } = await readJson(req);
    // A computer this person has signed in on before is counted by itself: a stranger's wrong tries can't lock it out.
    const device = knownDevice(req, username);
    const keys = device ? [device] : [clientKey(req), accountKey(username)];
    keys.forEach(assertNotLocked);
    const fail = (message, why) => { keys.forEach(recordFailure); throw new HttpError(401, message, why); };
    const user = checkLogin(username, password) || fail('İstifadəçi adı və ya şifrə yanlışdır', 'bad_password');
    if (!device && secondStepOn(user.id)) {
      if (!code) throw new HttpError(401, 'Telefonunuzdakı proqramın göstərdiyi 6 rəqəmli kodu yazın', 'need_code');
      if (!checkCode(user.id, code)) fail('Kod düz gəlmir', 'bad_code');
    }
    keys.forEach(clearFailures);
    res.setHeader('Set-Cookie', [sessionCookie(req, createSession(user.id)), ...(device ? [] : [deviceCookie(req, user.id)])]);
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
    res.setHeader('Set-Cookie', [sessionCookie(req, createSession(user.id)), deviceCookie(req, user.id)]);
    return send(200, { ok: true });
  }
  if (route.startsWith('POST /api/auth/second-step/')) {
    const user = currentUser(req);
    if (!user) throw new HttpError(401, 'Daxil olmaq lazımdır', 'unauthorized');
    const { password, code } = await readJson(req);
    const key = clientKey(req);
    if (route.endsWith('/start')) return send(200, startSecondStep(user, getSettings().hotel_name));
    assertNotLocked(key);
    try { if (route.endsWith('/on')) turnOnSecondStep(user, code); else if (route.endsWith('/off')) turnOffSecondStep(user, password); else throw new HttpError(404, 'Tapılmadı'); } catch (e) {
      if (['bad_password', 'bad_code'].includes(e.code)) recordFailure(key);
      throw e;
    }
    return send(200, { ok: true });
  }
  if (route === 'POST /api/auth/logout') {
    destroySession(req);
    res.setHeader('Set-Cookie', sessionCookie(req, null));
    return send(200, { ok: true });
  }
  throw new HttpError(404, 'Tapılmadı');
}

function readJson(req, max = 1e6) {
  return new Promise((resolve, reject) => {
    // Collected as bytes: a letter like "ə" is two bytes and may arrive split between two pieces.
    let chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= max) return chunks.push(c);
      // Too large: answer 413 and ignore the rest; someone who keeps sending is cut off.
      chunks = [];
      reject(new HttpError(413, 'Sorğu çox böyükdür'));
      if (size > max + 32e6) req.destroy();
    });
    req.on('end', () => {
      if (size > max) return;
      if (!size) return resolve({});
      let parsed;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(new HttpError(400, 'Yanlış məlumat formatı')); }
      // Handlers read fields off an object: null, a list or a bare value is a bad request, not a server error.
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(new HttpError(400, 'Yanlış məlumat formatı'));
      resolve(parsed);
    });
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------- constants
const METHODS = ['cash', 'card', 'transfer'];
const TX_TYPES = ['charge', 'payment', 'refund', 'income', 'expense'];
const GUEST_TX = ['charge', 'payment', 'refund'];
const HOUSEKEEPING = ['clean', 'dirty', 'out_of_order'];
export const SOURCES = ['Birbaşa', 'Telefon', 'WhatsApp', 'Booking.com', 'Airbnb', 'Agentlik', 'Digər'];
const money = (v, name) => cents(v, name);
// Name recorded on money entries ('' while the app runs without accounts).
const who = (user) => user?.username || '';

// ---------------------------------------------------------------- settings
route('GET', '/api/settings', 'any', () => getSettings());

route('PUT', '/api/settings', 'settings', ({ body }) => {
  if (body.hotel_name !== undefined) {
    const name = str(body.hotel_name, 100);
    if (!name) throw new HttpError(400, 'Otelin adı tələb olunur');
    setSetting('hotel_name', name);
  }
  if (body.stay_hours !== undefined) {
    setSetting('stay_hours', int(body.stay_hours, 'Qalma müddəti (saat)', { min: 1, max: 72 }));
  }
  if (body.checkin_time !== undefined) {
    const v = str(body.checkin_time, 5);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new HttpError(400, 'Giriş saatı SS:DD şəklində olmalıdır, məs. 14:00');
    setSetting('checkin_time', v);
  }
  if (body.blind_count !== undefined) setSetting('blind_count', body.blind_count === false || body.blind_count === '0' ? '0' : '1');
  if (body.hour_rate !== undefined) {
    setSetting('hour_rate', body.hour_rate === '' || body.hour_rate === null ? '' : int(body.hour_rate, 'Saatlıq qiymət', { min: 0, max: 10000000 }));
  }
  if (body.desk_discount_max !== undefined) setSetting('desk_discount_max', int(body.desk_discount_max, 'Güzəşt həddi (%)', { min: 0, max: 100 }));
  if (body.id_photo_months !== undefined) setSetting('id_photo_months', int(body.id_photo_months, 'Sənəd şəkillərinin saxlanma müddəti (ay)', { min: 0, max: 120, def: 0 }));
  if (body.receipt_width !== undefined) setSetting('receipt_width', String(body.receipt_width) === '58' ? '58' : '80');
  if (body.receipt_phone !== undefined) setSetting('receipt_phone', str(body.receipt_phone, 60));
  if (body.receipt_note !== undefined) setSetting('receipt_note', str(body.receipt_note, 200));
  if (body.currency !== undefined) {
    const cur = str(body.currency, 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) throw new HttpError(400, 'Valyuta 3 hərfli kod olmalıdır, məs. AZN, USD, EUR');
    setSetting('currency', cur);
  }
  return getSettings();
});

// ---------------------------------------------------------------- staff accounts and groups (administrators only)
/** Forgotten, the group would make the person an administrator: only the first account may come without one. */
export function groupFor(id) {
  if (id) return int(id, 'Qrup', { min: 1 });
  if (authEnabled()) throw new HttpError(400, 'Qrupu seçin');
  return null;
}
route('GET', '/api/users', 'admin', () => listUsers());
route('POST', '/api/users', 'admin', ({ body }) =>
  createUser(body.username, body.password, groupFor(body.group_id)));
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
    type: str(b.type, 50) || 'Standart',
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

// One price for every room of a type, all or nothing. Bookings keep the price they were made with.
route('PUT', '/api/rooms/rate-by-type', 'rooms', ({ body }) => tx(() => {
  const type = str(body.type, 40);
  if (!type) throw new HttpError(400, 'Otaq növü tələb olunur');
  const rate = money(body.rate, 'Qiymət');
  const { changes } = db.prepare('UPDATE rooms SET rate = ? WHERE type = ?').run(rate, type);
  if (!changes) throw new HttpError(404, 'Bu növdə otaq yoxdur');
  return { updated: changes };
}));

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
  const stays = db.prepare('SELECT COUNT(*) AS n FROM stays WHERE room_id = ?').get(id).n;
  if (n + stays > 0) {
    const what = [n && `${n} rezervasiyası`, stays && `${stays} girişi (12 saatlıq)`].filter(Boolean).join(' və ');
    throw new HttpError(409, `Bu otağın ${what} var, ona görə silinə bilməz. Əvəzində "xidmətdən kənar" kimi qeyd edin.`);
  }
  db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
});

route('POST', '/api/rooms/:id/housekeeping', 'housekeeping', ({ params, body, user }) => {
  const id = int(params.id, 'id');
  roomById(id);
  markRoom(id, oneOf(body.status, HOUSEKEEPING, 'Status'), who(user));
  return roomById(id);
});

// ---------------------------------------------------------------- reservations
db.function('fold', { deterministic: true }, foldText);
const RES_SELECT = `
  SELECT r.*, rm.number AS room_number, rm.type AS room_type, rm.floor AS room_floor,
    (SELECT regular FROM guests g WHERE g.id = r.guest_id) AS regular,
    (SELECT blacklisted FROM guests g WHERE g.id = r.guest_id) AS blacklisted,
    (SELECT blacklist_reason FROM guests g WHERE g.id = r.guest_id) AS blacklist_reason,
    (SELECT notes FROM guests g WHERE g.id = r.guest_id) AS guest_notes,
    COALESCE((SELECT SUM(amount) FROM transactions t
              WHERE t.reservation_id = r.id AND t.voided = 0 AND t.type = 'charge'), 0) AS charges,
    COALESCE((SELECT SUM(CASE t.type WHEN 'payment' THEN t.amount ELSE -t.amount END) FROM transactions t
              WHERE t.reservation_id = r.id AND t.voided = 0 AND t.type IN ('payment','refund')), 0) AS paid
  FROM reservations r JOIN rooms rm ON rm.id = r.room_id`;
const finOfGuest = (id) => (id && db.prepare('SELECT fin FROM guests WHERE id = ?').get(id)?.fin) || '';

// Before check-in the room charge isn't posted yet, so "total" includes the expected room cost.
function decorate(r) {
  r.nights = nightsBetween(r.check_in, r.check_out);
  r.total = r.charges + (r.status === 'booked' ? r.nights * r.rate : 0);
  r.due = r.total - r.paid;
  return r;
}

function listReservations(where = '1=1', params = [], order = 'r.check_in, CAST(rm.number AS INTEGER)', limit = 1000) {
  return limited(db.prepare(`${RES_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ${limit + 1}`).all(...params).map(decorate), limit);
}

function getReservation(id) {
  const r = db.prepare(`${RES_SELECT} WHERE r.id = ?`).get(id);
  if (!r) throw new HttpError(404, 'Rezervasiya tapılmadı');
  r.fin = finOfGuest(r.guest_id);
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

// A 12-hour guest keeps the room until their stay ends, and past that until they actually leave.
const stayBlocks = (s, ci, co) => ci <= (s.due_at.slice(0, 10) > today() ? s.due_at.slice(0, 10) : today()) && co > today();

/** Money taken in the same step as something else, on a guest's bill. */
function takePayment(id, p, user, category, description) {
  const amount = p?.amount ? money(p.amount, 'Ödəniş') : 0;
  if (!amount) return;
  requirePerm(user, 'folio');
  assertOnDuty(user);
  insertTx({ reservation_id: id, type: 'payment', category, description, amount, method: oneOf(p.method || 'cash', METHODS, 'Ödəmə üsulu'), by: who(user) });
}

function assertFree(room, ci, co, excludeId) {
  const stay = activeStays().find((s) => s.room_id === room.id);
  if (stay && stayBlocks(stay, ci, co)) {
    throw new HttpError(409, `Otaq ${room.number} doludur — ${stay.guest_name} (12 saatlıq, ${stay.due_at}-dək).`);
  }
  const c = conflicts(ci, co, excludeId, room.id)[0];
  if (c) {
    throw new HttpError(409,
      `Otaq ${room.number} bu tarixlərdə boş deyil — ${c.guest_name} (${c.check_in} → ${c.check_out}).`);
  }
}

function resInput(b, ex = {}) {
  const guest_name = str(b.guest_name, 120);
  if (!guest_name) throw new HttpError(400, 'Qonağın adı tələb olunur');
  const check_in = date(b.check_in, 'Giriş tarixi');
  const check_out = date(b.check_out, 'Çıxış tarixi');
  if (check_out <= check_in) throw new HttpError(400, 'Çıxış tarixi girişdən sonra olmalıdır');
  if (nightsBetween(check_in, check_out) > 365) throw new HttpError(400, 'Qalma müddəti ən çox 365 gecə ola bilər');
  return {
    guest_name,
    phone: phoneNo(b.phone, ex.phone),
    email: str(b.email, 120),
    id_document: str(b.id_document, 80),
    adults: int(b.adults, 'Böyüklər', { min: 1, max: 50, def: 1 }),
    children: int(b.children, 'Uşaqlar', { min: 0, max: 50, def: 0 }),
    room_id: int(b.room_id, 'Otaq', { min: 1 }),
    check_in,
    check_out,
    rate: b.rate === undefined || b.rate === null || b.rate === '' ? null : money(b.rate, 'Qiymət'),
    notes: str(b.notes, 2000),
    source: b.source ? oneOf(str(b.source, 30), SOURCES, 'Mənbə') : '',
  };
}

// Keeps the single automatic "room" charge equal to nights × rate once the guest is checked in.
function syncRoomCharge(id, by = '') {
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
    db.prepare(`INSERT INTO transactions(reservation_id, type, category, description, amount, date, is_room_charge, created_by)
                VALUES (?, 'charge', 'Otaq', ?, ?, ?, 1, ?)`).run(id, desc, amount, r.check_in, by);
  }
}

// ---- who changed what on a reservation (price, dates, room, guest details)
db.exec(`CREATE TABLE IF NOT EXISTS reservation_changes (
  id             INTEGER PRIMARY KEY,
  reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  at             TEXT    NOT NULL,
  by             TEXT    NOT NULL DEFAULT '',
  field          TEXT    NOT NULL,
  old_value      TEXT    NOT NULL DEFAULT '',
  new_value      TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_res_changes ON reservation_changes(reservation_id);`);

const TRACKED = ['room_id', 'check_in', 'check_out', 'rate', 'guest_name', 'phone', 'id_document', 'email', 'adults', 'children', 'source', 'notes'];
function logChange(id, by, field, oldValue, newValue) {
  db.prepare('INSERT INTO reservation_changes(reservation_id, at, by, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, nowStamp(), by, field, String(oldValue ?? ''), String(newValue ?? ''));
}
function logChanges(id, by, before, after) {
  for (const f of TRACKED) {
    if (after[f] === undefined || String(before[f] ?? '') === String(after[f] ?? '')) continue;
    if (f === 'room_id') logChange(id, by, f, roomById(before[f])?.number, roomById(after[f])?.number);
    else logChange(id, by, f, before[f], after[f]);
  }
}
const reservationChanges = (id) => db.prepare('SELECT at, by, field, old_value, new_value FROM reservation_changes WHERE reservation_id = ? ORDER BY id').all(id);

// Bookings for the same room that a guest leaving later than planned now overlaps: they must be moved.
const clashesAfterLateCheckout = (r, newCheckOut) => (newCheckOut > r.check_out
  ? conflicts(r.check_out, newCheckOut, r.id, r.room_id).filter((c) => c.status === 'booked')
  : []);

function folioBalance(id) {
  return db.prepare(`SELECT COALESCE(SUM(CASE type WHEN 'payment' THEN -amount ELSE amount END), 0) AS b
                     FROM transactions WHERE reservation_id = ? AND voided = 0 AND type IN ('charge','payment','refund')`)
    .get(id).b;
}

// Every entry made while a shift is open belongs to that shift (its cash and its sheet), unless drawer: false.
function insertTx({ reservation_id = null, type, category = '', description = '', amount, method = '', date: d, by = '',
  stay_id = null, staff_id = null, settles = 0, check_id = null, drawer = true }) {
  return db.prepare(`INSERT INTO transactions(reservation_id, type, category, description, amount, method, date, created_by,
                       shift_id, stay_id, staff_id, created_at, settles, check_id)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(reservation_id, type, category, description, amount, method, d || today(), by,
      drawer ? currentShiftId() : null, stay_id, staff_id, writtenAt(), settles, check_id).lastInsertRowid;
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
    where.push('(instr(fold(r.guest_name), ?) > 0 OR r.phone LIKE ? OR r.email LIKE ? OR r.id_document LIKE ? OR rm.number = ? OR CAST(r.id AS TEXT) = ?)');
    params.push(foldText(query.q), q, q, q, query.q.trim(), query.q.trim().replace(/^#/, ''));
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
  r.changes = reservationChanges(r.id);
  r.files = filesOfReservation(r.id);
  return r;
});

route('POST', '/api/reservations', 'reservations.edit', ({ body, user }) => tx(() => {
  const d = resInput(body);
  const room = roomById(d.room_id);
  if (d.rate === null) d.rate = room.rate;
  assertPrice(user, d.rate, room.rate, 'Gecəlik qiymət');
  assertFree(room, d.check_in, d.check_out, 0);
  const guest_id = resolveGuest({ guest_id: body.guest_id, name: d.guest_name, phone: d.phone, id_document: d.id_document, email: d.email, fin: finNo(body.fin) }, who(user));
  assertNotBlacklisted(guest_id, user, !!body.force_blacklist);
  assertNotAlike(guest_id, user, !!body.not_same_person);
  const { lastInsertRowid: id } = db.prepare(`
    INSERT INTO reservations(room_id, guest_name, phone, email, id_document, adults, children, check_in, check_out, rate, notes, source, guest_id, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(d.room_id, d.guest_name, d.phone, d.email, d.id_document, d.adults, d.children, d.check_in, d.check_out, d.rate, d.notes, d.source, guest_id, who(user), writtenAt());
  const deposit = body.deposit ? money(body.deposit, 'Beh') : 0;
  if (deposit > 0) {
    requirePerm(user, 'folio');
    assertOnDuty(user);
    insertTx({ reservation_id: id, type: 'payment', category: 'Beh', description: 'Beh',
      amount: deposit, method: oneOf(body.deposit_method || 'cash', METHODS, 'Ödəmə üsulu'), by: who(user) });
  }
  return getReservation(id);
}));

route('PUT', '/api/reservations/:id', 'reservations.edit', ({ params, body, user }) => tx(() => {
  const id = int(params.id, 'id');
  const ex = rawReservation(id);
  const d = resInput({ ...ex, ...body }, ex);
  if (d.rate === null) d.rate = ex.rate;
  if (d.rate < ex.rate) assertPrice(user, d.rate, Math.max(ex.rate, roomById(d.room_id).rate), 'Gecəlik qiymət');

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
    markRoom(ex.room_id, 'dirty', who(user), 'moved');
  }
  const fin = body.fin === undefined ? undefined : finNo(body.fin);
  const owner = guestByFin(fin);
  const sameGuest = ex.guest_id && !(owner && owner.id !== ex.guest_id) && !body.guest_id && d.guest_name === ex.guest_name && d.phone === ex.phone && d.id_document === ex.id_document;
  const guest_id = sameGuest ? ex.guest_id
    : resolveGuest({ guest_id: body.guest_id, name: d.guest_name, phone: d.phone, id_document: d.id_document, email: d.email, fin }, who(user));
  if (fin || (fin === '' && guest_id === ex.guest_id)) setFin(guest_id, fin);
  if (guest_id !== ex.guest_id) assertNotBlacklisted(guest_id, user, !!body.force_blacklist);
  logChanges(id, who(user), ex, d);
  db.prepare(`UPDATE reservations SET room_id=?, guest_name=?, phone=?, email=?, id_document=?, adults=?, children=?,
              check_in=?, check_out=?, rate=?, notes=?, source=?, guest_id=? WHERE id=?`)
    .run(d.room_id, d.guest_name, d.phone, d.email, d.id_document, d.adults, d.children,
      d.check_in, d.check_out, d.rate, d.notes, d.source, guest_id, id);
  // A new check-out date replaces any hours added to the old one.
  if (d.check_out !== ex.check_out) db.prepare(`UPDATE reservations SET late_until = '' WHERE id = ?`).run(id);
  syncRoomCharge(id, who(user));
  // "Uzat" with money: both or neither, so pressing again after a refusal doesn't lengthen the stay twice.
  takePayment(id, body.payment, user, 'Ödəniş', 'Uzatma');
  return getReservation(id);
}));

// Staying on by the hour after the check-out time: the hours are charged to the guest's bill (10 ₼ an hour
// unless another price is set or given). Going past midnight needs the room free that night.
route('POST', '/api/reservations/:id/extend-hours', 'checkinout', ({ params, body, user }) => tx(() => {
  const id = int(params.id, 'id');
  const r = rawReservation(id);
  if (r.status !== 'checked_in') throw new HttpError(400, 'Yalnız oteldə olan qonağın qalmasını uzatmaq olar.');
  const hours = int(body.hours, 'Saat', { min: 1, max: 72 });
  const base = r.late_until || `${r.check_out} ${getSettings().checkout_time || '12:00'}`;
  const until = addHours(base, hours);
  if (until.slice(0, 10) > r.check_out) assertFree(roomById(r.room_id), r.check_out, addDays(until.slice(0, 10), 1), id);
  const rate = hourRate(r.rate);
  const amount = body.price === undefined || body.price === '' ? hours * rate : money(body.price, 'Qiymət');
  assertPrice(user, amount, hours * rate, 'Uzatmanın qiyməti');
  db.prepare('UPDATE reservations SET late_until = ? WHERE id = ?').run(until, id);
  logChange(id, who(user), 'late_until', r.late_until, until);
  if (amount > 0) {
    insertTx({ reservation_id: id, type: 'charge', category: 'Gec çıxış', amount, date: today(), by: who(user),
      description: `Gec çıxış +${hours} saat (${until.slice(11)}-dək)` });
  }
  takePayment(id, body.payment, user, 'Ödəniş', 'Uzatma');
  return getReservation(id);
}));

route('POST', '/api/reservations/:id/checkin', 'checkinout', ({ params, body, user }) => tx(() => {
  const id = int(params.id, 'id');
  const r = rawReservation(id);
  if (r.status !== 'booked') throw new HttpError(400, 'Yalnız bron edilmiş rezervasiya üçün giriş etmək olar.');
  const t = today();
  if (r.check_in > t) {
    throw new HttpError(400, `Giriş tarixi: ${r.check_in}. Erkən giriş üçün rezervasiyada giriş tarixini bu günə dəyişin.`);
  }
  if (r.check_out <= t) throw new HttpError(400, `Bu bronun vaxtı keçib (çıxış ${r.check_out}). Qonaq indi gəlibsə, əvvəlcə "Düzəliş" ilə çıxış tarixini dəyişin.`, 'booking_past');
  const room = roomById(r.room_id);
  if (room.housekeeping === 'out_of_order') throw new HttpError(409, `Otaq ${room.number} xidmətdən kənardır.`);
  const occ = roomOccupant(r.room_id);
  if (occ) throw new HttpError(409, `Otaq ${room.number} hələ doludur (${occ}). Əvvəlcə həmin qonağın çıxışını edin.`);
  assertNotBlacklisted(r.guest_id, user, !!body.force_blacklist);
  if (room.housekeeping === 'dirty' && !body.force) {
    throw new HttpError(409, `Otaq ${room.number} çirkli kimi qeyd olunub.`, 'room_dirty');
  }
  db.prepare(`UPDATE reservations SET status = 'checked_in', checked_in_at = ?, checked_in_by = ?, checkin_shift_id = ?, guest_waiting_at = NULL WHERE id = ?`)
    .run(nowStamp(), who(user), currentShiftId() || null, id);
  autoRegular(r.guest_id); // the 3rd visit makes the guest DM
  syncRoomCharge(id, who(user));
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
    extras: r.charges - posted, charges, paid: r.paid, balance: charges - r.paid,
    clashes: clashesAfterLateCheckout(r, co) };
});

route('POST', '/api/reservations/:id/checkout', 'checkinout', ({ params, body, user }) => tx(() => {
  const id = int(params.id, 'id');
  const r = rawReservation(id);
  if (r.status !== 'checked_in') throw new HttpError(400, 'Qonaq giriş etməyib.');
  assertNoOpenBill('reservation_id', id);
  const pay = body.payment && body.payment.amount ? money(body.payment.amount, 'Ödəniş') : 0;
  if (pay > 0) {
    assertOnDuty(user);
    insertTx({ reservation_id: id, type: 'payment', category: 'Yekun ödəniş', description: 'Çıxışda ödəniş',
      amount: pay, method: oneOf(body.payment.method || 'cash', METHODS, 'Ödəmə üsulu'), by: who(user) });
  }
  const co = checkoutDate(r);
  const clashes = clashesAfterLateCheckout(r, co);
  if (co !== r.check_out) logChange(id, who(user), 'check_out', r.check_out, co);
  db.prepare(`UPDATE reservations SET status = 'checked_out', check_out = ?, checked_out_at = ?, checked_out_by = ? WHERE id = ?`)
    .run(co, nowStamp(), who(user), id);
  syncRoomCharge(id, who(user));
  const bal = folioBalance(id);
  if (bal > 0 && !body.force) {
    throw new HttpError(409, `Qonağın hələ ${(bal / 100).toFixed(2).replace('.', ',')} borcu var.`, 'balance_due'); // rolls back
  }
  markRoom(r.room_id, 'dirty', who(user), 'left');
  return { ...getReservation(id), clashes };
}));

for (const [action, status] of [['cancel', 'cancelled'], ['no-show', 'no_show']]) {
  route('POST', `/api/reservations/:id/${action}`, 'reservations.edit', ({ params, user }) => {
    const id = int(params.id, 'id');
    const r = rawReservation(id);
    if (r.status !== 'booked') throw new HttpError(400, 'Bu əməliyyat yalnız hələ gəlməmiş (bron) rezervasiyalar üçündür.');
    db.prepare('UPDATE reservations SET status = ?, status_by = ?, status_at = ? WHERE id = ?').run(status, who(user), nowStamp(), id);
    return getReservation(id);
  });
}

route('GET', '/api/availability', 'reservations.view', ({ query }) => {
  const ci = date(query.check_in, 'Giriş tarixi');
  const co = date(query.check_out, 'Çıxış tarixi');
  if (co <= ci) throw new HttpError(400, 'Çıxış tarixi girişdən sonra olmalıdır');
  const exclude = query.exclude ? int(query.exclude, 'exclude') : 0;
  const busy = conflicts(ci, co, exclude);
  for (const st of activeStays()) {
    if (stayBlocks(st, ci, co)) {
      busy.push({ id: 0, room_id: st.room_id, guest_name: `${st.guest_name} (12 saat)`, check_in: st.started_at.slice(0, 10), check_out: st.due_at.slice(0, 10), status: 'stay' });
    }
  }
  return allRooms().map((rm) => {
    const c = busy.find((x) => x.room_id === rm.id);
    return { ...rm, available: !c, conflict: c || null };
  });
});

// What reception's computer keeps to show free rooms by date without internet (public/js/outbox.js).
route('GET', '/api/availability/blocks', 'reservations.view', () => db.prepare(`
  SELECT id, room_id, guest_name, check_in, check_out, status FROM reservations
  WHERE status = 'checked_in' OR (status = 'booked' AND check_out > ?) ORDER BY check_in LIMIT 2000`).all(today()));

// ---------------------------------------------------------------- room map & front desk
// Everyone sees which rooms are taken; guest names and phones only with 'reservations.view'.
const anonymous = (r) => r && {
  status: r.status, check_in: r.check_in, check_out: r.check_out, adults: r.adults, children: r.children,
  kind: r.kind, started_at: r.started_at, due_at: r.due_at, overdue: r.overdue,
};

// A 12-hour stay shaped like a reservation, so the map and the room panel can show it the same way.
const stayAsOccupant = (s, now) => s && {
  kind: 'stay', id: s.id, guest_name: s.guest_name, phone: s.phone, adults: s.persons, children: 0,
  status: 'checked_in', check_in: s.started_at.slice(0, 10), check_out: s.due_at.slice(0, 10),
  started_at: s.started_at, due_at: s.due_at, overdue: s.due_at <= now, checked_in_at: s.started_at, due: s.due, res_due: s.res_due,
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

  const stays = d === t ? activeStays() : [];
  const now = nowStamp();
  const ready = d === t ? new Map(readinessAlerts(occupiedNow()).map((a) => [a.room_id, { level: a.level, waiting_minutes: a.waiting_minutes, text: readinessText(a) }])) : new Map();
  const rooms = allRooms().map((room) => {
    const mine = res.filter((r) => r.room_id === room.id);
    const covers = (r) => r.check_in <= d && r.check_out > d;
    const occupant =
      stayAsOccupant(stays.find((s) => s.room_id === room.id), now) ||
      mine.find((r) => r.status === 'checked_in' && (d === t || covers(r))) ||
      mine.find((r) => r.status === 'checked_out' && covers(r)) || null;
    const booking = mine.find((r) => r.status === 'booked' && covers(r)) || null;
    const departing = occupant
      ? occupant.kind === 'stay' ? occupant.due_at.slice(0, 10) <= d : occupant.status === 'checked_in' && occupant.check_out <= d
      : d > t && mine.some((r) => r.status === 'booked' && r.check_out === d);
    const state = occupant ? 'occupied' : booking ? (booking.check_in === d ? 'arriving' : 'reserved') : 'available';
    const rd = ready.get(room.id) || null;
    return guests
      ? { ...room, state, occupant, booking, departing, ready: rd }
      : { ...room, state, occupant: anonymous(occupant), booking: anonymous(booking), departing, ready: rd && { level: rd.level, waiting_minutes: rd.waiting_minutes } };
  });
  return { date: d, today: t, rooms };
});

/** Rooms with a guest in them now (a 12-hour stay or a checked-in reservation). */
function occupiedNow() {
  return new Set([
    ...activeStays().map((s) => s.room_id),
    ...db.prepare(`SELECT room_id FROM reservations WHERE status = 'checked_in'`).all().map((r) => r.room_id),
  ]);
}

// Rooms not ready for today's guests (see readiness.js): reception and housekeeping get corner cards.
route('GET', '/api/alerts/rooms', 'any', ({ user }) => {
  if (!can(user, 'checkinout') && !can(user, 'housekeeping') && !can(user, 'reservations.view')) throw forbidden();
  return { now: nowStamp(), checkin_time: checkinTime(),
    rooms: readinessAlerts(occupiedNow()).map((a) => ({ ...a, text: readinessText(a) })) };
});

// What a phone in somebody's pocket should ring for (the Android app; public/js/alerts.js shows them in a browser):
// housekeeping: a room to clean and who is waiting for it; reception: a waiter's order; a waiter: their order was taken in.
route('GET', '/api/alerts/mine', 'any', ({ user }) => {
  const out = [];
  if (can(user, 'housekeeping') && !can(user, 'checkinout')) {
    for (const a of readinessAlerts(occupiedNow()).filter((x) => x.level !== 'ready')) {
      out.push({ key: `ready|${a.reservation_id}|${a.level}`, title: a.level === 'waiting' ? `Otaq ${a.room_number}: qonaq gözləyir` : `Otaq ${a.room_number}: bu gün qonaq gəlir`, text: readinessText(a), url: '#/housekeeping' });
    }
    const WHY = { left: 'qonaq çıxıb', moved: 'qonaq başqa otağa keçib' };
    for (const r of db.prepare(`SELECT r.id, r.number, d.at, d.why FROM rooms r JOIN room_dirty d ON d.room_id = r.id
      WHERE r.housekeeping = 'dirty' AND d.at >= ? AND d.by != ? ORDER BY d.at`).all(addHours(nowStamp(), -12), who(user))) {
      out.push({ key: `dirty|${r.id}|${r.at}`, room: r.number, title: `Otaq ${r.number} təmizlənməlidir`, text: `${r.at.slice(11, 16)} · ${WHY[r.why] || 'resepşndən göndərilib'}`, url: '#/housekeeping' });
    }
  }
  return [...out, ...orderAlerts(user)];
});

// The guest is at the desk but the room isn't clean: housekeeping sees "Qonaq gözləyir" until it is.
route('POST', '/api/reservations/:id/waiting', 'checkinout', ({ params, body }) => {
  const r = getReservation(int(params.id, 'id'));
  if (r.status !== 'booked') throw new HttpError(400, 'Bu rezervasiya giriş gözləmir');
  db.prepare('UPDATE reservations SET guest_waiting_at = ? WHERE id = ?').run(body.off ? null : (r.guest_waiting_at || nowStamp()), r.id);
  return getReservation(r.id);
});

route('GET', '/api/frontdesk', 'reservations.view', ({ user }) => {
  const t = today();
  const rooms = allRooms();
  const inhouse = listReservations(`r.status = 'checked_in'`, [], 'CAST(rm.number AS INTEGER)');
  const stays = activeStays();
  const occupied = new Set([...inhouse.map((r) => r.room_id), ...stays.map((s) => s.room_id)]);
  const cash = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN type IN ('payment','income') THEN amount ELSE -amount END), 0) AS net
    FROM transactions WHERE voided = 0 AND date = ? AND type IN ('payment','income','refund','expense')`).get(t).net;
  return {
    today: t,
    arrivals: (() => {
      const ready = new Map(readinessAlerts(occupied).map((a) => [a.reservation_id, a]));
      return listReservations(`r.status = 'booked' AND r.check_in <= ?`, [t])
        .map((r) => ({ ...r, ready: ready.get(r.id) ? { level: ready.get(r.id).level, waiting_minutes: ready.get(r.id).waiting_minutes } : null }));
    })(),
    departures: listReservations(`r.status = 'checked_in' AND r.check_out <= ?`, [t], 'CAST(rm.number AS INTEGER)'),
    inhouse,
    stays,
    dirty_rooms: rooms.filter((r) => r.housekeeping === 'dirty'),
    stats: {
      rooms: rooms.length,
      occupied: occupied.size,
      available: rooms.filter((r) => !occupied.has(r.id) && r.housekeeping === 'clean').length,
      dirty: rooms.filter((r) => r.housekeeping === 'dirty').length,
      out_of_order: rooms.filter((r) => r.housekeeping === 'out_of_order').length,
      guests: inhouse.reduce((s, r) => s + r.adults + r.children, 0) + stays.reduce((a, s) => a + s.persons, 0),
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
  const rows = db.prepare(`
    SELECT t.*, r.guest_name, rm.number AS room_number
    FROM transactions t
    LEFT JOIN reservations r ON r.id = t.reservation_id
    LEFT JOIN rooms rm ON rm.id = r.room_id
    WHERE ${where.join(' AND ')}
    ORDER BY t.date DESC, t.id DESC LIMIT 2001`).all(...params);
  return limited(rows, 2000);
});

// Guest bills need 'folio'; the hotel's own income and expenses need 'finance'.
const txPermission = (type) => (GUEST_TX.includes(type) ? 'folio' : 'finance');
// Voiding: entries on the open shift's sheet can be corrected by reception; once the shift is closed its money
// is settled, so payments and refunds too need 'finance'. A reservation's charge moves no money: 'folio' is enough.
// An unpaid restaurant order on a 12-hour stay is corrected like any other line of the sheet.
function voidPermission(t) {
  if (t.type === 'charge' && !t.stay_id) return 'folio';
  if (!t.shift_id || t.shift_id !== currentShiftId()) return 'finance';
  if (GUEST_TX.includes(t.type)) return 'folio';
  return t.stay_id && t.category === 'Otaq' ? 'checkinout' : 'shift';
}

route('POST', '/api/transactions', 'any', ({ body, user }) => {
  const type = oneOf(body.type, TX_TYPES, 'Növ');
  requirePerm(user, txPermission(type));
  const amount = money(body.amount, 'Məbləğ');
  if (amount <= 0) throw new HttpError(400, 'Məbləğ sıfırdan böyük olmalıdır');
  const d = body.date ? date(body.date, 'Tarix') : today();
  let reservation_id = null;
  if (d !== today() && !can(user, 'finance')) throw new HttpError(403, 'Pulu yalnız bu günün tarixi ilə yazmaq olar. Başqa tarixi rəhbər yaza bilər.', 'date');
  if (d > today() && type !== 'charge') throw new HttpError(400, 'Gələcək tarixə pul yazmaq olmaz');
  if (GUEST_TX.includes(type)) {
    reservation_id = int(body.reservation_id, 'Rezervasiya', { min: 1 });
    const r = rawReservation(reservation_id);
    if (type === 'refund') {
      const { paid } = getReservation(reservation_id);
      if (amount > paid) throw new HttpError(400, `Qonaq cəmi ${(Math.max(0, paid) / 100).toFixed(2).replace('.', ',')} ödəyib, ondan çox qaytarmaq olmaz.`, 'refund_too_big');
    }
    // A cancelled or no-show booking takes no new charges (its deposit can still be refunded);
    // a bill closed at check-out is reopened only by finance (e.g. a minibar found later).
    if (type === 'charge' && ['cancelled', 'no_show'].includes(r.status)) {
      throw new HttpError(400, 'Ləğv edilmiş və ya gəlməyən rezervasiyaya hesab əlavə etmək olmaz.');
    }
    if (type === 'charge' && r.status === 'checked_out' && !can(user, 'finance')) {
      throw new HttpError(403, 'Qonaq çıxış edib — sonradan hesab əlavə etmək üçün maliyyə icazəsi lazımdır.', 'forbidden');
    }
  }
  const method = type === 'charge' ? '' : oneOf(body.method || 'cash', METHODS, 'Ödəmə üsulu');
  const category = str(body.category, 60) || (type === 'payment' ? 'Ödəniş' : type === 'refund' ? 'Geri qaytarma' : 'Digər');
  if (type !== 'charge') assertOnDuty(user); // money in or out goes into the open shift's drawer
  // The hotel's own income and expenses written here are the office's: reception's drawer is touched only when that is
  // said (from_drawer), and never by an entry of another day.
  const drawer = d === today() && (GUEST_TX.includes(type) || !!body.from_drawer);
  if (body.from_drawer && drawer && !currentShiftId()) throw new HttpError(409, 'Açıq növbə yoxdur, kassadan pul yazmaq olmaz.', 'no_shift');
  const id = insertTx({ drawer, reservation_id, type, category, description: str(body.description, 200), amount, method, date: d, by: who(user) });
  return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
});

route('POST', '/api/transactions/:id/void', 'any', ({ params, user }) => {
  const id = int(params.id, 'id');
  const t = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  if (!t) throw new HttpError(404, 'Əməliyyat tapılmadı');
  const perm = voidPermission(t);
  if (perm === 'finance' && !can(user, 'finance') && (can(user, 'folio') || can(user, 'shift'))) {
    throw new HttpError(403, 'Bu yazı açıq növbəyə aid deyil. Onu yalnız maliyyə icazəsi olan (menecer, administrator) ləğv edə bilər.', 'closed_shift');
  }
  requirePerm(user, perm);
  if (t.type !== 'charge' || t.stay_id) assertOnDuty(user); // only the person on duty corrects their own drawer
  if (t.is_room_charge) throw new HttpError(400, 'Otaq haqqı rezervasiyaya bağlıdır — əvəzində qiyməti və ya tarixləri dəyişin.');
  if (t.voided) throw new HttpError(400, 'Bu əməliyyat artıq ləğv edilib.');
  if (t.check_id) throw new HttpError(400, `Bu yazı restoranın ${t.check_id} nömrəli hesabındandır. "Restoran" səhifəsində həmin hesabı geri açıb düzəldin.`, 'pos_check');
  if (orderPaid(t)) throw new HttpError(400, 'Bu sifarişin pulu alınıb. Əvvəlcə ödənişini ləğv edin.');
  db.prepare('UPDATE transactions SET voided = 1, voided_by = ?, voided_at = ? WHERE id = ?').run(who(user), nowStamp(), id);
});

route('GET', '/api/reports/summary', 'finance', ({ query }) => {
  const from = date(query.from, 'Başlanğıc tarix');
  const to = date(query.to, 'Son tarix');
  if (to < from) throw new HttpError(400, 'Son tarix başlanğıc tarixdən əvvəl ola bilməz');

  // A restaurant order left on a 12-hour stay's bill is revenue when it is paid (its income), not twice.
  // Room charges of reservations are counted night by night below, not on the day they were posted.
  const rows = db.prepare(`
    SELECT type, category, method, SUM(amount) AS total, COUNT(*) AS count
    FROM transactions WHERE voided = 0 AND is_room_charge = 0 AND NOT (type = 'charge' AND stay_id IS NOT NULL) AND date BETWEEN ? AND ?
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

  const end = addDays(to, 1);
  const overlap = (ci, co) => nightsBetween(ci > from ? ci : from, co < end ? co : end);

  // A stay from 31 December to 2 January is one night of December's revenue and one of January's.
  const roomCharges = db.prepare(`SELECT t.amount, r.check_in, r.check_out FROM transactions t
    JOIN reservations r ON r.id = t.reservation_id
    WHERE t.voided = 0 AND t.is_room_charge = 1 AND r.check_in < ? AND r.check_out > ?`).all(end, from);
  for (const c of roomCharges) {
    const total = nightsBetween(c.check_in, c.check_out);
    const part = total > 0 ? Math.round((c.amount * overlap(c.check_in, c.check_out)) / total) : 0;
    if (!part) continue;
    revenue.total += part;
    revenue.byCategory[ROOM] = (revenue.byCategory[ROOM] || 0) + part;
  }

  // Occupancy: room-nights sold in the period against rooms that could be sold.
  // - Sold: guests who came (in the hotel or left) and, from today on, bookings still expected. A booking left
  //   "booked" after its date never came, so it isn't a sale. A 12-hour stay sells its room for that day;
  //   a room sold twice a day still counts once for occupancy, but both prices go into the average price.
  // - Available: every room every day, minus rooms out of order from today on (their past isn't recorded).
  const t = today();
  const roomCount = db.prepare('SELECT COUNT(*) AS n FROM rooms').get().n;
  const outOfOrder = db.prepare(`SELECT COUNT(*) AS n FROM rooms WHERE housekeeping = 'out_of_order'`).get().n;
  const nights = new Set();
  let roomRevenue = 0;
  let sales = 0;
  const resRows = db.prepare(`SELECT room_id, check_in, check_out, rate, status FROM reservations
    WHERE status IN ('booked','checked_in','checked_out') AND check_in < ? AND check_out > ?`).all(end, from);
  for (const s of resRows) {
    let ci = s.check_in > from ? s.check_in : from;
    const co = s.check_out < end ? s.check_out : end;
    if (s.status === 'booked' && ci < t) ci = t;
    for (let d = ci; d < co; d = addDays(d, 1)) { nights.add(`${s.room_id}|${d}`); roomRevenue += s.rate; sales++; }
  }
  const stayRows = db.prepare(`SELECT room_id, substr(started_at, 1, 10) AS d, price FROM stays
    WHERE status != 'void' AND substr(started_at, 1, 10) BETWEEN ? AND ?`).all(from, to);
  for (const s of stayRows) { nights.add(`${s.room_id}|${s.d}`); roomRevenue += s.price; sales++; }
  const sold = nights.size;
  const days = nightsBetween(from, end);
  const futureDays = to < t ? 0 : nightsBetween(from > t ? from : t, end);
  const available = Math.max(0, roomCount * days - outOfOrder * futureDays);

  const outstanding = db.prepare(`SELECT * FROM (${RES_SELECT}) x
    WHERE x.status IN ('checked_in','checked_out','cancelled','no_show') AND x.charges - x.paid != 0
    ORDER BY x.check_out DESC LIMIT 200`).all().map(decorate);

  // Bookings arriving in the period, by where they came from.
  const bySource = db.prepare(`SELECT source, COUNT(*) AS count,
      SUM((julianday(check_out) - julianday(check_in)) * rate) AS amount
    FROM reservations WHERE status IN ('booked','checked_in','checked_out') AND check_in BETWEEN ? AND ?
    GROUP BY source ORDER BY count DESC`).all(from, to).map((r) => ({ ...r, amount: Math.round(r.amount) }));

  return {
    from, to, revenue, expenses, cash, by_source: bySource,
    net_cash: cash.in - cash.out,
    occupancy: {
      room_nights_sold: sold,
      room_nights_available: available,
      rate: available ? Math.min(1, sold / available) : 0,
      adr: sales ? Math.round(roomRevenue / sales) : 0,
    },
    outstanding,
    stay_debts: stayDebts(),
    cash_moves: db.prepare(`SELECT * FROM cash_moves WHERE voided = 0 AND substr(at, 1, 10) BETWEEN ? AND ? ORDER BY id DESC LIMIT 500`).all(from, to),
  };
});

// ---------------------------------------------------------------- shift sheet, 12-hour stays, staff
/** A guest doesn't leave while the restaurant's bill for their room is still open. */
function assertNoOpenBill(field, id) {
  const open = isLate() ? null : openBillOf(field, id);
  if (open) throw new HttpError(409, `Bu otağın bağlanmamış restoran hesabı var (${(open.sum / 100).toFixed(2).replace('.', ',')}). Əvvəlcə "Restoran" səhifəsində onu bağlayın və ya otağa yazın.`, 'open_check');
}
registerPosRoutes({ route, requirePerm, insertTx, who, forbidden });
registerOrderRoutes({ route, who, forbidden, occupiedNow });
registerShiftRoutes({ route, requirePerm, insertTx, roomById, who, forbidden, assertNoOpenBill, openBills, daysSinceDownload,
  bookedGuests: () => listReservations(`r.status = 'checked_in'`) });
registerGuestRoutes({ route, forbidden, who, stayDebts });
registerFileRoutes({ route, forbidden, who });
registerPhoneRoutes({ route, forbidden });
registerStaffRoutes({ route, forbidden, groupFor });
registerBackupRoutes({ route, who });
