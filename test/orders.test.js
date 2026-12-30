// A waiter's order from the phone: it lands on the right bill, reception hears of it, and the waiter sees no more than needed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3982;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-orders-'));
const base = `http://127.0.0.1:${PORT}/api`;
let server; let boss; let anna; let ali; let veli; let hk; let rooms; let menu; let stay;

async function call(cookie, method, url, body) {
  const r = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) } });
  return { status: r.status, data: await r.json().catch(() => null), cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}
async function login(username) {
  const { cookie } = await call(null, 'POST', '/auth/login', { username, password: 'staff-pass-1' });
  return { get: (u) => call(cookie, 'GET', u), post: (u, b = {}) => call(cookie, 'POST', u, b), put: (u, b) => call(cookie, 'PUT', u, b) };
}
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const no = (r, status, code) => { assert.equal(r.status, status, JSON.stringify(r.data)); if (code) assert.equal(r.data.code, code); };
const uid = () => crypto.randomBytes(16).toString('hex');
const priced = (n) => menu.items.filter((i) => i.price && !i.open_price)[n];
const order = (where, lines, who = ali, more = {}) => who.post('/orders', { uid: uid(), ...where, lines, ...more });
const bills = async () => ok(await anna.get('/pos/checks')).open;

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'd.db'), INITIAL_USERS: 'boss', INITIAL_PASSWORD: 'staff-pass-1' } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  boss = await login('boss');
  const groups = (await boss.get('/groups')).data;
  for (const [username, group] of [['anna', 'Resepşn'], ['ali', 'Ofisiant'], ['veli', 'Ofisiant'], ['hk', 'Təmizlik xidməti']]) {
    ok(await boss.post('/users', { username, password: 'staff-pass-1', group_id: groups.find((g) => g.name === group).id }));
  }
  [anna, ali, veli, hk] = await Promise.all(['anna', 'ali', 'veli', 'hk'].map(login));
  rooms = (await boss.get('/rooms')).data;
  menu = ok(await boss.post('/pos/menu/sample'));
  ok(await anna.post('/shift/open', { opening_cash: 0 }));
  stay = ok(await anna.post('/stays', { room_id: rooms[0].id, guest_name: 'Gizli Qonaq', price: 4000, cash: 4000 }));
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a waiter sees rooms and the menu, not names, money or anything else', async () => {
  const s = ok(await ali.get('/orders/screen'));
  assert.deepEqual(s.rooms.map((r) => r.number), [rooms[0].number]);
  assert.equal(JSON.stringify(s).includes('Gizli'), false);
  for (const u of ['/shift/current', '/pos/checks', '/orders/new', '/guests', '/reservations', '/stays/calendar?from=2026-01-01&to=2026-01-02', '/staff', '/dashboard']) no(await ali.get(u), 403);
  no(await hk.get('/orders/screen'), 403);
  no(await order({ place: 'Masa' }, [{ item_id: priced(0).id, qty: 100 }], hk), 403);
});

test('the order is on the room\'s bill at the menu\'s price, once, and reception hears of it', async () => {
  const body = { uid: uid(), stay_id: stay.id, note: 'tez', lines: [{ item_id: priced(0).id, qty: 200, price: 1, note: 'acısız' }] };
  const o = ok(await ali.post('/orders', body));
  assert.equal(ok(await ali.post('/orders', body)).uid, o.uid, 'sent twice, written once');
  const [b] = await bills();
  assert.deepEqual([b.stay_id, b.waiter, b.total, b.lines.length, b.lines[0].note], [stay.id, 'ali', priced(0).price * 2, 1, 'acısız']);
  const [n] = ok(await anna.get('/orders/new?card=1'));
  assert.deepEqual([n.uid, n.waiter, n.place], [o.uid, 'ali', `Otaq ${rooms[0].number}`]);
  assert.equal(ok(await boss.get('/orders/new?card=1')).length, 0, 'the owner is not at the desk');
  assert.match(ok(await anna.get('/alerts/mine')).find((a) => a.key.startsWith('order|')).title, /Yeni sifariş/);
  assert.equal(ok(await ali.get('/alerts/mine')).length, 0);
  // A second order goes on the same bill.
  ok(await order({ stay_id: stay.id }, [{ item_id: priced(1).id, qty: 100 }], veli));
  assert.equal((await bills()).length, 1);
  assert.equal(ok(await anna.get('/orders/new')).length, 2);
  ok(await anna.post('/orders/seen', { check_uid: b.uid }));
  assert.equal(ok(await anna.get('/orders/new')).length, 0);
  assert.match(ok(await ali.get('/alerts/mine'))[0].title, /qəbul edildi/);
  no(await ali.post(`/orders/${o.uid}/cancel`), 409, 'order_seen');
});

