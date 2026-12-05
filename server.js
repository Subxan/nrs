import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from './src/api.js';
import { authEnabled, createInitialUsers } from './src/auth.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
// Listens only on this computer by default. Set HOST=0.0.0.0 to open it to other devices;
// that requires at least one staff account so the hotel's data is behind the login.
const HOST = process.env.HOST || '127.0.0.1';

const created = createInitialUsers();
if (created.length) console.log(`Created initial staff accounts: ${created.join(', ')}`);

if (!authEnabled() && !['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
  console.error(`Refusing to listen on ${HOST} without a login. Add a staff account first: npm run user -- <name>, or set INITIAL_USERS and INITIAL_PASSWORD`);
  process.exit(1);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const NO_STORE = { 'Cache-Control': 'no-store' };

async function serveStatic(res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { rel = '/'; }
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC, path.normalize(rel));
  if (!file.startsWith(PUBLIC + path.sep)) return res.writeHead(403, NO_STORE).end();
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    // Never let the hosting CDN keep a "not found": the file may exist after the next deploy.
    res.writeHead(404, { 'Content-Type': 'text/plain', ...NO_STORE }).end('Not found');
  }
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405, NO_STORE).end();
  serveStatic(res, url.pathname);
}).listen(PORT, HOST, () => {
  console.log(`Hotel manager running at http://localhost:${PORT} (staff login ${authEnabled() ? 'on' : 'off — no accounts yet'})`);
});
