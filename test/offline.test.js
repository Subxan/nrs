// Entries written while the hotel had no internet (public/js/outbox.js) arrive later with the time they happened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3986;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-offline-'));
const base = `http://127.0.0.1:${PORT}/api`;
let server; let cookie; let rooms; let n = 0;

async function call(method, url, body, headers = {}) {
  const r = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...headers } });
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
  return { status: r.status, data: await r.json() };
}
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const pad = (x) => String(x).padStart(2, '0');
const ago = (min) => { const d = new Date(Date.now() - min * 60000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const late = (url, body, at, key = `offline-key-${++n}`) => call('POST', url, body, { 'X-Happened-At': at, 'Idempotency-Key': key });
const current = async () => ok(await call('GET', '/shift/current'));

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'o.db'), INITIAL_USERS: 'boss', INITIAL_PASSWORD: 'staff-pass-1' } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  ok(await call('POST', '/auth/login', { username: 'boss', password: 'staff-pass-1' }));
  rooms = (await call('GET', '/rooms')).data;
  ok(await call('POST', '/shift/open', { opening_cash: 0 }));
  const db = new DatabaseSync(path.join(dir, 'o.db')); // the shift began five hours ago
  db.prepare('UPDATE shifts SET opened_at = ?').run(ago(300));
  db.close();
});
after(() => { server.kill(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

test('a whole visit written offline is recorded at the times it happened', async () => {
  const s = ok(await late('/stays', { room_id: rooms[0].id, guest_name: 'Oflayn', price: 3000, cash: 1000 }, ago(120)));
  assert.equal(s.started_at, ago(120));
  ok(await late('/shift/restaurant', { amount: 500, stay_id: s.id }, ago(90)));
  ok(await late(`/stays/${s.id}/checkout`, { cash: 2000 }, ago(60)));
  const d = ok(await call('GET', `/stays/${s.id}`));
  assert.equal(d.ended_at, ago(60));
  assert.equal(d.due, 0);
  assert.deepEqual(d.transactions.map((t) => t.created_at.slice(0, 16)), [ago(120), ago(90), ago(60)]);
  // The next request runs on the real clock again.
  const e = ok(await call('POST', '/shift/expense', { amount: 100, category: 'Ərzaq' }));
  assert.ok(e.created_at.slice(0, 16) >= ago(1));
});

test('sent twice, written once', async () => {
  const before = (await current()).summary.expenses;
  const a = ok(await late('/shift/expense', { amount: 700, category: 'Ərzaq' }, ago(30), 'same-key'));
  const b = ok(await late('/shift/expense', { amount: 700, category: 'Ərzaq' }, ago(30), 'same-key'));
  assert.equal(a.id, b.id);
  assert.equal((await current()).summary.expenses, before + 700);
});

test('a refused entry leaves the clock alone; a wrong or future time is not trusted', async () => {
  assert.equal((await late('/stays', { room_id: rooms[1].id, guest_name: '' }, ago(120))).status, 400);
  assert.equal((await late('/shift/expense', { amount: 1 }, '2026-13-45 99:99')).status, 400);
  const e = ok(await late('/shift/expense', { amount: 100 }, ago(-600)));
  assert.ok(e.created_at.slice(0, 16) <= ago(0), 'a computer whose clock is ahead');
  const w = ok(await call('POST', '/shift/wage', { amount: 100, name: 'Test' }));
  assert.ok(w.created_at.slice(0, 16) >= ago(1));
});

test('a room taken meanwhile is refused with a reason', async () => {
  ok(await call('POST', '/stays', { room_id: rooms[2].id, guest_name: 'Birinci', price: 3000 }));
  const r = await late('/stays', { room_id: rooms[2].id, guest_name: 'İkinci', price: 3000, force: true }, ago(10));
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Birinci/);
});

test('a reservation written offline: its time, its deposit, the rooms kept for choosing', async () => {
  const day = (k) => ago(-k * 1440).slice(0, 10);
  const body = { room_id: rooms[4].id, guest_name: 'Oflayn Bron', phone: '+994 50 123 45 67', check_in: day(2), check_out: day(4), rate: 3000 };
  const r = ok(await late('/reservations', { ...body, deposit: 1000 }, ago(45)));
  assert.equal(r.created_at.slice(0, 16), ago(45));
  assert.equal(ok(await call('GET', `/reservations/${r.id}`)).transactions[0].created_at.slice(0, 16), ago(45));
  const blocks = ok(await call('GET', '/availability/blocks'));
  assert.deepEqual(blocks.filter((b) => b.id === r.id).map((b) => [b.room_id, b.check_in, b.check_out]), [[rooms[4].id, day(2), day(4)]]);
  assert.equal(blocks[0].phone, undefined);
  // Without money it doesn't belong to a shift: accepted even if written before this one was opened.
  ok(await late('/reservations', { ...body, room_id: rooms[5].id }, ago(400)));
  assert.equal((await late('/reservations', { ...body, room_id: rooms[6].id, deposit: 500 }, ago(400))).data.code, 'old_shift');
});

test('a phone number is digits only; one saved earlier stays until it is changed', async () => {
  const add = (phone, k) => call('POST', '/reservations', { room_id: rooms[7].id, guest_name: 'Nömrə', phone, check_in: ago(-(k + 9) * 1440).slice(0, 10), check_out: ago(-(k + 10) * 1440).slice(0, 10) });
  for (const bad of ['DM', '050 12a 45 67', '123', '+994 50 123 45 67 89 01 23']) assert.equal((await add(bad, 1)).data.code, 'bad_phone', bad);
  const r = ok(await add('+90 5321234567', 2));
  ok(await add('', 3));
  const db = new DatabaseSync(path.join(dir, 'o.db'));
  db.prepare('UPDATE reservations SET phone = ? WHERE id = ?').run('234334455t', r.id);
  db.close();
  ok(await call('PUT', `/reservations/${r.id}`, { phone: '234334455t', notes: 'x' }));
  assert.equal((await call('PUT', `/reservations/${r.id}`, { phone: '234334455z' })).status, 400);
  assert.equal(ok(await call('GET', '/guests/lookup?q=5321234567')).length, 1);
});

test('nothing is added to a shift that was already counted', async () => {
  ok(await call('POST', '/shift/close', { counted_cash: 0 }));
  ok(await call('POST', '/shift/open', { opening_cash: 0 }));
  const r = await late('/shift/restaurant', { amount: 900 }, ago(20));
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'old_shift');
  assert.equal((await current()).summary.income, 0);
});

test('only what reception may write offline takes the header', async () => {
  const closed = ok(await call('POST', '/shift/close', { counted_cash: 0 }, { 'X-Happened-At': ago(200) }));
  assert.ok(closed.shift.closed_at >= ago(1));
});
