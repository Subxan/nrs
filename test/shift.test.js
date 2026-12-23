// The shift sheet: 12-hour stays, restaurant, expenses, wages and the cash count at the end.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3994;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-shift-'));
const base = `http://127.0.0.1:${PORT}/api`;
let server;

async function call(cookie, method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, data: await res.json(), cookie: setCookie ? setCookie.split(';')[0] : null };
}
const as = (cookie) => ({
  get: (u) => call(cookie, 'GET', u),
  post: (u, b = {}) => call(cookie, 'POST', u, b),
  put: (u, b) => call(cookie, 'PUT', u, b),
});
const shiftStamp = (stamp, hours) =>
  new Date(Date.parse(stamp.replace(' ', 'T') + ':00Z') + hours * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const login = async (username, password) => (await call(null, 'POST', '/auth/login', { username, password })).cookie;

let admin, rena, hasan, rooms;

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'shift.db'), INITIAL_USERS: 'Boss', INITIAL_PASSWORD: 'boss-pass-1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => {
    let out = '';
    server.stdout.on('data', (d) => { out += d; if (out.includes('running at')) resolve(); });
  });
  admin = as(await login('Boss', 'boss-pass-1'));
  const groups = Object.fromEntries((await admin.get('/groups')).data.map((g) => [g.name, g]));
  assert.ok(groups['Resepşn'].permissions.includes('shift'), 'reception gets the shift permission');
  for (const [name, group] of [['Rena', 'Resepşn'], ['Hasan', 'Təmizlik xidməti']]) {
    assert.equal((await admin.post('/users', { username: name, password: 'staff-pass-1', group_id: groups[group].id })).status, 200);
  }
  rena = as(await login('Rena', 'staff-pass-1'));
  hasan = as(await login('Hasan', 'staff-pass-1'));
  rooms = (await admin.get('/rooms')).data;
  for (const r of rooms.slice(0, 3)) await admin.put(`/rooms/${r.id}`, { ...r, rate: 3000 });
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('nothing can be written to the sheet before the shift is opened', async () => {
  const cur = (await rena.get('/shift/current')).data;
  assert.equal(cur.open, false);
  assert.equal(cur.stay_hours, 12);
  const r = await rena.post('/stays', { room_id: rooms[0].id, guest_name: 'Early', cash: 3000 });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'no_shift');
  assert.equal((await hasan.get('/shift/current')).status, 403, 'housekeeping does not see the cash');
  assert.equal((await hasan.post('/shift/open', { opening_cash: 0 })).status, 403);
});

