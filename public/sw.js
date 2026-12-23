/* Service worker: app shell cache, and the click of a notification. */
var CACHE = 'partyos-shell-v2';
var SHELL = ['/', '/style.css', '/app.js', '/manifest.webmanifest', '/icons/icon-192.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

// The data (api) always comes from the network. The page files: network first, cache when offline.
self.addEventListener('fetch', function (e) {
  var req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.indexOf('/api/') === 0) return;
  e.respondWith(
    fetch(req).then(function (res) {
      if (res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      return res;
    }).catch(function () { return caches.match(req).then(function (hit) { return hit || caches.match('/'); }); })
  );
});

self.addEventListener('notificationclick', function (e) {
  var data = e.notification.data || {};
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        if ('focus' in list[i]) {
          list[i].postMessage({ type: 'open-alert', key: data.key || '' });
          return list[i].focus();
        }
      }
      return self.clients.openWindow('/?alert=' + encodeURIComponent(data.key || '1'));
    })
  );
});

// A push message from the server (10:00 and 16:00 India time). It also works when the app is closed.
self.addEventListener('push', function (e) {
  var msg = { title: 'Red days', body: 'Open the app to see the parties.', key: '', tag: 'red-days' };
  try { if (e.data) msg = Object.assign(msg, e.data.json()); } catch (err) { /* keep the default text */ }
  e.waitUntil(self.registration.showNotification(msg.title, {
    body: msg.body, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png',
    tag: msg.tag, renotify: true, requireInteraction: true, data: { key: msg.key }
  }));
});
