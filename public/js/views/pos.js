// "Restoran": the sales screen. First the places (open bills, rooms with guests, tables), then one bill on the whole
// screen like the hotel's old POS: money and number keys on the left, the bill in the middle, the menu on the right.
// The bill being written lives here (and in this tab's storage), so a redraw or a refresh doesn't lose it.
import { get, post, put, del } from '../api.js';
import { esc, money, toCents, fromCents, can, session, settings, openModal, confirmDialog, handleForm, toast, empty, moneyInput, options,
  fmtShort, timeOf, today, isDate, nowStamp, personName, SHIFT_METHODS } from '../ui.js';
import { icon } from '../icons.js';
import { changed } from '../actions.js';
import { billTotal, lineSum, parseMenu, QTY } from '../posMath.js';
import { printBill, printOrder, printTrial } from '../slip.js';
import { directPrinter, setDirectPrinter, ownPrinter, setOwnPrinter, guessPrinter, RECEIPT, helperPrinters, networkPrinters, LAN_IP, downloadHelper } from '../printer.js';

const CUR = 'pos:cur';
const STATIONS = { kitchen: 'Mətbəx', bar: 'Bar', '': 'Çap olunmur' }; // where a category's orders are printed
let cur = null; // the bill on the screen
let onDuty = ''; // whose shift it is, for the slips
const duty = () => onDuty || session.user?.username || '';
let waiters = []; // people of the staff list whose role is waiter
let ui = { cat: null, line: null, pad: '', q: '' };
let menu = { categories: [], items: [] };
const newUid = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
const cellMoney = (c) => money(c).replace(/\s\S+$/, '');
const place = (c) => (c.room_number ? `Otaq ${c.room_number}` : c.place || 'Otaqsız satış');
const sum = (c) => billTotal(c);
const live = (c) => c.lines.filter((l) => l.state !== 'void');
const unsaved = (c) => !!c?.dirty && (c.rev > 0 || c.lines.length > 0);
const paidOf = (c) => c.pay.cash + c.pay.card + c.pay.transfer;

function keep() {
  try { if (cur) sessionStorage.setItem(CUR, JSON.stringify({ user: session.user?.id, cur })); else sessionStorage.removeItem(CUR); } catch { /* private mode */ }
}
function restore() {
  if (cur) return;
  try { const k = JSON.parse(sessionStorage.getItem(CUR)); if (k?.user === session.user?.id) cur = k.cur; } catch { /* nothing kept */ }
}
const start = (at) => {
  cur = { uid: newUid(), rev: 0, id: null, status: 'open', place: '', stay_id: null, reservation_id: null, room_number: null, guest_name: '', persons: 1, note: '', waiter_id: null, waiter: '',
    discount_pct: 0, discount_sum: 0, lines: [], pay: { cash: 0, card: 0, transfer: 0 }, dirty: false, ...at };
  ui = { cat: null, line: null, pad: '', q: '' };
};
const open = (c) => { start({ ...structuredClone(c), pay: { cash: 0, card: 0, transfer: 0 }, dirty: false }); };

// The keyboard's numbers type on the display: the number pad (with Num Lock off too) and the row above the letters.
window.addEventListener('keydown', (e) => {
  const screen = document.querySelector('.pos-screen');
  if (!screen || !cur || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.modal-backdrop')) return;
  const pad = /^Numpad(\d|Decimal|Enter|Add|Subtract)$/.exec(e.code)?.[1];
  const q = e.target.closest?.('input, textarea, select');
  if (q && (!pad || q.value)) return; // writing in the search box
  const k = pad ? { Decimal: ',', Enter: 'Enter', Add: '+', Subtract: '-' }[pad] || pad : /^[\d.,]$/.test(e.key) ? e.key.replace('.', ',') : e.key;
  if (k === 'Enter' && !ui.pad && !pad) return;
  const b = { Backspace: 'back', Delete: 'C', Escape: 'C', Enter: 'enter', '+': 'more', '-': 'less' }[k] || (/^[\d,]$/.test(k) ? k : '');
  if (!b) return;
  e.preventDefault(); // Enter would press the last product again
  screen.dispatchEvent(new CustomEvent('pad', { detail: b }));
});

// Ctrl+P on the sales screen prints the bill, not the screen.
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'p' || !cur || !document.querySelector('.pos-screen')) return;
  e.preventDefault();
  document.querySelector('.pos-screen [data-do=print]').click();
});

export async function posPage(el, ctx) {
  restore();
  const tab = can('finance') && ['menu', 'report'].includes(ctx.query.tab) ? ctx.query.tab : can('shift') ? 'sale' : 'report';
  if (tab === 'menu') return menuTab(el, ctx);
  if (tab === 'report') return reportTab(el, ctx);
  const [m, checks, shift, orders, d] = await Promise.all([get('/pos/menu'), get('/pos/checks'), get('/shift/current'), get('/orders/new').catch(() => []), get('/orders/desk').catch(() => NO_DESK)]);
  if (!ctx.isCurrent()) return;
  menu = m; desk = d;
  watchDesk(ctx);
  waiters = checks.waiters || [];
  onDuty = shift.open ? shift.shift?.opened_by || '' : '';
  const guests = [...(shift.in_house || []).map((g) => ({ ...g, key: 'stay_id' })), ...(shift.in_house_booked || []).map((g) => ({ ...g, key: 'reservation_id' }))]
    .sort((a, b) => String(a.room_number).localeCompare(String(b.room_number), 'az', { numeric: true }));
  if (cur && !cur.dirty && cur.rev) { // the same bill as the database has it now
    const fresh = checks.open.find((c) => c.uid === cur.uid);
    if (!fresh) cur = null; else if (fresh.rev !== cur.rev) { const { pay } = cur; open(fresh); cur.pay = pay; }
    keep();
  }
  // "+Res" on the shift sheet: straight to that guest's bill. Once: the address is cleaned, so a refresh doesn't ask again.
  const { stay_id, place: name } = ctx.query;
  if (stay_id || name) {
    history.replaceState(null, '', '#/pos');
    const g = guests.find((x) => x.key === 'stay_id' && String(x.id) === stay_id);
    if (unsaved(cur) && !(g && cur.stay_id === g.id)) toast(`Əvvəlcə bu hesabı bitirin: ${place(cur)}`, 'error');
    else if (g && cur?.stay_id === g.id) { /* on the screen already */ } else {
      cur = null; keep();
      places(el, { checks, guests, shift, orders });
      if (g) billFor(g, checks); else if (name) begin({ place: name.slice(0, 40) }); else toast('Bu qonaq artıq oteldə deyil', 'error');
      return;
    }
  }
  if (cur) {
    // On the screen: that is having seen it.
    if (orders.some((o) => o.check_uid === cur.uid)) post('/orders/seen', { check_uid: cur.uid }).then(() => window.dispatchEvent(new Event('orders-seen'))).catch(() => {});
    saleScreen(el, { guests, shift });
  } else places(el, { checks, guests, shift, orders });
}

// ------------------------------------------------------------------ what the waiters ask of the desk (src/orders.js)
const NO_DESK = { requests: [], bills: [], cooking: [] };
let desk = NO_DESK;
let deskTimer; let deskLook = null;
/** Keeps it fresh while this page is open: the list of places is drawn anew, the sales screen only gets its strip. */
function watchDesk(ctx) {
  clearInterval(deskTimer);
  window.removeEventListener('live-change', deskLook);
  deskLook = async () => {
    if (!ctx.isCurrent()) { clearInterval(deskTimer); window.removeEventListener('live-change', deskLook); return; }
    const fresh = await get('/orders/desk').catch(() => null);
    if (!fresh || !ctx.isCurrent() || JSON.stringify(fresh) === JSON.stringify(desk)) return;
    const strip = document.querySelector('[data-strip]');
    if (strip) { desk = fresh; strip.dispatchEvent(new Event('desk')); return; }
    if (document.querySelector('.modal-backdrop') || document.activeElement?.closest?.('[data-pos-places] input')) return;
    desk = fresh; redraw();
  };
  window.addEventListener('live-change', deskLook);
  deskTimer = setInterval(deskLook, 20000);
}
const changeText = (r) => (r.qty ? [r.qty !== r.was_qty && `${QTY(r.was_qty)} → ${QTY(r.qty)}`, r.note !== r.was_note && (r.note ? `qeyd: ${r.note}` : 'qeydsiz')].filter(Boolean).join(', ') : 'ləğv');
const tabs = (on) => (can('finance') ? `<div class="seg" role="tablist">${[['', 'Satış', 'sale', can('shift')], ['?tab=menu', 'Menyu', 'menu', true], ['?tab=report', 'Hesabat', 'report', true]]
  .filter((t) => t[3]).map(([q, label, k]) => `<a href="#/pos${q}" class="${k === on ? 'on' : ''}" role="tab">${label}</a>`).join('')}</div>` : '');
const redraw = () => window.dispatchEvent(new Event('data-changed'));

