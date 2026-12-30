import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3998;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-auth-'));
const DB_PATH = path.join(dir, 'auth.db');
const base = `http://127.0.0.1:${PORT}/api`;
let server;

async function call(method, url, { body, cookie, headers = {} } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json(), setCookie: res.headers.get('set-cookie') };
}
async function login(username, password, headers) {
  const r = await call('POST', '/auth/login', { body: { username, password }, headers });
  return { ...r, cookie: r.setCookie ? r.setCookie.split(';')[0] : null };
}

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, DB_PATH, TRUST_PROXY: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => server.stdout.once('data', resolve));
});
after(async () => {
  // Wait until the server has exited: Windows keeps the database file locked while it runs.
  if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('open with no accounts; the first account turns the login on', async () => {
  let me = (await call('GET', '/auth/me')).data;
  assert.deepEqual([me.auth_enabled, me.logged_in], [false, true]);
  assert.equal((await call('GET', '/rooms')).status, 200);

  const created = await call('POST', '/users', { body: { username: 'Anna', password: 'first-pass-1' } });
  assert.equal(created.status, 200);
  assert.equal(created.data.password_hash, undefined, 'hash must never be sent out');

  me = (await call('GET', '/auth/me')).data;
  assert.deepEqual([me.auth_enabled, me.logged_in], [true, false]);
  for (const [m, u] of [['GET', '/rooms'], ['GET', '/users'], ['GET', '/frontdesk'], ['POST', '/transactions'], ['POST', '/users']]) {
    const r = await call(m, u, { body: m === 'POST' ? { type: 'expense', amount: 100, username: 'x', password: 'xxxxxxxx' } : undefined });
    assert.equal(r.status, 401, `${m} ${u}`);
  }
});

test('login checks username and password; usernames ignore case', async () => {
  assert.equal((await login('Anna', 'wrong-pass')).data.code, 'bad_password');
  assert.equal((await login('Nobody', 'first-pass-1')).data.code, 'bad_password');

  const ok = await login('anna', 'first-pass-1');
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.username, 'Anna');
  assert.match(ok.setCookie, /HttpOnly/);
  assert.match(ok.setCookie, /SameSite=Lax/);
  assert.equal((await call('GET', '/rooms', { cookie: ok.cookie })).status, 200);
  assert.equal((await call('GET', '/auth/me', { cookie: ok.cookie })).data.user.username, 'Anna');

  const https = await login('Anna', 'first-pass-1', { 'X-Forwarded-Proto': 'https' });
  assert.match(https.setCookie, /Secure/);

  await call('POST', '/auth/logout', { cookie: ok.cookie });
  assert.equal((await call('GET', '/rooms', { cookie: ok.cookie })).status, 401);
});

test('managing accounts', async () => {
  const { cookie } = await login('Anna', 'first-pass-1');
  assert.equal((await call('POST', '/users', { cookie, body: { username: 'Ben', password: 'short' } })).status, 400);
  assert.equal((await call('POST', '/users', { cookie, body: { username: 'has space', password: 'long-enough' } })).status, 400);
  assert.equal((await call('POST', '/users', { cookie, body: { username: 'Ben', password: 'long-enough' } })).status, 400, 'forgetting the group must not make an administrator');
  const ben = await call('POST', '/users', { cookie, body: { username: 'Ben', password: 'ben-pass-123', group_id: 1 } });
  assert.equal(ben.status, 200);
  assert.equal((await call('POST', '/users', { cookie, body: { username: 'BEN', password: 'another-pass', group_id: 1 } })).status, 409);

  const users = (await call('GET', '/users', { cookie })).data;
  assert.deepEqual(users.map((u) => u.username), ['Anna', 'Ben']);
  assert.ok(users.every((u) => u.password_hash === undefined));

  // Changing Ben's password signs Ben out and the old password stops working.
  const benSession = (await login('Ben', 'ben-pass-123')).cookie;
  assert.equal((await call('PUT', `/users/${ben.data.id}/password`, { cookie, body: { password: 'ben-new-pass' } })).status, 200);
  assert.equal((await call('GET', '/rooms', { cookie: benSession })).status, 401);
  assert.equal((await login('Ben', 'ben-pass-123')).status, 401);
  const benNew = (await login('Ben', 'ben-new-pass')).cookie;

  // You can't delete yourself; deleting someone else ends their session.
  const annaId = users.find((u) => u.username === 'Anna').id;
  assert.equal((await call('DELETE', `/users/${annaId}`, { cookie })).status, 400);
  assert.equal((await call('DELETE', `/users/${ben.data.id}`, { cookie })).status, 200);
  assert.equal((await call('GET', '/rooms', { cookie: benNew })).status, 401);
  assert.equal((await login('Ben', 'ben-new-pass')).status, 401);
});

test('too many failed logins from one address pauses logins for it', async () => {
  const headers = { 'X-Forwarded-For': '203.0.113.9' };
  for (let i = 0; i < 10; i++) assert.equal((await login('Anna', 'guess' + i, headers)).status, 401);
  assert.equal((await login('Anna', 'first-pass-1', headers)).status, 429);
  assert.equal((await login('Anna', 'first-pass-1', { 'X-Forwarded-For': '203.0.113.10' })).status, 200);
});

test('too many failed logins to one account pause it, whatever address they come from', async () => {
  const admin = await login('Anna', 'first-pass-1', { 'X-Forwarded-For': '203.0.113.11' });
  assert.equal((await call('POST', '/users', { cookie: admin.cookie, body: { username: 'Target', password: 'target-pass-1', group_id: 1 } })).status, 200);
  for (let i = 0; i < 20; i++) {
    assert.equal((await login('target', 'guess' + i, { 'X-Forwarded-For': `198.51.100.${i}` })).status, 401);
  }
  assert.equal((await login('Target', 'target-pass-1', { 'X-Forwarded-For': '198.51.100.200' })).status, 429);
  assert.equal((await login('Anna', 'first-pass-1', { 'X-Forwarded-For': '198.51.100.201' })).status, 200, 'other accounts still work');
});

test('X-Forwarded-For is only trusted behind a proxy (TRUST_PROXY)', async () => {
  process.env.DB_PATH = path.join(dir, 'unit.db');
  const { clientKey } = await import('../src/auth.js');
  const req = { headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }, socket: { remoteAddress: '10.0.0.1' } };
  assert.equal(clientKey(req, {}), '10.0.0.1', 'without a proxy the header can be faked');
  assert.equal(clientKey(req, { TRUST_PROXY: '1' }), '5.6.7.8', 'the proxy adds the last entry');
  (await import('../src/db.js')).db.close(); // lets the temporary folder be removed on Windows
});

