// Due-soon alerts: 15 minutes before a 12-hour stay ends, and again when its time has run out, reception
// gets a card in the corner (with a short sound, and a desktop notification if allowed) with Uzat / Çıxış.
import { get, post } from './api.js';
import { QTY } from './posMath.js';
import { esc, can, timeOf, nowStamp, toast } from './ui.js';
import { openStayExtend, checkoutStay } from './stays.js';
import { setHousekeeping } from './actions.js';
import { refreshKept } from './outbox.js';

const SOON = 15; // minutes
const seen = new Set(JSON.parse(sessionStorage.getItem('alerts-seen') || '[]'));
const remember = (key) => { seen.add(key); sessionStorage.setItem('alerts-seen', JSON.stringify([...seen].slice(-300))); };
let stack;
let timer;
let orderTimer;
let lastStays = [];
let lastRoomSig = null;

const loggedOut = () => document.body.classList.contains('logged-out');
const minutesUntil = (stamp, now) => Math.round((new Date(stamp.replace(' ', 'T')) - now) / 60000);

// The same call as the Android app's own sound (android/chime.py): four rising notes, twice, loud enough for a busy room.
let audio;
let lastBeep = 0;
function beep() {
  if (Date.now() - lastBeep < 2500) return; // several news at once: one call
  lastBeep = Date.now();
  try {
    audio ||= new AudioContext();
    audio.resume();
    const press = audio.createDynamicsCompressor();
    press.connect(audio.destination);
    for (const start of [0, 1.25]) {
      [1046.5, 1318.5, 1568, 2093].forEach((f, i) => {
        const at = audio.currentTime + 0.05 + start + i * 0.16;
        const long = i === 3 ? 0.9 : 0.28;
        const g = audio.createGain();
        g.gain.setValueAtTime(0.6, at);
        g.gain.exponentialRampToValueAtTime(0.001, at + long);
        g.connect(press);
        for (const [n, part] of [[1, 1], [2, 0.5]]) {
          const o = audio.createOscillator();
          const p = audio.createGain();
          o.frequency.value = f * n;
          p.gain.value = part;
          o.connect(p).connect(g);
          o.start(at);
          o.stop(at + long);
        }
      });
    }
  } catch { /* no sound available */ }
}

// A system notification when the app is in the background. Phones only allow them from a service worker.
let swReg = null;
// The version in the address: after a deploy the hosting's cache can't hand out the old worker.
const SW = `/sw.js?v=${/\/v\/([0-9a-f]+)\//.exec(import.meta.url)?.[1] || ''}`;
async function notify(title, body, tag, url) {
  if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
  try {
    if (swReg) await swReg.showNotification(title, { body, tag, data: { url }, icon: '/img/logo.png', renotify: true });
    else new Notification(title, { body, tag });
  } catch { /* ignore */ }
}
const askButton = () => ('Notification' in window && Notification.permission === 'default'
  ? '<button class="btn small ghost" data-x="notify" title="Proqram arxa planda olanda da (telefonda da) xəbər versin">Bildirişləri aç</button>' : '');

function show(stay, late, min) {
  const key = `${stay.id}|${stay.due_at}|${late ? 'late' : 'soon'}`;
  if (seen.has(key) || stack.querySelector(`[data-key="${CSS.escape(key)}"]`)) return;
  // A "soon" card is replaced by the "late" one for the same stay.
  stack.querySelectorAll(`[data-stay="${stay.id}"]`).forEach((c) => c.remove());
  const title = late ? `Otaq ${stay.room_number} — vaxtı bitib` : `Otaq ${stay.room_number} — ${min} dəq qalıb`;
  const text = `${stay.guest_name} · çıxış ${timeOf(stay.due_at)}${stay.due > 0 ? ` · borc var` : ''}`;
  const card = document.createElement('div');
  card.className = `alert-card ${late ? 'late' : ''}`;
  card.dataset.key = key;
  card.dataset.stay = stay.id;
  card.setAttribute('role', 'alert');
  card.innerHTML = `
    <h3>${esc(title)}</h3>
    <p>${esc(text)}</p>
    <div class="btn-row">
      <button class="btn small primary" data-x="extend">Uzat</button>
      <button class="btn small" data-x="out">Çıxış</button>
      <button class="btn small ghost" data-x="close">Bağla</button>
      ${askButton()}
    </div>`;
  card.addEventListener('click', async (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (!x) return;
    if (x === 'notify') { await Notification.requestPermission(); e.target.remove(); return; }
    remember(key);
    card.remove();
    if (x === 'extend') openStayExtend(stay, stay.room_rate);
    if (x === 'out') checkoutStay(stay);
  });
  stack.append(card);
  beep();
  notify(title, text, key, '/#/shift');
}

