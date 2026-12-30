// İdarə paneli: the owner's / manager's first page. Who is on duty and how the shift is going, rooms and
// guests now, money today / this month / last 7 days, recent shifts with cash gaps, what needs attention,
// and the latest entries with who made them.
import { get } from '../api.js';
import { esc, money, fmtLong, fmtShort, fmtStamp, timeOf, TX_LABEL, METHODS } from '../ui.js';
import { icon } from '../icons.js';
import { dutyHtml } from './shift.js';

const signed = (c) => `<span class="${c < 0 ? 'neg' : c > 0 ? 'pos' : ''}">${c > 0 ? '+' : ''}${money(c)}</span>`;
const kpi = (ic, label, value, sub = '', tone = '') => `
  <div class="kpi ${tone}">
    <span class="kpi-ico">${icon(ic)}</span>
    <div><span class="kpi-label">${label}</span><strong>${value}</strong>${sub ? `<em>${sub}</em>` : ''}</div>
  </div>`;
const ALERT_ICON = { room_waiting: 'broom', room_late: 'broom', room_arriving: 'broom', room_ready: 'check', overdue: 'clock', debt: 'wallet', cash: 'cash', handover: 'swap', long: 'alert', noshift: 'lock', dirty: 'broom' };
const ROOM_STATE = { occupied: 'Dolu', free: 'Boş', dirty: 'Çirkli', out_of_order: 'Xidmətdən kənar' };

