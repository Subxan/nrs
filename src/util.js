export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const pad = (n) => String(n).padStart(2, '0');

const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const today = () => localDate(new Date());

export function nowStamp() {
  const d = new Date();
  return `${localDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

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

// ---- input validation ----
export const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

export function int(v, name, { min = -Infinity, max = Infinity, def } = {}) {
  if ((v === undefined || v === null || v === '') && def !== undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(400, `${name} tam ədəd olmalıdır${min > -Infinity ? ` (ən azı ${min})` : ''}`);
  }
  return n;
}

export function date(v, name) {
  if (!isDate(v)) throw new HttpError(400, `${name} düzgün tarix olmalıdır`);
  return v;
}

export function oneOf(v, list, name) {
  if (!list.includes(v)) throw new HttpError(400, `${name} bunlardan biri olmalıdır: ${list.join(', ')}`);
  return v;
}
