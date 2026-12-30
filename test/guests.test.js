// The guest base: recognising returning guests, blacklist, who sees what, who did what.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3993;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-guests-'));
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
const login = async (username, password) => (await call(null, 'POST', '/auth/login', { username, password })).cookie;
const day = (n) => new Date(Date.now() + n * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

let admin, rena, mira, rooms;

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'guests.db'), INITIAL_USERS: 'Boss', INITIAL_PASSWORD: 'boss-pass-1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => {
    let out = '';
    server.stdout.on('data', (d) => { out += d; if (out.includes('running at')) resolve(); });
  });
  admin = as(await login('Boss', 'boss-pass-1'));
  const groups = Object.fromEntries((await admin.get('/groups')).data.map((g) => [g.name, g]));
  assert.ok(groups['Menecer'].permissions.includes('guests'), 'managers see the guest base');
  assert.ok(!groups['Resepşn'].permissions.includes('guests'), 'reception does not');
  for (const [name, group] of [['Rena', 'Resepşn'], ['Mira', 'Menecer']]) {
    assert.equal((await admin.post('/users', { username: name, password: 'staff-pass-1', group_id: groups[group].id })).status, 200);
  }
  rena = as(await login('Rena', 'staff-pass-1'));
  mira = as(await login('Mira', 'staff-pass-1'));
  rooms = (await admin.get('/rooms')).data;
  for (const r of rooms) await admin.post(`/rooms/${r.id}/housekeeping`, { status: 'clean' });
  assert.equal((await rena.post('/shift/open', { opening_cash: 0 })).status, 200);
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a returning guest is recognised by phone, not by name', async () => {
  const a = await rena.post('/stays', { room_id: rooms[0].id, guest_name: 'Elvin Məmmədov', phone: '+994 50 123 45 67', cash: 3000 });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  await rena.post(`/stays/${a.data.id}/checkout`);
  // Same number written differently → same guest; same name, other number → another guest.
  const b = await rena.post('/stays', { room_id: rooms[1].id, guest_name: 'Elvin Mammadov', phone: '050 123-45-67', cash: 3000 });
  const c = await rena.post('/stays', { room_id: rooms[2].id, guest_name: 'Elvin Məmmədov', phone: '055 999 88 77', cash: 3000 });
  const list = (await admin.get('/guests?q=Elvin')).data;
  assert.equal(list.length, 2, 'two different people named Elvin');
  const first = list.find((g) => g.phone.includes('123'));
  assert.equal(first.visits, 2);
  assert.equal(first.spent, 6000);

  // Reception's search: a few results by name or phone, with the visit count; never the list itself.
  const found = (await rena.get('/guests/lookup?q=123 45')).data;
  assert.equal(found.length, 1);
  assert.equal(found[0].id, first.id);
  assert.equal((await rena.get('/guests/lookup?q=E')).data.length, 0, 'one letter finds nothing');
  assert.equal((await rena.get('/guests')).status, 403);
  assert.equal((await rena.get(`/guests/${first.id}`)).status, 403);

  // Who checked the guest out is recorded.
  const profile = (await mira.get(`/guests/${first.id}`)).data;
  assert.equal(profile.stays.find((s) => s.id === a.data.id).ended_by, 'Rena');
  for (const s of [b, c]) await rena.post(`/stays/${s.data.id}/checkout`);
});

test('blacklist: reception is stopped, a manager may go ahead', async () => {
  const g = (await admin.get('/guests?q=055')).data[0];
  assert.equal((await mira.put(`/guests/${g.id}`, { blacklisted: true })).status, 400, 'a reason is required');
  const upd = await mira.put(`/guests/${g.id}`, { blacklisted: true, blacklist_reason: 'Otağa zərər vurub', notes: 'Siqaretsiz otaq' });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.updated_by, 'Mira');

  const hit = (await rena.get('/guests/lookup?q=055 999')).data[0];
  assert.equal(hit.blacklisted, 1);
  assert.equal(hit.blacklist_reason, 'Otağa zərər vurub');
  assert.equal(hit.notes, 'Siqaretsiz otaq');

  // Recognised by phone even when reception types another name.
  const stop = await rena.post('/stays', { room_id: rooms[3].id, guest_name: 'E. M.', phone: '0559998877', cash: 3000, force_blacklist: true });
  assert.equal(stop.status, 409);
  assert.equal(stop.data.code, 'blacklisted');
  assert.match(stop.data.error, /zərər/);
  const res = await rena.post('/reservations', { guest_name: 'Elvin', phone: '+994559998877', room_id: rooms[3].id, check_in: day(1), check_out: day(2) });
  assert.equal(res.data.code, 'blacklisted');

  const okRes = await mira.post('/reservations', { guest_name: 'Elvin', phone: '+994559998877', room_id: rooms[3].id, check_in: day(1), check_out: day(2), force_blacklist: true });
  assert.equal(okRes.status, 200, JSON.stringify(okRes.data));
  assert.equal(okRes.data.guest_id, g.id);
  assert.equal(okRes.data.blacklisted, 1);
  assert.equal((await mira.put(`/guests/${g.id}`, { blacklisted: false })).data.blacklist_reason, '');
});