test('a full shift: stays, restaurant, expenses, wages, and the cash count', async () => {
  const open = await rena.post('/shift/open', { opening_cash: 10000 });
  assert.equal(open.status, 200, JSON.stringify(open.data));
  assert.equal((await rena.post('/shift/open', { opening_cash: 0 })).status, 409, 'only one open shift');

  // 12-hour stay paid in cash; the price defaults to the room's rate.
  const a = await rena.post('/stays', { room_id: rooms[0].id, guest_name: 'Samir İsmayılov', phone: '055 444 08 96', persons: 2, cash: 3000 });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.price, 3000);
  assert.equal(a.data.room_cash, 3000);
  assert.equal(a.data.due, 0);
  const hours = (Date.parse(a.data.due_at.replace(' ', 'T')) - Date.parse(a.data.started_at.replace(' ', 'T'))) / 3600000;
  assert.equal(hours, 12);

  // The room is taken now: another stay, or a reservation for today, is refused.
  assert.equal((await rena.post('/stays', { room_id: rooms[0].id, guest_name: 'Other' })).status, 409);
  const today = a.data.started_at.slice(0, 10);
  const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  assert.equal((await rena.post('/reservations', { guest_name: 'X', room_id: rooms[0].id, check_in: today, check_out: tomorrow })).status, 409);
  const map = (await rena.get('/map')).data.rooms.find((r) => r.id === rooms[0].id);
  assert.equal(map.state, 'occupied');
  assert.equal(map.occupant.kind, 'stay');
  assert.equal((await hasan.get('/map')).data.rooms.find((r) => r.id === rooms[0].id).occupant.guest_name, undefined, 'names hidden from housekeeping');

  // Regular guest paid by POS, with a restaurant bill on their row.
  const earlier = shiftStamp(a.data.started_at, -0.5);
  const b = await rena.post('/stays', { room_id: rooms[1].id, guest_name: 'Kamran', phone: 'DM', regular: true, pos: 3000, started_at: earlier.replace(' ', 'T') });
  assert.equal(b.status, 200, JSON.stringify(b.data));
  assert.equal(b.data.started_at, earlier);
  assert.equal((await rena.post('/shift/restaurant', { amount: 500, method: 'cash', stay_id: b.data.id })).status, 200);
  // Unpaid stay, paid later in two parts.
  const c = await rena.post('/stays', { room_id: rooms[2].id, guest_name: 'Nurİyev', price: 4000 });
  assert.equal(c.data.due, 4000);
  assert.equal((await rena.post(`/stays/${c.data.id}/pay`, { cash: 2000, pos: 2000 })).status, 200);

  // Restaurant without a room, expenses and wages.
  assert.equal((await rena.post('/shift/restaurant', { amount: 1200, method: 'card' })).status, 200);
  assert.equal((await rena.post('/shift/expense', { amount: 600, category: 'Ərzaq', description: 'kələm, yumurta' })).status, 200);
  const staff = await admin.post('/staff', { name: 'Rübabə', role: 'Təmizlik', daily_wage: 2000 });
  assert.equal(staff.status, 200);
  assert.equal((await rena.post('/staff', { name: 'X' })).status, 403, 'only finance manages the staff list');
  const wage = await rena.post('/shift/wage', { staff_id: staff.data.id, amount: 2000, method: 'card' });
  assert.equal(wage.status, 200);
  assert.equal(wage.data.method, 'cash', 'daily wages are always paid in cash');
  assert.equal((await rena.post('/shift/wage', { name: 'Bəşir', amount: 10000, description: 'maaş' })).status, 200);

  // A mistaken expense is voided by reception while the shift is open.
  const wrong = await rena.post('/shift/expense', { amount: 99900, category: 'Digər' });
  assert.equal((await rena.post(`/transactions/${wrong.data.id}/void`)).status, 200);

  // Blind count: reception doesn't see the expected cash; the administrator (finance) does.
  assert.equal((await rena.get('/shift/current')).data.summary.expected_cash, null);
  const sheet = (await admin.get('/shift/current')).data;
  const s = sheet.summary;
  assert.equal(sheet.stays.length, 3);
  // Each order shows on the guest's row; the automatic "name · room" text is left out.
  const kamranRow = sheet.stays.find((x) => x.guest_name === 'Kamran');
  assert.deepEqual(kamranRow.orders.map((o) => [o.description, o.amount, o.method]), [['', 500, 'cash']]);
  // A click on the guest: everything on the stay, with who wrote it.
  const det = (await rena.get(`/stays/${kamranRow.id}`)).data;
  assert.equal(det.restaurant, 500);
  assert.equal(det.room_paid, 3000);
  assert.ok(det.transactions.every((t) => /^rena$/i.test(t.created_by)), JSON.stringify(det.transactions.map((t) => t.created_by)));
  assert.equal(s.room, 3000 + 3000 + 4000);
  assert.deepEqual(s.room_by, { cash: 5000, card: 5000, transfer: 0 });
  assert.equal(s.restaurant, 1700);
  assert.equal(s.income, 11700);
  assert.equal(s.expenses, 600);
  assert.equal(s.wages, 12000);
  assert.equal(s.net, 11700 - 600 - 12000);
  // opening 100 + cash in (30 + 5 + 20) − cash out (6 + 20 + 100)
  assert.equal(s.expected_cash, 10000 + 3000 + 500 + 2000 - 600 - 2000 - 10000);
  assert.equal(sheet.restaurant.length, 1);
  assert.equal(sheet.wages.length, 2);
  const kamran = sheet.stays.find((x) => x.guest_name === 'Kamran');
  assert.deepEqual([kamran.room_pos, kamran.res_cash, kamran.total, kamran.regular], [3000, 500, 3500, 1]);

  // Guest lookup finds the regular.
  const found = (await rena.get('/guests/lookup?q=kam')).data;
  assert.equal(found[0].guest_name, 'Kamran');
  assert.equal(found[0].regular, 1);

  // Check-out makes the room dirty; the money reports include the shift's income.
  assert.equal((await rena.post(`/stays/${a.data.id}/checkout`)).status, 200);
  assert.equal((await rena.get('/rooms')).data.find((r) => r.id === rooms[0].id).housekeeping, 'dirty');
  const report = (await admin.get(`/reports/summary?from=${today}&to=${today}`)).data;
  assert.equal(report.revenue.byCategory.Otaq, 10000);
  assert.equal(report.revenue.byCategory.Restoran, 1700);

  // Closing needs the counted cash and shows the difference.
  assert.equal((await rena.post('/shift/close', {})).status, 400);
  const closed = await rena.post('/shift/close', { counted_cash: s.expected_cash - 100 });
  assert.equal(closed.status, 200);
  assert.equal(closed.data.summary.difference, -100);
  assert.equal((await rena.post('/shift/expense', { amount: 100 })).status, 409, 'closed shift takes no entries');

  // The next shift starts with the counted cash, and the old sheet can still be read.
  const next = (await admin.get('/shift/current')).data;
  assert.equal(next.suggested_opening_cash, s.expected_cash - 100);
  assert.equal((await rena.get('/shift/current')).data.suggested_opening_cash, null, 'blind count: reception counts first');
  const list = (await rena.get('/shifts')).data;
  assert.equal(list.length, 1);
  assert.equal(list[0].difference, -100);
  assert.equal((await rena.get(`/shifts/${list[0].id}`)).data.stays.length, 3);
});

