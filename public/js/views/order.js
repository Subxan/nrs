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

let draft = null; // { at: { label, check_uid | stay_id | reservation_id | place }, lines: { item id, or "id~n": { qty, note, price } }, note }
let ui = { cat: null, q: '', cart: false };
let data = null;
let timer; let follow = null;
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
  window.removeEventListener('live-change', follow);
  // How far one's orders are, which place wants its bill: at once (live.js), and now and then in any case.
  follow = async () => {
    if (!ctx.isCurrent()) { clearInterval(timer); window.removeEventListener('live-change', follow); return; }
    if (draft || document.querySelector('.modal-backdrop') || el.contains(document.activeElement?.closest?.('input'))) return;
    const fresh = await get('/orders/screen').catch(() => null);
    if (!fresh || !ctx.isCurrent() || draft || JSON.stringify(fresh) === JSON.stringify(data)) return;
    data = fresh; places(el);
  };
  window.addEventListener('live-change', follow);
  timer = setInterval(follow, 20000);
}
const redraw = () => window.dispatchEvent(new Event('data-changed'));
const alive = (lines) => lines.filter((l) => l.state !== 'void');
const what = (lines) => alive(lines).map((l) => `${QTY(l.qty)} × ${esc(l.name)}${l.note ? ` <span class="muted">(${esc(l.note)})</span>` : ''}`);
const fold = (s) => s.toLocaleLowerCase('az').replace(/[əıöüşçğ]/g, (c) => 'eiouscg'['əıöüşçğ'.indexOf(c)]);
const STATUS = { sent: 'Növbəyə göndərildi', seen: 'Qəbul edildi', printed: 'Çap olundu', ready: 'Hazırdır', closed: 'Hesab bağlanıb', gone: 'Ləğv edilib' };
const CHIPS = ['acısız', 'acılı', 'soğansız', 'duzsuz', 'az yağlı', 'yaxşı bişmiş'];
const BILL = { asked: 'hesab istənilib', given: 'hesab çap olunub' };
/** What a change says: "ləğv", "2 → 1", a new note. */
const change = (r) => (r.qty ? [r.qty !== r.was_qty && `${QTY(r.was_qty)} → ${QTY(r.qty)}`, r.note !== r.was_note && (r.note || 'qeydsiz')].filter(Boolean).join(', ') : 'ləğv');

// ------------------------------------------------------------------ where
const atOf = (c) => (c.stay_id ? { stay_id: c.stay_id } : c.reservation_id ? { reservation_id: c.reservation_id } : { check_uid: c.uid });
function begin(el, at) {
  draft = { at, lines: {}, note: '' }; ui = { cat: null, q: '', cart: false };
  keep(); menuScreen(el); window.scrollTo(0, 0);
}
async function askBill(c) {
  try { await post('/orders/bill', { check_uid: c.uid }); toast(`${c.place}: hesab istənildi`); } catch (e) { toast(e.message, 'error'); return false; }
  return true;
}

