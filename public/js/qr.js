// A small QR code generator (no package, no outside service): text → SVG. Byte mode, error correction M,
// versions 1–6, up to 106 bytes, which is plenty for an address. Follows ISO/IEC 18004.
const BLOCKS = [null, [10, 1, 16], [16, 1, 28], [26, 1, 44], [18, 2, 32], [24, 2, 43], [16, 4, 27]]; // [ec per block, blocks, data per block]

const EXP = []; const LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

/** Reed–Solomon check bytes of one block. */
function checkBytes(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = [...gen, 0];
    gen.forEach((g, j) => { next[j + 1] ^= mul(g, EXP[i]); });
    gen = next;
  }
  const rem = [...data, ...Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const f = rem[i];
    if (f) gen.forEach((g, j) => { rem[i + j] ^= mul(g, f); });
  }
  return rem.slice(data.length);
}

function codewords(bytes, version) {
  const [ec, blocks, per] = BLOCKS[version];
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(4, 4); put(bytes.length, 8);
  bytes.forEach((b) => put(b, 8));
  const total = blocks * per;
  put(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < total; pad ^= 0xfd) data.push(pad);
  const parts = Array.from({ length: blocks }, (_, i) => data.slice(i * per, (i + 1) * per));
  const checks = parts.map((p) => checkBytes(p, ec));
  const out = [];
  for (let i = 0; i < per; i++) parts.forEach((p) => out.push(p[i]));
  for (let i = 0; i < ec; i++) checks.forEach((c) => out.push(c[i]));
  return out;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** How hard a pattern is to scan (the lowest wins). */
function penalty(m) {
  const n = m.length;
  let score = 0; let dark = 0;
  const lines = [...m, ...m.map((_, c) => m.map((row) => row[c]))];
  for (const line of lines) {
    const s = line.join('');
    for (const run of s.match(/0{5,}|1{5,}/g) || []) score += run.length - 2;
    for (let i = 0; i + 11 <= n; i++) if (['10111010000', '00001011101'].includes(s.slice(i, i + 11))) score += 40;
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    dark += m[r][c];
    if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) score += 3;
  }
  return score + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
}

/** The code as rows of 0 / 1 (1 = black). */
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const version = BLOCKS.findIndex((b) => b && b[1] * b[2] - 2 >= bytes.length);
  if (version < 0) throw new Error('QR kod üçün mətn çox uzundur');
  const n = version * 4 + 17;
  const m = Array.from({ length: n }, () => Array(n).fill(null)); // null: free for data
  const set = (r, c, v) => { if (r >= 0 && c >= 0 && r < n && c < n) m[r][c] = v ? 1 : 0; };
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      set(r0 + r, c0 + c, ring <= 1 || ring === 3);
    }
  }
  if (version > 1) {
    const at = n - 7;
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(at + r, at + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  }
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const format = (target, bits) => {
    const bit = (i) => (bits >> i) & 1;
    for (let i = 0; i < 15; i++) {
      target[i < 6 ? i : i < 8 ? i + 1 : n - 15 + i][8] = bit(i);
      target[8][i < 8 ? n - 1 - i : i < 9 ? 7 : 14 - i] = bit(i);
    }
    target[n - 8][8] = 1;
  };
  format(m, 0); // keeps the places reserved

  const bits = codewords(bytes, version).flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >> i) & 1));
  const cells = [];
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let k = 0; k < n; k++) for (const c of [right, right - 1]) {
      const r = up ? n - 1 - k : k;
      if (m[r][c] === null) cells.push([r, c]);
    }
  }
  let best = null;
  MASKS.forEach((mask, id) => {
    const t = m.map((row) => [...row]);
    cells.forEach(([r, c], i) => { t[r][c] = (bits[i] || 0) ^ (mask(r, c) ? 1 : 0); });
    let rem = id << 10; // error correction M is 00, so the five format bits are just the mask number
    for (let i = 14; i >= 10; i--) if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    format(t, ((id << 10) | rem) ^ 0x5412);
    const score = penalty(t);
    if (!best || score < best.score) best = { score, t };
  });
  return best.t;
}

/** Black on white with the quiet border scanners need, whatever the page's theme. */
export function qrSvg(text) {
  const m = qrMatrix(text);
  const size = m.length + 8;
  const path = m.flatMap((row, r) => row.map((v, c) => (v ? `M${c + 4} ${r + 4}h1v1h-1z` : ''))).join('');
  return `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR kod"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path fill="#000" d="${path}"/></svg>`;
}
