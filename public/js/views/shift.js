// Növbə: the shift sheet that replaces the hotel's daily Excel sheet.
import { get, post } from '../api.js';
import {
  esc, money, fmtShort, fmtStamp, timeOf, nowStamp, empty, can, whoText, SHIFT_METHODS, settings, confirmDialog, exportMenu, personName, toast } from '../ui.js';
import { voidTransaction, openReservationExtend, openCheckout } from '../actions.js';
import { icon } from '../icons.js';
import { saveXlsx } from '../xlsx.js';
import { shiftSheet } from '../exports.js';
import {
  openStayForm, openStayDetails, openStayPayment, openStayExtend, checkoutStay, voidStay, editStay,
  openShiftExpense, openWage, openCashMove, openCountFix, debtList, wireDebts, openShiftDialog, closeShiftDialog, takeoverDialog,
} from '../stays.js';

export async function shiftPage(el, ctx) {
  const id = ctx.params[0];
  const [data, rooms] = await Promise.all([get(id ? `/shifts/${id}` : '/shift/current'), get('/rooms')]);
  if (!ctx.isCurrent()) return;
  if (data.stay_hours) settings.stay_hours = data.stay_hours;
  if (!id && !data.open) return closedState(el, ctx, data);
  if (!id && data.mine === false) return otherShiftState(el, ctx, data);
  sheetView(el, data, rooms, { live: !id && data.open });
}

// ------------------------------------------------------------------ no open shift
async function closedState(el, ctx, data) {
  const list = can('shift') || can('finance') ? await get('/shifts').catch(() => []) : [];
  if (!ctx.isCurrent()) return;
  const prev = data.previous;
  const boss = can('finance'); // owner / manager / accountant: watches, the receptionist takes over
  el.innerHTML = `
    <div class="page">
      <header class="page-head"><div><h1>Növbə</h1><p class="sub">Hazırda açıq növbə yoxdur.</p></div></header>
      ${boss ? `
      <section class="card narrow shift-closed">
        <h2>Növbəni resepşn təhvil alır</h2>
        <p class="hint">${prev ? `Son növbəni <strong>${esc(prev.closed_by || '—')}</strong> ${fmtStamp(prev.closed_at)}-da bağlayıb, kassada ${money(prev.counted_cash)} saydı.` : ''}
          Növbəbaşı resepşn öz hesabı ilə girib kassanı sayır və növbəni açır — siz isə idarə panelindən izləyirsiniz.
          Rəhbərin kassanı özü aparması yalnız resepşn olmayanda (xəstəlik, boş növbə) məsləhətdir: pulu saxlayan ilə yoxlayan eyni adam olmasın.</p>
        <div class="row-actions">
          <a class="btn primary" href="#/dashboard" data-icon="dashboard">İdarə paneli</a>
          ${can('shift') ? `<button class="btn ghost" data-open data-icon="user">Növbəni özüm aparacam</button>` : ''}
        </div>
      </section>` : `
      <section class="card narrow shift-closed">
        <h2>Növbəni təhvil alın</h2>
        <p class="hint">${prev ? `Son növbəni <strong>${esc(prev.closed_by || '—')}</strong> ${fmtStamp(prev.closed_at)}-da bağlayıb.` : ''}
          Kassanı sayın və növbəni açın — girişlər, restoran, xərclər və əmək haqqı sizin növbənizə yazılacaq. Növbə adətən saat 08:00-da dəyişir.</p>
        ${can('shift') ? `<button class="btn primary" data-open data-icon="swap">Növbəni təhvil al${data.suggested_opening_cash != null ? ` · kassada ${money(data.suggested_opening_cash)}` : ''}</button>`
          : '<p class="muted">Növbəni açmaq üçün icazəniz yoxdur.</p>'}
      </section>`}
      ${handoverHtml(data, false)}
      ${shiftList(list)}
    </div>`;
  el.querySelector('[data-open]')?.addEventListener('click', async () => {
    if (boss && !(await confirmDialog('Növbə sizin adınıza açılacaq və kassaya siz cavabdeh olacaqsınız. Resepşn gələndə növbəni bağlayıb ona təhvil verin.', { title: 'Növbəni özünüz aparırsınız?', icon: 'user', tone: 'warn', ok: 'Bəli, açıram' }))) return;
    openShiftDialog(data.suggested_opening_cash, prev);
  });
  wireList(el);
  wireHandover(el, data, false);
}

