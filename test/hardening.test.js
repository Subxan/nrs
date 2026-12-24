// Money control, searching, duplicates and backup: problems found in the review of 24.12.2026 stay fixed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3989;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-hard-'));
const DB = path.join(dir, 'h.db');
const base = `http://127.0.0.1:${PORT}/api`;
let server; let boss; let anna; let bela; let rooms;

async function call(cookie, method, url, body, headers = {}) {
  const r = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...headers } });
  return { status: r.status, data: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
async function login(username) {
  const { cookie } = await call(null, 'POST', '/auth/login', { username, password: 'staff-pass-1' });
  return { cookie, get: (u) => call(cookie, 'GET', u), del: (u) => call(cookie, 'DELETE', u),
    post: (u, b = {}, h) => call(cookie, 'POST', u, b, h), put: (u, b) => call(cookie, 'PUT', u, b) };
}
const pad = (n) => String(n).padStart(2, '0');
const day = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
const stay = async (i, name, phone, extra = {}) => {
  const r = await anna.post('/stays', { room_id: rooms[i].id, guest_name: name, phone, cash: 3000, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PORT, DB_PATH: DB, INITIAL_USERS: 'boss', INITIAL_PASSWORD: 'staff-pass-1' } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  boss = await login('boss');
  const reception = (await boss.get('/groups')).data.find((g) => g.name === 'Resepşn').id;
  for (const username of ['anna', 'bela']) await boss.post('/users', { username, password: 'staff-pass-1', group_id: reception });
  anna = await login('anna'); bela = await login('bela');
  rooms = (await boss.get('/rooms')).data;
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reception takes no money without an open shift, and nothing is half-saved', async () => {
  const booking = { room_id: rooms[0].id, guest_name: 'Beh Verən', phone: '0501111111', check_in: day(0), check_out: day(1) };
  const r = await anna.post('/reservations', { ...booking, deposit: 1000 });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'no_shift');
  assert.equal((await boss.get('/reservations')).data.length, 0, 'the booking is not left behind without its deposit');
  assert.equal((await anna.post('/reservations', booking)).status, 200, 'without money it is fine');
});

test('a closed shift stays as it was counted; an open one is corrected only by whoever is on duty', async () => {
  await anna.post('/shift/open', { opening_cash: 0 });
  const id = (await anna.get('/shift/current')).data.shift.id;
  const r = (await anna.post('/reservations', { room_id: rooms[1].id, guest_name: 'Bağlı Növbə', phone: '0502222222', check_in: day(0), check_out: day(1), deposit: 5000 })).data;
  const pay = (await boss.get(`/reservations/${r.id}`)).data.transactions[0];
  assert.equal((await bela.post(`/transactions/${pay.id}/void`)).data.code, 'not_on_duty');
  await anna.post('/shift/close', { counted_cash: 5000 });
  for (const who of [anna, bela]) {
    const v = await who.post(`/transactions/${pay.id}/void`);
    assert.equal(v.status, 403);
    assert.equal(v.data.code, 'closed_shift');
  }
  const { summary } = (await boss.get(`/shifts/${id}`)).data;
  assert.equal(summary.income, 5000);
  assert.equal(summary.difference, 0);
  assert.equal((await boss.post(`/transactions/${pay.id}/void`)).status, 200, 'finance still can');
  await anna.post('/shift/open', { opening_cash: 5000 });
});

test('changes to a 12-hour stay are recorded with who made them', async () => {
  const s = await stay(2, 'Qiymət Dəyişən', '0503333333', { cash: 1000 });
  await anna.put(`/stays/${s.id}`, { price: 1000 });
  await anna.post(`/stays/${s.id}/extend`, { hours: 1, price: 1000 });
  const { changes } = (await boss.get(`/stays/${s.id}`)).data;
  assert.deepEqual(changes.filter((c) => c.field === 'price').map((c) => [c.by, c.old_value, c.new_value]), [['anna', '3000', '1000'], ['anna', '1000', '2000']]);
  assert.equal(changes.filter((c) => c.field === 'due_at').length, 1);
});

