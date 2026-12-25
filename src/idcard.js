// Reads the guest's details from a photo of an ID card or passport, on this server (the photo is not sent
// anywhere else and is not kept by this step). The text comes from the tesseract program (see Dockerfile);
// where it isn't installed, the forms work as before and nothing is read.
// - The back of an ID card and the photo page of a passport have lines of letters, digits and "<" (the MRZ).
//   Its check digits tell whether the number, FİN and dates were read right.
// - The front of an Azerbaijani card gives the name with its own letters (MƏMMƏDOV; the MRZ says MAMMADOV).
// What was read is only a suggestion: reception sees it in the form and saves it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './util.js';
import { decodeFile, isReception } from './files.js';
import { DATA_DIR } from './db.js';

// On Windows the installer doesn't put it on the PATH; the Azerbaijani language file can be in data/tessdata.
const WINDOWS = 'C:\\Program Files\\Tesseract-OCR\\tesseract.exe';
const PROGRAM = process.env.TESSERACT || (process.platform === 'win32' && fs.existsSync(WINDOWS) ? WINDOWS : 'tesseract');
const OWN_DATA = path.join(DATA_DIR, 'tessdata');
const DATA = !process.env.TESSDATA_PREFIX && fs.existsSync(path.join(OWN_DATA, 'eng.traineddata')) ? { TESSDATA_PREFIX: OWN_DATA } : {};
const TIMEOUT = 20000;

// ------------------------------------------------------------------ the MRZ
const TO_DIGIT = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', G: '6', B: '8' };
const TO_LETTER = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 6: 'G', 8: 'B' };
const asDigits = (s) => s.replace(/[A-Z]/g, (c) => TO_DIGIT[c] ?? c);
const asLetters = (s) => s.replace(/\d/g, (c) => TO_LETTER[c] ?? c);

/** ICAO 9303 check digit. */
export function checkDigit(s) {
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const v = c === '<' ? 0 : c >= 'A' ? c.charCodeAt(0) - 55 : Number(c);
    sum += v * [7, 3, 1][i % 3];
  }
  return String(sum % 10);
}
const right = (field, digit) => checkDigit(field) === asDigits(digit);

/** "850412" → "1985-04-12"; '' if it can't be a date. Birth dates are in the past, expiry dates may not be. */
function mrzDate(s, birth) {
  if (!/^\d{6}$/.test(s)) return '';
  const yy = Number(s.slice(0, 2));
  const now = new Date().getFullYear() % 100;
  const d = `${birth && yy > now ? 19 : 20}${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}`;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d ? d : '';
}

/** MAMMADOV → Mammadov, MƏMMƏDOV → Məmmədov, ELVİN → Elvin. mrz: plain Latin, where I is "i". */
const title = (s, mrz = false) => s.split(/([\s-]+)/).map((w) => (w ? w[0] + w.slice(1).toLocaleLowerCase(mrz ? 'en' : 'az') : w)).join('');

function mrzName(line, az) {
  // The separator "<<" misread as "<K", "C<"…, and a run of such noise after the name.
  line = line.replace(/<[<KCLSEX]{3,}$/, '<<');
  if (!line.replace(/<+$/, '').includes('<<')) line = line.replace(/<[KCLSEX]|[KCLSEX]<(?=[A-Z])/, '<<');
  const [last = '', rest = ''] = asLetters(line).replace(/<+$/, '').split(/<<+/);
  const words = (s) => s.split('<').filter(Boolean);
  // Noise at the end of the line is read as K, C or L where only "<" is printed.
  const given = words(rest).filter((w, i) => i === 0 || !/^[KCLSE]+$/.test(w));
  // SEVINC< is easily read as SEVINCK; no Azerbaijani name ends so.
  const first = az ? given.map((w) => w.replace(/CK$/, 'C')) : given;
  return [first.join(' '), words(last).join(' ')].filter(Boolean).map((s) => title(s, true)).join(' ');
}

