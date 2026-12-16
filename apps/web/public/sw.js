const CACHE_NAME = 'wttatsnowmap3d-v2';
const RESORT_CACHE = 'wttatsnowmap3d-resorts-v2';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(['./', './manifest.webmanifest']).catch(() => {}))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== RESORT_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Always network-first for manifest.json & resort.json so new resorts, trail names, and widths appear immediately
  if (url.pathname.endsWith('/resorts/manifest.json') || url.pathname.endsWith('/resort.json')) {
    const cleanKey = new Request(`${url.origin}${url.pathname}`);
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(RESORT_CACHE).then((c) => c.put(cleanKey, clone));
          }
          return res;
        })
        .catch(() => caches.open(RESORT_CACHE).then((c) => c.match(cleanKey)))
    );
    return;
  }

  // Cache-first for heavy resort 3D bundles (.glb, .webp, resort.json) for offline mountain use
  if (url.pathname.includes('/resorts/')) {
    event.respondWith(
      caches.open(RESORT_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh.ok) {
          cache.put(req, fresh.clone());
        }
        return fresh;
      })
    );
    return;
  }

  // Network-first with cache fallback for app shell
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (req.destination === 'document' || req.destination === 'script' || req.destination === 'style')) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
