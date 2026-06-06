self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      self.registration.unregister(),
      self.clients.matchAll({ type: 'window' }).then((clients) => {
        for (const client of clients) {
          client.navigate(client.url);
        }
      }),
      self.caches.keys().then((keys) => Promise.all(keys.map((key) => self.caches.delete(key)))),
    ]),
  );
});
