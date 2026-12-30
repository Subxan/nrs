// The trials were cleared away once, before the hotel began for real. That can't be done from the program any more; the
// copy put aside then can be downloaded by an administrator for as long as the daily copies are kept.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3980;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-reset-'));
const PASS = 'staff-pass-1';
const NEW = 'before-reset-2026-12-30-0736.zip'; const OLD = 'before-reset-2026-01-02-1000.zip';
let server;

async function call(cookie, method, url, body) {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${url}`, { method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) } });
  const text = await r.text();
  let data = text; try { data = JSON.parse(text); } catch { /* a file */ }
  return { status: r.status, data, cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}
const as = async (username) => { const { cookie } = await call(null, 'POST', '/auth/login', { username, password: PASS }); return (m, u, b) => call(cookie, m, u, b); };

before(async () => {
  const kept = path.join(dir, 'backups');
  fs.mkdirSync(kept);
  for (const f of [NEW, OLD]) fs.writeFileSync(path.join(kept, f), 'the copy');
  const long = Date.now() / 1000 - 20 * 86400;
  fs.utimesSync(path.join(kept, OLD), long, long);
  server = spawn(process.execPath, ['server.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT, DB_PATH: path.join(dir, 'r.db'), INITIAL_USERS: 'boss', INITIAL_PASSWORD: PASS } });
  await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('running') && resolve()));
});
after(() => { server.kill(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

test('nobody can clear the database from the program, not even an administrator', async () => {
  const boss = await as('boss');
  assert.equal((await boss('GET', '/reset')).status, 404);
  assert.equal((await boss('POST', '/reset', { password: PASS })).status, 404);
});

test('the copy from before is there for an administrator, and goes with the old daily ones', async () => {
  const boss = await as('boss');
  const groups = (await boss('GET', '/groups')).data;
  assert.equal((await boss('POST', '/users', { username: 'anna', password: PASS, group_id: groups.find((g) => g.name === 'Resepşn').id })).status, 200);
  const anna = await as('anna');
  assert.equal((await anna('GET', '/backup/before-reset/2026-12-30-0736')).status, 403);
  assert.equal((await boss('GET', '/backup/before-reset/2026-12-30-0736')).data, 'the copy');
  assert.equal((await boss('GET', '/backup/before-reset/2026-01-02-1000')).status, 404, 'older than two weeks');
  assert.deepEqual((await boss('GET', '/backup/info')).data.before_reset.map((c) => c.name), [NEW]);
});
