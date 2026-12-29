// 1. Notifications: lets a phone (where pages may not create them directly) show "qonaq gözləyir" while the
//    app is in the background, and brings the app forward when the notification is tapped.
// 2. The page itself without internet: the app's page, scripts, styles and images are kept, so a refresh while
//    the connection is down still opens the program. Online, the page always comes from the server.
// No hotel data is kept here (/api/ is never touched); the last known state is kept by js/offline.js.
const SHELL = 'shell-';
const READER = 'reader'; // the document reader's files (js/ocr.js): kept across versions of the program
const WAIT = 1500; // a weak connection: after this long the kept page opens instead

self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(saveShell().catch(() => {})); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

/** Keeps the current version whole: every file first, the page last, and only then drops older versions. */
let saving = null;
const saveShell = () => (saving ||= save().finally(() => { saving = null; }));
async function save() {
  const page = await fetch('/', { cache: 'no-store' });
  if (!page.ok) return;
  const v = /\/v\/([0-9a-f]+)\//.exec(await page.clone().text())?.[1];
  if (!v) return;
  const name = SHELL + v;
  const cache = await caches.open(name);
  if (!(await cache.match('/'))) {
    const list = await (await fetch(`/shell.json?v=${v}`, { cache: 'no-store' })).json();
    if (list.version !== v) return; // a deploy happened in between: the next visit keeps the new one
    await cache.addAll(list.files.map((f) => `/v/${v}${f}`));
    await cache.put('/', page);
  }
  for (const k of await caches.keys()) if (k.startsWith(SHELL) && k !== name) await caches.delete(k);
}

async function openPage(e) {
  const online = fetch(e.request);
  const kept = await caches.match('/');
  if (!kept) return online;
  const late = new Promise((r) => { setTimeout(r, WAIT, null); });
  const res = await Promise.race([online.catch(() => null), late]);
  return res && res.status < 500 ? res : kept;
}

async function readerFile(e) {
  const cache = await caches.open(READER);
  const kept = await cache.match(e.request.url);
  if (kept) return kept;
  const res = await fetch(e.request);
  if (res.status === 200) e.waitUntil(cache.put(e.request.url, res.clone()).catch(() => {}));
  return res;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (e.request.mode === 'navigate' && url.pathname === '/') {
    e.respondWith(openPage(e));
    // After the page has had its files: fetched side by side, the page would wait for this copy on a weak connection.
    e.waitUntil(new Promise((r) => { setTimeout(r, 10000); }).then(saveShell).catch(() => {}));
  } else if (url.pathname.startsWith('/v/')) {
    e.respondWith(caches.match(e.request, { cacheName: SHELL + url.pathname.split('/')[2] }).then((kept) => kept || fetch(e.request)));
  } else if (url.pathname.startsWith('/ocr/')) {
    e.respondWith(readerFile(e));
  }
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find((c) => new URL(c.url).origin === self.location.origin);
    if (open) { await open.focus(); open.navigate?.(url).catch(() => {}); return; }
    await self.clients.openWindow(url);
  })());
});
