// Housekeeping board: every room's cleaning status for today, changed with one tap.
import { get } from '../api.js';
import { esc, HK, can, empty, toast, today } from '../ui.js';
import { icon } from '../icons.js';
import { setHousekeeping } from '../actions.js';

const FILTERS = { dirty: 'Təmizlənməli', all: 'Hamısı', out_of_order: 'Xidmətdən kənar' };

function occupancy(r) {
  if (r.ready?.level === 'waiting') return [`Qonaq gözləyir${r.ready.waiting_minutes ? ` · ${r.ready.waiting_minutes} dəq` : ''}`, 'st-urgent'];
  if (r.ready?.level === 'late') return ['Gecikir · qonaq gəlir', 'st-urgent'];
  // The map counts a guest who already checked out today as the room's occupant; for cleaning the room is empty.
  const inRoom = r.occupant && r.occupant.status !== 'checked_out';
  if (inRoom && r.departing) return ['Bu gün çıxır', 'st-occupied'];
  if (inRoom) return ['Qonaq var', 'st-occupied'];
  if (r.ready || r.booking?.check_in === today()) return ['Bu gün gəlir', 'st-arriving'];
  if (r.occupant) return ['Qonaq çıxıb', 'st-available'];
  return ['Boş', 'st-available'];
}

// A dirty room gets one big button — the housekeeper taps it on her phone when she is done. The other
// statuses stay below as small buttons (a room broken down, or marked clean by mistake).
function actionsHtml(r) {
  const others = Object.entries(HK).filter(([k]) => k !== r.housekeeping);
  const small = `<div class="hk-more">${others.map(([k, l]) =>
    `<button type="button" class="btn small ghost" data-room="${r.id}" data-num="${esc(r.number)}" data-hk="${k}">${l}</button>`).join('')}</div>`;
  if (r.housekeeping === 'dirty') {
    return `<button type="button" class="btn primary hk-done" data-room="${r.id}" data-num="${esc(r.number)}" data-hk="clean">${icon('check')} Təmizlədim</button>
      <div class="hk-more">${others.filter(([k]) => k !== 'clean').map(([k, l]) =>
        `<button type="button" class="btn small ghost" data-room="${r.id}" data-num="${esc(r.number)}" data-hk="${k}">${l}</button>`).join('')}</div>`;
  }
  return small;
}

// Waiting guest first, then late, then arriving today.
const urgency = (r) => ({ waiting: 3, late: 2, arriving: 1 }[r.ready?.level] || (r.state === 'arriving' ? 1 : 0));

export async function housekeepingPage(el, ctx) {
  const data = await get('/map');
  if (!ctx.isCurrent()) return;
  const filter = FILTERS[ctx.query.f] ? ctx.query.f : 'dirty';
  const count = (s) => data.rooms.filter((r) => r.housekeeping === s).length;
  // Rooms whose guest arrives today come first: they must be ready soonest.
  const rooms = data.rooms
    .filter((r) => filter === 'all' || r.housekeeping === filter)
    .sort((a, b) => urgency(b) - urgency(a));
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
            <div class="hk-room hk-${r.housekeeping} ${['waiting', 'late'].includes(r.ready?.level) ? 'hk-urgent' : ''}">
              <div class="hk-room-head"><strong>${esc(r.number)}</strong><span class="room-chip small ${cls}">${occ}</span></div>
              <div class="muted small-text">${esc(r.type)}</div>
              ${editable ? actionsHtml(r) : `<div>${HK[r.housekeeping]}</div>`}
            </div>`;
          }).join('')}</div>
        </section>`).join('') : `<section class="card">${empty(filter === 'dirty' ? 'Bütün otaqlar təmizdir ✓' : 'Otaq yoxdur')}</section>`}
    </div>`;

  el.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
    ctx.setQuery({ f: b.dataset.f === 'dirty' ? '' : b.dataset.f });
    housekeepingPage(el, ctx);
  }));
  el.querySelectorAll('[data-hk]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    if (!(await setHousekeeping(b.dataset.room, b.dataset.hk))) { b.disabled = false; return; }
    toast(`${b.dataset.num} — ${HK[b.dataset.hk].toLocaleLowerCase('az')}`);
  }));
}