export async function dashboardPage(el, ctx) {
  const d = await get('/dashboard');
  if (!ctx.isCurrent()) return;
  const sh = d.shift;
  const m = sh?.summary;
  const occ = d.rooms.total ? Math.round((d.rooms.occupied / d.rooms.total) * 100) : 0;
  const maxDay = Math.max(1, ...d.money.week.map((w) => Math.max(w.income, w.expenses)));

  el.innerHTML = `
    <div class="page dashboard">
      <header class="page-head">
        <div><h1>İdarə paneli</h1><p class="sub">${fmtLong(d.now.slice(0, 10))} · ${timeOf(d.now)}</p></div>
      </header>

      <section class="card now-shift">
        <header class="card-head">
          <h2>${icon('clock')} ${sh ? `İndiki növbə #${sh.id}` : 'Növbə'}</h2>
          ${sh ? `<a class="btn small" href="#/shift">Növbəyə bax ${icon('arrow')}</a>` : ''}
        </header>
        ${sh ? `
          ${dutyHtml(sh, { summary: m, in_house: Array(d.guests.stays + d.guests.reservations).fill(0) }, sh)}
          <div class="kpis">
            ${kpi('trend', 'Növbədə gəlir', money(m.income), `otaq ${money(m.room)} · restoran ${money(m.restaurant)}`, 'good')}
            ${kpi('receipt', 'Xərc + Ə/H', money(m.expenses + m.wages), `xərc ${money(m.expenses)} · ə/h ${money(m.wages)}`, 'warn')}
            ${kpi('cash', 'Kassada olmalı', money(m.expected_cash), `açılış ${money(m.opening_cash)} · POS ${money(m.in_by.card)}`)}
            ${kpi('swap', 'Təhvil', m.handover_diff == null ? '—' : m.handover_diff === 0 ? 'düz ✓' : signed(m.handover_diff), 'açılışda sayılan − əvvəlki')}
          </div>`
        : `<p class="empty-line">${icon('lock')} Hazırda açıq növbə yoxdur. Resepşn növbəni təhvil alanda burada görünəcək.</p>`}
      </section>

      <section class="kpis top">
        ${kpi('bed', 'Doluluq', `${d.rooms.occupied} <small>/ ${d.rooms.total}</small>`, `${occ}% · ${d.rooms.free} boş otaq hazırdır`)}
        ${kpi('users', 'Oteldə', d.guests.stays + d.guests.reservations, `${d.guests.stays} saatlıq · ${d.guests.reservations} bron`)}
        ${kpi('clock', 'Vaxtı bitən', d.guests.overdue, `${d.guests.soon} qonağın 1 saatdan az qalıb`, d.guests.overdue ? 'bad' : '')}
        ${kpi('login', 'Bu gün gələn / gedən', `${d.guests.arrivals} / ${d.guests.departures}`, 'bronlar üzrə')}
        ${kpi('broom', 'Çirkli otaq', d.rooms.dirty, `${d.rooms.out_of_order} xidmətdən kənar`, d.rooms.dirty ? 'warn' : '')}
      </section>

      <div class="dash-grid">
        <section class="card">
          <header class="card-head"><h2>${icon('wallet')} Pul</h2><a class="btn small ghost" href="#/money">Maliyyə ${icon('arrow')}</a></header>
          <div class="money-rows">
            <div><span>Bu gün</span><strong>${money(d.money.today.income)}</strong><em>xərc ${money(d.money.today.expenses)} · xalis ${signed(d.money.today.income - d.money.today.expenses)}</em></div>
            <div><span>Bu ay</span><strong>${money(d.money.month.income)}</strong><em>xərc ${money(d.money.month.expenses)} · xalis ${signed(d.money.month.income - d.money.month.expenses)}</em></div>
          </div>
          <div class="dash-bars" role="img" aria-label="Son 7 günün gəliri və xərci">
            ${d.money.week.map((w) => `
              <div class="bar-day" title="${fmtShort(w.date)}: gəlir ${money(w.income)}, xərc ${money(w.expenses)}">
                <div class="bar-pair">
                  <i class="bar in" style="height:${Math.round((w.income / maxDay) * 100)}%"></i>
                  <i class="bar out" style="height:${Math.round((w.expenses / maxDay) * 100)}%"></i>
                </div>
                <span>${fmtShort(w.date)}</span>
              </div>`).join('')}
          </div>
          <p class="legend"><i class="bar in"></i> gəlir <i class="bar out"></i> xərc · son 7 gün</p>
        </section>

        <section class="card">
          <header class="card-head"><h2>${icon('alert')} Diqqət</h2><span class="count">${d.alerts.length}</span></header>
          ${d.alerts.length ? `<ul class="alert-list">${d.alerts.map((a) => `
            <li class="lvl-${a.level}">
              <span class="a-ico">${icon(ALERT_ICON[a.kind] || 'info')}</span>
              ${a.href ? `<a href="${a.href}">${esc(a.text)}</a>` : `<span>${esc(a.text)}</span>`}
              ${a.amount != null ? `<strong class="num">${a.kind === 'debt' || a.kind === 'left_debt' ? `<span class="neg">${money(a.amount)}</span>` : signed(a.amount)}</strong>` : ''}
            </li>`).join('')}</ul>`
          : `<p class="empty-line">${icon('check')} Hər şey qaydasındadır.</p>`}
        </section>
      </div>

      <section class="card">
        <header class="card-head"><h2>${icon('rooms')} Otaqlar</h2><a class="btn small ghost" href="#/map">Xəritə ${icon('arrow')}</a></header>
        <div class="room-dots">${d.room_state.map((r) => `<span class="rd rd-${r.state}" title="${esc(r.number)}: ${ROOM_STATE[r.state] || r.state}">${esc(r.number)}</span>`).join('')}</div>
        <p class="legend">${Object.entries(ROOM_STATE).map(([k, v]) => `<span class="rd rd-${k} mini"></span> ${v}`).join(' ')}</p>
      </section>

      <div class="dash-grid">
        <section class="card">
          <header class="card-head"><h2>${icon('chart')} Son növbələr</h2><a class="btn small ghost" href="#/shift-report">Hesabat ${icon('arrow')}</a></header>
          ${d.recent_shifts.length ? `<div class="table-wrap"><table class="table compact">
            <thead><tr><th>#</th><th>Kim</th><th>Bağlandı</th><th class="num">Gəlir</th><th class="num">Təhvil</th><th class="num">Kassa</th></tr></thead>
            <tbody>${d.recent_shifts.map((s) => `
              <tr data-href="#/shift/${s.id}">
                <td class="muted">${s.id}</td>
                <td>${esc(s.opened_by || s.closed_by || '—')}</td>
                <td>${fmtStamp(s.closed_at)}</td>
                <td class="num">${money(s.income)}</td>
                <td class="num">${s.handover_diff == null ? '—' : s.handover_diff === 0 ? '✓' : signed(s.handover_diff)}</td>
                <td class="num">${s.difference == null ? '—' : s.difference === 0 ? '✓' : signed(s.difference)}</td>
              </tr>`).join('')}</tbody></table></div>`
          : '<p class="empty-line">Hələ bağlanmış növbə yoxdur.</p>'}
        </section>

        <section class="card">
          <header class="card-head"><h2>${icon('activity')} Son əməliyyatlar</h2></header>
          ${d.activity.length ? `<ul class="feed">${d.activity.map((t) => `
            <li class="${t.voided ? 'voided' : ''} ${t.type === 'charge' ? 'charge' : ''}" ${t.type === 'charge' ? 'title="Hesablama — qonağın hesabına yazılıb, pul deyil"' : ''}>
              <span class="f-time">${timeOf(t.created_at)}</span>
              <span class="f-what"><strong>${esc(t.category || TX_LABEL[t.type] || t.type)}</strong>
                <span class="muted">${esc(t.description || '')}${t.method ? ` · ${METHODS[t.method] || t.method}` : ''}</span></span>
              <span class="f-who">${esc(t.created_by || '—')}</span>
              <strong class="num ${t.type === 'expense' || t.type === 'refund' ? 'neg' : ''}">${t.type === 'expense' || t.type === 'refund' ? '−' : ''}${money(t.amount)}</strong>
            </li>`).join('')}</ul>`
          : '<p class="empty-line">Hələ əməliyyat yoxdur.</p>'}
        </section>
      </div>
    </div>`;
  el.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
  // Live: refresh every minute while the page is open.
  clearTimeout(dashboardPage.timer);
  dashboardPage.timer = setTimeout(() => { if (ctx.isCurrent()) window.dispatchEvent(new Event('data-changed')); }, 60000);
}
