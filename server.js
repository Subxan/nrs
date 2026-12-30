import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { handleApi } from './src/api.js';
import { authEnabled, createInitialUsers } from './src/auth.js';
import { bundle } from './src/bundle.js';
import { icon } from './public/js/icons.js';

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
  '.wasm': 'application/wasm',
  '.apk': 'application/vnd.android.package-archive',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

const NO_STORE = { 'Cache-Control': 'no-store' };

// Sent with every response: no framing (clickjacking), no type guessing, scripts only from this site.
// localhost:9110: the receipt printer's helper on the reception computer (public/js/printer.js).
// wasm-unsafe-eval: the document reader (public/js/ocr.js) is a WebAssembly program; it doesn't allow eval().
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; `
    + "img-src 'self' data:; connect-src 'self' http://localhost:9110; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
};

// A change (anything but GET) must come from this site's own pages, not from a form or script on another
// site using the staff member's signed-in browser (CSRF). Browsers send Origin with such requests.
function sameOrigin(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const origin = req.headers.origin;
  if (origin) {
    let host;
    try { host = new URL(origin).host; } catch { return false; }
    const own = [req.headers.host, req.headers['x-forwarded-host']].filter(Boolean).flatMap((h) => String(h).split(',').map((x) => x.trim()));
    return own.includes(host);
  }
  // No Origin: an old browser or a script on this computer (tests, curl). Browsers that say it is cross-site are refused.
  return req.headers['sec-fetch-site'] !== 'cross-site';
}

// Versioned asset addresses. The hosting CDN tells browsers to keep scripts and styles for hours whatever we
// send, so after a deploy a browser could run old files. The page (never kept) links its files under
// /v/<version>/..., the version being a hash of the public folder: a change gives new addresses, and the
// modules' relative imports follow by themselves. Those addresses may be kept forever.
const VERSIONED = /^\/v\/[0-9a-f]{1,16}(\/.*)$/;
const IMMUTABLE = 'public, max-age=31536000, immutable';
// The document reader (public/ocr/<its version>/) keeps its address across deploys: 5 MB, fetched once.

async function assetVersion() {
  const hash = crypto.createHash('sha1');
  const walk = async (dir) => {
    for (const e of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else { const st = await fs.stat(full); hash.update(`${full}:${st.size}:${st.mtimeMs}\n`); }
    }
  };
  await walk(PUBLIC);
  return hash.digest('hex').slice(0, 10);
}

/** The program as one script (src/bundle.js), made once for each version; null: the files are sent as they are. */
const PROGRAM = '/js/app.js';
let made = { v: '', script: null };
function program(v) {
  if (made.v !== v) made = { v, script: bundle(PUBLIC, PROGRAM).catch((e) => { console.error('bundle:', e.message); return null; }) };
  return made.script;
}

/** A page with its own scripts, styles and images linked under the current version, and the menu's icons in it:
 *  they are there at once, not when the program has been read. */
async function versionedIndex(html) {
  const v = await assetVersion();
  return html.replace(/(<[^>]*\sdata-icon="(\w+)")([^>]*>)/g, (_, tag, name, end) => `${tag} data-iconed${end}${icon(name)}`)
    .replace(/(\s(?:src|href)=")\/(js|css|img)\//g, `$1/v/${v}/$2/`);
}

/** The files the page needs, for sw.js to keep them (the program then opens without internet too). */
async function shellList() {
  const all = await fs.readdir(PUBLIC, { recursive: true, withFileTypes: true });
  const files = all.filter((e) => e.isFile()).map((e) => `/${path.relative(PUBLIC, path.join(e.parentPath, e.name)).split(path.sep).join('/')}`)
    .filter((f) => /^\/(js|css|img)\//.test(f) && !/\/tel\.\w+$/.test(f)).sort();
  const version = await assetVersion();
  const one = await program(version);
  return { version, files: one ? files.filter((f) => !f.startsWith('/js/') || f === PROGRAM || f.endsWith('-boot.js')) : files };
}

async function serveStatic(res, pathname) {
  if (pathname === '/shell.json') {
    const list = JSON.stringify(await shellList());
    return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE }).end(list);
  }
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { rel = '/'; }
  if (rel === '/') rel = '/index.html';
  if (rel === '/tel') rel = '/tel.html'; // the phone's camera page (see src/phone.js)
  const versioned = VERSIONED.exec(rel);
  if (versioned) rel = versioned[1];
  const file = path.join(PUBLIC, path.normalize(rel));
  if (!file.startsWith(PUBLIC + path.sep)) return res.writeHead(403, NO_STORE).end();
  try {
    let data = (versioned && rel === PROGRAM && await program(await assetVersion())) || await fs.readFile(file);
    if (rel.endsWith('.html')) data = await versionedIndex(data.toString('utf8'));
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': versioned || rel.startsWith('/ocr/') ? IMMUTABLE : 'no-cache' });
    res.end(data);
  } catch {
    // Never let the hosting CDN keep a "not found": the file may exist after the next deploy.
    res.writeHead(404, { 'Content-Type': 'text/plain', ...NO_STORE }).end('Not found');
  }
}

http.createServer((req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return res.writeHead(400, NO_STORE).end(); }
  if (url.pathname.startsWith('/api/')) {
    if (!sameOrigin(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE });
      return res.end(JSON.stringify({ error: 'Sorğu başqa saytdan gəldiyi üçün rədd edildi', code: 'bad_origin' }));
    }
    return handleApi(req, res, url);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405, NO_STORE).end();
  serveStatic(res, url.pathname);
}).listen(PORT, HOST, () => {
  console.log(`Hotel manager running at http://localhost:${PORT} (staff login ${authEnabled() ? 'on' : 'off — no accounts yet'})`);
});
