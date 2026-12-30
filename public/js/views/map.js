import { get } from '../api.js';
import {
  esc, money, today, addDays, nightsBetween, isDate, fmtDate, fmtShort, fmtDay, fmtStamp, guestsText,
  openModal, HK, statusBadge, can,
} from '../ui.js';
import { checkIn, openCheckout, setHousekeeping, openReservationForm } from '../actions.js';
import { openStayForm, openStayDetails, openStayExtend, openStayPayment, checkoutStay } from '../stays.js';
import { timeOf } from '../ui.js';

const STATE_LABEL = { available: 'Boş', arriving: 'Gəlir', reserved: 'Bron', occupied: 'Dolu' };

export async function roomMap(el, ctx) {
  const mode = ctx.query.view === 'timeline' && can('reservations.view') ? 'timeline' : 'floor';
  el.innerHTML = `
    <div class="page">
      <header class="page-head">
        <div><h1>Otaq xəritəsi</h1></div>
        ${can('reservations.view') ? `<div class="seg" role="tablist">
          <a href="#/map" class="${mode === 'floor' ? 'on' : ''}">Mərtəbə planı</a>
          <a href="#/map?view=timeline" class="${mode === 'timeline' ? 'on' : ''}">Təqvim</a>
        </div>` : ''}
      </header>
      <div data-body><div class="loading">Yüklənir…</div></div>
    </div>`;
  const body = el.querySelector('[data-body]');
  if (mode === 'floor') await floorPlan(body, ctx);
  else await timeline(body, ctx);
}

// ------------------------------------------------------------------ floor plan
async function floorPlan(el, ctx) {
  const date = isDate(ctx.query.date) ? ctx.query.date : today();
  const data = await get(`/map?date=${date}`);
  if (!ctx.isCurrent()) return;
  const isToday = date === data.today;
  const floors = [...new Set(data.rooms.map((r) => r.floor))];
  const count = (st) => data.rooms.filter((r) => r.state === st).length;
  const dirtyFree = isToday ? data.rooms.filter((r) => r.state === 'available' && r.housekeeping === 'dirty').length : 0;
  const layout = planLayout(data.rooms, floors);

  el.innerHTML = `
    <div class="toolbar">
      <div class="date-nav">
        <button class="btn icon" data-shift="-1" aria-label="Əvvəlki gün">‹</button>
        <input type="date" value="${date}" data-date>
        <button class="btn icon" data-shift="1" aria-label="Növbəti gün">›</button>
        ${isToday ? '<span class="today-pill">Bu gün</span>' : '<button class="btn small" data-today>Bu gün</button>'}
      </div>
      <div class="legend">
        <span><i class="sw st-available"></i>Boş ${count('available') - dirtyFree}</span>
        <span><i class="sw st-arriving"></i>Gəlir / bron ${count('arriving') + count('reserved')}</span>
        <span><i class="sw st-occupied"></i>Dolu ${count('occupied')}</span>
        <span><i class="sw hk-dirty-sw"></i>Çirkli ${dirtyFree}</span>
        <span><i class="sw st-ooo"></i>Xidmətdən kənar</span>
      </div>
    </div>
    <div class="floorplan-wrap">
      <div class="floorplan" style="grid-template-columns: repeat(${layout.cols}, minmax(112px, 1fr)); min-width: ${layout.cols * 118}px">
        ${floors.map((f) => `
          <div class="floor-band" style="grid-row:${layout.bandRow[f]}; grid-column: 1 / -1">Mərtəbə ${f}</div>
          ${layout.rooms.filter(({ room }) => room.floor === f).map(({ room, row, col, span }) =>
            tile(room, isToday, `grid-row:${row}; grid-column:${col} / span ${span}`)).join('')}`).join('')}
      </div>
    </div>`;

  const go = (d) => { ctx.setQuery({ date: d === data.today ? '' : d }); floorPlan(el, ctx); };
  el.querySelectorAll('[data-shift]').forEach((b) => b.addEventListener('click', () => go(addDays(date, Number(b.dataset.shift)))));
  el.querySelector('[data-date]').addEventListener('change', (e) => isDate(e.target.value) && go(e.target.value));
  el.querySelector('[data-today]')?.addEventListener('click', () => go(data.today));
  el.querySelectorAll('[data-room]').forEach((b) => b.addEventListener('click', () => {
    roomPanel(data.rooms.find((r) => r.id === Number(b.dataset.room)), date, data.today);
  }));
}