// ------------------------------------------------------------------ someone else is on duty
async function otherShiftState(el, ctx, data) {
  const list = await get('/shifts').catch(() => []);
  if (!ctx.isCurrent()) return;
  const sh = data.shift;
  el.innerHTML = `
    <div class="page">
      <header class="page-head"><div><h1>Növbə</h1><p class="sub">Davam edən növbə var.</p></div></header>
      <section class="duty open">
        <div class="duty-main"><span class="duty-avatar" aria-hidden="true">${esc(initials(personName(sh.opened_by)))}</span>
          <div><div class="duty-label">Hazırda növbədə</div><div class="duty-who">${person(sh.opened_by, sh.opened_by_group)}</div></div></div>
        <dl class="duty-facts">
          <div><dt>Açılıb</dt><dd>${fmtStamp(sh.opened_at)}</dd></div>
          <div><dt>Müddət</dt><dd>${spanText(sh.opened_at)}</dd></div>
        </dl>
      </section>
      <section class="card narrow shift-closed">
        <h2>Bu növbə sizin deyil</h2>
        <p class="hint">Növbənin cədvəlini və kassasını yalnız növbədəki işçi və rəhbərlik görür. Bu müddətdə pul yaza bilməzsiniz.
          Vaxtınız çatanda ${esc(sh.opened_by || 'həmin işçi')} növbəni bağlayır, siz kassanı sayıb təhvil alırsınız.
          ${esc(sh.opened_by || 'O')} növbəni bağlamadan gedibsə, aşağıdakı düymə ilə təhvil alın.</p>
        ${can('shift') ? '<button class="btn" data-takeover data-icon="swap">Növbəni təhvil al</button>' : ''}
      </section>
      ${handoverHtml({ in_house: data.in_house, in_house_booked: data.in_house_booked }, false)}
      ${shiftList(list)}
    </div>`;
  el.querySelector('[data-takeover]')?.addEventListener('click', () => takeoverDialog(sh));
  wireList(el);
}

// ------------------------------------------------------------------ who is on duty
const person = (name, group) => (name
  ? `<strong>${esc(personName(name))}</strong>${group ? ` <span class="muted">· ${esc(group)}</span>` : ''}`
  : '<span class="muted" title="Növbə istifadəçi hesabları yaradılmamışdan əvvəl açılıb">naməlum</span>');
const spanText = (from, to) => {
  const min = Math.max(0, Math.round((new Date((to || nowStamp()).replace(' ', 'T')) - new Date(from.replace(' ', 'T'))) / 60000));
  return min >= 60 ? `${Math.floor(min / 60)} saat ${min % 60} dəq` : `${min} dəq`;
};

/** "Növbədə: hikmet · Resepşn · 08:00-dan · 5 saat" — whose shift this is, for the owner and the staff. */
/** "aynure" → "AY", "Hikmət Əliyev" → "HƏ"; "?" when unknown. */
const initials = (name) => {
  const w = String(name || '').trim().split(/[\s._-]+/).filter(Boolean);
  if (!w.length) return '?';
  return (w.length > 1 ? w[0][0] + w[1][0] : w[0].slice(0, 2)).toLocaleUpperCase('az');
};
export function dutyHtml(shift, data, s) {
  const open = !shift.closed_at;
  const last = shift.last_activity;
  return `
    <section class="duty ${open ? 'open' : ''}">
      <div class="duty-main">
        <span class="duty-avatar" aria-hidden="true">${esc(initials(personName(shift.opened_by)))}</span>
        <div>
          <div class="duty-label">${open ? 'Hazırda növbədə' : 'Növbəni aparıb'}</div>
          <div class="duty-who">${person(shift.opened_by, shift.opened_by_group)}</div>
        </div>
      </div>
      <dl class="duty-facts">
        <div><dt>Açılıb</dt><dd>${fmtStamp(shift.opened_at)}</dd></div>
        <div><dt>${open ? 'Müddət' : 'Bağlanıb'}</dt><dd>${open ? spanText(shift.opened_at) : `${fmtStamp(shift.closed_at)} · ${person(shift.closed_by, '')}`}</dd></div>
        ${open ? `<div><dt>Son əməliyyat</dt><dd>${last ? `${timeOf(last.at)}${last.by ? ` · ${esc(last.by)}` : ''}` : '<span class="muted">hələ yoxdur</span>'}</dd></div>` : ''}
        ${open && data.in_house ? `<div><dt>Oteldə</dt><dd>${data.in_house.length + (data.in_house_booked?.length || 0)} qonaq</dd></div>` : ''}
        <div><dt>Açılışda kassa</dt><dd>${money(s.opening_cash)}</dd></div>
      </dl>
    </section>`;
}