function places(el) {
  const waiting = mineWaiting();
  const tables = data.open.filter((c) => !c.stay_id && !c.reservation_id);
  const has = (r) => data.open.find((c) => (r.stay_id ? c.stay_id === r.stay_id : c.reservation_id === r.reservation_id));
  // Every place that can be ordered for, with the bill it has.
  const rooms = data.rooms.map((r) => ({ name: r.number, find: `otaq ${r.number}`, c: has(r), free: `${r.persons} nəfər`, at: { label: `Otaq ${r.number}`, ...(r.stay_id ? { stay_id: r.stay_id } : { reservation_id: r.reservation_id }) } }));
  const open = new Set(tables.map((c) => fold(c.place)));
  const spots = [...tables.map((c) => ({ name: c.place, find: c.place, c, at: { label: c.place, check_uid: c.uid } })),
    ...(data.tables || []).filter((t) => !open.has(fold(t))).map((t) => ({ name: t, find: t, free: 'boş', at: { label: t, place: t } }))];
  const all = [...rooms, ...spots];
  // The places of one's own latest orders, for the next round.
  const recent = [...new Set(data.mine.map((o) => o.place))].map((p) => all.findIndex((x) => x.at.label === p)).filter((n) => n >= 0).slice(0, 4);
  const tile = (x) => { const n = all.indexOf(x); return `<button type="button" class="pos-place ${x.c ? `open ${x.c.bill_state || ''}` : ''}" data-at="${n}" data-find="${esc(fold(x.find))}"><strong>${esc(x.name)}</strong><span>${x.c ? BILL[x.c.bill_state] || money(x.c.total) : esc(x.free)}</span></button>`; };
  el.innerHTML = `
    <div class="page ord">
      <header class="page-head"><div><h1>Sifariş götür</h1><p class="sub">Otağı və ya masanı seçin</p></div></header>
      ${waiting.length ? `<section class="card new-orders"><header class="card-head"><h2>${icon('clock')} Göndərilməyib</h2><span class="count">${waiting.length}</span></header>
        <ul class="list">${waiting.map((x) => `<li><span class="room-chip st-past">${esc(x.place)}</span><div class="grow"><div class="name">${x.body.lines.map((l) => `${QTY(l.qty)} × ${esc(l.name)}`).join(', ')}</div>
          <div class="meta ${x.error ? 'neg' : ''}">${x.error ? esc(x.error) : 'internet qayıdanda özü gedəcək'}</div></div>
          ${x.error ? `<button class="btn small" data-back="${esc(x.body.uid)}">Düzəlt</button>` : ''}<button class="icon-btn" data-drop="${esc(x.body.uid)}" title="Sil" aria-label="Sil">${icon('close')}</button></li>`).join('')}</ul></section>` : ''}
      <section class="card">
        <input type="search" class="search" data-find-place placeholder="Otaq və ya masa axtar" aria-label="Otaq və ya masa axtar">
        ${recent.length ? `<div class="ord-recent"><span class="muted">Son:</span>${recent.map((n) => `<button type="button" class="hchip" data-at="${n}">${esc(all[n].at.label)}</button>`).join('')}</div>` : ''}
        <div class="ord-legend muted"><span><i></i>Boş</span><span><i class="open"></i>Açıq hesab</span><span><i class="asked"></i>Hesab istənilib</span></div>
        <h2 class="ord-h">${icon('door')} Otaqlar</h2>
        ${rooms.length ? `<div class="pos-places">${rooms.map(tile).join('')}</div>` : empty('Oteldə qonaq yoxdur')}
        <h2 class="ord-h">${icon('utensils')} Masalar</h2>
        <div class="pos-places">${spots.map(tile).join('')}</div>
        <form class="pos-table" data-table><input name="place" maxlength="40" placeholder="Yeni masa, məs. Masa 3" aria-label="Masa"><button class="btn">${icon('plus')} Seç</button></form>
      </section>
      <section class="card">
        <header class="card-head"><h2>${icon('receipt')} Mənim sifarişlərim</h2><span class="count">${data.mine.length}</span></header>
        ${data.mine.length ? `<ul class="list ord-mine">${data.mine.map((o) => {
          const can = o.check_status === 'open' && o.status !== 'gone';
          const asked = (o.requests || []).slice(-4);
          return `<li class="${o.status === 'gone' ? 'voided' : ''}"><div class="ord-mine-head"><strong>${esc(o.place)}</strong><span class="muted">${timeOf(o.at)}</span><span class="ord-st st-${o.status}">${STATUS[o.status] || ''}</span></div>
            <div class="name">${what(o.lines).join(', ') || 'məhsul qalmayıb'}</div>
            ${asked.map((r) => `<div class="meta">${esc(r.name)}: ${esc(change(r))} · ${r.result === 'ok' ? '<span class="pos">dəyişdirildi</span>' : r.result === 'no' ? '<span class="neg">rədd edildi</span>' : 'sorğu gözləyir'}</div>`).join('')}
            ${can ? `<div class="btn-row"><button class="btn small" data-again="${esc(o.check_uid)}">${icon('plus')} Əlavə</button><button class="btn small" data-change="${esc(o.uid)}">Dəyiş / ləğv</button></div>` : ''}</li>`;
        }).join('')}</ul>` : empty('Hələ sifariş yoxdur')}
      </section>
    </div>`;
  el.querySelectorAll('[data-at]').forEach((b) => b.addEventListener('click', () => begin(el, all[b.dataset.at].at)));
  el.querySelector('[data-find-place]').addEventListener('input', (e) => {
    const q = fold(e.target.value.trim());
    el.querySelectorAll('[data-find]').forEach((b) => { b.hidden = !!q && !b.dataset.find.includes(q); });
  });
  el.querySelector('[data-table]').addEventListener('submit', (e) => { e.preventDefault(); const v = e.target.place.value.trim(); if (v) begin(el, { label: v, place: v }); else e.target.place.focus(); });
  el.querySelectorAll('[data-again]').forEach((b) => b.addEventListener('click', () => { const c = data.open.find((x) => x.uid === b.dataset.again); if (c) begin(el, { label: c.place, ...atOf(c) }); else redraw(); }));
  el.querySelectorAll('[data-change]').forEach((b) => b.addEventListener('click', () => changeForm(data.mine.find((x) => x.uid === b.dataset.change))));
  const take = (uid) => { const x = box().find((y) => y.body.uid === uid); write(BOX, box().filter((y) => y.body.uid !== uid)); return x; };
  el.querySelectorAll('[data-drop]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog('Bu sifariş göndərilməyib. Silinsin?', { title: 'Sifarişi sil', ok: 'Sil', danger: true }))) return;
    take(b.dataset.drop); places(el);
  }));
  // Refused: back on the menu with the same products, to be sent as a new order.
  el.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => {
    const { body, place } = take(b.dataset.back);
    const { check_uid, stay_id, reservation_id } = body;
    begin(el, { label: place, ...(check_uid ? { check_uid } : stay_id ? { stay_id } : reservation_id ? { reservation_id } : { place }) });
    for (const l of body.lines) if (data.items.some((i) => i.id === l.item_id)) draft.lines[freeKey(l.item_id)] = { qty: l.qty, note: l.note, price: l.price };
    draft.note = body.note || '';
    ui.cart = true; keep(); menuScreen(el);
  }));
}

