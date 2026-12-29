// Slips for the receipt printer (Xprinter and the like, 80 or 58 mm paper): the bill and the kitchen order. Printed by
// the browser through the printer's own Windows driver; Chrome started with --kiosk-printing prints without asking.
import { esc, money, settings, personName, SHIFT_METHODS } from './ui.js';
import { lineSum, QTY } from './posMath.js';

function print(html) {
  document.getElementById('slip')?.remove();
  const el = document.createElement('div');
  el.id = 'slip';
  el.className = settings.receipt_width === '58' ? 'w58' : 'w80';
  // No page margins, only while a slip is printed (with a named @page, anything a browser
  // extension adds to the page came out as an empty first sheet).
  el.innerHTML = `<style>@page { margin: 0; }</style>${html}`;
  document.body.append(el);
  document.body.classList.add('printing-slip');
  // Gone as soon as it is printed or the person goes on working: it must never stand in for another page's print.
  const ends = ['afterprint', 'hashchange', 'pointerdown', 'keydown'];
  const done = () => { ends.forEach((e) => window.removeEventListener(e, done, true)); document.body.classList.remove('printing-slip'); el.remove(); };
  ends.forEach((e) => window.addEventListener(e, done, true));
  window.print();
}
const plain = (c) => money(c).replace(/\s\S+$/, '');
const when = (s) => `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)} ${s.slice(11, 16)}`;
const place = (c) => (c.room_number ? `Otaq ${c.room_number}` : c.place || 'Otaqsız satış');
const head = (c, at, by) => `<div class="s-row"><span>${esc(place(c))}</span><span>${c.id ? `№ ${c.id}` : ''}</span></div>
  <div class="s-row"><span>${when(at)}</span><span>${esc(personName(by))}</span></div>`;

export function printBill(c, now, user) {
  const row = (label, v, cls = '') => `<div class="s-row ${cls}"><span>${esc(label)}</span><span>${v}</span></div>`;
  const paid = c.status === 'closed' ? [...Object.entries(SHIFT_METHODS).map(([m, label]) => [label, c.paid?.[m]]), ['Otağa yazılıb', c.paid?.room]].filter(([, v]) => v) : [];
  print(`<div class="s-title">${esc(settings.hotel_name)}</div><div class="s-sub">Restoran</div>
    ${head(c, c.closed_at || now, c.closed_by || user)}
    <hr>
    ${c.lines.filter((l) => l.state !== 'void').map((l) => `<div class="s-item">${esc(l.name)}</div>
      <div class="s-row"><span>${QTY(l.qty)} × ${plain(l.price)}</span><span>${l.state === 'treat' ? 'ikram' : plain(lineSum(l))}</span></div>`).join('')}
    <hr>
    ${c.discount ? row('Cəm', plain(c.gross)) + row(`Endirim${c.discount_pct ? ` ${c.discount_pct}%` : ''}`, `−${plain(c.discount)}`) : ''}
    ${row('YEKUN', money(c.total), 's-total')}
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