// ------------------------------------------------------------------ handover
/** Minutes from now to a "YYYY-MM-DD HH:MM" stamp (negative once it has passed). */
export const minutesUntil = (stamp) => Math.round((new Date(stamp.replace(' ', 'T')) - Date.now()) / 60000);
export function leftText(min) {
  const a = Math.abs(min);
  const t = a >= 60 ? `${Math.floor(a / 60)} saat${a % 60 ? ` ${a % 60} dəq` : ''}` : `${a} dəq`;
  return min < 0 ? `vaxtı ${t} keçib` : `${t} qalıb`;
}

/** Written without internet, not in the database yet. */
const waitBadge = (x) => (x.pending ? ' <span class="badge wait-badge" title="Hələ yalnız bu kompüterdədir, internet qayıdanda bazaya düşəcək">gözləyir</span>' : '');
/** The previous shift's handover note and the 12-hour guests still in the hotel. */
const ref = (g) => `data-id="${g.id}"${g.booked ? ' data-booked' : ''}`;
function handoverHtml(data, live) {
  const prev = data.previous;
  // 12-hour guests and guests with a reservation, whoever leaves first on top.
  const guests = [...(data.in_house || []), ...(data.in_house_booked || []).map((r) => ({ ...r, booked: true }))]
    .sort((a, b) => (a.due_at < b.due_at ? -1 : 1));
  const desk = live && can('checkinout');
  return `
    ${prev?.notes ? `
    <section class="card handover-note">
      <header class="card-head"><h2>Təhvil qeydi</h2><span class="spacer"></span>
        <span class="muted">Növbə #${prev.id} · ${esc(prev.closed_by) || '—'} · ${fmtStamp(prev.closed_at)}</span></header>
      <p>${esc(prev.notes)}</p>
    </section>` : ''}
    ${guests.length ? `
    <section class="card">
      <header class="card-head"><h2>${icon('clock')} Otaqlarda indi</h2><span class="count">${guests.length}</span><span class="spacer"></span>
        <span class="muted">vaxt nəzarəti · uzatma və çıxış buradan</span></header>
      <div class="inroom-grid">${guests.map((g) => {
        const m = minutesUntil(g.due_at);
        const total = Math.max(1, -minutesUntil(g.started_at) + m);
        const done = Math.min(100, Math.max(0, Math.round(((total - m) / total) * 100)));
        const tone = m < 0 ? 'late' : m <= 60 ? 'soon' : '';
        return `
        <div class="inroom ${tone}">
          <div class="inroom-head">
            <span class="room-chip st-occupied">${esc(g.room_number)}</span>
            <div class="inroom-who">${g.booked && !can('reservations.view') ? `<strong>${esc(g.guest_name)}</strong>`
                : `<button type="button" class="link-name" data-hact="details" ${ref(g)} title="Qonağın məlumatları, vəsiqəsi, ödənişləri">${esc(g.guest_name)}</button>`}${g.regular ? ' <span class="badge dm-badge" title="Daimi müştəri — tez-tez gələn qonaq">DM</span>' : ''}${waitBadge(g)}
              <span class="muted">${g.booked ? `${fmtStamp(g.started_at)} → ${fmtStamp(g.due_at)} · rezervasiya` : `${timeOf(g.started_at)} → ${fmtStamp(g.due_at)}`}</span></div>
          </div>
          <div class="inroom-bar" title="${done}% keçib"><i style="width:${done}%"></i></div>
          <div class="inroom-foot">
            <span class="inroom-left">${leftText(m)}</span>
            ${g.due > 0 ? `<span class="neg strong" title="Ödənilməmiş məbləğ">borc ${money(g.due)}</span>` : ''}
            ${desk ? `<span class="inroom-acts"><button class="btn small ghost" data-hact="extend" ${ref(g)}>Uzat</button>
              <button class="btn small" data-hact="out" ${ref(g)}>Çıxış</button></span>` : ''}
          </div>
        </div>`;
      }).join('')}</div>
    </section>` : ''}`;
}

