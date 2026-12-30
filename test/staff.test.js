// İşçilər: one list of people; some have a login. Logins are managed by administrators only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3992;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-staff-'));
const base = `http://127.0.0.1:${PORT}/api`;
let server;

async function call(cookie, method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, cookie: setCookie ? setCookie.split(';')[0] : null };
}
const as = (cookie) => ({
  get: (u) => call(cookie, 'GET', u),
  post: (u, b = {}) => call(cookie, 'POST', u, b),
  put: (u, b) => call(cookie, 'PUT', u, b),
  del: (u) => call(cookie, 'DELETE', u),
});
const login = async (username, password) => (await call(null, 'POST', '/auth/login', { username, password }));

let admin, groups;

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'staff.db'), INITIAL_USERS: 'Boss', INITIAL_PASSWORD: 'boss-pass-1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => {
    let out = '';
    server.stdout.on('data', (d) => { out += d; if (out.includes('running at')) resolve(); });
  });
  admin = as((await login('Boss', 'boss-pass-1')).cookie);
  groups = Object.fromEntries((await admin.get('/groups')).data.map((g) => [g.name, g]));
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('every login has a person on the list; a person may have no login', async () => {
  const list = (await admin.get('/staff')).data;
  const boss = list.find((s) => s.username === 'Boss');
  assert.ok(boss, 'the first account is on the list');
  assert.equal(boss.self, true);

  const cook = await admin.post('/staff', { name: 'Əli', role: 'Aşpaz', daily_wage: 2500 });
  assert.equal(cook.status, 200);
  assert.equal(cook.data.user_id, null);

  // A housekeeper with a login in the housekeeping group.
  const hk = await admin.post('/staff', { name: 'Rübabə', role: 'Xadimə', daily_wage: 2000,
    login: { username: 'rubabe', password: 'staff-pass-1', group_id: groups['Təmizlik xidməti'].id } });
  assert.equal(hk.status, 200, JSON.stringify(hk.data));
  const r = await login('rubabe', 'staff-pass-1');
  assert.equal(r.status, 200);
  const rubabe = as(r.cookie);
  assert.equal((await rubabe.get('/map')).status, 200, 'she sees the rooms');
  assert.equal((await rubabe.get('/staff')).status, 403, 'but not the staff list');
  assert.equal((await admin.get('/staff/names')).data.rubabe, 'Rübabə');
});

test('everybody corrects their own name and nobody else\'s; the login stays', async () => {
  const hk = as((await login('rubabe', 'staff-pass-1')).cookie);
  assert.equal((await hk.get('/auth/me')).data.user.name, 'Rübabə');
  assert.equal((await hk.get('/staff')).status, 403, 'the list itself is not for housekeeping');
  const r = await hk.post('/me', { name: '  Rübabə Quliyeva ', role: 'Administrator', daily_wage: 99999 });
  assert.deepEqual([r.status, r.data], [200, { name: 'Rübabə Quliyeva' }]);
  const me = (await admin.get('/staff')).data.find((s) => s.username === 'rubabe');
  assert.deepEqual([me.name, me.role, me.daily_wage], ['Rübabə Quliyeva', 'Xadimə', 2000]);
  assert.equal((await hk.get('/staff/names')).data.rubabe, 'Rübabə Quliyeva');
  assert.equal((await hk.post('/me', { name: ' ' })).status, 400);
  assert.equal((await hk.post('/me', { name: 'Əli' })).status, 409, 'another person\'s name');
  assert.equal((await hk.post('/me', { name: 'Rübabə' })).status, 200);
});