test('extending, voiding and closed shifts', async () => {
  await rena.post('/shift/open', {});
  const st = await rena.post('/stays', { room_id: rooms[1].id, guest_name: 'Late', force: true, cash: 3000 });
  assert.equal(st.status, 409, 'room 2 still has Kamran');
  const kamran = (await rena.get('/map')).data.rooms.find((r) => r.id === rooms[1].id).occupant;
  const ext = await rena.post(`/stays/${kamran.id}/extend`, { cash: 3000 });
  assert.equal(ext.status, 200);
  assert.equal(ext.data.price, 6000);
  assert.equal(ext.data.due_at, shiftStamp(kamran.due_at, 12));
  const sheet = (await rena.get('/shift/current')).data;
  const row = sheet.stays.find((x) => x.id === kamran.id);
  assert.ok(row.earlier_shift, 'a stay from the last shift shows up when it is paid in this one');
  assert.equal(row.room_cash, 3000);

  // Reception cannot void a stay from a closed shift; an administrator can.
  assert.equal((await rena.post(`/stays/${kamran.id}/void`)).status, 403);
  assert.equal((await admin.post(`/stays/${kamran.id}/void`)).status, 200);
  const after = (await rena.get('/shift/current')).data;
  assert.equal(after.summary.room, 0, 'its payments are voided too');
  assert.equal((await rena.get('/map')).data.rooms.find((r) => r.id === rooms[1].id).state, 'available');
});

test('blind count, handover note and extending by the hour', async () => {
  // Blind count is on by default: reception does not see what the drawer should hold until it is closed.
  const cur = (await rena.get('/shift/current')).data;
  assert.equal(cur.blind_count, true);
  assert.equal(cur.summary.expected_cash, null);
  assert.equal(typeof (await admin.get('/shift/current')).data.summary.expected_cash, 'number', 'finance always sees it');

  // Extending by 2 hours: 10 ₼ an hour by default.
  const free = (await rena.get('/map')).data.rooms.find((r) => r.state === 'available' && rooms.slice(0, 3).some((x) => x.id === r.id));
  const st = await rena.post('/stays', { room_id: free.id, guest_name: 'Hourly', force: true, cash: 3000 });
  assert.equal(st.status, 200);
  const ext = await rena.post(`/stays/${st.data.id}/extend`, { hours: 2 });
  assert.equal(ext.status, 200);
  assert.equal(ext.data.price, 3000 + 2000);
  assert.equal(ext.data.due_at, shiftStamp(st.data.due_at, 2));
  assert.equal((await rena.post(`/stays/${st.data.id}/extend`, { hours: 0 })).status, 400);
  // A set hourly price is used instead.
  assert.equal((await admin.put('/settings', { hour_rate: 400 })).status, 200);
  assert.equal((await rena.post(`/stays/${st.data.id}/extend`, { hours: 1 })).data.price, 5000 + 400);

  // The guest is listed for whoever takes over, with the handover note.
  const closed = await rena.post('/shift/close', { counted_cash: 0, notes: '204 kondisioner xarabdır' });
  assert.equal(closed.status, 200);
  assert.equal(typeof closed.data.summary.difference, 'number', 'the difference shows once the shift is closed');
  const next = (await rena.get('/shift/current')).data;
  assert.equal(next.previous.notes, '204 kondisioner xarabdır');
  assert.ok(next.in_house.some((g) => g.id === st.data.id));
  assert.equal((await rena.get('/stays/active')).data.stays.some((g) => g.id === st.data.id), true);
  assert.equal((await hasan.get('/stays/active')).status, 403);

  // Turning blind count off shows the figure to reception again.
  await admin.put('/settings', { blind_count: '0' });
  await rena.post('/shift/open', {});
  assert.equal(typeof (await rena.get('/shift/current')).data.summary.expected_cash, 'number');
});

