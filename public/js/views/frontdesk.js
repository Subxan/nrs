import { get } from '../api.js';
import { esc, money, fmtLong, fmtShort, fmtStamp, guestsText, nightsText, empty, can, nowStamp } from '../ui.js';
import { checkIn, openCheckout, setHousekeeping, openReservationForm } from '../actions.js';
import { checkoutStay, openStayDetails } from '../stays.js';

// Is the room ready for this arrival? (src/readiness.js)
function readyBadge(x) {
  if (!x) return '';
  if (x.level === 'ready') return `<span class="badge st-available" title="Otaq təmizləndi, qonaq gözləyir">otaq hazırdır${x.waiting_minutes ? ` · ${x.waiting_minutes} dəq gözləyir` : ''}</span>`;
  if (x.level === 'waiting') return `<span class="badge st-urgent" title="Təmizlik xidmətinə xəbər verilib">qonaq gözləyir${x.waiting_minutes ? ` · ${x.waiting_minutes} dəq` : ''} · otaq hazır deyil</span>`;
  if (x.level === 'late') return '<span class="badge st-urgent" title="Qonaq artıq gəlməli idi, otaq hələ təmizlənməyib">otaq təmizlənməyib — gecikir</span>';
  return '<span class="badge st-dirty-soft" title="Qonaq gələnə qədər təmizlənməlidir">otaq hələ təmizlənməyib</span>';
}

