import { get } from '../api.js';
import { esc, money, today, addDays, isDate, fmtDate, fmtShort, TX_LABEL, METHODS, empty, can, whoText, timeOf, personName } from '../ui.js';
import { icon } from '../icons.js';
import { openCashEntry, voidTransaction } from '../actions.js';
import { debtList, wireDebts } from '../stays.js';

/** The period as one drop-down ("Bu ay"); a range typed into the dates shows as "Seçilmiş tarixlər". */
export function periodSelect(P, active) {
  return `<label class="period-select">${icon('calendar')}<select data-period aria-label="Dövr">
    ${active ? '' : '<option value="" selected>Seçilmiş tarixlər</option>'}
    ${Object.entries(P).map(([k, [label]]) => `<option value="${k}" ${k === active ? 'selected' : ''}>${label}</option>`).join('')}
  </select></label>`;
}

export function presets(t) {
  const [y, m] = t.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  const monthStart = `${y}-${pad(m)}-01`;
  const prevMonthEnd = addDays(monthStart, -1);
  const wd = (new Date(t + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday = 0
  return {
    today: ['Bu gün', t, t],
    yesterday: ['Dünən', addDays(t, -1), addDays(t, -1)],
    week: ['Bu həftə', addDays(t, -wd), t],
    month: ['Bu ay', monthStart, t],
    last_month: ['Keçən ay', prevMonthEnd.slice(0, 8) + '01', prevMonthEnd],
    year: ['Bu il', `${y}-01-01`, t],
  };
}

export async function moneyPage(el, ctx) {
  const t = today();
  const P = presets(t);
  let from = isDate(ctx.query.from) ? ctx.query.from : P.month[1];
  let to = isDate(ctx.query.to) ? ctx.query.to : P.month[2];
  if (to < from) [from, to] = [to, from];
  const type = TX_LABEL[ctx.query.type] ? ctx.query.type : '';
  const showVoided = ctx.query.voided === '1';

  const [s, txs] = await Promise.all([
    get(`/reports/summary?from=${from}&to=${to}`),
    get(`/transactions?from=${from}&to=${to}${type ? `&type=${type}` : ''}${showVoided ? '&include_voided=1' : ''}`),
  ]);
  if (!ctx.isCurrent()) return;

  const active = Object.entries(P).find(([, [, a, b]]) => a === from && b === to)?.[0];
  const breakdown = (obj, cls = '') => {
    const entries = Object.entries(obj).sort((a, b) => b[1] - a[1]);
    const max = Math.max(1, ...entries.map(([, v]) => v));
    return entries.length ? `<ul class="bars">${entries.map(([k, v]) => `
      <li><span class="bar-label">${esc(k || '—')}</span><span class="bar-track"><i class="${cls}" style="width:${(v / max) * 100}%"></i></span><span class="num">${money(v)}</span></li>`).join('')}</ul>`
      : empty('Bu dövrdə məlumat yoxdur');
  };
  const methods = Object.entries(s.cash.byMethod);
  const sign = (x) => (['refund', 'expense'].includes(x.type) ? '−' : x.type === 'charge' ? '' : '+');

  el.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div><h1>Maliyyə</h1><p class="sub">${fmtDate(from)}${from !== to ? ` – ${fmtDate(to)}` : ''}</p></div>
        <div class="btn-row">
          <button class="btn" data-income>+ Digər gəlir</button>
          <button class="btn primary" data-expense data-icon="receipt">Xərc</button>
        </div>
      </header>
      <div class="toolbar">
        ${periodSelect(P, active)}
        <div class="date-nav"><input type="date" value="${from}" data-from><span class="muted">—</span><input type="date" value="${to}" data-to></div>
      </div>

      <section class="stats">
        <div class="stat"><span>Dövriyyə</span><strong class="money">${money(s.revenue.total)}</strong><em>hesablamalar + digər gəlir</em></div>
        <div class="stat good"><span>Mədaxil</span><strong class="money">${money(s.cash.in)}</strong><em>alınan ödənişlər</em></div>
        <div class="stat warn"><span>Məxaric</span><strong class="money">${money(s.cash.out)}</strong><em>xərclər + qaytarmalar</em></div>
        <div class="stat ${s.net_cash < 0 ? 'bad' : ''}"><span>Xalis kassa</span><strong class="money">${money(s.net_cash)}</strong><em>mədaxil − məxaric</em></div>
        <div class="stat"><span>Doluluq</span><strong>${Math.round(s.occupancy.rate * 100)}%</strong><em>${s.occupancy.room_nights_available} otaq-gecədən ${s.occupancy.room_nights_sold}</em></div>
        <div class="stat"><span>Orta otaq qiyməti</span><strong class="money">${money(s.occupancy.adr)}</strong><em>satılan gecə üzrə</em></div>
      </section>

      <div class="cols-3">
        <section class="card"><header class="card-head"><h2>Kateqoriyalar üzrə dövriyyə</h2></header>${breakdown(s.revenue.byCategory, 'rev')}</section>
        <section class="card"><header class="card-head"><h2>Kateqoriyalar üzrə xərclər</h2></header>${breakdown(s.expenses.byCategory, 'exp')}</section>
        <section class="card"><header class="card-head"><h2>Ödəmə üsulları üzrə kassa</h2></header>
          ${methods.length ? `<ul class="list methods">${methods.map(([m, v]) => `
            <li><div class="grow"><div class="name">${METHODS[m] || esc(m)}</div><div class="meta">mədaxil ${money(v.in)} · məxaric ${money(v.out)}</div></div><strong class="num ${v.in - v.out < 0 ? 'neg' : ''}">${money(v.in - v.out)}</strong></li>`).join('')}</ul>`
            : empty('Bu dövrdə pul hərəkəti olmayıb')}
        </section>
      </div>

      ${s.by_source?.length ? `
      <section class="card">
        <header class="card-head"><h2>Bronlar mənbəyə görə</h2><span class="spacer"></span><span class="muted">bu dövrdə girişi olan</span></header>
        <ul class="list methods">${s.by_source.map((x) => `
          <li><div class="grow"><div class="name">${esc(x.source || 'Göstərilməyib')}</div><div class="meta">${x.count} bron</div></div><strong class="num">${money(x.amount)}</strong></li>`).join('')}</ul>
      </section>` : ''}

      ${s.outstanding.length ? `
      <section class="card">
        <header class="card-head"><h2>Açıq balanslar</h2><span class="count">${s.outstanding.length}</span><span class="spacer"></span><span class="muted">bütün tarixlər</span></header>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Qonaq</th><th>Otaq</th><th>Qalma</th><th>Status</th><th class="num">Balans</th></tr></thead>
          <tbody>${s.outstanding.map((r) => `
            <tr data-href="#/reservations/${r.id}">
              <td><strong>${esc(r.guest_name)}</strong></td><td>${esc(r.room_number)}</td>
              <td>${fmtShort(r.check_in)} → ${fmtShort(r.check_out)}</td>
              <td>${{ checked_in: 'Oteldə', checked_out: 'Çıxış edib', cancelled: 'Ləğv edilib', no_show: 'Gəlmədi' }[r.status]}</td>
              <td class="num ${r.due > 0 ? 'neg' : 'pos'}">${r.due > 0 ? `borc ${money(r.due)}` : `artıq ödəniş ${money(-r.due)}`}</td>
            </tr>`).join('')}</tbody>
        </table></div>
      </section>` : ''}

      ${s.stay_debts?.length ? `
      <section class="card">
        <header class="card-head"><h2>Borcla çıxanlar (12 saat)</h2><span class="count">${s.stay_debts.length}</span><span class="spacer"></span><strong class="neg">${money(s.stay_debts.reduce((a, x) => a + x.due, 0))}</strong></header>
        ${debtList(s.stay_debts, can('checkinout'))}
      </section>` : ''}

      ${s.cash_moves?.length ? `
      <section class="card">
        <header class="card-head"><h2>Kassadan rəhbərə verilən</h2><span class="count">${s.cash_moves.length}</span><span class="spacer"></span><strong>${money(s.cash_moves.reduce((a, m) => a + (m.kind === 'out' ? m.amount : -m.amount), 0))}</strong></header>
        <ul class="list">${s.cash_moves.map((m) => `<li><div class="grow"><div class="name">${esc(m.note)}</div><div class="meta">${fmtShort(m.at.slice(0, 10))} ${timeOf(m.at)} · yazdı: ${esc(personName(m.by) || '—')} · <a href="#/shift/${m.shift_id}">növbə #${m.shift_id}</a></div></div>
          <strong class="num">${m.kind === 'out' ? '' : 'kassaya qoyulub '}${money(m.amount)}</strong></li>`).join('')}</ul>
      </section>` : ''}

      <section class="card">
        <header class="card-head"><h2>Əməliyyatlar</h2><span class="count">${txs.length}</span><span class="spacer"></span>
          <select data-type class="small-select">
            <option value="">Bütün növlər</option>
            ${Object.entries(TX_LABEL).map(([k, l]) => `<option value="${k}" ${k === type ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <label class="check small"><input type="checkbox" data-voided ${showVoided ? 'checked' : ''}> ləğv edilənlər</label>
        </header>
        ${txs.length ? `<div class="table-wrap"><table data-page class="table">
          <thead><tr><th>Tarix</th><th>Növ</th><th>Kateqoriya</th><th>Təsvir</th><th>Qonaq / otaq</th><th>Üsul</th><th>Kim</th><th class="num">Məbləğ</th><th></th></tr></thead>
          <tbody>${txs.map((x) => `
            <tr class="${x.voided ? 'voided' : ''}">
              <td>${fmtShort(x.date)}</td>
              <td><span class="tx tx-${x.type}">${TX_LABEL[x.type]}</span></td>
              <td>${esc(x.category)}</td>
              <td>${esc(x.description)}</td>
              <td>${x.reservation_id ? `<a href="#/reservations/${x.reservation_id}">${esc(x.guest_name)} · ${esc(x.room_number)}</a>` : '<span class="muted">—</span>'}</td>
              <td>${METHODS[x.method] || '<span class="muted">—</span>'}</td>
              <td class="muted who">${whoText(x) || '—'}</td>
              <td class="num ${['refund', 'expense'].includes(x.type) ? 'neg' : ''}">${sign(x)}${money(x.amount)}</td>
              <td class="actions">${x.voided || x.is_room_charge || !can(x.reservation_id ? 'folio' : 'finance') ? '' : `<button class="icon-btn" title="Ləğv et" data-void="${x.id}">${icon('close')}</button>`}</td>
            </tr>`).join('')}</tbody></table></div>` : empty('Bu dövrdə əməliyyat yoxdur')}
      </section>
    </div>`;

  if (s.stay_debts) wireDebts(el, s.stay_debts);
  const reload = (q) => { ctx.setQuery(q); moneyPage(el, ctx); };
  el.querySelector('[data-period]').addEventListener('change', (e) => {
    if (!P[e.target.value]) return;
    const [, a, z] = P[e.target.value];
    reload({ from: a, to: z });
  });
  el.querySelector('[data-from]').addEventListener('change', (e) => isDate(e.target.value) && reload({ from: e.target.value, to }));
  el.querySelector('[data-to]').addEventListener('change', (e) => isDate(e.target.value) && reload({ from, to: e.target.value }));
  el.querySelector('[data-type]').addEventListener('change', (e) => reload({ from, to, type: e.target.value }));
  el.querySelector('[data-voided]').addEventListener('change', (e) => reload({ voided: e.target.checked ? '1' : '' }));
  el.querySelector('[data-income]').addEventListener('click', () => openCashEntry('income'));
  el.querySelector('[data-expense]').addEventListener('click', () => openCashEntry('expense'));
  el.querySelectorAll('[data-void]').forEach((b) => b.addEventListener('click', () =>
    voidTransaction(txs.find((x) => x.id === Number(b.dataset.void)))));
  el.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
}
