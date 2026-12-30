// Working without internet. Two parts, both on this computer only:
// 1. The last answers of the pages reception works on (KEEP): shown when the server can't be reached.
//    Phone and document numbers are left out. Removed when the person signs out or the session ends.
// 2. The outbox: what is written meanwhile (check-in, payment, extending, check-out, restaurant, expense, wage, a new reservation)
//    waits here, shows on those pages at once, and is sent in the same order, with the time it happened, when
//    the connection is back. Each entry has its key, so it is written once however often it is sent.
//    Entries stay until the server has them, even over a sign-out; only the person who wrote them sends them.
import { net, checkNet } from './net.js';
import { api, sendOnce, noAnswer } from './api.js';
import { can, session, settings, nowStamp, today } from './ui.js';
import { billTotal, billText } from './posMath.js';

const KEEP = ['/auth/me', '/settings', '/staff/names', '/staff', '/rooms', '/map', '/shift/current', '/stays/active', '/availability/blocks', '/pos/menu', '/pos/checks', '/orders/screen'];
const KEPT = 'kept:';
const MAX_AGE = 24 * 3600 * 1000;
const BOX = 'outbox';
const QUEUE = /^\/(stays(\/-?\d+\/(pay|extend|checkout))?|shift\/(restaurant|expense|wage)|reservations|pos\/checks)$/;
const PRIVATE = new Set(['phone', 'id_document', 'fin', 'email']);

const read = (k, or) => { try { return JSON.parse(localStorage.getItem(k)) ?? or; } catch { return or; } };
const uid = () => session.user?.id ?? 0;

// ------------------------------------------------------------------ the last answers
const keyOf = (path) => (path === `/map?date=${today()}` ? '/map' : KEEP.includes(path) ? path : null);
const strip = (x) => (Array.isArray(x) ? x.map(strip) : x && typeof x === 'object'
  ? Object.fromEntries(Object.entries(x).filter(([k]) => !PRIVATE.has(k)).map(([k, v]) => [k, strip(v)])) : x);

function keep(key, data, at) {
  const reception = key === '/auth/me' ? data.user && (data.user.is_admin || data.user.permissions.includes('checkinout')) : can(key === '/orders/screen' ? 'orders' : 'checkinout');
  if (!reception || document.body.classList.contains('logged-out')) return;
  try { localStorage.setItem(KEPT + key, JSON.stringify({ at, data: strip(data) })); } catch { /* storage full */ }
}
function kept(key) {
  const k = read(KEPT + key, null);
  return k && Date.now() - k.at < MAX_AGE ? k : null;
}
// In this tab only: the answers of the pages opened before, so that going back to one shows it at once (app.js, render)
// and the server is asked behind it. Emptied by every write: what was saved is never followed by an older picture.
const memory = new Map(); // address → { at, text }
let writes = 0;
let quick = null; // while a page is being drawn from memory: address → the text it was given
export function forget() { writes++; memory.clear(); }
export const drawFromMemory = () => (quick = new Map());
export const endMemory = (q) => { if (quick === q) quick = null; };
let drawing = null; // while a page is being drawn: address → the answer it was given, to see later whether it is still so
export const startDrawing = () => (drawing = new Map());
export const endDrawing = (d) => { if (drawing === d) drawing = null; };
/** Asks again for what a page was drawn from; true if anything is different now. */
export async function changedSince(q) {
  const plain = (t) => t.replace(/"now":"[^"]*"/g, '');
  return (await Promise.all([...q].map(async ([path, text]) => plain(JSON.stringify(await get(path))) !== plain(text)))).some(Boolean);
}

export const clearKept = () => forget() || Object.keys(localStorage).filter((k) => k.startsWith(KEPT)).forEach((k) => localStorage.removeItem(k));
/** The rooms as last known, with what was written since: { at, rooms } or null. */
export function lastRooms() {
  const k = kept('/map');
  return k && { at: k.at, rooms: overlay('/map', k).rooms };
}
/** Fresh copies of what the shift page and its forms need, in case the connection drops next. */
export async function refreshKept() {
  if (!can('checkinout') || net.down) return;
  await Promise.all(['/map', '/shift/current', '/rooms', '/staff', ...(can('reservations.view') ? ['/availability/blocks'] : []), ...(can('shift') ? ['/pos/menu', '/pos/checks'] : [])].map((p) => get(p).catch(() => {})));
}

