export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const pad = (n) => String(n).padStart(2, '0');

const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * An entry written while the hotel had no internet arrives later, but belongs to the minute it happened:
 * inside withClock() the app's clock shows that minute. fn must finish at once (no waiting inside).
 */
let clock = null;
export function withClock(stamp, fn) {
  clock = stamp;
  try { return fn(); } finally { clock = null; }
}
/** Written without internet and sent later: it has already happened at the desk. */
export const isLate = () => !!clock;
/** For the created_at columns. Not the database's own clock: on Windows that one ignores the TZ setting. */
export const writtenAt = () => (clock ? `${clock}:00` : `${nowStamp()}:${pad(new Date().getSeconds())}`);

export const today = () => (clock ? clock.slice(0, 10) : localDate(new Date()));

export function nowStamp() {
  if (clock) return clock;
  const d = new Date();
  return `${localDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A phone number: digits (with +, spaces, dashes or brackets). `old`: what is saved now, accepted as it is. */
export function phoneNo(v, old = '') {
  const s = str(v, 50);
  if (!s || s === old) return s;
  const n = s.replace(/\D/g, '').length;
  if (!/^\+?[\d\s()-]+$/.test(s) || n < 7 || n > 15) throw new HttpError(400, 'Telefon nömrəsi düzgün deyil: yalnız rəqəm yazın, məsələn +994 50 123 45 67', 'bad_phone');
  return s;
}

/** The FİN on an Azerbaijani document: 7 letters and digits; '' when not given. */
export function finNo(v) {
  const s = str(v, 20).toUpperCase().replace(/\s/g, '');
  if (s && !/^[0-9A-Z]{7}$/.test(s)) throw new HttpError(400, 'FİN 7 simvoldan ibarət olmalıdır: rəqəm və latın hərfləri');
  return s;
}

/** "YYYY-MM-DD HH:MM" */
export const isStamp = (s) => /^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/.test(s) && isDate(s.slice(0, 10));

export function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

export function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const nightsBetween = (a, b) =>
  Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

/**
 * Text for searching: "Şəhla", "ŞƏHLA", "şəhla" and "sehla" all become "sehla". SQLite's LIKE and lower() only
 * know A–Z, so names are compared in this form.
 */
export const foldText = (s) => String(s ?? '').toLocaleLowerCase('az')
  .replace(/ə/g, 'e').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g')
  .replace(/\s+/g, ' ').trim();

/** Rows fetched with LIMIT n + 1: keeps n and marks the list as cut when there were more. */
export function limited(rows, n) {
  if (rows.length <= n) return rows;
  const out = rows.slice(0, n);
  out.truncated = true;
  return out;
}

// ---- input validation ----
export const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

export function int(v, name, { min = -Infinity, max = Infinity, def } = {}) {
  if ((v === undefined || v === null || v === '') && def !== undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    const limits = [min > -Infinity && `ən azı ${min}`, max < Infinity && `ən çoxu ${max}`].filter(Boolean).join(', ');
    throw new HttpError(400, `${name} tam ədəd olmalıdır${limits ? ` (${limits})` : ''}`);
  }
  return n;
}

/** The largest single amount: 1 000 000 ₼ in qəpik. A slip of the finger beyond it would break every total it is in. */
export const MAX_MONEY = 100000000;
export function cents(v, name, { def } = {}) {
  if (Number(v) > MAX_MONEY) throw new HttpError(400, `${name}: məbləğ çox böyükdür, yenidən yoxlayın`);
  return int(v, name, { min: 0, def });
}

export function date(v, name) {
  if (!isDate(v)) throw new HttpError(400, `${name} düzgün tarix olmalıdır`);
  return v;
}

export function oneOf(v, list, name) {
  if (!list.includes(v)) throw new HttpError(400, `${name} bunlardan biri olmalıdır: ${list.join(', ')}`);
  return v;
}