test('blind count: reception is not sent the cash totals', async () => {
  const s = (await anna.get('/shift/current')).data.summary;
  assert.deepEqual([s.expected_cash, s.in_by.cash, s.out_by.cash], [null, null, null]);
  const b = (await boss.get('/shift/current')).data.summary;
  assert.equal(b.expected_cash, b.opening_cash + b.in_by.cash - b.out_by.cash);
});

test('the same save arriving twice is written once; two real sales are two', async () => {
  const sale = { amount: 1234, description: 'təkrar' };
  const key = { 'Idempotency-Key': 'abc123' };
  const a = await anna.post('/shift/restaurant', sale, key);
  const again = await anna.post('/shift/restaurant', sale, key);
  assert.deepEqual(again.data, a.data);
  const other = await anna.post('/shift/restaurant', sale, { 'Idempotency-Key': 'def456' });
  assert.notEqual(other.data.id, a.data.id);
  const boss2 = await boss.post('/shift/restaurant', sale, key);
  assert.notEqual(boss2.data.id, a.data.id, 'a key belongs to one person');
});

test('guests are found whatever the case and with or without Azerbaijani letters', async () => {
  await stay(3, 'Şəhla İsmayılova', '0504444444');
  for (const q of ['Şəhla', 'şəhla', 'ŞƏHLA', 'sehla', 'ismayılova', 'ISMAYILOVA', '444 44 44']) {
    assert.equal((await anna.get(`/guests/lookup?q=${encodeURIComponent(q)}`)).data[0]?.name, 'Şəhla İsmayılova', q);
  }
  assert.equal((await boss.get(`/guests?q=${encodeURIComponent('şəhla')}`)).data.length, 1);
  assert.equal((await boss.get(`/reservations?q=${encodeURIComponent('BEH VERƏN')}`)).data.length, 1);
});

test('extending a stay over a booking asks first', async () => {
  const s = await stay(4, 'Uzadan', '0505555555');
  await anna.post('/reservations', { room_id: rooms[4].id, guest_name: 'Gələcək', phone: '0506666666', check_in: day(3), check_out: day(4) });
  const r = await anna.post(`/stays/${s.id}/extend`, { hours: 72, price: 0 });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'room_reserved');
  assert.equal((await anna.post(`/stays/${s.id}/extend`, { hours: 1 })).status, 200, 'an hour is no clash');
  assert.equal((await anna.post(`/stays/${s.id}/extend`, { hours: 72, price: 0, force: true })).status, 200);
});

test('the blacklist cannot be passed by renaming a guest afterwards', async () => {
  const bad = await stay(5, 'Qara Siyahı', '0507777777');
  await boss.put(`/guests/${bad.guest_id}`, { blacklisted: 1, blacklist_reason: 'dava' });
  const ok = await stay(6, 'Təmiz Ad', '0508888888');
  const edit = { guest_name: 'Qara Siyahı', phone: '0507777777' };
  assert.equal((await anna.put(`/stays/${ok.id}`, edit)).data.code, 'blacklisted');
  assert.equal((await boss.get(`/stays/${ok.id}`)).data.guest_name, 'Təmiz Ad');
  const r = (await anna.post('/reservations', { room_id: rooms[7].id, guest_name: 'Təmiz Bron', phone: '0509999999', check_in: day(5), check_out: day(6) })).data;
  assert.equal((await anna.put(`/reservations/${r.id}`, edit)).data.code, 'blacklisted');
  assert.equal((await boss.put(`/reservations/${r.id}`, { ...edit, force_blacklist: true })).status, 200);
});

