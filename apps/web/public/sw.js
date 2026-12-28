// Every file the app needs to start (index.html, the hashed JS/CSS bundles, manifest.webmanifest)
// with the first 16 hex characters of its sha256. The build writes the list here (see
// scripts/precacheAppShell.ts), so every deploy changes this file and browsers install the new
// worker. The unbuilt copy that the tests load precaches nothing.
const APP_SHELL = self.__APP_SHELL_MANIFEST || { version: 'dev', files: [] };
// Other apps served from the same github.io origin share Cache Storage; only these names are ours.
const CACHE_PREFIX = 'wttatsnowmap3d-';
const SHELL_CACHE = `${CACHE_PREFIX}shell-${APP_SHELL.version}`;
const RESORT_CACHE = 'wttatsnowmap3d-resorts-v2';
const RESORT_FILE_PATH = /\/resorts\/([^/]+)\/([^/]+)$/;
const MATCH = { ignoreVary: true };
// ?v= is the first 16 hex characters of the file's sha256, taken from resorts/manifest.json.
const VERSION_PATTERN = /^[0-9a-f]{8,64}$/;

const SHELL_URLS = new Set(APP_SHELL.files.map(({ url }) => scopedUrl(url)));

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(precacheAppShell());
});

// The page that registers this worker loaded its bundles before the worker existed, so they never
// passed through the fetch handler. Caching the whole shell at install lets the app start offline
// after a single visit, such as the first launch from the home screen. A file that cannot be
// fetched or does not match its sha256 fails the install: the previous worker keeps serving its own
// complete shell, and the browser tries again on a later visit.
async function precacheAppShell() {
  const cache = await caches.open(SHELL_CACHE);
  await Promise.all(
    APP_SHELL.files.map(async ({ url, sha256 }) => {
      const key = scopedUrl(url);
      // Left by an earlier attempt to install this same build; only verified copies are stored
      if (await cache.match(key, MATCH)) return;
      const { body, headers } = await fetchShellFile(key, sha256);
      await cache.put(key, new Response(body, { status: 200, headers: decodedHeaders(headers, body.byteLength) }));
    })
  );
}

// The first request may be answered by the HTTP cache, which usually still holds what the page just
// loaded, so installing costs no extra download. A CDN edge can keep serving the previous
// index.html for a few minutes after a deploy; a copy that does not match is requested again under
// a query string the CDN has not cached.
async function fetchShellFile(url, version) {
  for (const request of [new Request(url), new Request(`${url}?v=${version}`, { cache: 'reload' })]) {
    const response = await fetch(request).catch(() => null);
    if (!response || !response.ok) continue;
    const body = await response.arrayBuffer();
    if ((await sha256Hex(body)).startsWith(version)) return { body, headers: response.headers };
  }
  throw new Error(`App shell file ${url} does not match version ${version}`);
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith(CACHE_PREFIX) && k !== SHELL_CACHE && k !== RESORT_CACHE)
          .map((k) => caches.delete(k))
      )
    )
      .then(() => migrateUnversionedResortFiles().catch(() => {}))
      .then(() => self.clients.claim())
  );
});

// The previous app version cached resort files without ?v=. Copies whose sha256 matches the cached
// manifest move to their versioned keys, and a resort whose required files are all present gets an
// offline record, so resorts saved for offline use stay available after the upgrade. The unversioned
// copies are then deleted; copies from other builds cannot be matched to the rest of their set.
async function migrateUnversionedResortFiles() {
  const cache = await caches.open(RESORT_CACHE);
  const manifestRes = await cache.match(scopedUrl('resorts/manifest.json'), MATCH);
  const manifest = manifestRes ? await manifestRes.json().catch(() => null) : null;
  if (!manifest || !Array.isArray(manifest.resorts)) return;
  const filesById = new Map(manifest.resorts.map((resort) => [resort.id, resort.files || {}]));
  const migrated = new Set();

  for (const request of await cache.keys()) {
    const url = new URL(request.url);
    const match = RESORT_FILE_PATH.exec(url.pathname);
    if (!match || url.searchParams.has('v')) continue;
    const resortId = decodeURIComponent(match[1]);
    const version = filesById.get(resortId)?.[decodeURIComponent(match[2])]?.sha256;
    if (version) {
      const key = `${url.origin}${url.pathname}?v=${version}`;
      if (await cache.match(key, MATCH)) {
        migrated.add(resortId);
      } else {
        const legacy = await cache.match(request, MATCH);
        const body = legacy ? await legacy.arrayBuffer() : null;
        if (body && (await sha256Hex(body)).startsWith(version)) {
          await cache.put(key, new Response(body, { status: 200, headers: decodedHeaders(legacy.headers, body.byteLength) }));
          migrated.add(resortId);
        }
      }
    }
    await cache.delete(request, MATCH);
  }

  for (const resortId of migrated) {
    const files = filesById.get(resortId);
    const recordKey = scopedUrl(`__offline__/resorts/${resortId}.json`);
    if (await cache.match(recordKey)) continue;
    const required = ['resort.json', 'terrain.glb', 'albedo.webp', 'slope.webp'];
    const present = await Promise.all(
      required.map((name) =>
        files[name]?.sha256 ? cache.match(scopedUrl(`resorts/${resortId}/${name}?v=${files[name].sha256}`), MATCH) : null
      )
    );
    if (present.every(Boolean)) {
      const body = JSON.stringify({ files, savedAt: new Date().toISOString() });
      await cache.put(recordKey, new Response(body, { headers: { 'content-type': 'application/json' } }));
    }
  }
}

