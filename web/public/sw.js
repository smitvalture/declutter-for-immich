// Declutter's service worker: shows the daily reminder and opens the app when it's tapped.
// No fetch handler on purpose: nothing is cached, so the app is never stale.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = { title: 'Declutter', body: 'New suggestions are waiting.', url: '/' };
  try { m = { ...m, ...e.data.json() }; } catch {}
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, icon: '/icon-192.png', badge: '/badge-96.png', data: { url: m.url } }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url ?? '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
    const app = open.find((c) => c.url.startsWith(self.location.origin));
    return app ? app.focus() : self.clients.openWindow(url);
  }));
});

// The browser replaced the subscription (expiry, key rotation): register the new one so reminders keep coming.
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let sub = e.newSubscription;
    if (!sub) {
      const key = e.oldSubscription?.options?.applicationServerKey ?? (await (await fetch('/api/push/key')).json()).publicKey;
      sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    await post('/api/push/subscribe', { subscription: sub.toJSON() });
    if (e.oldSubscription && e.oldSubscription.endpoint !== sub.endpoint) await post('/api/push/unsubscribe', { endpoint: e.oldSubscription.endpoint });
  })());
});