/** This computer's printers: the helper program, the receipt, kitchen and bar printers, trial slips. */
function printerForm(why = '') {
  const now = { receipt: directPrinter(), kitchen: ownPrinter('kitchen'), bar: ownPrinter('bar') };
  const LABELS = { receipt: 'Çek printeri', kitchen: 'Mətbəx printeri', bar: 'Bar printeri' };
  const named = (n) => (n.startsWith('ip:') ? `Şəbəkə printeri ${n.slice(3)}` : ports[n] ? `${n} (${ports[n]})` : n);
  let ports = {}; // name → the address Windows prints it to
  let found = []; // printers the network search or the person gave: "ip:192.168.1.50"
  let names = [];
  const list = (k, names, on) => `<option value="">seçilməyib</option>${k === 'receipt' ? '' : `<option value="${RECEIPT}" ${on === RECEIPT ? 'selected' : ''}>ayrıca printer yoxdur, çek printerindən çıxsın</option>`}${options(Object.fromEntries(names.map((n) => [n, named(n)])), on)}`;
  openModal({ title: 'Printerlər', icon: 'printer', subtitle: now.receipt ? `Bu kompüterdə çek birbaşa "${now.receipt}" printerinə gedir` : 'Bu kompüterdə çek Chrome-un çap pəncərəsi ilə çıxır',
    body: `<form class="form">${why ? `<div class="alert warn">${icon('alert')}<div><strong>Sifariş çap olunmadı</strong><div>${esc(why)}</div></div></div>` : ''}<p>1. Çap köməkçisini yükləyin və açın. Bu kompüterdə bir dəfə etmək kifayətdir: pəncərəsiz işləyir və Windows ilə özü açılır.</p>
      <div class="btn-row"><button type="button" class="btn" data-helper>${icon('download')} Köməkçini yüklə</button></div>
      <p>2. Printerləri seçin. Chrome icazə soruşsa, icazə verin.</p>
      <div class="btn-row"><button type="button" class="btn" data-list>Printerləri göstər</button><button type="button" class="btn" data-net>Şəbəkədə axtar</button></div>
      <p class="hint" data-say role="status" hidden></p>
      ${Object.entries(LABELS).map(([k, l]) => `<label class="field"><span>${l}</span><select name="${k}">${list(k, now[k] && now[k] !== RECEIPT ? [now[k]] : [], now[k])}</select></label>`).join('')}
      <details><summary>Printer siyahıda yoxdur, IP ünvanını bilirəm</summary><div class="pos-table"><input data-ip inputmode="decimal" maxlength="15" placeholder="məs. 192.168.1.50" aria-label="Printerin IP ünvanı"><button type="button" class="btn" data-addip>Əlavə et</button></div></details>
      <div class="form-error" hidden></div>
      <footer class="modal-foot">${now.receipt ? '<button type="button" class="btn" data-off>Birbaşa çapı söndür</button>' : ''}<button type="submit" class="btn primary">Yadda saxla və sınaq çap et</button></footer></form>`,
    onMount(m, close) {
      const f = m.querySelector('form');
      m.querySelector('[data-helper]').addEventListener('click', () => downloadHelper().catch((e) => toast(e.message, 'error')));
      m.querySelector('[data-off]')?.addEventListener('click', () => { setDirectPrinter(''); setOwnPrinter('kitchen', ''); setOwnPrinter('bar', ''); close(); toast('Çek yenə Chrome-un pəncərəsi ilə çap olunacaq'); });
      const say = (text, bad) => { const p = m.querySelector('[data-say]'); p.hidden = !text; p.textContent = text; p.classList.toggle('neg', !!bad); };
      const fill = () => {
        const all = [...new Set([...names, ...found, ...Object.values(now).filter((n) => n.startsWith('ip:'))])];
        for (const k of Object.keys(LABELS)) {
          const on = f[k].value || guessPrinter(k, names) || (k === 'receipt' ? names[0] : '');
          f[k].innerHTML = list(k, on && on !== RECEIPT && !all.includes(on) ? [...all, on] : all, on);
        }
      };
      // Waits for the helper with the button off; what it says stays in the window, not in a passing note.
      const ask = (sel, wait, fn) => m.querySelector(sel).addEventListener('click', async (e) => {
        const b = e.currentTarget; b.disabled = true; say(wait);
        try { say(...[await fn()].flat()); } catch (x) { say(x.message, true); } finally { b.disabled = false; }
      });
      ask('[data-list]', 'Yoxlanılır…', async () => {
        let v;
        ({ printers: names, ports, v } = await helperPrinters()); fill();
        if (!v) return ['Köməkçinin yeni versiyası pəncərəsiz işləyir. "Köməkçini yüklə" basıb faylı bir dəfə açın.', true];
        return guessPrinter('kitchen', names) || now.kitchen ? 'Siyahı hazırdır, seçib yadda saxlayın.' : ['Bu kompüterin Windows-unda METBEX adlı printer yoxdur. "Şəbəkədə axtar" basın.', true];
      });
      ask('[data-net]', 'Şəbəkə yoxlanılır, bir neçə saniyə çəkir…', async () => {
        found = [...new Set([...found, ...(await networkPrinters()).map((ip) => `ip:${ip}`)])]; fill();
        return found.length ? `Tapıldı: ${found.map((x) => x.slice(3)).join(', ')}. Mətbəx printeri üçün birini seçib sınaq çap edin.` : ['Şəbəkədə printer tapılmadı. Ola bilsin mətbəx printeri başqa kompüterə kabellə qoşulub.', true];
      });
      const addIp = () => {
        const v = m.querySelector('[data-ip]').value.trim().replace(/,/g, '.');
        if (!LAN_IP.test(v)) { say('IP ünvanı düzgün deyil. Məsələn: 192.168.1.50', true); return; }
        found = [...new Set([...found, `ip:${v}`])]; fill(); f.kitchen.value = `ip:${v}`;
        say(`${v} mətbəx printeri kimi seçildi. Yadda saxlayıb sınaq çap edin.`);
      };
      m.querySelector('[data-addip]').addEventListener('click', addIp);
      m.querySelector('[data-ip]').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addIp(); } });
      handleForm(f, async (v) => {
        if (!v.receipt && !Object.values(v).includes(RECEIPT)) throw new Error('Əvvəlcə "Printerləri göstər" basıb çek printerini seçin');
        // One that doesn't answer doesn't keep the others from being saved.
        const bad = [];
        for (const k of Object.keys(LABELS)) {
          if (v[k] && v[k] !== RECEIPT) try { await printTrial(v[k], LABELS[k]); } catch (e) { bad.push(`${LABELS[k]}: ${e.message}`); continue; }
          if (k === 'receipt') setDirectPrinter(v[k]); else setOwnPrinter(k, v[k]);
        }
        if (bad.length) throw new Error(bad.join(' '));
        close(); toast('Yadda saxlanıldı. Seçilən hər printerdən sınaq çeki çıxmalıdır');
      });
    } });
}

async function begin(at) {
  const w = await askWaiter();
  if (w) { start({ ...at, ...w }); keep(); redraw(); }
}
/** A guest's bill: the open one goes on, otherwise a new one. */
function billFor(g, checks) {
  const c = checks.open.find((x) => x[g.key] === g.id);
  if (c) { open(c); keep(); redraw(); } else begin({ [g.key]: g.id, room_number: g.room_number, guest_name: g.guest_name, persons: g.persons || 1 });
}

// ------------------------------------------------------------------ the places
/** What a waiter has just sent from the phone (views/order.js): stays on top until somebody has seen it. */
const newOrders = (orders) => (orders.length ? `<section class="card new-orders">
  <header class="card-head"><h2>${icon('bell')} Yeni sifarişlər</h2><span class="count">${orders.length}</span></header>
  <ul class="list">${orders.map((o) => `<li><span class="room-chip st-arriving">${esc(o.place)}</span>
    <div class="grow"><div class="name">${o.lines.filter((l) => l.state !== 'void').map((l) => `${QTY(l.qty)} × ${esc(l.name)}${l.note ? ` <em>(${esc(l.note)})</em>` : ''}`).join(', ')}</div>
      <div class="meta">${timeOf(o.at)} · ${esc(o.waiter)}${o.note ? ` · ${esc(o.note)}` : ''}</div></div>
    <button type="button" class="btn small primary" data-seen="${esc(o.uid)}">Qəbul et</button><button type="button" class="btn small" data-see="${esc(o.check_uid)}">Hesabı aç</button></li>`).join('')}</ul></section>` : '');

const deskCards = () => `${desk.requests.length || desk.bills.length ? `<section class="card new-orders">
  <header class="card-head"><h2>${icon('users')} Ofisiant sorğuları</h2><span class="count">${desk.requests.length + desk.bills.length}</span></header>
  <ul class="list">${desk.bills.map((b) => `<li><span class="room-chip st-occupied">${esc(b.place)}</span><div class="grow"><div class="name">Hesab istəyir · ${money(b.total)}</div><div class="meta">${timeOf(b.at)} · ${esc(b.by)}</div></div>
    <button type="button" class="btn small primary" data-billprint="${esc(b.check_uid)}">${icon('printer')} Hesabı çap et</button><button type="button" class="btn small" data-see="${esc(b.check_uid)}">Hesabı aç</button></li>`).join('')}
  ${desk.requests.map((r) => `<li><span class="room-chip st-past">${esc(r.place)}</span><div class="grow"><div class="name">${esc(r.name)}: ${esc(changeText(r))}</div><div class="meta">${timeOf(r.at)} · ${esc(r.waiter)}${r.sent ? ' · mətbəxə verilib' : ''}</div></div>
    <button type="button" class="btn small primary" data-yes="${r.id}">Qəbul et</button><button type="button" class="btn small" data-no="${r.id}">Rədd et</button></li>`).join('')}</ul></section>` : ''}
${desk.cooking.length ? `<section class="card"><header class="card-head"><h2>${icon('clock')} Hazırlanır</h2><span class="count">${desk.cooking.length}</span></header>
  <ul class="list">${desk.cooking.map((o) => `<li><span class="room-chip st-past">${esc(o.place)}</span><div class="grow"><div class="name">${billNames(o.lines)}</div>
    <div class="meta">${timeOf(o.at)} · ${esc(o.waiter)} · ${o.status === 'printed' ? 'çap olunub' : 'hələ çap olunmayıb'}</div></div><button type="button" class="btn small" data-ready="${esc(o.uid)}">${icon('check')} Hazırdır</button></li>`).join('')}</ul></section>` : ''}`;