test('a nightly guest staying on by the hour', async () => {
  const free = (await rena.get('/map')).data.rooms.find((r) => r.state === 'available');
  const t = new Date();
  const d = (n) => new Date(t.getTime() + n * 86400000 - t.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const r = (await admin.post('/reservations', { guest_name: 'Night', room_id: free.id, check_in: d(0), check_out: d(1), rate: 3000 })).data;
  assert.equal((await admin.post(`/reservations/${r.id}/extend-hours`, { hours: 2 })).status, 400, 'not before check-in');
  assert.equal((await admin.post(`/reservations/${r.id}/checkin`, { force: true })).status, 200);
  await admin.put('/settings', { hour_rate: 1000 });
  const ext = await rena.post(`/reservations/${r.id}/extend-hours`, { hours: 2 });
  assert.equal(ext.status, 200);
  assert.equal(ext.data.late_until, `${d(1)} 14:00`, 'from the 12:00 check-out time');
  assert.equal(ext.data.charges, 3000 + 2000, '2 hours × 10 ₼ on the bill');
  assert.equal((await rena.post(`/reservations/${r.id}/extend-hours`, { hours: 1 })).data.late_until, `${d(1)} 15:00`);
  // Moving the check-out date by a night clears the hours.
  const night = await admin.put(`/reservations/${r.id}`, { check_out: d(2) });
  assert.equal(night.data.late_until, '');
});

test('the shift report: every shift with totals, for finance only', async () => {
  assert.equal((await rena.get('/shifts/report')).status, 403, 'reception cannot see it');
  const rep = (await admin.get('/shifts/report')).data;
  const list = (await admin.get('/shifts')).data;
  assert.equal(rep.rows.length, list.length);
  assert.equal(rep.totals.shifts, list.length);
  assert.equal(rep.totals.income, rep.rows.reduce((a, r) => a + r.income, 0));
  const closed = rep.rows.filter((r) => r.closed_at);
  assert.equal(rep.totals.difference, closed.reduce((a, r) => a + r.difference, 0));
  const rena1 = rep.by_person.find((p) => p.name === 'Rena');
  assert.equal(rena1.shifts, rep.rows.filter((r) => r.person === 'Rena').length);
  assert.ok(rena1.shortages >= 1, 'the first shift was 1 ₼ short');
  assert.equal(rena1.shortage - rena1.surplus, -rena1.difference);
  // One employee's shifts; the list of employees stays whole so another can be picked.
  const only = (await admin.get('/shifts/report?person=rena')).data;
  assert.ok(only.rows.length && only.rows.every((r) => r.person === 'Rena'));
  assert.equal(only.totals.shifts, only.rows.length);
  assert.equal(only.by_person.length, rep.by_person.length);
  assert.equal((await admin.get('/shifts/report?person=Nobody')).data.rows.length, 0);
  assert.equal((await admin.get('/shifts/report?from=2000-01-01&to=2000-01-02')).data.rows.length, 0);
  // Whoever looks sees who is on duty right now.
  const now = (await admin.get('/shift/current')).data;
  assert.equal(now.shift.opened_by, 'Rena');
  assert.equal(now.shift.opened_by_group, 'Resepşn');
  assert.ok(now.shift.last_activity === null || typeof now.shift.last_activity.at === 'string');
});

test('two receptionists: one drawer, one person on duty, handover', async () => {
  const groups = Object.fromEntries((await admin.get('/groups')).data.map((g) => [g.name, g]));
  await admin.post('/users', { username: 'Leyla', password: 'staff-pass-1', group_id: groups['Resepşn'].id });
  const leyla = as(await login('Leyla', 'staff-pass-1'));
  await admin.put('/settings', { blind_count: '1' });

  // Rena is on duty (her shift is open from the test above, or opened now).
  let cur = (await rena.get('/shift/current')).data;
  if (!cur.open) { await rena.post('/shift/open', {}); cur = (await rena.get('/shift/current')).data; }
  if (!cur.mine) {
    await admin.post('/shift/close', { counted_cash: 0 });
    await rena.post('/shift/open', { opening_cash: 0 });
  }
  const renaShift = (await rena.get('/shift/current')).data.shift.id;

  // Leyla sees only that a shift is going on, and whose — not its money; she cannot write to it or close it.
  const seen = (await leyla.get('/shift/current')).data;
  assert.equal(seen.mine, false);
  assert.equal(seen.shift.opened_by, 'Rena');
  assert.equal(seen.summary, undefined);
  assert.equal(seen.stays, undefined);
  assert.equal((await leyla.get(`/shifts/${renaShift}`)).status, 403);
  assert.equal((await leyla.get('/shifts')).data.length, 0, 'no shifts of her own yet');
  assert.equal((await leyla.post('/shift/restaurant', { amount: 500, method: 'cash' })).data.code, 'not_on_duty');
  assert.equal((await leyla.post('/shift/close', { counted_cash: 0 })).status, 403);

  // Rena closes and counts; Leyla takes over blind, counts 1 ₼ less: a handover difference.
  await rena.post('/shift/restaurant', { amount: 1000, method: 'cash' });
  const closed = (await rena.post('/shift/close', { counted_cash: 5000, notes: 'kassa 50' })).data;
  assert.equal(closed.shift.closed_by, 'Rena');
  const before = (await leyla.get('/shift/current')).data;
  assert.equal(before.open, false);
  assert.equal(before.suggested_opening_cash, null, 'blind: not told what was handed over');
  assert.equal(before.previous.counted_cash, null);
  assert.equal(before.previous.notes, 'kassa 50');
  const opened = (await leyla.post('/shift/open', { opening_cash: 4900 })).data;
  assert.equal(opened.summary.handover_diff, -100);
  assert.equal(opened.shift.opened_by, 'Leyla');

  // Now Rena is the one outside; she still sees her own old shift. Leyla leaves without closing: Rena takes over.
  assert.equal((await rena.get('/shift/current')).data.mine, false);
  assert.equal((await rena.get(`/shifts/${renaShift}`)).status, 200);
  assert.equal((await rena.get(`/shifts/${opened.shift.id}`)).status, 403);
  const take = await rena.post('/shift/takeover', { counted_cash: 4900 });
  assert.equal(take.status, 200);
  assert.equal(take.data.handed_over_by, 'Leyla');
  assert.equal(take.data.difference, 0);
  assert.equal(take.data.shift.opened_by, 'Rena');
  const rep = (await admin.get('/shifts/report')).data.rows.find((r) => r.id === opened.shift.id);
  assert.equal(rep.handover_diff, -100);
  assert.equal(rep.closed_by, 'Rena');
});

test('dashboard: owner sees the whole picture; reception cannot', async () => {
  const d = await admin.get('/dashboard');
  assert.equal(d.status, 200);
  for (const k of ['rooms', 'guests', 'money', 'recent_shifts', 'alerts', 'activity', 'room_state']) assert.ok(k in d.data, k);
  assert.equal(d.data.money.week.length, 7);
  assert.ok(d.data.rooms.total > 0);
  if (d.data.shift) assert.ok(d.data.shift.summary && 'expected_cash' in d.data.shift.summary);
  assert.equal((await rena.get('/dashboard')).status, 403);
});
