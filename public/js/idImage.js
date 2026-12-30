// Reads the photo of a document (idParse.js finds the details in the text): works out how the photo is turned from
// the direction of its lines of text, straightens it, and reads it again when the first try lacks something.
import { readText } from './ocr.js';
import { parseMrz, parseFront, combine } from './idParse.js';

const load = (src) => new Promise((resolve, reject) => {
  const i = new Image();
  i.onload = () => resolve(i);
  i.onerror = reject;
  i.src = src;
});

/** The photo turned by `deg` degrees, its longest side `size` px. */
function turned(img, deg, size) {
  const a = (deg * Math.PI) / 180;
  const k = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
  const w = img.naturalWidth * k; const h = img.naturalHeight * k;
  const c = document.createElement('canvas');
  c.width = Math.round(Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a)));
  c.height = Math.round(Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#888';
  g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.translate(c.width / 2, c.height / 2);
  g.rotate(a);
  g.drawImage(img, -w / 2, -h / 2, w, h);
  return c;
}

/** Degrees to turn the photo by so that its text runs level (-45…135; upside down can't be told). */
export function levelAngle(img) {
  const c = turned(img, 0, 700);
  const { width: w, height: h } = c;
  const px = c.getContext('2d').getImageData(0, 0, w, h).data;
  const at = (x, y) => px[(y * w + x) * 4 + 1];
  const points = []; // strokes: where the brightness jumps
  for (let y = 1; y < h - 1; y += 1) for (let x = 1; x < w - 1; x += 1) {
    if (Math.abs(at(x + 1, y) - at(x - 1, y)) + Math.abs(at(x, y + 1) - at(x, y - 1)) > 90) points.push(x - w / 2, y - h / 2);
  }
  if (points.length < 400) return 0;
  const size = Math.ceil(Math.hypot(w, h));
  // Level text gives rows full of strokes with empty rows between them.
  const score = (deg) => {
    const a = (deg * Math.PI) / 180; const s = Math.sin(a); const k = Math.cos(a);
    const rows = new Float64Array(size + 2);
    for (let i = 0; i < points.length; i += 2) rows[Math.round(points[i] * s + points[i + 1] * k + size / 2)]++;
    let sum = 0;
    for (let i = 1; i < size; i++) sum += (rows[i] - rows[i - 1]) ** 2;
    return sum;
  };
  const best = (list) => list.map((d) => [score(d), d]).sort((p, q) => q[0] - p[0])[0][1];
  const range = (from, to, step) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
  const rough = best([...range(-20, 20, 2), ...range(70, 110, 2)]);
  return best(range(rough - 2, rough + 2, 0.5));
}

const most = (list) => {
  const n = new Map();
  for (const x of list) if (x) n.set(x, (n.get(x) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
};

/** Several readings of one photo → one; *_ok: proved by the check digits. name_ok: read the same way twice. */
export function agree(reads) {
  if (!reads.length) return null;
  const out = { birth: most(reads.map((r) => r.birth)), expiry: most(reads.map((r) => r.expiry)) };
  for (const k of ['number', 'fin']) {
    const sure = reads.filter((r) => r[`${k}_ok`]);
    out[k] = most((sure.length ? sure : reads).map((r) => r[k]));
    out[`${k}_ok`] = sure.length > 0;
  }
  const from = (k) => reads.filter((r) => r.name && r.name_from === k).map((r) => r.name);
  const front = from('front');
  const names = front.length ? front : from('mrz').length ? from('mrz') : from('part');
  out.name = most(names);
  out.name_from = front.length ? 'front' : 'mrz';
  // A name has no check digit, and the code lines are easily misread the same way twice.
  out.name_ok = front.length > 1 && new Set(front).size === 1;
  return out;
}

async function readPage(canvas) {
  // Each language on its own, side by side: read together they mix up Ə / O, Ş / S and the FİN's letters and digits.
  const [eng, aze] = await Promise.all([readText(canvas, 'eng'), readText(canvas, 'aze')]);
  const codes = parseFront(eng);
  // Lines with "<" (the back, a passport) need a reading of their own, and the name with its letters isn't there.
  if (/<<|[A-Z0-9]{2}<[A-Z<]/.test(eng)) {
    const mrz = parseMrz(await readText(canvas, 'eng', true));
    return combine(mrz, mrz?.number_ok && mrz.kind === 'card' ? { name: '', number: '', fin: '' } : codes);
  }
  const names = parseFront(aze);
  const front = { name: names.name || codes.name, full: names.name ? names.full : codes.full, number: codes.number || names.number, fin: codes.fin || names.fin };
  if (front.name || front.number) return combine(null, front);
  return combine(parseMrz(await readText(canvas, 'eng', true)), front);
}

/** What was read, or null when nothing could be. Throws when the reader itself can't start. */
export async function readDocument(data) {
  const img = await load(data);
  const level = levelAngle(img);
  const reads = [];
  const attempt = async (deg, size) => {
    const r = await readPage(turned(img, deg, size));
    if (r) reads.push(r);
    return r;
  };
  const useful = (r) => r && (r.number || r.fin || r.name);
  const complete = (r) => r && r.name && r.name_from !== 'part' && r.number && (r.name_from !== 'mrz' || r.number_ok) && (r.fin || (r.country && r.country !== 'AZE'));
  let way = level;
  let first = await attempt(way, 1500);
  for (const [add, size] of [[180, 1500], [0, 1200], [90, 1500], [270, 1500]]) {
    if (useful(first)) break;
    way = level + add;
    first = await attempt(way, size);
  }
  if (useful(first) && !complete(first)) await attempt(way, 1200);
  return agree(reads);
}