const billNames = (lines) => lines.filter((l) => l.state !== 'void').map((l) => `${QTY(l.qty)} × ${esc(l.name)}${l.note ? ` <em>(${esc(l.note)})</em>` : ''}`).join(', ');
const billGiven = (uid) => post('/orders/bill', { check_uid: uid, given: true }).catch(() => {});

function places(el, { checks, guests, shift, orders = [] }) {
  const ready = shift.open && shift.mine !== false;
  const paidText = (c) => (c.unpaid ? 'ödənməz' : [...Object.entries(SHIFT_METHODS).map(([m, l]) => c.paid[m] && `${l} ${money(c.paid[m])}`), c.paid.room && `otağa ${money(c.paid.room)}`].filter(Boolean).join(' · '));
  el.innerHTML = `
    <div class="page" data-pos-places>
      <header class="page-head"><div><h1>Restoran</h1></div><div class="btn-row"><button type="button" class="btn small" data-printer>${icon('printer')} Printerlər</button>${tabs('sale')}</div></header>
      ${ready ? '' : `<div class="alert warn">${icon('alert')}<div><strong>Növbə sizdə açıq deyil</strong><div>Sifariş yazmaq olar, pul almaq üçün əvvəlcə <a href="#/shift">növbəni açın</a>.</div></div></div>`}
      ${menu.items.length ? '' : `<div class="alert warn">${icon('info')}<div><strong>Menyu boşdur</strong><div>${can('finance') ? 'Məhsulları <a href="#/pos?tab=menu">Menyu</a> bölməsində yazın.' : 'Məhsulları menecer "Menyu" bölməsində yazmalıdır.'}</div></div></div>`}
      ${newOrders(orders)}${deskCards()}
      <section class="card">
        <header class="card-head"><h2>${icon('plus')} Yeni hesab</h2></header>
        <div class="pos-places">
          <button type="button" class="pos-place walk" data-walk><strong>${icon('utensils')} Otaqsız satış</strong><span>indi ödəyir</span></button>
          ${guests.map((g, i) => `<button type="button" class="pos-place" data-guest="${i}"><strong>${esc(g.room_number)}</strong><span>${esc(g.guest_name)}</span></button>`).join('')}
        </div>
        <form class="pos-table" data-table><input name="place" maxlength="40" placeholder="Masa və ya ad, məs. Masa 3" aria-label="Masa"><button class="btn">${icon('plus')} Hesab aç</button></form>
      </section>
      <section class="card">
        <header class="card-head"><h2>${icon('receipt')} Açıq hesablar</h2><span class="count">${checks.open.length}</span></header>
        ${checks.open.length ? `<div class="pos-places">${checks.open.map((c) => `<button type="button" class="pos-place open ${c.bill_state || ''}" data-open="${esc(c.uid)}">
          <strong>${esc(place(c))}</strong><span>${esc(c.guest_name || '')}${c.guest_name ? ' · ' : ''}${timeOf(c.opened_at)}${c.waiter ? ` · ${esc(c.waiter)}` : ''}${c.pending ? ' · gözləyir' : ''}</span>${c.bill_state === 'asked' ? '<em>hesab istəyir</em>' : ''}<b>${money(sum(c).total)}</b></button>`).join('')}</div>` : empty('Açıq hesab yoxdur')}
      </section>
      <section class="card">
        <header class="card-head"><h2>${icon('check')} Bu növbədə bağlananlar</h2><span class="count">${checks.closed_count ?? checks.closed.length}</span></header>
        ${checks.closed.length ? `<div class="table-wrap"><table class="table compact" data-page><thead><tr><th>№</th><th>Vaxt</th><th>Yer</th><th>Nə</th><th>Ödəniş</th><th class="num">Məbləğ</th><th></th></tr></thead>
          <tbody>${checks.closed.map((c) => `<tr><td>${c.id ?? '—'}</td><td>${timeOf(c.closed_at)}</td><td class="nowrap">${esc(place(c))}</td>
            <td>${live(c).map((l) => `${l.qty === 100 ? '' : `${QTY(l.qty)} × `}${esc(l.name)}`).join(', ')}</td><td>${paidText(c)}</td><td class="num strong">${money(sum(c).total)}</td>
            <td class="actions"><button class="btn small ghost" data-print="${esc(c.uid)}">${icon('printer')} Hesab</button>
              ${ready && !c.pending ? `<button class="btn small ghost" data-reopen="${esc(c.uid)}">Geri aç</button>` : ''}</td></tr>`).join('')}</tbody></table></div>${checks.closed_count > checks.closed.length ? '<div class="btn-row"><button type="button" class="btn small" data-older>Əvvəlkiləri də göstər</button></div>' : ''}` : empty('Hələ satış yoxdur')}
      </section>
    </div>`;
  const go = () => { keep(); redraw(); };
  el.querySelectorAll('[data-seen]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await post('/orders/seen', { uid: b.dataset.seen }); redraw(); } catch (e) { b.disabled = false; toast(e.message, 'error'); }
  }));
  el.querySelectorAll('[data-see]').forEach((b) => b.addEventListener('click', () => { const c = checks.open.find((x) => x.uid === b.dataset.see); if (c) { open(c); go(); } else redraw(); }));
  // One click each; what fails says why and the list is read again.
  const act = (attr, fn) => el.querySelectorAll(`[data-${attr}]`).forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await fn(b.dataset[attr]); } catch (e) { toast(e.message, 'error'); }
    redraw();
  }));
  act('no', (id) => post(`/orders/requests/${id}`, { accept: false }));
  act('ready', (uid) => post(`/orders/${uid}/ready`));
  act('yes', async (id) => {
    const r = desk.requests.find((x) => String(x.id) === id);
    await post(`/orders/requests/${id}`, { accept: true });
    if (!r?.sent) return;
    const c = (await get('/pos/checks')).open.find((x) => x.uid === r.check_uid);
    if (c) { open(c); keep(); toast('Dəyişdirildi. Mətbəxə çek getsin deyə "Mətbəx / Bar" basın'); }
  });
  act('billprint', async (uid) => {
    const c = checks.open.find((x) => x.uid === uid);
    if (c) { await printBill({ ...c, ...sum(c), closed_by: '' }, nowStamp(), duty()); await billGiven(uid); }
  });
  el.querySelector('[data-older]')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const more = await get(`/pos/closed?before=${Math.min(...checks.closed.filter((c) => c.id).map((c) => c.id))}`);
      places(el, { checks: { ...checks, closed: [...checks.closed, ...more], closed_count: more.length < 100 ? 0 : checks.closed_count }, guests, shift, orders });
    } catch (x) { toast(x.message, 'error'); }
  });
  el.querySelector('[data-printer]').addEventListener('click', () => printerForm());
  el.querySelector('[data-walk]').addEventListener('click', () => begin({}));
  el.querySelectorAll('[data-guest]').forEach((b) => b.addEventListener('click', () => {
    const g = guests[b.dataset.guest];
    billFor(g, checks);
  }));
  el.querySelector('[data-table]').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = e.target.place.value.trim();
    if (!v) { e.target.place.focus(); return; }
    const c = checks.open.find((x) => !x.room_number && x.place.toLocaleLowerCase('az') === v.toLocaleLowerCase('az'));
    if (c) { open(c); go(); } else begin({ place: v });
  });
  el.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => { open(checks.open.find((c) => c.uid === b.dataset.open)); go(); }));
  el.querySelectorAll('[data-print]').forEach((b) => b.addEventListener('click', () => { const c = checks.closed.find((x) => x.uid === b.dataset.print); printBill({ ...c, ...sum(c), closed_by: '' }, nowStamp(), duty()); }));
  el.querySelectorAll('[data-reopen]').forEach((b) => b.addEventListener('click', async () => {
    const c = checks.closed.find((x) => x.uid === b.dataset.reopen);
    if (!(await confirmDialog(`${c.id} nömrəli hesab (${place(c)}, ${money(sum(c).total)}) geri açılsın? Yazılmış ödənişi ləğv olunacaq, hesabı yenidən bağlamaq lazımdır.`, { title: 'Hesabı geri aç', ok: 'Geri aç', icon: 'receipt', tone: 'warn' }))) return;
    try { open(await post(`/pos/checks/${c.uid}/reopen`)); go(); } catch (e) { toast(e.message, 'error'); }
  }));
}

// ------------------------------------------------------------------ one bill
/** Sends the bill as it is on the screen. more: { close } or { cancel }. Returns the saved bill. */
async function save(more = {}) {
  const lines = cur.lines.map(({ uid, item_id, name, category, price, qty, note, state, reason, sent, sent_qty }) => ({ uid, item_id, name, category, price, qty, note, state, reason, sent, sent_qty: sent_qty || 0 }));
  const body = { uid: cur.uid, rev: cur.rev, place: cur.place, stay_id: cur.stay_id, reservation_id: cur.reservation_id, persons: cur.persons, note: cur.note,
    discount_pct: cur.discount_pct, discount_sum: cur.discount_sum, waiter_id: cur.waiter_id || null, waiter: cur.waiter || '', lines, label: place(cur), ...more };
  try {
    const r = await post('/pos/checks', body);
    if (r.queued) return { ...cur, rev: cur.rev + 1, lines: cur.lines.map((l) => ({ ...l, at: l.at || nowStamp() })), ...sum(cur) };
    return r;
  } catch (e) {
    if (e.code === 'check_changed' || e.code === 'check_closed') {
      // Somebody else saved it meanwhile: their bill, with what was added here since.
      const fresh = (await get('/pos/checks').catch(() => null))?.open.find((c) => c.uid === cur.uid);
      const added = cur.lines.filter((l) => !l.at);
      if (fresh) { open(fresh); cur.lines.push(...added); cur.dirty = added.length > 0; keep(); redraw(); }
      throw new Error(fresh ? 'Bu hesab başqa kompüterdə dəyişdirilib. Yenilənmiş hesaba baxıb davam edin.' : 'Bu hesab artıq bağlanıb.');
    }
    throw e;
  }
}