test('logins: added, regrouped and removed from the person; only administrators may', async () => {
  const groupsRes = await admin.post('/staff', { name: 'Kamal', role: 'Mühasib', daily_wage: 0,
    login: { username: 'kamal', password: 'staff-pass-1', group_id: groups['Mühasib'].id } });
  const kamal = as((await login('kamal', 'staff-pass-1')).cookie);
  // The accountant sees the list (finance) but no login details and cannot give logins.
  const seen = (await kamal.get('/staff')).data;
  assert.ok(seen.length && seen.every((s) => s.username === undefined));
  const cook = seen.find((s) => s.name === 'Əli');
  assert.equal((await kamal.put(`/staff/${cook.id}`, { login: { username: 'ali', password: 'staff-pass-1', group_id: groups['Resepşn'].id } })).status, 403);
  assert.equal((await kamal.put(`/staff/${cook.id}`, { daily_wage: 3000 })).status, 200, 'wages are finance');

  // Administrator gives the cook a login, moves it to another group, then takes it away.
  assert.equal((await admin.put(`/staff/${cook.id}`, { login: { username: 'ali', password: 'staff-pass-1', group_id: groups['Resepşn'].id } })).status, 200);
  assert.equal((await login('ali', 'staff-pass-1')).status, 200);
  await admin.put(`/staff/${cook.id}`, { login: { group_id: groups['Menecer'].id } });
  assert.equal((await admin.get('/staff')).data.find((s) => s.id === cook.id).group_name, 'Menecer');
  assert.equal((await admin.put(`/staff/${cook.id}`, { login: false })).status, 200);
  assert.notEqual((await login('ali', 'staff-pass-1')).status, 200, 'the login is gone');
  const after = (await admin.get('/staff')).data.find((s) => s.id === cook.id);
  assert.equal(after.has_login, false);
  assert.equal(after.daily_wage, 3000, 'the person stays with their wage');

  // An administrator cannot remove their own login or deactivate themself.
  const me = (await admin.get('/staff')).data.find((s) => s.self);
  assert.equal((await admin.put(`/staff/${me.id}`, { login: false })).status, 400);
  assert.equal((await admin.put(`/staff/${me.id}`, { active: false })).status, 400);
  assert.equal(groupsRes.status, 200);
});

test('the same person twice is suggested and merged, wage payments included', async () => {
  // Like an older database: "Aynurə" on the wage list, and an "aynure" login made separately.
  const wage = await admin.post('/staff', { name: 'Aynurə', role: 'Təmizlikçi', daily_wage: 2000 });
  assert.equal((await admin.post('/users', { username: 'aynure', password: 'staff-pass-1', group_id: groups['Resepşn'].id })).status, 200);
  const list = (await admin.get('/staff')).data;
  const loginRow = list.find((s) => s.username === 'aynure');
  assert.ok(loginRow, 'the login got its own person (roles differ, so not joined automatically)');
  const dups = (await admin.get('/staff/duplicates')).data;
  const d = dups.find((x) => x.other.id === wage.data.id);
  assert.ok(d);
  assert.equal(d.login.id, loginRow.id);

  // A wage paid to the old record moves along.
  const a = as((await login('aynure', 'staff-pass-1')).cookie);
  assert.equal((await a.post('/shift/open', { opening_cash: 0 })).status, 200);
  assert.equal((await a.post('/shift/wage', { staff_id: wage.data.id, amount: 2000 })).status, 200);
  const merged = await admin.post(`/staff/${loginRow.id}/merge`, { other_id: wage.data.id });
  assert.equal(merged.status, 200);
  assert.equal(merged.data.name, 'Aynurə');
  assert.equal(merged.data.daily_wage, 2000);
  const after = (await admin.get('/staff')).data;
  assert.equal(after.filter((s) => s.name === 'Aynurə').length, 1);
  assert.equal((await admin.get('/staff/duplicates')).data.length, 0);
  const sheet = (await a.get('/shift/current')).data;
  assert.equal(sheet.wages[0].staff_id, loginRow.id);
  assert.equal((await admin.get('/staff/names')).data.aynure, 'Aynurə');

  // "Different people" hides a suggestion for good.
  const other = await admin.post('/staff', { name: 'Kamal', role: 'Fəhlə' });
  assert.equal(other.status, 409, 'names are unique on the list');
  const k2 = await admin.post('/staff', { name: 'KAMAL B', role: 'Fəhlə' });
  assert.equal(k2.status, 200);
});
