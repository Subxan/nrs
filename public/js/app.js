import { prepareReader } from './ocr.js';
import { get, post } from './api.js';
import { settings, session, can, esc, toast, showAlert, confirmDialog, handleForm, openModal, enhanceDates, startPagers, staffNames } from './ui.js';
import { openReservationForm } from './actions.js';
import { initTheme } from './theme.js';
import { frontDesk } from './views/frontdesk.js';
import { roomMap } from './views/map.js';
import { reservationList } from './views/reservations.js';
import { reservationDetail } from './views/reservation.js';
import { moneyPage } from './views/money.js';
import { settingsPage } from './views/settings.js';
import { housekeepingPage } from './views/housekeeping.js';
import { shiftPage } from './views/shift.js';
import { shiftReportPage } from './views/shiftReport.js';
import { expensesPage } from './views/expenses.js';
import { startAlerts } from './alerts.js';
import { net } from './net.js';
import { startLive } from './live.js';
import { drawTabs, markTab } from './mobile.js';
import { clearDrafts, draftsFor } from './draft.js';
import { offlinePage, drawBar, waitingCount } from './offline.js';
import { clearKept, flush, drawFromMemory, endMemory, changedSince, startDrawing, endDrawing, forget } from './outbox.js';
import { startVisit, seen, endVisit } from './visits.js';
import { speedPage } from './views/speed.js';
import { startIcons, icon } from './icons.js';
import { dashboardPage } from './views/dashboard.js';
import { guestsPage } from './views/guests.js';
import { posPage } from './views/pos.js';
import { orderPage, sendWaitingOrders } from './views/order.js';
import { appPage } from './views/mobileApp.js';
import { openSecondStep } from './views/secondStep.js';

// [path, page, menu item, permission needed ('any', one permission, or several joined with |)]
const routes = [
  [/^\/dashboard$/, dashboardPage, '/dashboard', 'finance'],
  [/^\/$/, frontDesk, '/', 'reservations.view'],
  [/^\/shift$/, shiftPage, '/shift', 'shift|checkinout'],
  [/^\/shift\/(\d+)$/, shiftPage, '/shift', 'shift|checkinout|finance'],
  [/^\/pos$/, posPage, '/pos', 'shift|finance'],
  [/^\/order$/, orderPage, '/order', 'orders'],
  [/^\/app$/, appPage, '', 'any'],
  [/^\/map$/, roomMap, '/map', 'any'],
  [/^\/housekeeping$/, housekeepingPage, '/housekeeping', 'housekeeping'],
  [/^\/reservations$/, reservationList, '/reservations', 'reservations.view'],
  [/^\/reservations\/(\d+)$/, reservationDetail, '/reservations', 'reservations.view'],
  [/^\/guests$/, guestsPage, '/guests', 'guests'],
  [/^\/guests\/(\d+)$/, guestsPage, '/guests', 'guests'],
  [/^\/money$/, moneyPage, '/money', 'finance'],
  [/^\/shift-report$/, shiftReportPage, '/shift-report', 'finance'],
  [/^\/expenses$/, expensesPage, '/expenses', 'finance'],
  [/^\/speed$/, speedPage, '', 'any'],
  [/^\/users$/, () => location.replace('#/settings?tab=staff'), '/settings', 'admin'], // old address
  [/^\/settings$/, settingsPage, '/settings', 'settings|rooms|admin|finance'],
];
const allowed = (perm) => perm === 'any' || perm.split('|').some(can);

// Shows only the menu items and buttons this person may use.
function applyPermissions() {
  document.querySelectorAll('[data-perm]').forEach((e) => { e.hidden = !allowed(e.dataset.perm); });
  // A menu heading shows only if something under it does.
  document.querySelectorAll('.sidebar .nav-group').forEach((g) => {
    let n = g.nextElementSibling; let any = false;
    while (n && !n.classList.contains('nav-group')) { if (!n.hidden) any = true; n = n.nextElementSibling; }
    g.hidden = !any;
  });
  drawTabs();
  localStorage.setItem('nav', [...document.querySelectorAll('.sidebar nav > *')].map((e) => (e.hidden ? 1 : 0)).join('')); // nav-boot.js
}

