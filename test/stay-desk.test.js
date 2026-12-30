// Reception's everyday changes to a 12-hour stay: paying at check-out, moving to another room, putting the
// guest's details right and adding their ID later.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3987;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-desk-'));
const base = `http://127.0.0.1:${PORT}/api`;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString('base64');
let server; let boss; let anna; let money; let rooms;

async function call(cookie, method, url, body) {
  const r = await fetch(base + url, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) } });
  return { status: r.status, data: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
async function login(username) {
  const { cookie } = await call(null, 'POST', '/auth/login', { username, password: 'staff-pass-1' });
  return { get: (u) => call(cookie, 'GET', u), post: (u, b = {}) => call(cookie, 'POST', u, b), put: (u, b) => call(cookie, 'PUT', u, b) };
}
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const pad = (n) => String(n).padStart(2, '0');
const day = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
const stay = async (i, name, extra = {}) => ok(await anna.post('/stays', { room_id: rooms[i].id, guest_name: name, price: 3000, ...extra }));
const hk = async (i) => (await boss.get('/rooms')).data.find((r) => r.id === rooms[i].id).housekeeping;
const details = async (id, who = anna) => ok(await who.get(`/stays/${id}`));
const addPhoto = async (s) => ok(await anna.post(`/guests/${s.guest_id}/files`, { name: 'v.jpg', data: JPEG, stay_id: s.id }));

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'd.db'), INITIAL_USERS: 'boss', INITIAL_PASSWORD: 'staff-pass-1' } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
  boss = await login('boss');
  const groups = (await boss.get('/groups')).data;
  for (const [username, group] of [['anna', 'Resepşn'], ['money', 'Mühasib']]) {
    ok(await boss.post('/users', { username, password: 'staff-pass-1', group_id: groups.find((g) => g.name === group).id }));
  }
  anna = await login('anna'); money = await login('money');
  rooms = (await boss.get('/rooms')).data;
  ok(await anna.post('/shift/open', { opening_cash: 0 }));
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a guest who pays at check-out owes until then; the money lands on the shift with the check-out', async () => {
  const s = await stay(0, 'Sonra Ödəyən');
  assert.equal(s.due, 3000);
  ok(await anna.post(`/stays/${s.id}/checkout`, { cash: 1000, pos: 2000 }));
  const d = await details(s.id);
  assert.equal(d.status, 'out');
  assert.equal(d.due, 0);
  assert.deepEqual(d.transactions.map((t) => [t.method, t.amount]), [['cash', 1000], ['card', 2000]]);
  const row = ok(await anna.get('/shift/current')).stays.find((x) => x.id === s.id);
  assert.equal(row.total, 3000);

  const debt = await stay(1, 'Borclu');
  ok(await anna.post(`/stays/${debt.id}/checkout`));
  assert.equal((await details(debt.id)).due, 3000, 'leaving with a debt is still possible');
});

test('moving to another room: price, cleaning, bookings and the history', async () => {
  const s = await stay(2, 'Köçən Qonaq', { cash: 3000 });
  const other = await stay(3, 'Qonşu');
  assert.equal((await anna.post(`/stays/${s.id}/move`, { room_id: rooms[3].id })).status, 409, 'taken');
  assert.equal((await anna.post(`/stays/${s.id}/move`, { room_id: rooms[2].id })).status, 400, 'the same room');
  ok(await boss.post(`/rooms/${rooms[4].id}/housekeeping`, { status: 'dirty' }));
  assert.equal((await anna.post(`/stays/${s.id}/move`, { room_id: rooms[4].id })).data.code, 'room_dirty');
  ok(await boss.post('/reservations', { room_id: rooms[5].id, guest_name: 'Bronlu', check_in: day(0), check_out: day(2) }));
  assert.equal((await anna.post(`/stays/${s.id}/move`, { room_id: rooms[5].id })).data.code, 'room_reserved');
  ok(await anna.post('/shift/restaurant', { amount: 500, method: 'cash', stay_id: s.id }));

  const m = ok(await anna.post(`/stays/${s.id}/move`, { room_id: rooms[6].id, price: 6000 }));
  assert.equal(m.room_number, rooms[6].number);
  assert.equal(m.due_at, s.due_at, 'the time does not start again');
  assert.equal(await hk(2), 'dirty', 'the room they left needs cleaning');
  const d = await details(s.id);
  assert.equal(d.due, 3000, 'the dearer room is owed');
  assert.deepEqual(d.changes.map((c) => [c.field, c.old_value, c.new_value]),
    [['room', rooms[2].number, rooms[6].number], ['price', '3000', '6000']]);
  assert.equal(d.transactions.find((t) => t.category === 'Restoran').plain, true, 'an order without a text stays so after the move');
  ok(await anna.post('/stays', { room_id: rooms[2].id, guest_name: 'Yeni', force: true }));

  ok(await anna.post(`/stays/${other.id}/move`, { room_id: rooms[7].id, unused: true }));
  assert.equal(await hk(3), 'clean', 'a room picked by mistake was never used');
  ok(await anna.post(`/stays/${other.id}/checkout`));
  assert.equal((await anna.post(`/stays/${other.id}/move`, { room_id: rooms[3].id })).status, 400, 'already left');
});