// ---- is the room ready for today's guest? (see src/readiness.js)
// Housekeeping: dirty rooms with a guest coming / waiting. Reception: the same, plus "room is ready" while the
// guest waits. A card stays until its room changes level; it beeps when the guest is waiting or it's late.
const READY_TITLE = {
  arriving: (a) => `Otaq ${a.room_number} — bu gün qonaq gəlir`,
  late: (a) => `Otaq ${a.room_number} — təmizlik gecikir`,
  waiting: (a) => `Otaq ${a.room_number} — qonaq gözləyir${a.waiting_minutes ? ` (${a.waiting_minutes} dəq)` : ''}`,
  ready: (a) => `Otaq ${a.room_number} hazırdır`,
};
function showReady(a) {
  const key = `ready|${a.reservation_id}|${a.level}`;
  const old = stack.querySelector(`[data-key="${CSS.escape(key)}"]`);
  if (old) { old.querySelector('h3').textContent = READY_TITLE[a.level](a); old.querySelector('p').textContent = a.text; return; }
  if (seen.has(key)) return;
  stack.querySelectorAll(`[data-res="${a.reservation_id}"]`).forEach((c) => c.remove());
  const hk = can('housekeeping') && a.level !== 'ready' && a.housekeeping === 'dirty';
  const card = document.createElement('div');
  card.className = `alert-card ${a.level === 'arriving' ? '' : a.level === 'ready' ? 'good' : 'late'}`;
  card.dataset.key = key;
  card.dataset.res = a.reservation_id;
  card.setAttribute('role', 'alert');
  card.innerHTML = `
    <h3>${esc(READY_TITLE[a.level](a))}</h3>
    <p>${esc(a.text)}</p>
    <div class="btn-row">
      ${hk ? '<button class="btn small primary" data-x="clean">Təmizlədim</button>' : ''}
      ${a.level === 'ready' && can('checkinout') ? '<button class="btn small primary" data-x="open">Giriş et</button>' : ''}
      ${!hk && a.level !== 'ready' ? '<button class="btn small" data-x="hk">Təmizliyə bax</button>' : ''}
      <button class="btn small ghost" data-x="close">Bağla</button>
      ${askButton()}
    </div>`;
  card.addEventListener('click', async (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (!x) return;
    if (x === 'notify') { await Notification.requestPermission(); e.target.remove(); return; }
    if (x === 'clean') { if (await setHousekeeping(a.room_id, 'clean')) card.remove(); return; }
    remember(key);
    card.remove();
    if (x === 'open') location.hash = `#/reservations/${a.reservation_id}`;
    if (x === 'hk') location.hash = '#/housekeeping';
  });
  stack.append(card);
  if (a.level !== 'arriving') beep();
  notify(READY_TITLE[a.level](a), a.text, key, a.level === 'ready' ? `/#/reservations/${a.reservation_id}` : '/#/housekeeping');
}

async function checkRooms() {
  if (loggedOut() || !(can('checkinout') || can('housekeeping'))) return;
  let data;
  try { data = await get('/alerts/rooms'); } catch { return; }
  // Housekeeping isn't told a room is ready (they made it so); reception gets every level.
  const mine = data.rooms.filter((a) => can('checkinout') || a.level !== 'ready');
  const keys = new Set(mine.map((a) => `ready|${a.reservation_id}|${a.level}`));
  // Something changed (a guest is waiting now, a room got cleaned elsewhere): the board the housekeeper has
  // open on her phone redraws itself, no need to press refresh.
  const sig = [...keys].sort().join(',');
  if (lastRoomSig !== null && sig !== lastRoomSig && location.hash.startsWith('#/housekeeping')) window.dispatchEvent(new Event('data-changed'));
  lastRoomSig = sig;
  stack.querySelectorAll('.alert-card[data-res]').forEach((c) => { if (!keys.has(c.dataset.key)) c.remove(); });
  for (const a of mine) showReady(a);
}

