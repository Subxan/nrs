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

export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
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
    fs.writeFileSync(path.join(UPLOAD_DIR, stored), buf);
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
    try { data = fs.readFileSync(path.join(UPLOAD_DIR, f.stored)); } catch { throw new HttpError(404, 'Fayl diskdə tapılmadı'); }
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