// "Yenilə" turns until the fresh data is on the page (long enough to be seen), then shows a tick.
let refreshing = false;
function markRefresh(state) {
  const b = view.querySelector('[data-refresh]');
  if (!b) return;
  b.classList.toggle('spin', state === 'spin');
  b.classList.toggle('done', state === 'done');
  b.innerHTML = icon(state === 'done' ? 'check' : 'refresh');
  b.title = { spin: 'Yenilənir…', done: 'Yeniləndi' }[state] || 'Yenilə';
  b.setAttribute('aria-label', b.title);
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  markRefresh('spin');
  await Promise.all([render(), new Promise((r) => { setTimeout(r, 600); })]);
  refreshing = false;
  markRefresh(offlineShown ? '' : 'done');
  setTimeout(() => { if (!refreshing) markRefresh(''); }, 1500);
}

// Top-right of every page: refresh (icon, with a tooltip) and "Yeni rezervasiya".
function addHeadTools() {
  const head = view.querySelector('.page-head');
  if (!head || head.querySelector('.head-tools')) return;
  const tools = document.createElement('div');
  tools.className = 'head-tools';
  tools.innerHTML = `<button class="btn icon-btn" data-refresh title="Yenilə" aria-label="Yenilə">${icon('refresh')}</button>
    ${can('reservations.edit') && !head.querySelector('[data-new]') ? `<button class="btn primary ${/^#?\/?(map|dashboard)?(\?|$)/.test(location.hash.slice(1)) ? '' : 'desk-only'}" data-new-res aria-label="Yeni rezervasiya">${icon('plus')} <span class="w-only">Yeni rezervasiya</span><span class="p-only">Bron</span></button>` : ''}`;
  // Pages with their own toolbar: the tools join it after a separator, so it wraps as one row.
  const row = head.querySelector(':scope > .btn-row');
  if (row) { row.insertAdjacentHTML('beforeend', '<span class="tb-sep" aria-hidden="true"></span>'); row.append(tools); } else head.append(tools);
  tools.querySelector('[data-refresh]').addEventListener('click', refresh);
  if (refreshing) markRefresh('spin'); // the page was drawn anew under a turning button
  tools.querySelector('[data-new-res]')?.addEventListener('click', () => openReservationForm());
}

const view = document.getElementById('view');
let renderId = 0;
let booted = false; // signed in and the first page drawn; false while the program was opened without internet
let offlineShown = false; // the last known state is on screen instead of the page asked for

// Opened by a click, a page answers at once: as it was a moment ago if it has been open before (then it is brought up
// to date behind), otherwise its name and "Yüklənir". Before, the old page stayed until the server had answered.
let touched = false; // something was typed on the page: it isn't drawn again under the person's hands
view.addEventListener('input', () => { touched = true; });
const busy = () => touched || document.querySelector('.modal-backdrop') || view.querySelector('.dropdown:not([hidden])');
async function bringUpToDate(id, used) {
  markRefresh('spin');
  const changed = await changedSince(used).catch(() => false);
  while (changed && id === renderId && busy()) {
    if (touched) break;
    await new Promise((r) => { setTimeout(r, 500); });
  }
  if (id !== renderId) return;
  if (changed && !touched) render({ quick: true, again: true }); else markRefresh('');
}
// Somebody saved something elsewhere (live.js): the page asks again for what it shows and is drawn anew only if that is
// different now, never under somebody's hands: not while typing, with a window or a menu open, or on the sales screen.
let shown = { id: 0, answers: new Map() };
let looking = false; let again = false;
const inHand = () => busy() || view.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
async function followChanges() {
  if (looking) { again = true; return; }
  if (!booted || loggedOut() || net.down || document.hidden) return; // hidden: asked when it is looked at again
  looking = true;
  try {
    do {
      again = false;
      const { id, answers } = shown;
      if (id !== renderId || !answers.size || view.querySelector('.pos-screen, .ord')) break; // those two follow by themselves
      forget();
      const differs = await changedSince(answers).catch(() => false);
      if (differs && id === renderId) {
        for (let n = 0; inHand() && id === renderId && n < 600; n++) await new Promise((r) => { setTimeout(r, 1000); });
        if (id === renderId && !inHand()) await render();
      }
      await new Promise((r) => { setTimeout(r, 1500); }); // a busy minute doesn't keep an old computer drawing
    } while (again);
  } finally { looking = false; }
}
window.addEventListener('live-change', followChanges);
const QUICK = /^\/(dashboard|shift|pos|map|housekeeping|reservations|guests|money|shift-report|expenses)?$/;

