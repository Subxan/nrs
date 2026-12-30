import { get } from '../api.js';
import { esc, money, fmtShort, guestsText, statusBadge, empty, can } from '../ui.js';
import { openReservationForm } from '../actions.js';

const FILTERS = {
  active: { label: 'Gələcək və oteldə', status: 'booked,checked_in' },
  booked: { label: 'Bron', status: 'booked' },
  checked_in: { label: 'Oteldə', status: 'checked_in' },
  checked_out: { label: 'Çıxış edib', status: 'checked_out', order: 'desc' },
  cancelled: { label: 'Ləğv / gəlmədi', status: 'cancelled,no_show', order: 'desc' },
  all: { label: 'Hamısı', status: '', order: 'desc' },
};

export async function reservationList(el, ctx) {
  const filter = FILTERS[ctx.query.f] ? ctx.query.f : 'active';
  const q = ctx.query.q || '';

  el.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div><h1>Rezervasiyalar</h1></div>
        ${can('reservations.edit') ? '<button class="btn primary" data-new>+ Yeni rezervasiya</button>' : ''}
      </header>
      <div class="toolbar">
        <input type="search" class="search" placeholder="Ad, telefon, otaq və ya #id ilə axtar" value="${esc(q)}" data-q>
        <div class="seg small">${Object.entries(FILTERS).map(([k, v]) =>
          `<button data-f="${k}" class="${k === filter ? 'on' : ''}">${v.label}</button>`).join('')}</div>
      </div>
      <section class="card" data-results><div class="loading">Yüklənir…</div></section>
    </div>`;

  el.querySelector('[data-new]')?.addEventListener('click', () => openReservationForm());
  el.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
    el.querySelectorAll('[data-f]').forEach((x) => x.classList.toggle('on', x === b));
    ctx.setQuery({ f: b.dataset.f === 'active' ? '' : b.dataset.f });
    load();
  }));
  let timer;
  el.querySelector('[data-q]').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { ctx.setQuery({ q: e.target.value.trim() }); load(); }, 250);
  });

  async function load() {
    const f = FILTERS[ctx.query.f] || FILTERS.active;
    const params = new URLSearchParams();
    if (f.status) params.set('status', f.status);
    if (f.order) params.set('order', f.order);
    if (ctx.query.q) params.set('q', ctx.query.q);
    const rows = await get(`/reservations?${params}`);
    if (!ctx.isCurrent()) return;
    const box = el.querySelector('[data-results]');
    box.innerHTML = rows.length ? `
      <div class="table-wrap"><table data-page class="table">
        <thead><tr><th>#</th><th>Ad Soyad</th><th>Telefon</th><th>Otaq</th><th>Giriş</th><th>Çıxış</th>
          <th class="num">Gecə</th><th class="num">Nəf.</th><th>Status</th><th class="num">Cəmi</th><th class="num">Borc</th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr data-href="#/reservations/${r.id}">
            <td class="muted">${r.id}</td>
            <td><strong>${esc(r.guest_name)}</strong></td>
            <td>${esc(r.phone)}</td>
            <td>${esc(r.room_number)}</td>
            <td>${fmtShort(r.check_in)}</td>
            <td>${fmtShort(r.check_out)}</td>
            <td class="num">${r.nights}</td>
            <td class="num">${guestsText(r)}</td>
            <td>${statusBadge(r.status)}</td>
            <td class="num">${money(r.total)}</td>
            <td class="num ${r.due > 0 ? 'neg' : r.due < 0 ? 'pos' : 'muted'}">${money(r.due)}</td>
          </tr>`).join('')}</tbody>
      </table></div>
      ${rows.length >= 500 ? '<p class="hint">İlk 500 nəticə göstərilir — axtarışı dəqiqləşdirin.</p>' : ''}`
      : empty(ctx.query.q ? 'Axtarışa uyğun nəticə yoxdur' : 'Hələ rezervasiya yoxdur');
    box.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
  }
  await load();
}
