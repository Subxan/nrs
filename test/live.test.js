// A save is heard of at once by the others, and housekeeping by a room marked dirty in whatever way.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3981;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-live-'));
const base = `http://127.0.0.1:${PORT}/api`;
let server; let boss; let anna; let hk; let rooms;

async function call(cookie, method, url, body, tab) {
  const r = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...(tab ? { 'X-Tab': tab } : {}) } });
  return { status: r.status, data: await r.json().catch(() => null), cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}
async function login(username) {
  const { cookie } = await call(null, 'POST', '/auth/login', { username, password: 'staff-pass-1' });
  return { get: (u) => call(cookie, 'GET', u), post: (u, b = {}, tab) => call(cookie, 'POST', u, b, tab) };
}
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const now = async (who) => ok(await who.get('/changes')).v;
/** The answer and how long it took. */
const wait = async (who, since, tab = '') => { const at = Date.now(); const d = ok(await who.get(`/changes?since=${since}&tab=${tab}`)); return { ...d, ms: Date.now() - at }; };
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PORT, DB_PATH: path.join(dir, 'd.db'), INITIAL_USERS: 'boss', INITIAL_PASSWORD: 'staff-pass-1' } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  boss = await login('boss');
  const groups = (await boss.get('/groups')).data;
  for (const [username, group] of [['anna', 'Resepşn'], ['hk', 'Təmizlik xidməti']]) ok(await boss.post('/users', { username, password: 'staff-pass-1', group_id: groups.find((g) => g.name === group).id }));
  [anna, hk] = await Promise.all(['anna', 'hk'].map(login));
  rooms = (await boss.get('/rooms')).data;
  ok(await anna.post('/shift/open', { opening_cash: 0 }));
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a waiting page is answered the moment somebody saves, with no data in the answer', async () => {
  assert.equal((await call(null, 'GET', '/changes')).status, 401);
  const v = await now(hk);
  const heard = wait(hk, v);
  await pause(300);
  ok(await anna.post(`/rooms/${rooms[0].id}/housekeeping`, { status: 'dirty' }));
  const r = await heard;
  assert.ok(r.changed && r.ms >= 280 && r.ms < 2000, `${r.ms} ms`);
  assert.deepEqual(Object.keys(r).sort(), ['changed', 'ms', 'v']);
  // Saved while nobody was waiting, or by another run of the server: answered at once.
  assert.ok((await wait(hk, v)).changed);
  assert.ok((await wait(hk, 'ffffffff.7')).changed);
  assert.ok((await wait(hk, 'x')).changed);
});

test('a page is not told of its own saves, nor of reading and of refused ones', async () => {
  const v = await now(anna);
  let mine = null; let other = null;
  wait(anna, v, 'tab-a').then((r) => { mine = r; });
  wait(anna, v, 'tab-b').then((r) => { other = r; });
  await pause(200);
  await anna.get('/rooms');
  assert.equal((await anna.post('/rooms/999999/housekeeping', { status: 'dirty' })).status, 404);
  await pause(200);
  assert.deepEqual([mine, other], [null, null]);
  ok(await anna.post(`/rooms/${rooms[1].id}/housekeeping`, { status: 'out_of_order' }, 'tab-a'));
  await pause(200);
  assert.equal(mine, null); assert.ok(other.changed);
  ok(await anna.post(`/rooms/${rooms[1].id}/housekeeping`, { status: 'clean' }, 'tab-b'));
  await pause(200);
  assert.ok(mine.changed);
});

test('housekeeping hears of a room marked by hand, left or moved out of; not of its own marking', async () => {
  const mine = async () => ok(await hk.get('/alerts/mine')).filter((a) => a.key.startsWith('dirty|'));
  assert.deepEqual((await mine()).map((a) => [a.room, /resepşndən/.test(a.text)]), [[rooms[0].number, true]], 'marked by hand, no guest had been in it');
  const first = (await mine())[0].key;
  ok(await hk.post(`/rooms/${rooms[0].id}/housekeeping`, { status: 'clean' }));
  assert.equal((await mine()).length, 0);
  await pause(1100);
  ok(await anna.post(`/rooms/${rooms[0].id}/housekeeping`, { status: 'dirty' }));
  assert.notEqual((await mine())[0].key, first, 'dirty again within the minute rings again');
  ok(await hk.post(`/rooms/${rooms[2].id}/housekeeping`, { status: 'dirty' }));
  assert.equal((await mine()).length, 1);
  const s = ok(await anna.post('/stays', { room_id: rooms[3].id, guest_name: 'Sınaq', price: 4000, cash: 4000 }));
  ok(await anna.post(`/stays/${s.id}/checkout`, { force: true }));
  assert.ok((await mine()).some((a) => a.room === rooms[3].number && /qonaq çıxıb/.test(a.text)));
});

test('the app in the browser knows which version of the phone app is current', () => {
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const v = /^VERSION=(\d+)/m.exec(read('android/build.sh'))[1];
  assert.equal(/APP_NOW = (\d+)/.exec(read('public/js/alerts.js'))[1], v);
  assert.equal(/NRSApp\/(\d+)/.exec(read('android/src/uk/dimirror/nrs/MainActivity.java'))[1], v);
});
