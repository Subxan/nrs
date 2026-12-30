// Staff accounts: each person logs in with their own username and password.
// While no account exists the app runs open, which server.js only allows on this computer (127.0.0.1).
import crypto from 'node:crypto';
import { db, freshId } from './db.js';
import { HttpError, str } from './util.js';

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
DROP TABLE IF EXISTS sessions;
-- Computers and phones a person has signed in on: they aren't asked for the second step again.
CREATE TABLE IF NOT EXISTS known_devices (
  token_hash TEXT    NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at         INTEGER NOT NULL,
  PRIMARY KEY (token_hash, user_id)
);
CREATE TABLE IF NOT EXISTS user_groups (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  permissions TEXT NOT NULL DEFAULT '[]',
  is_admin    INTEGER NOT NULL DEFAULT 0
);
`);

// ---- groups and permissions
// What each permission allows is enforced in api.js; the labels people see are in public/js/ui.js.
export const PERMISSIONS = [
  'reservations.view', // see guests: reception page, reservations, names on the room map
  'reservations.edit', // create, change, cancel reservations
  'checkinout',        // check guests in and out (including the payment at check-out), 12-hour stays
  'shift',             // the shift sheet: open/close the shift, restaurant sales, daily expenses and wages
  'orders',            // a waiter's phone: takes orders to a table or room, sees no money of the drawer
  'folio',             // charges, payments and refunds on a guest's bill
  'housekeeping',      // mark rooms clean / dirty / out of order
  'finance',           // money page: reports, other income, expenses
  'guests',            // the guest list: history, spending, blacklist, export (reception only searches)
  'rooms',             // add and change rooms and their prices
  'settings',          // hotel name and currency
];
// Working with reservations is impossible without seeing them.
const NEEDS_VIEW = ['reservations.edit', 'checkinout', 'folio'];

const DEFAULT_GROUPS = [
  ['Administrator', [], 1],
  ['Menecer', PERMISSIONS.filter((p) => p !== 'settings'), 0],
  ['Resepşn', ['reservations.view', 'reservations.edit', 'checkinout', 'shift', 'folio', 'housekeeping'], 0],
  ['Təmizlik xidməti', ['housekeeping'], 0],
  ['Ofisiant', ['orders'], 0],
  ['Mühasib', ['reservations.view', 'finance'], 0],
];

if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'group_id')) {
  db.exec('ALTER TABLE users ADD COLUMN group_id INTEGER REFERENCES user_groups(id)');
}
if (db.prepare('SELECT COUNT(*) AS n FROM user_groups').get().n === 0) {
  const ins = db.prepare('INSERT INTO user_groups(name, permissions, is_admin) VALUES (?, ?, ?)');
  for (const [name, perms, admin] of DEFAULT_GROUPS) ins.run(name, JSON.stringify(perms), admin);
}
// Databases made before the shift sheet existed: reception and managers get the new permission once.
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'perm_shift'").get()) {
  for (const g of db.prepare('SELECT id, name, permissions FROM user_groups WHERE is_admin = 0').all()) {
    if (!['resepşn', 'menecer'].includes(g.name.toLocaleLowerCase('az'))) continue;
    const perms = new Set(JSON.parse(g.permissions || '[]'));
    perms.add('shift');
    db.prepare('UPDATE user_groups SET permissions = ? WHERE id = ?')
      .run(JSON.stringify(PERMISSIONS.filter((p) => perms.has(p))), g.id);
  }
  db.prepare("INSERT INTO settings(key, value) VALUES ('perm_shift', '1')").run();
}
// Databases made before the guest list existed: managers get it once (administrators have everything).
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'perm_guests'").get()) {
  for (const g of db.prepare('SELECT id, name, permissions FROM user_groups WHERE is_admin = 0').all()) {
    if (g.name.toLocaleLowerCase('az') !== 'menecer') continue;
    const perms = new Set(JSON.parse(g.permissions || '[]'));
    perms.add('guests');
    db.prepare('UPDATE user_groups SET permissions = ? WHERE id = ?')
      .run(JSON.stringify(PERMISSIONS.filter((p) => perms.has(p))), g.id);
  }
  db.prepare("INSERT INTO settings(key, value) VALUES ('perm_guests', '1')").run();
}
// Databases made before waiters took orders on the phone: they get a group of their own once.
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'group_waiter'").get()) {
  const has = db.prepare('SELECT name FROM user_groups').all().some((g) => /^of[a-z]{0,6}ant/.test(g.name.toLocaleLowerCase('az').replace(/ı/g, 'i')));
  if (!has) db.prepare("INSERT INTO user_groups(name, permissions, is_admin) VALUES ('Ofisiant', '[\"orders\"]', 0)").run();
  db.prepare("INSERT INTO settings(key, value) VALUES ('group_waiter', '1')").run();
}
for (const [table, col, def] of [['users', 'totp_secret', "TEXT NOT NULL DEFAULT ''"], ['users', 'totp_step', 'INTEGER NOT NULL DEFAULT 0'], ['users', 'totp_on', 'INTEGER NOT NULL DEFAULT 0'],
  ['user_sessions', 'seen_at', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
db.prepare('UPDATE user_sessions SET seen_at = ? WHERE seen_at = 0').run(Date.now());
const adminGroupId = () => db.prepare('SELECT id FROM user_groups WHERE is_admin = 1 ORDER BY id LIMIT 1').get().id;
// Accounts made before groups existed (and any left without one) become administrators.
db.prepare('UPDATE users SET group_id = ? WHERE group_id IS NULL OR group_id NOT IN (SELECT id FROM user_groups)')
  .run(adminGroupId());

function shapeGroup(g) {
  const perms = JSON.parse(g.permissions || '[]');
  return { id: g.id, name: g.name, is_admin: !!g.is_admin, permissions: g.is_admin ? [...PERMISSIONS] : perms, user_count: g.user_count };
}

export const listGroups = () =>
  db.prepare(`SELECT g.*, (SELECT COUNT(*) FROM users u WHERE u.group_id = g.id) AS user_count
              FROM user_groups g ORDER BY g.is_admin DESC, g.name`).all().map(shapeGroup);

function groupById(id) {
  const g = db.prepare('SELECT * FROM user_groups WHERE id = ?').get(id);
  if (!g) throw new HttpError(404, 'Qrup tapılmadı');
  return g;
}

function groupInput(b) {
  const name = str(b.name, 50);
  if (!name) throw new HttpError(400, 'Qrupun adı tələb olunur');
  if (!Array.isArray(b.permissions)) throw new HttpError(400, 'İcazələr siyahı olmalıdır');
  const perms = new Set(b.permissions.filter((p) => PERMISSIONS.includes(p)));
  if (NEEDS_VIEW.some((p) => perms.has(p))) perms.add('reservations.view');
  return { name, permissions: JSON.stringify(PERMISSIONS.filter((p) => perms.has(p))) };
}

function uniqueGroup(name, exceptId, fn) {
  if (db.prepare('SELECT id, name FROM user_groups').all().some((g) => g.id !== exceptId && fold(g.name) === fold(name))) {
    throw new HttpError(409, 'Bu adda qrup artıq var');
  }
  try { return fn(); } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Bu adda qrup artıq var');
    throw e;
  }
}

export function createGroup(body) {
  const g = groupInput(body);
  const { lastInsertRowid } = uniqueGroup(g.name, 0, () =>
    db.prepare('INSERT INTO user_groups(name, permissions) VALUES (?, ?)').run(g.name, g.permissions));
  return listGroups().find((x) => x.id === Number(lastInsertRowid));
}

/** The administrator group keeps every permission; only its name can change. */
export function updateGroup(id, body) {
  const ex = groupById(id);
  const g = groupInput({ permissions: [], ...body });
  uniqueGroup(g.name, id, () => db.prepare('UPDATE user_groups SET name = ?, permissions = ? WHERE id = ?')
    .run(g.name, ex.is_admin ? ex.permissions : g.permissions, id));
  return listGroups().find((x) => x.id === id);
}

export function deleteGroup(id) {
  const g = groupById(id);
  if (g.is_admin) throw new HttpError(400, 'Administrator qrupunu silmək olmaz');
  const n = db.prepare('SELECT COUNT(*) AS n FROM users WHERE group_id = ?').get(id).n;
  if (n) throw new HttpError(409, `Bu qrupda ${n} istifadəçi var. Əvvəlcə onları başqa qrupa keçirin.`);
  db.prepare('DELETE FROM user_groups WHERE id = ?').run(id);
}

/** No user means the app runs open on this computer (no accounts yet): everything is allowed. */
export function can(user, perm) {
  if (!user) return !authEnabled();
  if (perm === 'any') return true;
  if (perm === 'admin') return user.is_admin;
  return user.is_admin || user.permissions.includes(perm);
}

const SESSION_DAYS = 30;
const IDLE_DAYS = 7; // somebody who sees the money or manages accounts signs in again after a week away
const MIN_PASSWORD = 8;
const tokenHash = (t) => crypto.createHash('sha256').update(t).digest('hex');
// SQLite's NOCASE only folds A–Z; names like "Şəhla" / "ŞƏHLA" or group "Növbə" / "NÖVBƏ" are compared here.
// I, İ, ı and i all count as the same letter, so "Ilkin", "İlkin" and "ilkin" are one name.
const fold = (s) => String(s ?? '').toLocaleLowerCase('az').replace(/ı/g, 'i');

export const userCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
export const authEnabled = () => userCount() > 0;

// ---- password hashing (scrypt, random salt per user)
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(password, stored) {
  const [, salt, hash] = stored.split('$');
  const expected = Buffer.from(hash, 'base64');
  const actual = crypto.scryptSync(String(password ?? ''), Buffer.from(salt, 'base64'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

// ---- accounts
function validUsername(v) {
  const name = str(v, 40);
  if (!/^[\p{L}\p{N}._-]{2,40}$/u.test(name)) {
    throw new HttpError(400, 'İstifadəçi adı 2–40 hərf və ya rəqəm olmalıdır (boşluqsuz)');
  }
  return name;
}
function validPassword(v) {
  const p = String(v ?? '');
  if (p.length < MIN_PASSWORD) throw new HttpError(400, `Şifrə ən azı ${MIN_PASSWORD} simvol olmalıdır`);
  if (p.length > 200) throw new HttpError(400, 'Şifrə çox uzundur');
  return p;
}

const USER_SELECT = `SELECT u.id, u.username, u.created_at, u.group_id, g.name AS group_name, g.is_admin
                     FROM users u JOIN user_groups g ON g.id = u.group_id`;
const shapeUser = (u) => u && { ...u, is_admin: !!u.is_admin };
export const listUsers = () => db.prepare(`${USER_SELECT} ORDER BY u.username`).all().map(shapeUser);
const userById = (id) => shapeUser(db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(id));

/** Without a group the account is an administrator (the command-line tool and the very first account). */
export function createUser(username, password, groupId = null) {
  const name = validUsername(username);
  const hash = hashPassword(validPassword(password));
  // The first account must be able to manage the others.
  const group = userCount() === 0 || groupId == null ? adminGroupId() : groupById(groupId).id;
  if (findUser(name)) throw new HttpError(409, `"${name}" adlı istifadəçi artıq var`);
  try {
    const { lastInsertRowid } = db.prepare('INSERT INTO users(id, username, password_hash, group_id) VALUES (?, ?, ?, ?)').run(freshId('users'), name, hash, group);
    return userById(lastInsertRowid);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, `"${name}" adlı istifadəçi artıq var`);
    throw e;
  }
}

/**
 * First start on a new server: when no accounts exist yet, create the ones named in INITIAL_USERS
 * ("Subhan,Cavidan") with the password in INITIAL_PASSWORD. Ignored once any account exists, so
 * passwords changed later in the app are never overwritten.
 */
export function createInitialUsers(env = process.env) {
  const names = (env.INITIAL_USERS || '').split(',').map((n) => n.trim()).filter(Boolean);
  if (!names.length || !env.INITIAL_PASSWORD || userCount() > 0) return [];
  return names.map((n) => createUser(n, env.INITIAL_PASSWORD).username);
}

/** Changing a password signs that person out everywhere. One set by an administrator turns the second step off too
 *  (a lost phone); `own`: the person changed it themselves. */
export function setPassword(userId, password, own = false) {
  const hash = hashPassword(validPassword(password));
  const { changes } = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
  if (!changes) throw new HttpError(404, 'İstifadəçi tapılmadı');
  db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM known_devices WHERE user_id = ?').run(userId);
  if (!own) db.prepare("UPDATE users SET totp_on = 0, totp_secret = '' WHERE id = ?").run(userId);
}

/** Nobody can change their own group, so there is always at least one administrator left. */
export function setUserGroup(userId, groupId, currentUserId) {
  if (userId === currentUserId) throw new HttpError(400, 'Öz qrupunuzu dəyişə bilməzsiniz');
  const g = groupById(groupId);
  const { changes } = db.prepare('UPDATE users SET group_id = ? WHERE id = ?').run(g.id, userId);
  if (!changes) throw new HttpError(404, 'İstifadəçi tapılmadı');
  return userById(userId);
}

/** People change their own password by giving the current one; other sessions are signed out. */
export function changeOwnPassword(user, current, password) {
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
  if (!row || !verifyPassword(current, row.password_hash)) throw new HttpError(400, 'Hazırkı şifrə yanlışdır', 'bad_password');
  setPassword(user.id, password, true);
}

export function deleteUser(userId, currentUserId) {
  if (userId === currentUserId) throw new HttpError(400, 'Öz hesabınızı silə bilməzsiniz');
  if (userCount() <= 1) throw new HttpError(400, 'Son istifadəçini silmək olmaz');
  db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  const { changes } = db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  if (!changes) throw new HttpError(404, 'İstifadəçi tapılmadı');
}

/** Returns the user, or null. Always runs one scrypt so timing doesn't reveal which usernames exist. */
export function findUser(username) {
  const name = fold(str(username, 40));
  return db.prepare('SELECT * FROM users').all().find((u) => fold(u.username) === name) || null;
}

export function checkLogin(username, password) {
  const user = findUser(username);
  const ok = verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
  return ok && user ? { id: user.id, username: user.username } : null;
}

// ---- sessions (kept in SQLite so logins survive restarts; the hosted app sleeps when idle)
export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM user_sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO user_sessions(token_hash, user_id, expires_at, seen_at) VALUES (?, ?, ?, ?)')
    .run(tokenHash(token), userId, Date.now() + SESSION_DAYS * 86400000, Date.now());
  return token;
}

/** The signed-in person with their group's permissions (looked up on every request, so changes apply at once). */
export function currentUser(req) {
  const token = readCookie(req, 'sid');
  if (!token) return null;
  const u = db.prepare(`SELECT u.id, u.username, g.id AS group_id, g.name AS group_name, g.is_admin, g.permissions, s.seen_at
                        FROM user_sessions s JOIN users u ON u.id = s.user_id JOIN user_groups g ON g.id = u.group_id
                        WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash(token), Date.now());
  if (!u) return null;
  const user = withGroup(u);
  const idle = Date.now() - u.seen_at;
  if (idle > IDLE_DAYS * 86400000 && (user.is_admin || user.permissions.includes('finance'))) {
    db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash(token));
    return null;
  }
  if (idle > 3600000) db.prepare('UPDATE user_sessions SET seen_at = ? WHERE token_hash = ?').run(Date.now(), tokenHash(token));
  return user;
}

