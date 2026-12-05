// Housekeeping board: every room's cleaning status for today, changed with one tap.
import { get } from '../api.js';
import { esc, HK, can, empty } from '../ui.js';
import { setHousekeeping } from '../actions.js';

const FILTERS = { dirty: 'Təmizlənməli', all: 'Hamısı', out_of_order: 'Xidmətdən kənar' };

function occupancy(r) {
  if (r.departing) return ['Bu gün çıxır', 'st-occupied'];
  if (r.occupant) return ['Qonaq var', 'st-occupied'];
  if (r.state === 'arriving') return ['Bu gün gəlir', 'st-arriving'];
  return ['Boş', 'st-available'];
}

export async function housekeepingPage(el, ctx) {
  const data = await get('/map');
  if (!ctx.isCurrent()) return;
  const filter = FILTERS[ctx.query.f] ? ctx.query.f : 'dirty';
  const count = (s) => data.rooms.filter((r) => r.housekeeping === s).length;
  // Rooms whose guest arrives today come first: they must be ready soonest.
  const rooms = data.rooms
    .filter((r) => filter === 'all' || r.housekeeping === filter)
    .sort((a, b) => (b.state === 'arriving') - (a.state === 'arriving'));
  const floors = [...new Set(rooms.map((r) => r.floor))].sort((a, b) => a - b);
  const editable = can('housekeeping');

  el.innerHTML = `
    <div class="page">
      <header class="page-head"><div><h1>Təmizlik</h1>
        <p class="sub">${count('dirty')} çirkli · ${count('clean')} təmiz · ${count('out_of_order')} xidmətdən kənar</p></div></header>
      <div class="toolbar">
        <div class="seg small">${Object.entries(FILTERS).map(([k, l]) =>
          `<button data-f="${k}" class="${k === filter ? 'on' : ''}">${l}${k === 'dirty' || k === 'out_of_order' ? ` ${count(k)}` : ''}</button>`).join('')}</div>
      </div>
      ${rooms.length ? floors.map((f) => `
        <section class="card">
          <header class="card-head"><h2>Mərtəbə ${f}</h2></header>
          <div class="hk-grid">${rooms.filter((r) => r.floor === f).map((r) => {
            const [occ, cls] = occupancy(r);
            return `
            <div class="hk-room hk-${r.housekeeping}">
              <div class="hk-room-head"><strong>${esc(r.number)}</strong><span class="room-chip small ${cls}">${occ}</span></div>
              <div class="muted small-text">${esc(r.type)}</div>
              ${editable ? `<div class="seg small">${Object.entries(HK).map(([k, l]) =>
                `<button type="button" class="${r.housekeeping === k ? 'on' : ''}" data-room="${r.id}" data-hk="${k}">${l}</button>`).join('')}</div>`
                : `<div>${HK[r.housekeeping]}</div>`}
            </div>`;
          }).join('')}</div>
        </section>`).join('') : `<section class="card">${empty(filter === 'dirty' ? 'Bütün otaqlar təmizdir ✓' : 'Otaq yoxdur')}</section>`}
    </div>`;

  el.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
    ctx.setQuery({ f: b.dataset.f === 'dirty' ? '' : b.dataset.f });
    housekeepingPage(el, ctx);
  }));
  el.querySelectorAll('[data-hk]').forEach((b) => b.addEventListener('click', () => {
    if (!b.classList.contains('on')) setHousekeeping(b.dataset.room, b.dataset.hk);
  }));
}