// Quick clicks between pages: the same question isn't sent again while its answer is still on the way.
const asking = new Map(); // address → { at, writes, answer }
async function ask(path, options) {
  const now = Date.now();
  let a = asking.get(path);
  if (!a || a.writes !== writes || now - a.at > 3000) {
    a = { at: now, writes, answer: api(path, options) };
    asking.set(path, a);
    const mine = a;
    a.answer.catch(() => {}).then(() => { if (asking.get(path) === mine) asking.delete(path); });
  }
  return structuredClone(await a.answer);
}

let redrawn = 0;
/** GET. For the pages in KEEP: the last answer, with the waiting entries added, when the server can't be reached. */
export async function get(path) {
  path = real(path);
  const key = keyOf(path);
  const old = key && kept(key);
  const at = Date.now();
  const stay = /^\/stays\/(-?\d+)$/.exec(path);
  const free = /^\/availability\?check_in=([\d-]+)&check_out=([\d-]+)(?:&exclude=(\d+))?$/.exec(path);
  const had = quick && !net.down && memory.get(key || path);
  if (had && at - had.at < 10 * 60000) { quick.set(path, had.text); drawing?.set(path, had.text); return JSON.parse(had.text); }
  const before = writes;
  if (stay && stay[1] < 0) { const s = stayOffline(Number(stay[1])); if (s) return s; }
  try {
    const mine = /^\/(alerts|orders\/new\?)/.test(path) ? null : drawing; // the corner cards ask for themselves
    const data = await ask(path, old || stay || free ? { timeout: 8000 } : {});
    mine?.set(path, JSON.stringify(data));
    if (key) keep(key, data, at);
    if (before === writes && !(memory.get(key || path)?.at > at)) {
      memory.delete(key || path);
      memory.set(key || path, { at, text: JSON.stringify(data) });
      if (memory.size > 40) memory.delete(memory.keys().next().value);
    }
    return data;
  } catch (e) {
    if (!e.network) throw e;
    const from = old ? overlay(key, old) : stay ? stayOffline(Number(stay[1])) : free ? availability(free[1], free[2], Number(free[3] || 0)) : null;
    if (!from) throw e;
    // Only slow, not down: draw the page again with fresh data as soon as the server answers.
    // Not again and again: on a connection that stays weak the screen would never come to rest.
    if (Date.now() - redrawn > 60000) checkNet().then((ok) => { if (ok) { redrawn = Date.now(); setTimeout(() => window.dispatchEvent(new Event('data-changed')), 3000); } });
    return from;
  }
}

// ------------------------------------------------------------------ the outbox
const load = () => read(BOX, { items: [], ids: {} });
function store(box) {
  localStorage.setItem(BOX, JSON.stringify(box));
  window.dispatchEvent(new Event('outbox-change'));
}
const waiting = (i) => !i.sentAt;
/** Entries not yet in the database: { mine, failed (the server refused them), others: names of other staff }. */
export function outbox() {
  const list = load().items.filter(waiting);
  const mine = list.filter((i) => i.user === uid());
  return { mine, failed: mine.filter((i) => i.error), others: [...new Set(list.filter((i) => i.user !== uid()).map((i) => i.who))] };
}
/** A stay written offline has a negative number until the server gives it a real one. */
const real = (path, ids = load().ids) => path.replace(/^(\/stays\/)(-\d+)/, (m, a, id) => a + (ids[id] ?? id));
const realBody = (body, ids) => (body?.stay_id < 0 && ids[body.stay_id] ? { ...body, stay_id: ids[body.stay_id] } : body);
const stayOf = (i) => Number(/^\/stays\/(-?\d+)/.exec(i.path)?.[1] ?? i.body.stay_id ?? 0);
const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** POST. Desk entries go to the outbox when there is no answer (or others are still waiting before them). */
export async function post(path, body = {}) {
  const { ids } = load();
  path = real(path, ids);
  body = realBody(body, ids);
  if (!QUEUE.test(path)) {
    if (/^\/stays\/-/.test(path)) throw new Error('Bu giriş hələ bazaya düşməyib. İnternet qayıdandan sonra edin.');
    return sendOnce(path, body);
  }
  const behind = outbox().mine.some((i) => !i.error) || /\/-\d/.test(path) || body.stay_id < 0;
  let key = newKey();
  if (!net.down && !behind) {
    try { return await sendOnce(path, body, 8000); } catch (e) {
      if (!e.network) throw e;
      key = e.retry?.key || key; // it may have been written: the same key keeps it from being written twice
    }
  }
  const result = enqueue(path, body, key);
  if (!net.down) checkNet().then((ok) => ok && flush());
  return result;
}

