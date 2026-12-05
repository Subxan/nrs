import { get, post } from './api.js';
import { settings, session, can, esc, toast, handleForm, openModal } from './ui.js';
import { openReservationForm } from './actions.js';
import { initTheme } from './theme.js';
import { frontDesk } from './views/frontdesk.js';
import { roomMap } from './views/map.js';
import { reservationList } from './views/reservations.js';
import { reservationDetail } from './views/reservation.js';
import { moneyPage } from './views/money.js';
import { settingsPage } from './views/settings.js';
import { housekeepingPage } from './views/housekeeping.js';

// [path, page, menu item, permission needed ('any', one permission, or several joined with |)]
const routes = [
  [/^\/$/, frontDesk, '/', 'reservations.view'],
  [/^\/map$/, roomMap, '/map', 'any'],
  [/^\/housekeeping$/, housekeepingPage, '/housekeeping', 'housekeeping'],
  [/^\/reservations$/, reservationList, '/reservations', 'reservations.view'],
  [/^\/reservations\/(\d+)$/, reservationDetail, '/reservations', 'reservations.view'],
  [/^\/money$/, moneyPage, '/money', 'finance'],
  [/^\/users$/, () => location.replace('#/settings?tab=users'), '/settings', 'admin'], // old address
  [/^\/settings$/, settingsPage, '/settings', 'settings|rooms|admin'],
];
const allowed = (perm) => perm === 'any' || perm.split('|').some(can);

// Shows only the menu items and buttons this person may use.
function applyPermissions() {
  document.querySelectorAll('[data-perm]').forEach((e) => { e.hidden = !allowed(e.dataset.perm); });
}

const view = document.getElementById('view');
let renderId = 0;

async function render() {
  const id = ++renderId;
  const [path, qs = ''] = (location.hash.slice(1) || '/').split('?');
  const match = routes.find(([re]) => re.test(path));
  if (!match) { location.hash = '#/'; return; }
  const [re, page, nav, perm] = match;
  if (!allowed(perm)) {
    // e.g. housekeeping staff opening the reception page: go to the page they work on.
    const home = [['reservations.view', '#/'], ['housekeeping', '#/housekeeping'], ['finance', '#/money']].find(([p]) => can(p));
    location.replace(home ? home[1] : '#/map');
    return;
  }
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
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
  try {
    await page(view, ctx);
  } catch (e) {
    if (id === renderId) view.innerHTML = `<div class="page"><div class="error-box">Səhifəni yükləmək alınmadı: ${esc(e.message)}</div></div>`;
  }
}

export async function loadSettings() {
  Object.assign(settings, await get('/settings'));
  document.getElementById('hotel-name').textContent = settings.hotel_name;
  document.title = `${settings.hotel_name} · Otel idarəetməsi`;
}

// ---------------------------------------------------------------- login
const loggedOut = () => document.body.classList.contains('logged-out');

function showLogin(hotelName = settings.hotel_name) {
  document.querySelectorAll('.modal-backdrop').forEach((m) => m.remove());
  document.body.classList.add('logged-out');
  renderId++; // cancel any page that is still loading
  view.innerHTML = `
    <div class="login-wrap">
      <form class="login-card form">
        <span class="brand-mark">H</span>
        <div><h1>${esc(hotelName)}</h1><p class="sub">Davam etmək üçün hesabınıza daxil olun.</p></div>
        <label class="field"><span>İstifadəçi adı</span><input name="username" autocomplete="username" autocapitalize="off" required></label>
        <label class="field"><span>Şifrə</span><input type="password" name="password" autocomplete="current-password" required></label>
        <div class="form-error" hidden></div>
        <button type="submit" class="btn primary">Daxil ol</button>
      </form>
    </div>`;
  const form = view.querySelector('form');
  form.username.focus();
  handleForm(form, async ({ username, password }) => {
    await post('/auth/login', { username, password });
    document.body.classList.remove('logged-out');
    await start();
  });
}

async function start() {
  const me = await get('/auth/me');
  session.user = me.user;
  session.authEnabled = me.auth_enabled;
  document.getElementById('user-box').hidden = !me.user;
  document.getElementById('whoami').textContent = me.user ? me.user.username : '';
  document.getElementById('whogroup').textContent = me.user ? me.user.group_name : '';
  applyPermissions();
  if (me.auth_enabled && !me.logged_in) return showLogin(me.hotel_name);
  document.body.classList.remove('logged-out');
  await loadSettings().catch((e) => toast(e.message, 'error'));
  render();
}

window.addEventListener('hashchange', () => !loggedOut() && render());
window.addEventListener('data-changed', () => !loggedOut() && render());
window.addEventListener('auth-required', () => !loggedOut() && showLogin());
document.getElementById('new-res').addEventListener('click', () => openReservationForm());
initTheme(document.getElementById('theme-switch'));
document.getElementById('change-pass').addEventListener('click', changeOwnPassword);
document.getElementById('logout').addEventListener('click', async () => {
  await post('/auth/logout').catch(() => {});
  showLogin();
});

// The server refused something: an administrator may have changed this person's group. Re-read it
// (at most every few seconds) so the menu and buttons match again.
let lastRecheck = 0;
window.addEventListener('permission-denied', () => {
  if (loggedOut() || Date.now() - lastRecheck < 5000) return;
  lastRecheck = Date.now();
  start().catch(() => {});
});

function changeOwnPassword() {
  openModal({
    title: 'Şifrəni dəyiş',
    body: `
      <form class="form">
        <input type="text" name="username" value="${esc(session.user?.username)}" autocomplete="username" hidden>
        <label class="field"><span>Hazırkı şifrə</span><input type="password" name="current" autocomplete="current-password" required></label>
        <label class="field"><span>Yeni şifrə</span><input type="password" name="password" autocomplete="new-password" minlength="8" required></label>
        <label class="field"><span>Yeni şifrəni təkrarlayın</span><input type="password" name="password2" autocomplete="new-password" required></label>
        <p class="hint">Ən azı 8 simvol. Digər cihazlardakı girişləriniz bağlanacaq.</p>
        <div class="form-error" hidden></div>
        <footer class="modal-foot"><button type="button" class="btn" data-close>İmtina</button><button type="submit" class="btn primary">Yadda saxla</button></footer>
      </form>`,
    onMount(el, close) {
      handleForm(el.querySelector('form'), async (v) => {
        if (v.password !== v.password2) throw new Error('Yeni şifrələr eyni deyil');
        await post('/auth/password', { current: v.current, password: v.password });
        close();
        toast('Şifrəniz dəyişdirildi');
      });
    },
  });
}

start().catch((e) => {
  view.innerHTML = `<div class="page"><div class="error-box">Serverə qoşulmaq alınmadı: ${esc(e.message)}</div></div>`;
});