// ---- a waiter's order has arrived (views/order.js): a card and a sound at the desk, nothing is printed
let lastOrders = null;
const rung = new Set();
window.addEventListener('orders-seen', () => checkOrders());
async function checkOrders() {
  if (loggedOut() || !can('shift')) return;
  let list;
  try { list = await get('/orders/new?card=1'); } catch { return; }
  const keys = new Set(list.map((o) => o.uid));
  stack.querySelectorAll('.alert-card[data-order]').forEach((c) => { if (!keys.has(c.dataset.order)) c.remove(); });
  let fresh = false;
  for (const o of list) {
    if (stack.querySelector(`[data-order="${CSS.escape(o.uid)}"]`) || seen.has(`order|${o.uid}`)) continue;
    if (!rung.has(o.uid)) { rung.add(o.uid); fresh = true; }
    if (location.hash === '#/pos' && document.querySelector('[data-pos-places]')) continue; // the page itself has it on top
    const text = o.lines.filter((l) => l.state !== 'void').map((l) => `${l.qty === 100 ? '' : `${QTY(l.qty)} × `}${l.name}${l.note ? ` (${l.note})` : ''}`).join(', ');
    const card = document.createElement('div');
    card.className = 'alert-card good';
    card.dataset.order = o.uid;
    card.setAttribute('role', 'alert');
    card.innerHTML = `<h3>Yeni sifariş: ${esc(o.place)}</h3><p>${esc(text)}<br>${timeOf(o.at)} · ${esc(o.waiter)}</p>
      <div class="btn-row"><button class="btn small primary" data-x="ok">Qəbul et</button><button class="btn small" data-x="open">Restorana bax</button><button class="btn small ghost" data-x="close">Bağla</button>${askButton()}</div>`;
    card.addEventListener('click', async (e) => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (!x) return;
      if (x === 'notify') { await Notification.requestPermission(); e.target.remove(); return; }
      if (x === 'ok') {
        try { await post('/orders/seen', { uid: o.uid }); } catch (err) { toast(err.message, 'error'); return; }
        if (location.hash.startsWith('#/pos')) window.dispatchEvent(new Event('data-changed'));
      }
      remember(`order|${o.uid}`);
      card.remove();
      if (x === 'open') location.hash = '#/pos';
    });
    stack.append(card);
    notify(`Yeni sifariş: ${o.place}`, text, `order|${o.uid}`, '/#/pos');
  }
  if (fresh) beep();
  // The sales screen shows it by itself, unless a window is open on it.
  const sig = [...keys].join(',');
  if (lastOrders !== null && sig !== lastOrders && location.hash.startsWith('#/pos') && !document.querySelector('.modal-backdrop')) window.dispatchEvent(new Event('data-changed'));
  lastOrders = sig;
}

