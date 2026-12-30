// Guest documents: a photo of the ID card / passport (or a PDF scan), taken at reception.
// - A file belongs to a guest, and also notes the reservation or 12-hour stay it was taken for.
// - Files are kept on disk next to the database (data/uploads/), under a random name; the table keeps
//   the original name, type and who added it. Only JPEG, PNG, WebP and PDF are accepted, checked by
//   their first bytes, not by what the browser claims.
// - Reception (check-in/out or reservations) adds and views; deleting needs the 'guests' permission.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, DATA_DIR } from './db.js';
import { HttpError, nowStamp, str, int, oneOf } from './util.js';
import { can } from './auth.js';

const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
// With FILES_KEY set (any long secret, kept outside the data folder) the documents are encrypted on the disk: a copy of
// the folder alone shows nobody's ID card. The backup the administrator downloads holds them readable again.
const KEY = process.env.FILES_KEY ? crypto.scryptSync(process.env.FILES_KEY, 'nrs-files', 32) : null;
const MARK = Buffer.from('NRS1');
function seal(data) {
  if (!KEY) return data;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([MARK, iv, c.getAuthTag(), body]);
}
function unseal(data) {
  if (!data.subarray(0, 4).equals(MARK)) return data;
  if (!KEY) throw new HttpError(500, 'Fayl şifrələnib, serverdə açarı (FILES_KEY) yoxdur');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, data.subarray(4, 16));
  d.setAuthTag(data.subarray(16, 32));
  try { return Buffer.concat([d.update(data.subarray(32)), d.final()]); } catch { throw new HttpError(500, 'Fayl açılmadı: serverin açarı (FILES_KEY) dəyişib'); }
}
const readUpload = (stored) => unseal(fs.readFileSync(path.join(UPLOAD_DIR, stored)));
/** For the backup: the file as it is on the disk, or its readable contents. */
export const uploadSource = (stored) => (KEY && fs.existsSync(path.join(UPLOAD_DIR, stored)) ? { data: readUpload(stored) } : { path: path.join(UPLOAD_DIR, stored) });
export const removeUpload = (stored) => fs.rmSync(path.join(UPLOAD_DIR, stored), { force: true });
/** Files from before the key was set are encrypted too, a few at a time (called daily). */
export function sealOldFiles() {
  if (!KEY) return;
  for (const { stored } of db.prepare('SELECT stored FROM guest_files').all()) {
    const file = path.join(UPLOAD_DIR, stored);
    try {
      const data = fs.readFileSync(file);
      if (data.subarray(0, 4).equals(MARK)) continue;
      fs.writeFileSync(`${file}.part`, seal(data));
      fs.renameSync(`${file}.part`, file);
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}
/** Photos of guests who haven't been here for so many months are deleted, when the hotel has chosen that (0: never). */
export function dropOldFiles(months, day) {
  if (!(months > 0)) return 0;
  const d = new Date(`${day}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - months);
  const before = d.toISOString().slice(0, 10);
  const old = db.prepare(`SELECT f.id, f.stored FROM guest_files f WHERE substr(f.created_at, 1, 10) < ?
    AND NOT EXISTS (SELECT 1 FROM stays s WHERE s.guest_id = f.guest_id AND (s.status = 'in' OR s.started_at >= ?))
    AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.guest_id = f.guest_id AND r.check_out >= ?)`).all(before, before, before);
  for (const f of old) {
    db.prepare('DELETE FROM guest_files WHERE id = ?').run(f.id);
    fs.rmSync(path.join(UPLOAD_DIR, f.stored), { force: true });
  }
  return old.length;
}
/** The largest file accepted (after the browser has shrunk photos). */
export const MAX_FILE = 8 * 1024 * 1024;

db.exec(`
CREATE TABLE IF NOT EXISTS guest_files (
  id             INTEGER PRIMARY KEY,
  guest_id       INTEGER NOT NULL REFERENCES guests(id),
  reservation_id INTEGER REFERENCES reservations(id),
  stay_id        INTEGER,
  name           TEXT    NOT NULL,
  mime           TEXT    NOT NULL,
  size           INTEGER NOT NULL,
  stored         TEXT    NOT NULL UNIQUE,
  created_at     TEXT    NOT NULL,
  created_by     TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_files_guest ON guest_files(guest_id);
CREATE INDEX IF NOT EXISTS idx_files_res ON guest_files(reservation_id);
`);

// Which document it is (added later: earlier files have ''). doc_note says what an "other" document is.
const have = new Set(db.prepare('PRAGMA table_info(guest_files)').all().map((c) => c.name));
for (const c of ['doc_type', 'doc_note']) if (!have.has(c)) db.exec(`ALTER TABLE guest_files ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
/** Codes; their names are in public/js/docTypes.js. */
export const DOC_TYPES = ['id', 'passport', 'mygov', 'license', 'military', 'other'];

const KINDS = [
  { mime: 'image/jpeg', ext: '.jpg', magic: [0xff, 0xd8, 0xff] },
  { mime: 'image/png', ext: '.png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/webp', ext: '.webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { mime: 'application/pdf', ext: '.pdf', magic: [0x25, 0x50, 0x44, 0x46] }, // %PDF
];
const kindOf = (buf) => KINDS.find((k) => (k.test ? k.test(buf) : k.magic.every((x, i) => buf[i] === x)));

const COLS = 'id, guest_id, reservation_id, stay_id, name, mime, size, doc_type, doc_note, created_at, created_by';
export const filesOfGuest = (id) => db.prepare(`SELECT ${COLS} FROM guest_files WHERE guest_id = ? ORDER BY id DESC`).all(id);
export const filesOfReservation = (id) => db.prepare(`SELECT ${COLS} FROM guest_files WHERE reservation_id = ? ORDER BY id DESC`).all(id);

/** A file sent back as it is (not JSON); handleApi writes it out. */
export class RawFile {
  constructor({ mime, name, data }) { Object.assign(this, { mime, name, data }); }
}

/** Who may add and see guest documents. */
export const isReception = (user) => can(user, 'checkinout') || can(user, 'reservations.edit') || can(user, 'guests');

/** A file sent as base64 → its bytes and kind; anything but a photo or PDF is refused. */
export function decodeFile(data) {
  if (typeof data !== 'string' || !data) throw new HttpError(400, 'Fayl göndərilməyib');
  const buf = Buffer.from(data.replace(/^data:[^,]*,/, ''), 'base64');
  if (!buf.length) throw new HttpError(400, 'Fayl boşdur');
  if (buf.length > MAX_FILE) throw new HttpError(413, 'Fayl çox böyükdür (ən çox 8 MB)');
  const kind = kindOf(buf);
  if (!kind) throw new HttpError(400, 'Yalnız şəkil (JPG, PNG, WebP) və ya PDF yükləmək olar');
  return { buf, kind };
}

export function registerFileRoutes({ route, forbidden, who }) {
  // body: { data: base64, name, doc_type?, doc_note?, reservation_id?, stay_id? }
  route('POST', '/api/guests/:id/files', 'any', ({ params, body, user }) => {
    if (!isReception(user)) throw forbidden();
    const guestId = int(params.id, 'id');
    if (!db.prepare('SELECT 1 FROM guests WHERE id = ?').get(guestId)) throw new HttpError(404, 'Qonaq tapılmadı');
    const reservationId = body.reservation_id ? int(body.reservation_id, 'Rezervasiya', { min: 1 }) : null;
    const stayId = body.stay_id ? int(body.stay_id, 'Giriş', { min: 1 }) : null;
    if (reservationId && !db.prepare('SELECT 1 FROM reservations WHERE id = ? AND guest_id = ?').get(reservationId, guestId)) {
      throw new HttpError(400, 'Rezervasiya bu qonağa aid deyil');
    }
    if (stayId && !db.prepare('SELECT 1 FROM stays WHERE id = ? AND guest_id = ?').get(stayId, guestId)) {
      throw new HttpError(400, 'Giriş bu qonağa aid deyil');
    }
    const docType = body.doc_type ? oneOf(body.doc_type, DOC_TYPES, 'Sənədin növü') : '';
    const docNote = docType === 'other' ? str(body.doc_note, 80) : '';
    const { buf, kind } = decodeFile(body.data);
    const name = (str(body.name, 120) || 'sened').replace(/[\\/:*?"<>|\r\n]/g, '_');
    const stored = crypto.randomBytes(16).toString('hex') + kind.ext;
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_DIR, stored), seal(buf));
    try {
      const { lastInsertRowid } = db.prepare(`INSERT INTO guest_files(guest_id, reservation_id, stay_id, name, mime, size, stored, created_at, created_by, doc_type, doc_note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(guestId, reservationId, stayId, name, kind.mime, buf.length, stored, nowStamp(), who(user), docType, docNote);
      return db.prepare(`SELECT ${COLS} FROM guest_files WHERE id = ?`).get(lastInsertRowid);
    } catch (e) {
      fs.rmSync(path.join(UPLOAD_DIR, stored), { force: true });
      throw e;
    }
  });

  route('GET', '/api/guests/:id/files', 'any', ({ params, user }) => {
    if (!isReception(user)) throw forbidden();
    return filesOfGuest(int(params.id, 'id'));
  });

  route('GET', '/api/files/:id', 'any', ({ params, user }) => {
    if (!isReception(user)) throw forbidden();
    const f = db.prepare('SELECT * FROM guest_files WHERE id = ?').get(int(params.id, 'id'));
    if (!f) throw new HttpError(404, 'Fayl tapılmadı');
    let data;
    try { data = readUpload(f.stored); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(404, 'Fayl diskdə tapılmadı'); }
    return new RawFile({ mime: f.mime, name: f.name, data });
  });

  route('DELETE', '/api/files/:id', 'guests', ({ params }) => {
    const f = db.prepare('SELECT * FROM guest_files WHERE id = ?').get(int(params.id, 'id'));
    if (!f) throw new HttpError(404, 'Fayl tapılmadı');
    db.prepare('DELETE FROM guest_files WHERE id = ?').run(f.id);
    fs.rmSync(path.join(UPLOAD_DIR, f.stored), { force: true });
    return { ok: true };
  });
}