export async function frontDesk(el, ctx) {
  const d = await get('/frontdesk');
  if (!ctx.isCurrent()) return;
  const s = d.stats;
  const occPct = s.rooms ? Math.round((s.occupied / s.rooms) * 100) : 0;
  const desk = can('checkinout');
  const hk = can('housekeeping');

  el.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div><h1>Resepşn</h1><p class="sub">${fmtLong(d.today)}</p></div>
      </header>

      <section class="stats">
        <div class="stat"><span>Dolu</span><strong>${s.occupied} <small>/ ${s.rooms}</small></strong><em>${occPct}% · ${s.guests} qonaq</em></div>
        <div class="stat good"><span>Boş və təmiz</span><strong>${s.available}</strong><em>satışa hazır</em></div>
        <div class="stat"><span>Gələnlər</span><strong>${d.arrivals.length}</strong><em>giriş gözləyir</em></div>
        <div class="stat"><span>Gedənlər</span><strong>${d.departures.length}</strong><em>çıxış gözləyir</em></div>
        <div class="stat ${s.dirty ? 'warn' : ''}"><span>Çirkli otaqlar</span><strong>${s.dirty}</strong><em>${s.out_of_order} xidmətdən kənar</em></div>
        ${s.cash_today !== null ? `<div class="stat"><span>Bu günkü kassa</span><strong class="money">${money(s.cash_today)}</strong><em>mədaxil − məxaric</em></div>` : ''}
      </section>

      <div class="cols-2">
        <section class="card">
          <header class="card-head"><h2>Gələnlər</h2><span class="count">${d.arrivals.length}</span></header>
          ${d.arrivals.length ? `<ul class="list">${d.arrivals.map((r) => `
            <li>
              <a class="room-chip st-arriving" href="#/reservations/${r.id}">${esc(r.room_number)}</a>
              <div class="grow">
                <a href="#/reservations/${r.id}" class="name">${esc(r.guest_name)}</a>
                <div class="meta">${guestsText(r)} nəf. · ${nightsText(r.nights)} · çıxış ${fmtShort(r.check_out)}
                  ${r.check_in < d.today ? `<span class="badge st-no_show">gecikir — giriş ${fmtShort(r.check_in)} idi</span>` : ''}
                  ${readyBadge(r.ready)}</div>
              </div>
              ${desk ? `<button class="btn small primary" data-checkin="${r.id}">Giriş et</button>` : ''}
            </li>`).join('')}</ul>` : empty('Bu gün üçün gələn qalmayıb')}
        </section>

        <section class="card">
          <header class="card-head"><h2>Gedənlər</h2><span class="count">${d.departures.length}</span></header>
          ${d.departures.length ? `<ul class="list">${d.departures.map((r) => `
            <li>
              <a class="room-chip st-occupied" href="#/reservations/${r.id}">${esc(r.room_number)}</a>
              <div class="grow">
                <a href="#/reservations/${r.id}" class="name">${esc(r.guest_name)}</a>
                <div class="meta">${r.check_out < d.today ? `<span class="badge st-no_show">gecikir — çıxış ${fmtShort(r.check_out)} idi</span>` : 'bu gün gedir'}
                  · ${r.due > 0 ? `<span class="neg">borc ${money(r.due)}</span>` : 'ödənilib'}</div>
              </div>
              ${desk ? `<button class="btn small" data-checkout="${r.id}">Çıxış et</button>` : ''}
            </li>`).join('')}</ul>` : empty('Bu gün üçün gedən qalmayıb')}
        </section>
      </div>

      <section class="card">
        <header class="card-head"><h2>Oteldə olanlar</h2><span class="count">${d.inhouse.length + d.stays.length}</span>
          <span class="spacer"></span>${can('reservations.edit') ? '<button class="btn small" data-walkin>+ Rezervsiz qonaq</button>' : ''}</header>
        ${d.inhouse.length || d.stays.length ? `
        <div class="table-wrap"><table class="table">
          <thead><tr><th>#</th><th>Ad Soyad</th><th class="num">Nəf.</th><th>Telefon</th><th>Giriş</th><th>Çıxış</th><th>Otaq</th><th class="num">Balans</th><th></th></tr></thead>
          <tbody>${d.inhouse.map((r, i) => `
            <tr data-href="#/reservations/${r.id}">
              <td class="muted">${i + 1}</td>
              <td><strong>${esc(r.guest_name)}</strong></td>
              <td class="num">${guestsText(r)}</td>
              <td>${esc(r.phone) || '<span class="muted">—</span>'}</td>
              <td>${fmtStamp(r.checked_in_at)}</td>
              <td>${fmtShort(r.check_out)}</td>
              <td><span class="room-chip small st-occupied">${esc(r.room_number)}</span></td>
              <td class="num ${r.due > 0 ? 'neg' : ''}">${money(r.due)}</td>
              <td class="actions">${desk ? `<button class="btn small" data-checkout="${r.id}">Çıxış et</button>` : ''}</td>
            </tr>`).join('')}${d.stays.map((x, i) => `
            <tr data-open-stay="${x.id}" class="clickable">
              <td class="muted">${d.inhouse.length + i + 1}</td>
              <td><strong>${esc(x.guest_name)}</strong> <span class="muted">· 12 saat</span></td>
              <td class="num">${x.persons}</td>
              <td>${esc(x.phone) || '<span class="muted">—</span>'}</td>
              <td>${fmtStamp(x.started_at)}</td>
              <td class="${x.due_at <= nowStamp() ? 'neg' : ''}">${fmtStamp(x.due_at)}</td>
              <td><span class="room-chip small st-occupied">${esc(x.room_number)}</span></td>
              <td class="num ${x.due > 0 ? 'neg' : ''}">${money(x.due)}</td>
              <td class="actions">${desk ? `<button class="btn small" data-stay-out="${x.id}">Çıxış et</button>` : ''}</td>
            </tr>`).join('')}</tbody>
        </table></div>` : empty('Oteldə qonaq yoxdur')}
      </section>

      ${d.dirty_rooms.length ? `
      <section class="card">
        <header class="card-head"><h2>Təmizlik</h2><span class="count">${d.dirty_rooms.length} təmizlənməli</span></header>
        <div class="chips">${d.dirty_rooms.map((r) => `
          ${hk ? `<button class="hk-chip" data-clean="${r.id}" title="Otaq ${esc(r.number)} — təmiz kimi qeyd et">
            <span>${esc(r.number)}</span><em>Təmizləndi ✓</em></button>`
            : `<span class="hk-chip static"><span>${esc(r.number)}</span><em>çirkli</em></span>`}`).join('')}</div>
      </section>` : ''}
    </div>`;

  const all = [...d.arrivals, ...d.departures, ...d.inhouse];
  const find = (id) => all.find((r) => r.id === Number(id));
  el.querySelectorAll('[data-checkin]').forEach((b) => b.addEventListener('click', () => checkIn(find(b.dataset.checkin))));
  el.querySelectorAll('[data-checkout]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    openCheckout(find(b.dataset.checkout));
  }));
  el.querySelectorAll('[data-open-stay]').forEach((tr) => tr.addEventListener('click', () => openStayDetails(Number(tr.dataset.openStay))));
  el.querySelectorAll('[data-stay-out]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    checkoutStay(d.stays.find((x) => x.id === Number(b.dataset.stayOut)));
  }));
  el.querySelectorAll('[data-clean]').forEach((b) => b.addEventListener('click', () => setHousekeeping(b.dataset.clean, 'clean')));
  el.querySelector('[data-walkin]')?.addEventListener('click', () => openReservationForm());
  el.querySelectorAll('tr[data-href]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.href; }));
}
