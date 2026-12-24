// "Telefonla çək": pairing with a one-time code, what the phone may do, and photos reaching the computer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { qrMatrix } from '../public/js/qr.js';

const QR_HASH = 'b45be65837138e8f'; // this pattern was read back with an independent decoder (OpenCV)
const PORT = 3988;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-phone-'));
const root = `http://127.0.0.1:${PORT}`;
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString('base64')}`;
let server; let boss; let anna; let bela; let cleaner;

async function call(cookie, method, url, body) {
  const r = await fetch(`${root}/api${url}`, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) } });
  return { status: r.status, data: await r.json().catch(() => null), setCookie: r.headers.get('set-cookie') || '' };
}
const as = (cookie) => ({ cookie, get: (u) => call(cookie, 'GET', u), del: (u) => call(cookie, 'DELETE', u), post: (u, b = {}) => call(cookie, 'POST', u, b) });
const login = async (username) => as((await call(null, 'POST', '/auth/login', { username, password: 'staff-pass-1' })).setCookie.split(';')[0]);
const claim = (code) => call(null, 'POST', '/phone/device/claim', { code });
async function pairPhone(person) {
  const { code } = (await person.post('/phone/pair')).data;
  const r = await claim(code);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return as(r.setCookie.split(';')[0]);
}

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'p.db'), INITIAL_USERS: 'boss', INITIAL_PASSWORD: 'staff-pass-1' } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  boss = await login('boss');
  const groups = (await boss.get('/groups')).data;
  const group = (name) => groups.find((g) => g.name === name).id;
  for (const username of ['anna', 'bela']) await boss.post('/users', { username, password: 'staff-pass-1', group_id: group('Resepşn') });
  await boss.post('/users', { username: 'cleaner', password: 'staff-pass-1', group_id: group('Təmizlik xidməti') });
  anna = await login('anna'); bela = await login('bela'); cleaner = await login('cleaner');
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the QR code is drawn as it was when a scanner read it', () => {
  const m = qrMatrix('https://nrs.dimirror.uk/tel#abcdefghijklmnopqrstuvwx');
  assert.equal(crypto.createHash('sha256').update(m.map((r) => r.join('')).join('')).digest('hex').slice(0, 16), QR_HASH);
  assert.throws(() => qrMatrix('x'.repeat(107)));
});

test('a code connects one phone, once; only reception can make one', async () => {
  assert.equal((await cleaner.post('/phone/pair')).status, 403);
  assert.equal((await call(null, 'POST', '/phone/pair', {})).status, 401);
  assert.equal((await claim('yanlis-kod')).status, 410);
  assert.equal((await anna.post('/phone/jobs')).data.code, 'no_phone');

  const { code } = (await anna.post('/phone/pair')).data;
  assert.equal((await anna.get('/phone')).data.link, null, 'not connected until scanned');
  const first = await claim(code);
  assert.match(first.setCookie, /HttpOnly; SameSite=Strict/);
  assert.equal((await claim(code)).status, 410, 'the same code again');
  assert.equal((await anna.get('/phone')).data.link.online, true);
  assert.equal((await bela.get('/phone')).data.link, null, "not anyone else's phone");

  const phone = as(first.setCookie.split(';')[0]);
  const second = await pairPhone(anna);
  assert.equal((await phone.get('/phone/device/state')).status, 401, 'a new phone replaces the old one');
  assert.equal((await second.get('/phone/device/state')).status, 200);
});

test("the phone's cookie opens nothing but the camera page", async () => {
  const phone = await pairPhone(anna);
  const token = phone.cookie.split('=')[1];
  for (const url of ['/guests/1/files', '/files/1', '/guests/lookup?q=ab', '/map', '/phone', '/shift']) {
    assert.equal((await phone.get(url)).status, 401, url);
    assert.equal((await call(`sid=${token}`, 'GET', url)).status, 401, `${url} with the token as a staff session`);
  }
});

test('photos reach the computer that asked, once each, and none is lost', async () => {
  const phone = await pairPhone(anna);
  const send = (job, id, data = JPEG) => phone.post('/phone/device/photo', { job, id, data });
  assert.equal((await phone.get('/phone/device/state')).data.job, null);
  assert.equal((await send('x', 'a')).data.code, 'job_over', 'nobody asked');

  const { id: job } = (await anna.post('/phone/jobs')).data;
  assert.equal((await phone.get('/phone/device/state')).data.job, job);
  assert.equal((await send(job, 'a')).status, 200);
  assert.equal((await send(job, 'a')).status, 200, 'sent again after a lost answer');
  let got = (await anna.get(`/phone/jobs/${job}?got=0`)).data;
  assert.equal(got.photos.length, 1, 'but arrives once');
  assert.equal(got.photos[0].data, JPEG);
  assert.equal((await anna.get(`/phone/jobs/${job}?got=0`)).data.photos.length, 1, 'still there if the answer was lost');
  assert.equal((await anna.get(`/phone/jobs/${job}?got=1`)).data.photos.length, 0);
  assert.equal((await bela.get(`/phone/jobs/${job}`)).status, 404, 'not for someone else');

  assert.equal((await send(job, 'h', Buffer.from('<script>').toString('base64'))).status, 400);
  assert.equal((await send(job, 'p', Buffer.from('%PDF-1.4').toString('base64'))).status, 400);
  assert.equal((await send(job, 'b')).status, 200);
  got = (await anna.del(`/phone/jobs/${job}?got=1`)).data;
  assert.equal(got.photos.length, 1, 'the last-moment photo comes with the end');
  assert.equal((await send(job, 'c')).status, 409, 'the form is closed');
  assert.ok(!fs.existsSync(path.join(dir, 'uploads')), 'nothing was written to disk by the phone');
});

test('photos the computer has not taken do not pile up', async () => {
  const phone = await pairPhone(anna);
  const { id: job } = (await anna.post('/phone/jobs')).data;
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await phone.post('/phone/device/photo', { job, id: `n${i}`, data: JPEG })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 200, 429, 429]);
});

test("closing the shift disconnects that person's phone, and so does losing the job", async () => {
  await anna.post('/shift/open', { opening_cash: 0 });
  const annas = await pairPhone(anna); const belas = await pairPhone(bela);
  assert.equal((await anna.post('/shift/close', { counted_cash: 0 })).status, 200);
  assert.equal((await annas.get('/phone/device/state')).data.code, 'unpaired');
  assert.equal((await belas.get('/phone/device/state')).status, 200, "another person's phone stays");

  const id = (await boss.get('/users')).data.find((u) => u.username === 'bela').id;
  assert.equal((await boss.del(`/users/${id}`)).status, 200);
  assert.equal((await belas.get('/phone/device/state')).status, 401);
});

test('the camera page is served at /tel with versioned files', async () => {
  const r = await fetch(`${root}/tel`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /\/v\/[0-9a-f]+\/js\/tel\.js/);
});
