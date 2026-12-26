// Krikbuzz Live service worker: network-first app shell for the scorecard.
// API and WebSocket traffic is never cached. Old shell caches are removed on activate,
// so a new build is picked up as soon as the browser checks for a worker update.
const CACHE = 'krikbuzz-shell-v3';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          if (req.mode === 'navigate') cache.put('/index.html', fresh.clone());
          else cache.put(req, fresh.clone());
        }
        return fresh;
      } catch {
        if (req.mode === 'navigate') {
          const shell = (await cache.match('/index.html')) || (await cache.match('/'));
          return shell || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
        }
        const cached = await cache.match(req);
        if (cached) return cached;
        return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
      }
    })()
  );
});