const refuse = (code, message) => Object.assign(new Error(message), { code });
function enqueue(path, body, key) {
  const shift = kept('/shift/current')?.data;
  const map = kept('/map');
  const booking = path === '/reservations';
  if (!shift || !map) throw noAnswer('POST');
  if (booking && !body.deposit) { /* no money: the shift doesn't matter */ } else if (!shift.open || shift.mine === false) throw new Error('İnternet yoxdur və növbə sizdə açıq deyil. İnternetsiz yalnız öz açıq növbənizə yazmaq olur.');
  const item = { key, user: uid(), who: session.user?.username || '', at: nowStamp(), path, body };
  let result = { queued: true };
  if (booking) {
    const room = availability(body.check_in, body.check_out)?.find((r) => r.id === body.room_id);
    if (!room) throw noAnswer('POST');
    if (!room.available) throw refuse('', `Otaq ${room.number} bu tarixlərdə boş deyil — ${room.conflict.guest_name}.`);
    item.room = { number: room.number, rate: room.rate };
    result = { queued: true, room_number: room.number };
  } else if (path === '/stays') {
    const room = overlay('/map', map).rooms.find((r) => r.id === body.room_id);
    // The questions the server would ask.
    const least = Math.floor(((room?.rate || 0) * (100 - Number(settings.desk_discount_max ?? 50))) / 100);
    if (body.price < least && !can('finance')) throw refuse('price_low', `Qiymət tarifdən çox aşağıdır. Resepşn ən çox ${settings.desk_discount_max ?? 50}% güzəşt edə bilər.`);
    if (room?.occupant) throw refuse('', `Otaq ${room.number} doludur (${room.occupant.guest_name}).`);
    if (room?.housekeeping === 'dirty' && !body.force) throw refuse('room_dirty', `Otaq ${room.number} çirkli kimi qeyd olunub.`);
    if (room?.booking && !body.force) throw refuse('room_reserved', `Otaq ${room.number} ${room.booking.guest_name} üçün bron edilib.`);
    item.tmp = -Date.now();
    item.room = { number: room?.number, rate: room?.rate };
    item.due_at = plusHours(body.started_at || item.at, shift.stay_hours || 12);
    result = { queued: true, id: item.tmp, guest_id: null, guest_name: body.guest_name, room_number: room?.number };
  } else if (stayOf(item)) {
    const s = stayOffline(stayOf(item));
    if (s) item.label = `${s.guest_name} · otaq ${s.room_number}`;
    if (path.endsWith('/extend')) result = { queued: true, due_at: s ? plusHours(s.due_at, body.hours) : item.at };
  } else if (body.staff_id) item.label = kept('/staff')?.data.find((x) => x.id === body.staff_id)?.name;
  const box = load();
  box.items.push(item);
  try { store(box); } catch { throw new Error('Kompüterin yaddaşında yer yoxdur, yazı saxlanmadı.'); }
  return result;
}

function change(key, fn) {
  const box = load();
  const i = box.items.find((x) => x.key === key);
  if (i) { fn(i, box); store(box); }
}
/** Try a refused entry again, changed by fn (another room, or into the current shift). */
export function retry(key, fn = () => {}) {
  change(key, (i) => { delete i.error; delete i.code; delete i.tries; fn(i); });
  return flush();
}
/** Forget an entry, and what was written on its stay after it. Returns how many. */
export function removeItem(key) {
  const box = load();
  const gone = box.items.find((x) => x.key === key);
  const before = box.items.length;
  box.items = box.items.filter((x) => x !== gone && !(gone?.tmp && waiting(x) && stayOf(x) === gone.tmp));
  store(box);
  return before - box.items.length;
}
export const dependents = (item) => (item.tmp ? load().items.filter((x) => waiting(x) && stayOf(x) === item.tmp).length : 0);