// Places rooms on one shared grid, floor by floor, using each room's saved row/column/width.
// Rooms without a saved position go on extra rows under their floor.
function planLayout(rooms, floors) {
  const placed = rooms.filter((r) => r.map_row && r.map_col);
  const cols = Math.max(1, ...placed.map((r) => r.map_col + (r.map_span || 1) - 1), placed.length ? 1 : 8);
  const out = [];
  const bandRow = {};
  let nextRow = 1;
  for (const f of floors) {
    bandRow[f] = nextRow++;
    const onFloor = rooms.filter((r) => r.floor === f);
    let maxRow = 0;
    for (const r of onFloor.filter((x) => x.map_row && x.map_col)) {
      const span = Math.min(r.map_span || 1, cols - r.map_col + 1);
      out.push({ room: r, row: nextRow + r.map_row - 1, col: r.map_col, span });
      maxRow = Math.max(maxRow, r.map_row);
    }
    onFloor.filter((x) => !(x.map_row && x.map_col)).forEach((r, i) => {
      const extra = maxRow + Math.floor(i / cols) + 1;
      out.push({ room: r, row: nextRow + extra - 1, col: (i % cols) + 1, span: 1 });
    });
    nextRow += Math.max(1, ...out.filter((o) => o.room.floor === f).map((o) => o.row - nextRow + 1));
  }
  return { cols, rooms: out, bandRow };
}

function tile(r, isToday, style = '') {
  const who = r.occupant || r.booking;
  const ooo = r.housekeeping === 'out_of_order';
  const flags = [
    r.occupant?.overdue ? '<span class="flag late" title="Çıxış vaxtı keçib">vaxtı keçib</span>' : '',
    r.departing && !r.occupant?.overdue ? '<span class="flag out" title="Çıxış">↗ çıxış</span>' : '',
    r.occupant && r.booking?.check_in === r.occupant.check_out ? '<span class="flag in" title="Növbəti qonaq gəlir">↘ giriş</span>' : '',
  ].join('');
  // An empty room waiting for cleaning is yellow all over; red is only for occupied rooms.
  const dirty = isToday && r.state === 'available' && r.housekeeping === 'dirty';
  const cls = ooo && !r.occupant ? 'ooo' : dirty ? 'dirty' : r.state;
  return `
    <button class="tile st-${cls}" data-room="${r.id}" style="${style}">
      <div class="tile-top"><span class="num">${esc(r.number)}</span><span class="flags">${flags}</span></div>
      ${who
        ? `<div class="tile-guest">${who.guest_name ? esc(who.guest_name) : STATE_LABEL[r.state]}</div>
           <div class="tile-meta">${guestsText(who)} nəf. · ${who.kind === 'stay' ? `${timeOf(who.due_at)}-dək` : `çıxış ${fmtShort(who.check_out)}`}</div>`
        : `<div class="tile-guest muted-on">${ooo ? 'Xidmətdən kənar' : dirty ? 'Çirkli' : STATE_LABEL[r.state]}</div>
           <div class="tile-meta">${r.type !== 'Standart' ? `${esc(r.type)} · ` : ''}${money(r.rate)}</div>`}
    </button>`;
}