async function render({ quick = false, open = false, again = false } = {}) {
  const id = ++renderId;
  const [path, qs = ''] = (location.hash.slice(1) || '/').split('?');
  const match = routes.find(([re]) => re.test(path));
  if (!match) { location.hash = '#/'; return; }
  const [re, page, nav, perm] = match;
  if (!allowed(perm)) {
    // e.g. housekeeping staff opening the reception page: go to the page they work on.
    const home = [['finance', '#/dashboard'], ['shift', '#/shift'], ['reservations.view', '#/'], ['orders', '#/order'], ['housekeeping', '#/housekeeping'], ['finance', '#/money']].find(([p]) => can(p));
    location.replace(home ? home[1] : '#/map');
    return;
  }
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
  markTab();
  const ctx = {
    params: path.match(re).slice(1),
    query: Object.fromEntries(new URLSearchParams(qs)),
    isCurrent: () => id === renderId,
    setQuery(q) {
      const merged = new URLSearchParams({ ...ctx.query, ...q });
      for (const [k, v] of [...merged]) if (v === '' || v == null) merged.delete(k);
      const s = merged.toString();
      history.replaceState(null, '', `#${path}${s ? '?' + s : ''}`);
      Object.assign(ctx.query, q);
    },
  };
  const visit = open && path !== '/speed' ? startVisit(path) : null;
  if (open) {
    touched = false;
    const was = view.firstElementChild;
    setTimeout(() => {
      if (id !== renderId) return;
      if (was && view.firstElementChild === was) {
        document.body.classList.remove('on-pos');
        const name = document.querySelector('.sidebar [data-nav].active')?.textContent.trim() || '';
        view.innerHTML = `<div class="page"><header class="page-head"><div><h1>${esc(name)}</h1></div></header><section class="card"><div class="loading">Yüklənir…</div></section></div>`;
      }
      if (visit) seen(visit);
    }, 120);
  }
  const used = quick && !qs && QUICK.test(path) ? drawFromMemory() : null;
  try {
    const answers = startDrawing();
    try { await page(view, ctx); } finally { endMemory(used); endDrawing(answers); }
    if (id === renderId) { shown = { id, answers }; if (!open) touched = false; } // drawn anew: nothing typed is left on it
    if (visit) endVisit(visit);
    if (id === renderId) addHeadTools();
    if (id === renderId && used?.size && !again) bringUpToDate(id, used);
    offlineShown = false;
    document.body.classList.toggle('on-order', path === '/order');
    document.body.classList.toggle('on-pos', !!view.querySelector('.pos-screen'));
  } catch (e) {
    if (visit) endVisit(visit, true);
    if (id === renderId && e.network) { offlineShown = true; offlinePage(view); return; }
    if (id === renderId) view.innerHTML = `<div class="page"><div class="error-box">Səhifəni yükləmək alınmadı: ${esc(e.message)}</div></div>`;
  }
}

const loadStaffNames = () => get('/staff/names').then((n) => Object.assign(staffNames, n)).catch(() => {});
export async function loadSettings(known) {
  Object.assign(settings, known || await get('/settings'));
  loadStaffNames();
  document.getElementById('hotel-name').textContent = settings.hotel_name;
  document.title = `${settings.hotel_name} · Otel idarəetməsi`;
}

// ---------------------------------------------------------------- login
const loggedOut = () => document.body.classList.contains('logged-out');

function showLogin(hotelName = settings.hotel_name) {
  document.querySelectorAll('.modal-backdrop').forEach((m) => m.remove());
  document.body.classList.add('logged-out');
  localStorage.removeItem('nav');
  clearKept(); // guests' names don't stay on a computer nobody is signed in to
  drawBar();
  renderId++; // cancel any page that is still loading
  view.innerHTML = `
    <div class="login-wrap">
      <form class="login-card form">
        <img class="brand-mark" src="/img/logo.png" alt="">
        <div><h1>${esc(hotelName)}</h1><p class="sub">Davam etmək üçün hesabınıza daxil olun.</p></div>
        <label class="field"><span>İstifadəçi adı</span><input name="username" autocomplete="username" autocapitalize="off" required></label>
        <label class="field"><span>Şifrə</span><input type="password" name="password" autocomplete="current-password" required></label>
        <label class="field" data-code hidden><span>Telefondakı 6 rəqəmli kod</span><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7"></label>
        <div class="form-error" hidden></div>
        <button type="submit" class="btn primary">Daxil ol</button>
      </form>
    </div>`;
  const form = view.querySelector('form');
  form.username.focus();
  handleForm(form, async ({ username, password, code }) => {
    try { await post('/auth/login', { username, password, ...(code ? { code } : {}) }); } catch (e) {
      if (e.code === 'need_code') { form.querySelector('[data-code]').hidden = false; form.code.focus(); }
      throw e;
    }
    localStorage.removeItem(LOGOUT);
    document.body.classList.remove('logged-out');
    await start();
  });
}

