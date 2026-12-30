// The restaurant's sales screen: menu, open bills, closing them with money or on the room, corrections and the report.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { billTotal, billText, parseList, parseMenu } from '../public/js/posMath.js';
import { escpos, toBits, guessPrinter, LAN_IP } from '../public/js/printer.js';

const PORT = 3984;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-pos-'));
const base = `http://127.0.0.1:${PORT}/api`;
let server; let boss; let anna; let hk; let rooms; let menu;

async function call(cookie, method, url, body, headers = {}) {
  const r = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...headers } });
  return { status: r.status, data: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
async function login(username) {
  const { cookie } = await call(null, 'POST', '/auth/login', { username, password: 'staff-pass-1' });
  return { get: (u) => call(cookie, 'GET', u), post: (u, b = {}, h) => call(cookie, 'POST', u, b, h), put: (u, b) => call(cookie, 'PUT', u, b), del: (u) => call(cookie, 'DELETE', u) };
}
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const id = () => crypto.randomBytes(16).toString('hex');
const pad = (n) => String(n).padStart(2, '0');
const stamp = (ms = 0) => { const x = new Date(Date.now() + ms); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ${pad(x.getHours())}:${pad(x.getMinutes())}`; };
const day = (n = 0) => stamp(n * 864e5).slice(0, 10);
const product = (name) => menu.items.find((i) => i.name === name);
const line = (name, qty = 100, extra = {}) => ({ uid: id(), item_id: product(name).id, price: product(name).price, qty, state: 'ok', ...extra });
const send = (body, who = anna, h) => who.post('/pos/checks', { rev: 0, uid: id(), persons: 1, ...body }, h);
const again = (c, more, who = anna) => who.post('/pos/checks', { ...c, ...more });
const summary = async () => ok(await boss.get('/shift/current')).summary;
const stay = async (i, name, extra) => ok(await anna.post('/stays', { room_id: rooms[i].id, guest_name: name, price: 3000, ...extra }));

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'd.db'), INITIAL_USERS: 'boss', INITIAL_PASSWORD: 'staff-pass-1' } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  boss = await login('boss');
  const groups = (await boss.get('/groups')).data;
  for (const [username, group] of [['anna', 'Resepşn'], ['hk', 'Təmizlik xidməti']]) {
    ok(await boss.post('/users', { username, password: 'staff-pass-1', group_id: groups.find((g) => g.name === group).id }));
  }
  anna = await login('anna'); hk = await login('hk');
  rooms = (await boss.get('/rooms')).data;
  menu = ok(await boss.post('/pos/menu/sample'));
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the arithmetic: parts of a portion, treats, percent and sum discounts', () => {
  const lines = [{ name: 'Kabab', price: 650, qty: 150, state: 'ok' }, { name: 'Çay', price: 100, qty: 100, state: 'ok' }, { name: 'Su', price: 100, qty: 200, state: 'treat' }];
  assert.deepEqual(billTotal({ lines, discount_pct: 10 }), { gross: 1075, discount: 108, total: 967 });
  assert.deepEqual(billTotal({ lines, discount_sum: 5000 }), { gross: 1075, discount: 1075, total: 0 });
  assert.equal(billText(lines), '1,5 × Kabab, Çay');
});

test('a pasted menu: spaces, Excel columns, semicolons, the currency; a line without a price is refused', () => {
  assert.deepEqual(parseList('Omlet 5\r\nPendir\t3,50\n\nSu 0,5 l 1\nTikə kabab; 9.5 ₼\nÇay - 1 AZN\n'), [['Omlet', 500], ['Pendir', 350], ['Su 0,5 l', 100], ['Tikə kabab', 950], ['Çay', 100]]
    .map(([name, price]) => ({ name, price })));
  assert.throws(() => parseList('Omlet 5\nKabab'), /2-ci sətir/);
  assert.deepEqual(parseMenu('\uFEFFSu 1\r\n# Kabablar\r\nLülə\t10,00\r\n\r\n# Boş\r\n# İçkilər\r\nAraq (yerli) 0,5\t18,00\r\n', 'Sular'), [
    { name: 'Sular', items: [{ name: 'Su', price: 100 }] }, { name: 'Kabablar', items: [{ name: 'Lülə', price: 1000 }] }, { name: 'İçkilər', items: [{ name: 'Araq (yerli) 0,5', price: 1800 }] }]);
  assert.throws(() => parseMenu('# Kabablar\nLülə', 'Sular'), /Kabablar: 1-ci sətir/);
});

test('the receipt as the printer takes it: strips of dots, then the cut; the helper only answers this site', async () => {
  const white = [255, 255, 255, 255]; const black = [0, 0, 0, 255];
  assert.deepEqual([...toBits(Uint8ClampedArray.from([...black, ...white, ...white, ...white, ...white, ...white, ...white, ...black].concat(...Array(8).fill(white))), 8)], [0x81, 0]);
  const job = escpos(new Uint8Array(300).fill(7), 2); // 150 rows: 128 + 22
  assert.deepEqual([...job.subarray(0, 10)], [0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 2, 0, 128, 0]);
  assert.deepEqual([...job.subarray(10 + 256, 10 + 256 + 8)], [0x1d, 0x76, 0x30, 0, 2, 0, 22, 0]);
  assert.deepEqual([...job.subarray(-4)], [0x1d, 0x56, 0x42, 0]);
  const helper = fs.readFileSync(new URL('../public/printer/nrs-cap.txt', import.meta.url), 'latin1');
  assert.match(helper, /^<# :/); assert.equal(helper.split('__ORIGIN__').length, 2);
  assert.match(helper, /\.Run\(.*-Hidden.*, 0, \$false\)/, 'no window is left open'); assert.doesNotMatch(helper.replace(/^#.*$/gm, ''), /WindowStyle Hidden/);
  assert.ok(/^[\x00-\x7f]*$/.test(helper));
  const code = helper.split('\n').filter((l) => !l.startsWith('#')).join('\n');
  assert.doesNotMatch(code, /PSCommandPath|ConvertTo-Json|CimInstance|CopyTo|new \w+ \{/, 'Windows 7 has PowerShell 2');
});

test('the kitchen\'s and the bar\'s printers are known by their names, never guessed between two', () => {
  const names = ['KASSA', 'METBEX', 'BAR', 'Microsoft Print to PDF'];
  assert.deepEqual(['receipt', 'kitchen', 'bar'].map((k) => guessPrinter(k, names)), ['KASSA', 'METBEX', 'BAR']);
  assert.equal(guessPrinter('kitchen', ['KASSA', 'Mətbəx (köhnə)', 'METBEX']), '');
  assert.equal(guessPrinter('kitchen', ['KASSA']), '');
  for (const ip of ['192.168.1.50', '10.0.0.9', '172.20.1.2']) assert.match(ip, LAN_IP);
  for (const ip of ['8.8.8.8', '192.168.1', '192.168.1.300', '172.40.1.1', '127.0.0.1', 'METBEX']) assert.doesNotMatch(ip, LAN_IP);
});

test('the menu: the twelve groups are there; managers change it, reception only reads', async () => {
  assert.equal(menu.categories.length, 12);
  assert.equal((await anna.post('/pos/menu/items', { category_id: menu.categories[0].id, name: 'X', price: 100 })).status, 403);
  assert.equal((await hk.get('/pos/menu')).status, 403);
  assert.equal(ok(await anna.get('/pos/menu')).items.length, menu.items.length);
  const cat = ok(await boss.post('/pos/menu/categories', { name: 'Desert' })).categories.at(-1);
  const r = ok(await boss.post('/pos/menu/bulk', { category_id: cat.id, items: [{ name: 'Paxlava', price: 300 }, { name: 'Şəkərbura', price: 200 }] }));
  assert.equal(r.added, 2);
  const r2 = ok(await boss.post('/pos/menu/bulk', { category_id: cat.id, items: [{ name: 'Paxlava', price: 350 }, { name: 'Şəkərbura', price: 200 }] }));
  assert.deepEqual([r2.added, r2.changed], [0, 1]);
  const mine = (m) => m.items.filter((i) => i.category_id === cat.id);
  assert.deepEqual(mine(ok(await boss.post('/pos/menu/up', { kind: 'item', id: mine(r2)[1].id }))).map((i) => i.name), ['Şəkərbura', 'Paxlava']);
  assert.equal(ok(await boss.post('/pos/menu/up', { kind: 'category', id: cat.id })).categories.at(-2).name, 'Desert');
  assert.equal((await boss.del(`/pos/menu/categories/${cat.id}`)).status, 400, 'not empty');
  for (const i of mine(r2)) ok(await boss.del(`/pos/menu/items/${i.id}`));
  ok(await boss.del(`/pos/menu/categories/${cat.id}`));
  menu = ok(await boss.post('/pos/menu/items', { category_id: menu.categories[8].id, name: 'Mətbəx xüsusi', price: 0, open_price: true }));
});

test('no shift, no money; an order can still be opened, and it is closed once the shift is open', async () => {
  const c = ok(await send({ place: 'Masa 1', lines: [line('Lülə kabab', 150)] }));
  assert.equal(c.total, 900);
  assert.equal((await again(c, { close: { total: 900, cash: 900 } })).data.code, 'no_shift');
  ok(await anna.post('/shift/open', { opening_cash: 0 }));
  const done = ok(await again(c, { close: { total: 900, cash: 400, pos: 500 } }));
  assert.deepEqual([done.status, done.paid.cash, done.paid.card], ['closed', 400, 500]);
  const s = await summary();
  assert.deepEqual([s.restaurant, s.restaurant_by.cash, s.restaurant_by.card], [900, 400, 500]);
  const row = ok(await anna.get('/shift/current')).restaurant[0];
  assert.equal(row.description, 'Masa 1 · 1,5 × Lülə kabab');
  assert.equal((await anna.post(`/transactions/${row.id}/void`)).data.code, 'pos_check', 'only through its bill');
  assert.equal((await again(done, { close: null })).data.code, 'check_closed');
});

test('money must match the bill', async () => {
  const c = ok(await send({ lines: [line('Plov')] }));
  assert.equal((await again(c, { close: { total: 800, cash: 800 } })).data.code, 'check_changed');
  assert.equal((await again(c, { close: { total: 900, cash: 800 } })).status, 400);
  assert.equal((await again(c, { close: { total: 900, cash: 1000 } })).status, 400);
  assert.equal((await again(c, { close: { total: 900, to_room: true } })).status, 400, 'no room to write it on');
  ok(await again(c, { cancel: 'səhv masa' }));
});

test('on the room: the guest owes it, cannot leave with an open bill, and pays at check-out', async () => {
  const s = await stay(0, 'Restoran Qonağı', { cash: 3000 });
  const c = ok(await send({ stay_id: s.id, lines: [line('Tikə kabab'), line('Çay (stəkan)', 200)] }));
  assert.equal(c.room_number, rooms[0].number);
  assert.equal((await anna.post(`/stays/${s.id}/checkout`)).data.code, 'open_check');
  const before = await summary();
  const done = ok(await again(c, { close: { total: 1100, cash: 100, to_room: true } }));
  assert.deepEqual([done.paid.cash, done.paid.room], [100, 1000]);
  const d = ok(await anna.get(`/stays/${s.id}`));
  assert.deepEqual([d.due, d.res_due, d.restaurant], [1000, 1000, 1100]);
  assert.equal((await summary()).restaurant - before.restaurant, 100);
  ok(await anna.post(`/stays/${s.id}/checkout`, { pos: 1000 }));
  assert.equal((await summary()).restaurant - before.restaurant, 1100);
  assert.equal((await anna.post(`/pos/checks/${c.uid}/reopen`)).status, 400, 'already paid by the guest');
});

test('a guest with a reservation: the bill goes on their account', async () => {
  const r = ok(await boss.post('/reservations', { room_id: rooms[1].id, guest_name: 'Bronlu', check_in: day(), check_out: day(1), rate: 5000 }));
  ok(await boss.post(`/reservations/${r.id}/checkin`, {}));
  const due = ok(await boss.get(`/reservations/${r.id}`)).due;
  const c = ok(await send({ reservation_id: r.id, lines: [line('Plov', 200)] }));
  assert.equal((await boss.post(`/reservations/${r.id}/checkout`, {})).data.code, 'open_check');
  ok(await again(c, { close: { total: 1800, to_room: true } }));
  assert.equal(ok(await boss.get(`/reservations/${r.id}`)).due, due + 1800);
  const o = ok(await anna.post(`/pos/checks/${c.uid}/reopen`));
  assert.equal(ok(await boss.get(`/reservations/${r.id}`)).due, due);
  ok(await again(o, { cancel: 'sınaq' }));
});

test('two computers cannot overwrite each other, and what was saved leaves a trace', async () => {
  const c = ok(await send({ place: 'Masa 2', lines: [line('Plov', 300), line('Zeytun'), line('Çərəz')] }));
  const c2 = ok(await again(c, { note: 'tələsir' }));
  assert.equal((await again(c, { note: 'köhnə' })).data.code, 'check_changed');
  const [plov, zeytun, cerez] = c2.lines;
  assert.equal((await again(c2, { lines: [plov, { ...zeytun, state: 'void' }, cerez] })).status, 400, 'why?');
  const c3 = ok(await again(c2, { lines: [{ ...plov, qty: 100 }, { ...zeytun, state: 'void', reason: 'qonaq imtina etdi' }] }));
  assert.equal(c3.total, 900);
  assert.deepEqual(c3.lines.filter((l) => l.state === 'void').map((l) => [l.name, l.qty, l.reason]).sort(),
    [['Plov', 200, 'miqdar azaldıldı'], ['Zeytun', 100, 'qonaq imtina etdi'], ['Çərəz', 100, 'silindi']].sort());
  const back = ok(await again(c3, { lines: c3.lines.map((l) => ({ ...l, state: 'ok' })) }));
  assert.equal(back.total, 900, 'a removed line does not come back');
  ok(await again(back, { close: { total: 900, unpaid: true, reason: 'işçi yeməyi' } }));
});

test('prices: the menu decides, a manager may change one, open-price products are typed', async () => {
  const cheap = line('Plov', 100, { price: 100 });
  assert.equal((await send({ lines: [cheap] })).data.code, 'price');
  const c = ok(await send({ lines: [cheap, line('Mətbəx xüsusi', 100, { price: 1234 })] }, boss));
  assert.equal(c.total, 1334);
  ok(await again(c, { close: { total: 1334, transfer: 1334 } }));
});

test('a bill can be split and a closed one opened again', async () => {
  const c = ok(await send({ place: 'Masa 3', lines: [line('Plov', 200), line('Çay (stəkan)')] }));
  assert.equal((await anna.post(`/pos/checks/${c.uid}/split`, { rev: c.rev, new_uid: id(), lines: c.lines.map(({ uid, qty }) => ({ uid, qty })) })).status, 400);
  const { from, to } = ok(await anna.post(`/pos/checks/${c.uid}/split`, { rev: c.rev, new_uid: id(), lines: [{ uid: c.lines[0].uid, qty: 100 }, { uid: c.lines[1].uid, qty: 100 }] }));
  assert.deepEqual([from.total, to.total, to.place], [900, 1000, 'Masa 3']);
  const before = (await summary()).restaurant;
  const done = ok(await again(to, { close: { total: 1000, cash: 1000 } }));
  assert.equal((await summary()).restaurant, before + 1000);
  const open = ok(await anna.post(`/pos/checks/${done.uid}/reopen`));
  assert.equal(open.status, 'open');
  assert.equal((await summary()).restaurant, before);
  ok(await again(open, { discount_pct: 50, close: { total: 500, cash: 500 } }));
  ok(await again(from, { lines: from.lines.map((l) => ({ ...l, state: 'treat', reason: 'ad günü' })), close: { total: 0 } }));
});

test('written without internet: arrives with its time, twice is once, the price of that moment stays', async () => {
  ok(await boss.put(`/pos/menu/items/${product('Su 0,5 l').id}`, { price: 150 }));
  const body = { uid: id(), rev: 0, place: 'Masa 9', lines: [line('Su 0,5 l')], close: { total: 100, cash: 100 } };
  const h = { 'X-Happened-At': stamp(), 'Idempotency-Key': id() };
  const a = ok(await anna.post('/pos/checks', body, h));
  assert.equal(ok(await anna.post('/pos/checks', body, h)).id, a.id);
  assert.equal(a.total, 100);
  assert.equal((await anna.post('/pos/checks', { ...body, uid: id() }, { 'X-Happened-At': stamp(-3 * 3600e3) })).data.code, 'old_shift');
});

test('the report agrees with the shift and shows treats, removals, discounts and the house bills', async () => {
  assert.equal((await anna.get(`/pos/report?from=${day()}&to=${day()}`)).status, 403);
  const r = ok(await boss.get(`/pos/report?from=${day()}&to=${day()}`));
  assert.equal(r.total, (await summary()).restaurant);
  assert.equal(r.gross - r.discount, r.total);
  assert.equal(r.items.reduce((a, x) => a + x.sum, 0), r.gross);
  assert.deepEqual(r.unpaid.map((x) => [x.reason, x.sum]), [['işçi yeməyi', 900]]);
  assert.equal(r.discounts[0].sum, 500);
  assert.ok(r.lines.some((l) => l.state === 'treat' && l.reason === 'ad günü'));
  assert.ok(r.lines.some((l) => l.menu_price === 900 && l.price === 100), 'a changed price is listed');
  const rep = ok(await boss.get(`/reports/summary?from=${day()}&to=${day()}`));
  assert.equal(rep.revenue.byCategory.Restoran, r.total);
});

test('voiding a stay takes its restaurant bills along', async () => {
  const s = await stay(2, 'Səhv Giriş');
  const c = ok(await send({ stay_id: s.id, lines: [line('Plov')] }));
  ok(await anna.post(`/stays/${s.id}/void`));
  assert.ok(!ok(await anna.get('/pos/checks')).open.some((x) => x.uid === c.uid));
});

test('where the orders of a category are printed: as in the old POS first, changed by finance', async () => {
  const at = (m, name) => m.categories.find((c) => c.name === name);
  const m = ok(await anna.get('/pos/menu'));
  assert.deepEqual(['Kabablar', 'Məzələr', 'Sular və çay', 'Spirtli içkilər', 'Marojna'].map((n) => at(m, n).station), ['kitchen', 'kitchen', 'bar', 'bar', '']);
  const c = at(m, 'Məzələr');
  assert.equal((await anna.put(`/pos/menu/categories/${c.id}`, { name: c.name, station: 'bar' })).status, 403);
  assert.equal((await boss.put(`/pos/menu/categories/${c.id}`, { name: c.name, station: 'x' })).status, 400);
  assert.equal(at(ok(await boss.put(`/pos/menu/categories/${c.id}`, { name: c.name, station: 'bar' })), 'Məzələr').station, 'bar');
  assert.equal(at(ok(await boss.put(`/pos/menu/categories/${c.id}`, { name: c.name })), 'Məzələr').station, 'bar', 'not sent: as it was');
});

test('a product may go elsewhere than its category: cigarettes among the snacks', async () => {
  const find = (m) => m.items.find((i) => i.name === 'Siqaret sınaq');
  const m = ok(await anna.get('/pos/menu'));
  const c = m.categories.find((x) => x.name === 'Kabablar');
  const i = find(ok(await boss.post('/pos/menu/items', { category_id: c.id, name: 'Siqaret sınaq', price: 700 })));
  assert.equal(i.station, null, 'with its category until said otherwise');
  const url = `/pos/menu/items/${i.id}`;
  assert.equal((await anna.put(url, { station: 'bar' })).status, 403);
  assert.equal((await boss.put(url, { station: 'x' })).status, 400);
  assert.equal(find(ok(await boss.put(url, { station: 'bar' }))).station, 'bar');
  assert.equal(find(ok(await boss.put(url, { price: 800 }))).station, 'bar', 'not sent: as it was');
  assert.equal(find(ok(await boss.put(url, { station: '' }))).station, '');
  assert.equal(find(ok(await boss.put(url, { station: null }))).station, null);
  ok(await boss.del(url));
});

test('a menu from before that: cigarettes, crisps, peas and lemon go to the bar once, the cook keeps the rest', () => {
  const file = path.join(dir, 'menu.db');
  const run = (code) => JSON.parse(execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', `const { db } = await import('./src/db.js'); await import('./src/pos.js'); ${code}`],
    { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' }).trim().split('\n').at(-1));
  const names = ['Siqaret', 'Alışqan', 'Sobranie', 'Winston', 'Çipsi', 'Noxud', 'Limon', 'Pendir saçaq', 'Noxud şorbası', 'Tikə'];
  run(`const c = db.prepare("SELECT id FROM menu_categories WHERE name = 'Məzələr'").get().id;
    for (const n of ${JSON.stringify(names)}) db.prepare('INSERT INTO menu_items(category_id, name, price) VALUES (?, ?, 100)').run(c, n);
    db.exec('ALTER TABLE menu_items DROP COLUMN station'); console.log('1');`);
  const list = 'console.log(JSON.stringify(db.prepare("SELECT name FROM menu_items WHERE station = \'bar\' ORDER BY id").all().map((i) => i.name)))';
  assert.deepEqual(run(list), names.slice(0, 7));
  run("db.exec(\"UPDATE menu_items SET station = NULL WHERE name = 'Limon'\"); console.log('1')");
  assert.ok(!run(list).includes('Limon'), 'what the hotel chose afterwards stays');
});

test('the waiter of a bill: chosen from the staff list, kept by a split, handed over with a trace, counted in the report', async () => {
  for (const [name, role] of [['Əli', 'Ofisiant'], ['Vəli', 'baş offisant'], ['Rəna', 'Ofis işçisi']]) ok(await boss.post('/staff', { name, role, daily_wage: 0 }));
  const list = ok(await anna.get('/pos/checks')).waiters;
  assert.deepEqual(list.map((w) => w.name).sort(), ['Vəli', 'Əli'].sort());
  const [ali, vali] = ['Əli', 'Vəli'].map((n) => list.find((w) => w.name === n));
  const c = ok(await send({ place: 'Masa 8', waiter_id: ali.id, lines: [line('Mərci şorbası', 200)] }));
  assert.equal(c.waiter, 'Əli');
  assert.equal((await send({ place: 'Masa 9', waiter_id: 99999, lines: [line('Mərci şorbası')] })).status, 400);
  const { waiter_id, waiter, ...old } = c; // a page from before waiters doesn't send one
  const c2 = ok(await again(old, {}));
  assert.equal(c2.waiter, 'Əli');
  const { from, to } = ok(await anna.post(`/pos/checks/${c.uid}/split`, { rev: c2.rev, new_uid: id(), lines: [{ uid: c2.lines[0].uid, qty: 100 }] }));
  assert.equal(to.waiter, 'Əli');
  const moved = ok(await again(from, { waiter_id: vali.id }));
  assert.equal(moved.waiter, 'Vəli');
  ok(await boss.del(`/staff/${vali.id}`));
  const paid = ok(await again(moved, { close: { total: moved.total, cash: moved.total } }));
  assert.equal(paid.waiter, 'Vəli', 'the name stays when the person is off the list');
  ok(await again(to, { close: { total: to.total, cash: to.total } }));
  const r = ok(await boss.get(`/pos/report?from=${day()}&to=${day()}`));
  assert.deepEqual(r.waiters.filter((w) => w.name).map((w) => [w.name, w.checks, w.sum]).sort(), [['Vəli', 1, 350], ['Əli', 1, 350]].sort());
  assert.equal(r.waiters.reduce((a, w) => a + w.sum, 0), r.total);
  assert.deepEqual(r.moves.map((m) => [m.check_no, m.from, m.to]), [[c.id, 'Əli', 'Vəli']]);
});

// Last: it empties the menu the tests above sell from.
test('a whole menu instead of the old one: categories by name, products not on the list go, bills keep theirs', async () => {
  const before = ok(await boss.get('/pos/checks')).closed.length;
  const parts = [{ name: 'kabablar', items: [{ name: 'Lülə', price: 1000 }, { name: 'Tikə', price: 1000 }] }, { name: 'Yeni bölmə', items: [{ name: 'Lülə', price: 1100 }] }];
  assert.equal((await anna.post('/pos/menu/bulk', { parts, replace: true })).status, 403);
  assert.equal((await boss.post('/pos/menu/bulk', { parts: [...parts, { name: 'Boş', items: [] }], replace: true })).status, 400);
  assert.ok(ok(await boss.get('/pos/menu')).items.length > 3, 'a refused list changes nothing');
  const r = ok(await boss.post('/pos/menu/bulk', { parts, replace: true }));
  assert.deepEqual(r.items.map((i) => [r.categories.find((c) => c.id === i.category_id).name, i.name, i.price]), [['Kabablar', 'Lülə', 1000], ['Kabablar', 'Tikə', 1000], ['Yeni bölmə', 'Lülə', 1100]]);
  assert.ok(r.removed > 0);
  const again = ok(await boss.post('/pos/menu/bulk', { parts, replace: true }));
  assert.deepEqual([again.added, again.changed, again.removed], [0, 0, 0]);
  assert.equal(ok(await boss.get('/pos/checks')).closed.length, before);
});