async function roomPanel(r, date, todayStr) {
  // Upcoming bookings for this room help the receptionist see when it's free.
  const guests = can('reservations.view');
  const desk = can('checkinout');
  const upcoming = guests
    ? (await get(`/reservations?status=booked,checked_in&from=${todayStr}`).catch((e) => { if (e.network) return []; throw e; })).filter((x) => x.room_id === r.id).slice(0, 5)
    : [];
  const isToday = date === todayStr;
  // Without permission to see guests, the map only says when the room is taken.
  // A 12-hour stay: times instead of dates, and its own actions.
  const short = (x) => `
    <div class="panel-stay">
      <div class="panel-stay-head"><span class="label">Hazırda otaqda · 12 saatlıq</span>${x.overdue ? '<span class="badge st-no_show">vaxtı keçib</span>' : ''}</div>
      ${guests ? `<button type="button" class="name link-name" data-stay-open>${esc(x.guest_name)}</button>` : ''}
      <div class="meta">giriş ${fmtStamp(x.started_at)} → çıxış ${fmtStamp(x.due_at)} · ${guestsText(x)} nəf.${guests && x.phone ? ` · ${esc(x.phone)}` : ''}</div>
      ${desk && guests ? `<div class="row-actions">
        <button class="btn small" data-stay-out>Çıxış et</button>
        <button class="btn small ghost" data-stay-open>Məlumat</button>
        <button class="btn small ghost" data-stay-extend>Uzat</button>
        <button class="btn small ghost" data-stay-pay>Ödəniş</button>
      </div>` : ''}
    </div>`;
  const stay = (x, label) => x?.kind === 'stay' ? short(x) : x && !guests ? `
    <div class="panel-stay">
      <div class="panel-stay-head"><span class="label">${label}</span>${statusBadge(x.status)}</div>
      <div class="meta">${fmtDate(x.check_in)} → ${fmtDate(x.check_out)} · ${guestsText(x)} nəf.</div>
    </div>` : x ? `
    <div class="panel-stay">
      <div class="panel-stay-head"><span class="label">${label}</span>${statusBadge(x.status)}</div>
      <a class="name" href="#/reservations/${x.id}" data-close>${esc(x.guest_name)}</a>
      <div class="meta">${fmtDate(x.check_in)} → ${fmtDate(x.check_out)} · ${guestsText(x)} nəf.
        ${x.phone ? ` · ${esc(x.phone)}` : ''}${x.checked_in_at ? ` · gəldi ${fmtStamp(x.checked_in_at)}` : ''}</div>
      <div class="row-actions">
        ${desk && isToday && x.status === 'booked' && x.check_in <= todayStr ? `<button class="btn small primary" data-ci="${x.id}">Giriş et</button>` : ''}
        ${desk && isToday && x.status === 'checked_in' ? `<button class="btn small" data-co="${x.id}">Çıxış et</button>` : ''}
        <a class="btn small ghost" href="#/reservations/${x.id}" data-close>Aç</a>
      </div>
    </div>` : '';

  openModal({
    title: `Otaq ${r.number}`,
    body: `
      <div class="panel">
        <p class="sub">${esc(r.type)} · mərtəbə ${r.floor} · maks. ${r.capacity} nəf. · gecəsi ${money(r.rate)}</p>
        ${r.notes ? `<p class="hint">${esc(r.notes)}</p>` : ''}
        <div class="field"><span>Təmizlik</span>
          ${can('housekeeping') ? `<div class="seg small">${Object.entries(HK).map(([k, l]) =>
            `<button type="button" class="${r.housekeeping === k ? 'on' : ''}" data-hk="${k}">${l}</button>`).join('')}</div>`
            : `<div class="static">${HK[r.housekeeping]}</div>`}
        </div>
        ${stay(r.occupant, isToday ? 'Hazırda otaqda' : `${fmtShort(date)} gecəsi`)}
        ${stay(r.booking, r.booking?.check_in === date ? 'Gəlir' : 'Bron')}
        ${!r.occupant && !r.booking ? `<p class="free-note">${fmtDate(date)} — boşdur.</p>` : ''}
        ${upcoming.length ? `
          <h4>Növbəti rezervasiyalar</h4>
          <ul class="mini-list">${upcoming.map((x) => `
            <li><a href="#/reservations/${x.id}" data-close>${fmtShort(x.check_in)} → ${fmtShort(x.check_out)}</a> ${esc(x.guest_name)}</li>`).join('')}</ul>` : ''}
        ${can('reservations.edit') || (desk && isToday && !r.occupant) ? `<footer class="modal-foot">
          ${desk && isToday && !r.occupant && r.housekeeping !== 'out_of_order' ? '<button type="button" class="btn primary" data-walkin>+ 12 saatlıq giriş</button>' : ''}
          ${can('reservations.edit') ? `<button type="button" class="btn ${desk && isToday && !r.occupant ? '' : 'primary'}" data-new>Bron et</button>` : ''}
        </footer>` : ''}
      </div>`,
    onMount(el, close) {
      el.querySelectorAll('[data-hk]').forEach((b) => b.addEventListener('click', () => { close(); setHousekeeping(r.id, b.dataset.hk); }));
      el.querySelector('[data-walkin]')?.addEventListener('click', () => { close(); openStayForm({ room_id: r.id }); });
      const occ = { ...r.occupant, room_number: r.number };
      el.querySelectorAll('[data-stay-open]').forEach((b) => b.addEventListener('click', () => { close(); openStayDetails(occ.id); }));
      el.querySelector('[data-stay-out]')?.addEventListener('click', () => { close(); checkoutStay(occ); });
      el.querySelector('[data-stay-extend]')?.addEventListener('click', () => { close(); openStayExtend(occ, r.rate); });
      el.querySelector('[data-stay-pay]')?.addEventListener('click', () => { close(); openStayPayment(occ); });
      el.querySelector('[data-new]')?.addEventListener('click', () => {
        close();
        openReservationForm({ room_id: r.id, check_in: date >= todayStr ? date : todayStr });
      });
      // Map rows carry only basic fields; check-in/out dialogs need the full reservation.
      el.querySelector('[data-ci]')?.addEventListener('click', async (e) => {
        close(); checkIn(await get(`/reservations/${e.target.dataset.ci}`));
      });
      el.querySelector('[data-co]')?.addEventListener('click', async (e) => {
        close(); openCheckout(await get(`/reservations/${e.target.dataset.co}`));
      });
    },
  });
}