test('a mistake is taken back before anybody has looked; only one\'s own', async () => {
  const o = ok(await order({ place: 'Masa 3' }, [{ item_id: priced(0).id, qty: 100 }, { item_id: priced(1).id, qty: 100 }]));
  no(await veli.post(`/orders/${o.uid}/cancel`), 404);
  assert.equal(ok(await ali.post(`/orders/${o.uid}/cancel`, { line: o.lines[0].uid })).lines.filter((l) => l.state === 'void').length, 1);
  ok(await ali.post(`/orders/${o.uid}/cancel`));
  assert.equal((await bills()).some((b) => b.place === 'Masa 3'), false, 'an empty bill is not left open');
});

test('an order while reception has the bill open is not lost under it', async () => {
  ok(await order({ place: 'Masa 5' }, [{ item_id: priced(0).id, qty: 100 }]));
  const b = (await bills()).find((x) => x.place === 'Masa 5');
  ok(await order({ place: 'masa  5' }, [{ item_id: priced(1).id, qty: 100 }]));
  const r = await anna.post('/pos/checks', { ...b, note: 'x' });
  assert.equal(r.status, 409, 'reception reads the newer bill first');
  const now = (await bills()).find((x) => x.place === 'Masa 5');
  assert.equal(now.lines.length, 2);
  assert.equal(ok(await anna.post('/pos/checks', { ...now, note: 'x' })).waiter, 'ali', 'whose table it is stays');
});

const screen = async (who = ali) => ok(await who.get('/orders/screen'));
const desk = async () => ok(await anna.get('/orders/desk'));

test('how far an order is: sent, taken in, printed, ready', async () => {
  const o = ok(await order({ place: 'Masa 7' }, [{ item_id: priced(0).id, qty: 50 }]));
  const state = async () => (await screen()).mine.find((x) => x.uid === o.uid).status;
  assert.equal(await state(), 'sent');
  ok(await anna.post('/orders/seen', { uid: o.uid }));
  assert.equal(await state(), 'seen');
  assert.ok((await desk()).cooking.some((x) => x.uid === o.uid));
  const b = (await bills()).find((x) => x.place === 'Masa 7');
  ok(await anna.post('/pos/checks', { ...b, lines: b.lines.map((l) => ({ ...l, sent: 1, sent_qty: l.qty })) }));
  assert.equal(await state(), 'printed');
  no(await ali.post(`/orders/${o.uid}/ready`), 403);
  ok(await anna.post(`/orders/${o.uid}/ready`));
  assert.equal(await state(), 'ready');
  assert.equal((await desk()).cooking.some((x) => x.uid === o.uid), false);
  const s = await screen();
  assert.ok(s.often.includes(priced(0).id));
  assert.ok(s.tables.includes('Masa 7'));
});

