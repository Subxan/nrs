// Növbə hesabatı: every shift in a period with its totals, for the owner / administrator ("Maliyyə" permission).
import { get } from '../api.js';
import { esc, money, isDate, fmtDate, fmtStamp, empty, today, exportMenu, personName, settings } from '../ui.js';
import { presets, periodSelect } from './money.js';
import { dutyHtml } from './shift.js';
import { icon } from '../icons.js';
import { saveXlsx } from '../xlsx.js';
import { reportSheet } from '../exports.js';

export async function shiftReportPage(el, ctx) {
  const P = presets(today());
  let from = isDate(ctx.query.from) ? ctx.query.from : P.month[1];
  let to = isDate(ctx.query.to) ? ctx.query.to : P.month[2];
  if (to < from) [from, to] = [to, from];
  const person = ctx.query.person || '';
  // The shift open right now, whatever period is chosen: who is on duty and how it is going.
  const [data, current] = await Promise.all([get(`/shifts/report?from=${from}&to=${to}&person=${encodeURIComponent(person)}`), get('/shift/current')]);
  if (!ctx.isCurrent()) return;
  const cs = current.open ? current.summary : null;
  const currentHtml = current.open ? `
      <section class="card now-shift">
        <header class="card-head"><h2>İndiki növbə #${current.shift.id}</h2><span class="spacer"></span>
          <a class="btn small" href="#/shift">Növbəyə bax →</a></header>
        ${dutyHtml(current.shift, current, cs)}
        <section class="stats">
          <div class="stat"><span>Gəlir indiyədək</span><strong class="money">${money(cs.income)}</strong><em>otaq ${money(cs.room)} · restoran ${money(cs.restaurant)}</em></div>
          <div class="stat"><span>Girişlər</span><strong>${cs.stays}</strong><em>${current.in_house.length + current.in_house_booked.length} qonaq oteldə</em></div>
          <div class="stat warn"><span>Xərc + Ə/H</span><strong class="money">${money(cs.expenses + cs.wages)}</strong><em>xərc ${money(cs.expenses)} · Ə/H ${money(cs.wages)}</em></div>
          <div class="stat"><span>Kassada olmalı</span><strong class="money">${cs.expected_cash == null ? '—' : money(cs.expected_cash)}</strong><em>nağd · POS ${money(cs.in_by.card - cs.out_by.card)}</em></div>
        </section>
      </section>` : `
      <section class="card now-shift"><p class="muted" style="margin:0">Hazırda açıq növbə yoxdur.</p></section>`;
  const { rows, totals: t, by_person: people } = data;
  const active = Object.entries(P).find(([, [, a, b]]) => a === from && b === to)?.[0];
  const diff = (d) => (d == null ? '<span class="muted">açıq</span>'
    : d === 0 ? '<span class="pos">✓</span>' : `<span class="${d < 0 ? 'neg' : 'pos'}">${d > 0 ? '+' : ''}${money(d)}</span>`);

  el.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div><h1>Növbə hesabatı</h1><p class="sub">${fmtDate(from)}${from !== to ? ` – ${fmtDate(to)}` : ''} · ${person ? `<strong>${esc(personName(person))}</strong> — növbələri` : 'bütün növbələr'}</p></div>
        <div class="btn-row noprint">${exportMenu({ excel: rows.length > 0 })}</div>
      </header>
      <div class="toolbar noprint">
        ${periodSelect(P, active)}
        <div class="date-nav"><input type="date" value="${from}" data-from><span class="muted">—</span><input type="date" value="${to}" data-to></div>
        <label class="person-filter">${icon('user')}<select data-person>
          <option value="">Bütün işçilər</option>
          ${people.map((p) => `<option value="${esc(p.name)}" ${p.name === person ? 'selected' : ''}>${esc(personName(p.name))} · ${p.shifts} növbə</option>`).join('')}
          ${person && !people.some((p) => p.name === person) ? `<option selected>${esc(person)}</option>` : ''}
        </select></label>
      </div>

      ${currentHtml}

      <h2 class="section-title">Seçilmiş dövr</h2>
      <section class="stats">
        <div class="stat"><span>Növbələr</span><strong>${t.shifts}</strong><em>${t.stays} giriş</em></div>
        <div class="stat good"><span>Yekun gəlir</span><strong class="money">${money(t.income)}</strong><em>otaq ${money(t.room)} · restoran ${money(t.restaurant)}</em></div>
        <div class="stat warn"><span>Xərc + Ə/H</span><strong class="money">${money(t.expenses + t.wages)}</strong><em>xərc ${money(t.expenses)} · Ə/H ${money(t.wages)}</em></div>
        <div class="stat ${t.net < 0 ? 'bad' : ''}"><span>Xalis</span><strong class="money">${money(t.net)}</strong><em>nağd ${money(t.cash_in)} · POS ${money(t.card_in)}</em></div>
        <div class="stat ${t.difference < 0 ? 'bad' : ''}"><span>Kassa fərqi</span><strong class="money">${money(t.difference)}</strong><em>kəsir ${money(t.shortage)} · artıq ${money(t.surplus)}</em></div>
        ${t.taken_out ? `<div class="stat"><span>Rəhbərə verilib</span><strong class="money">${money(t.taken_out)}</strong><em>kassadan götürülən nağd</em></div>` : ''}
      </section>

      <section class="card">
        <header class="card-head"><h2>Növbələr</h2><span class="count">${rows.length}</span></header>
        ${rows.length ? `<div class="table-wrap"><table data-page class="table compact">
          <thead><tr><th>#</th><th>Açıldı</th><th>Bağlandı</th><th>İşçi</th><th class="num">Giriş</th><th class="num">Otaq</th><th class="num">Restoran</th>
            <th class="num">Gəlir</th><th class="num">Xərc + Ə/H</th><th class="num">Xalis</th><th class="num" title="Növbəni alanın saydığı pul ilə əvvəlki növbənin bağlanışda saydığı pulun fərqi">Təhvil fərqi</th><th class="num" title="Hesablamaya görə kassada olmalı nağd pul">Olmalı</th><th class="num" title="Növbə bağlananda sayılan nağd pul">Sayılan</th><th class="num" title="Sayılan − olmalı: mənfi kəsir, müsbət artıqdır">Fərq</th></tr></thead>
          <tbody>${rows.map((r) => `
            <tr data-href="#/shift/${r.id}" title="${esc(r.notes || '')}">
              <td class="muted">${r.id}</td>
              <td class="nowrap">${fmtStamp(r.opened_at)}</td>
              <td class="nowrap">${r.closed_at ? fmtStamp(r.closed_at) : '<span class="badge st-checked_in">açıq</span>'}</td>
              <td>${esc(personName(r.closed_by || r.opened_by) || '—')}${r.closed_by && r.opened_by && r.closed_by !== r.opened_by ? ` <span class="muted">(açdı: ${esc(personName(r.opened_by))})</span>` : ''}</td>
              <td class="num">${r.stays}</td>
              <td class="num">${money(r.room)}</td>
              <td class="num">${money(r.restaurant)}</td>
              <td class="num strong">${money(r.income)}</td>
              <td class="num">${money(r.expenses + r.wages)}</td>
              <td class="num">${money(r.net)}</td>
              <td class="num">${r.handover_diff == null ? '—' : diff(r.handover_diff)}</td>
              <td class="num">${money(r.expected_cash)}</td>
              <td class="num">${r.counted_cash == null ? '—' : money(r.counted_cash)}</td>
              <td class="num">${diff(r.difference)}${r.later_change ? ` <span title="Bağlanandan sonra yazılar ${money(r.later_change)} dəyişib">*</span>` : ''}</td>
            </tr>`).join('')}</tbody>
          <tfoot><tr class="total"><td colspan="4">Cəmi</td><td class="num">${t.stays}</td><td class="num">${money(t.room)}</td><td class="num">${money(t.restaurant)}</td>
            <td class="num">${money(t.income)}</td><td class="num">${money(t.expenses + t.wages)}</td><td class="num">${money(t.net)}</td><td></td><td></td><td></td>
            <td class="num">${diff(t.difference)}</td></tr></tfoot>
        </table></div>` : empty('Bu dövrdə növbə olmayıb')}
      </section>

      ${data.low_prices?.length ? `
      <section class="card">
        <header class="card-head"><h2>Tarifdən aşağı satılan otaqlar</h2><span class="count">${data.low_prices.length}</span><span class="spacer"></span><strong>${money(data.low_prices.reduce((a, x) => a + x.full_price - x.price, 0))}</strong></header>
        <div class="table-wrap"><table data-page class="table compact"><thead><tr><th>Vaxt</th><th>Otaq</th><th>Qonaq</th><th>Yazan</th><th class="num">Tarif</th><th class="num">Satılıb</th><th class="num">Güzəşt</th></tr></thead>
          <tbody>${data.low_prices.map((x) => `<tr data-href="#/shift/${x.shift_id}"><td class="nowrap">${fmtStamp(x.started_at)}</td><td>${esc(x.room_number)}</td><td>${esc(x.guest_name)}</td><td>${esc(personName(x.created_by) || '—')}</td>
            <td class="num">${money(x.full_price)}</td><td class="num">${money(x.price)}</td><td class="num neg">${money(x.full_price - x.price)}</td></tr>`).join('')}</tbody></table></div>
      </section>` : ''}

      ${people.length ? `
      <section class="card">
        <header class="card-head"><h2>İşçilər üzrə fərqlər</h2><span class="spacer"></span><span class="muted">növbəni bağlayan işçi · sətrə basın — yalnız onun növbələri</span></header>
        <div class="table-wrap"><table class="table compact">
          <thead><tr><th>İşçi</th><th class="num">Növbə</th><th class="num">Gəlir</th><th class="num" title="Kassada pul az çıxan növbələrin sayı">Kəsirli növbə</th><th class="num">Kəsir cəmi</th>
            <th class="num" title="Kassada artıq çıxan pulun cəmi">Artıq çıxan</th><th class="num" title="Bütün növbələrdə sayılan − olmalı">Kassa fərqi</th><th class="num" title="Növbəni alanın saydığı pul ilə əvvəlki növbənin bağlanışda saydığı pulun fərqi">Təhvil fərqi</th></tr></thead>
          <tbody>${people.map((p) => `
            <tr data-person-row="${esc(p.name)}" class="${p.name === person ? 'row-on' : ''}"><td><strong>${esc(personName(p.name))}</strong>${p.open ? ' <span class="badge st-checked_in">açıq</span>' : ''}</td>
              <td class="num">${p.shifts}</td><td class="num">${money(p.income)}</td>
              <td class="num ${p.shortages ? 'neg' : ''}">${p.shortages}</td><td class="num ${p.shortage ? 'neg' : ''}">${p.shortage ? money(p.shortage) : '—'}</td>
              <td class="num ${p.surplus ? 'pos' : ''}">${p.surplus ? money(p.surplus) : '—'}</td>
              <td class="num">${diff(p.difference)}</td><td class="num">${p.handover_diff ? diff(p.handover_diff) : '—'}</td></tr>`).join('')}</tbody>
          <tfoot><tr class="total"><td>Cəmi</td><td class="num">${people.reduce((a, p) => a + p.shifts, 0)}</td><td class="num">${money(people.reduce((a, p) => a + p.income, 0))}</td>
            <td class="num">${people.reduce((a, p) => a + p.shortages, 0)}</td><td class="num neg">${money(people.reduce((a, p) => a + p.shortage, 0))}</td>
            <td class="num pos">${money(people.reduce((a, p) => a + p.surplus, 0))}</td><td class="num">${diff(people.reduce((a, p) => a + p.difference, 0))}</td>
            <td class="num">${diff(people.reduce((a, p) => a + p.handover_diff, 0))}</td></tr></tfoot>
        </table></div>
      </section>` : ''}
    </div>`;

  const reload = (q) => { ctx.setQuery(q); shiftReportPage(el, ctx); };
  el.querySelector('[data-period]').addEventListener('change', (e) => {
    if (!P[e.target.value]) return;
    const [, a, z] = P[e.target.value];
    reload({ from: a, to: z, person });
  });
  el.querySelector('[data-person]').addEventListener('change', (e) => reload({ from, to, person: e.target.value }));
  el.querySelectorAll('[data-person-row]').forEach((tr) => tr.addEventListener('click', () =>
    reload({ from, to, person: tr.dataset.personRow === person ? '' : tr.dataset.personRow })));
  el.querySelector('[data-from]').addEventListener('change', (e) => isDate(e.target.value) && reload({ from: e.target.value, to, person }));
  el.querySelector('[data-to]').addEventListener('change', (e) => isDate(e.target.value) && reload({ from, to: e.target.value, person }));
  el.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
  el.querySelector('[data-print]').addEventListener('click', () => window.print());
  el.querySelector('[data-excel]').addEventListener('click', () => downloadExcel(data, from, to));
}

const downloadExcel = (data, from, to) => saveXlsx(reportSheet(data, { hotel: settings.hotel_name, currency: settings.currency, from, to, who: personName }),
  `novbe-hesabati-${from}-${to}${data.person ? `-${data.person}` : ''}.xlsx`);