test('reception sees who the guest is and adds the ID later; the accountant sees only the money', async () => {
  const s = await stay(8, 'Vəsiqəsi Sonra', { phone: '0507778899' });
  assert.deepEqual((await details(s.id)).guest.files, []);
  await addPhoto(s);
  ok(await anna.put(`/stays/${s.id}`, { id_document: 'AA1234567' }));
  const d = await details(s.id);
  assert.equal(d.guest.id_document, 'AA1234567');
  assert.equal(d.guest.files.length, 1);
  assert.equal(d.changes[0].field, 'id_document');
  assert.equal((await details(s.id, money)).guest, null);
});

test('a corrected name or number keeps the guest, their document and photos', async () => {
  const s = await stay(9, 'Elvin Baxsheliyev');
  await addPhoto(s);
  const fixed = ok(await anna.put(`/stays/${s.id}`, { guest_name: 'Elvin Baxşəliyev', phone: '0551112233', id_document: 'AZE555666' }));
  assert.equal(fixed.guest_id, s.guest_id, 'not a second guest');
  const g = (await details(s.id)).guest;
  assert.deepEqual([g.name, g.phone, g.files.length], ['Elvin Baxşəliyev', '0551112233', 1]);
  ok(await anna.post(`/stays/${s.id}/checkout`));

  // They come again with a new number: still them. Old details on the form do not undo the new ones.
  const again = await stay(10, 'Elvin Baxşəliyev', { phone: '0551112233' });
  assert.equal(again.guest_id, s.guest_id);
  assert.equal(ok(await anna.put(`/stays/${again.id}`, { phone: '0559998877' })).guest_id, s.guest_id);
  ok(await anna.put(`/stays/${s.id}`, { notes: 'köhnə qalma' }));
  assert.equal((await details(again.id)).guest.phone, '0559998877');

  // A different person under that stay: a new guest, and the photo taken for this stay goes with it.
  await addPhoto(again);
  const swapped = ok(await anna.put(`/stays/${again.id}`, { guest_name: 'Tamam Başqası', phone: '0701234567', id_document: '' }));
  assert.notEqual(swapped.guest_id, s.guest_id);
  assert.equal((await details(again.id)).guest.files.length, 1);
  assert.equal((await details(s.id)).guest.name, 'Elvin Baxşəliyev', 'the first guest is untouched');
  assert.equal((await details(s.id)).guest.id_document, 'AZE555666');
});

test('typing the document of a blacklisted guest stops reception', async () => {
  const bad = await stay(11, 'Qara Siyahı', { phone: '0500000001' });
  ok(await anna.put(`/stays/${bad.id}`, { id_document: 'BAD777888' }));
  ok(await boss.put(`/guests/${bad.guest_id}`, { blacklisted: true, blacklist_reason: 'dava' }));
  const s = await stay(12, 'Başqa Ad');
  assert.equal((await anna.put(`/stays/${s.id}`, { id_document: 'bad 777 888' })).data.code, 'blacklisted');
  assert.equal((await details(s.id)).guest.id_document, '', 'nothing was saved');
});

test('a guest checked in from a reservation is among the guests in rooms now', async () => {
  const r = ok(await anna.post('/reservations', { guest_name: 'Yusif', room_id: rooms[20].id, check_in: day(0), check_out: day(1), rate: 3000 }));
  const listed = async () => ok(await anna.get('/shift/current')).in_house_booked.find((g) => g.id === r.id);
  assert.equal(await listed(), undefined, 'not before the guest arrives');
  ok(await anna.post(`/reservations/${r.id}/checkin`));
  const g = await listed();
  assert.equal(g.room_number, rooms[20].number);
  assert.equal(g.due, 3000);
  assert.ok(g.due_at.startsWith(day(1)));
  assert.equal(g.id_document, undefined, 'only what the card shows');
  ok(await anna.post(`/reservations/${r.id}/checkout`, { payment: { amount: 3000, method: 'cash' }, force: true }));
  assert.equal(await listed(), undefined, 'gone after check-out');
});

