// "Bazanı yüklə": one .zip with everything that can't be made again — the database and the guests' documents.
// Administrators only: it holds every guest's data. The hosting keeps no backups, so this is the backup.
// To restore: stop the app, unpack the .zip into the data folder (hotel.db and uploads/), start the app.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { db, DATA_DIR, getSettings, setSetting } from './db.js';
import { uploadSource, removeUpload } from './files.js';
import { HttpError, nowStamp } from './util.js';

const TMP = 'backup-tmp-';
const removeTmp = () => {
  for (const f of fs.readdirSync(DATA_DIR)) if (f.startsWith(TMP)) fs.rmSync(path.join(DATA_DIR, f), { force: true });
};
removeTmp(); // left behind if the app stopped in the middle of one

/** An answer written piece by piece, so a large backup never has to fit in memory. */
export class Download {
  constructor({ name, mime, pieces }) { Object.assign(this, { name, mime, pieces }); }

  async sendTo(res) {
    res.writeHead(200, { 'Content-Type': this.mime, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${this.name}"` });
    for await (const piece of this.pieces) {
      if (res.destroyed) return; // the person cancelled the download
      if (!res.write(piece)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
    }
    res.end();
  }
}

// ---- a plain .zip (stored, not compressed: photos and PDFs don't shrink), written without any package
const MAX_ZIP = 0xffffffff; // the simple format ends at 4 GB
function header(signature, e, central) {
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const day = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const name = Buffer.from(e.name);
  const b = Buffer.alloc(central ? 46 : 30);
  let o = b.writeUInt32LE(signature, 0);
  if (central) o = b.writeUInt16LE(20, o);
  for (const v of [20, 0x0800, 0, time, day]) o = b.writeUInt16LE(v, o);
  for (const v of [e.crc, e.size, e.size]) o = b.writeUInt32LE(v, o);
  o = b.writeUInt16LE(name.length, o);
  if (central) b.writeUInt32LE(e.offset, 42);
  return Buffer.concat([b, name]);
}

async function* zip(files) {
  const done = [];
  let offset = 0;
  for (const f of files) {
    let crc = 0;
    let size = 0;
    if (f.data) { crc = zlib.crc32(f.data); size = f.data.length; } else {
      try { for await (const c of fs.createReadStream(f.path)) { crc = zlib.crc32(c, crc); size += c.length; } } catch (e) {
        if (e.code === 'ENOENT') continue; // deleted meanwhile
        throw e;
      }
    }
    const e = { name: f.name, crc, size, offset };
    const head = header(0x04034b50, e, false);
    yield head;
    if (f.data) yield f.data;
    else {
      let sent = 0;
      for await (const c of fs.createReadStream(f.path)) { sent += c.length; yield c; }
      if (sent !== size) throw new Error(`Backup: ${f.name} changed while being read`);
    }
    offset += head.length + size;
    done.push(e);
  }
  const central = Buffer.concat(done.map((e) => header(0x02014b50, e, true)));
  yield central;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(done.length, 8);
  end.writeUInt16LE(done.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  yield end;
}

const README = `NRS Hotel - ehtiyat nüsxə

hotel.db   - bütün məlumat (qonaqlar, rezervasiyalar, növbələr, pul, işçilər)
uploads/   - qonaqların vəsiqə şəkilləri və PDF-ləri

Bərpa etmək: proqramı dayandırın, bu iki elementi data qovluğuna köçürün
(köhnə hotel.db, hotel.db-wal və hotel.db-shm fayllarını əvvəlcə kənara qoyun), proqramı işə salın.

Bu faylda qonaqların şəxsi məlumatı var. Onu heç kimə göndərməyin, etibarlı yerdə saxlayın.
`;

const uploads = () => db.prepare('SELECT stored, size FROM guest_files ORDER BY id').all();

/** A clean copy at one moment, while the app keeps working. Sign-ins and saved answers don't belong in it. */
function copyTo(file) {
  db.prepare('VACUUM INTO ?').run(file);
  const c = new DatabaseSync(file);
  try { c.exec('PRAGMA journal_mode = DELETE; DELETE FROM user_sessions; DELETE FROM known_devices; DELETE FROM request_keys; DELETE FROM phone_links; VACUUM;'); } finally { c.close(); }
}

// ---- every day by itself: the database (not the photos) into backups/ next to it, the last KEEP days. It is on the
// same disk: it helps when something is spoiled or deleted, not when the disk is lost. For that: "Bazanı yüklə".
const DAILY = path.join(DATA_DIR, 'backups');
const KEEP = 14;
const dailyName = /^hotel-\d{4}-\d{2}-\d{2}\.db$/;
export const dailyCopies = () => { try { return fs.readdirSync(DAILY).filter((f) => dailyName.test(f)).sort().reverse(); } catch { return []; } };
export function dailyBackup(day) {
  const file = path.join(DAILY, `hotel-${day}.db`);
  if (fs.existsSync(file)) return;
  fs.mkdirSync(DAILY, { recursive: true });
  const part = `${file}.part`;
  fs.rmSync(part, { force: true });
  copyTo(part);
  fs.renameSync(part, file);
  for (const old of dailyCopies().slice(KEEP)) fs.rmSync(path.join(DAILY, old), { force: true });
  for (const f of resetCopies()) if (Date.now() - fs.statSync(path.join(DAILY, f)).mtimeMs > KEEP * 86400000) fs.rmSync(path.join(DAILY, f), { force: true });
}
/** Everything as it was before a reset (src/reset.js), the documents too: kept next to the daily copies, as long as they are. */
const resetName = /^before-reset-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/;
const resetCopies = () => { try { return fs.readdirSync(DAILY).filter((f) => resetName.test(f)).sort().reverse(); } catch { return []; } };
export async function copyBeforeReset(at) {
  const name = `before-reset-${at.replace(' ', '-').replace(':', '')}.zip`;
  const copy = path.join(DATA_DIR, `${TMP}reset-${process.pid}.db`);
  const part = path.join(DAILY, `${name}.part`);
  fs.mkdirSync(DAILY, { recursive: true });
  fs.rmSync(copy, { force: true });
  try {
    copyTo(copy);
    await pipeline(zip([{ name: 'OXU.txt', data: Buffer.from(README) }, { name: 'hotel.db', path: copy },
      ...uploads().map((f) => ({ name: `uploads/${f.stored}`, ...uploadSource(f.stored) }))]), fs.createWriteStream(part));
    fs.renameSync(part, path.join(DAILY, name));
  } finally { fs.rmSync(copy, { force: true }); fs.rmSync(part, { force: true }); }
  return name;
}
export const removeUploads = (list) => { for (const f of list) removeUpload(f); };

/** Days since the whole backup was last downloaded; null: never. */
export function daysSinceDownload() {
  const at = getSettings().backup_at;
  return at ? Math.floor((Date.now() - new Date(at.replace(' ', 'T'))) / 86400000) : null;
}

let running = false;
export function registerBackupRoutes({ route, who }) {
  route('GET', '/api/backup/info', 'admin', () => {
    const files = uploads();
    const { page_count: pages } = db.prepare('PRAGMA page_count').get();
    const { page_size: page } = db.prepare('PRAGMA page_size').get();
    const s = getSettings();
    return { db_bytes: pages * page, files: files.length, files_bytes: files.reduce((a, f) => a + f.size, 0),
      last_at: s.backup_at || null, last_by: s.backup_by || '',
      before_reset: resetCopies().map((f) => ({ name: f, at: `${f.slice(13, 23)} ${f.slice(24, 26)}:${f.slice(26, 28)}`, bytes: fs.statSync(path.join(DAILY, f)).size })),
      daily: dailyCopies().map((f) => ({ day: f.slice(6, 16), bytes: fs.statSync(path.join(DAILY, f)).size })) };
  });
  route('GET', '/api/backup/daily/:day', 'admin', ({ params }) => {
    const name = `hotel-${params.day}.db`;
    if (!dailyName.test(name) || !dailyCopies().includes(name)) throw new HttpError(404, 'Bu günün nüsxəsi yoxdur');
    return new Download({ name, mime: 'application/octet-stream', pieces: fs.createReadStream(path.join(DAILY, name)) });
  });

  route('GET', '/api/backup/before-reset/:day', 'admin', ({ params }) => {
    const name = `before-reset-${params.day}.zip`;
    if (!resetName.test(name) || !resetCopies().includes(name)) throw new HttpError(404, 'Bu nüsxə yoxdur');
    return new Download({ name, mime: 'application/zip', pieces: fs.createReadStream(path.join(DAILY, name)) });
  });

  route('GET', '/api/backup', 'admin', ({ user }) => {
    if (running) throw new HttpError(409, 'Ehtiyat nüsxə artıq hazırlanır. Bir az gözləyin.');
    const files = uploads();
    const { page_count: pages } = db.prepare('PRAGMA page_count').get();
    if (files.length > 65000 || pages * 4096 * 2 + files.reduce((a, f) => a + f.size + 200, 0) > MAX_ZIP) {
      throw new HttpError(413, 'Ehtiyat nüsxə 4 GB-dan böyükdür, brauzerlə yüklənə bilməz.');
    }
    const at = nowStamp();
    const copy = path.join(DATA_DIR, `${TMP}${process.pid}.db`);
    async function* pieces() {
      running = true;
      try {
        removeTmp();
        copyTo(copy);
        yield* zip([
          { name: 'OXU.txt', data: Buffer.from(README) },
          { name: 'hotel.db', path: copy },
          ...files.map((f) => ({ name: `uploads/${f.stored}`, ...uploadSource(f.stored) })),
        ]);
        setSetting('backup_at', at);
        setSetting('backup_by', who(user));
      } finally {
        running = false;
        removeTmp();
      }
    }
    return new Download({ name: `nrs-hotel-${at.replace(' ', '-').replace(':', '')}.zip`, mime: 'application/zip', pieces: pieces() });
  });
}