let sending = null;
export const isSending = () => !!sending;
/** Sends what is waiting, oldest first. Resolves to how many were written. One tab at a time. */
export function flush() {
  if (!sending) {
    const work = () => (navigator.locks ? navigator.locks.request('outbox', send) : send());
    sending = work().then((n) => {
      if (n) window.dispatchEvent(new CustomEvent('outbox-sent', { detail: n }));
      return n;
    }).finally(() => { sending = null; window.dispatchEvent(new Event('outbox-change')); });
  }
  return sending;
}
async function send() {
  let written = 0;
  const skip = new Set();
  for (;;) {
    const box = load();
    const i = box.items.find((x) => waiting(x) && !x.error && x.user === uid() && !skip.has(x.key));
    if (!i || net.down || document.body.classList.contains('logged-out')) break;
    const path = real(i.path, box.ids);
    const body = realBody(i.body, box.ids);
    if (/\/-\d/.test(path) || body.stay_id < 0) { skip.add(i.key); continue; } // its check-in was refused
    window.dispatchEvent(new Event('outbox-change'));
    try {
      const saved = await api(path, { method: 'POST', body, key: i.key, happened: i.now ? null : i.at });
      change(i.key, (x, b) => {
        x.sentAt = Date.now();
        for (const k of PRIVATE) delete x.body[k];
        if (x.tmp) b.ids[x.tmp] = saved.id;
        // Shown on the kept pages until these are newer than the entry itself.
        const oldest = Math.min(...['/map', '/shift/current', '/stays/active', '/availability/blocks', '/pos/checks'].map((p) => kept(p)?.at ?? Infinity));
        b.items = b.items.filter((y) => waiting(y) || y.sentAt > oldest);
        b.ids = Object.fromEntries(Object.entries(b.ids).slice(-200));
      });
      written++;
    } catch (e) {
      if (e.status >= 500) {
        // Again later; the same entry failing time after time must not hold up everything written after it.
        const n = (i.tries || 0) + 1;
        change(i.key, (x) => { x.tries = n; if (n >= 3) { x.error = 'Server bu yazını qəbul edə bilmir. Sonra yenidən yoxlayın və ya rəhbərə deyin.'; x.code = 'server'; } });
        if (n >= 3) continue;
        break;
      }
      if (e.network || e.status === 401) break; // again later
      // The guest is in the room already: the question about it was answered at the desk.
      if ((e.code === 'room_dirty' || e.code === 'room_reserved') && !i.body.force) change(i.key, (x) => { x.body.force = true; });
      else if (e.code === 'bad_phone' && i.body.phone) {
        // Written before the phone field took digits only: the visit is saved, the text goes to the note.
        change(i.key, (x) => { x.body.notes = [x.body.notes, `Telefon: ${x.body.phone}`].filter(Boolean).join(' · '); x.body.phone = ''; });
      } else change(i.key, (x) => { x.error = e.message; x.code = e.code; });
    }
  }
  return written;
}

