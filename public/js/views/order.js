// "Sifariş götür": the waiter's phone instead of the notebook. A room or a table, then products with + and −, then
// "Göndər": the order is on the bill and reception sees it arrive (src/orders.js). No prices are typed (except products
// sold at an open price), no guests' names, no money, nothing printed.
// The order being written and those not sent yet stay on this phone, so a refresh or a lost connection doesn't lose them.
import { get, post } from '../api.js';
import { esc, money, toCents, can, session, openModal, confirmDialog, handleForm, toast, empty, moneyInput, timeOf, nowStamp } from '../ui.js';
import { icon } from '../icons.js';
import { net } from '../net.js';
import { QTY } from '../posMath.js';

const DRAFT = 'order:draft';
const BOX = 'order:box'; // sent without an answer: [{ user, at, place, body, error? }]
const read = (k, or) => { try { return JSON.parse(localStorage.getItem(k)) ?? or; } catch { return or; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const me = () => session.user?.id ?? 0;
const newUid = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

let draft = null; // { at: { label, check_uid | stay_id | reservation_id | place }, lines: { item id: { qty, note, price } }, note }
let ui = { cat: null, q: '', cart: false };
let data = null;
let timer;
const keep = () => write(DRAFT, draft && { user: me(), draft });
const box = () => read(BOX, []);
const mineWaiting = () => box().filter((x) => x.user === me());

let sending = false;
/** Sends what is waiting, oldest first. One the server refuses is shown to the waiter with the reason. */
export async function sendWaitingOrders() {
  if (sending || net.down || !can('orders')) return;
  sending = true;
  let sent = 0;
  try {
    for (const x of mineWaiting()) {
      if (x.error) continue;
      const change = (fn) => write(BOX, box().flatMap((y) => (y.body.uid === x.body.uid ? fn(y) : [y])));
      try { await post('/orders', x.body); change(() => []); sent++; } catch (e) {
        if (e.network || e.status === 401 || e.status >= 500) break;
        change((y) => [{ ...y, error: e.message }]);
      }
    }
  } finally { sending = false; }
  if (sent) { toast(sent > 1 ? `${sent} sifariş göndərildi` : 'Sifariş göndərildi'); if (location.hash.startsWith('#/order')) window.dispatchEvent(new Event('data-changed')); }
}
window.addEventListener('net-change', () => { if (!net.down) sendWaitingOrders(); });
setInterval(() => { if (mineWaiting().length) sendWaitingOrders(); }, 15000);

export async function orderPage(el, ctx) {
  if (!draft) { const k = read(DRAFT, null); if (k?.user === me()) draft = k.draft; }
  data = await get('/orders/screen');
  if (!ctx.isCurrent()) return;
  if (draft) menuScreen(el); else places(el);
  clearInterval(timer);
  // Whether reception has taken it in, what is left on the menu.
  timer = setInterval(async () => {
    if (!ctx.isCurrent()) { clearInterval(timer); return; }
    if (draft || document.querySelector('.modal-backdrop') || el.contains(document.activeElement?.closest?.('input'))) return;
    const fresh = await get('/orders/screen').catch(() => null);
    if (!fresh || !ctx.isCurrent() || draft || JSON.stringify(fresh) === JSON.stringify(data)) return;
    data = fresh; places(el);
  }, 15000);
}
const redraw = () => window.dispatchEvent(new Event('data-changed'));
const what = (lines) => lines.filter((l) => l.state !== 'void').map((l) => `${QTY(l.qty)} × ${esc(l.name)}${l.note ? ` <span class="muted">(${esc(l.note)})</span>` : ''}`);

// ------------------------------------------------------------------ where
function places(el) {
  const waiting = mineWaiting();
  const tables = data.open.filter((c) => !c.stay_id && !c.reservation_id);
  const has = (r) => data.open.find((c) => (r.stay_id ? c.stay_id === r.stay_id : c.reservation_id === r.reservation_id));
  el.innerHTML = `
    <div class="page ord">
      <header class="page-head"><div><h1>Sifariş götür</h1><p class="sub">Otağı və ya masanı seçin</p></div></header>
      ${waiting.length ? `<section class="card new-orders"><header class="card-head"><h2>${icon('clock')} Göndərilməyib</h2><span class="count">${waiting.length}</span></header>
        <ul class="list">${waiting.map((x) => `<li><span class="room-chip st-past">${esc(x.place)}</span><div class="grow"><div class="name">${x.body.lines.map((l) => `${QTY(l.qty)} × ${esc(l.name)}`).join(', ')}</div>
          <div class="meta ${x.error ? 'neg' : ''}">${x.error ? esc(x.error) : 'internet qayıdanda özü gedəcək'}</div></div>
          ${x.error ? `<button class="btn small" data-back="${esc(x.body.uid)}">Düzəlt</button>` : ''}<button class="icon-btn" data-drop="${esc(x.body.uid)}" title="Sil" aria-label="Sil">${icon('close')}</button></li>`).join('')}</ul></section>` : ''}
      <section class="card">
        <header class="card-head"><h2>${icon('door')} Otaqlar</h2></header>
        ${data.rooms.length ? `<div class="pos-places">${data.rooms.map((r, i) => `<button type="button" class="pos-place ${has(r) ? 'open' : ''}" data-room="${i}"><strong>${esc(r.number)}</strong><span>${has(r) ? 'açıq hesab var' : `${r.persons} nəfər`}</span></button>`).join('')}</div>` : empty('Oteldə qonaq yoxdur')}
      </section>
      <section class="card">
        <header class="card-head"><h2>${icon('utensils')} Masalar</h2></header>
        ${tables.length ? `<div class="pos-places">${tables.map((c) => `<button type="button" class="pos-place open" data-check="${esc(c.uid)}"><strong>${esc(c.place)}</strong><span>${c.lines.length} məhsul${c.waiter ? ` · ${esc(c.waiter)}` : ''}</span></button>`).join('')}</div>` : ''}
        <form class="pos-table" data-table><input name="place" maxlength="40" placeholder="Masa və ya ad, məs. Masa 3" aria-label="Masa"><button class="btn">${icon('plus')} Seç</button></form>
      </section>
      <section class="card">
        <header class="card-head"><h2>${icon('receipt')} Mənim sifarişlərim</h2><span class="count">${data.mine.length}</span></header>
        ${data.mine.length ? `<ul class="list">${data.mine.map((o) => {
          const list = what(o.lines);
          const open = !o.seen_at && o.check_status === 'open' && list.length;
          return `<li class="${list.length ? '' : 'voided'}"><span class="room-chip ${open ? 'st-arriving' : 'st-past'}">${esc(o.place)}</span><div class="grow"><div class="name">${list.join(', ') || 'geri götürülüb'}</div>
            <div class="meta">${timeOf(o.at)} · ${!list.length || o.check_status === 'void' ? 'ləğv edilib' : o.seen_at ? `<span class="pos">resepşn qəbul etdi ${timeOf(o.seen_at)}</span>` : o.check_status === 'closed' ? 'hesab bağlanıb' : 'göndərildi'}</div></div>
            ${open ? `<button class="btn small ghost" data-cancel="${esc(o.uid)}">Geri götür</button>` : ''}</li>`;
        }).join('')}</ul>` : empty('Hələ sifariş yoxdur')}
      </section>
    </div>`;
  const begin = (at) => { draft = { at, lines: {}, note: '' }; ui = { cat: data.categories[0]?.id ?? null, q: '', cart: false }; keep(); menuScreen(el); window.scrollTo(0, 0); };
  el.querySelectorAll('[data-room]').forEach((b) => b.addEventListener('click', () => {
    const r = data.rooms[b.dataset.room];
    begin({ label: `Otaq ${r.number}`, ...(r.stay_id ? { stay_id: r.stay_id } : { reservation_id: r.reservation_id }) });
  }));
  el.querySelectorAll('[data-check]').forEach((b) => b.addEventListener('click', () => { const c = tables.find((x) => x.uid === b.dataset.check); begin({ label: c.place, check_uid: c.uid }); }));
  el.querySelector('[data-table]').addEventListener('submit', (e) => { e.preventDefault(); const v = e.target.place.value.trim(); if (v) begin({ label: v, place: v }); else e.target.place.focus(); });
  el.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', async () => {
    const o = data.mine.find((x) => x.uid === b.dataset.cancel);
    if (!(await confirmDialog(`${o.place}: bu sifariş geri götürülsün?`, { title: 'Sifarişi geri götür', ok: 'Geri götür', danger: true }))) return;
    try { await post(`/orders/${o.uid}/cancel`, {}); toast('Sifariş geri götürüldü'); } catch (e) { toast(e.message, 'error'); }
    redraw();
  }));
  const take = (uid) => { const x = box().find((y) => y.body.uid === uid); write(BOX, box().filter((y) => y.body.uid !== uid)); return x; };
  el.querySelectorAll('[data-drop]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog('Bu sifariş göndərilməyib. Silinsin?', { title: 'Sifarişi sil', ok: 'Sil', danger: true }))) return;
    take(b.dataset.drop); places(el);
  }));
  // Refused: back on the menu with the same products, to be sent as a new order.
  el.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => {
    const { body, place } = take(b.dataset.back);
    const { check_uid, stay_id, reservation_id } = body;
    begin({ label: place, ...(check_uid ? { check_uid } : stay_id ? { stay_id } : reservation_id ? { reservation_id } : { place }) });
    for (const l of body.lines) if (data.items.some((i) => i.id === l.item_id)) draft.lines[l.item_id] = { qty: l.qty, note: l.note, price: l.price };
    ui.cart = true; keep(); menuScreen(el);
  }));
}

