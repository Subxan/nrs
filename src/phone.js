// "Telefonla çək": the reception phone takes the ID photo, the photo lands in the form open on the computer.
// - The computer shows a QR code with a one-time code (5 minutes). The phone opens /tel#<code> and swaps the code
//   for its own cookie. That cookie only allows one thing: sending a photo when the computer asks for one.
//   It sees no guests, no money and no earlier photos.
// - One phone per person. It stays connected until their shift is closed, they disconnect it, or 24 hours pass.
// - A photo waits in memory (never on disk) until the computer collects it, and is gone when the form is closed.
import crypto from 'node:crypto';
import { db } from './db.js';
import { HttpError, str } from './util.js';
import { findUser, authEnabled, readCookie, userForId } from './auth.js';
import { decodeFile, isReception, MAX_FILE } from './files.js';

db.exec(`CREATE TABLE IF NOT EXISTS phone_links (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  secret     TEXT    NOT NULL UNIQUE,
  claimed    INTEGER NOT NULL DEFAULT 0,
  device     TEXT    NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL
)`);

const CODE_MS = 5 * 60000;
const LINK_MS = 24 * 3600000;
const JOB_MS = 90000;       // the computer stopped asking (closed tab): nobody waits for a photo any more
const ONLINE_MS = 6000;
const MAX_WAITING = 6;
const newSecret = () => crypto.randomBytes(18).toString('base64url');
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const idOf = (user) => user?.id ?? 0; // 0: the app runs open on this computer, without accounts

const jobs = new Map(); // user id → { id, at, taken, photos, seen }
const seenAt = new Map(); // link id → when its page last asked

const linkOf = (userId) => db.prepare('SELECT * FROM phone_links WHERE user_id = ? AND claimed = 1 AND expires_at > ? ORDER BY id DESC').get(userId, Date.now());

function jobOf(userId) {
  const j = jobs.get(userId);
  if (j && Date.now() - j.at > JOB_MS) { jobs.delete(userId); return null; }
  return j || null;
}

function disconnect(userId) {
  db.prepare('DELETE FROM phone_links WHERE user_id = ?').run(userId);
  jobs.delete(userId);
}

/** A shift ended: the phone of the person who had it is disconnected. */
export function disconnectPhoneOf(username) {
  disconnect(username ? findUser(username)?.id ?? -1 : 0);
}

export function registerPhoneRoutes({ route, forbidden }) {
  const reception = (user) => { if (!isReception(user)) throw forbidden(); return idOf(user); };

  route('GET', '/api/phone', 'any', ({ user }) => {
    const l = linkOf(reception(user));
    return { link: l ? { id: l.id, device: l.device, online: Date.now() - (seenAt.get(l.id) || 0) < ONLINE_MS } : null };
  });

  // A new QR code. The phone connected before keeps working until the new one is scanned.
  route('POST', '/api/phone/pair', 'any', ({ user }) => {
    const userId = reception(user);
    db.prepare('DELETE FROM phone_links WHERE expires_at < ? OR (user_id = ? AND claimed = 0)').run(Date.now(), userId);
    const code = newSecret();
    const { lastInsertRowid } = db.prepare('INSERT INTO phone_links(user_id, secret, expires_at) VALUES (?, ?, ?)')
      .run(userId, hash(code), Date.now() + CODE_MS);
    return { id: Number(lastInsertRowid), code, seconds: CODE_MS / 1000 };
  });

  route('DELETE', '/api/phone', 'any', ({ user }) => { disconnect(reception(user)); });

  // The computer asks for a photo; an earlier request of the same person is replaced.
  route('POST', '/api/phone/jobs', 'any', ({ user }) => {
    const userId = reception(user);
    if (!linkOf(userId)) throw new HttpError(409, 'Telefon qoşulmayıb', 'no_phone');
    const job = { id: crypto.randomUUID(), at: Date.now(), taken: 0, photos: [], seen: new Set() };
    jobs.set(userId, job);
    return { id: job.id };
  });

  // Photos after the first `got`. The ones already received are dropped, so a lost answer loses no photo.
  const collect = (user, id, got) => {
    const job = jobOf(reception(user));
    if (!job || job.id !== id) throw new HttpError(404, 'Çəkiliş bitib', 'job_over');
    job.at = Date.now();
    const drop = Math.min(Math.max(0, (Number(got) || 0) - job.taken), job.photos.length);
    job.photos.splice(0, drop);
    job.taken += drop;
    return job.photos;
  };
  route('GET', '/api/phone/jobs/:id', 'any', ({ params, query, user }) => {
    const photos = collect(user, params.id, query.got);
    const l = linkOf(idOf(user));
    return { photos, linked: !!l, online: !!l && Date.now() - (seenAt.get(l.id) || 0) < ONLINE_MS };
  });
  // Ends the request and hands over what arrived at the last moment.
  route('DELETE', '/api/phone/jobs/:id', 'any', ({ params, query, user }) => {
    const photos = collect(user, params.id, query.got);
    jobs.delete(idOf(user));
    return { photos };
  });
}

