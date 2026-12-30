// Money and access rules added together: the drawer, prices and discounts, sign-in, the daily copy, look-alike guests.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PORT = 3983;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-gaps-'));
const DB = path.join(dir, 'd.db');
const base = `http://127.0.0.1:${PORT}/api`;
const PASS = 'staff-pass-1';
let server; let boss; let anna; let rooms; let menu;

async function call(cookie, method, url, body, headers = {}) {
  const r = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...headers } });
  const buf = Buffer.from(await r.arrayBuffer());
  let data = null; try { data = JSON.parse(buf); } catch { data = buf; }
  return { status: r.status, data, cookies: r.headers.getSetCookie().map((c) => c.split(';')[0]) };
}
const as = (cookie) => ({ cookie, get: (u) => call(cookie, 'GET', u), post: (u, b = {}, h) => call(cookie, 'POST', u, b, h), put: (u, b) => call(cookie, 'PUT', u, b), del: (u) => call(cookie, 'DELETE', u) });
const signIn = (username, password = PASS, { ip, cookie, code } = {}) => call(cookie, 'POST', '/auth/login', { username, password, ...(code ? { code } : {}) }, ip ? { 'X-Forwarded-For': ip } : {});
const login = async (username) => as((await signIn(username)).cookies.join('; '));
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const no = (r, status, code) => { assert.equal(r.status, status, JSON.stringify(r.data)); if (code) assert.equal(r.data.code, code); return r.data; };
const uid = () => crypto.randomBytes(16).toString('hex');
const pad = (n) => String(n).padStart(2, '0');
const stamp = (ms = 0) => { const x = new Date(Date.now() + ms); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ${pad(x.getHours())}:${pad(x.getMinutes())}`; };
const day = (n = 0) => stamp(n * 864e5).slice(0, 10);
const inDb = (fn) => { const d = new DatabaseSync(DB); try { return fn(d); } finally { d.close(); } };
const stay = (i, name, extra = {}, who = anna) => who.post('/stays', { room_id: rooms[i].id, guest_name: name, ...extra });
const summary = async () => ok(await boss.get('/shift/current')).summary;
const item = (n) => menu.items.filter((i) => i.price)[n];
const line = (i, qty = 100, extra = {}) => ({ uid: uid(), item_id: i.id, price: i.price, qty, state: 'ok', ...extra });

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DB_PATH: DB, TRUST_PROXY: '1', FILES_KEY: 'a-key-for-this-test-only', INITIAL_USERS: 'boss', INITIAL_PASSWORD: PASS } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  boss = await login('boss');
  const groups = (await boss.get('/groups')).data;
  ok(await boss.post('/users', { username: 'anna', password: PASS, group_id: groups.find((g) => g.name === 'Resepşn').id }));
  anna = await login('anna');
  rooms = (await boss.get('/rooms')).data;
  for (const r of rooms.slice(0, 20)) ok(await boss.put(`/rooms/${r.id}`, { ...r, rate: 4000 }));
  menu = ok(await boss.post('/pos/menu/sample'));
  ok(await anna.post('/shift/open', { opening_cash: 10000 }));
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the first use of a day leaves a copy of the database without the sign-ins', async () => {
  let list = [];
  for (let i = 0; i < 40 && !list.length; i++) { list = ok(await boss.get('/backup/info')).daily; await new Promise((r) => setTimeout(r, 50)); }
  assert.equal(list[0].day, day());
  const { data } = await boss.get(`/backup/daily/${day()}`);
  const file = path.join(dir, 'copy.db'); fs.writeFileSync(file, data);
  const d = new DatabaseSync(file);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM users').get().n >= 1, true);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM user_sessions').get().n + d.prepare('SELECT COUNT(*) AS n FROM known_devices').get().n, 0);
  d.close();
  no(await anna.get(`/backup/daily/${day()}`), 403);
  no(await boss.get('/backup/daily/..%2Fd'), 404);
  assert.ok(ok(await boss.get('/dashboard')).alerts.some((a) => a.kind === 'backup'), 'never downloaded: said on the dashboard');
});

test('a watching service sees that the program is up, and nothing else', async () => {
  assert.deepEqual(ok(await call(null, 'GET', '/health')), { ok: true });
});

test('no sum can be absurd', async () => {
  no(await stay(0, 'Çox Pul', { price: 4000, cash: 99999999999 }), 400);
  no(await anna.post('/shift/expense', { amount: 5e12, category: 'Digər' }), 400);
});

test('reception lowers a room or a bill only so far; the owner any amount, and the report shows it', async () => {
  no(await stay(0, 'Ucuz Otaq', { price: 0 }), 403, 'price_low');
  const s = ok(await stay(0, 'Yarı Qiymət', { price: 2000, cash: 2000 }));
  no(await anna.put(`/stays/${s.id}`, { price: 100 }), 403, 'price_low');
  no(await anna.post('/reservations', { guest_name: 'Ucuz Bron', phone: '0501112200', room_id: rooms[9].id, check_in: day(3), check_out: day(4), rate: 100 }), 403, 'price_low');
  assert.deepEqual(ok(await boss.get('/shifts/report')).low_prices.map((x) => [x.guest_name, x.full_price, x.price]), [['Yarı Qiymət', 4000, 2000]]);
  const bill = { uid: uid(), rev: 0, persons: 1, place: 'Masa 1', lines: [line(item(0))] };
  no(await anna.post('/pos/checks', { ...bill, discount_pct: 60 }), 403, 'discount');
  const c = ok(await anna.post('/pos/checks', { ...bill, discount_pct: 50 }));
  const big = ok(await boss.post('/pos/checks', { ...c, discount_pct: 100 }));
  const kept = ok(await anna.post('/pos/checks', { ...big, note: 'rəhbərin qonağı' }));
  assert.equal(kept.total, 0, 'what the owner has given stays when reception goes on with the bill');
  no(await anna.post('/pos/checks', { ...kept, discount_pct: 90 }), 403, 'discount');
  ok(await anna.post('/pos/checks', { ...kept, cancel: 'sınaq' }));
  ok(await boss.put('/settings', { desk_discount_max: 10 }));
  no(await stay(1, 'İndi Olmaz', { price: 2000 }), 403, 'price_low');
  ok(await boss.put('/settings', { desk_discount_max: 50 }));
});

test('a price that is not the menu\'s passes without internet only if the menu had it lately', async () => {
  const i = item(1);
  const late = { 'X-Happened-At': stamp() };
  const send = (price) => anna.post('/pos/checks', { uid: uid(), rev: 0, persons: 1, place: 'Masa 9', lines: [line({ ...i, price })] }, late);
  no(await send(1), 403);
  ok(await boss.put(`/pos/menu/items/${i.id}`, { price: i.price + 100 }));
  const c = ok(await send(i.price));
  ok(await anna.post('/pos/checks', { ...c, cancel: 'sınaq' }));
  ok(await boss.put(`/pos/menu/items/${i.id}`, { price: i.price }));
});

test('the office\'s money stays out of reception\'s drawer; other days only for finance', async () => {
  const before = (await summary()).expected_cash;
  ok(await boss.post('/transactions', { type: 'expense', amount: 700, category: 'Reklam', method: 'cash' }));
  assert.equal((await summary()).expected_cash, before);
  ok(await boss.post('/transactions', { type: 'expense', amount: 700, category: 'Reklam', method: 'cash', from_drawer: true }));
  assert.equal((await summary()).expected_cash, before - 700);
  ok(await boss.post('/transactions', { type: 'income', amount: 500, category: 'Digər', method: 'cash', date: day(-3), from_drawer: true }));
  assert.equal((await summary()).expected_cash, before - 700);
  no(await boss.post('/transactions', { type: 'income', amount: 500, category: 'Digər', method: 'cash', date: day(3) }), 400);
  no(await boss.post('/transactions', { type: 'income', amount: 500, category: 'Digər', method: 'other' }), 400);
});

test('extending a booking with its payment: both or neither; no more back than was paid', async () => {
  const r = ok(await anna.post('/reservations', { guest_name: 'Uzadan Qonaq', phone: '0502223344', room_id: rooms[2].id, check_in: day(), check_out: day(1), rate: 4000 }));
  ok(await anna.post(`/reservations/${r.id}/checkin`, { force: true }));
  no(await anna.post(`/reservations/${r.id}/extend-hours`, { hours: 2, price: 2000, payment: { amount: 2000, method: 'other' } }), 400);
  no(await anna.put(`/reservations/${r.id}`, { check_out: day(2), payment: { amount: 4000, method: 'other' } }), 400);
  let now = ok(await anna.get(`/reservations/${r.id}`));
  assert.deepEqual([now.late_until, now.check_out, now.paid], ['', day(1), 0], 'nothing of a refused one is left');
  ok(await anna.post(`/reservations/${r.id}/extend-hours`, { hours: 2, price: 2000, payment: { amount: 2000, method: 'cash' } }));
  now = ok(await anna.get(`/reservations/${r.id}`));
  assert.deepEqual([now.charges, now.paid], [6000, 2000]);
  no(await anna.post('/transactions', { type: 'refund', reservation_id: r.id, amount: 2001, method: 'cash' }), 400, 'refund_too_big');
  no(await anna.post('/transactions', { type: 'refund', reservation_id: r.id, amount: 100, method: 'cash', date: '2020-01-01' }), 403, 'date');
  ok(await anna.post('/transactions', { type: 'refund', reservation_id: r.id, amount: 2000, method: 'cash' }));
});

test('who left owing is remembered, and pays when they come back', async () => {
  const s = ok(await stay(3, 'Borclu Qonaq', { phone: '0503334455', cash: 1000 }));
  ok(await anna.post(`/stays/${s.id}/checkout`, { force: true }));
  assert.deepEqual(ok(await anna.get('/shift/current')).debts.map((d) => [d.guest_name, d.due]), [['Borclu Qonaq', 3000]]);
  assert.equal(ok(await boss.get(`/reports/summary?from=${day()}&to=${day()}`)).stay_debts[0].due, 3000);
  assert.equal(ok(await anna.get('/guests/lookup?q=0503334455'))[0].due, 3000);
  ok(await anna.post(`/stays/${s.id}/pay`, { cash: 3000 }));
  assert.equal(ok(await anna.get('/shift/current')).debts.length, 0);
});

test('the kitchen is told of a line that grew, shrank or went', async () => {
  const [a, b] = [line(item(0), 200), line(item(1))];
  let c = ok(await anna.post('/pos/checks', { uid: uid(), rev: 0, persons: 1, place: 'Masa 4', lines: [a, b] }));
  const lines = (more) => c.lines.map((l) => ({ ...l, ...more(l) }));
  c = ok(await anna.post('/pos/checks', { ...c, lines: lines((l) => ({ sent: 1, sent_qty: l.qty })) }));
  c = ok(await anna.post('/pos/checks', { ...c, lines: lines((l) => (l.uid === a.uid ? { qty: 300 } : {})) }));
  assert.deepEqual(c.lines.filter((l) => l.uid === a.uid).map((l) => [l.qty, l.sent_qty]), [[300, 200]]);
  c = ok(await anna.post('/pos/checks', { ...c, lines: c.lines.filter((l) => l.uid === a.uid) }));
  let gone = c.lines.find((l) => l.uid === b.uid);
  assert.deepEqual([gone.state, gone.sent_qty], ['void', 100], 'taken off, but the kitchen still has it');
  c = ok(await anna.post('/pos/checks', { ...c, lines: lines((l) => (l.uid === b.uid ? { sent_qty: 0 } : {})) }));
  gone = c.lines.find((l) => l.uid === b.uid);
  assert.deepEqual([gone.state, gone.sent_qty], ['void', 0]);
});

test('cash given to the owner leaves the drawer, not the takings; blind count hides what the drawer should hold', async () => {
  const before = await summary();
  const m = ok(await anna.post('/shift/cash-move', { kind: 'out', amount: 2500, note: 'Rəhbər' }));
  const s = await summary();
  assert.deepEqual([s.expected_cash, s.income, s.expenses, s.taken_out], [before.expected_cash - 2500, before.income, before.expenses, 2500]);
  ok(await anna.post(`/shift/cash-move/${m.id}/void`));
  assert.equal((await summary()).expected_cash, before.expected_cash);
  ok(await anna.post('/shift/cash-move', { kind: 'out', amount: 1000, note: 'Rəhbər' }));
  const blind = ok(await anna.get('/shift/current')).summary;
  assert.deepEqual([blind.expected_cash, blind.difference, blind.in_by.cash, blind.out_by.cash], [null, null, null, null]);
  const all = await summary();
  for (const k of ['room', 'restaurant', 'income', 'expenses', 'wages', 'net']) assert.equal(blind[k], all[k], k); // the takings are shown
});

test('a shift with open bills closes only when told to; its difference stays; finance may put a miscount right', async () => {
  const { expected_cash: due, stays } = await summary();
  assert.ok(stays > 0);
  no(await anna.post('/shift/close', { counted_cash: due }), 409, 'open_checks');
  const id = ok(await anna.post('/shift/close', { counted_cash: due, force: true })).shift.id;
  assert.equal(ok(await boss.get(`/shifts/${id}`)).summary.difference, 0);
  // An expense of the closed shift is voided later: what was counted then was right then.
  const x = inDb((d) => d.prepare("SELECT id FROM transactions WHERE shift_id = ? AND type = 'expense' AND voided = 0").get(id));
  ok(await boss.post(`/transactions/${x.id}/void`));
  const after = ok(await boss.get(`/shifts/${id}`)).summary;
  assert.deepEqual([after.difference, after.later_change], [0, 700]);
  no(await anna.post(`/shifts/${id}/count`, { counted_cash: due - 100, reason: 'səhv' }), 403);
  no(await boss.post(`/shifts/${id}/count`, { counted_cash: due - 100 }), 400);
  const fixed = ok(await boss.post(`/shifts/${id}/count`, { counted_cash: due - 100, reason: 'rəqəm səhv yığılıb' }));
  assert.equal(fixed.summary.difference, -100);
  assert.deepEqual(fixed.count_changes.map((c) => [c.old_value, c.new_value]), [[due, due - 100]]);
  ok(await anna.post('/shift/open', { opening_cash: due - 100 }));
});

test('closed bills of any day can be read, a hundred at a time', async () => {
  const c = ok(await anna.post('/pos/checks', { uid: uid(), rev: 0, persons: 1, place: 'Masa 7', lines: [line(item(0))] }));
  const done = ok(await anna.post('/pos/checks', { ...c, close: { total: c.total, cash: c.total } }));
  assert.equal(ok(await boss.get(`/pos/closed?from=${day()}&to=${day()}`))[0].id, done.id);
  assert.deepEqual(ok(await boss.get(`/pos/closed?from=${day()}&to=${day()}&before=${done.id}`)).map((x) => x.id).filter((i) => i >= done.id), []);
  assert.equal(ok(await anna.get('/pos/closed'))[0].id, done.id);
  no(await anna.get(`/pos/closed?from=${day()}&to=${day()}`), 403);
});

test('one number, two people; a blacklisted person with another number', async () => {
  const a = ok(await stay(4, 'Aydın Kərimov', { phone: '0505556677' }));
  const b = ok(await stay(5, 'Vüqar Səfərov', { phone: '0505556677' }));
  assert.notEqual(a.guest_id, b.guest_id);
  const again = ok(await stay(6, 'Aydin Kerimov', { phone: '0505556677' }));
  assert.equal(again.guest_id, a.guest_id, 'the same person without the Azerbaijani letters');
  ok(await boss.put(`/guests/${b.guest_id}`, { blacklisted: 1, blacklist_reason: 'dava' }));
  no(await stay(7, 'Səfərov Vüqar', { phone: '0509990011' }), 409, 'like_blacklisted');
  ok(await stay(7, 'Səfərov Vüqar', { phone: '0509990011', not_same_person: true }));
});

test('12-hour stays are on the calendar', async () => {
  const list = ok(await anna.get(`/stays/calendar?from=${day()}&to=${day(1)}`));
  assert.ok(list.some((s) => s.guest_name === 'Aydın Kərimov' && s.room_id === rooms[4].id));
  assert.equal(ok(await anna.get(`/stays/calendar?from=${day(20)}&to=${day(21)}`)).length, 0);
});

test('a deleted person\'s number is not given to the next one', async () => {
  const groups = (await boss.get('/groups')).data;
  const add = (username) => boss.post('/users', { username, password: PASS, group_id: groups.find((g) => g.name === 'Resepşn').id });
  const { id } = ok(await add('gedən'));
  ok(await boss.del(`/users/${id}`));
  assert.ok(ok(await add('gələn')).id > id);
});

test('a stranger\'s wrong passwords don\'t lock the person out of their own computer', async () => {
  const own = (await signIn('anna', PASS, { ip: '203.0.113.50' })).cookies.find((c) => c.startsWith('dev='));
  for (let i = 0; i < 20; i++) assert.equal((await signIn('anna', `guess${i}`, { ip: `198.51.100.${i}` })).status, 401);
  assert.equal((await signIn('anna', PASS, { ip: '198.51.100.99' })).status, 429);
  assert.equal((await signIn('anna', PASS, { ip: '203.0.113.50', cookie: own })).status, 200);
  for (let i = 0; i < 25; i++) await signIn('anna', 'no', { ip: '203.0.113.50', cookie: own });
  assert.equal((await signIn('anna', PASS, { ip: '203.0.113.50', cookie: own })).status, 429, 'nor is the computer itself without a limit');
});

const totp = (secret, step) => {
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const n = Buffer.alloc(8); n.writeUInt32BE(step, 4);
  const h = crypto.createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2)))).update(n).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
};
test('the second step: a new device asks for the phone\'s code; a new password from the administrator turns it off', async () => {
  const groups = (await boss.get('/groups')).data;
  const { id } = ok(await boss.post('/users', { username: 'müdir', password: PASS, group_id: groups.find((g) => g.name === 'Menecer').id }));
  const first = await signIn('müdir', PASS, { ip: '203.0.113.60' });
  const me = as(first.cookies.join('; '));
  const { secret } = ok(await me.post('/auth/second-step/start'));
  assert.equal((await signIn('müdir', PASS, { ip: '203.0.113.61' })).status, 200, 'not on until a code has been shown to work');
  no(await me.post('/auth/second-step/on', { code: '000000' }), 400, 'bad_code');
  const step = Math.floor(Date.now() / 30000);
  ok(await me.post('/auth/second-step/on', { code: totp(secret, step - 1) }));
  no(await signIn('müdir', PASS, { ip: '203.0.113.62' }), 401, 'need_code');
  no(await signIn('müdir', PASS, { ip: '203.0.113.62', code: totp(secret, step - 1) }), 401, 'bad_code');
  ok(await signIn('müdir', PASS, { ip: '203.0.113.62', code: totp(secret, step + 1) }));
  ok(await signIn('müdir', PASS, { cookie: first.cookies.find((c) => c.startsWith('dev=')) }));
  no(await me.post('/auth/second-step/off', { password: 'wrong-pass-1' }), 400, 'bad_password');
  ok(await boss.put(`/users/${id}/password`, { password: 'another-pass-1' }));
  ok(await signIn('müdir', 'another-pass-1', { ip: '203.0.113.63' }));
});

test('somebody who sees the money signs in again after a week away; reception does not', async () => {
  const [b, a] = [await login('boss'), as((await signIn('gələn', PASS)).cookies.join('; '))];
  inDb((d) => d.prepare('UPDATE user_sessions SET seen_at = ?').run(Date.now() - 8 * 864e5));
  assert.equal((await b.get('/rooms')).status, 401);
  assert.equal((await a.get('/rooms')).status, 200);
  boss = await login('boss');
});

test('ID photos are unreadable on the disk with a key, and whole in the program and the backup', async () => {
  const g = ok(await boss.get('/guests?q=Borclu'))[0];
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(500)]);
  const f = ok(await boss.post(`/guests/${g.id}/files`, { name: 'v.png', data: png.toString('base64') }));
  const id = f.id ?? f[0]?.id ?? f.files?.[0]?.id;
  const [stored] = fs.readdirSync(path.join(dir, 'uploads'));
  assert.equal(fs.readFileSync(path.join(dir, 'uploads', stored)).includes(png.subarray(8, 60)), false);
  assert.deepEqual((await boss.get(`/files/${id}`)).data, png);
  assert.ok((await boss.get('/backup')).data.includes(png.subarray(8, 60)), 'the backup can be read without the key');
});
