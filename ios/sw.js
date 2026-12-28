// Keeps the app's screens on the phone, so it opens at once and without internet. Employee data is not kept here.
const VERSION = '__VERSION__', CACHE = 'wellcon-' + VERSION;
const FILES = ['./', 'report.html', 'app.css', 'app.js', 'trip.js', 'leaflet.css', 'leaflet.js', 'logo.png', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(FILES.map(function (f) {
      return fetch(f + '?v=' + VERSION, { cache: 'no-store' }).then(function (r) {      // ?v= avoids GitHub's old copy
        if (!r.ok) throw new Error(f + ' ' + r.status);
        return c.put(f, r);
      });
    }));
  }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('wellcon-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('message', function (e) { if (e.data === 'update') self.skipWaiting(); });
self.addEventListener('fetch', function (e) {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;         // the server and the map go straight out
  const home = e.request.mode === 'navigate' && !/report\.html$/.test(url.pathname);
  e.respondWith(caches.open(CACHE).then(function (c) { return c.match(home ? './' : e.request, { ignoreSearch: true }); })
    .then(function (hit) { return hit || fetch(e.request); }));
});

// ---------------- notifications: the push has no text, the phone asks the server with its own login ----------------
self.addEventListener('push', function (e) {
  e.waitUntil(latest().catch(function () { return []; }).then(function (list) {
    if (!list.length) list = [{ at: 'new', title: 'Wellcon Expense', body: 'You have a new update. Open the app to see it.', open: 'cal' }];
    return Promise.all(list.map(function (n) {
      return self.registration.showNotification(n.title, { body: n.body, icon: 'icon-192.png', tag: String(n.at), data: { open: n.open || '' } });
    }));
  }));
});
async function latest() {
  const box = await caches.open('login'), saved = await box.match('login');
  if (!saved) return [];
  const me = await saved.json(), stop = new AbortController(), timer = setTimeout(function () { stop.abort(); }, 15000);
  const r = await fetch(me.url, { method: 'POST', body: JSON.stringify({ action: 'webInbox', token: me.token, since: me.seen || 0 }),
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, credentials: 'omit', cache: 'no-store', signal: stop.signal });
  const got = await r.json();
  clearTimeout(timer);
  if (!got.ok) return [];
  const list = got.items.length ? got.items : got.last ? [got.last] : [];
  if (got.items.length && await box.match('login')) { me.seen = got.items[0].at; await box.put('login', new Response(JSON.stringify(me))); }
  return list.reverse();
}
self.addEventListener('notificationclick', function (e) {
  const open = e.notification.data ? e.notification.data.open : '';
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (l) {
    l = l.filter(function (c) { return c.frameType !== 'nested'; });                    // not the report frame
    if (!l.length) return self.clients.openWindow('./?open=' + open);
    l[0].postMessage({ open: open });
    return l[0].focus();
  }));
});
