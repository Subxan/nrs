// Without internet: the bar at the bottom of the screen, and the last known state of the rooms (read only).
// The state is kept on reception's computer only, and only what is needed at the desk: room, guest name, times
// and debt. No phone or document numbers. Removed on "Hesabdan çıx", when the session ends, and after 24 hours.
import { net, checkNet } from './net.js';
import { get } from './api.js';
import { esc, money, can, session, settings, fmtStamp, fmtShort } from './ui.js';
import { minutesUntil, leftText } from './views/shift.js';
import { icon } from './icons.js';

const KEY = 'last-state';
const MAX_AGE = 24 * 3600 * 1000;

export const clearSnapshot = () => localStorage.removeItem(KEY);
export function readSnapshot() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Date.now() - s.at < MAX_AGE) return s;
  } catch { /* unreadable */ }
  clearSnapshot();
  return null;
}

/** Called with the fresh list of 12-hour stays (alerts.js, twice a minute and after every change). */
export async function saveSnapshot() {
  if (!can('checkinout')) return clearSnapshot();
  const user = session.user;
  let map;
  try { map = await get('/map'); } catch { return; }
  if (session.user !== user || document.body.classList.contains('logged-out')) return; // signed out meanwhile
  const rooms = map.rooms.map((r) => {
    const o = r.occupant;
    return { number: r.number, hk: r.housekeeping, coming: r.state === 'arriving' ? r.booking?.guest_name || '' : undefined,
      guest: o ? o.guest_name || 'Qonaq' : undefined, due_at: o?.due_at, check_out: o?.check_out, due: o?.due };
  });
  try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), hotel: settings.hotel_name, currency: settings.currency, rooms })); } catch { /* storage full */ }
}

const clock = (at) => {
  const d = new Date(at);
  const t = d.toTimeString().slice(0, 5);
  return d.toDateString() === new Date().toDateString() ? t : `${d.getDate()}.${String(d.getMonth() + 1).padStart(2, '0')} ${t}`;
};

// ------------------------------------------------------------------ the bar
let bar;
function drawBar() {
  const show = net.down || net.slow > 0;
  document.body.classList.toggle('net-bar-on', show);
  if (!show) { bar?.remove(); bar = null; return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.setAttribute('role', 'status');
    document.body.append(bar);
    bar.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      b.disabled = true;
      await checkNet();
      b.disabled = false;
    });
  }
  bar.className = `net-bar noprint ${net.down ? 'down' : ''}`;
  bar.innerHTML = net.down
    ? `${icon('alert')}<span><strong>İnternet yoxdur.</strong> Qayıdana qədər giriş, ödəniş və satış yazılmır.</span><button type="button" class="btn small">Yoxla</button>`
    : `${icon('clock')}<span><strong>İnternet zəifdir.</strong> Cavab gözlənilir…</span>`;
}
window.addEventListener('net-change', drawBar);

// ------------------------------------------------------------------ the page shown instead of a page that can't load
export function offlinePage(el) {
  const s = readSnapshot();
  if (!s) {
    el.innerHTML = `<div class="page"><section class="card narrow"><h2>İnternet yoxdur</h2>
      <p class="hint">Bağlantı qayıdan kimi proqram özü açılacaq. Uzun çəksə, iş telefonunun internetini kompüterə qoşun.</p></section></div>`;
    return;
  }
  if (s.currency) settings.currency = s.currency;
  const taken = s.rooms.filter((r) => r.guest !== undefined);
  const free = s.rooms.filter((r) => r.guest === undefined);
  const group = (label, list) => (list.length ? `<p class="off-rooms"><span>${label}</span>${list.map((r) =>
    `<b>${esc(r.number)}${r.coming !== undefined ? `<em> · bu gün gəlir${r.coming ? `: ${esc(r.coming)}` : ''}</em>` : ''}</b>`).join('')}</p>` : '');
  const row = (r) => {
    const m = r.due_at ? minutesUntil(r.due_at) : null;
    return `<tr><td><strong>${esc(r.number)}</strong></td><td>${esc(r.guest)}</td>
      <td>${r.due_at ? fmtStamp(r.due_at) : fmtShort(r.check_out)}</td>
      <td class="${m !== null && m <= 0 ? 'neg' : ''}">${m === null ? 'rezervasiya' : leftText(m)}</td>
      <td class="num">${r.due > 0 ? `<strong class="neg">${money(r.due)}</strong>` : r.due === undefined ? '' : '—'}</td></tr>`;
  };
  el.innerHTML = `<div class="page" data-offline>
    <header class="page-head"><div><h1>Son vəziyyət · ${clock(s.at)}</h1>
      <p class="sub">İnternet kəsilməzdən əvvəlki məlumat. Yalnız baxmaq üçündür. Bu müddətdə olan girişləri vərəqdə qeyd edin, internet qayıdanda formada əsl giriş vaxtını yazın.</p></div></header>
    <section class="card"><header class="card-head"><h2>${icon('bed')} Otaqlarda</h2><span class="badge">${taken.length}</span></header>
      ${taken.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Otaq</th><th>Qonaq</th><th>Çıxış</th><th>Vaxt</th><th class="num">Borc</th></tr></thead>
        <tbody>${taken.map(row).join('')}</tbody></table></div>` : '<p class="muted">Oteldə qonaq yox idi.</p>'}</section>
    <section class="card"><header class="card-head"><h2>${icon('door')} Boş otaqlar</h2><span class="badge">${free.length}</span></header>
      ${group('Təmiz', free.filter((r) => r.hk === 'clean'))}${group('Çirkli', free.filter((r) => r.hk === 'dirty'))}
      ${group('Xidmətdən kənar', free.filter((r) => r.hk === 'out_of_order'))}</section>
  </div>`;
}
setInterval(() => { const p = document.querySelector('[data-offline]'); if (p && net.down) offlinePage(p.parentElement); }, 60000);
