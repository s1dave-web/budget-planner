/* Budget Planner service worker: reminder notifications only (no offline caching). */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { title: 'Budget Planner', body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(d.title || 'Budget Planner', {
    body: d.body || '', tag: d.tag, renotify: !!d.tag, icon: '/icon-192.png', badge: '/badge-96.png',
    data: { url: d.url || '/', token: d.token }, actions: (d.actions || []).slice(0, 2),
  }));
});

self.addEventListener('notificationclick', (event) => {
  const n = event.notification, data = n.data || {};
  n.close();
  if ((event.action === 'paid' || event.action === 'snooze') && data.token) {
    event.waitUntil((async () => {
      let msg = 'Something went wrong — open the app to check.';
      try {
        const r = await fetch('/api/notify/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: data.token, action: event.action }) });
        const j = await r.json(); msg = j.message || j.error || msg;
      } catch {}
      await self.registration.showNotification('Budget Planner', { body: msg, tag: 'ack', icon: '/icon-192.png', badge: '/badge-96.png', silent: true });
      setTimeout(() => self.registration.getNotifications({ tag: 'ack' }).then(ns => ns.forEach(x => x.close())), 4000);
    })());
    return;
  }
  event.waitUntil((async () => {
    const url = new URL(data.url || '/', self.location.origin).href;
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) if (new URL(w.url).origin === self.location.origin) { await w.focus(); w.navigate(url); return; }
    await self.clients.openWindow(url);
  })());
});