function wireHandover(el, data, live, rate = () => undefined) {
  const find = (id) => (data.in_house || []).find((g) => g.id === Number(id));
  el.querySelectorAll('[data-hact]').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.booked !== undefined) {
      if (b.dataset.hact === 'details') { location.hash = `#/reservations/${b.dataset.id}`; return; }
      try {
        const r = await get(`/reservations/${b.dataset.id}`);
        if (b.dataset.hact === 'extend') openReservationExtend(r); else openCheckout(r);
      } catch (e) { toast(e.message, 'error'); }
      return;
    }
    const g = find(b.dataset.id);
    if (b.dataset.hact === 'details') openStayDetails(g.id);
    else if (b.dataset.hact === 'extend') openStayExtend(g, rate(g.room_id));
    else checkoutStay(g);
  }));
}

function shiftList(list) {
  if (!list.length) return '';
  return `
    <section class="card">
      <header class="card-head"><h2>${can('finance') ? 'Keçmiş növbələr' : 'Mənim növbələrim'}</h2><span class="count">${list.length}</span></header>
      <div class="table-wrap"><table data-page class="table compact">
        <thead><tr><th>#</th><th>Açıldı</th><th>Bağlandı</th><th class="num">Giriş</th><th class="num">Gəlir</th><th class="num">Xərc + Ə/H</th><th class="num">Xalis</th><th class="num" title="Növbəni alanın saydığı pul ilə əvvəlki növbənin bağlanışda saydığı pulun fərqi">Təhvil fərqi</th><th class="num" title="Bütün növbələrdə sayılan − olmalı">Kassa fərqi</th></tr></thead>
        <tbody>${list.map((s) => `
          <tr data-href="#/shift/${s.id}">
            <td class="muted">${s.id}</td>
            <td>${fmtStamp(s.opened_at)} <span class="muted">${esc(personName(s.opened_by))}</span></td>
            <td>${s.closed_at ? `${fmtStamp(s.closed_at)} <span class="muted">${esc(s.closed_by || '')}</span>` : '<span class="badge st-checked_in">açıq</span>'}</td>
            <td class="num">${s.stays}</td>
            <td class="num">${money(s.income)}</td>
            <td class="num">${money(s.expenses)}</td>
            <td class="num">${money(s.net)}</td>
            <td class="num ${s.handover_diff < 0 ? 'neg' : s.handover_diff > 0 ? 'pos' : ''}">${s.handover_diff == null ? '—' : s.handover_diff === 0 ? '✓' : money(s.handover_diff)}</td>
            <td class="num ${s.difference < 0 ? 'neg' : s.difference > 0 ? 'pos' : ''}">${s.difference == null ? '—' : s.difference === 0 ? '✓' : money(s.difference)}</td>
          </tr>`).join('')}</tbody>
      </table></div>
    </section>`;
}

function wireList(el) {
  el.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
}

// ------------------------------------------------------------------ the sheet

