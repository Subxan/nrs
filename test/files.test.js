// Guest documents: upload (photo / PDF), view, refuse other files, delete.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3990;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-files-'));
const root = `http://127.0.0.1:${PORT}`;
let server;

async function call(method, url, body) {
  const res = await fetch(root + '/api' + url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
const pad = (n) => String(n).padStart(2, '0');
const today = () => { const x = new Date(); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
const tomorrow = () => { const x = new Date(); x.setDate(x.getDate() + 1); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };

// The smallest valid-looking files: the first bytes are what the server checks.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const PDF = Buffer.from('%PDF-1.4\n%test\n');

let res;
before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'files.db') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.once('data', resolve));
  const rooms = (await call('GET', '/rooms')).data;
  res = (await call('POST', '/reservations', {
    guest_name: 'Sənəd Qonağı', phone: '050 111 22 33', room_id: rooms[0].id, check_in: today(), check_out: tomorrow(), rate: 3000,
  })).data;
});
after(async () => {
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an ID photo and a PDF are stored, listed with the reservation and served back as they were', async () => {
  const up = await call('POST', `/guests/${res.guest_id}/files`, { name: 'vesiqe.jpg', data: `data:image/jpeg;base64,${JPEG.toString('base64')}`, reservation_id: res.id });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.equal(up.data.mime, 'image/jpeg');
  const pdf = await call('POST', `/guests/${res.guest_id}/files`, { name: 'pasport.pdf', data: PDF.toString('base64') });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.mime, 'application/pdf');

  const r = (await call('GET', `/reservations/${res.id}`)).data;
  assert.deepEqual(r.files.map((f) => f.name), ['vesiqe.jpg'], 'only the file taken for this reservation');
  const g = (await call('GET', `/guests/${res.guest_id}`)).data;
  assert.equal(g.files.length, 2, 'the guest has both');
  assert.ok(fs.readdirSync(path.join(dir, 'uploads')).length === 2, 'kept next to the database');

  const raw = await fetch(`${root}/api/files/${up.data.id}`);
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-type'), 'image/jpeg');
  assert.equal(raw.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await raw.arrayBuffer()), JPEG);
});

test('anything but a photo or PDF is refused, whatever its name says', async () => {
  const html = Buffer.from('<script>alert(1)</script>');
  const r = await call('POST', `/guests/${res.guest_id}/files`, { name: 'vesiqe.jpg', data: html.toString('base64') });
  assert.equal(r.status, 400);
  assert.equal((await call('POST', `/guests/${res.guest_id}/files`, { name: 'x.jpg' })).status, 400, 'no data');
  assert.equal((await call('POST', '/guests/99999/files', { name: 'x.jpg', data: JPEG.toString('base64') })).status, 404);
  const other = await call('POST', `/guests/${res.guest_id}/files`, { name: 'x.jpg', data: JPEG.toString('base64'), reservation_id: 99999 });
  assert.equal(other.status, 400, 'a reservation of another guest');
});

test('deleting a document removes the file from disk too', async () => {
  const up = (await call('POST', `/guests/${res.guest_id}/files`, { name: 'sil.jpg', data: JPEG.toString('base64') })).data;
  const before = fs.readdirSync(path.join(dir, 'uploads')).length;
  assert.equal((await call('DELETE', `/files/${up.id}`)).status, 200);
  assert.equal(fs.readdirSync(path.join(dir, 'uploads')).length, before - 1);
  assert.equal((await fetch(`${root}/api/files/${up.id}`)).status, 404);
});

test('several pages of a named kind of document; what it is, is kept', async () => {
  const add = (extra) => call('POST', `/guests/${res.guest_id}/files`, { data: JPEG.toString('base64'), name: 'x.jpg', reservation_id: res.id, ...extra });
  assert.equal((await add({ doc_type: 'military' })).data.doc_type, 'military');
  assert.equal((await add({ doc_type: 'military', doc_note: 'only kept for "other"' })).data.doc_note, '');
  const other = (await add({ doc_type: 'other', doc_note: 'nikah şəhadətnaməsi' })).data;
  assert.deepEqual([other.doc_type, other.doc_note], ['other', 'nikah şəhadətnaməsi']);
  assert.equal((await add({})).data.doc_type, ''); // a page opened before the update
  assert.equal((await add({ doc_type: 'library card' })).status, 400);
  const list = (await call('GET', `/reservations/${res.id}`)).data.files.map((f) => f.doc_type);
  assert.deepEqual(list.slice(0, 4), ['', 'other', 'military', 'military']);
});