test('a change after sending: at once while nobody took it in, then only asked for', async () => {
  const o = ok(await order({ place: 'Masa 8' }, [{ item_id: priced(0).id, qty: 200 }, { item_id: priced(1).id, qty: 100 }]));
  const [a, c] = o.lines;
  const ask = (changes, who = ali) => who.post(`/orders/${o.uid}/request`, { changes });
  const open = async () => (await bills()).find((x) => x.place === 'Masa 8');
  const live = (b) => b.lines.filter((l) => l.state !== 'void');
  no(await ask([{ line: a.uid, qty: 100 }], veli), 404);
  no(await ask([{ line: a.uid, qty: 200 }]), 400);
  assert.equal(ok(await ask([{ line: a.uid, qty: 100, note: 'acısız' }])).applied, true);
  let b = await open();
  assert.deepEqual(live(b).map((l) => [l.qty, l.note]), [[100, 'acısız'], [100, '']]);
  assert.equal(b.lines.length, 3, 'what was taken off stays in the report');
  // The kitchen has it: reception is asked, and nothing changes until the answer.
  ok(await anna.post('/pos/checks', { ...b, lines: b.lines.map((l) => ({ ...l, sent: 1, sent_qty: l.state === 'void' ? 0 : l.qty })) }));
  ok(await anna.post('/orders/seen', { uid: o.uid }));
  assert.equal(ok(await ask([{ line: c.uid, qty: 0 }])).applied, false);
  assert.equal(live(await open()).length, 2);
  let [r] = (await desk()).requests;
  assert.deepEqual([r.place, r.qty, r.was_qty, r.sent], ['Masa 8', 0, 100, 1]);
  no(await ali.post(`/orders/requests/${r.id}`, { accept: true }), 403);
  ok(await anna.post(`/orders/requests/${r.id}`, { accept: false }));
  assert.equal(live(await open()).length, 2);
  assert.equal((await screen()).mine.find((x) => x.uid === o.uid).requests.at(-1).result, 'no');
  // Asked twice: only the newer one waits. Accepted: off the bill, and the kitchen still has to hear of it.
  ok(await ask([{ line: c.uid, qty: 300 }]));
  ok(await ask([{ line: c.uid, qty: 0 }]));
  assert.equal((await desk()).requests.length, 1);
  [r] = (await desk()).requests;
  ok(await anna.post(`/orders/requests/${r.id}`, { accept: true }));
  no(await anna.post(`/orders/requests/${r.id}`, { accept: true }), 409, 'request_done');
  b = await open();
  assert.equal(b.lines.find((l) => l.uid === c.uid).state, 'void');
  assert.equal(b.lines.find((l) => l.uid === c.uid).sent_qty, 100);
  // Made another way: the printed line is called off and a new one stands.
  ok(await ask([{ line: a.uid, qty: 100, note: 'acılı' }]));
  ok(await anna.post(`/orders/requests/${(await desk()).requests[0].id}`, { accept: true }));
  b = await open();
  assert.deepEqual(live(b).map((l) => [l.qty, l.note, l.sent_qty]), [[100, 'acılı', 0]]);
  assert.equal(b.total, priced(0).price);
  // The new line belongs to the same order; the last one off leaves the bill open: a printed slip is to be called off.
  const line = (await screen()).mine.find((x) => x.uid === o.uid).lines.find((l) => l.state !== 'void');
  ok(await ask([{ line: line.uid, qty: 0 }]));
  ok(await anna.post(`/orders/requests/${(await desk()).requests[0].id}`, { accept: true }));
  assert.equal(live(await open()).length, 0);
});

test('the bill is asked for, printed, and asked anew after another order', async () => {
  ok(await order({ place: 'Masa 9' }, [{ item_id: priced(0).id, qty: 100 }]));
  const b = (await bills()).find((x) => x.place === 'Masa 9');
  const state = async () => (await screen(veli)).open.find((x) => x.uid === b.uid).bill_state;
  no(await hk.post('/orders/bill', { check_uid: b.uid }), 403);
  ok(await ali.post('/orders/bill', { check_uid: b.uid }));
  assert.equal(await state(), 'asked');
  assert.deepEqual((await desk()).bills.map((x) => [x.place, x.total]), [['Masa 9', b.total]]);
  no(await ali.post('/orders/bill', { check_uid: b.uid, given: true }), 403);
  ok(await anna.post('/orders/bill', { check_uid: b.uid, given: true }));
  assert.equal(await state(), 'given');
  assert.equal((await desk()).bills.length, 0);
  ok(await order({ check_uid: b.uid }, [{ item_id: priced(1).id, qty: 100 }]));
  assert.equal(await state(), '');
});

test('refused with the reason: guest gone, bill closed, product off the menu, a price missing', async () => {
  no(await order({}, [{ item_id: priced(0).id, qty: 100 }]), 400);
  no(await order({ place: 'M' }, []), 400);
  ok(await boss.put(`/pos/menu/items/${priced(2).id}`, { active: false }));
  no(await order({ place: 'M' }, [{ item_id: priced(2).id, qty: 100 }]), 409, 'item_gone');
  const b = (await bills()).find((x) => x.stay_id === stay.id);
  ok(await anna.post('/pos/checks', { ...b, close: { total: b.total, cash: b.total } }));
  no(await order({ check_uid: b.uid }, [{ item_id: priced(0).id, qty: 100 }]), 409, 'check_closed');
  ok(await anna.post(`/stays/${stay.id}/checkout`, { force: true }));
  no(await order({ stay_id: stay.id }, [{ item_id: priced(0).id, qty: 100 }]), 409, 'guest_left');
});