test('command-line tool creates and resets accounts', () => {
  const run = (name, pw) => spawnSync(process.execPath, ['scripts/user.js', name], {
    env: { ...process.env, DB_PATH }, input: pw + '\n', encoding: 'utf8',
  });
  const r1 = run('Cli', 'cli-pass-1');
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /Created user Cli/);
  const r2 = run('cli', 'cli-pass-2');
  assert.match(r2.stdout, /Password changed for Cli/);
  assert.equal(run('Weak', 'short').status, 1);
});

test('refuses to open to the network without accounts', () => {
  const r = spawnSync(process.execPath, ['server.js'], {
    env: { ...process.env, PORT: '3997', HOST: '0.0.0.0', DB_PATH: path.join(dir, 'empty.db') },
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /staff account/);
});

test('first start on a new server creates the initial accounts once', async () => {
  const dbPath = path.join(dir, 'initial.db');
  const start = (password) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['server.js'], {
      env: { ...process.env, PORT: '3996', HOST: '0.0.0.0', DB_PATH: dbPath, INITIAL_USERS: 'Alpha, Beta', INITIAL_PASSWORD: password },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    p.stdout.on('data', (d) => { out += d; if (out.includes('running at')) resolve({ p, out }); });
    p.on('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
  });
  const loginAt = (u, pw) => fetch('http://127.0.0.1:3996/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: pw }),
  }).then((r) => r.status);

  const first = await start('initial-pass-1');
  assert.match(first.out, /Created initial staff accounts: Alpha, Beta/);
  assert.equal(await loginAt('Alpha', 'initial-pass-1'), 200);
  assert.equal(await loginAt('Beta', 'initial-pass-1'), 200);
  first.p.removeAllListeners('exit'); first.p.kill();
  await new Promise((r) => first.p.once('close', r));

  // Restarting with another INITIAL_PASSWORD must not touch existing accounts.
  const second = await start('different-pass');
  assert.doesNotMatch(second.out, /Created initial/);
  assert.equal(await loginAt('Alpha', 'initial-pass-1'), 200);
  assert.equal(await loginAt('Alpha', 'different-pass'), 401);
  second.p.removeAllListeners('exit'); second.p.kill();
  await new Promise((r) => second.p.once('close', r));
});
