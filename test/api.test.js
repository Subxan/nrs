import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3999;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-test-'));
let server;

const base = `http://127.0.0.1:${PORT}/api`;
async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}
const get = (u) => call('GET', u);
const post = (u, b = {}) => call('POST', u, b);

const pad = (n) => String(n).padStart(2, '0');
const d = (offset) => {
  const x = new Date();
  x.setDate(x.getDate() + offset);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
};

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'test.db') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.once('data', resolve));
});
after(async () => {
  // Wait until the server has exited: Windows keeps the database file locked while it runs.
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('seeds the hotel room layout', async () => {
  const { data } = await get('/rooms');
  assert.equal(data.length, 33);
  assert.ok(!data.some((r) => r.number === '209' || r.number === '210'));
  assert.deepEqual([...new Set(data.map((r) => r.floor))], [1, 2, 3]);
  const pos = (n) => { const r = data.find((x) => x.number === n); return [r.map_row, r.map_col, r.map_span]; };
  assert.deepEqual(pos('106'), [1, 6, 1]);
  assert.deepEqual(pos('211'), [2, 3, 1]);
  assert.deepEqual(pos('216'), [2, 8, 1]);
  assert.deepEqual(pos('311'), [2, 3, 2]);
  assert.deepEqual(pos('313'), [2, 7, 2]);
});

test('full stay: book, block overlap, check in, charge, check out', async () => {
  const rooms = (await get('/rooms')).data;
  const room = rooms.find((r) => r.number === '206');

  const created = await post('/reservations', {
    guest_name: 'Hafiz', phone: '050 669 72 46', adults: 2, room_id: room.id,
    check_in: d(0), check_out: d(2), rate: 6000, deposit: 2000, deposit_method: 'cash',
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const id = created.data.id;
  assert.equal(created.data.total, 12000);
  assert.equal(created.data.due, 10000);

  const overlap = await post('/reservations', {
    guest_name: 'Other', room_id: room.id, check_in: d(1), check_out: d(3),
  });
  assert.equal(overlap.status, 409);

  const back2back = await post('/reservations', {
    guest_name: 'Next guest', room_id: room.id, check_in: d(2), check_out: d(3),
  });
  assert.equal(back2back.status, 200);

  const avail = (await get(`/availability?check_in=${d(0)}&check_out=${d(1)}`)).data;
  assert.equal(avail.find((r) => r.id === room.id).available, false);

  let map = (await get('/map')).data;
  assert.equal(map.rooms.find((r) => r.id === room.id).state, 'arriving');

  const ci = await post(`/reservations/${id}/checkin`);
  assert.equal(ci.status, 200, JSON.stringify(ci.data));
  assert.equal(ci.data.status, 'checked_in');
  assert.equal(ci.data.charges, 12000);
  assert.equal(ci.data.due, 10000);

  map = (await get('/map')).data;
  assert.equal(map.rooms.find((r) => r.id === room.id).state, 'occupied');

  const minibar = await post('/transactions', {
    reservation_id: id, type: 'charge', category: 'Minibar', amount: 1500,
  });
  assert.equal(minibar.status, 200);

  // Same-day departure is billed one night instead of the planned two.
  const preview = (await get(`/reservations/${id}/checkout`)).data;
  assert.equal(preview.nights, 1);
  assert.equal(preview.balance, 6000 + 1500 - 2000);

  const refused = await post(`/reservations/${id}/checkout`);
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'balance_due');
  assert.equal((await get(`/reservations/${id}`)).data.status, 'checked_in', 'refused checkout must roll back');

  const out = await post(`/reservations/${id}/checkout`, { payment: { amount: 5500, method: 'card' } });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  assert.equal(out.data.status, 'checked_out');
  assert.equal(out.data.due, 0);
  assert.equal(out.data.check_out, d(1));

  const after = (await get('/rooms')).data.find((r) => r.id === room.id);
  assert.equal(after.housekeeping, 'dirty');

  const dirtyCheckin = await post('/reservations', {
    guest_name: 'Walk-in', room_id: room.id, check_in: d(1), check_out: d(2),
  });
  assert.equal(dirtyCheckin.status, 200);

  const sum = (await get(`/reports/summary?from=${d(0)}&to=${d(0)}`)).data;
  assert.equal(sum.revenue.byCategory.Otaq, 6000);
  assert.equal(sum.revenue.byCategory.Minibar, 1500);
  assert.equal(sum.cash.in, 7500);
  assert.equal(sum.cash.byMethod.card.in, 5500);
});

test('dirty room needs confirmation to check in', async () => {
  const room = (await get('/rooms')).data.find((r) => r.number === '101');
  await post(`/rooms/${room.id}/housekeeping`, { status: 'dirty' });
  const r = (await post('/reservations', { guest_name: 'Mamed', room_id: room.id, check_in: d(0), check_out: d(1) })).data;
  const first = await post(`/reservations/${r.id}/checkin`);
  assert.equal(first.data.code, 'room_dirty');
  const forced = await post(`/reservations/${r.id}/checkin`, { force: true });
  assert.equal(forced.data.status, 'checked_in');
});

test('cannot check in early or cancel after arrival', async () => {
  const room = (await get('/rooms')).data.find((r) => r.number === '310');
  const r = (await post('/reservations', { guest_name: 'Future', room_id: room.id, check_in: d(5), check_out: d(6) })).data;
  assert.equal((await post(`/reservations/${r.id}/checkin`)).status, 400);
  assert.equal((await post(`/reservations/${r.id}/cancel`)).data.status, 'cancelled');
  assert.equal((await post(`/reservations/${r.id}/cancel`)).status, 400);
});

test('expenses and validation', async () => {
  const e = await post('/transactions', { type: 'expense', category: 'Utilities', amount: 3000, method: 'transfer' });
  assert.equal(e.status, 200);
  assert.equal((await post('/transactions', { type: 'expense', amount: -5 })).status, 400);
  assert.equal((await post('/reservations', { guest_name: '', room_id: 1, check_in: d(0), check_out: d(1) })).status, 400);
  assert.equal((await post('/reservations', { guest_name: 'X', room_id: 1, check_in: d(1), check_out: d(1) })).status, 400);
  const fd = (await get('/frontdesk')).data;
  assert.equal(fd.stats.rooms, 33);
  assert.ok(fd.inhouse.length >= 1);
});

test('the page links its files under a version, so browsers never run old files after a deploy', async () => {
  const page = await fetch(`http://127.0.0.1:${PORT}/`);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  const html = await page.text();
  const m = html.match(/src="\/v\/([0-9a-f]+)\/js\/app\.js"/);
  assert.ok(m, 'app.js is linked under /v/<version>/');
  assert.match(html, new RegExp(`href="/v/${m[1]}/css/styles\\.css"`));
  // A versioned file (and a module it imports by a relative path) is served and may be kept for good.
  for (const f of ['js/app.js', 'js/ui.js', 'css/styles.css']) {
    const r = await fetch(`http://127.0.0.1:${PORT}/v/${m[1]}/${f}`);
    assert.equal(r.status, 200, f);
    assert.match(r.headers.get('cache-control'), /immutable/);
  }
  // The plain addresses still work (the service worker, old pages), without the long keep.
  const plain = await fetch(`http://127.0.0.1:${PORT}/js/app.js`);
  assert.equal(plain.headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/v/${m[1]}/../../server.js`)).status === 200, false);
});

test('the list of files kept for opening without internet is complete and current', async () => {
  const at = `http://127.0.0.1:${PORT}`;
  const { version, files } = await (await fetch(`${at}/shell.json`)).json();
  const html = await (await fetch(`${at}/`)).text();
  assert.ok(html.includes(`/v/${version}/js/app.js`), 'same version as the page');
  for (const f of files) assert.equal((await fetch(`${at}/v/${version}${f}`)).status, 200, f);
  // Every module reached from app.js is in the one script, or the program would not start offline.
  const script = await (await fetch(`${at}/v/${version}/js/app.js`)).text();
  const seen = new Set();
  const walk = async (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    assert.ok(script.includes(`{ // ${f}`), `${f} is kept`);
    const code = await (await fetch(at + f)).text();
    for (const m of code.matchAll(/from '(\.[^']+)'/g)) await walk(new URL(m[1], at + f).pathname);
  };
  await walk('/js/app.js');
  assert.ok(seen.size > 20);
});

test('the program comes as one script, with the menu icons in the page itself', async () => {
  const at = `http://127.0.0.1:${PORT}`;
  const html = await (await fetch(at)).text();
  assert.match(html, /data-icon="clock" data-iconed><svg/);
  const { version, files } = await (await fetch(`${at}/shell.json`)).json();
  assert.deepEqual(files.filter((f) => f.startsWith('/js/')), ['/js/app.js', '/js/nav-boot.js', '/js/theme-boot.js']);
  const script = await (await fetch(`${at}/v/${version}/js/app.js`)).text();
  assert.doesNotMatch(script, /^(import|export)\b/m);
  assert.ok(script.includes('// /js/views/pos.js'));
});