function scopedUrl(path) {
  return new URL(path, self.registration.scope).href;
}

function isStartPage(url) {
  const scopePath = new URL(self.registration.scope).pathname;
  return url.pathname === scopePath || url.pathname === `${scopePath}index.html`;
}

async function matchShellFile(key) {
  const cache = await caches.open(SHELL_CACHE);
  return cache.match(key, MATCH);
}

function decodedHeaders(source, byteLength) {
  const headers = new Headers(source);
  headers.delete('content-encoding');
  headers.set('content-length', String(byteLength));
  return headers;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-first for manifest.json: it lists the current version of every resort file
  if (url.pathname.endsWith('/resorts/manifest.json')) {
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

  // Resort files (resort.json, terrain.glb, *.webp) for offline mountain use
  if (RESORT_FILE_PATH.test(url.pathname)) {
    const version = url.searchParams.get('v');
    event.respondWith(
      version && VERSION_PATTERN.test(version)
        ? respondWithVersionedResortFile(event, url, version)
        : respondWithUnversionedResortFile(req, url)
    );
    return;
  }

  // App shell. Opening the app asks the network first so a deploy shows up right away; offline, the
  // start page falls back to the precached index.html. Precached files belong to the same build as
  // this worker and hashed bundles never change, so their cached copy is served first. Nothing is
  // cached here: only a complete install writes the shell cache, so it never mixes two builds.
  if (req.mode === 'navigate') {
    if (!isStartPage(url)) return;
    event.respondWith(
      fetch(req).catch(async (err) => {
        const cached = await matchShellFile(scopedUrl('index.html'));
        if (cached) return cached;
        throw err;
      })
    );
    return;
  }
  const shellKey = `${url.origin}${url.pathname}`;
  if (!url.search && SHELL_URLS.has(shellKey)) {
    event.respondWith(matchShellFile(shellKey).then((cached) => cached || fetch(req)));
  }
  // Anything else goes to the network as if there were no service worker
});

// A versioned URL always names the same bytes, so a cached copy is served without revalidation.
// Network copies are cached only after their sha256 matches the version.
async function respondWithVersionedResortFile(event, url, version) {
  const cache = await caches.open(RESORT_CACHE);
  const key = `${url.origin}${url.pathname}?v=${version}`;
  // An unversioned copy left by the previous service worker is no longer needed once this page
  // asks for versioned files; the page has already moved matching copies to versioned keys
  event.waitUntil(cache.delete(`${url.origin}${url.pathname}`, MATCH));
  const cached = await cache.match(key, MATCH);
  if (cached) return cached;

  // no-cache revalidates any copy in the browser's HTTP cache, so a stale file that a CDN edge
  // served under this URL right after a deploy is not reused once the edge has the new file
  const response = await fetch(new Request(event.request, { cache: 'no-cache' }));
  if (!response.ok || !response.body) return response;

  let settle = () => {};
  event.waitUntil(new Promise((resolve) => { settle = resolve; }));
  return verifiedResponse(response, version, (body) => {
    if (!body) {
      settle();
      return;
    }
    const copy = new Response(body, { status: 200, headers: decodedHeaders(response.headers, body.byteLength) });
    cache.put(key, copy).then(settle, settle);
  });
}

// Requests without ?v= come from a page that has no manifest or still runs the previous app
// version. Prefer the network. Offline, serve the resort's recorded offline set so every file comes
// from the same build, then any unversioned copy.
async function respondWithUnversionedResortFile(req, url) {
  try {
    return await fetch(req);
  } catch (err) {
    const cache = await caches.open(RESORT_CACHE);
    const cached =
      (await matchOfflineSetCopy(cache, url)) || (await cache.match(`${url.origin}${url.pathname}`, MATCH));
    if (cached) return cached;
    throw err;
  }
}

async function matchOfflineSetCopy(cache, url) {
  const match = RESORT_FILE_PATH.exec(url.pathname);
  if (!match) return undefined;
  const record = await cache.match(scopedUrl(`__offline__/resorts/${decodeURIComponent(match[1])}.json`));
  if (!record) return undefined;
  const version = (await record.json().catch(() => null))?.files?.[decodeURIComponent(match[2])]?.sha256;
  return version ? cache.match(`${url.origin}${url.pathname}?v=${version}`, MATCH) : undefined;
}

// Streams the body to the page while keeping a copy, and holds back the last chunk until the
// sha256 has been checked. A file from a different build ends in an error instead of completing.
function verifiedResponse(response, version, onDone) {
  const reader = response.body.getReader();
  const chunks = [];
  let held = null;
  let finished = false;
  const finish = (body) => {
    if (finished) return;
    finished = true;
    onDone(body);
  };

  const body = new ReadableStream({
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            const buffer = await new Blob(chunks).arrayBuffer();
            if (!(await sha256Hex(buffer)).startsWith(version)) {
              throw new TypeError(`Resort file does not match version ${version}`);
            }
            if (held) controller.enqueue(held);
            controller.close();
            finish(buffer);
            return;
          }
          chunks.push(value);
          const previous = held;
          held = value;
          if (previous) {
            controller.enqueue(previous);
            return;
          }
        }
      } catch (err) {
        controller.error(err);
        finish(null);
      }
    },
    cancel(reason) {
      finish(null);
      return reader.cancel(reason);
    },
  });

  // The body is already decoded, and its length is only known once the stream ends
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