test('a guest whose time is up but who has not left keeps the room', async () => {
  const s = await stay(21, 'Gecikən', { started_at: `${day(-2)} 10:00` });
  const free = async (a, b) => ok(await anna.get(`/availability?check_in=${a}&check_out=${b}`)).find((r) => r.id === rooms[21].id).available;
  const book = (a, b) => anna.post('/reservations', { guest_name: 'Yeni', room_id: rooms[21].id, check_in: a, check_out: b, rate: 3000 });
  assert.equal(await free(day(0), day(1)), false);
  assert.equal((await book(day(0), day(1))).status, 409);
  assert.equal(await free(day(1), day(2)), true, 'tomorrow can be booked');
  ok(await anna.post(`/stays/${s.id}/checkout`));
  assert.equal(await free(day(0), day(1)), true);
});

test('a restaurant order left for check-out: a debt until then, restaurant money when it is paid', async () => {
  const s = await stay(rooms.length - 1, 'Yeməkli Qonaq');
  const sum = async () => ok(await boss.get('/shift/current')).summary;
  const start = await sum();
  const order = (body) => anna.post('/shift/restaurant', { amount: 1200, stay_id: s.id, on_account: true, ...body });
  const tea = ok(await order({ description: '2 çay' }));
  assert.deepEqual([tea.type, tea.method], ['charge', '']);
  ok(await anna.post('/shift/restaurant', { amount: 300, stay_id: s.id })); // paid at once, as before
  assert.equal((await order({ stay_id: null })).status, 400, 'somebody has to owe it');

  let d = await details(s.id);
  assert.deepEqual([d.due, d.res_due, d.restaurant, d.restaurant_paid], [4200, 1200, 1500, 300]);
  let now = await sum();
  assert.equal(now.restaurant - start.restaurant, 300, 'no money until it is paid');
  let row = ok(await anna.get('/shift/current')).stays.find((x) => x.id === s.id);
  assert.deepEqual([row.total, row.due, row.res_due, row.orders.map((o) => o.on_account)], [300, 4200, 1200, [true, false]]);
  assert.equal(ok(await anna.get('/shift/current')).in_house.find((x) => x.id === s.id).due, 4200);
  assert.equal(ok(await anna.get('/shift/current')).reservation_money.filter((t) => t.stay_id).length, 0);

  // Part of the money goes to the room first; the rest at check-out is split by itself.
  ok(await anna.post(`/stays/${s.id}/pay`, { cash: 1000 }));
  d = await details(s.id);
  assert.deepEqual([d.room_paid, d.due, d.res_due], [1000, 3200, 1200]);
  ok(await anna.post(`/stays/${s.id}/checkout`, { cash: 2500, pos: 700 }));
  d = await details(s.id);
  assert.deepEqual([d.due, d.res_due, d.room_paid, d.restaurant, d.restaurant_paid], [0, 0, 3000, 1500, 1500]);
  assert.deepEqual(d.transactions.filter((t) => t.settles).map((t) => [t.category, t.method, t.amount]), [['Restoran', 'cash', 500], ['Restoran', 'card', 700]]);
  now = await sum();
  assert.deepEqual([now.room - start.room, now.restaurant - start.restaurant, now.income - start.income], [3000, 1500, 4500]);
  row = ok(await anna.get('/shift/current')).stays.find((x) => x.id === s.id);
  assert.deepEqual([row.total, row.res_cash, row.res_pos, row.orders.length], [4500, 800, 700, 2]);
  assert.equal((await order({})).status, 400, 'the guest has left');

  // Counted once in the report, and the guest's page counts orders, not payments of them.
  const r = ok(await boss.get(`/reports/summary?from=${day(0)}&to=${day(0)}`));
  assert.equal(r.revenue.byCategory.Restoran, now.restaurant);
  const past = ok(await boss.get(`/guests/${s.guest_id}`)).stays[0];
  assert.deepEqual([past.orders, past.orders_sum, past.paid], [2, 1500, 4500]);

  // A paid order can't be removed before its payment; taking the payment back brings the debt back.
  assert.equal((await anna.post(`/transactions/${tea.id}/void`)).status, 400);
  for (const t of d.transactions.filter((x) => x.settles)) ok(await anna.post(`/transactions/${t.id}/void`));
  assert.equal((await details(s.id)).due, 1200);
  ok(await anna.post(`/transactions/${tea.id}/void`));
  assert.equal((await details(s.id)).due, 0);
});
