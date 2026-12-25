// Finds the guest's details in the text read from a photo of an ID card or passport (idImage.js).
// - The back of an ID card and the photo page of a passport have lines of letters, digits and "<" (the MRZ).
//   Its check digits tell whether the number, FİN and dates were read right.
// - The front of an Azerbaijani card gives the name with its own letters (MƏMMƏDOV; the MRZ says MAMMADOV).
// What was read is only a suggestion: reception sees it in the form and saves it.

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
// The card's own words, also when a letter or two of them is misread ("GİVEN NAM", "PATRONYMlC"): these must
// never be taken for somebody's name. Compared without the dots and tails of the letters.
const plain = (s) => s.toLocaleUpperCase('az').replace(/[ƏİÖÜŞĞÇ]/g, (c) => ({ Ə: 'E', İ: 'I', Ö: 'O', Ü: 'U', Ş: 'S', Ğ: 'G', Ç: 'C' })[c] ?? c);
const OWN = ('SOYADI SURNAME GIVEN NAMES NAME FIRST ATASININ PATRONYMIC FATHER DOGUM TARIXI DATE BIRTH CINSI VETENDASLIGI NATIONALITY '
  + 'FERDI IDENTIFIKASIYA NOMRESI PERSONAL NUMBER AZERBAYCAN RESPUBLIKASI REPUBLIC AZERBAIJAN SEXSIYYET VESIQESI VESIQENIN IDENTITY CARD '
  + 'ETIBARLIDIR EXPIRY IMZA SIGNATURE HOLDER SERIYA VERILME ISSUE AUTHORITY').split(' ');
function near(a, b, max) { // at most `max` letters different
  if (Math.abs(a.length - b.length) > max) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] <= max;
}
const isWord = (w, own) => w === own || (own.length >= 4 && near(w, own, own.length >= 8 ? 2 : 1)) || (w.length >= 3 && own.length <= 8 && own.startsWith(w));
const ownWord = (w) => { const p = plain(w); return p === 'ADI' || p === 'SEX' || OWN.some((o) => isWord(p, o)); };
const says = (line, ...words) => line.split(/[^\p{L}]+/u).some((w) => w.length > 2 && words.some((o) => isWord(plain(w), o)));

const FATHER = /(^|\s)(O[ĞG]LU|Q[Iİ]Z[Iİ])(\s|$)/;
/** A name printed on this line in capitals, or ''. Beside a label only if the label is in small letters. */
function nameText(line) {
  if (/\d/.test(line)) return '';
  const words = line.split(/[^\p{L}-]+/u).filter((w) => w.length > 1);
  const label = words.some(ownWord);
  if (label && !words.some((w) => ownWord(w) && /\p{Ll}{2}/u.test(w))) return '';
  const rest = words.filter((w) => !ownWord(w) && /^[A-ZƏÖÜÇŞĞİ-]+$/.test(w));
  if (rest.join('').length < 3 || (!label && rest.length < words.length - 1)) return '';
  // After ə, e, i, ö, ü a name has "i": the dot of İ is easily lost.
  return title(rest.slice(0, 2).join(' ')).replace(/([əeiöü][^aıouəeiöü\s-]{1,2})ı/gi, '$1i').replace(/lıyev/g, 'liyev');
}
/** What the printed side says: name (own letters), number, FİN. Nothing here has a check digit. */
export function parseFront(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  // From top to bottom: surname, name, the father's name ("… OĞLU / QIZI").
  const top = lines.findIndex((l) => says(l, 'SOYADI', 'SURNAME'));
  const father = lines.findIndex((l) => says(l, 'ATASININ', 'PATRONYMIC', 'FATHER') || FATHER.test(l.toLocaleUpperCase('az')));
  const label = lines.findIndex((l, i) => i !== top && i !== father && says(l, 'GIVEN', 'NAMES', 'ADI') && !says(l, 'SOYADI', 'SURNAME', 'ATASININ', 'PATRONYMIC'));
  const names = lines.map((l, i) => [nameText(l), i]).filter(([v, i]) => v && i >= top && (father < 0 || i < father));
  let last = ''; let first = '';
  if (label >= 0) {
    first = names.find(([, i]) => i >= label)?.[0] || '';
    last = names.filter(([, i]) => i < label).at(top >= 0 ? 0 : -1)?.[0] || '';
  } else if (top >= 0 && names.length) [last, first = ''] = names.map(([v]) => v);
  else if (father >= 0 && names.length >= 2) [last, first] = names.slice(-2).map(([v]) => v);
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