// Azerbaijan: old cards "AZE" + 8 digits (the letters are the country here), newer ones "AA" + 7 digits.
function azNumber(raw) {
  const s = raw.replace(/<+$/, '');
  if (/^[A-Z0-9]{2}[0-9A-Z]{7}$/.test(s)) return asLetters(s.slice(0, 2)) + asDigits(s.slice(2));
  return asDigits(s);
}
const FIN = /^[0-9A-HJ-NP-Z]{7}$/; // the FİN has no letters I and O
const finOf = (s) => { const f = s.replace(/</g, '').slice(0, 7).replace(/O/g, '0').replace(/I/g, '1'); return FIN.test(f) && /\d/.test(f) ? f : ''; };

/** The details in the MRZ found in `text`, or null. verified: every check digit is right. */
export function parseMrz(text) {
  const lines = String(text || '').toUpperCase().split('\n').map((l) => l.replace(/[«‹]/g, '<').replace(/[^A-Z0-9<]/g, '')).filter((l) => l.length >= 5);
  // The third line of a card: the "<" after the name are often lost, so it may be short.
  const nameAfter = (i) => lines.slice(i, i + 2).find((l) => l.replace(/[^A-Z]/g, '').length >= 4 && l.replace(/\D/g, '').length <= 2) || '';
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length < 20 || !(lines[i + 1]?.length >= 20)) continue;
    // Passport: P<AZEMAMMADOV<<ELVIN<<<  /  number(9) c country(3) birth(6) c sex expiry(6) c personal(14) c c
    if (/^P[A-Z<]?[A-Z<]{3}/.test(asLetters(lines[i])) && lines[i].includes('<<') && lines[i + 1]?.length >= 28) {
      const a = lines[i]; const b = lines[i + 1].padEnd(44, '<');
      const country = asLetters(b.slice(10, 13)).replace(/</g, '');
      const birth = asDigits(b.slice(13, 19)); const expiry = asDigits(b.slice(21, 27));
      let number = b.slice(0, 9);
      if (country === 'AZE') number = asLetters(number[0]) + asDigits(number.slice(1));
      const okNumber = right(number, b[9]);
      const okDates = right(birth, b[19]) && right(expiry, b[27]);
      if (!okNumber && !okDates) continue;
      const personal = b.slice(28, 42);
      const all = number + b[9] + birth + b[19] + expiry + b[27] + personal + b[42];
      return { kind: 'passport', country, name: mrzName(a.slice(5), country === 'AZE'), number: number.replace(/</g, ''), number_ok: okNumber,
        fin: country === 'AZE' ? finOf(personal) : '', fin_ok: right(personal, b[42]) || right(all, b[43]),
        birth: right(birth, b[19]) ? mrzDate(birth, true) : '', expiry: right(expiry, b[27]) ? mrzDate(expiry) : '' };
    }
    // Card: I<AZE number(9) c optional(15)  /  birth(6) c sex expiry(6) c country(3) optional(11) c  /  names
    const second = (lines[i + 1] || '').padEnd(30, '<');
    if (/^[IACL1]/.test(lines[i]) && lines[i + 1]) {
      const a = lines[i].slice(0, 30).padEnd(30, '<');
      const birth = asDigits(second.slice(0, 6)); const expiry = asDigits(second.slice(8, 14));
      const okDates = right(birth, second[6]) && right(expiry, second[14]);
      const country = asLetters(a.slice(2, 5)).replace(/</g, '');
      const raw = a.slice(5, 14);
      const number = (country === 'AZE' ? azNumber(raw) : raw.replace(/<+$/, ''));
      const okNumber = right(number.padEnd(9, '<'), a[14]);
      if (!okDates && !okNumber) continue;
      const optional = a.slice(15);
      const all = number.padEnd(9, '<') + a[14] + optional + birth + second[6] + expiry + second[14] + second.slice(18, 29);
      return { kind: 'card', country, name: mrzName(nameAfter(i + 2), country === 'AZE'),
        number: country === 'AZE' && /^\d+$/.test(number) ? `AZE${number}` : number, number_ok: okNumber,
        fin: country === 'AZE' ? finOf(optional) : '', fin_ok: right(all, second[29]),
        birth: right(birth, second[6]) ? mrzDate(birth, true) : '', expiry: right(expiry, second[14]) ? mrzDate(expiry) : '' };
    }
  }
  return null;
}