// ------------------------------------------------------------------ the waiting entries on the kept pages
function plusHours(stamp, h) {
  const d = new Date(stamp.replace(' ', 'T'));
  d.setMinutes(d.getMinutes() + Math.round(h * 60));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
const paidOf = (b) => ({ cash: b.cash || 0, card: b.pos || 0, transfer: b.transfer || 0 });
const total = (p) => p.cash + p.card + p.transfer;
/** Which part of a payment is for restaurant orders left on the bill: the room's debt comes first (payStay in src/shifts.js). */
function settle(s, paid) {
  let roomLeft = Math.max(0, s.due - (s.res_due || 0));
  let resLeft = Math.max(0, s.res_due || 0);
  return Object.entries(paid).map(([method, amount]) => {
    const res = Math.min(resLeft, Math.max(0, amount - roomLeft));
    roomLeft = Math.max(0, roomLeft - (amount - res));
    resLeft -= res;
    return { method, room: amount - res, res };
  });
}
/** The debt after a payment; returns its parts. */
function pay(s, paid) {
  const parts = settle(s, paid);
  s.due -= total(paid);
  s.res_due = (s.res_due || 0) - parts.reduce((a, p) => a + p.res, 0);
  return parts;
}
const onBill = (i) => i.path.endsWith('/restaurant') && i.body.on_account && i.body.stay_id;
const addOrder = (s, i) => { s.due += i.body.amount; s.res_due = (s.res_due || 0) + i.body.amount; };

const newStay = (i, id) => ({
  id, room_id: i.body.room_id, room_number: i.room.number, room_rate: i.room.rate, guest_name: i.body.guest_name, regular: 0,
  persons: Number(i.body.persons) || 1, started_at: i.body.started_at || i.at, due_at: i.due_at, ended_at: null, price: i.body.price, due: i.body.price - total(paidOf(i.body)), res_due: 0,
  notes: i.body.notes || '', status: 'in',
});
/** Applies one entry to a list of guests in rooms (12-hour stays). */
function onStays(list, i, ids) {
  const id = ids[stayOf(i)] ?? stayOf(i);
  if (i.path === '/stays') { list.push({ ...newStay(i, ids[i.tmp] ?? i.tmp), pending: waiting(i) }); return; }
  const s = list.find((x) => x.id === id);
  if (!s || !(i.path.startsWith('/stays/') || onBill(i))) return;
  s.pending ||= waiting(i);
  if (onBill(i)) { addOrder(s, i); return; }
  if (i.path.endsWith('/extend')) { s.due_at = plusHours(s.due_at, i.body.hours); s.price += i.body.price; s.due += i.body.price; }
  pay(s, paidOf(i.body));
  if (i.path.endsWith('/checkout')) list.splice(list.indexOf(s), 1);
}

/** With blind count the totals aren't sent (null): they stay unknown, not "what was added since". */
const plus = (o, k, n) => { if (o[k] != null) o[k] += n; };
function onSheet(d, i, ids) {
  const sum = d.summary;
  if (i.path === '/reservations') {
    const a = i.body.deposit || 0;
    const m = i.body.deposit_method || 'cash';
    if (!a) return;
    d.shift.last_activity = { at: i.at, by: i.who };
    plus(sum, 'reservations', a); plus(sum, 'income', a); plus(sum, 'net', a);
    if (sum.in_by[m] != null) sum.in_by[m] += a;
    if (m === 'cash' && sum.expected_cash != null) sum.expected_cash += a;
    return;
  }
  const before = structuredClone(d.in_house.find((x) => x.id === (ids[stayOf(i)] ?? stayOf(i)))); // as it was before this entry
  onStays(d.in_house, i, ids);
  const take = (part, method, amount) => {
    if (!amount) return;
    plus(sum, part, amount); plus(sum[`${part}_by`], method, amount); plus(sum, 'income', amount); plus(sum, 'net', amount);
    if (sum.in_by[method] != null) sum.in_by[method] += amount;
    if (method === 'cash' && sum.expected_cash != null) sum.expected_cash += amount;
  };
  d.shift.last_activity = { at: i.at, by: i.who };
  const zero = { room_cash: 0, room_pos: 0, room_transfer: 0, res_cash: 0, res_pos: 0, res_transfer: 0, total: 0, orders: [] };
  const column = { cash: 'cash', card: 'pos', transfer: 'transfer' };
  const row = () => {
    const id = ids[stayOf(i)] ?? stayOf(i);
    let s = d.stays.find((x) => x.id === id);
    if (!s && before) { s = { ...before, ...zero, orders: [], earlier_shift: true }; d.stays.push(s); }
    return s;
  };
  if (i.path.startsWith('/stays')) {
    let s;
    let parts;
    if (i.path === '/stays') {
      s = { ...newStay(i, ids[i.tmp] ?? i.tmp), ...zero, orders: [], earlier_shift: false };
      d.stays.push(s);
      sum.stays++;
    } else {
      s = row();
      if (s && i.path.endsWith('/extend')) { s.due_at = plusHours(s.due_at, i.body.hours); s.price += i.body.price; s.due += i.body.price; }
      if (s) parts = pay(s, paidOf(i.body));
      if (s && i.path.endsWith('/checkout')) { s.status = 'out'; s.ended_at = i.at; }
    }
    parts ||= Object.entries(paidOf(i.body)).map(([method, room]) => ({ method, room, res: 0 }));
    for (const { method: m, room, res } of parts) {
      take('room', m, room);
      take('restaurant', m, res);
      if (s) { s[`room_${column[m]}`] += room; s[`res_${column[m]}`] += res; s.total += room + res; }
    }
    if (s) s.pending ||= waiting(i);
    return;
  }
  const { amount } = i.body;
  const method = i.path.endsWith('/wage') ? 'cash' : i.body.method || 'cash';
  const tx = { id: -Number.parseInt(i.key.slice(0, 10), 16), description: i.body.description || '', category: i.body.category || '', amount, method,
    created_at: i.at, created_by: i.who, voided: 0, pending: waiting(i) };
  if (onBill(i)) { // paid at check-out: no money in the drawer yet
    const s = row();
    if (s) { addOrder(s, i); s.orders.push({ ...tx, method: '', on_account: true }); s.pending ||= waiting(i); }
    return;
  }
  if (i.path.endsWith('/restaurant')) {
    take('restaurant', method, amount);
    const s = i.body.stay_id ? row() : null;
    if (s) { s[`res_${column[method]}`] += amount; s.total += amount; s.orders.push(tx); s.pending ||= waiting(i); } else d.restaurant.push(tx);
    return;
  }
  const wage = i.path.endsWith('/wage');
  if (wage) { const name = i.label || i.body.name || ''; tx.description = tx.description ? `${name} — ${tx.description}` : name; tx.category = 'Əmək haqqı'; }
  d[wage ? 'wages' : 'expenses'].push(tx);
  plus(sum, wage ? 'wages' : 'expenses', amount);
  plus(sum, 'net', -amount);
  if (sum.out_by[method] != null) sum.out_by[method] += amount;
  if (method === 'cash' && sum.expected_cash != null) sum.expected_cash -= amount;
}

function onMap(d, i, ids) {
  if (i.path === '/reservations') {
    const r = d.rooms.find((x) => x.id === i.body.room_id);
    if (!r || r.booking || i.body.check_in > d.today || i.body.check_out <= d.today) return;
    r.booking = { guest_name: i.body.guest_name, adults: Number(i.body.adults) || 1, children: Number(i.body.children) || 0, check_in: i.body.check_in, check_out: i.body.check_out, status: 'booked' };
    if (!r.occupant) r.state = 'arriving';
    return;
  }
  if (!i.path.startsWith('/stays') && !onBill(i)) return;
  const id = ids[stayOf(i)] ?? stayOf(i);
  const room = d.rooms.find((r) => (i.path === '/stays' ? r.id === i.body.room_id : r.occupant?.kind === 'stay' && r.occupant.id === id));
  if (!room) return;
  if (i.path.endsWith('/checkout')) {
    Object.assign(room, { occupant: null, state: room.booking ? 'reserved' : 'available', housekeeping: 'dirty', departing: false });
    return;
  }
  const list = i.path === '/stays' ? [] : [{ ...room.occupant, price: 0 }];
  onStays(list, i, ids);
  const s = list[0];
  room.state = 'occupied';
  room.occupant = { ...room.occupant, ...s, kind: 'stay', status: 'checked_in', adults: s.persons || room.occupant?.adults || 1, children: 0,
    check_in: s.started_at.slice(0, 10), check_out: s.due_at.slice(0, 10), overdue: s.due_at <= nowStamp() };
}

/** A closed restaurant bill, as the restaurant entries the shift page already knows how to add. */
function asOrders(i) {
  if (i.path !== '/pos/checks') return [i];
  const { close, stay_id, lines, label } = i.body;
  if (!close || close.unpaid) return [];
  const paid = [['cash', close.cash], ['card', close.pos], ['transfer', close.transfer]].filter(([, a]) => a);
  const rest = close.total - paid.reduce((a, [, x]) => a + x, 0);
  const text = billText(lines);
  const entry = (n, body) => ({ ...i, key: `${n}${i.key}`, path: '/shift/restaurant', body: { stay_id, description: stay_id ? text : [label, text].filter(Boolean).join(' · '), ...body } });
  return [...paid.map(([method, amount], n) => entry(n + 1, { method, amount })), ...(rest > 0 && stay_id ? [entry(9, { amount: rest, on_account: true })] : [])];
}
/** Bills written, changed and closed meanwhile, on the restaurant's page. */
function onChecks(d, i) {
  if (i.path !== '/pos/checks') return;
  const { close, cancel, label, ...b } = i.body;
  const old = d.open.find((c) => c.uid === b.uid);
  d.open = d.open.filter((c) => c !== old);
  if (cancel !== undefined) return;
  const c = { id: null, opened_at: i.at, opened_by: i.who, guest_name: '', room_number: /^Otaq (.+)$/.exec(label)?.[1] ?? null, ...old, ...b, ...billTotal(b), rev: b.rev + 1, pending: waiting(i),
    lines: b.lines.map((l) => ({ at: i.at, ...l })), paid: { cash: 0, card: 0, transfer: 0, room: 0 } };
  if (!close) { c.status = 'open'; d.open.push(c); return; }
  const paid = { cash: close.cash || 0, card: close.pos || 0, transfer: close.transfer || 0 };
  Object.assign(c, { status: 'closed', closed_at: i.at, closed_by: i.who, unpaid: close.unpaid ? 1 : 0, paid: { ...paid, room: close.unpaid ? 0 : close.total - total(paid) } });
  d.closed.unshift(c);
}

function overlay(key, { at, data }) {
  const d = structuredClone(data);
  const box = load();
  const apply = { '/pos/checks': onChecks, '/map': onMap, '/stays/active': (x, i, ids) => onStays(x.stays, i, ids), '/shift/current': (x, i, ids) => { if (x.open && x.mine !== false) onSheet(x, i, ids); } }[key];
  if (apply) for (const i of box.items) if (i.user === uid() && !i.error && (waiting(i) || i.sentAt > at)) for (const x of key === '/pos/checks' ? [i] : asOrders(i)) apply(d, x, box.ids);
  if (key === '/stays/active') d.now = nowStamp();
  return d;
}

/** The rooms for these dates as last known (the server's /availability), with what was written since; null if unknown. */
export function availability(from, to, exclude = 0) {
  const k = kept('/availability/blocks');
  const map = lastRooms();
  if (!k || !map) return null;
  const now = today();
  const tomorrow = plusHours(`${now} 12:00`, 24).slice(0, 10);
  const later = (a, b) => (a > b ? a : b);
  const busy = k.data.filter((b) => b.id !== exclude && b.check_in < to && (b.status === 'checked_in' ? later(b.check_out, tomorrow) : b.check_out) > from);
  for (const { occupant: o, id } of map.rooms) {
    if (o?.kind === 'stay' && from <= later(o.due_at.slice(0, 10), now) && to > now) busy.push({ room_id: id, guest_name: `${o.guest_name} (12 saat)` });
  }
  for (const i of load().items) {
    if (i.path === '/reservations' && !i.error && (waiting(i) || i.sentAt > k.at) && i.body.check_in < to && i.body.check_out > from) busy.push(i.body);
  }
  return map.rooms.map((r) => {
    const c = busy.find((x) => x.room_id === r.id);
    return { ...r, available: !c, conflict: c || null };
  });
}

/** One guest's window without internet: what the shift page knows about them. */
function stayOffline(id) {
  const k = kept('/shift/current');
  if (!k) return null;
  const d = overlay('/shift/current', k);
  const inRoom = d.in_house.find((x) => x.id === id);
  const s = d.stays?.find((x) => x.id === id) || inRoom;
  if (!s) return null;
  return { ...inRoom, ...s, offline: true, guest: null, changes: [], transactions: (s.orders || []).map((o) => ({ ...o, category: 'Restoran', voided: 0 })),
    room_paid: s.price - Math.max(0, s.due - (s.res_due || 0)), restaurant: (s.orders || []).reduce((a, o) => a + o.amount, 0),
    restaurant_paid: (s.res_cash || 0) + (s.res_pos || 0) + (s.res_transfer || 0) };
}