const LOGOUT = 'logout-pending'; // "Hesabdan çıx" pressed without internet: done as soon as it is back
async function start() {
  if (localStorage.getItem(LOGOUT)) { await post('/auth/logout'); localStorage.removeItem(LOGOUT); }
  const me = await get('/auth/me');
  booted = true;
  document.body.classList.remove('offline-boot');
  session.user = me.user;
  session.authEnabled = me.auth_enabled;
  showMyName();
  document.getElementById('whogroup').textContent = me.user ? me.user.group_name : 'giriş qurulmayıb';
  document.querySelectorAll('[data-account]').forEach((e) => { e.hidden = !me.user; });
  applyPermissions();
  document.body.classList.remove('booting');
  if (me.auth_enabled && !me.logged_in) return showLogin(me.hotel_name);
  document.body.classList.remove('logged-out');
  await loadSettings(me.settings).catch((e) => toast(e.message, 'error'));
  // The owner / manager / accountant starts on the dashboard: everything at a glance.
  if (can('finance') && ['', '#', '#/'].includes(location.hash)) history.replaceState(null, '', '#/dashboard');
  startLive();
  render({ open: true });
  startAlerts();
  if (can('checkinout') || can('reservations.edit') || can('guests')) setTimeout(() => prepareReader().catch(() => {}), 60000);
  drawBar();
  flush().catch(() => {}); // written without internet before a refresh
  sendWaitingOrders();
  document.getElementById('second-step-state').textContent = me.second_step ? 'açıq' : '';
  session.secondStep = !!me.second_step;
  const left = draftsFor(me.user?.id);
  if (left.length) showAlert('Yarımçıq qalan forma var. Həmin formanı açanda bərpa edə bilərsiniz', left.map((d) => `${d.title} · ${d.label}`), 12000);
}

// Opened without internet: the last known state, no menu. The program starts by itself when it is back.
function boot() {
  return start().catch((e) => {
    if (e.network) {
      booted = false;
      document.body.classList.remove('booting');
      document.body.classList.add('offline-boot');
      offlinePage(view);
      return;
    }
    view.innerHTML = `<div class="page"><div class="error-box">Serverə qoşulmaq alınmadı: ${esc(e.message)}</div></div>`;
  });
}
window.addEventListener('outbox-sent', (e) => {
  toast(`${e.detail} yazı bazaya düşdü`);
  window.dispatchEvent(new Event('data-changed'));
});
let wasDown = false;
window.addEventListener('net-change', () => {
  if (net.down) { wasDown = true; return; }
  if (!booted) { wasDown = false; boot(); return; }
  if (!wasDown) return;
  wasDown = false;
  if (loggedOut()) return;
  toast('İnternet qayıtdı');
  // First what was written meanwhile, then the page with everything in it.
  flush().catch(() => 0).then((n) => { if (!n) window.dispatchEvent(new Event('data-changed')); });
});

