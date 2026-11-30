// Staff accounts: each person logs in with their own username and password.
// While no account exists the app runs open, which server.js only allows on this computer (127.0.0.1).
import crypto from 'node:crypto';
import { db } from './db.js';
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
`);

const SESSION_DAYS = 30;
const MIN_PASSWORD = 8;
const tokenHash = (t) => crypto.createHash('sha256').update(t).digest('hex');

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

export const listUsers = () => db.prepare('SELECT id, username, created_at FROM users ORDER BY username').all();

export function createUser(username, password) {
  const name = validUsername(username);
  const hash = hashPassword(validPassword(password));
  try {
    const { lastInsertRowid } = db.prepare('INSERT INTO users(username, password_hash) VALUES (?, ?)').run(name, hash);
    return db.prepare('SELECT id, username, created_at FROM users WHERE id = ?').get(lastInsertRowid);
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

/** Changing a password signs that person out everywhere. */
export function setPassword(userId, password) {
  const hash = hashPassword(validPassword(password));
  const { changes } = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
  if (!changes) throw new HttpError(404, 'İstifadəçi tapılmadı');
  db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
}

export function deleteUser(userId, currentUserId) {
  if (userId === currentUserId) throw new HttpError(400, 'Öz hesabınızı silə bilməzsiniz');
  if (userCount() <= 1) throw new HttpError(400, 'Son istifadəçini silmək olmaz');
  db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  const { changes } = db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  if (!changes) throw new HttpError(404, 'İstifadəçi tapılmadı');
}

/** Returns the user, or null. Always runs one scrypt so timing doesn't reveal which usernames exist. */
export function checkLogin(username, password) {
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(str(username, 40));
  const ok = verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
  return ok && user ? { id: user.id, username: user.username } : null;
}

// ---- sessions (kept in SQLite so logins survive restarts; the hosted app sleeps when idle)
export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM user_sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO user_sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(tokenHash(token), userId, Date.now() + SESSION_DAYS * 86400000);
  return token;
}

export function currentUser(req) {
  const token = readCookie(req, 'sid');
  if (!token) return null;
  return db.prepare(`SELECT u.id, u.username FROM user_sessions s JOIN users u ON u.id = s.user_id
                     WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash(token), Date.now()) || null;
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

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// ---- brute-force protection: 10 failed logins per address, then a 15-minute pause
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const failures = new Map();

// Behind the hosting proxy the real visitor address is the last X-Forwarded-For entry (added by the proxy).
export function clientKey(req) {
  const xff = req.headers['x-forwarded-for'];
  return xff ? xff.split(',').pop().trim() : req.socket.remoteAddress || 'unknown';
}

export function assertNotLocked(key) {
  const f = failures.get(key);
  if (f && f.count >= MAX_FAILURES && f.resetAt > Date.now()) {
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
