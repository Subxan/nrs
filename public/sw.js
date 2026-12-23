// Only for notifications: lets a phone (where pages may not create them directly) show "qonaq gözləyir"
// while the app is in the background, and brings the app forward when the notification is tapped.
// Nothing is cached here: the app always loads fresh from the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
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