// ------------------------------------------------------------------ the phone's own side (no staff login)
const phoneCookie = (req, token) =>
  `phone=${token}; Path=/api/phone; HttpOnly; SameSite=Strict; Max-Age=${LINK_MS / 1000}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
const deviceName = (ua = '') => (/iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : 'Telefon');
const unpaired = () => new HttpError(401, 'Telefon qoşulu deyil. Kompüterdəki QR kodu oxudun.', 'unpaired');

/** The connected phone behind this request; its owner must still exist and still work at reception. */
function phoneOf(req) {
  const token = readCookie(req, 'phone');
  const link = token && db.prepare('SELECT * FROM phone_links WHERE secret = ? AND claimed = 1 AND expires_at > ?').get(hash(token), Date.now());
  if (!link) throw unpaired();
  const user = link.user_id ? userForId(link.user_id) : null;
  if (link.user_id ? !isReception(user) : authEnabled()) throw unpaired();
  seenAt.set(link.id, Date.now());
  return link;
}

export async function handlePhone(req, res, url, send, readJson) {
  const what = `${req.method} ${url.pathname.slice('/api/phone/device/'.length)}`;
  if (what === 'POST claim') {
    const { code } = await readJson(req, 1000);
    const link = db.prepare('SELECT * FROM phone_links WHERE secret = ? AND claimed = 0 AND expires_at > ?').get(hash(code ?? ''), Date.now());
    if (!link) throw new HttpError(410, 'QR kodun vaxtı bitib və ya artıq istifadə olunub. Kompüterdə yenisini açın.', 'code_used');
    const token = newSecret();
    db.prepare('UPDATE phone_links SET secret = ?, claimed = 1, device = ?, expires_at = ? WHERE id = ?')
      .run(hash(token), deviceName(req.headers['user-agent']), Date.now() + LINK_MS, link.id);
    db.prepare('DELETE FROM phone_links WHERE user_id = ? AND id <> ?').run(link.user_id, link.id);
    seenAt.set(link.id, Date.now());
    res.setHeader('Set-Cookie', phoneCookie(req, token));
    return send(200, { ok: true });
  }
  if (what === 'GET state') {
    const link = phoneOf(req);
    return send(200, { job: jobOf(link.user_id)?.id ?? null });
  }
  if (what === 'POST photo') {
    const { user_id: userId } = phoneOf(req); // before reading megabytes from a stranger
    const body = await readJson(req, Math.ceil(MAX_FILE * 1.4) + 4096);
    const job = jobOf(userId);
    if (!job || job.id !== body.job) throw new HttpError(409, 'Kompüterdə forma bağlanıb, şəkil göndərilmədi.', 'job_over');
    const id = str(body.id, 60);
    if (id && job.seen.has(id)) return send(200, { ok: true }); // sent again after a lost answer
    if (job.photos.length >= MAX_WAITING) throw new HttpError(429, 'Kompüter əvvəlki şəkilləri hələ götürməyib. Bir az gözləyin.');
    const { buf, kind } = decodeFile(body.data);
    if (kind.mime === 'application/pdf') throw new HttpError(400, 'Yalnız şəkil göndərmək olar');
    if (id) job.seen.add(id);
    job.photos.push({ name: `vesiqe-${job.taken + job.photos.length + 1}${kind.ext}`, data: `data:${kind.mime};base64,${buf.toString('base64')}` });
    return send(200, { ok: true });
  }
  throw new HttpError(404, 'Tapılmadı');
}