// ------------------------------------------------------------------ the front of an Azerbaijani card
const LABEL = /soyad|surname|\bad[ıi]\b|\bname|given|\bata\b|patronymic|father|do[ğg]um|birth|cins|\bsex\b|v[əe]t[əe]nda|national|f[əe]rdi|personal|identi|etibar|expiry|imza|signature|respublika|republic|v[əe]siq|card|az[əe]rba|seriya|ver[ıi]l/i;
const nameText = (s) => {
  const words = s.replace(/[^A-ZƏÖÜÇŞĞİ\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 1);
  return words.length ? title(words.slice(0, 2).join(' ')) : '';
};
/** What the printed side says: name (own letters), number, FİN. Nothing here has a check digit. */
export function parseFront(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  // The value is on the label's own line or on one of the next two.
  const after = (label, not = /$^/) => {
    const i = lines.findIndex((l) => label.test(l) && !not.test(l));
    if (i < 0) return '';
    const own = nameText(lines[i].replace(/^.*[:/]\s*(?:surname|given names?|names?|first name)?/i, ''));
    if (own && !LABEL.test(own)) return own;
    for (const l of lines.slice(i + 1, i + 3)) if (!LABEL.test(l)) { const v = nameText(l); if (v) return v; }
    return '';
  };
  let last = after(/soyad|surname/i);
  let first = after(/(^|[^\p{L}])ad[ıi]($|[^\p{L}])|given|first name/iu, /soyad|surname|\bata\b|father|patronymic/i);
  // The small labels weren't read: the capitals above "… OĞLU / QIZI" (the father's name) are the name and surname.
  if (!last || !first) {
    const caps = lines.filter((l) => !LABEL.test(l) && !/\d/.test(l) && (l.match(/[A-ZƏÖÜÇŞĞİ]/g) || []).length >= 3 && !/[a-zəöüçşğı]{2}/.test(l));
    const father = caps.findIndex((l) => /\b(O[ĞG]LU|QIZI|Q[Iİ]Z[Iİ])\b/.test(l));
    if (father >= 2) { last ||= nameText(caps[father - 2]); first ||= nameText(caps[father - 1]); }
  }
  const flat = lines.join('\n');
  const old = /\bA[Z2]E\s*[N№]?[°ºo.:]?\s*(\d{8})\b/.exec(flat);
  const aa = /\b(A[A-Z])\s?(\d{7})\b/.exec(flat);
  let fin = '';
  const f = lines.findIndex((l) => /f[əe]rdi|personal|f[iİ]n\b/i.test(l));
  if (f >= 0) {
    for (const l of lines.slice(f, f + 3)) {
      fin = l.split(/[^0-9A-Z]+/).filter((w) => w.length === 7).map(finOf).find(Boolean) || '';
      if (fin) break;
    }
  }
  // The label wasn't read: the only 7-character code mixing letters and digits.
  fin ||= flat.split(/[^0-9A-Z]+/).filter((w) => w.length === 7 && /\d.*\d/.test(w) && /[A-Z].*[A-Z]/.test(w) && !/^A[A-Z]\d/.test(w)).map(finOf).find(Boolean) || '';
  return { name: [first, last].filter(Boolean).join(' '), full: !!(first && last), number: old ? `AZE${old[1]}` : aa ? aa[1] + aa[2] : '', fin };
}

/** One answer from both readings of a photo; null when nothing useful was found. */
export function combine(mrz, front) {
  const r = {
    name: front.full ? front.name : mrz?.name || front.name || '', name_from: front.full ? 'front' : mrz?.name ? 'mrz' : front.name ? 'part' : '',
    number: mrz?.number_ok ? mrz.number : front.number || mrz?.number || '', number_ok: !!mrz?.number_ok,
    fin: mrz?.fin_ok && mrz.fin ? mrz.fin : front.fin || mrz?.fin || '', fin_ok: !!(mrz?.fin_ok && mrz.fin),
    birth: mrz?.birth || '', expiry: mrz?.expiry || '', country: mrz?.country || '',
  };
  return r.name || r.number || r.fin ? r : null;
}

// ------------------------------------------------------------------ the program
function run(args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn(PROGRAM, args, { windowsHide: true, env: { ...process.env, ...DATA, OMP_THREAD_LIMIT: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => p.kill('SIGKILL'), TIMEOUT);
    const out = [];
    p.stdout.on('data', (d) => out.push(d));
    p.stdin.on('error', () => {}); // it ended before reading everything
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(Buffer.concat(out).toString('utf8')); else reject(new Error(`tesseract: ${code}`)); });
    p.stdin.end(input);
  });
}