test('a name cut in the middle of a letter arrives whole; a huge request gets a clear answer', async () => {
  const payload = Buffer.from(JSON.stringify({ room_id: rooms[8].id, guest_name: 'Gəncə Şöhrət', phone: '0511111111', check_in: day(1), check_out: day(2) }));
  const cut = payload.indexOf(Buffer.from('ə')) + 1;
  const name = await new Promise((resolve, reject) => {
    const q = http.request(`${base}/reservations`, { method: 'POST', headers: { cookie: anna.cookie, 'Content-Length': payload.length } }, (r) => {
      let s = ''; r.setEncoding('utf8'); r.on('data', (c) => { s += c; }); r.on('end', () => resolve(JSON.parse(s).guest_name));
    });
    q.on('error', reject);
    q.write(payload.subarray(0, cut));
    setTimeout(() => q.end(payload.subarray(cut)), 100);
  });
  assert.equal(name, 'Gəncə Şöhrət');
  assert.equal((await anna.post('/reservations', { notes: 'x'.repeat(1_500_000) })).status, 413);
});

test('a room that had 12-hour guests is refused with a reason, not a server error', async () => {
  const r = await boss.del(`/rooms/${rooms[3].id}`);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /12 saatlıq/);
});

test('a write waits while another process is using the database', async () => {
  const holder = spawn(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(${JSON.stringify(DB)});
    d.exec('PRAGMA busy_timeout = 2000; BEGIN IMMEDIATE'); console.log('held'); setTimeout(() => { d.exec('ROLLBACK'); d.close(); }, 600);`], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => holder.stdout.once('data', r));
  assert.equal((await anna.post('/shift/restaurant', { amount: 100 })).status, 200);
});

test('lists of shifts add up to the same totals as the sheets', async () => {
  const rows = (await boss.get('/shifts/report')).data.rows;
  assert.ok(rows.length >= 2);
  for (const r of rows) {
    const m = (await boss.get(`/shifts/${r.id}`)).data.summary;
    assert.deepEqual([r.income, r.room, r.restaurant, r.net, r.expected_cash, r.difference, r.stays, r.handover_diff],
      [m.income, m.room, m.restaurant, m.net, m.expected_cash, m.difference, m.stays, m.handover_diff]);
  }
});

test('the backup holds the database and documents, without sign-ins, for administrators only', async () => {
  const guest = (await boss.get('/guests?q=sehla')).data[0];
  const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7)]);
  await anna.post(`/guests/${guest.id}/files`, { name: 'v.jpg', data: photo.toString('base64') });
  assert.equal((await anna.get('/backup')).status, 403);
  assert.equal((await boss.get('/backup/info')).data.last_at, null);

  const res = await fetch(`${base}/backup`, { headers: { cookie: boss.cookie } });
  assert.match(res.headers.get('content-disposition'), /nrs-hotel-.*\.zip/);
  const z = Buffer.from(await res.arrayBuffer());
  const files = {};
  const end = z.length - 22;
  assert.equal(z.readUInt32LE(end), 0x06054b50);
  for (let p = z.readUInt32LE(end + 16), i = 0; i < z.readUInt16LE(end + 10); i++) {
    const [size, n, at] = [z.readUInt32LE(p + 24), z.readUInt16LE(p + 28), z.readUInt32LE(p + 42)];
    files[z.subarray(p + 46, p + 46 + n).toString()] = z.subarray(at + 30 + n, at + 30 + n + size);
    p += 46 + n;
  }
  const doc = Object.keys(files).find((f) => f.startsWith('uploads/'));
  assert.deepEqual(files[doc], photo);
  fs.writeFileSync(path.join(dir, 'restored.db'), files['hotel.db']);
  const d = new DatabaseSync(path.join(dir, 'restored.db'));
  assert.equal(d.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.ok(d.prepare('SELECT COUNT(*) AS n FROM stays').get().n >= 5);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM user_sessions').get().n, 0);
  d.close();
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('backup-tmp')).length, 0, 'nothing left behind');
  assert.equal((await boss.get('/backup/info')).data.last_by, 'boss');
  assert.equal((await boss.get('/auth/me')).data.logged_in, true, 'the app itself keeps its sign-ins');
});
