// Reading an ID card or passport (public/js/idParse.js). The people and numbers here are made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3985;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-id-'));
process.env.DB_PATH = path.join(dir, 'unit.db');
const { parseMrz, parseFront, combine, checkDigit } = await import('../public/js/idParse.js');
const base = `http://127.0.0.1:${PORT}/api`;
let server; let cookie;
const call = async (method, url, body) => {
  const r = await fetch(base + url, { method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) } });
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
  return { status: r.status, data: await r.json() };
};
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

before(async () => {
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 's.db'), INITIAL_USERS: 'boss', INITIAL_PASSWORD: 'staff-pass-1' } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
});
after(async () => {
  server.kill();
  const { db } = await import('../src/db.js');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const c = (s) => s + checkDigit(s);
const pad = (s, n) => s.padEnd(n, '<');
function card(number, fin, names) {
  const a = `I<AZE${c(pad(number, 9))}${pad(fin, 15)}`;
  const b = `${c('900506')}F${c('330101')}AZE${'<'.repeat(11)}`;
  return [a, b + checkDigit(a.slice(5) + b.slice(0, 7) + b.slice(8, 15) + b.slice(18, 29)), pad(names, 30)].join('\n');
}

test('the check digit is the ICAO one', () => {
  assert.equal(checkDigit('L898902C3'), '6'); // the example in ICAO 9303
  assert.equal(checkDigit('740812'), '2');
});

test('a new and an old Azerbaijani card', () => {
  const n = parseMrz(`xx\n${card('AA7654321', '7ABC12D', 'MAMMADOVA<<SEVINC')}`);
  assert.deepEqual([n.name, n.number, n.number_ok, n.fin, n.fin_ok, n.birth, n.expiry], ['Sevinc Mammadova', 'AA7654321', true, '7ABC12D', true, '1990-05-06', '2033-01-01']);
  assert.equal(parseMrz(card('AA7654321', '7ABC12D', 'MAMMADOVA<<SEVINCK<<<KK')).name, 'Sevinc Mammadova');
  assert.equal(parseMrz(card('12345678', '7ABC12D', 'ALIYEV<<ALI')).number, 'AZE12345678');
});

test('letters and digits mixed up by the reader are put right, a wrong digit is noticed', () => {
  const good = card('AA7654321', '7ABC12D', 'ALIYEV<<ALI');
  const mixed = parseMrz(good.replace('AA7654321', 'AA76S432I').replace('900506', '9OO5O6'));
  assert.deepEqual([mixed.number, mixed.number_ok, mixed.birth], ['AA7654321', true, '1990-05-06']);
  assert.equal(parseMrz(good.replace('AA7654321', 'AA7654327')).number_ok, false);
  assert.equal(parseMrz(good.replace('7ABC12D', '7ABC72D')).fin_ok, false);
});

test('the name line cut short or with misread separators is still read', () => {
  const [a, b] = card('AA7654321', '7ABC12D', '').split('\n');
  for (const line of ['MAMMADOVA<<SEVINC', 'MAMMADOVA<<SEVINC<', 'MAMMADOVA<KSEVINC<<KK<', 'xx\nMAMMADOVA<<SEVINC<<KKCC<<<', 'MAMMADOVA << SEVINC']) {
    assert.equal(parseMrz(`${a}\n${b}\n${line}`).name, 'Sevinc Mammadova', line);
  }
  assert.equal(parseMrz(`${a}\n${b}`).name, '');
});

test('passports, ours and foreign', () => {
  const icao = parseMrz('P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10');
  assert.deepEqual([icao.name, icao.number, icao.number_ok, icao.country, icao.birth, icao.fin], ['Anna Maria Eriksson', 'L898902C3', true, 'UTO', '1974-08-12', '']);
  const b = `${c('C01234567')}AZE${c('850412')}M${c('300101')}${c(pad('5XYZ12K', 14))}`;
  const az = parseMrz(`${pad('P<AZEALIYEV<<ALI', 44)}\n${b}0`);
  assert.deepEqual([az.number, az.number_ok, az.fin, az.fin_ok], ['C01234567', true, '5XYZ12K', true]);
});

test('ordinary text is not taken for a document', () => {
  assert.equal(parseMrz('INTERNET SHOP RECEIPT 12345\nTOTAL 45.00 AZN THANK YOU VERY MUCH\nCOME AGAIN SOON PLEASE'), null);
  assert.equal(combine(null, parseFront('salam\n123')), null);
});

test('the front gives the name with its own letters', () => {
  const f = parseFront('AZƏRBAYCAN RESPUBLİKASI\nŞƏXSİYYƏT VƏSİQƏSİ\nSoyadı / Surname\nMƏMMƏDOVA\nAdı / Given name\nSEVİNC\nAta adı / Patronymic\nƏLİ QIZI\nFərdi identifikasiya nömrəsi / Personal No\n7ABC12D\nAA 7654321');
  assert.deepEqual(f, { name: 'Sevinc Məmmədova', full: true, number: 'AA7654321', fin: '7ABC12D' });
  assert.equal(parseFront('Soyadı: ƏLİYEV\nAdı: İLQAR\nAZE № 12345678').number, 'AZE12345678');
  // The small labels unreadable: found by the father's name under them.
  assert.equal(parseFront('AZƏRBAYCAN RESPUBLİKASI\n~ i.\nMƏMMƏDOVA\n, a\nSEVİNC\n.\nƏLİ QIZI\n06.05.1990').name, 'Sevinc Məmmədova');
  assert.deepEqual(parseFront('Soyadı / Surname\nMƏMMƏDOVA').full, false);
  const both = combine(parseMrz(card('AA7654321', '7ABC12D', 'MAMMADOVA<<SEVINC')), { ...f, number: 'AA7654327' });
  assert.deepEqual([both.name, both.number, both.number_ok], ['Sevinc Məmmədova', 'AA7654321', true]);
});

test("the reader's files are served to be kept, and may run", async () => {
  const get = (p) => fetch(`http://127.0.0.1:${PORT}${p}`);
  const wasm = await get('/ocr/7.0.0/tesseract-core-simd-lstm.wasm');
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers.get('content-type'), 'application/wasm');
  assert.match(wasm.headers.get('cache-control'), /immutable/);
  assert.equal((await wasm.arrayBuffer()).byteLength > 2e6, true);
  const page = await get('/');
  assert.match(page.headers.get('content-security-policy'), /script-src 'self' 'wasm-unsafe-eval';/);
  // Every file public/js/ocr.js asks for is there, and none is in the list fetched anew with each version.
  const files = /const FILES = \[(.*)\]/.exec(fs.readFileSync(new URL('../public/js/ocr.js', import.meta.url), 'utf8'))[1].match(/[\w.-]+/g);
  for (const f of files) assert.equal((await get(`/ocr/7.0.0/${f}`)).status, 200, f);
  assert.equal((await (await get('/shell.json')).json()).files.some((f) => f.startsWith('/ocr/')), false);
});

test('the FİN recognises a guest whose card and number changed', async () => {
  ok(await call('POST', '/auth/login', { username: 'boss', password: 'staff-pass-1' }));
  const rooms = ok(await call('GET', '/rooms'));
  ok(await call('POST', '/shift/open', { opening_cash: 0 }));
  const stay = (i, body) => call('POST', '/stays', { room_id: rooms[i].id, price: 3000, ...body });
  const a = ok(await stay(0, { guest_name: 'Sevinc Məmmədova', phone: '0501112233', id_document: 'AZE12345678', fin: '7abc12d' }));
  const b = ok(await stay(1, { guest_name: 'Sevinc Mammadova', phone: '0709998877', id_document: 'AA7654321', fin: '7ABC12D' }));
  assert.equal(a.guest_id, b.guest_id);
  // The same family phone, another FİN: another person.
  const c2 = ok(await stay(2, { guest_name: 'Əli Məmmədov', phone: '0501112233', fin: '5XYZ12K' }));
  assert.notEqual(c2.guest_id, a.guest_id);
  assert.equal((await stay(3, { guest_name: 'X', fin: '12' })).status, 400);
  // Moving a stay to a known guest by document must not wipe that guest's FİN.
  const d = ok(await stay(4, { guest_name: 'Yeni' }));
  const moved = ok(await call('PUT', `/stays/${d.id}`, { guest_name: 'Sevinc Məmmədova', id_document: 'AZE12345678', fin: '' }));
  assert.equal(moved.guest_id, a.guest_id);
  assert.equal(ok(await call('GET', `/guests/${a.guest_id}`)).fin, '7ABC12D');
  assert.equal(ok(await call('GET', '/guests/lookup?q=7ABC12D')).length, 1);
});

test("the card's own words are never taken for a name, also when misread", () => {
  const read = (t) => parseFront(t).name;
  assert.equal(read('SOYADI/SURNAME\nBAĞIROVA\nADI/GIVEN NAM€S\nNƏRMİN\nATASININ ADI/PATRONYMIC\nƏLİ QIZI'), 'Nərmin Bağırova');
  assert.equal(read('SOYADI/SURNAME\nBAĞIROVA\nEN NAMES\nNƏRMİN\nATASININ ADI/PATF\nƏLİ QIZI'), 'Nərmin Bağırova');
  assert.equal(read('SOYADI/SURNAME\nHƏSƏNƏLIYEV\nADI/GİN s\nATASININ\nADIIPATRONYMIC\nŞAMİL OĞLU'), 'Həsənəliyev'); // the name itself wasn't read: left out
  assert.equal(read('AZƏRBAYCAN RESPUBLİKASI\nŞƏXSİYYƏT VƏSİQƏSİ / IDENTITY CARD'), '');
  assert.equal(read('SOYADI/SURNAME\nƏLİYEV\nADI/GIVEN NAMES\nETİBAR\nATASININ ADI\nADİL OĞLU'), 'Etibar Əliyev');
});
