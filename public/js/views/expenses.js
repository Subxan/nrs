// Xərclər: day by day, what was paid out and to whom (wages and other expenses), for the manager and the owner
// ("Maliyyə" permission). A person or a category can be picked: then only their payments are listed and added up.
import { get } from '../api.js';
import { esc, money, isDate, fmtDate, fmtDay, fmtStamp, timeOf, empty, today, exportMenu, personName, settings, METHODS } from '../ui.js';
import { presets, periodSelect } from './money.js';
import { icon } from '../icons.js';
import { saveXlsx } from '../xlsx.js';
import { expensesSheet } from '../exports.js';

const add = (list) => list.reduce((a, x) => a + x.amount, 0);

export async function expensesPage(el, ctx) {
  const P = presets(today());
  let from = isDate(ctx.query.from) ? ctx.query.from : P.month[1];
  let to = isDate(ctx.query.to) ? ctx.query.to : P.month[2];
  if (to < from) [from, to] = [to, from];
  const { rows: all, people, categories } = await get(`/reports/expenses?from=${from}&to=${to}`);
  if (!ctx.isCurrent()) return;
  const person = people.find((p) => p.key === ctx.query.person);
  const category = person ? null : categories.find((c) => c.name === ctx.query.cat);
  const rows = person ? all.filter((x) => x.person_key === person.key) : category ? all.filter((x) => !x.wage && x.category === category.name) : all;
  const wages = rows.filter((x) => x.wage);
  const other = rows.filter((x) => !x.wage);
  const days = [...new Set(rows.map((x) => x.date))].map((date) => ({ date, wages: wages.filter((x) => x.date === date), other: other.filter((x) => x.date === date) }));
  const active = Object.entries(P).find(([, [, a, b]]) => a === from && b === to)?.[0];
  const picked = person ? person.name : category ? category.name : '';

  const line = (x) => `
    <li><span class="xp-what"><strong>${esc(x.wage ? x.person : x.description || x.category)}</strong>
      <span class="muted">${[x.wage ? esc(x.note) : x.description ? esc(x.category) : '', x.method === 'cash' ? '' : METHODS[x.method] || esc(x.method),
    `yazdı: ${esc(personName(x.created_by) || '—')}${x.created_at.slice(0, 10) === x.date ? ` ${timeOf(x.created_at)}` : `, ${fmtStamp(x.created_at)}`}`,
    x.shift_id ? `<a href="#/shift/${x.shift_id}">növbə #${x.shift_id}</a>` : ''].filter(Boolean).join(' · ')}</span></span>
      <span class="num">${money(x.amount)}</span></li>`;
  const cell = (list) => (list.length ? `<ul class="xp-list">${list.map(line).join('')}</ul>` : '<span class="muted">—</span>');

  el.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div><h1>Xərclər</h1><p class="sub">${fmtDate(from)}${from !== to ? ` – ${fmtDate(to)}` : ''} · ${picked ? `yalnız <strong>${esc(picked)}</strong>` : 'nəyə və kimə nə qədər verilib'}</p></div>
        <div class="btn-row noprint">${exportMenu({ excel: rows.length > 0 })}</div>
      </header>
      <div class="toolbar noprint">
        ${periodSelect(P, active)}
        <div class="date-nav"><input type="date" value="${from}" data-from><span class="muted">—</span><input type="date" value="${to}" data-to></div>
        ${picked ? `<button type="button" class="btn small" data-all>${icon('close')} ${esc(picked)}: hamısını göstər</button>` : ''}
      </div>
      <section class="stats">
        <div class="stat warn"><span>Cəmi xərc</span><strong class="money">${money(add(rows))}</strong><em>${rows.length} yazı · ${days.length} gün</em></div>
        <div class="stat"><span>Əmək haqqı</span><strong class="money">${money(add(wages))}</strong><em>${new Set(wages.map((x) => x.person_key)).size} nəfər</em></div>
        <div class="stat"><span>Digər xərclər</span><strong class="money">${money(add(other))}</strong><em>${other.length} yazı</em></div>
      </section>

      <div class="cols-2">
        <section class="card">
          <header class="card-head"><h2>Əmək haqqı: kim nə qədər alıb</h2></header>
          ${people.length ? `<div class="table-wrap"><table class="table compact">
            <thead><tr><th>İşçi</th><th class="num" title="Əmək haqqı verilən günlərin sayı">Gün</th><th class="num" title="İşçinin təyin olunmuş gündəlik əmək haqqı">Gündəlik</th><th>Son ödəniş</th><th class="num">Cəmi alıb</th></tr></thead>
            <tbody>${people.map((p) => `
              <tr data-person="${esc(p.key)}" class="clickable ${p === person ? 'row-on' : ''}" title="Yalnız bu işçinin aldıqlarını göstər">
                <td><strong>${esc(p.name)}</strong>${p.role ? ` <span class="muted">${esc(p.role)}</span>` : ''}</td>
                <td class="num">${p.days}</td><td class="num">${p.daily_wage ? money(p.daily_wage) : '—'}</td><td>${fmtDay(p.last)}</td><td class="num strong">${money(p.total)}</td></tr>`).join('')}</tbody>
            <tfoot><tr class="total"><td colspan="4">Cəmi</td><td class="num">${money(people.reduce((a, p) => a + p.total, 0))}</td></tr></tfoot>
          </table></div>` : empty('Bu dövrdə əmək haqqı verilməyib')}
        </section>
        <section class="card">
          <header class="card-head"><h2>Digər xərclər: nəyə gedib</h2></header>
          ${categories.length ? `<div class="table-wrap"><table class="table compact">
            <thead><tr><th>Növ</th><th class="num">Yazı</th><th class="num">Cəmi</th></tr></thead>
            <tbody>${categories.map((c) => `
              <tr data-cat="${esc(c.name)}" class="clickable ${c === category ? 'row-on' : ''}" title="Yalnız bu növ xərcləri göstər">
                <td><strong>${esc(c.name)}</strong></td><td class="num">${c.count}</td><td class="num strong">${money(c.total)}</td></tr>`).join('')}</tbody>
            <tfoot><tr class="total"><td colspan="2">Cəmi</td><td class="num">${money(categories.reduce((a, c) => a + c.total, 0))}</td></tr></tfoot>
          </table></div>` : empty('Bu dövrdə başqa xərc olmayıb')}
        </section>
      </div>

      <section class="card">
        <header class="card-head"><h2>Gün-gün${picked ? ` · ${esc(picked)}` : ''}</h2><span class="count">${days.length}</span></header>
        ${days.length ? `<div class="table-wrap"><table data-page class="table xp-days">
          <thead><tr><th>Gün</th>${category ? '' : '<th>Əmək haqqı</th>'}${person ? '' : '<th>Digər xərclər</th>'}<th class="num">Günün cəmi</th></tr></thead>
          <tbody>${days.map((d) => `<tr><td class="nowrap"><strong>${fmtDay(d.date)}</strong></td>${category ? '' : `<td>${cell(d.wages)}</td>`}${person ? '' : `<td>${cell(d.other)}</td>`}
            <td class="num strong">${money(add(d.wages) + add(d.other))}</td></tr>`).join('')}</tbody>
          <tfoot><tr class="total"><td>Cəmi</td>${category ? '' : `<td class="num">${money(add(wages))}</td>`}${person ? '' : `<td class="num">${money(add(other))}</td>`}<td class="num">${money(add(rows))}</td></tr></tfoot>
        </table></div>` : empty('Bu dövrdə xərc yoxdur')}
      </section>
    </div>`;

  const reload = (q) => { ctx.setQuery(q); expensesPage(el, ctx); };
  el.querySelector('[data-period]').addEventListener('change', (e) => {
    if (P[e.target.value]) reload({ from: P[e.target.value][1], to: P[e.target.value][2] });
  });
  el.querySelector('[data-from]').addEventListener('change', (e) => isDate(e.target.value) && reload({ from: e.target.value, to }));
  el.querySelector('[data-to]').addEventListener('change', (e) => isDate(e.target.value) && reload({ from, to: e.target.value }));
  el.querySelector('[data-all]')?.addEventListener('click', () => reload({ person: '', cat: '' }));
  el.querySelectorAll('[data-person]').forEach((tr) => tr.addEventListener('click', () => reload({ person: person?.key === tr.dataset.person ? '' : tr.dataset.person, cat: '' })));
  el.querySelectorAll('[data-cat]').forEach((tr) => tr.addEventListener('click', () => reload({ cat: category?.name === tr.dataset.cat ? '' : tr.dataset.cat, person: '' })));
  el.querySelector('[data-print]').addEventListener('click', () => window.print());
  el.querySelector('[data-excel]').addEventListener('click', () => saveXlsx(
    expensesSheet(rows, { hotel: settings.hotel_name, currency: settings.currency, from, to, picked, methods: METHODS, who: personName }), `xercler-${from}-${to}.xlsx`));
}
