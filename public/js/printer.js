// The receipt printer of this computer, without the browser's print window. A small program the hotel installs once
// (public/printer/nrs-cap.txt) listens on this computer and passes the job to the printer as it is, so the paper is as
// long as the receipt and is cut after it. Browsers' own printing only knows sheets: the driver fed a long, mostly empty
// one. The slip is sent as a picture: receipt printers' own letters have no ə.
const HELPER = 'http://localhost:9110';
const KEY = 'receipt:printer'; // on this computer only: its printer's name
const DOTS = { 80: 576, 58: 384 }; // printable dots across the paper, 8 to a millimetre

export const directPrinter = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };
export const setDirectPrinter = (name) => { try { if (name) localStorage.setItem(KEY, name); else localStorage.removeItem(KEY); } catch { /* private mode */ } };
// Orders go to the kitchen's or the bar's own printer of this computer. RECEIPT: said to have none, so they come out of the
// receipt printer. Not chosen yet ('') is not the same: sent to the receipt printer in silence, the kitchen waits for nothing.
export const RECEIPT = '=';
export const ownPrinter = (station) => { try { return localStorage.getItem(`${KEY}:${station}`) || ''; } catch { return ''; } };
export const setOwnPrinter = (station, name) => { try { if (name) localStorage.setItem(`${KEY}:${station}`, name); else localStorage.removeItem(`${KEY}:${station}`); } catch { /* private mode */ } };
/** Which of these names is it surely? One that fits, not two. */
export const PRINTER_NAMES = { receipt: /kassa|xp-|xprinter|pos-?\d/i, kitchen: /m[eə]tb[eə]x|mutfak|kitchen|kuxn/i, bar: /^bar\b/i };
export function guessPrinter(kind, names) {
  const fit = names.filter((n) => PRINTER_NAMES[kind].test(n));
  return fit.length === 1 ? fit[0] : '';
}

export class NoHelper extends Error {}

async function call(path, opts = {}) {
  let r;
  try { r = await fetch(HELPER + path, opts); } catch { throw new NoHelper('Çap köməkçisi cavab vermir. Kompüteri yenidən başladın, olmasa Restoran → Printerlər → "Köməkçini yüklə" basıb faylı açın.'); }
  const body = await r.json().catch(() => ({}));
  if (r.status === 404) throw new Error('Çap köməkçisi köhnədir. "Köməkçini yüklə" basıb yeni faylı açın.');
  if (!r.ok) throw new Error(body.error === 'origin' ? 'Çap köməkçisi başqa sayt üçün qurulub, onu yenidən yükləyin.' : `Printer çap etmədi: ${body.error || r.status}`);
  return body;
}
/** { printers: names, ports: { name: network address }, v: 2 for the one that needs no open window } */
export const helperPrinters = async () => ({ ports: {}, ...(await call('/printers')) });
// A printer on the hotel's network that Windows here doesn't know: "ip:192.168.1.50". The helper sends to such addresses only.
export const LAN_IP = /^(192\.168|10\.(25[0-5]|2[0-4]\d|1?\d?\d)|172\.(1[6-9]|2\d|3[01]))\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)$/;
export const networkPrinters = async () => (await call('/find')).found;

/** Black and white dots (1 = black, rows of whole bytes) → what the printer understands: picture strips, then feed and cut. */
export function escpos(bits, bytesPerRow) {
  const rows = bits.length / bytesPerRow;
  const parts = [[0x1b, 0x40]];
  for (let y = 0; y < rows; y += 128) {
    const n = Math.min(128, rows - y);
    parts.push([0x1d, 0x76, 0x30, 0, bytesPerRow & 255, bytesPerRow >> 8, n, 0], bits.subarray(y * bytesPerRow, (y + n) * bytesPerRow));
  }
  parts.push([0x1d, 0x56, 0x42, 0]);
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** Pixels (RGBA) → dots. */
export function toBits(rgba, width) {
  const row = width / 8;
  const bits = new Uint8Array(rgba.length / 4 / 8);
  for (let i = 0, p = 0; p < rgba.length; i++, p += 4) {
    if (rgba[p] * 0.3 + rgba[p + 1] * 0.59 + rgba[p + 2] * 0.11 < 150) bits[Math.floor(i / width) * row + ((i % width) >> 3)] |= 128 >> (i % width % 8);
  }
  return bits;
}

/** The slip as it looks on the page, drawn at the printer's own resolution. */
async function picture(el, dots) {
  const box = el.getBoundingClientRect();
  const height = Math.ceil(box.height * dots / box.width);
  const css = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } })
    .filter((r) => r.selectorText && /#slip|\.s-|\.w58/.test(r.selectorText)).map((r) => r.cssText).join('\n');
  const html = new XMLSerializer().serializeToString(el);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${dots}" height="${height}" viewBox="0 0 ${box.width} ${box.height}"><foreignObject width="100%" height="100%">
    <div xmlns="http://www.w3.org/1999/xhtml"><style>* { box-sizing: border-box; } ${css.replace(/[<&]/g, '')} #slip { position: static !important; visibility: visible !important; }</style>${html}</div></foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = dots; c.height = height;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, dots, height);
  g.drawImage(img, 0, 0);
  return g.getImageData(0, 0, dots, height).data;
}

export async function printDirect(el, paper, printer = directPrinter()) {
  const dots = DOTS[paper] || DOTS[80];
  const body = escpos(toBits(await picture(el, dots), dots), dots / 8);
  await call(`/print?printer=${encodeURIComponent(printer)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body });
}

/** The program to install, made for this site's address (it takes jobs from no other). */
export async function downloadHelper() {
  const r = await fetch('/printer/nrs-cap.txt');
  if (!r.ok) throw new Error('Fayl yüklənmədi');
  const text = (await r.text()).replace('__ORIGIN__', location.origin).replace(/\r?\n/g, '\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  a.download = 'nrs-cap.cmd';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
