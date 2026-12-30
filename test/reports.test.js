// Report accuracy, change history, late check-out clashes, request hardening.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PORT = 3991;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-reports-'));
const root = `http://127.0.0.1:${PORT}`;
let server;

async function call(method, url, body, headers = {}) {
  const res = await fetch(root + '/api' + url, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, headers: res.headers };
}
const get = (u) => call('GET', u);
const post = (u, b = {}) => call('POST', u, b);
const put = (u, b) => call('PUT', u, b);

const pad = (n) => String(n).padStart(2, '0');
const d = (offset) => {
  const x = new Date();
  x.setDate(x.getDate() + offset);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
};
let rooms;
const room = (n) => rooms.find((r) => r.number === n);
const book = async (n, ci, co, extra = {}) => {
  const r = await post('/reservations', { guest_name: `Qonaq ${n} ${ci}`, room_id: room(n).id, check_in: d(ci), check_out: d(co), rate: 3000, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'reports.db') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.once('data', resolve));
  rooms = (await get('/rooms')).data;
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('room revenue is counted night by night, not all on the arrival day', async () => {
  const r = await book('101', 0, 3);
  assert.equal((await post(`/reservations/${r.id}/checkin`)).status, 200);
  const day = (await get(`/reports/summary?from=${d(0)}&to=${d(0)}`)).data;
  assert.equal(day.revenue.byCategory['Otaq'], 3000, 'one night of three');
  const later = (await get(`/reports/summary?from=${d(1)}&to=${d(2)}`)).data;
  assert.equal(later.revenue.byCategory['Otaq'], 6000);
});

test('occupancy: a booking that never came is not a sale; future bookings are', async () => {
  await book('102', -6, -5); // left "booked" — the guest never arrived
  const past = (await get(`/reports/summary?from=${d(-6)}&to=${d(-6)}`)).data;
  assert.equal(past.occupancy.room_nights_sold, 0);
  await book('103', 5, 6);
  const future = (await get(`/reports/summary?from=${d(5)}&to=${d(5)}`)).data;
  assert.equal(future.occupancy.room_nights_sold, 1);
  assert.equal(future.occupancy.adr, 3000);
});

test('changes to price and dates are recorded with who and when', async () => {
  const r = await book('104', 2, 4);
  assert.equal((await put(`/reservations/${r.id}`, { rate: 4000, check_out: d(5) })).status, 200);
  const changes = (await get(`/reservations/${r.id}`)).data.changes;
  const byField = Object.fromEntries(changes.map((c) => [c.field, c]));
  assert.equal(byField.rate.old_value, '3000');
  assert.equal(byField.rate.new_value, '4000');
  assert.equal(byField.check_out.new_value, d(5));
  assert.ok(!byField.guest_name, 'unchanged fields are not listed');
  await put(`/reservations/${r.id}`, { room_id: room('105').id });
  const moved = (await get(`/reservations/${r.id}`)).data.changes.find((c) => c.field === 'room_id');
  assert.deepEqual([moved.old_value, moved.new_value], ['104', '105']);
});

test('a guest leaving later than planned is warned about the next booking', async () => {
  const a = await book('106', -3, -1);
  const b = await book('106', -1, 1);
  const late = await post(`/reservations/${a.id}/checkin`);
  assert.deepEqual([late.status, late.data.code], [400, 'booking_past'], 'nobody checks in on a booking that is over');
  // The guest came in time and is still here.
  const db = new DatabaseSync(path.join(dir, 'reports.db'));
  db.prepare("UPDATE reservations SET status = 'checked_in' WHERE id = ?").run(a.id);
  db.close();
  const preview = (await get(`/reservations/${a.id}/checkout`)).data;
  assert.deepEqual(preview.clashes.map((c) => c.id), [b.id]);
  const out = await post(`/reservations/${a.id}/checkout`, { force: true });
  assert.equal(out.status, 200);
  assert.deepEqual(out.data.clashes.map((c) => c.id), [b.id]);
  const changes = (await get(`/reservations/${a.id}`)).data.changes;
  assert.ok(changes.some((c) => c.field === 'check_out' && c.new_value === d(0)));
});

test('no new charges on a cancelled booking', async () => {
  const r = await book('201', 3, 4);
  await post(`/reservations/${r.id}/cancel`);
  const res = await post('/transactions', { type: 'charge', reservation_id: r.id, amount: 1000, category: 'Minibar' });
  assert.equal(res.status, 400);
});

test('one price for all rooms of a type, in one step', async () => {
  const res = await put('/rooms/rate-by-type', { type: 'Standart', rate: 3500 });
  assert.equal(res.status, 200);
  const all = (await get('/rooms')).data.filter((r) => r.type === 'Standart');
  assert.equal(res.data.updated, all.length);
  assert.ok(all.every((r) => r.rate === 3500));
  assert.equal((await put('/rooms/rate-by-type', { type: 'Yoxdur', rate: 1 })).status, 404);
});

test('bad requests get 400, not a server error', async () => {
  assert.equal((await call('POST', '/reservations', 'null')).status, 400);
  assert.equal((await call('POST', '/reservations', '[1,2]')).status, 400);
  assert.equal((await call('PUT', '/rooms/%E0%A4%A', {})).status, 400);
});

test('changes from another site are refused; security headers are sent', async () => {
  const evil = await call('POST', '/reservations', {}, { Origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  assert.equal(evil.data.code, 'bad_origin');
  const cross = await call('POST', '/reservations', {}, { 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(cross.status, 403);
  const own = await call('POST', '/reservations', {}, { Origin: root });
  assert.equal(own.status, 400, 'same site passes the check (then fails validation)');
  assert.equal((await call('GET', '/rooms', undefined, { Origin: 'https://evil.example' })).status, 200, 'reading is not a change');

  const page = await fetch(root + '/');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.doesNotMatch(await page.text(), /<script>/, 'no inline scripts');
});

test('a dirty room for today\'s guest: warned, late after check-in time, "waiting", then "ready"', async () => {
  const r = await book('203', 0, 1);
  assert.equal((await post(`/rooms/${room('203').id}/housekeeping`, { status: 'dirty' })).status, 200);
  const find = async () => (await get('/alerts/rooms')).data.rooms.find((a) => a.reservation_id === r.id);
  // Check-in time already passed (00:00) → late; far in the future (23:59) → only a warning.
  assert.equal((await put('/settings', { checkin_time: '00:00' })).status, 200);
  assert.equal((await find()).level, 'late');
  assert.equal((await put('/settings', { checkin_time: '23:59' })).status, 200);
  assert.equal((await find()).level, 'arriving');
  assert.equal((await put('/settings', { checkin_time: '25:00' })).status, 400);

  // Reception: the guest is here, the room isn't → "waiting", shown on the map and the dashboard too.
  assert.equal((await post(`/reservations/${r.id}/checkin`)).data.code, 'room_dirty');
  assert.equal((await post(`/reservations/${r.id}/waiting`)).status, 200);
  assert.equal((await find()).level, 'waiting');
  assert.match((await find()).text, /gözləyir/);
  const tile = (await get('/map')).data.rooms.find((x) => x.number === '203');
  assert.equal(tile.ready.level, 'waiting');
  assert.ok((await get('/dashboard')).data.alerts.some((a) => a.kind === 'room_waiting'));

  // Housekeeping cleans it → reception is told it's ready; checking in clears it.
  assert.equal((await post(`/rooms/${room('203').id}/housekeeping`, { status: 'clean' })).status, 200);
  assert.equal((await find()).level, 'ready');
  assert.equal((await post(`/reservations/${r.id}/checkin`)).status, 200);
  assert.equal(await find(), undefined);
});

test('expenses by day: who got wages, what the rest went on, nothing that was taken back', async () => {
  const past = d(-400);
  if (!(await get('/shift/current')).data.open) assert.equal((await post('/shift/open', { opening_cash: 0 })).status, 200);
  const cook = (await post('/staff', { name: 'Aşpaz Test', role: 'Aşpaz', daily_wage: 3000 })).data;
  const wage = async (b) => { const r = await post('/shift/wage', b); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  await wage({ staff_id: cook.id, amount: 3000 });
  await wage({ staff_id: cook.id, amount: 500, description: 'əlavə saat' });
  await wage({ name: 'Usta', amount: 700 });
  const wrong = await wage({ name: 'Səhv', amount: 9900 });
  await post(`/transactions/${wrong.id}/void`);
  await post('/shift/expense', { category: 'Ərzaq', description: 'çörək', amount: 250 });
  await post('/transactions', { type: 'expense', category: 'Təmir', amount: 1100, method: 'card', date: past });
  const t = (await get(`/reports/expenses?from=${d(0)}&to=${d(0)}`)).data;
  assert.deepEqual(t.people.map(({ name, role, days, total, daily_wage }) => ({ name, role, days, total, daily_wage })), [
    { name: 'Aşpaz Test', role: 'Aşpaz', days: 1, total: 3500, daily_wage: 3000 }, { name: 'Usta', role: '', days: 1, total: 700, daily_wage: 0 }]);
  assert.equal(t.rows.find((x) => x.amount === 500).note, 'əlavə saat');
  assert.equal(t.categories.find((c) => c.name === 'Ərzaq').total >= 250, true);
  assert.equal(t.rows.some((x) => x.id === wrong.id), false);
  assert.equal(t.rows.reduce((a, x) => a + x.amount, 0), [...t.people, ...t.categories].reduce((a, x) => a + x.total, 0));
  assert.deepEqual((await get(`/reports/expenses?from=${past}&to=${past}`)).data.rows.map((x) => [x.category, x.amount]), [['Təmir', 1100]]);
  assert.equal((await get('/reports/expenses?from=x&to=y')).status, 400);
});