// ------------------------------------------------------------------ timeline
async function timeline(el, ctx) {
  const t = today();
  const start = isDate(ctx.query.start) ? ctx.query.start : addDays(t, -1);
  const days = [7, 14, 30].includes(Number(ctx.query.days)) ? Number(ctx.query.days) : 14;
  const end = addDays(start, days); // exclusive
  const [rooms, stays, res] = await Promise.all([
    get('/rooms'), get(`/stays/calendar?from=${start}&to=${addDays(end, -1)}`),
    get(`/reservations?status=booked,checked_in,checked_out&from=${start}&to=${addDays(end, -1)}`),
  ]);
  if (!ctx.isCurrent()) return;
  const dates = Array.from({ length: days }, (_, i) => addDays(start, i));
  const canBook = can('reservations.edit');
  const cols = `grid-template-columns: var(--tl-label) repeat(${days}, minmax(0, 1fr)); min-width: calc(var(--tl-label) + ${days} * var(--tl-day))`;

  const dayClass = (d) => {
    const wd = new Date(d + 'T00:00:00Z').getUTCDay();
    return `${wd === 0 || wd === 6 ? 'we' : ''} ${d === t ? 'today' : ''}`;
  };

  const row = (room) => {
    const bars = res.filter((r) => r.room_id === room.id).map((r) => {
      const s = Math.max(0, nightsBetween(start, r.check_in));
      const e = Math.min(days, nightsBetween(start, r.check_out));
      if (e <= s) return '';
      const cls = { booked: 'st-arriving', checked_in: 'st-occupied', checked_out: 'st-past' }[r.status];
      return `<a class="tl-bar ${cls} ${nightsBetween(start, r.check_in) < 0 ? 'cut-l' : ''} ${nightsBetween(start, r.check_out) > days ? 'cut-r' : ''}"
                 style="grid-column:${s + 2} / ${e + 2}" href="#/reservations/${r.id}"
                 title="${esc(r.guest_name)} · ${fmtShort(r.check_in)} → ${fmtShort(r.check_out)}">${esc(r.guest_name)}</a>`;
    }).join('');
    // 12-hour guests: those of the same days share a bar; beside a booking of these days it is a thin one below it.
    const groups = [];
    for (const x of stays.filter((y) => y.room_id === room.id)) {
      const s = Math.max(0, nightsBetween(start, x.started_at.slice(0, 10)));
      const e = Math.min(days, Math.max(s + 1, nightsBetween(start, (x.ended_at || x.due_at).slice(0, 10))));
      const last = groups.at(-1);
      if (e <= s) continue;
      if (last && s < last.e) { last.list.push(x); last.e = Math.max(last.e, e); } else groups.push({ s, e, list: [x] });
    }
    const short = groups.map(({ s, e, list }) => {
      const now = list.find((x) => x.status === 'in');
      const both = res.some((r) => r.room_id === room.id && nightsBetween(start, r.check_in) < e && nightsBetween(start, r.check_out) > s);
      return `<button type="button" class="tl-bar tl-stay ${now ? 'st-occupied' : 'st-past'} ${both ? 'thin' : ''}" style="grid-column:${s + 2} / ${e + 2}" data-stay="${(now || list.at(-1)).id}"
        title="12 saatlıq: ${esc(list.map((x) => `${x.guest_name} ${fmtShort(x.started_at.slice(0, 10))} ${timeOf(x.started_at)} → ${timeOf(x.ended_at || x.due_at)}`).join('; '))}">${both ? '' : list.length > 1 ? `${list.length} giriş` : esc(list[0].guest_name)}</button>`;
    }).join('');
    return `
      <div class="tl-row" style="${cols}">
        <div class="tl-label"><strong>${esc(room.number)}</strong><span>${esc(room.type)}</span>
          ${room.housekeeping !== 'clean' ? `<i class="hk-dot ${room.housekeeping}" title="${HK[room.housekeeping]}"></i>` : ''}</div>
        ${dates.map((d, i) => `<button class="tl-cell ${dayClass(d)}" style="grid-column:${i + 2}" data-room="${room.id}" data-day="${d}" ${canBook ? `title="Otaq ${esc(room.number)} — ${fmtShort(d)} gecəsindən bron et"` : ''} ${d < t || !canBook ? 'disabled' : ''}></button>`).join('')}
        ${bars}${short}
      </div>`;
  };

  el.innerHTML = `
    <div class="toolbar">
      <div class="date-nav">
        <button class="btn icon" data-shift="-${days}" aria-label="Əvvəl">«</button>
        <button class="btn icon" data-shift="-1" aria-label="Əvvəlki gün">‹</button>
        <input type="date" value="${start}" data-date>
        <button class="btn icon" data-shift="1" aria-label="Növbəti gün">›</button>
        <button class="btn icon" data-shift="${days}" aria-label="Sonra">»</button>
        <button class="btn small" data-today>Bu gün</button>
      </div>
      <div class="seg small">${[7, 14, 30].map((n) => `<button data-days="${n}" class="${n === days ? 'on' : ''}">${n} gün</button>`).join('')}</div>
      <div class="legend">
        <span><i class="sw st-arriving"></i>Bron</span>
        <span><i class="sw st-occupied"></i>Oteldə</span>
        <span><i class="sw st-past"></i>Çıxış edib</span>
      </div>
    </div>
    ${canBook ? '<p class="hint">Boş xanaya klikləyin — həmin otaq həmin gecədən bron ediləcək.</p>' : ''}
    <div class="timeline card">
      <div class="tl-row tl-head" style="${cols}">
        <div class="tl-label"></div>
        ${dates.map((d, i) => `<div class="tl-day ${dayClass(d)}" style="grid-column:${i + 2}">${fmtDay(d).replace(',', '')}</div>`).join('')}
      </div>
      ${rooms.map(row).join('')}
    </div>`;

  const go = (q) => { ctx.setQuery(q); timeline(el, ctx); };
  el.querySelectorAll('[data-shift]').forEach((b) => b.addEventListener('click', () => go({ start: addDays(start, Number(b.dataset.shift)) })));
  el.querySelector('[data-date]').addEventListener('change', (e) => isDate(e.target.value) && go({ start: e.target.value }));
  el.querySelector('[data-today]').addEventListener('click', () => go({ start: addDays(t, -1) }));
  el.querySelectorAll('[data-days]').forEach((b) => b.addEventListener('click', () => go({ days: b.dataset.days })));
  el.querySelectorAll('[data-stay]').forEach((b) => b.addEventListener('click', () => openStayDetails(Number(b.dataset.stay))));
  el.querySelectorAll('.tl-cell').forEach((c) => c.addEventListener('click', () =>
    openReservationForm({ room_id: Number(c.dataset.room), check_in: c.dataset.day })));
}