// ---- what /alerts/mine has and nothing above shows: a room to clean, an order taken in or ready, a bill or a change asked for.
// In the Android app the phone's own notification says it (android/, Listener.java).
const IN_APP = Number(/NRSApp\/(\d+)/.exec(navigator.userAgent)?.[1] || 0);
const APP_NOW = 3; // VERSION in android/build.sh
async function checkMine() {
  if (loggedOut() || IN_APP || !(can('housekeeping') || can('orders') || can('shift'))) return;
  let list;
  try { list = (await get('/alerts/mine')).filter((a) => /^(dirty|seen|cooked|bill|ask)\|/.test(a.key)); } catch { return; }
  const keys = new Set(list.map((a) => a.key));
  stack.querySelectorAll('.alert-card[data-mine]').forEach((c) => { if (!keys.has(c.dataset.mine)) c.remove(); });
  const fresh = list.filter((a) => !seen.has(a.key) && !rung.has(a.key));
  fresh.forEach((a) => rung.add(a.key));
  // Several rooms at once are one card, the phone's screen isn't covered with them. One cleaned meanwhile goes off it.
  const rooms = list.filter((a) => a.room && !seen.has(a.key));
  const sig = rooms.map((a) => a.key).join();
  const card = stack.querySelector('.alert-card[data-rooms]');
  if ((card?.dataset.rooms || '') !== sig) {
    card?.remove();
    if (rooms.length) mineCard(rooms.length === 1 ? rooms[0] : { title: `${rooms.length} otaq təmizlənməlidir`, text: `Otaq ${rooms.map((a) => a.room).join(', ')}`, url: '#/housekeeping' }, rooms.map((a) => a.key), sig, fresh.some((a) => a.room));
  }
  if (!fresh.length) return;
  // The page on the screen shows these itself: only the sound.
  const onPage = (a) => (/^(bill|ask)/.test(a.key) && document.querySelector('[data-pos-places], .pos-screen')) || (a.key.startsWith('seen') && location.hash.startsWith('#/order'));
  for (const a of fresh.filter((x) => !x.room && !onPage(x))) mineCard(a, [a.key]);
  beep();
}
function mineCard(a, keys, rooms = '', news = true) {
  const card = document.createElement('div');
  card.className = 'alert-card good';
  if (rooms) card.dataset.rooms = rooms; else [card.dataset.mine] = keys;
  card.setAttribute('role', 'alert');
  card.innerHTML = `<h3>${esc(a.title)}</h3><p>${esc(a.text)}</p>
    <div class="btn-row">${location.hash.startsWith(a.url) ? '' : '<button class="btn small primary" data-x="open">Bax</button>'}<button class="btn small ${location.hash.startsWith(a.url) ? '' : 'ghost'}" data-x="close">Bağla</button>${askButton()}</div>`;
  card.addEventListener('click', async (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (!x) return;
    if (x === 'notify') { await Notification.requestPermission(); e.target.remove(); return; }
    keys.forEach(remember);
    card.remove();
    if (x === 'open') location.hash = a.url;
  });
  stack.append(card);
  if (news) notify(a.title, a.text, keys.at(-1), `/${a.url}`);
}
/** An app installed before the current one hears of news later: said once a day. */
function oldApp() {
  if (!IN_APP || IN_APP >= APP_NOW) return;
  const day = nowStamp().slice(0, 10);
  if (localStorage.getItem('app-asked') === day) return;
  localStorage.setItem('app-asked', day);
  const card = document.createElement('div');
  card.className = 'alert-card';
  card.innerHTML = `<h3>Proqramın yeni versiyası var</h3><p>Bildirişlər dərhal gəlsin deyə yeniləyin.</p>
    <div class="btn-row"><a class="btn small primary" href="/app/nrs.apk" download>Yüklə</a><button class="btn small ghost" data-x>Sonra</button></div>`;
  card.addEventListener('click', (e) => { if (e.target.closest('a, [data-x]')) card.remove(); });
  stack.append(card);
}

let ticks = 0;
async function check(tick) {
  checkRooms();
  if (loggedOut() || !can('checkinout')) return;
  let data;
  try { data = await get('/stays/active'); if (!tick || ++ticks % 4 === 0) refreshKept(); } catch (e) {
    if (!e.network) return;
    data = { stays: lastStays, now: nowStamp() }; // no internet: the times are known, keep warning
  }
  lastStays = data.stays;
  const now = new Date(data.now.replace(' ', 'T'));
  const active = new Set();
  for (const s of data.stays) {
    const min = minutesUntil(s.due_at, now);
    if (min <= SOON) {
      active.add(String(s.id));
      show(s, min <= 0, min);
    }
  }
  // Extended or checked out: its card goes away.
  stack.querySelectorAll('.alert-card[data-stay]').forEach((c) => {
    const s = lastStays.find((x) => String(x.id) === c.dataset.stay);
    if (!s || !active.has(c.dataset.stay) || !c.dataset.key.startsWith(`${s.id}|${s.due_at}|`)) c.remove();
  });
}

export function startAlerts() {
  if (!swReg && 'serviceWorker' in navigator) navigator.serviceWorker.register(SW, { updateViaCache: 'none' }).then((r) => { swReg = r; }).catch(() => {});
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'alert-stack noprint';
    document.body.append(stack);
    window.addEventListener('data-changed', () => setTimeout(check, 300, false));
    window.addEventListener('live-change', () => { checkOrders(); checkMine(); check(true); });
    oldApp();
  }
  clearInterval(orderTimer);
  orderTimer = setInterval(() => { checkOrders(); checkMine(); }, 20 * 1000);
  checkOrders(); checkMine();
  clearInterval(timer);
  timer = setInterval(check, 30 * 1000, true); // live.js is quicker; this is the net under it, and for what only time brings
  check();
}
