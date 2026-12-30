// "Bazanı sıfırla": what was recorded goes, what the hotel was set up with stays, and a full copy is put aside first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3980;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-reset-'));
const DB = path.join(dir, 'r.db');
const PASS = 'staff-pass-1';
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]).toString('base64')}`;
let server; let boss; let anna;

async function call(cookie, method, url, body) {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${url}`, { method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) } });
  const buf = Buffer.from(await r.arrayBuffer());
  let data = buf; try { data = JSON.parse(buf); } catch { /* a file */ }
  return { status: r.status, data, cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}
const as = async (username) => { const { cookie } = await call(null, 'POST', '/auth/login', { username, password: PASS }); return (m, u, b) => call(cookie, m, u, b); };
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const inDb = (fn) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return fn(d); } finally { d.close(); } };
const n = (d, t) => d.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DB_PATH: DB, INITIAL_USERS: 'boss', INITIAL_PASSWORD: PASS } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  boss = await as('boss');
  const groups = ok(await boss('GET', '/groups'));
  ok(await boss('POST', '/users', { username: 'anna', password: PASS, group_id: groups.find((g) => g.name === 'Resepşn').id }));
  ok(await boss('POST', '/staff', { name: 'Aşpaz Test', role: 'Aşpaz', daily_wage: 3000 }));
  anna = await as('anna');
  const rooms = ok(await boss('GET', '/rooms'));
  ok(await boss('PUT', `/rooms/${rooms[0].id}`, { ...rooms[0], rate: 5500 }));
  const menu = ok(await boss('POST', '/pos/menu/sample'));
  ok(await anna('POST', '/shift/open', { opening_cash: 10000 }));
  const st = ok(await anna('POST', '/stays', { room_id: rooms[0].id, guest_name: 'Sınaq Qonaq', phone: '0501112233', cash: 5500 }));
  ok(await anna('POST', `/guests/${st.guest_id}/files`, { name: 'a.jpg', data: JPEG, stay_id: st.id }));
  ok(await anna('POST', '/shift/expense', { amount: 700, category: 'Digər', description: 'süd' }));
  const it = menu.items.find((i) => i.price);
  ok(await anna('POST', '/pos/checks', { uid: 'a'.repeat(32), rev: 0, stay_id: st.id, persons: 1, lines: [{ uid: 'b'.repeat(32), item_id: it.id, price: it.price, qty: 100, state: 'ok' }] }));
  ok(await boss('POST', `/rooms/${rooms[1].id}/housekeeping`, { status: 'dirty' }));
});
after(async () => { server.kill(); (await import('../src/db.js')).db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

test('every table is said to go or to stay', async () => {
  process.env.DB_PATH = path.join(dir, 'lists.db');
  const { EMPTIED, KEPT } = await import('../src/reset.js');
  const tables = inDb((d) => d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name));
  assert.deepEqual([...EMPTIED, ...KEPT].sort(), tables.sort());
});

test('only an administrator, only with the password; nothing is lost by a wrong one', async () => {
  assert.equal((await anna('GET', '/reset')).status, 403);
  assert.equal((await anna('POST', '/reset', { password: PASS })).status, 403);
  assert.equal((await boss('POST', '/reset', { password: 'wrong' })).data.code, 'bad_password');
  assert.equal((await boss('POST', '/reset', {})).status, 400);
  const o = ok(await boss('GET', '/reset'));
  assert.deepEqual([o.goes.guests, o.goes.stays, o.goes.shifts, o.goes.bills, o.goes.files, o.goes.users, o.stays.admins], [1, 1, 1, 1, 1, 1, ['boss']]);
  assert.ok(o.goes.staff >= 1);
});

test('the records go, the hotel stays, the copy holds everything', async () => {
  const was = inDb((d) => ({ rooms: d.prepare('SELECT id, number, rate FROM rooms ORDER BY id').all(), items: d.prepare('SELECT id, name, price FROM menu_items ORDER BY id').all(), groups: n(d, 'user_groups'), settings: d.prepare('SELECT * FROM settings ORDER BY 1').all(), files: d.prepare('SELECT stored FROM guest_files').all() }));
  const r = ok(await boss('POST', '/reset', { password: PASS }));
  const { EMPTIED } = await import('../src/reset.js');
  inDb((d) => {
    for (const t of EMPTIED.filter((x) => x !== 'request_keys')) assert.equal(n(d, t), 0, t);
    assert.deepEqual(d.prepare('SELECT username FROM users').all().map((u) => u.username), ['boss']);
    assert.equal(d.prepare('SELECT COUNT(*) AS n FROM staff WHERE user_id IS NULL').get().n, 0);
    assert.deepEqual(d.prepare('SELECT id, number, rate FROM rooms ORDER BY id').all(), was.rooms);
    assert.equal(was.rooms[0].rate, 5500);
    assert.equal(d.prepare("SELECT COUNT(*) AS n FROM rooms WHERE housekeeping != 'clean'").get().n, 0);
    assert.deepEqual(d.prepare('SELECT id, name, price FROM menu_items ORDER BY id').all(), was.items);
    assert.equal(n(d, 'user_groups'), was.groups);
    assert.deepEqual(d.prepare('SELECT * FROM settings ORDER BY 1').all(), was.settings);
    assert.equal(d.prepare('PRAGMA foreign_key_check').all().length, 0);
  });
  // The documents are off the disk, but in the copy, with the database as it was.
  const left = fs.readdirSync(dir, { recursive: true }).map(String);
  assert.ok(was.files.length && was.files.every((f) => !left.some((p) => p.endsWith(f.stored))));
  const list = ok(await boss('GET', '/backup/info')).before_reset;
  assert.deepEqual(list.map((c) => c.name), [r.copy]);
  const zip = await boss('GET', `/backup/before-reset/${r.copy.slice(13, -4)}`);
  assert.equal(zip.status, 200);
  assert.ok(zip.data.includes('uploads/' + was.files[0].stored) && zip.data.includes('Sınaq Qonaq'));
  assert.equal((await boss('GET', '/backup/before-reset/2020-01-01-0000')).status, 404);

  // The administrator is still signed in, reception is not; the work begins with shift 1.
  assert.equal((await anna('GET', '/shift/current')).status, 401);
  assert.equal(ok(await boss('POST', '/shift/open', { opening_cash: 0 })).shift.id, 1);
});