test('a reservation records who created it, checked the guest in (and in which shift) and out', async () => {
  const made = await rena.post('/reservations', { guest_name: 'Aysel Quliyeva', phone: '070 111 22 33', id_document: 'AA 1234567', room_id: rooms[4].id, check_in: day(0), check_out: day(1) });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const r = made.data;
  assert.equal(r.created_by, 'Rena');
  const shiftId = (await rena.get('/shift/current')).data.shift.id;
  const inn = await rena.post(`/reservations/${r.id}/checkin`);
  assert.equal(inn.status, 200, JSON.stringify(inn.data));
  const ci = inn.data;
  assert.equal(ci.checked_in_by, 'Rena');
  assert.equal(ci.checkin_shift_id, shiftId);
  const co = await rena.post(`/reservations/${r.id}/checkout`, { payment: { amount: 3000, method: 'cash' } });
  assert.equal(co.status, 200, JSON.stringify(co.data));
  assert.equal(co.data.checked_out_by, 'Rena');

  // The document number recognises her again, even with a new phone number.
  const r2 = (await rena.post('/reservations', { guest_name: 'Aysel Q.', phone: '051 000 00 00', id_document: 'aa1234567', room_id: rooms[4].id, check_in: day(3), check_out: day(4) })).data;
  assert.equal(r2.guest_id, r.guest_id);
  const cancelled = (await rena.post(`/reservations/${r2.id}/cancel`)).data;
  assert.equal(cancelled.status_by, 'Rena');
  const p = (await admin.get(`/guests/${r.guest_id}`)).data;
  assert.equal(p.visits, 1, 'a cancelled booking is not a visit');
  assert.equal(p.spent, 3000);
  assert.equal(p.reservations.length, 2);
});

test('DM set on the guest follows to the sheet; reception cannot edit the guest record', async () => {
  const g = (await admin.get('/guests?q=Aysel')).data[0];
  assert.equal((await rena.put(`/guests/${g.id}`, { regular: true })).status, 403);
  assert.equal((await mira.put(`/guests/${g.id}`, { regular: true })).status, 200);
  const s = await rena.post('/stays', { room_id: rooms[5].id, guest_name: 'Aysel Quliyeva', guest_id: g.id, cash: 3000 });
  assert.equal(s.data.regular, 1, 'a regular guest is marked DM on the sheet without ticking the box');
  assert.equal((await admin.get('/guests?filter=regular')).data.length, 1);
});

test('the 3rd visit makes a guest DM by itself; the form has no DM switch', async () => {
  const visit = async () => {
    const s = await rena.post('/stays', { room_id: rooms[rooms.length - 1].id, guest_name: 'Üç Dəfə', phone: '070 333 33 33', cash: 3000 });
    assert.equal(s.status, 200, JSON.stringify(s.data));
    await rena.post(`/stays/${s.data.id}/checkout`);
    await rena.post(`/rooms/${s.data.room_id}/housekeeping`, { status: 'clean' });
    return s.data;
  };
  const first = await visit();
  assert.equal(first.regular, 0);
  const second = await visit();
  assert.equal(second.regular, 0, 'two visits are not enough');
  await visit();
  const g = (await admin.get(`/guests/${first.guest_id}`)).data;
  assert.equal(g.regular, 1, 'regular from the 3rd visit');
  assert.equal(g.visits, 3);
  // The DM mark shows on all their rows of the sheet, earlier visits too.
  const sheet = (await admin.get('/shift/current')).data;
  assert.ok(sheet.stays.filter((x) => x.guest_id === first.guest_id).every((x) => x.regular === 1));
});