window.addEventListener('hashchange', () => booted && !loggedOut() && render({ quick: true, open: true }));
window.addEventListener('data-changed', () => booted && !loggedOut() && render());
window.addEventListener('auth-required', () => !loggedOut() && showLogin());
// The account menu above the user card: theme, password, log out. The chevron turns when it opens.
const userCard = document.getElementById('user-card');
const userMenu = document.getElementById('user-menu');
const setMenu = (open) => {
  userMenu.hidden = !open;
  userCard.setAttribute('aria-expanded', String(open));
  userCard.classList.toggle('open', open);
};
userCard.addEventListener('click', (e) => { e.stopPropagation(); setMenu(userMenu.hidden); });
document.addEventListener('click', (e) => { if (!userMenu.hidden && !e.target.closest('#user-box')) setMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !userMenu.hidden) setMenu(false); });
userMenu.addEventListener('click', (e) => { if (e.target.closest('.um-item')) setMenu(false); });
initTheme(document.getElementById('theme-switch'));
enhanceDates();
startIcons();
startPagers();
// Drop-down menus on pages ("İxrac"): open on click, close on a choice, outside click or Esc.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-menu]');
  document.querySelectorAll('.menu-wrap .dropdown:not([hidden])').forEach((d) => {
    if (btn && d.parentElement.contains(btn)) return;
    d.hidden = true;
    d.parentElement.querySelector('[data-menu]')?.setAttribute('aria-expanded', 'false');
  });
  if (btn) {
    const d = btn.parentElement.querySelector('.dropdown');
    d.hidden = !d.hidden;
    btn.setAttribute('aria-expanded', String(!d.hidden));
    d.style.transform = '';
    const { left } = d.getBoundingClientRect(); // on a phone it would begin outside the screen
    if (!d.hidden && left < 8) d.style.transform = `translateX(${Math.ceil(8 - left)}px)`;
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.querySelectorAll('.menu-wrap .dropdown').forEach((d) => { d.hidden = true; });
});
document.getElementById('my-details').addEventListener('click', openMyDetails);
// Of no use inside the phone app: it is installed already.
if (/NRSApp\//.test(navigator.userAgent)) document.querySelectorAll('[data-web]').forEach((e) => e.remove());
if (window.NRSPhone) window.print = () => window.NRSPhone.print(); // an app's page can't print by itself (android/, MainActivity)
document.getElementById('second-step').addEventListener('click', openSecondStep);
document.getElementById('logout').addEventListener('click', async () => {
  const n = waitingCount();
  if (n && !(await confirmDialog(`${n} yazı hələ bazaya düşməyib. Çıxsanız itməyəcək, amma yalnız siz bu kompüterdə yenidən daxil olanda göndəriləcək.`,
    { title: 'Göndərilməmiş yazılar var', icon: 'alert', tone: 'warn', ok: 'Yenə də çıx' }))) return;
  clearDrafts();
  await post('/auth/logout').catch((e) => { if (e.network) localStorage.setItem(LOGOUT, '1'); });
  showLogin();
});

// The server refused something: an administrator may have changed this person's group. Re-read it
// (at most every few seconds) so the menu and buttons match again.
let lastRecheck = 0;
// A long list was cut by the server: once per page, tell the user to narrow it down.
let truncatedShown = '';
window.addEventListener('list-truncated', (e) => {
  if (truncatedShown === location.hash) return;
  truncatedShown = location.hash;
  toast(`Siyahı çox uzundur — yalnız ilk ${e.detail} sətir göstərilir. Tarix aralığını daraldın və ya axtarışdan istifadə edin.`, 'error');
});

window.addEventListener('permission-denied', () => {
  if (loggedOut() || Date.now() - lastRecheck < 5000) return;
  lastRecheck = Date.now();
  start().catch(() => {});
});

function showMyName() {
  const name = session.user ? session.user.name || session.user.username : '';
  document.getElementById('whoami').textContent = name || 'Hesabsız rejim';
  document.getElementById('avatar').textContent = name ? name.slice(0, 1).toLocaleUpperCase('az') : 'H';
}

/** One's own name as others see it (staff list, receipts, shifts) and one's password, in one window. */
function openMyDetails() {
  const { username, name } = session.user;
  openModal({
    title: 'Məlumatlarım',
    subtitle: `Giriş adı: ${username}`,
    body: `
      <form class="form">
        <input type="text" name="username" value="${esc(username)}" autocomplete="username" hidden>
        <label class="field"><span>Ad Soyad *</span><input name="name" value="${esc(name || '')}" maxlength="60" autocomplete="name" required></label>
        <h3>Şifrəni dəyiş</h3>
        <p class="hint">Dəyişmirsinizsə, boş saxlayın.</p>
        <label class="field"><span>Hazırkı şifrə</span><input type="password" name="current" autocomplete="current-password"></label>
        <label class="field"><span>Yeni şifrə</span><input type="password" name="password" autocomplete="new-password"></label>
        <label class="field"><span>Yeni şifrəni təkrarlayın</span><input type="password" name="password2" autocomplete="new-password"></label>
        <p class="hint">Ən azı 8 simvol. Digər cihazlardakı girişləriniz bağlanacaq.</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        const newPass = v.password || v.password2;
        if (newPass && !v.current) throw new Error('Hazırkı şifrəni yazın');
        if (newPass && v.password !== v.password2) throw new Error('Yeni şifrələr eyni deyil');
        if (newPass && v.password.length < 8) throw new Error('Yeni şifrə ən azı 8 simvol olmalıdır');
        if (v.name.trim() !== session.user.name) {
          session.user.name = (await post('/me', { name: v.name })).name;
          showMyName();
          await loadStaffNames();
        }
        if (newPass) await post('/auth/password', { current: v.current, password: v.password });
        close();
        toast(newPass ? 'Yadda saxlanıldı, şifrəniz dəyişdi' : 'Yadda saxlanıldı');
        window.dispatchEvent(new Event('data-changed'));
      });
    },
  });
}

boot();