// ------------------------------------------------------------------ what
function menuScreen(el) {
  if (!data.categories.some((c) => c.id === ui.cat)) ui.cat = data.categories[0]?.id ?? null;
  const at = draft.at;
  const on = data.open.find((c) => (at.check_uid ? c.uid === at.check_uid : at.stay_id ? c.stay_id === at.stay_id : at.reservation_id ? c.reservation_id === at.reservation_id : false));
  el.innerHTML = `
    <div class="page ord">
      <header class="page-head"><div><h1>${esc(at.label)}</h1>${on ? `<p class="sub">Hesabda var: ${what(on.lines).join(', ') || 'boşdur'}</p>` : ''}</div>
        <div class="btn-row"><button type="button" class="btn" data-leave>${icon('back')} Yer</button></div></header>
      <section class="card">
        <input type="search" class="search" data-q placeholder="Məhsul axtar" aria-label="Məhsul axtar" value="${esc(ui.q)}">
        <div class="ord-cats" data-cats></div>
        <ul class="ord-items" data-items></ul>
      </section>
      <div class="ord-bar"><span class="grow" data-sum></span><button type="button" class="btn" data-cart></button><button type="button" class="btn primary" data-send>Göndər</button></div>
    </div>`;
  const $ = (s) => el.querySelector(s);
  const asks = (i) => i.open_price && !i.price;
  const chosen = () => data.items.filter((i) => draft.lines[i.id]);
  const fold = (s) => s.toLocaleLowerCase('az').replace(/[əıöüşçğ]/g, (c) => 'eiouscg'['əıöüşçğ'.indexOf(c)]);

  function draw() {
    const picked = chosen();
    if (!picked.length) ui.cart = false;
    const total = picked.reduce((a, i) => a + Math.round(((draft.lines[i.id].price ?? i.price) * draft.lines[i.id].qty) / 100), 0);
    $('[data-cats]').hidden = ui.cart || !!ui.q;
    $('[data-q]').hidden = ui.cart;
    $('[data-cats]').innerHTML = data.categories.map((c) => `<button type="button" class="${c.id === ui.cat ? 'on' : ''}" data-cat="${c.id}">${esc(c.name)}</button>`).join('');
    const list = ui.cart ? picked : data.items.filter((i) => (ui.q ? fold(i.name).includes(fold(ui.q)) : i.category_id === ui.cat));
    $('[data-items]').innerHTML = list.map((i) => {
      const l = draft.lines[i.id];
      return `<li class="${l && !ui.cart ? 'on' : ''}"><div class="grow"><div class="name">${esc(i.name)}</div><div class="muted">${asks(i) ? (l ? money(l.price) : 'qiymət yazılır') : money(i.price)}${l?.note ? ` · ${esc(l.note)}` : ''}</div></div>
        ${l ? `<button type="button" class="icon-btn" data-note="${i.id}" title="Qeyd" aria-label="${esc(i.name)}: qeyd">${icon('info')}</button><button type="button" class="icon-btn" data-less="${i.id}" aria-label="${esc(i.name)}: azalt">${icon('minus')}</button><span class="q">${QTY(l.qty)}</span>` : ''}
        <button type="button" class="icon-btn" data-more="${i.id}" aria-label="${esc(i.name)}: əlavə et">${icon('plus')}</button></li>`;
    }).join('') + (ui.cart ? `<li><input class="ord-note" data-allnote maxlength="200" value="${esc(draft.note)}" placeholder="Sifarişə qeyd, məs. tez olsun" aria-label="Sifarişə qeyd"></li>` : '') || `<li class="muted">${ui.q ? 'Belə məhsul yoxdur' : 'Məhsul yoxdur'}</li>`;
    const n = picked.reduce((a, i) => a + Math.max(1, Math.round(draft.lines[i.id].qty / 100)), 0);
    $('[data-sum]').textContent = n ? `${n} ədəd · ${money(total)}` : 'Məhsul seçin';
    $('[data-cart]').hidden = !n;
    $('[data-cart]').textContent = ui.cart ? 'Menyu' : 'Bax';
    $('[data-send]').disabled = !n;
    keep();
  }

  function more(i) {
    const l = draft.lines[i.id];
    if (l) { l.qty += 100; draw(); return; }
    if (!asks(i)) { draft.lines[i.id] = { qty: 100, note: '' }; draw(); return; }
    openModal({ title: i.name, body: `<form class="form"><label class="field"><span>Qiymət *</span>${moneyInput('price', '', 'autofocus required')}</label><div class="form-error" hidden></div>
      <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Əlavə et</button></footer></form>`,
    onMount(m, close) { handleForm(m.querySelector('form'), (v) => { const p = toCents(v.price); if (!(p > 0)) throw new Error('Qiyməti düzgün yazın'); draft.lines[i.id] = { qty: 100, note: '', price: p }; close(); draw(); }); } });
  }
  function note(i) {
    const l = draft.lines[i.id];
    openModal({ title: `Qeyd · ${i.name}`, body: `<form class="form"><label class="field"><span>Qeyd</span><input name="note" maxlength="120" autofocus value="${esc(l.note)}" placeholder="məs. acısız, soğansız"></label>
      <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer></form>`,
    onMount(m, close) { m.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); l.note = e.target.note.value.trim(); close(); draw(); }); } });
  }
  async function send() {
    const { label, ...where } = draft.at;
    const body = { uid: newUid(), ...where, note: draft.note, lines: chosen().map((i) => ({ item_id: i.id, name: i.name, qty: draft.lines[i.id].qty, note: draft.lines[i.id].note, price: draft.lines[i.id].price })) };
    const queue = () => write(BOX, [...box(), { user: me(), at: nowStamp(), place: label, body }]);
    try {
      if (net.down) { queue(); toast('İnternet yoxdur. Sifariş bu telefonda qaldı, internet qayıdanda özü gedəcək', 'error'); } else { await post('/orders', body); toast(`${label}: sifariş göndərildi`); }
    } catch (e) {
      if (!e.network) throw e; // refused: it stays on the screen
      queue(); toast('Cavab gəlmədi. Sifariş yadda saxlandı, özü göndəriləcək', 'error');
    }
    draft = null; keep(); window.scrollTo(0, 0); redraw();
  }

  el.querySelector('.ord').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    const item = (id) => data.items.find((i) => i.id === Number(id));
    if (d.cat) { ui.cat = Number(d.cat); draw(); } else if (d.more) more(item(d.more)); else if (d.note) note(item(d.note));
    else if (d.less) { const l = draft.lines[d.less]; if (l.qty > 100) l.qty -= 100; else delete draft.lines[d.less]; draw(); }
    else if (d.cart !== undefined) { ui.cart = !ui.cart; draw(); }
    else if (d.leave !== undefined) {
      if (chosen().length && !(await confirmDialog('Seçilən məhsullar göndərilməyib. Silinsin?', { title: 'Göndərilməmiş sifariş', ok: 'Sil', cancel: 'Geri', tone: 'warn', icon: 'receipt' }))) return;
      draft = null; keep(); redraw();
    } else if (d.send !== undefined) {
      b.disabled = true;
      try { await send(); } catch (x) { b.disabled = false; toast(x.message, 'error'); }
    }
  });
  $('[data-q]').addEventListener('input', (e) => { ui.q = e.target.value.trim(); draw(); });
  el.querySelector('[data-items]').addEventListener('input', (e) => { if (e.target.dataset.allnote !== undefined) { draft.note = e.target.value.trim(); keep(); } });
  draw();
}
