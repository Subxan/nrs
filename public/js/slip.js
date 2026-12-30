// Slips for the receipt printer (Xprinter and the like, 80 or 58 mm paper): the bill and the kitchen order. Straight to
// the printer where this computer is set up for it (printer.js), otherwise through the browser's print window.
import { esc, money, settings, personName, toast, SHIFT_METHODS } from './ui.js';
import { lineSum, QTY } from './posMath.js';
import { directPrinter, printDirect, NoHelper } from './printer.js';

const paper = () => (settings.receipt_width === '58' ? 58 : 80);
function put(html) {
  document.getElementById('slip')?.remove();
  const el = document.createElement('div');
  el.id = 'slip';
  el.className = `w${paper()}`;
  el.innerHTML = html;
  document.body.append(el);
  return el;
}

async function print(html, direct = true) {
  const el = put(html);
  if (direct && directPrinter()) {
    try { await printDirect(el, paper()); el.remove(); toast('Çek printerə göndərildi'); return; } catch (e) {
      toast(e.message, 'error');
      if (!(e instanceof NoHelper)) { el.remove(); return; } // the printer's own trouble: another window wouldn't help
    }
  }
  // No page margins, only while a slip is printed. No paper size here: a driver that doesn't take it puts the slip in the
  // middle of its long sheet. Not a named @page: anything a browser extension adds would come out as an empty first sheet.
  const page = document.createElement('style');
  page.textContent = '@page { margin: 0; }';
  el.append(page);
  document.body.classList.add('printing-slip');
  // Gone as soon as it is printed or the person goes on working: it must never stand in for another page's print.
  const ends = ['afterprint', 'hashchange', 'pointerdown', 'keydown'];
  const done = () => { ends.forEach((e) => window.removeEventListener(e, done, true)); document.body.classList.remove('printing-slip'); el.remove(); };
  ends.forEach((e) => window.addEventListener(e, done, true));
  window.print();
}

/** A short trial slip; throws when it can't be printed. */
export async function printTrial(printer, name) {
  const el = put(`<div class="s-title">${title()}</div><hr><div class="s-row"><span>Sınaq: ${esc(name)}</span><span>ə ğ ı ö ü ş ç ₼</span></div><hr>`);
  try { await printDirect(el, paper(), printer); } finally { el.remove(); }
}

const title = () => esc(settings.hotel_name.toUpperCase());
const plain = (c) => money(c).replace(/\s\S+$/, '');
const when = (s) => `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)} ${s.slice(11, 16)}`;
const row = (label, v, cls = '') => `<div class="s-row ${cls}"><span>${esc(label)}</span><span>${v}</span></div>`;
const head = (c, at, by) => `${row(`Tarix ${when(at)}`, c.id ? `Çek № ${c.id}` : '')}
  ${by ? `<div>Növbədə: ${esc(personName(by))}</div>` : ''}
  ${c.waiter ? `<div>Ofisiant: ${esc(c.waiter)}</div>` : ''}
  <div>${c.room_number ? `Otaq № ${esc(c.room_number)}` : esc(c.place || 'Otaqsız satış')}</div>`;

export function printBill(c, now, user) {
  const paid = c.status === 'closed' ? [...Object.entries(SHIFT_METHODS).map(([m, label]) => [label, c.paid?.[m]]), ['Otağa yazılıb', c.paid?.room]].filter(([, v]) => v) : [];
  const line = (name, qty, sum) => `<div class="s-line"><span>${name}</span><span>${qty}</span><span>${sum}</span></div>`;
  print(`<div class="s-title">${title()}</div>
    ${settings.receipt_phone ? `<div>Tel: ${esc(settings.receipt_phone)}</div>` : ''}
    ${head(c, c.closed_at || now, c.closed_by || user)}
    <hr>${line('Məhsul', 'Ədəd', 'Cəmi')}<hr>
    ${c.lines.filter((l) => l.state !== 'void').map((l) => line(esc(l.name), QTY(l.qty), l.state === 'treat' ? 'ikram' : plain(lineSum(l)))).join('')}
    <hr>
    ${row('Cəmi məbləğ', plain(c.gross))}${row(`Güzəşt${c.discount_pct ? ` ${c.discount_pct}%` : ''}`, c.discount ? `−${plain(c.discount)}` : '0')}
    ${row('Ümumi məbləğ', money(c.total), 's-total')}
    ${c.unpaid ? row('Ödənməz', '') : paid.map(([l, v]) => row(l, plain(v))).join('')}
    ${paid.some(([l]) => l === 'Otağa yazılıb') ? '<div class="s-sign">Qonağın imzası</div>' : ''}
    ${settings.receipt_note ? `<div class="s-note">${esc(settings.receipt_note)}</div>` : ''}`);
}

/** An order for the kitchen or the bar, laid out like the slips the kitchen has always had. title: only where one printer serves
 *  more than one place. With a printer named it throws when that doesn't take it, so the order isn't taken for given. */
export async function printOrder(c, name, lines, now, user, printer) {
  const info = (label, v) => `<div class="k-info"><span>${label}</span><span>: ${esc(v)}</span></div>`;
  const line = (a, b, cls = '') => `<div class="k-line ${cls}"><span>${a}</span><span>${b}</span></div>`;
  const html = `<div class="k-slip">${name ? `<div class="s-title">${esc(name)}</div>` : ''}
    ${info('Tarix-Saat', when(now))}${c.id ? info('Çek No', c.id) : ''}
    ${c.room_number ? info('Otaq', c.room_number) : info('Masa', c.place || 'Otaqsız satış')}
    ${info('Ofisiant', c.waiter || personName(user))}
    <br>${line('Məhsul', 'Miqdar')}<hr>
    ${lines.map((l) => line(`${l.cancel ? 'LƏĞV: ' : ''}${esc(l.name)}${l.note ? `<em>${esc(l.note)}</em>` : ''}`, `${QTY(l.qty)} ədəd`, 'k-dish')).join('')}<hr>
    ${c.note ? `<div>${esc(c.note)}</div>` : ''}</div>`;
  if (!printer) { await print(html, false); return; }
  const el = put(html);
  try { await printDirect(el, paper(), printer); } finally { el.remove(); }
}