let languages; // null: the program isn't here
export async function reader() {
  languages ??= run(['--list-langs']).then((t) => t.split(/\s+/)).catch(() => null);
  const list = await languages;
  return list && list.includes('eng') ? list : null;
}

// ID_TRACE=1 (on a developer's computer): the shape of what was read, for finding out why a card isn't. Letters
// become A / a and digits 9, only the card's own labels stay: nobody's details are in the log.
function trace(what, text) {
  if (!process.env.ID_TRACE) return;
  const shape = (l) => l.split(/(\s+)/).map((w) => (LABEL.test(w) && !/[A-ZƏÖÜÇŞĞİ<\d]{2}/.test(w) ? w : w.replace(/\p{Lu}/gu, 'A').replace(/\p{Ll}/gu, 'a').replace(/\d/g, '9'))).join('');
  console.log(`[id ${what}]\n${text.split('\n').filter((l) => l.trim()).map((l) => `  ${shape(l)}`).join('\n')}`);
}

export async function readPhoto(buf, list) {
  const mrzText = await run(['stdin', 'stdout', '-l', 'eng', '--psm', '6', '-c', 'tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<'], buf);
  const mrz = parseMrz(mrzText);
  trace('mrz', mrzText);
  if (mrz && mrz.number_ok && mrz.name && mrz.kind === 'card') return combine(mrz, { name: '', number: '', fin: '' }); // the back: nothing else to read
  const text = await run(['stdin', 'stdout', '-l', list.includes('aze') ? 'aze+eng' : 'eng', '--psm', '11'], buf);
  trace('text', text);
  const front = parseFront(text);
  return combine(mrz, front);
}

// One photo at a time: reading takes a second or more of the processor.
let last = Promise.resolve();
let waiting = 0;

export function registerIdCardRoutes({ route, forbidden }) {
  // body: { data: base64 photo } → { available, found: { name, number, fin, birth, expiry, … } or null }
  route('POST', '/api/id/read', 'any', async ({ body, user }) => {
    if (!isReception(user)) throw forbidden();
    const { buf, kind } = decodeFile(body.data);
    const list = await reader();
    if (!list) return { available: false, found: null };
    if (kind.mime === 'application/pdf') return { available: true, found: null };
    if (waiting >= 4) throw new HttpError(429, 'Server məşğuldur, vəsiqə oxunmadı');
    waiting++;
    const turn = last.then(async () => {
      const start = Date.now();
      const r = await readPhoto(buf, list);
      // Which parts were read and how long it took; never the details themselves.
      const part = (k) => (r?.[k] ? (r[`${k}_ok`] ? 'checked' : 'read') : 'no');
      console.log(`[id] ${Date.now() - start} ms, name: ${r?.name_from || 'no'}, number: ${part('number')}, fin: ${part('fin')}`);
      return r;
    });
    last = turn.catch(() => {});
    try { return { available: true, found: await turn }; } catch (e) { console.log(`[id] failed: ${e.message}`); return { available: true, found: null }; } finally { waiting--; }
  });
}