function withGroup(u) {
  const g = shapeGroup({ ...u, id: u.group_id, name: u.group_name });
  return { id: u.id, username: u.username, group_id: g.id, group_name: g.name, is_admin: g.is_admin, permissions: g.permissions };
}

/** One person with their group's permissions as they are now, or null. */
export function userForId(id) {
  const u = db.prepare(`SELECT u.id, u.username, g.id AS group_id, g.name AS group_name, g.is_admin, g.permissions
                        FROM users u JOIN user_groups g ON g.id = u.group_id WHERE u.id = ?`).get(id);
  return u ? withGroup(u) : null;
}

export function destroySession(req) {
  const token = readCookie(req, 'sid');
  if (token) db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash(token));
}

export function sessionCookie(req, token) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  const maxAge = token ? SESSION_DAYS * 86400 : 0;
  return `sid=${token || ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// ---- the second step: a code from an authenticator app on the person's phone (TOTP, RFC 6238), asked on a new device.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const base32 = (buf) => { let bits = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); return bits.match(/.{1,5}/g).map((x) => B32[parseInt(x.padEnd(5, '0'), 2)]).join(''); };
const unbase32 = (s) => { const bits = [...s].map((c) => B32.indexOf(c).toString(2).padStart(5, '0')).join(''); return Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2))); };
export function codeAt(secret, step) {
  const n = Buffer.alloc(8); n.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(n).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const stepOf = (id) => db.prepare('SELECT totp_secret AS secret, totp_step AS last, totp_on AS live FROM users WHERE id = ?').get(id);
export const secondStepOn = (userId) => !!stepOf(userId)?.live;
/** The code of now, half a minute before or after; each is taken once. */
export function checkCode(userId, code) {
  const { secret, last } = stepOf(userId);
  const now = Math.floor(Date.now() / 30000);
  const given = Buffer.from(String(code ?? '').replace(/\D/g, '').padEnd(6, 'x').slice(0, 6));
  const step = secret && [now, now - 1, now + 1].find((s) => s > last && crypto.timingSafeEqual(Buffer.from(codeAt(secret, s)), given));
  if (!step) return false;
  db.prepare('UPDATE users SET totp_step = ? WHERE id = ?').run(step, userId);
  return true;
}
export function startSecondStep(user, hotel) {
  if (secondStepOn(user.id)) throw new HttpError(400, 'İkinci addım artıq açıqdır');
  const secret = base32(crypto.randomBytes(20));
  db.prepare('UPDATE users SET totp_secret = ?, totp_step = 0 WHERE id = ?').run(secret, user.id);
  return { secret, uri: `otpauth://totp/${encodeURIComponent(`${hotel}:${user.username}`)}?secret=${secret}&issuer=${encodeURIComponent(hotel)}` };
}
export function turnOnSecondStep(user, code) {
  if (!checkCode(user.id, code)) throw new HttpError(400, 'Kod düz gəlmir. Telefonun saatı düzgün olmalıdır.', 'bad_code');
  db.prepare('UPDATE users SET totp_on = 1 WHERE id = ?').run(user.id);
}
/** One's own password once more, before something that can't be taken back. */
export function confirmPassword(user, password) {
  if (!verifyPassword(password, db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id).password_hash)) throw new HttpError(400, 'Şifrə yanlışdır', 'bad_password');
}
export function turnOffSecondStep(user, password) {
  confirmPassword(user, password);
  db.prepare("UPDATE users SET totp_on = 0, totp_secret = '' WHERE id = ?").run(user.id);
}

