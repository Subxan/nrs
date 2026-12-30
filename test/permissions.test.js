import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3995;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-perm-'));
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
const login = async (username, password = 'staff-pass-1') =>
  (await call(null, 'POST', '/auth/login', { username, password })).cookie;
const as = (cookie) => ({
  get: (u) => call(cookie, 'GET', u),
  post: (u, b = {}) => call(cookie, 'POST', u, b),
  put: (u, b) => call(cookie, 'PUT', u, b),
  del: (u) => call(cookie, 'DELETE', u),
});
const today = () => {
  const x = new Date();
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const tomorrow = () => {
  const x = new Date(today() + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
};

let admin, groups, users = {};

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'perm.db'), INITIAL_USERS: 'Boss', INITIAL_PASSWORD: 'boss-pass-1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => {
    let out = '';
    server.stdout.on('data', (d) => { out += d; if (out.includes('running at')) resolve(); });
  });
  admin = as(await login('Boss', 'boss-pass-1'));
  groups = Object.fromEntries((await admin.get('/groups')).data.map((g) => [g.name, g]));
  for (const [name, group] of [['Rena', 'Resepşn'], ['Hasan', 'Təmizlik xidməti'], ['Mina', 'Mühasib']]) {
    const r = await admin.post('/users', { username: name, password: 'staff-pass-1', group_id: groups[group].id });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    users[name] = { id: r.data.id, api: as(await login(name)) };
  }
});
after(async () => {
  // Wait until the server has exited: Windows keeps the database file locked while it runs.
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('first account is an administrator and the default groups exist', async () => {
  const me = (await admin.get('/auth/me')).data.user;
  assert.equal(me.is_admin, true);
  assert.equal(me.group_name, 'Administrator');
  assert.deepEqual(Object.keys(groups).sort(), ['Administrator', 'Menecer', 'Mühasib', 'Ofisiant', 'Resepşn', 'Təmizlik xidməti']);
});

test('receptionist: reservations, check-in and guest payments, but no finance or accounts', async () => {
  const rena = users.Rena.api;
  const room = (await rena.get('/rooms')).data[0];
  assert.equal((await rena.post('/shift/open', { opening_cash: 0 })).status, 200); // money needs an open shift
  const res = await rena.post('/reservations', {
    guest_name: 'Guest One', room_id: room.id, check_in: today(), check_out: tomorrow(), deposit: 1000, deposit_method: 'cash',
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal((await rena.post(`/reservations/${res.data.id}/checkin`, { force: true })).status, 200);
  assert.equal((await rena.post('/transactions', { type: 'payment', amount: 500, reservation_id: res.data.id })).status, 200);

  assert.equal((await rena.get('/frontdesk')).data.stats.cash_today, null, 'cash total is finance information');
  for (const [m, u, b] of [
    ['get', '/transactions'], ['get', `/reports/summary?from=${today()}&to=${today()}`], ['get', `/reports/expenses?from=${today()}&to=${today()}`],
    ['post', '/transactions', { type: 'expense', amount: 100 }], ['get', '/users'], ['get', '/groups'],
    ['put', '/settings', { hotel_name: 'X' }], ['post', '/rooms', { number: '999', floor: 9 }],
  ]) {
    const r = await rena[m](u, b);
    assert.equal(r.status, 403, `${m} ${u}`);
    assert.equal(r.data.code, 'forbidden');
  }
});

test('money entries record who wrote them and who voided them', async () => {
  const rena = users.Rena.api;
  const res = (await rena.get('/reservations?status=checked_in')).data.find((r) => r.guest_name === 'Guest One');
  const pay = await rena.post('/transactions', { type: 'payment', amount: 700, reservation_id: res.id });
  assert.equal(pay.data.created_by, 'Rena');

  assert.equal((await admin.post(`/transactions/${pay.data.id}/void`)).status, 200);
  assert.equal((await admin.post(`/transactions/${pay.data.id}/void`)).status, 400, 'cannot void twice');
  const txs = (await admin.get(`/reservations/${res.id}`)).data.transactions;
  const voided = txs.find((t) => t.id === pay.data.id);
  assert.equal(voided.voided, 1);
  assert.equal(voided.voided_by, 'Boss');
  assert.match(voided.voided_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  const deposit = txs.find((t) => t.category === 'Beh');
  assert.equal(deposit.created_by, 'Rena');
  assert.equal(txs.find((t) => t.is_room_charge).created_by, 'Rena', 'room charge is posted by whoever checked the guest in');
});

test('housekeeping: room status only, and the map hides who the guests are', async () => {
  const hasan = users.Hasan.api;
  const map = (await hasan.get('/map')).data;
  const taken = map.rooms.find((r) => r.occupant);
  assert.ok(taken, 'a room is occupied from the previous test');
  assert.equal(taken.state, 'occupied');
  assert.equal(taken.occupant.guest_name, undefined);
  assert.equal(taken.occupant.phone, undefined);
  assert.equal((await hasan.post(`/rooms/${taken.id}/housekeeping`, { status: 'dirty' })).status, 200);

  for (const u of ['/reservations', '/frontdesk', `/reservations/1`, '/transactions']) {
    assert.equal((await hasan.get(u)).status, 403, u);
  }
  assert.equal((await hasan.post('/reservations', { guest_name: 'x' })).status, 403);

  // With permission the names are there.
  assert.equal((await users.Rena.api.get('/map')).data.rooms.find((r) => r.id === taken.id).occupant.guest_name, 'Guest One');
});

test('accountant: finance and reading reservations, but no changes to guests', async () => {
  const mina = users.Mina.api;
  assert.equal((await mina.get('/transactions')).status, 200);
  assert.equal((await mina.post('/transactions', { type: 'expense', amount: 2500, category: 'Təchizat' })).status, 200);
  assert.equal((await mina.get('/reservations')).status, 200);
  assert.equal(typeof (await mina.get('/frontdesk')).data.stats.cash_today, 'number');
  assert.equal((await mina.post('/transactions', { type: 'payment', amount: 100, reservation_id: 1 })).status, 403);
  assert.equal((await mina.post('/reservations/1/checkout', {})).status, 403);
  assert.equal((await mina.post(`/rooms/1/housekeeping`, { status: 'clean' })).status, 403);
});

test('administrators manage groups; changes apply at once', async () => {
  const g = await admin.post('/groups', { name: 'Gecə növbəsi', permissions: ['checkinout', 'bogus'] });
  assert.equal(g.status, 200);
  assert.deepEqual(g.data.permissions, ['reservations.view', 'checkinout'], 'unknown dropped, view added');
  assert.equal((await admin.post('/groups', { name: 'gecə NÖVBƏSİ', permissions: [] })).status, 409);

  // Moving Hasan into it gives him the new rights on his very next request.
  assert.equal((await admin.put(`/users/${users.Hasan.id}/group`, { group_id: g.data.id })).status, 200);
  assert.equal((await users.Hasan.api.get('/reservations')).status, 200);
  assert.equal((await users.Hasan.api.post(`/rooms/1/housekeeping`, { status: 'clean' })).status, 403);

  // Changing the group's permissions also applies at once.
  await admin.put(`/groups/${g.data.id}`, { name: 'Gecə növbəsi', permissions: ['housekeeping'] });
  assert.equal((await users.Hasan.api.get('/reservations')).status, 403);
  assert.equal((await users.Hasan.api.post(`/rooms/1/housekeeping`, { status: 'clean' })).status, 200);

  assert.equal((await admin.del(`/groups/${g.data.id}`)).status, 409, 'group still has a member');
  await admin.put(`/users/${users.Hasan.id}/group`, { group_id: groups['Təmizlik xidməti'].id });
  assert.equal((await admin.del(`/groups/${g.data.id}`)).status, 200);

  // The administrator group keeps every permission and can't be removed.
  const adm = groups.Administrator;
  const renamed = await admin.put(`/groups/${adm.id}`, { name: 'Rəhbərlik', permissions: [] });
  assert.equal(renamed.data.name, 'Rəhbərlik');
  assert.equal(renamed.data.is_admin, true);
  assert.equal((await admin.get('/users')).status, 200);
  assert.equal((await admin.del(`/groups/${adm.id}`)).status, 400);

  // Nobody can change their own group (so an administrator can't lock everyone out).
  const me = (await admin.get('/auth/me')).data.user;
  assert.equal((await admin.put(`/users/${me.id}/group`, { group_id: groups.Resepşn.id })).status, 400);
});

test('anyone can change their own password with the current one', async () => {
  const other = as(await login('Mina'));
  const mina = users.Mina.api;
  assert.equal((await mina.post('/auth/password', { current: 'wrong-pass', password: 'mina-new-pass' })).status, 400);
  const ok = await mina.post('/auth/password', { current: 'staff-pass-1', password: 'mina-new-pass' });
  assert.equal(ok.status, 200);
  assert.ok(ok.cookie, 'this session gets a fresh cookie');
  assert.equal((await as(ok.cookie).get('/transactions')).status, 200);
  assert.equal((await other.get('/transactions')).status, 401, 'other devices are signed out');
  assert.equal((await call(null, 'POST', '/auth/login', { username: 'Mina', password: 'mina-new-pass' })).status, 200);
});