/** Less, more, another note, or off: at once while nobody has taken the order in, otherwise reception is asked. */
function changeForm(o) {
  const lines = alive(o.lines).map((l) => ({ ...l, now: l.qty }));
  const direct = o.status === 'sent';
  openModal({ title: `Dəyiş · ${o.place}`, subtitle: direct ? 'Hələ qəbul edilməyib, dərhal dəyişəcək' : 'Növbədəki işçiyə sorğu gedəcək', icon: 'receipt',
    body: `<form class="form"><ul class="ord-items" data-rows></ul><div class="form-error" hidden></div>
      <footer class="modal-foot"><button type="button" class="btn danger-ghost" data-none>Hamısını ləğv et</button><button type="submit" class="btn primary">${direct ? 'Dəyiş' : 'Sorğu göndər'}</button></footer></form>`,
    onMount(m, close) {
      const rows = m.querySelector('[data-rows]');
      const draw = () => { rows.innerHTML = lines.map((l, n) => `<li class="${l.now ? '' : 'off'}"><div class="grow"><div class="name">${esc(l.name)}</div><input data-n="${n}" maxlength="120" value="${esc(l.note)}" placeholder="Qeyd" aria-label="${esc(l.name)}: qeyd" ${l.now ? '' : 'disabled'}></div>
        <button type="button" class="icon-btn" data-less="${n}" aria-label="${esc(l.name)}: azalt">${icon('minus')}</button><span class="q">${l.now ? QTY(l.now) : 'ləğv'}</span><button type="button" class="icon-btn" data-more="${n}" aria-label="${esc(l.name)}: artır">${icon('plus')}</button></li>`).join(''); };
      draw();
      rows.addEventListener('input', (e) => { lines[e.target.dataset.n].note = e.target.value; });
      rows.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        const l = lines[b.dataset.less ?? b.dataset.more];
        l.now = b.dataset.less !== undefined ? Math.max(0, l.now - 100) : l.now ? l.now + 100 : Math.min(100, l.qty);
        draw();
      });
      m.querySelector('[data-none]').addEventListener('click', () => { lines.forEach((l) => { l.now = 0; }); draw(); });
      handleForm(m.querySelector('form'), async () => {
        const r = await post(`/orders/${o.uid}/request`, { changes: lines.map((l) => ({ line: l.uid, qty: l.now, ...(l.now ? { note: l.note.trim() } : {}) })) });
        close(); toast(r.applied ? 'Sifariş dəyişdirildi' : 'Sorğu növbəyə göndərildi'); redraw();
      });
    } });
}

