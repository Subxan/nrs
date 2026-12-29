// Slips for the receipt printer (Xprinter and the like, 80 or 58 mm paper): the bill and the kitchen order. Printed by
// the browser through the printer's own Windows driver; Chrome started with --kiosk-printing prints without asking.
import { esc, money, settings, personName, SHIFT_METHODS } from './ui.js';
import { lineSum, QTY } from './posMath.js';

function print(html) {
  document.getElementById('slip')?.remove();
  const el = document.createElement('div');
  el.id = 'slip';
  el.className = settings.receipt_width === '58' ? 'w58' : 'w80';
  el.innerHTML = html;
  document.body.append(el);
  // The sheet is as long as the slip: the driver's own paper is a 297 mm sheet, which would feed out nearly empty.
  // Never shorter than wide, or the browser would turn it sideways. 72 and 48 mm are what 80 and 58 mm printers can print on.
  // Not a named @page: anything a browser extension adds to the page would then come out as an empty first sheet.
  const width = settings.receipt_width === '58' ? 48 : 72;
  const height = Math.max(width + 1, Math.ceil(el.getBoundingClientRect().height * 25.4 / 96) + 3);
  const page = document.createElement('style');
  page.textContent = `@page { size: ${width}mm ${height}mm; margin: 0; }`;
  el.append(page);
  document.body.classList.add('printing-slip');
  // Gone as soon as it is printed or the person goes on working: it must never stand in for another page's print.
  const ends = ['afterprint', 'hashchange', 'pointerdown', 'keydown'];
  const done = () => { ends.forEach((e) => window.removeEventListener(e, done, true)); document.body.classList.remove('printing-slip'); el.remove(); };
  ends.forEach((e) => window.addEventListener(e, done, true));
  window.print();
}
const plain = (c) => money(c).replace(/\s\S+$/, '');
const when = (s) => `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)} ${s.slice(11, 16)}`;
const row = (label, v, cls = '') => `<div class="s-row ${cls}"><span>${esc(label)}</span><span>${v}</span></div>`;
const head = (c, at, by) => `${row(`Tarix ${when(at)}`, c.id ? `Çek № ${c.id}` : '')}
  ${by ? `<div>Ofisiant: ${esc(personName(by))}</div>` : ''}
  <div>${c.room_number ? `Otaq № ${esc(c.room_number)}` : esc(c.place || 'Otaqsız satış')}</div>`;

export function printBill(c, now, user) {
  const paid = c.status === 'closed' ? [...Object.entries(SHIFT_METHODS).map(([m, label]) => [label, c.paid?.[m]]), ['Otağa yazılıb', c.paid?.room]].filter(([, v]) => v) : [];
  const line = (name, qty, sum) => `<div class="s-line"><span>${name}</span><span>${qty}</span><span>${sum}</span></div>`;
  print(`<div class="s-title">${esc(settings.hotel_name)}</div>
    ${settings.receipt_phone ? `<div>Tel: ${esc(settings.receipt_phone)}</div>` : ''}
    ${head(c, c.closed_at || now, c.closed_by || user)}
    <hr>${line('Məhsul', 'Ədəd', 'Cəmi')}<hr>
    ${c.lines.filter((l) => l.state !== 'void').map((l) => line(`${esc(l.name)}${l.qty === 100 ? '' : `<small>1 ədəd ${plain(l.price)}</small>`}`, QTY(l.qty), l.state === 'treat' ? 'ikram' : plain(lineSum(l)))).join('')}
    <hr>
    ${c.discount ? row('Cəmi məbləğ', plain(c.gross)) + row(`Güzəşt${c.discount_pct ? ` ${c.discount_pct}%` : ''}`, `−${plain(c.discount)}`) : ''}
    ${row('Ümumi məbləğ', money(c.total), 's-total')}
    ${c.unpaid ? row('Ödənməz', '') : paid.map(([l, v]) => row(l, plain(v))).join('')}
    ${paid.some(([l]) => l === 'Otağa yazılıb') ? '<div class="s-sign">Qonağın imzası</div>' : ''}
    ${settings.receipt_note ? `<div class="s-note">${esc(settings.receipt_note)}</div>` : ''}
    <div class="s-note">Bu, fiskal çek deyil</div>`);
}

export function printKitchen(c, lines, now, user) {
  print(`<div class="s-title">MƏTBƏX</div>${head(c, now, user)}<hr>
    ${lines.map((l) => `<div class="s-dish">${QTY(l.qty)} × ${esc(l.name)}${l.note ? `<em>${esc(l.note)}</em>` : ''}</div>`).join('')}
    ${c.note ? `<hr><div class="s-dish">${esc(c.note)}</div>` : ''}`);
}