function sheetView(el, data, rooms, { live }) {
  const { shift, stays, restaurant, expenses, wages, summary: s } = data;
  const rate = (roomId) => rooms.find((r) => r.id === roomId)?.rate;
  const now = nowStamp();
  const desk = live && can('checkinout');
  const cashier = live && can('shift');
  // Blind count: no totals until the drawer has been counted.
  const blind = s.income == null;
  const later = '<span class="muted">bağlananda</span>';
  const cell = (v) => (v ? money(v).replace(/\s\S+$/, '') : '');
  const rows = [...stays, ...restaurant.map((t) => ({ restaurantOnly: true, ...t }))];

  const stayRow = (x, i) => {
    if (x.restaurantOnly) {
      return `
        <tr class="res-row ${x.voided ? 'voided' : ''}">
          <td class="muted">${i + 1}</td>
          <td colspan="5"><span class="tx tx-income">Restoran</span> ${esc(x.description) || '<span class="muted">otaqsız satış</span>'} <span class="muted">${timeOf(x.created_at)}</span></td>
          <td></td><td></td>
          <td class="num">${x.method === 'cash' ? cell(x.amount) : ''}</td>
          <td class="num">${x.method !== 'cash' ? cell(x.amount) : ''}</td>
          <td class="num strong">${cell(x.amount)}</td>
          <td></td>
          <td class="actions noprint">${waitBadge(x)}${cashier && !x.voided && !x.pending ? `<button class="icon-btn" title="Ləğv et" data-void-tx="${x.id}">${icon('close')}</button>` : ''}</td>
        </tr>`;
    }
    const overdue = x.status === 'in' && x.due_at <= now;
    const out = x.status === 'out'
      ? `<span class="badge st-checked_out" title="Çıxış edib">ÇXS</span> ${timeOf(x.ended_at)}`
      : x.status === 'void' ? '<span class="badge st-cancelled">ləğv</span>'
        : `<span class="${overdue ? 'neg strong' : 'muted'}" title="${overdue ? 'Çıxış vaxtı keçib' : 'Çıxış vaxtı'}">${timeOf(x.due_at)}${overdue ? ' !' : ''}</span>`;
    const phone = x.phone && !(x.regular && /^dm$/i.test(x.phone.trim())) ? esc(x.phone) : '';
    return `
      <tr class="${x.status === 'void' ? 'voided' : ''} ${overdue ? 'overdue' : ''}">
        <td class="muted">${i + 1}</td>
        <td><button type="button" class="link-name" data-act="details" data-id="${x.id}" title="Qonağın məlumatları, vəsiqəsi, ödənişləri və sifarişləri">${esc(x.guest_name)}</button>${x.orders?.length ? ` <button type="button" class="order-pill" data-act="details" data-id="${x.id}" title="Nə sifariş edib">${icon('utensils')}${x.orders.length}</button>` : ''}${waitBadge(x)}${x.earlier_shift ? ' <span class="muted" title="Əvvəlki növbədə giriş edib">· əvvəlki növbə</span>' : ''}${x.notes ? `<div class="muted small">${esc(x.notes)}</div>` : ''}</td>
        <td class="num">${x.persons}</td>
        <td>${x.regular ? '<span class="badge dm-badge" title="Daimi müştəri — tez-tez gələn qonaq">DM</span> ' : ''}${phone}</td>
        <td class="nowrap">${x.earlier_shift ? fmtShort(x.started_at.slice(0, 10)) + ' ' : ''}${timeOf(x.started_at)} → ${out}</td>
        <td><span class="room-chip small ${x.status === 'in' ? 'st-occupied' : 'st-past'}">${esc(x.room_number)}</span></td>
        <td class="num">${cell(x.room_cash)}</td>
        <td class="num">${cell(x.room_pos + x.room_transfer)}</td>
        <td class="num ${x.orders?.length ? 'clickable' : ''}" ${x.orders?.length ? `data-act="details" data-id="${x.id}" title="Sifarişlərə bax"` : ''}>${cell(x.res_cash)}</td>
        <td class="num ${x.orders?.length ? 'clickable' : ''}" ${x.orders?.length ? `data-act="details" data-id="${x.id}" title="Sifarişlərə bax"` : ''}>${cell(x.res_pos + x.res_transfer)}</td>
        <td class="num strong">${cell(x.total)}</td>
        <td class="num ${x.due > 0 ? 'neg' : ''}">${x.due > 0 ? cell(x.due) : ''}</td>
        <td class="actions noprint">${desk && x.status !== 'void' ? `
          ${x.due > 0 ? `<button class="btn small" data-act="pay" data-id="${x.id}">Ödə</button>` : ''}
          ${cashier ? `<button class="btn small ghost" data-act="res" data-id="${x.id}" title="Restoran">+Res</button>` : ''}
          ${x.pending ? '' : `<button class="icon-btn" title="Düzəliş" data-act="edit" data-id="${x.id}">✎</button>
          <button class="icon-btn" title="Ləğv et" data-act="void" data-id="${x.id}">${icon('close')}</button>`}` : ''}</td>
      </tr>`;
  };

  const totals = stays.filter((x) => x.status !== 'void').reduce((t, x) => {
    t.rc += x.room_cash; t.rp += x.room_pos + x.room_transfer; t.sc += x.res_cash; t.sp += x.res_pos + x.res_transfer; t.due += Math.max(0, x.due);
    return t;
  }, { rc: 0, rp: 0, sc: 0, sp: 0, due: 0 });
  for (const t of restaurant.filter((t) => !t.voided)) { if (t.method === 'cash') totals.sc += t.amount; else totals.sp += t.amount; }

  const txList = (list, label) => `
    <ul class="list exp-list">${list.map((t) => `
      <li class="${t.voided ? 'voided' : ''}">
        <div class="grow"><div class="name">${esc(t.description || t.category)}</div>
          <div class="meta">${[t.category !== label ? esc(t.category) : '', SHIFT_METHODS[t.method] || '', whoText(t)].filter(Boolean).join(' · ')}</div></div>
        <strong class="num">${money(t.amount)}</strong>
        ${waitBadge(t)}${cashier && !t.voided && !t.pending ? `<button class="icon-btn noprint" title="Ləğv et" data-void-tx="${t.id}">${icon('close')}</button>` : ''}
      </li>`).join('')}</ul>`;

  el.innerHTML = `
    <div class="page sheet-page">
      ${live ? '' : '<a href="#/shift" class="back noprint" data-icon="back">Növbə</a>'}
      <header class="page-head">
        <div>
          <h1>Növbə #${shift.id} ${shift.closed_at ? '<span class="badge st-checked_out">bağlanıb</span>' : '<span class="badge st-checked_in">açıq</span>'}</h1>
          <p class="sub">${fmtStamp(shift.opened_at)}${shift.closed_at ? ` – ${fmtStamp(shift.closed_at)}` : ''}</p>
        </div>
        <div class="btn-row noprint quick">
          ${desk ? '<button class="btn primary" data-new-stay data-icon="plus">Giriş</button>' : ''}
          ${cashier ? `<button class="btn" data-res data-icon="utensils">Restoran</button>
            <button class="btn" data-exp data-icon="receipt">Xərc</button>
            <button class="btn" data-wage data-icon="coins">Əmək haqqı</button>
            <button class="btn" data-move data-icon="cash" title="Rəhbərə verilən və ya kassaya qoyulan nağd">Kassadan pul</button>` : ''}
          ${shift.closed_at && can('finance') ? '<button class="btn" data-recount data-icon="cash">Sayılanı düzəlt</button>' : ''}
          <span class="tb-sep" aria-hidden="true"></span>
          ${exportMenu()}
          ${cashier ? '<button class="btn danger-outline" data-close-shift data-icon="lock">Növbəni bağla</button>' : ''}
        </div>
      </header>
      ${dutyHtml(shift, data, s)}
      <div class="print-only print-head"><h2>${esc(settings.hotel_name)}</h2><p>Növbə #${shift.id} · ${fmtStamp(shift.opened_at)}${shift.closed_at ? ` – ${fmtStamp(shift.closed_at)}` : ''}</p></div>

      <section class="stats">
        ${blind ? `<div class="stat"><span>Girişlər</span><strong>${s.stays}</strong><em>otaq POS ${money(s.room_by.card)} · restoran POS ${money(s.restaurant_by.card)}</em></div>` : `
        <div class="stat"><span>Otaq</span><strong class="money">${money(s.room)}</strong><em>${s.stays} giriş · POS ${money(s.room_by.card)}</em></div>
        <div class="stat"><span>Restoran</span><strong class="money">${money(s.restaurant)}</strong><em>POS ${money(s.restaurant_by.card)}</em></div>
        <div class="stat good"><span>Yekun gəlir</span><strong class="money">${money(s.income)}</strong><em>bütün ödəmə üsulları</em></div>
        <div class="stat warn"><span>Xərc + Ə/H</span><strong class="money">${money(s.expenses + s.wages)}</strong><em>xərc ${money(s.expenses)} · Ə/H ${money(s.wages)}</em></div>`}
        ${s.expected_cash == null
          ? `<div class="stat"><span>Kassa</span><strong class="money">${money(s.opening_cash)}</strong><em>açılışda · kor sayım: cəmlər bağlananda görünəcək</em></div>`
          : `<div class="stat"><span>Kassada olmalı</span><strong class="money">${money(s.expected_cash)}</strong><em>nağd, açılış ${money(s.opening_cash)} daxil</em></div>`}
        ${s.counted_cash != null ? `<div class="stat ${s.difference < 0 ? 'bad' : ''}"><span>Sayılan nağd</span><strong class="money">${money(s.counted_cash)}</strong><em>${s.difference === 0 ? 'düz gəlir ✓' : s.difference < 0 ? `kəsir ${money(-s.difference)}` : `artıq ${money(s.difference)}`}</em></div>` : ''}
      </section>
      ${s.later_change ? `<div class="alert warn">${icon('info')}<div><strong>Bağlanandan sonra dəyişib</strong><div>Bu növbənin yazılarında kassa sayılandan sonra ${money(s.later_change)} nağd dəyişiklik edilib. Kassa fərqi bağlanan andakı kimi saxlanılır.</div></div></div>` : ''}
      ${data.count_changes?.length ? `<div class="alert warn">${icon('info')}<div><strong>Sayılan nağd düzəldilib</strong>${data.count_changes.map((c) => `<div>${fmtStamp(c.at)} · ${esc(personName(c.by))}: ${money(c.old_value)} → ${money(c.new_value)} · ${esc(c.reason)}</div>`).join('')}</div></div>` : ''}

      ${live ? handoverHtml(data, true) : ''}
      ${live && data.debts?.length ? `<section class="card"><header class="card-head"><h2>${icon('alert')} Borcla çıxanlar</h2><span class="count">${data.debts.length}</span></header>${debtList(data.debts, desk)}</section>` : ''}

      <div class="sheet-grid">
        <section class="card sheet-card">
          <header class="card-head"><h2>${icon('receipt')} Girişlər və satışlar</h2><span class="count">${s.stays}</span><span class="spacer"></span>
            <span class="muted">bu növbənin pul cədvəli · qonağa basın — məlumatları, vəsiqə, ödənişlər</span></header>
          ${rows.length ? `<div class="table-wrap"><table data-page class="table compact sheet">
            <thead>
              <tr><th>#</th><th>Ad Soyad</th><th class="num">Nəf</th><th>Nömrə</th><th>Giriş → çıxış</th><th>Otaq</th>
                <th class="num">Otaq nağd</th><th class="num">Otaq POS</th><th class="num">Res nağd</th><th class="num">Res POS</th><th class="num">Cəmi</th><th class="num">Borc</th><th class="noprint"></th></tr>
            </thead>
            <tbody>${rows.map(stayRow).join('')}</tbody>
            <tfoot ${blind ? 'hidden' : ''}><tr class="total"><td colspan="6">Cəmi</td>
              <td class="num">${cell(totals.rc)}</td><td class="num">${cell(totals.rp)}</td><td class="num">${cell(totals.sc)}</td><td class="num">${cell(totals.sp)}</td>
              <td class="num">${cell(totals.rc + totals.rp + totals.sc + totals.sp)}</td><td class="num neg">${cell(totals.due)}</td><td class="noprint"></td></tr></tfoot>
          </table></div>` : empty(live ? 'Hələ giriş yoxdur. "Giriş" düyməsi ilə başlayın.' : 'Bu növbədə giriş olmayıb')}
        </section>

        <aside class="sheet-side">
          <section class="card">
            <header class="card-head"><h2>Xərclər</h2><span class="spacer"></span><strong>${blind ? '' : money(s.expenses)}</strong></header>
            ${expenses.length ? txList(expenses, '') : empty('Xərc yoxdur')}
          </section>
          <section class="card">
            <header class="card-head"><h2>Əmək haqqı</h2><span class="spacer"></span><strong>${blind ? '' : money(s.wages)}</strong></header>
            ${wages.length ? txList(wages, 'Əmək haqqı') : empty('Əmək haqqı verilməyib')}
          </section>
          ${data.cash_moves?.length ? `<section class="card">
            <header class="card-head"><h2>Kassadan verilən</h2></header>
            <ul class="list exp-list">${data.cash_moves.map((m) => `<li class="${m.voided ? 'voided' : ''}"><div class="grow"><div class="name">${esc(m.note)}</div>
              <div class="meta">${m.kind === 'out' ? 'rəhbərə verilib' : 'kassaya qoyulub'} · ${timeOf(m.at)} · ${esc(personName(m.by))}</div></div><strong class="num">${m.kind === 'out' ? '−' : '+'}${money(m.amount)}</strong>
              ${cashier && !m.voided ? `<button class="icon-btn noprint" title="Ləğv et" data-void-move="${m.id}">${icon('close')}</button>` : ''}</li>`).join('')}</ul>
          </section>` : ''}
          <section class="card summary-card">
            <header class="card-head"><h2>Yekun</h2></header>
            <dl class="bill">${blind ? `<dt>Gəlir, xərc, xalis</dt><dd>${later}</dd></dl><dl class="bill">` : `
              <dt>Otaq</dt><dd>${money(s.room)}</dd>
              <dt>Restoran</dt><dd>${money(s.restaurant)}</dd>
              ${s.other_income ? `<dt>Digər gəlir</dt><dd>${money(s.other_income)}</dd>` : ''}
              ${s.reservations ? `<dt>Rezervasiya ödənişləri</dt><dd>${money(s.reservations)}</dd>` : ''}
              <dt class="strong">Yekun</dt><dd class="strong">${money(s.income)}</dd>
              <dt>Xərclər (rasxod)</dt><dd>− ${money(s.expenses)}</dd>
              <dt>Əmək haqqı</dt><dd>− ${money(s.wages)}</dd>
              <dt class="strong">Xalis</dt><dd class="strong">${money(s.net)}</dd>`}
            </dl>
            <dl class="bill">
              <dt>Açılışda kassa</dt><dd>${money(s.opening_cash)}</dd>
              ${s.expected_cash == null ? '<dt class="muted">Kassada olmalı</dt><dd class="muted">bağlananda</dd>' : `
              <dt>Nağd mədaxil</dt><dd>+ ${money(s.in_by.cash)}</dd>
              <dt>Nağd məxaric</dt><dd>− ${money(s.out_by.cash)}</dd>
              ${s.taken_out ? `<dt>Rəhbərə verilib</dt><dd>− ${money(s.taken_out)}</dd>` : ''}${s.put_in ? `<dt>Kassaya qoyulub</dt><dd>+ ${money(s.put_in)}</dd>` : ''}
              <dt class="strong">Kassada olmalı</dt><dd class="strong">${money(s.expected_cash)}</dd>`}
              <dt>POS terminal</dt><dd>${money(s.in_by.card - s.out_by.card)}</dd>
              <dt>Köçürmə (karta)</dt><dd>${money(s.in_by.transfer - s.out_by.transfer)}</dd>
              ${s.in_by.other || s.out_by.other ? `<dt>Digər üsul (köhnə yazılar)</dt><dd>${money(s.in_by.other - s.out_by.other)}</dd>` : ''}
            </dl>
            ${shift.notes ? `<p class="notes">${esc(shift.notes)}</p>` : ''}
          </section>
        </aside>
      </div>
    </div>`;

  const stayOf = (id) => stays.find((x) => x.id === Number(id));
  if (live) wireHandover(el, data, true, rate);
  const actions = {
    pay: (x) => openStayPayment(x),
    // The sales screen with this guest's bill. Somebody who has left pays at once: a sale without a room, under their name.
    res: (x) => { location.hash = x.status === 'in' ? `#/pos?stay_id=${x.id}` : `#/pos?place=${encodeURIComponent(`${x.room_number} · ${x.guest_name}`.slice(0, 40))}`; },
    extend: (x) => openStayExtend(x, rate(x.room_id)),
    out: (x) => checkoutStay(x),
    edit: (x) => editStay(x),
    void: (x) => voidStay(x),
    details: (x) => openStayDetails(x.id),
  };
  el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => actions[b.dataset.act](stayOf(b.dataset.id))));
  el.querySelectorAll('[data-void-tx]').forEach((b) => b.addEventListener('click', () => {
    const t = [...restaurant, ...expenses, ...wages].find((x) => x.id === Number(b.dataset.voidTx));
    voidTransaction(t);
  }));
  el.querySelector('[data-new-stay]')?.addEventListener('click', () => openStayForm());
  el.querySelector('[data-res]')?.addEventListener('click', () => { location.hash = '#/pos'; });
  el.querySelector('[data-exp]')?.addEventListener('click', () => openShiftExpense());
  el.querySelector('[data-wage]')?.addEventListener('click', () => openWage());
  el.querySelector('[data-move]')?.addEventListener('click', () => openCashMove());
  el.querySelector('[data-recount]')?.addEventListener('click', () => openCountFix(shift));
  el.querySelectorAll('[data-void-move]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog('Bu yazı ləğv edilsin?', { title: 'Yazını ləğv et', ok: 'Ləğv et', danger: true, icon: 'ban' }))) return;
    try { await post(`/shift/cash-move/${b.dataset.voidMove}/void`); toast('Ləğv edildi'); window.dispatchEvent(new Event('data-changed')); } catch (e) { toast(e.message, 'error'); }
  }));
  if (live && data.debts) wireDebts(el, data.debts);
  el.querySelector('[data-close-shift]')?.addEventListener('click', () => closeShiftDialog(s));
  el.querySelector('[data-print]').addEventListener('click', () => window.print());
  el.querySelector('[data-excel]').addEventListener('click', () => downloadExcel(data));
}

// ------------------------------------------------------------------ Excel download
const downloadExcel = (data) => saveXlsx(shiftSheet(data, { hotel: settings.hotel_name, currency: settings.currency, methods: SHIFT_METHODS, who: personName }),
  `novbe-${data.shift.id}-${data.shift.opened_at.slice(0, 10)}.xlsx`);