// ------------------------------------------------------------------ what
// The chosen lines: the product's number, or "12~1" for the same product made another way.
const idOf = (key) => parseInt(key, 10);
const freeKey = (id) => { let k = String(id); for (let n = 1; draft.lines[k]; n++) k = `${id}~${n}`; return k; };

function menuScreen(el) {
  const often = (data.often || []).map((id) => data.items.find((i) => i.id === id)).filter(Boolean);
  const cats = [...(often.length ? [{ id: 'often', name: 'Tez-tez alınanlar' }] : []), ...data.categories];
  const inCat = (id) => (id === 'often' ? often : data.items.filter((i) => i.category_id === id));
  if (!cats.some((c) => c.id === ui.cat)) ui.cat = cats[0]?.id ?? null;
  const at = draft.at;
  const on = data.open.find((c) => (at.check_uid ? c.uid === at.check_uid : at.stay_id ? c.stay_id === at.stay_id : at.reservation_id ? c.reservation_id === at.reservation_id : fold(c.place) === fold(at.place || '')));
  el.innerHTML = `
    <div class="page ord">
      <header class="page-head"><div><h1>${esc(at.label)}</h1></div>
        <div class="btn-row">${on?.lines.length ? `<button type="button" class="btn" data-bill ${on.bill_state === 'asked' ? 'disabled' : ''}>${icon('receipt')} ${on.bill_state === 'asked' ? 'Hesab istənilib' : 'Hesab istə'}</button>` : ''}<button type="button" class="btn" data-leave>${icon('back')} Yer</button></div></header>
      ${on ? `<p class="ord-has">Hesabda var: ${what(on.lines).join(', ') || 'boşdur'} · <strong>${money(on.total)}</strong></p>` : ''}
      <section class="card">
        <input type="search" class="search" data-q placeholder="Məhsul axtar" aria-label="Məhsul axtar" value="${esc(ui.q)}">
        <div class="ord-catbar" data-catbar><button type="button" class="btn" data-catlist aria-haspopup="dialog">${icon('list')} Siyahı</button><div class="ord-cats" data-cats></div></div>
        <ul class="ord-items" data-items></ul>
      </section>
      <div class="ord-bar"><span class="grow" data-sum></span><button type="button" class="btn" data-cart></button><button type="button" class="btn primary" data-send>Göndər</button></div>
    </div>`;
  const $ = (s) => el.querySelector(s);
  const item = (key) => data.items.find((i) => i.id === idOf(key));
  const asks = (i) => i.open_price && !i.price;
  const chosen = () => data.items.flatMap((i) => Object.keys(draft.lines).filter((k) => idOf(k) === i.id).map((k) => ({ i, k, l: draft.lines[k] })));

  function row({ i, k, l }) {
    const price = asks(i) ? (l ? money(l.price) : 'qiymət yazılır') : money(i.price);
    return `<li class="${l && !ui.cart ? 'on' : ''}"><div class="grow"><div class="name">${esc(i.name)}</div><div class="muted">${price}</div>
        ${l ? `<button type="button" class="ord-opt" data-opt="${k}">${icon('pencil')} ${l.note ? esc(l.note) : 'Porsiya, qeyd'}</button>` : ''}</div>
      ${l ? `<button type="button" class="icon-btn" data-less="${k}" aria-label="${esc(i.name)}: azalt">${icon('minus')}</button><span class="q">${QTY(l.qty)}</span>` : ''}
      <button type="button" class="icon-btn" data-more="${k}" aria-label="${esc(i.name)}: əlavə et">${icon('plus')}</button></li>`;
  }
  function draw() {
    const picked = chosen();
    if (!picked.length) ui.cart = false;
    const total = picked.reduce((a, { i, l }) => a + Math.round(((l.price ?? i.price) * l.qty) / 100), 0);
    $('[data-catbar]').hidden = ui.cart || !!ui.q;
    $('[data-q]').hidden = ui.cart;
    const left = $('[data-cats]').scrollLeft;
    $('[data-cats]').innerHTML = cats.map((c) => `<button type="button" class="${c.id === ui.cat ? 'on' : ''}" data-cat="${c.id}">${esc(c.name)}</button>`).join('');
    $('[data-cats]').scrollLeft = left;
    const list = ui.cart ? picked : (ui.q ? data.items.filter((i) => fold(i.name).includes(fold(ui.q))) : inCat(ui.cat))
      .flatMap((i) => { const mine = picked.filter((x) => x.i === i); return mine.length ? mine : [{ i, k: String(i.id) }]; });
    $('[data-items]').innerHTML = list.map(row).join('') + (ui.cart ? `<li><input class="ord-note" data-allnote maxlength="200" value="${esc(draft.note)}" placeholder="Sifarişə qeyd, məs. tez olsun" aria-label="Sifarişə qeyd"></li>` : '') || `<li class="muted">${ui.q ? 'Belə məhsul yoxdur' : 'Məhsul yoxdur'}</li>`;
    const n = picked.reduce((a, { l }) => a + Math.max(1, Math.round(l.qty / 100)), 0);
    $('[data-sum]').textContent = n ? `${n} ədəd · ${money(total)}` : 'Məhsul seçin';
    $('[data-cart]').hidden = !n;
    $('[data-cart]').textContent = ui.cart ? 'Menyu' : 'Bax';
    $('[data-send]').disabled = !n;
    keep();
  }
  function pickCat(id) {
    ui.cat = id; draw();
    $('[data-cats] .on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  function catList() {
    openModal({ title: 'Menyu bölmələri', body: `<div class="ord-catlist">${cats.map((c) => {
      const n = chosen().filter(({ i }) => inCat(c.id).includes(i)).length;
      return `<button type="button" class="${c.id === ui.cat ? 'on' : ''}" data-c="${c.id}"><span>${esc(c.name)}</span><small>${n && c.id !== 'often' ? `${n} seçilib` : `${inCat(c.id).length} məhsul`}</small></button>`;
    }).join('')}</div>`,
    onMount(m, close) { m.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => { close(); pickCat(b.dataset.c === 'often' ? 'often' : Number(b.dataset.c)); window.scrollTo(0, 0); })); } });
  }

  function more(k) {
    const i = item(k);
    const l = draft.lines[k];
    if (l) { l.qty += 100; draw(); return; }
    if (!asks(i)) { draft.lines[k] = { qty: 100, note: '' }; draw(); return; }
    openModal({ title: i.name, body: `<form class="form"><label class="field"><span>Qiymət *</span>${moneyInput('price', '', 'autofocus required')}</label><div class="form-error" hidden></div>
      <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Əlavə et</button></footer></form>`,
    onMount(m, close) { handleForm(m.querySelector('form'), (v) => { const p = toCents(v.price); if (!(p > 0)) throw new Error('Qiyməti düzgün yazın'); draft.lines[k] = { qty: 100, note: '', price: p }; close(); draw(); }); } });
  }
  /** Portion and note of one line; "another way" makes a second line of the same product. */
  function options(k) {
    const i = item(k);
    const l = draft.lines[k];
    openModal({ title: i.name, body: `<form class="form"><div class="field"><span>Porsiya</span><div class="hour-chips">${[50, 100, 150, 200].map((q) => `<button type="button" class="hchip ${q === l.qty ? 'on' : ''}" data-p="${q}">${QTY(q)}</button>`).join('')}</div></div>
      <div class="field"><span>Qeyd</span><div class="hour-chips">${CHIPS.map((c) => `<button type="button" class="hchip" data-c="${c}">${c}</button>`).join('')}</div>
        <input name="note" maxlength="120" value="${esc(l.note)}" placeholder="məs. soğan olmasın" aria-label="Qeyd"></div>
      <footer class="modal-foot"><button type="button" class="btn" data-other>${icon('plus')} Başqa cür biri də</button><button type="submit" class="btn primary">Yadda saxla</button></footer></form>`,
    onMount(m, close) {
      const f = m.querySelector('form');
      let q = l.qty;
      const words = () => f.note.value.split(',').map((w) => w.trim()).filter(Boolean);
      const mark = () => m.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', words().includes(b.dataset.c)));
      const saveIt = () => { l.qty = q; l.note = words().join(', '); };
      mark();
      f.note.addEventListener('input', mark);
      m.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { q = Number(b.dataset.p); m.querySelectorAll('[data-p]').forEach((x) => x.classList.toggle('on', x === b)); }));
      m.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => {
        const w = words(); f.note.value = (w.includes(b.dataset.c) ? w.filter((x) => x !== b.dataset.c) : [...w, b.dataset.c]).join(', ').slice(0, 120); mark();
      }));
      m.querySelector('[data-other]').addEventListener('click', () => { saveIt(); const n = freeKey(i.id); draft.lines[n] = { qty: 100, note: '', ...(l.price ? { price: l.price } : {}) }; close(); draw(); options(n); });
      f.addEventListener('submit', (e) => { e.preventDefault(); saveIt(); close(); draw(); });
      document.activeElement?.blur?.(); // the phone's keyboard would cover the choices
    } });
  }
  async function send() {
    const { label, ...where } = draft.at;
    const body = { uid: newUid(), ...where, note: draft.note, lines: chosen().map(({ i, l }) => ({ item_id: i.id, name: i.name, qty: l.qty, note: l.note, price: l.price })) };
    const queue = () => write(BOX, [...box(), { user: me(), at: nowStamp(), place: label, body }]);
    try {
      if (net.down) { queue(); toast('İnternet yoxdur. Sifariş bu telefonda qaldı, internet qayıdanda özü gedəcək', 'error'); } else { await post('/orders', body); toast(`${label}: növbəyə göndərildi`); }
    } catch (e) {
      if (!e.network) throw e; // refused: it stays on the screen
      queue(); toast('Cavab gəlmədi. Sifariş yadda saxlandı, özü göndəriləcək', 'error');
    }
    draft = null; keep(); window.scrollTo(0, 0); redraw();
  }
  const leave = async () => {
    if (chosen().length && !(await confirmDialog('Seçilən məhsullar göndərilməyib. Silinsin?', { title: 'Göndərilməmiş sifariş', ok: 'Sil', cancel: 'Geri', tone: 'warn', icon: 'receipt' }))) return;
    draft = null; keep(); redraw();
  };

  el.querySelector('.ord').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.cat) pickCat(d.cat === 'often' ? 'often' : Number(d.cat)); else if (d.catlist !== undefined) catList();
    else if (d.more) more(d.more); else if (d.opt) options(d.opt);
    else if (d.less) { const l = draft.lines[d.less]; if (l.qty > 100) l.qty -= 100; else delete draft.lines[d.less]; draw(); }
    else if (d.cart !== undefined) { ui.cart = !ui.cart; draw(); }
    else if (d.leave !== undefined) await leave();
    else if (d.bill !== undefined) {
      if (chosen().length) { toast('Əvvəlcə seçilənləri göndərin, sonra hesab istəyin', 'error'); return; }
      b.disabled = true;
      if (await askBill(on)) { draft = null; keep(); window.scrollTo(0, 0); redraw(); } else b.disabled = false;
    } else if (d.send !== undefined) {
      b.disabled = true;
      try { await send(); } catch (x) { b.disabled = false; toast(x.message, 'error'); }
    }
  });
  $('[data-q]').addEventListener('input', (e) => { ui.q = e.target.value.trim(); draw(); });
  el.querySelector('[data-items]').addEventListener('input', (e) => { if (e.target.dataset.allnote !== undefined) { draft.note = e.target.value.trim(); keep(); } });
  draw();
}