/** Whose table it is: { waiter_id, waiter }, or null when the window was closed. One waiter (or none) isn't asked about. */
function askWaiter(change) {
  if (!change && waiters.length < 2) return { waiter_id: waiters[0]?.id ?? null, waiter: waiters[0]?.name ?? '' };
  return new Promise((resolve) => {
    let out = null;
    openModal({ title: change ? 'Ofisiantı dəyiş' : 'Ofisiant kimdir?', icon: 'user', subtitle: 'Adı çekdə yazılacaq',
      body: `<div class="pos-places">${[...waiters, { id: '', name: 'Ofisiantsız' }].map((w) => `<button type="button" class="pos-place ${change && (cur.waiter_id || '') === w.id ? 'walk' : ''}" data-w="${w.id}"><strong>${esc(w.name)}</strong></button>`).join('')}</div>`,
      onMount(m, close) {
        m.querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', () => {
          const w = waiters.find((x) => String(x.id) === b.dataset.w);
          out = { waiter_id: w?.id ?? null, waiter: w?.name ?? '' }; close();
        }));
      },
      onClose: () => resolve(out) });
  });
}

function askReason(title, question, chips) {
  return new Promise((resolve) => {
    let out = null;
    openModal({ title, icon: 'info', tone: 'warn',
      body: `<form class="form"><p class="hint">${esc(question)}</p><div class="hour-chips">${chips.map((c) => `<button type="button" class="hchip" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
        <label class="field"><span>Səbəb *</span><input name="reason" maxlength="120" required></label><div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Təsdiq et</button></footer></form>`,
      onMount(m, close) {
        const f = m.querySelector('form');
        m.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => { f.reason.value = b.dataset.c; f.requestSubmit(); }));
        handleForm(f, (v) => { out = v.reason.trim(); close(); });
      },
      onClose: () => resolve(out) });
  });
}

function saleScreen(el, { guests }) {
  el.innerHTML = `
    <div class="pos-screen" data-side="${live(cur).length ? 'bill' : 'menu'}">
      <nav class="seg pos-sides" aria-label="Hesabın bölmələri"><button type="button" data-side-to="bill">Hesab <b data-side-sum></b></button><button type="button" data-side-to="menu">Menyu</button><button type="button" data-side-to="pay">Ödəniş</button></nav>
      <aside class="pos-pay">
        <div class="pos-display" data-display></div>
        <div class="pos-keys">${['7', '8', '9', '4', '5', '6', '1', '2', '3', '0', ',', 'C'].map((k) => `<button type="button" data-key="${k}">${k}</button>`).join('')}
          ${[50, 150, 200].map((q) => `<button type="button" class="q" data-qty="${q}" title="Miqdar">${QTY(q)}</button>`).join('')}</div>
        <div class="pos-two"><button type="button" class="btn" data-do="qty">Miqdar</button><button type="button" class="btn" data-do="price">Qiymət</button></div>
        <h4>Endirim</h4>
        <div class="pos-keys four">${[5, 10, 25, 50].map((p) => `<button type="button" data-pct="${p}">${p}%</button>`).join('')}</div>
        <button type="button" class="btn small" data-do="discount">Yazılan məbləğ qədər</button>
        <h4>Ödəniş</h4>
        <button type="button" class="btn pos-m" data-pay="cash">${icon('cash')} Nağd</button>
        <button type="button" class="btn pos-m" data-pay="card">${icon('card')} POS terminal</button>
        <button type="button" class="btn pos-m" data-pay="transfer">${icon('phone')} Köçürmə</button>
      </aside>
      <section class="pos-bill">
        <header><div><h1 data-place></h1><p class="muted" data-sub></p></div><div class="btn-row"><button type="button" class="btn" data-do="waiter" title="Ofisiantı dəyiş">${icon('user')} <span data-waiter></span></button><button type="button" class="btn" data-do="leave">${icon('back')} Çıxış</button></div></header>
        <div class="desk-strip" data-strip></div>
        <div class="pos-lines" data-lines></div>
        <div class="pos-sums" data-sums></div>
        <div class="pos-acts">
          <button type="button" class="btn small" data-do="note">Qeyd</button><button type="button" class="btn small" data-do="treat">İkram</button>
          <button type="button" class="btn small" data-do="remove">Sil</button><button type="button" class="btn small" data-do="split">Hesabı ayır</button>
          <button type="button" class="btn small" data-do="move">Yeri dəyiş</button><button type="button" class="btn small" data-do="kitchen">${icon('printer')} Mətbəx / Bar</button>
          <button type="button" class="btn small" data-do="print">${icon('printer')} Hesab</button><button type="button" class="btn small" data-do="unpaid">Ödənməz</button>
          <button type="button" class="btn small danger-ghost" data-do="cancel">Ləğv et</button>
        </div>
        <footer><button type="button" class="btn" data-do="save">Sifarişi yaz</button><button type="button" class="btn" data-do="room">Otağa yaz</button><button type="button" class="btn primary" data-do="close">Hesabı bağla</button></footer>
      </section>
      <section class="pos-menu">
        <input type="search" data-q placeholder="Məhsul axtar" aria-label="Məhsul axtar">
        <div class="pos-cats" data-cats></div>
        <div class="pos-items" data-items></div>
      </section>
    </div>`;
  const $ = (s) => el.querySelector(s);
  // On a phone the three parts are shown one at a time (styles.css); a computer has them side by side.
  const side = (to) => { $('.pos-screen').dataset.side = to; el.querySelectorAll('[data-side-to]').forEach((b) => b.classList.toggle('on', b.dataset.sideTo === to)); };
  $('.pos-sides').addEventListener('click', (e) => { const b = e.target.closest('[data-side-to]'); if (b) { side(b.dataset.sideTo); window.scrollTo(0, 0); } });
  side($('.pos-screen').dataset.side);
  const line = () => cur.lines.find((l) => l.uid === ui.line && l.state !== 'void') || null;
  const need = () => { const l = line(); if (!l) toast('Əvvəlcə hesabdan bir sətir seçin', 'error'); return l; };
  const typed = () => { const v = ui.pad; ui.pad = ''; return v; };
  const edited = () => { cur.dirty = true; cur.pay = { cash: 0, card: 0, transfer: 0 }; draw(); };
  const inRoom = () => cur.stay_id || cur.reservation_id;

  // This bill's own requests are answered here; of the other places only who is waiting is said.
  function drawStrip() {
    if (!cur) return;
    const mine = desk.requests.filter((r) => r.check_uid === cur.uid);
    const others = [...new Set([...desk.bills, ...desk.requests].filter((x) => x.check_uid !== cur.uid).map((x) => x.place))];
    $('[data-strip]').innerHTML = `${desk.bills.some((b) => b.check_uid === cur.uid) ? '<div><em>Ofisiant hesab istəyir</em></div>' : ''}
      ${mine.map((r) => `<div><span class="grow"><strong>${esc(r.name)}</strong>: ${esc(changeText(r))}</span><button type="button" class="btn small primary" data-ans="${r.id}" data-ok="1">Qəbul et</button><button type="button" class="btn small" data-ans="${r.id}">Rədd et</button></div>`).join('')}
      ${others.length ? `<div class="muted">Ofisiant gözləyir: ${esc(others.join(', '))}</div>` : ''}`.trim();
  }
  $('[data-strip]').addEventListener('desk', drawStrip);
  async function answer(id, accept) {
    if (accept && cur.dirty) { const c = await save(); open(c); keep(); }
    try { await post(`/orders/requests/${id}`, { accept }); } finally {
      desk = await get('/orders/desk').catch(() => desk);
      const fresh = accept && (await get('/pos/checks')).open.find((c) => c.uid === cur.uid);
      if (accept) { if (fresh) open(fresh); else cur = null; }
      keep();
      if (cur) { drawStrip(); draw(); } else redraw();
    }
    if (accept && cur && toTell().some((x) => x.where)) toast('Dəyişdirildi. Mətbəxə çek getsin deyə "Mətbəx / Bar" basın');
  }

  function draw() {
    if (!cur) return;
    const t = sum(cur);
    const left = t.total - paidOf(cur);
    $('[data-display]').textContent = ui.pad || '0';
    $('[data-place]').textContent = place(cur);
    $('[data-side-sum]').textContent = t.total ? money(t.total) : '';
    $('[data-sub]').textContent = [cur.guest_name, cur.id && `№ ${cur.id}`, cur.note].filter(Boolean).join(' · ');
    $('[data-do=waiter]').hidden = !waiters.length && !cur.waiter;
    $('[data-waiter]').textContent = cur.waiter || 'Ofisiant';
    // What was taken off isn't shown here; the report has it.
    $('[data-lines]').innerHTML = live(cur).length ? live(cur).map((l) => `
      <div class="pos-row"><button type="button" class="pos-line ${l.uid === ui.line ? 'on' : ''} ${l.state}" data-line="${esc(l.uid)}">
        <span class="q">${QTY(l.qty)}</span><span class="n">${esc(l.name)}${l.sent ? ` <i title="Mətbəxə və ya bara verilib">${icon('check')}</i>` : ''}
          ${l.note || l.state !== 'ok' ? `<em>${esc([l.state === 'treat' && 'ikram', l.reason, l.note].filter(Boolean).join(' · '))}</em>` : ''}</span>
        <span class="p">${l.state === 'ok' ? cellMoney(lineSum(l)) : '—'}</span></button>
          <button type="button" class="pos-less" data-less="${esc(l.uid)}" title="Birini azalt" aria-label="${esc(l.name)}: birini azalt">${icon('minus')}</button></div>`).join('') : '<p class="muted pos-hint">Sağdan məhsul seçin. Əvvəl rəqəm yığsanız, o qədər əlavə olunar.</p>';
    const row = (label, v, cls = '', x = '') => `<div class="${cls}"><span>${label}</span><span>${v}${x}</span></div>`;
    $('[data-sums]').innerHTML = `${t.discount ? row('Cəm', money(t.gross)) + row(`Endirim${cur.discount_pct ? ` ${cur.discount_pct}%` : ''}`, `−${money(t.discount)}`, 'neg') : ''}
      ${row('Yekun', money(t.total), 'total')}
      ${Object.entries(SHIFT_METHODS).filter(([m]) => cur.pay[m]).map(([m, l]) => row(l, money(cur.pay[m]), '', `<button type="button" class="icon-btn" data-unpay="${m}" title="Sil" aria-label="${l}: sil">${icon('close')}</button>`)).join('')}
      ${paidOf(cur) ? (left >= 0 ? row('Qalır', money(left), left ? 'neg' : 'pos') : row('Qaytarılacaq pul', money(-left), 'pos strong')) : ''}`;
    el.querySelectorAll('[data-pct]').forEach((b) => b.classList.toggle('on', Number(b.dataset.pct) === cur.discount_pct));
    $('[data-do=room]').hidden = !inRoom();
    $('[data-do=save]').disabled = !cur.dirty;
    $('[data-do=kitchen]').classList.toggle('ready', cur.rev > 0 && toTell().some((x) => x.where)); // something the kitchen doesn't know yet
    $('[data-do=close]').classList.toggle('ready', live(cur).length > 0 && left <= 0);
    $('[data-cats]').innerHTML = menu.categories.map((c) => `<button type="button" class="${c.id === ui.cat && !ui.q ? 'on' : ''}" data-cat="${c.id}">${esc(c.name)}</button>`).join('');
    const fold = (s) => s.toLocaleLowerCase('az');
    const list = menu.items.filter((i) => i.active && (ui.q ? fold(i.name).includes(fold(ui.q)) : i.category_id === ui.cat));
    $('[data-items]').innerHTML = list.length ? list.map((i) => `<button type="button" data-item="${i.id}"><span>${esc(i.name)}</span><b>${asks(i) ? 'qiymət yazılır' : cellMoney(i.price)}</b></button>`).join('')
      : `<p class="muted pos-hint">${ui.q ? 'Belə məhsul yoxdur' : ui.cat ? 'Bu kateqoriyada məhsul yoxdur' : 'Kateqoriya seçin'}</p>`;
    keep();
  }

  /** Reception's discount has a limit (Ayarlar); the server checks it too. */
  function discount(pct, s) {
    const max = can('finance') ? 100 : Number(settings.desk_discount_max ?? 50);
    const t = billTotal({ ...cur, discount_pct: pct, discount_sum: s });
    if (t.discount > Math.ceil((t.gross * max) / 100)) { toast(`Resepşn ən çox ${max}% endirim edə bilər. Artığını rəhbər yazmalıdır`, 'error'); draw(); return; }
    cur.discount_pct = pct; cur.discount_sum = s; edited();
  }

  function qtyTyped(v) {
    const q = Math.round(Number(v.replace(',', '.')) * 100);
    if (!(q > 0 && q <= 100000)) { toast('Miqdarı düzgün yazın, məs. 2 və ya 1,5', 'error'); return 0; }
    return q;
  }
  async function setQty(l, q) { l.qty = q; edited(); }
  /** One less of it; the last one goes off the bill, as "Sil" does. */
  async function less(l) { ui.line = l.uid; if (l.qty > 100) await setQty(l, l.qty - 100); else await actions.remove(); }
  const asks = (i) => i.open_price && !i.price; // a product with a price is sold at it; "Qiymət" can still change an open one
  function add(i) {
    const v = typed();
    let q = 100; let price = i.price;
    if (v && asks(i)) price = toCents(v); else if (v) { q = qtyTyped(v); if (!q) return draw(); }
    if (asks(i) && !v) { toast(`${i.name}: əvvəlcə qiyməti rəqəmlərlə yığın, sonra məhsula basın`, 'error'); return; }
    const c = menu.categories.find((x) => x.id === i.category_id);
    const same = cur.lines.find((l) => !l.at && l.item_id === i.id && l.state === 'ok' && !l.note && !l.sent && l.price === price);
    if (same) { same.qty += q; ui.line = same.uid; } else {
      const l = { uid: newUid(), item_id: i.id, name: i.name, category: c?.name || '', price, qty: q, note: '', state: 'ok', reason: '', sent: 0, sent_qty: 0 };
      cur.lines.push(l); ui.line = l.uid;
    }
    edited();
    const box = $('[data-lines]'); box.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }
  const done = (text) => { cur = null; keep(); toast(text); redraw(); };
  const asClose = (extra = {}) => { const { total } = sum(cur); return { total, cash: Math.min(cur.pay.cash, total - cur.pay.card - cur.pay.transfer), pos: cur.pay.card, transfer: cur.pay.transfer, ...extra }; };
  async function finish(extra) {
    const c = await save({ close: asClose(extra) });
    const left = -(sum(cur).total - paidOf(cur));
    done(`Hesab bağlandı: ${money(sum(c).total)}${left > 0 && !extra ? ` · qaytarın ${money(left)}` : ''}`);
  }

  /** What the kitchen and the bar don't know yet: more of a line, or less (then the slip says LƏĞV). */
  function toTell() {
    return cur.lines.map((l) => {
      const i = menu.items.find((x) => x.id === l.item_id);
      const where = i?.station ?? (menu.categories.find((c) => (i ? c.id === i.category_id : c.name === l.category)) || {}).station ?? 'kitchen';
      return { l, where, more: (l.state === 'void' ? 0 : l.qty) - (l.sent_qty || 0) };
    }).filter((x) => x.more);
  }
  /** Prints it, a slip for each place, also when both come out of one printer: the cook gets one paper, the bar the other. given: the lines that came out; a printer that failed keeps its own for later. */
  async function tell(told) {
    const jobs = new Map(); // place → its slip. The browser's print window opens once: there both are on one paper.
    const missing = [];
    for (const where of new Set(told.map((x) => x.where).filter(Boolean))) {
      if (ownPrinter(where)) continue;
      // Not chosen on this computer yet: the one Windows calls METBEX or BAR is it. Never the receipt printer in silence.
      const found = guessPrinter(where, (await helperPrinters().catch(() => ({ printers: [] }))).printers);
      if (found) { setOwnPrinter(where, found); toast(`${STATIONS[where]} printeri seçildi: ${found}`); } else missing.push(where);
    }
    for (const { l, where, more } of told) {
      if (!where || missing.includes(where)) continue;
      const own = ownPrinter(where); const p = own === RECEIPT ? directPrinter() : own;
      const key = p && where;
      if (!jobs.has(key)) jobs.set(key, { printer: p, names: new Set(), lines: [] });
      const j = jobs.get(key); j.names.add(STATIONS[where].toLocaleUpperCase('az')); j.lines.push({ ...structuredClone(l), qty: Math.abs(more), cancel: more < 0 });
    }
    const out = { given: new Set(), names: [], bad: [], direct: !jobs.has('') };
    for (const j of jobs.values()) {
      const name = [...j.names].join(' + '); const { printer } = j;
      const shared = !printer || printer === directPrinter() || ownPrinter('kitchen') === ownPrinter('bar');
      try { await printOrder(cur, shared ? name : '', j.lines, nowStamp(), duty(), printer); j.lines.forEach((l) => out.given.add(l.uid)); out.names.push(name); } catch (e) { out.bad.push(`${name}: ${e.message}`); }
    }
    if (missing.length) {
      const names = missing.map((w) => STATIONS[w]).join(', ');
      out.bad.push(`${names}: bu kompüterdə printer seçilməyib`);
      printerForm(`${names} üçün bu kompüterdə printer seçilməyib. Seçib yadda saxlayın, sonra yenidən "Mətbəx / Bar" basın.`);
    }
    return out;
  }

  /** The bill is gone, but the kitchen may be cooking it already. */
  async function callOff() {
    const stop = cur.lines.filter((l) => l.sent_qty).map((l) => ({ ...l, state: 'void' }));
    if (!stop.length) return;
    cur.lines = stop;
    const { bad } = await tell(toTell());
    if (bad.length) toast(`${bad.join('. ')}. Mətbəxə özünüz deyin: sifariş ləğv olunub.`, 'error');
  }
  /** A saved bill with nothing left on it goes. False: this person may not (no shift open), so it stays. */
  async function dropEmpty() {
    // What was taken off here comes back marked, so that the kitchen can be told.
    if (cur.dirty) { const c = await save(); open(c); }
    const gone = await save({ cancel: 'məhsulların hamısı silindi' }).catch((e) => { if (e.code !== 'no_shift' && e.code !== 'not_on_duty') throw e; return null; });
    if (!gone) return false;
    await callOff();
    done('Hesabda məhsul qalmadı, hesab ləğv edildi');
    return true;
  }

  const actions = {
    qty() { const l = need(); if (!l) return; const v = typed(); if (!v) { toast('Əvvəlcə miqdarı rəqəmlərlə yığın', 'error'); return; } const q = qtyTyped(v); if (q) setQty(l, q); else draw(); },
    price() {
      const l = need(); if (!l) return;
      const i = menu.items.find((x) => x.id === l.item_id);
      if (!i?.open_price && !can('finance')) { toast('Menyudakı qiyməti yalnız rəhbər dəyişə bilər', 'error'); return; }
      const p = toCents(typed());
      if (!(p >= 0)) { toast('Əvvəlcə qiyməti rəqəmlərlə yığın', 'error'); draw(); return; }
      l.price = p; edited();
    },
    discount() { const p = toCents(typed()); if (!(p >= 0)) { toast('Əvvəlcə endirim məbləğini yığın', 'error'); return; } discount(0, p); },
    async note() {
      const l = line();
      openModal({ title: l ? `Qeyd · ${l.name}` : 'Hesaba qeyd', icon: 'info', body: `<form class="form"><label class="field"><span>Qeyd</span><input name="note" maxlength="120" autofocus value="${esc(l ? l.note : cur.note)}" placeholder="məs. acısız, soğansız"></label>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer></form>`,
      onMount(m, close) { m.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); if (l) l.note = e.target.note.value.trim(); else cur.note = e.target.note.value.trim(); close(); cur.dirty = true; draw(); }); } });
    },
    async treat() {
      const l = need(); if (!l) return;
      if (l.state === 'treat') { l.state = 'ok'; l.reason = ''; edited(); return; }
      const r = await askReason('İkram', `${l.name}: qonaqdan pul alınmayacaq.`, ['Daimi müştəri', 'Gecikməyə görə', 'Rəhbərin qonağı']);
      if (r) { l.state = 'treat'; l.reason = r; edited(); }
    },
    async remove() {
      const l = need(); if (!l) return;
      // No question asked. What was saved already stays in the report: the server keeps a line that no longer comes as removed.
      cur.lines = cur.lines.filter((x) => x !== l);
      ui.line = null; edited();
    },
    split() {
      const list = live(cur);
      if (list.length < 2 && !(list[0]?.qty > 100)) { toast('Ayırmaq üçün hesabda ən azı iki məhsul olmalıdır', 'error'); return; }
      openModal({ title: 'Hesabı ayır', icon: 'swap', subtitle: 'Seçilənlər eyni yerin yeni hesabına keçəcək',
        body: `<form class="form"><ul class="list">${list.map((l, n) => `<li><label class="check grow"><input type="checkbox" name="on${n}"><span>${esc(l.name)}<em>${money(lineSum(l))}</em></span></label>
          <input class="pos-splitq" name="q${n}" inputmode="decimal" value="${QTY(l.qty)}" aria-label="Miqdar" ${l.qty > 100 ? '' : 'readonly'}></li>`).join('')}</ul><div class="form-error" hidden></div>
          <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Ayır</button></footer></form>`,
        onMount(m, close) {
          const f = m.querySelector('form');
          handleForm(f, async () => {
            const lines = list.map((l, n) => ({ uid: l.uid, qty: Math.round(Number(f[`q${n}`].value.replace(',', '.')) * 100), on: f[`on${n}`].checked, max: l.qty })).filter((x) => x.on);
            if (!lines.length) throw new Error('Ayrılacaq məhsulları seçin');
            if (lines.some((x) => !(x.qty > 0 && x.qty <= x.max))) throw new Error('Miqdar hesabdakından çox ola bilməz');
            if (cur.dirty || !cur.rev) { const c = await save(); open(c); keep(); }
            const { to } = await post(`/pos/checks/${cur.uid}/split`, { rev: cur.rev, new_uid: newUid(), lines: lines.map(({ uid, qty }) => ({ uid, qty })) });
            open(to); keep(); close(); toast('Hesab ayrıldı. İndi yeni hesab açıqdır, köhnəsi "Açıq hesablar"dadır'); redraw();
          });
        } });
    },
    move() {
      openModal({ title: 'Yeri dəyiş', icon: 'swap', body: `<form class="form"><label class="field"><span>Otaq</span><select name="g"><option value="">Otaqsız</option>${guests.map((g, i) => `<option value="${i}" ${cur[g.key] === g.id ? 'selected' : ''}>${esc(g.room_number)} · ${esc(g.guest_name)}</option>`).join('')}</select></label>
        <label class="field"><span>Masa və ya ad</span><input name="place" maxlength="40" value="${esc(cur.place)}"></label>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Dəyiş</button></footer></form>`,
      onMount(m, close) {
        m.querySelector('form').addEventListener('submit', (e) => {
          e.preventDefault();
          const g = guests[e.target.g.value];
          Object.assign(cur, { stay_id: null, reservation_id: null, room_number: g?.room_number ?? null, guest_name: g?.guest_name ?? '', place: e.target.place.value.trim(), dirty: true });
          if (g) cur[g.key] = g.id;
          close(); draw();
        });
      } });
    },
    async kitchen() {
      const put = async () => { const { pay } = cur; const c = await save(); open(c); cur.pay = pay; draw(); };
      if (cur.dirty || !cur.rev) await put(); // the slip carries the bill's number, and what was removed comes back marked
      const told = toTell();
      if (!told.some((x) => x.where)) { toast(told.length ? 'Bu məhsullar mətbəxə və bara göndərilmir' : 'Mətbəxə və bara yeni sifariş yoxdur', 'error'); return; }
      const { given, names, bad, direct } = await tell(told);
      if (bad.length) toast(`${bad.join('. ')}. Bu sifariş verilmədi, düzəldib yenidən basın.`, 'error');
      if (!given.size) return;
      cur.lines.forEach((l) => { if (given.has(l.uid)) { l.sent = 1; l.sent_qty = l.state === 'void' ? 0 : l.qty; } });
      await put();
      if (direct) toast(`Sifariş göndərildi: ${names.join(', ')}`);
    },
    async print() {
      if (!live(cur).length) { toast('Hesab boşdur', 'error'); return; }
      // Written down first: the slip carries the bill's number, and what the guest is shown is in the database.
      if (cur.dirty || !cur.rev) { const { pay } = cur; const c = await save(); open(c); cur.pay = pay; draw(); }
      await printBill({ ...cur, ...sum(cur), closed_by: '' }, nowStamp(), duty());
      if (desk.bills.some((b) => b.check_uid === cur?.uid)) { await billGiven(cur.uid); desk = { ...desk, bills: desk.bills.filter((b) => b.check_uid !== cur?.uid) }; drawStrip(); }
    },
    async waiter() {
      const w = await askWaiter(true);
      if (w && cur && ((w.waiter_id || null) !== (cur.waiter_id || null) || w.waiter !== cur.waiter)) { Object.assign(cur, w, { dirty: true }); draw(); }
    },
    async unpaid() {
      if (!live(cur).length) { toast('Hesab boşdur', 'error'); return; }
      const r = await askReason('Ödənməz hesab', 'Pul alınmayacaq, hesabatda ayrıca görünəcək.', ['İşçi yeməyi', 'Rəhbərin qonağı', 'Otelin hesabına']);
      if (!r) return;
      cur.pay = { cash: 0, card: 0, transfer: 0 };
      await finish({ unpaid: true, reason: r });
    },
    async cancel() {
      if (!cur.rev) {
        if (cur.lines.length && !(await confirmDialog('Yazılmamış hesab silinsin?', { title: 'Hesabı ləğv et', ok: 'Sil', danger: true }))) return;
        cur = null; keep(); redraw(); return;
      }
      const r = await askReason('Hesabı ləğv et', `${place(cur)} · ${money(sum(cur).total)}`, ['Səhv yazılıb', 'Qonaq imtina etdi', 'Sınaq']);
      if (!r) return;
      await save({ cancel: r });
      await callOff();
      done('Hesab ləğv edildi');
    },
    async save() {
      // Everything was taken off a saved bill: it goes too, an empty one would hold up the guest's check-out.
      if (cur.rev && !live(cur).length && await dropEmpty()) return;
      const c = await save(); done(`Sifariş yazıldı: ${place(c)}, ${money(sum(c).total)}`); },
    async room() {
      if (!live(cur).length) { toast('Hesab boşdur', 'error'); return; }
      const rest = sum(cur).total - paidOf(cur);
      if (rest <= 0) { await finish(); return; }
      const ok = await confirmDialog(`${money(rest)} ${cur.guest_name} (otaq ${cur.room_number}) borcuna yazılsın? Pul çıxışda alınacaq.`, { title: 'Otağa yaz', ok: 'Otağa yaz', icon: 'door' });
      if (ok) await finish({ to_room: true });
    },
    async close() {
      if (!live(cur).length) { toast('Hesab boşdur', 'error'); return; }
      const left = sum(cur).total - paidOf(cur);
      if (left > 0) { toast(`Hələ ${money(left)} qalır. Nağd, POS və ya köçürmə düyməsinə basın`, 'error'); return; }
      await finish();
    },
    async leave() {
      if (unsaved(cur)) {
        if (!live(cur).length) { await actions.save(); return; }
        const ok = await confirmDialog('Sifariş hələ yazılmayıb. Yazılıb açıq hesablara əlavə edilsin?', { title: 'Yazılmamış sifariş', ok: 'Yaz və çıx', cancel: 'Hesaba qayıt', icon: 'receipt', tone: 'warn' });
        if (ok) await actions.save();
        return;
      }
      if (cur.rev && !live(cur).length && await dropEmpty()) return;
      cur = null; keep(); redraw();
    },
  };

  const pad = (k) => {
    if (k === 'C') ui.pad = ''; else if (k === 'back') ui.pad = ui.pad.slice(0, -1);
    else if (ui.pad.length < 8 && !(k === ',' && ui.pad.includes(','))) ui.pad += k === ',' && !ui.pad ? '0,' : k;
    draw();
  };
  // Enter: the typed number is the chosen line's quantity; + and −: one more, one less of it.
  el.querySelector('.pos-screen').addEventListener('pad', async (e) => {
    const l = line();
    if (e.detail === 'enter') { if (ui.pad) actions.qty(); } else if (e.detail === 'more') { if (l) setQty(l, l.qty + 100); }
    else if (e.detail === 'less') el.querySelector(`[data-less="${l?.uid}"]`)?.click(); else pad(e.detail);
  });

  let busy = false;
  el.querySelector('.pos-screen').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !cur) return;
    const d = b.dataset;
    if (d.key) { pad(d.key); return; }
    if (d.line) { ui.line = ui.line === d.line ? null : d.line; draw(); return; }
    if (d.cat) { ui.cat = Number(d.cat); ui.q = ''; $('[data-q]').value = ''; draw(); return; }
    if (d.item) { add(menu.items.find((i) => i.id === Number(d.item))); return; }
    if (d.qty) { const l = need(); if (l) setQty(l, Number(d.qty)); return; }
    if (d.pct) { discount(cur.discount_pct === Number(d.pct) ? 0 : Number(d.pct), 0); return; }
    if (d.unpay) { cur.pay[d.unpay] = 0; draw(); return; }
    if (d.pay) {
      const left = sum(cur).total - paidOf(cur);
      const v = typed();
      const a = v ? toCents(v) : left;
      if (!(a > 0)) toast(live(cur).length ? 'Ödəniş tamdır, hesabı bağlayın' : 'Hesab boşdur', 'error');
      else if (d.pay !== 'cash' && a > left) toast(`${SHIFT_METHODS[d.pay]}: qalandan (${money(Math.max(0, left))}) çox yazmaq olmaz`, 'error');
      else cur.pay[d.pay] += a;
      draw(); return;
    }
    if (!(d.do || d.less || d.ans) || busy) return;
    busy = true;
    try { if (d.ans) await answer(d.ans, !!d.ok); else if (d.less) await less(cur.lines.find((l) => l.uid === d.less)); else await actions[d.do](); } catch (err) { toast(err.message, 'error'); } finally { busy = false; }
  });
  $('[data-q]').addEventListener('input', (e) => { ui.q = e.target.value.trim(); draw(); });
  $('[data-q]').value = ui.q;
  drawStrip(); draw();
}

// ------------------------------------------------------------------ the menu
async function menuTab(el, ctx) {
  menu = await get('/pos/menu');
  if (!ctx.isCurrent()) return;
  const cat = menu.categories.find((c) => String(c.id) === ctx.query.cat) || menu.categories[0];
  const items = menu.items.filter((i) => i.category_id === cat?.id);
  const names = Object.fromEntries(menu.categories.map((c) => [c.id, c.name]));
  el.innerHTML = `
    <div class="page">
      <header class="page-head"><div><h1>Restoran · Menyu</h1></div><div class="btn-row">${tabs('menu')}</div></header>
      ${menu.items.length ? '' : `<div class="alert warn">${icon('info')}<div><strong>Menyu boşdur</strong><div>Məhsulları kateqoriya üzrə yazın və ya siyahını yapışdırın. Ekranı sınamaq üçün uydurma məhsullar da əlavə etmək olar.</div>
        <div class="btn-row"><button class="btn small" data-sample>Nümunə məhsulları əlavə et</button></div></div></div>`}
      <div class="pos-menu-edit">
        <section class="card"><header class="card-head"><h2>Kateqoriyalar</h2><span class="spacer"></span><button class="btn small" data-cat-new>${icon('plus')} Yeni</button></header>
          <ul class="list">${menu.categories.map((c, n) => `<li class="${c.id === cat?.id ? 'on' : ''}"><button type="button" class="link-name grow" data-cat="${c.id}">${esc(c.name)}</button>
            <span class="muted">${STATIONS[c.station]} · ${menu.items.filter((i) => i.category_id === c.id).length}</span>${n ? `<button class="icon-btn" data-up="category:${c.id}" title="Yuxarı" aria-label="${esc(c.name)}: yuxarı">${icon('chevron')}</button>` : ''}</li>`).join('')}</ul></section>
        <section class="card">${cat ? `<header class="card-head"><h2>${esc(cat.name)}</h2><span class="count">${items.length}</span><span class="spacer"></span>
            <button class="btn small ghost" data-cat-edit>Düzəliş</button><button class="btn small" data-paste>Siyahı yapışdır</button><button class="btn small primary" data-new>${icon('plus')} Məhsul</button></header>
          ${items.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Məhsul</th><th class="num">Qiymət</th><th>Sifariş çeki</th><th>Satışda</th><th></th></tr></thead><tbody>${items.map((i, n) => `<tr class="${i.active ? '' : 'muted'}">
            <td>${esc(i.name)}</td><td class="num">${i.open_price && !i.price ? 'satışda yazılır' : money(i.price)}</td>
            <td><select class="station" data-station="${i.id}" aria-label="${esc(i.name)}: sifariş çeki harada çıxsın">${options({ same: STATIONS[cat.station], ...Object.fromEntries(Object.entries(STATIONS).filter(([s]) => s !== cat.station)) }, i.station == null || i.station === cat.station ? 'same' : i.station)}</select></td>
            <td><button class="btn small ghost" data-active="${i.id}">${i.active ? 'var' : 'bitib'}</button></td>
            <td class="actions">${n ? `<button class="icon-btn" data-up="item:${i.id}" title="Yuxarı" aria-label="${esc(i.name)}: yuxarı">${icon('chevron')}</button>` : ''}<button class="btn small ghost" data-edit="${i.id}">Düzəliş</button>
              <button class="icon-btn" data-del="${i.id}" title="Sil" aria-label="${esc(i.name)}: sil">${icon('close')}</button></td></tr>`).join('')}</tbody></table></div>` : empty('Bu kateqoriyada məhsul yoxdur')}` : empty('Əvvəlcə kateqoriya əlavə edin')}</section>
      </div>
    </div>`;
  const run = async (fn, text) => { try { const r = await fn(); if (text) toast(text); changed(); return r; } catch (e) { toast(e.message, 'error'); return null; } };
  const catForm = (c) => openModal({ title: c ? 'Kateqoriya' : 'Yeni kateqoriya', body: `<form class="form"><label class="field"><span>Adı *</span><input name="name" maxlength="80" required value="${esc(c?.name || '')}"></label>
    <label class="field"><span>Sifariş çeki harada çıxsın</span><select name="station">${options(STATIONS, c?.station ?? 'kitchen')}</select></label><div class="form-error" hidden></div>
    <footer class="modal-foot">${c ? '<button type="button" class="btn danger-ghost" data-rm>Sil</button>' : ''}<button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer></form>`,
  onMount(m, close) {
    handleForm(m.querySelector('form'), async (v) => { if (c) await put(`/pos/menu/categories/${c.id}`, v); else await post('/pos/menu/categories', v); close(); changed(); });
    m.querySelector('[data-rm]')?.addEventListener('click', async () => { if (await run(() => del(`/pos/menu/categories/${c.id}`), 'Kateqoriya silindi')) close(); });
  } });
  const itemForm = (i) => openModal({ title: i ? 'Məhsul' : `Yeni məhsul · ${cat.name}`, body: `<form class="form">
    <label class="field"><span>Adı *</span><input name="name" maxlength="80" required value="${esc(i?.name || '')}"></label>
    <div class="grid-2"><label class="field"><span>Qiymət</span>${moneyInput('price', i ? fromCents(i.price) : '')}</label>
      <label class="field"><span>Kateqoriya</span><select name="category_id">${options(names, String(cat.id))}</select></label></div>
    <label class="check"><input type="checkbox" name="open_price" ${i?.open_price ? 'checked' : ''}><span>Qiyməti satış vaxtı yazılır<em>Menyuda olmayan xüsusi sifarişlər üçün</em></span></label>
    <div class="form-error" hidden></div><footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer></form>`,
  onMount(m, close) {
    const f = m.querySelector('form');
    handleForm(f, async (v) => {
      const price = v.price ? toCents(v.price) : 0;
      if (!(price >= 0)) throw new Error('Qiyməti düzgün yazın, məs. 6 və ya 6,50');
      if (!price && !f.open_price.checked) throw new Error('Qiyməti yazın');
      const b = { name: v.name, price, category_id: Number(v.category_id), open_price: f.open_price.checked };
      if (i) await put(`/pos/menu/items/${i.id}`, b); else await post('/pos/menu/items', b);
      close(); toast(`${v.name}: yadda saxlanıldı`); changed();
    });
  } });
  el.querySelector('[data-sample]')?.addEventListener('click', () => run(() => post('/pos/menu/sample'), 'Nümunə məhsullar əlavə edildi'));
  el.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => { ctx.setQuery({ cat: b.dataset.cat }); redraw(); }));
  el.querySelector('[data-cat-new]').addEventListener('click', () => catForm(null));
  el.querySelector('[data-cat-edit]')?.addEventListener('click', () => catForm(cat));
  el.querySelector('[data-new]')?.addEventListener('click', () => itemForm(null));
  el.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => itemForm(items.find((i) => i.id === Number(b.dataset.edit)))));
  el.querySelectorAll('[data-active]').forEach((b) => b.addEventListener('click', () => run(() => put(`/pos/menu/items/${b.dataset.active}`, { active: !items.find((i) => i.id === Number(b.dataset.active)).active }))));
  el.querySelectorAll('[data-station]').forEach((s) => s.addEventListener('change', () => run(() => put(`/pos/menu/items/${s.dataset.station}`, { station: s.value === 'same' ? null : s.value }),
    `${items.find((i) => i.id === Number(s.dataset.station)).name}: ${s.selectedOptions[0].text}`)));
  el.querySelectorAll('[data-up]').forEach((b) => b.addEventListener('click', () => { const [kind, id] = b.dataset.up.split(':'); run(() => post('/pos/menu/up', { kind, id: Number(id) })); }));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    const i = items.find((x) => x.id === Number(b.dataset.del));
    if (await confirmDialog(`${i.name} menyudan silinsin? Köhnə hesablarda qalacaq.`, { title: 'Məhsulu sil', ok: 'Sil', danger: true, icon: 'trash' })) run(() => del(`/pos/menu/items/${i.id}`), `${i.name} silindi`);
  }));
  el.querySelector('[data-paste]')?.addEventListener('click', () => openModal({ title: `Siyahı yapışdır · ${cat.name}`, icon: 'clip', subtitle: 'Hər sətirdə məhsulun adı və qiyməti. Excel-dən iki sütunu köçürmək olar.',
    body: `<form class="form"><label class="field"><span>Siyahı *</span><textarea name="text" rows="10" required placeholder="Lülə kabab 6&#10;Tikə kabab 9,50"></textarea></label><p class="hint">Eyni adlı məhsul varsa, yalnız qiyməti dəyişir. Bütün menyunu bir dəfəyə yazmaq üçün hər kateqoriyadan əvvəl "# Kateqoriya adı" sətri qoyun.</p><label class="check"><input type="checkbox" name="replace"><span>Köhnə menyunu sil, yalnız bu siyahı qalsın</span></label><div class="form-error" hidden></div>
      <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Əlavə et</button></footer></form>`,
    onMount(m, close) {
      handleForm(m.querySelector('form'), async (v) => {
        const parts = parseMenu(v.text, cat.name);
        if (!parts.length) throw new Error('Siyahıda məhsul yoxdur');
        const replace = m.querySelector('[name=replace]').checked;
        if (replace && !(await confirmDialog(`Menyudakı bütün məhsullar silinib yerinə bu siyahı (${parts.reduce((s, p) => s + p.items.length, 0)} məhsul) yazılsın? Köhnə hesablar dəyişmir.`, { title: 'Menyunu əvəz et', ok: 'Əvəz et', danger: true }))) return;
        const r = await post('/pos/menu/bulk', { parts, replace });
        close(); toast([`${r.added} məhsul əlavə edildi`, r.changed && `${r.changed} qiymət dəyişdi`, r.removed && `${r.removed} köhnə məhsul silindi`].filter(Boolean).join(', ')); changed();
      });
    } }));
}
// ------------------------------------------------------------------ what was sold
async function reportTab(el, ctx) {
  const from = isDate(ctx.query.from) ? ctx.query.from : today();
  const to = isDate(ctx.query.to) ? ctx.query.to : today();
  const [r, closed] = await Promise.all([get(`/pos/report?from=${from}&to=${to}`), get(`/pos/closed?from=${from}&to=${to}`)]);
  if (!ctx.isCurrent()) return;
  const at = (x) => `${fmtShort(x.at.slice(0, 10))} ${timeOf(x.at)}`;
  const what = (l) => (l.state === 'void' ? '<span class="neg">silinib</span>' : l.state === 'treat' ? 'ikram' : `qiymət dəyişib: ${money(l.menu_price)} → ${money(l.price)}`);
  const odd = [
    ...r.lines.map((l) => ({ ...l, html: `${what(l)} · ${QTY(l.qty)} × ${esc(l.name)}` })),
    ...r.discounts.map((d) => ({ ...d, html: `endirim${d.pct ? ` ${d.pct}%` : ''}` })),
    ...r.moves.map((d) => ({ ...d, html: `ofisiant dəyişib: ${esc(d.from)} → ${esc(d.to || 'ofisiantsız')}` })),
    ...r.unpaid.map((d) => ({ ...d, html: 'ödənməz hesab' })), ...r.cancelled.map((d) => ({ ...d, html: '<span class="neg">hesab ləğv edilib</span>' })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const stat = (label, v, em = '') => `<div class="stat"><span>${label}</span><strong class="money">${v}</strong><em>${em}</em></div>`;
  el.innerHTML = `
    <div class="page">
      <header class="page-head"><div><h1>Restoran · Hesabat</h1><p class="sub">Bağlanmış hesablar üzrə</p></div>
        <div class="btn-row">${tabs('report')}<div class="date-nav"><input type="date" value="${from}" data-from><span class="muted">—</span><input type="date" value="${to}" data-to></div></div></header>
      <section class="stats">
        ${stat('Satış', money(r.total), `${r.checks} hesab`)}${stat('Nağd', money(r.paid.cash))}${stat('POS terminal', money(r.paid.card), r.paid.transfer ? `köçürmə ${money(r.paid.transfer)}` : '')}
        ${stat('Otağa yazılıb', money(r.paid.room), 'pulu çıxışda')}${stat('Endirim', money(r.discount), `endirimsiz ${money(r.gross)}`)}
      </section>
      ${r.waiters.some((w) => w.name) ? `<section class="card"><header class="card-head"><h2>Ofisiantlar</h2></header>
        <div class="table-wrap"><table class="table"><thead><tr><th>Ofisiant</th><th class="num">Hesab</th><th class="num">Satış</th></tr></thead>
          <tbody>${r.waiters.map((w) => `<tr><td>${w.name ? esc(w.name) : '<span class="muted">Ofisiantsız</span>'}</td><td class="num">${w.checks}</td><td class="num strong">${money(w.sum)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      <section class="card"><header class="card-head"><h2>Məhsullar</h2><span class="count">${r.items.length}</span></header>
        ${r.items.length ? `<div class="table-wrap"><table class="table" data-page><thead><tr><th>Məhsul</th><th>Kateqoriya</th><th class="num">Miqdar</th><th class="num">Məbləğ</th></tr></thead>
          <tbody>${r.items.map((i) => `<tr><td>${esc(i.name)}</td><td class="muted">${esc(i.category)}</td><td class="num">${QTY(i.qty)}</td><td class="num strong">${money(i.sum)}</td></tr>`).join('')}</tbody></table></div>` : empty('Bu dövrdə satış yoxdur')}</section>
      <section class="card"><header class="card-head"><h2>Hesablar</h2><span class="count">${r.checks}</span></header>
        ${closed.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>№</th><th>Vaxt</th><th>Yer</th><th>Nə</th><th>Ofisiant</th><th>Bağlayan</th><th class="num">Məbləğ</th><th></th></tr></thead><tbody data-bills></tbody></table></div>
          <div class="btn-row"><button type="button" class="btn small" data-older hidden>Daha 100 hesab</button></div>` : empty('Bu dövrdə hesab yoxdur')}</section>
      <section class="card"><header class="card-head"><h2>Endirim, ikram, silinmə, dəyişiklik</h2><span class="count">${odd.length}</span></header>
        ${odd.length ? `<div class="table-wrap"><table class="table" data-page><thead><tr><th>Vaxt</th><th>Hesab</th><th>Nə</th><th>Səbəb</th><th>Kim</th><th class="num">Məbləğ</th></tr></thead>
          <tbody>${odd.map((x) => `<tr><td class="nowrap">${at(x)}</td><td>№ ${x.check_no}</td><td>${x.html}</td><td>${esc(x.reason || '')}</td><td>${esc(personName(x.by))}</td><td class="num">${money(x.sum)}</td></tr>`).join('')}</tbody></table></div>` : empty('Yoxdur')}</section>
    </div>`;
  const bills = el.querySelector('[data-bills]');
  const addBills = (list) => {
    bills.insertAdjacentHTML('beforeend', list.map((c) => `<tr><td>${c.id}</td><td class="nowrap">${at({ at: c.closed_at })}</td><td class="nowrap">${esc(place(c))}</td><td>${live(c).map((l) => `${l.qty === 100 ? '' : `${QTY(l.qty)} × `}${esc(l.name)}`).join(', ')}</td>
      <td>${esc(c.waiter || '')}</td><td>${esc(personName(c.closed_by))}</td><td class="num strong">${c.unpaid ? '<span class="muted">ödənməz</span> ' : ''}${money(sum(c).total)}</td><td class="actions"><button class="btn small ghost" data-bill="${c.id}">${icon('printer')} Hesab</button></td></tr>`).join(''));
    list.forEach((c) => bills.querySelector(`[data-bill="${c.id}"]`).addEventListener('click', () => printBill({ ...c, ...sum(c), closed_by: '' }, nowStamp(), c.closed_by)));
    const more = el.querySelector('[data-older]');
    more.hidden = list.length < 100;
    if (list.length) more.dataset.before = list.at(-1).id;
  };
  if (closed.length) addBills(closed);
  el.querySelector('[data-older]')?.addEventListener('click', async (e) => { try { addBills(await get(`/pos/closed?from=${from}&to=${to}&before=${e.target.dataset.before}`)); } catch (x) { toast(x.message, 'error'); } });
  const range = () => {
    const f = el.querySelector('[data-from]').value; const t = el.querySelector('[data-to]').value;
    if (!f || !t) return;
    if (t < f) { toast('Son tarix başlanğıcdan əvvəl ola bilməz', 'error'); return; }
    ctx.setQuery({ from: f, to: t }); redraw();
  };
  el.querySelectorAll('[data-from], [data-to]').forEach((i) => i.addEventListener('change', range));
}