// ---- devices a person has signed in on
/** The key this device's own wrong tries are counted under, when it is one of this person's; otherwise null. */
export function knownDevice(req, username) {
  const token = readCookie(req, 'dev');
  const user = token && findUser(username);
  return user && db.prepare('SELECT 1 FROM known_devices WHERE token_hash = ? AND user_id = ?').get(tokenHash(token), user.id) ? `dev:${tokenHash(token)}:${user.id}` : null;
}
/** Two people on one computer share its token: each is known on it separately. */
export function deviceCookie(req, userId) {
  const token = readCookie(req, 'dev') || crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT OR REPLACE INTO known_devices(token_hash, user_id, at) VALUES (?, ?, ?)').run(tokenHash(token), userId, Date.now());
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `dev=${token}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=${400 * 86400}${secure}`;
}

// ---- brute-force protection: 10 failed logins per address, or 20 per username from anywhere,
// then a 15-minute pause for that address / that username.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_ACCOUNT_FAILURES = 20;
const failures = new Map();

// Behind the hosting proxy the real visitor address is the last X-Forwarded-For entry (added by the proxy).
// Without a proxy anyone can send that header, so it is only read when TRUST_PROXY is set (the Dockerfile sets it).
export function clientKey(req, env = process.env) {
  const xff = env.TRUST_PROXY ? req.headers['x-forwarded-for'] : null;
  return xff ? xff.split(',').pop().trim() : req.socket.remoteAddress || 'unknown';
}

/** Key for counting failed logins to one account, whatever address they come from. */
export const accountKey = (username) => `user:${fold(str(username, 40))}`;

export function assertNotLocked(key) {
  const f = failures.get(key);
  const max = key.startsWith('user:') ? MAX_ACCOUNT_FAILURES : MAX_FAILURES;
  if (f && f.count >= max && f.resetAt > Date.now()) {
    throw new HttpError(429, 'Çox sayda yanlış cəhd. 15 dəqiqə sonra yenidən yoxlayın.', 'locked');
  }
}

export function recordFailure(key) {
  if (failures.size > 10000) for (const [k, v] of failures) if (v.resetAt < Date.now()) failures.delete(k);
  let f = failures.get(key);
  if (!f || f.resetAt < Date.now()) f = { count: 0, resetAt: Date.now() + WINDOW_MS };
  f.count++;
  failures.set(key, f);
}

export const clearFailures = (key) => failures.delete(key);
