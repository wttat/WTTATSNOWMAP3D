import { describe, expect, it } from 'vitest';
import swSource from '../../public/sw.js?raw';

// Runs public/sw.js against an in-memory Cache API to check the one-time migration of resort files
// cached without ?v= by the previous app version.
const SCOPE = 'https://example.test/app/';

class MemoryCache {
  readonly entries = new Map<string, ArrayBuffer>();

  private key(request: RequestInfo | URL): string {
    const raw = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    return new URL(raw, SCOPE).href;
  }

  async match(request: RequestInfo | URL) {
    const body = this.entries.get(this.key(request));
    return body ? new Response(body.slice(0)) : undefined;
  }

  async put(request: RequestInfo | URL, response: Response) {
    this.entries.set(this.key(request), await response.arrayBuffer());
  }

  async delete(request: RequestInfo | URL) {
    return this.entries.delete(this.key(request));
  }

  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
}

async function sha16(body: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

function loadWorker(cache: MemoryCache) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const scope = {
    registration: { scope: SCOPE },
    location: new URL(`${SCOPE}sw.js`),
    clients: { claim: async () => {} },
    skipWaiting: () => {},
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners[type] = fn;
    },
  };
  const cachesApi = {
    open: async () => cache,
    keys: async () => ['wttatsnowmap3d-v2', 'wttatsnowmap3d-resorts-v2'],
    delete: async () => true,
  };
  new Function('self', 'caches', swSource)(scope, cachesApi);
  return {
    async activate() {
      let done: Promise<unknown> = Promise.resolve();
      listeners.activate({ waitUntil: (p: Promise<unknown>) => (done = p) });
      await done;
    },
  };
}

describe('service worker upgrade migration', () => {
  it('moves verified unversioned copies to versioned keys, records complete resorts, drops the rest', async () => {
    const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    const names = ['resort.json', 'terrain.glb', 'albedo.webp', 'slope.webp', 'satellite.webp'];
    const bodies = Object.fromEntries(names.map((n) => [n, enc(`wanlong ${n}`)]));
    const files: Record<string, { bytes: number; sha256: string }> = {};
    for (const n of names) files[n] = { bytes: bodies[n].byteLength, sha256: await sha16(bodies[n]) };
    const jikeJson = enc('jikepulin resort.json');
    const manifest = {
      resorts: [
        { id: 'wanlong', files },
        { id: 'jikepulin', files: { 'resort.json': { bytes: 1, sha256: await sha16(jikeJson) }, 'terrain.glb': { bytes: 1, sha256: 'ffffffffffffffff' } } },
      ],
    };

    const cache = new MemoryCache();
    await cache.put('resorts/manifest.json', new Response(JSON.stringify(manifest)));
    for (const n of ['resort.json', 'terrain.glb', 'albedo.webp', 'slope.webp']) {
      await cache.put(`resorts/wanlong/${n}`, new Response(bodies[n]));
    }
    await cache.put('resorts/jikepulin/resort.json', new Response(jikeJson));
    await cache.put('resorts/jikepulin/terrain.glb', new Response(enc('terrain from an older build')));

    await loadWorker(cache).activate();

    const keys = [...cache.entries.keys()].map((k) => k.replace(SCOPE, ''));
    expect(keys.filter((k) => /\/resorts\/[^/]+\/[^/?]+$/.test(`/${k}`))).toEqual([]);
    for (const n of ['resort.json', 'terrain.glb', 'albedo.webp', 'slope.webp']) {
      expect(keys).toContain(`resorts/wanlong/${n}?v=${files[n].sha256}`);
    }
    expect(keys).toContain('__offline__/resorts/wanlong.json');
    const record = JSON.parse(new TextDecoder().decode(cache.entries.get(`${SCOPE}__offline__/resorts/wanlong.json`)));
    expect(record.files).toEqual(files);

    // jikepulin: resort.json matches, terrain.glb is from another build, so no offline record
    expect(keys).toContain(`resorts/jikepulin/resort.json?v=${manifest.resorts[1].files['resort.json'].sha256}`);
    expect(keys.some((k) => k.startsWith('resorts/jikepulin/terrain.glb'))).toBe(false);
    expect(keys).not.toContain('__offline__/resorts/jikepulin.json');
  });
});

// The build replaces this expression in sw.js with the list of app shell files
// (scripts/precacheAppShell.ts, whose tests check the placeholder); these tests inject their own list.
const APP_SHELL_PLACEHOLDER = 'self.__APP_SHELL_MANIFEST';

interface AppShellManifest {
  version: string;
  files: { url: string; sha256: string }[];
}
class StoredCache {
  readonly entries = new Map<string, { body: ArrayBuffer; headers: Headers }>();

  private key(request: RequestInfo | URL): string {
    const raw = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    return new URL(raw, SCOPE).href;
  }

  async match(request: RequestInfo | URL) {
    const entry = this.entries.get(this.key(request));
    return entry ? new Response(entry.body.slice(0), { headers: entry.headers }) : undefined;
  }

  async put(request: RequestInfo | URL, response: Response) {
    this.entries.set(this.key(request), { body: await response.arrayBuffer(), headers: new Headers(response.headers) });
  }

  async delete(request: RequestInfo | URL) {
    return this.entries.delete(this.key(request));
  }

  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
}

class CacheStorageStub {
  readonly stores = new Map<string, StoredCache>();

  async open(name: string) {
    if (!this.stores.has(name)) this.stores.set(name, new StoredCache());
    return this.stores.get(name)!;
  }

  async keys() {
    return [...this.stores.keys()];
  }

  async delete(name: string) {
    return this.stores.delete(name);
  }
}

interface ServedFile {
  body: string;
  type: string;
}

const SHELL: Record<string, ServedFile> = {
  'index.html': { body: '<script type="module" src="./assets/index-abc.js"></script>', type: 'text/html; charset=utf-8' },
  'assets/index-abc.js': { body: 'console.log("app")', type: 'application/javascript; charset=utf-8' },
  'assets/index-abc.css': { body: 'body{margin:0}', type: 'text/css; charset=utf-8' },
  'manifest.webmanifest': { body: '{"name":"WTTATSNOWMAP3D"}', type: 'application/manifest+json' },
};
const SHELL_VERSION = '00000000000000aa';
const SHELL_CACHE = `wttatsnowmap3d-shell-${SHELL_VERSION}`;

async function shellManifest(): Promise<AppShellManifest> {
  const files = [];
  for (const [url, file] of Object.entries(SHELL)) {
    files.push({ url, sha256: await sha16(new TextEncoder().encode(file.body).buffer as ArrayBuffer) });
  }
  return { version: SHELL_VERSION, files };
}

type FakeRequest = { url: string; mode?: string; method?: string; cache?: RequestCache };

function makeServer() {
  const files = new Map<string, ServedFile>(Object.entries(SHELL).map(([url, file]) => [`/app/${url}`, file]));
  files.set('/app/', SHELL['index.html']);
  const server = {
    files,
    // What a CDN edge still serves for the plain URL right after a deploy
    stale: new Map<string, ServedFile>(),
    requests: [] as { url: string; cache?: RequestCache }[],
    online: true,
    fetch: async (input: FakeRequest | string) => {
      const request = typeof input === 'string' ? { url: input } : input;
      const url = new URL(request.url, SCOPE);
      server.requests.push({ url: url.pathname.replace('/app/', '') + url.search, cache: request.cache });
      if (!server.online) throw new TypeError('Failed to fetch');
      const file = (!url.search && server.stale.get(url.pathname)) || server.files.get(url.pathname);
      return file
        ? new Response(file.body, { headers: { 'content-type': file.type, 'content-encoding': 'gzip' } })
        : new Response('not found', { status: 404 });
    },
  };
  return server;
}

async function loadShellWorker(storage = new CacheStorageStub(), server = makeServer()) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const scope = {
    registration: { scope: SCOPE },
    location: new URL(`${SCOPE}sw.js`),
    clients: { claim: async () => {} },
    skipWaiting: () => {},
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners[type] = fn;
    },
  };
  const source = swSource.replace(APP_SHELL_PLACEHOLDER, JSON.stringify(await shellManifest()));
  new Function('self', 'caches', 'fetch', source)(scope, storage, server.fetch);
  const lifecycle = async (type: string) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners[type]({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  return {
    storage,
    server,
    shell: () => storage.stores.get(SHELL_CACHE),
    install: () => lifecycle('install'),
    activate: () => lifecycle('activate'),
    /** Resolves to null when the worker leaves the request to the browser */
    async fetch(request: FakeRequest): Promise<Response | null> {
      let response: Promise<Response> | undefined;
      listeners.fetch({
        request: { method: 'GET', mode: 'cors', ...request },
        respondWith: (p: Promise<Response>) => (response = p),
        waitUntil: () => {},
      });
      return response ? await response : null;
    },
  };
}

describe('app shell precache', () => {
  it('caches every shell file at install under the URL the page requests, with its content type', async () => {
    const worker = await loadShellWorker();
    await worker.install();
    const shell = worker.shell()!;
    expect([...shell.entries.keys()].sort()).toEqual(Object.keys(SHELL).map((url) => `${SCOPE}${url}`).sort());
    for (const [url, file] of Object.entries(SHELL)) {
      const cached = (await shell.match(`${SCOPE}${url}`))!;
      expect(await cached.text()).toBe(file.body);
      expect(cached.headers.get('content-type')).toBe(file.type);
      expect(cached.headers.get('content-encoding')).toBeNull();
    }
    // One plain request per file, which the browser can answer from its HTTP cache
    expect(worker.server.requests).toEqual(Object.keys(SHELL).map((url) => ({ url, cache: 'default' })));
  });

  it('fetches a stale CDN copy again under ?v= past the HTTP cache', async () => {
    const worker = await loadShellWorker();
    worker.server.stale.set('/app/index.html', { body: 'index.html of the previous build', type: 'text/html' });
    await worker.install();
    expect(await (await worker.shell()!.match(`${SCOPE}index.html`))!.text()).toBe(SHELL['index.html'].body);
    const version = (await shellManifest()).files.find((f) => f.url === 'index.html')!.sha256;
    expect(worker.server.requests.filter((r) => r.url.startsWith('index.html'))).toEqual([
      { url: 'index.html', cache: 'default' },
      { url: `index.html?v=${version}`, cache: 'reload' },
    ]);
  });

  it('fails the install when a file never matches, so the previous worker keeps its complete shell', async () => {
    const worker = await loadShellWorker();
    worker.server.files.set('/app/assets/index-abc.js', { body: 'a bundle from another build', type: 'text/javascript' });
    await expect(worker.install()).rejects.toThrow('does not match');
    expect(await worker.shell()!.match(`${SCOPE}assets/index-abc.js`)).toBeUndefined();

    const offline = await loadShellWorker();
    offline.server.online = false;
    await expect(offline.install()).rejects.toThrow('does not match');
  });

  it('deletes caches of earlier app versions on activate, and keeps resort data and other apps', async () => {
    const storage = new CacheStorageStub();
    for (const name of ['wttatsnowmap3d-v2', 'wttatsnowmap3d-shell-00000000000000bb', 'wttatsnowmap3d-resorts-v2', 'another-app-on-github-io']) {
      await storage.open(name);
    }
    const worker = await loadShellWorker(storage);
    await worker.install();
    await worker.activate();
    expect([...storage.stores.keys()].sort()).toEqual(['another-app-on-github-io', 'wttatsnowmap3d-resorts-v2', SHELL_CACHE]);
  });

  it('starts the app offline from the precached shell', async () => {
    const worker = await loadShellWorker();
    await worker.install();
    await worker.activate();
    worker.server.online = false;
    for (const url of [SCOPE, `${SCOPE}index.html`, `${SCOPE}?resort=wanlong`]) {
      const page = await worker.fetch({ url, mode: 'navigate' });
      expect(await page!.text()).toBe(SHELL['index.html'].body);
    }
    for (const url of ['assets/index-abc.js', 'assets/index-abc.css', 'manifest.webmanifest']) {
      const file = await worker.fetch({ url: `${SCOPE}${url}` });
      expect(await file!.text()).toBe(SHELL[url].body);
      expect(file!.headers.get('content-type')).toBe(SHELL[url].type);
    }
    // A page the app does not own is not answered with index.html
    expect(await worker.fetch({ url: `${SCOPE}docs/`, mode: 'navigate' })).toBeNull();
  });

  it('asks the network first for the start page, serves bundles from the precache, and caches nothing at runtime', async () => {
    const worker = await loadShellWorker();
    await worker.install();
    await worker.activate();
    worker.server.requests.length = 0;
    const newBuild = { body: '<script type="module" src="./assets/index-new.js"></script>', type: 'text/html' };
    worker.server.files.set('/app/', newBuild);

    const page = await worker.fetch({ url: SCOPE, mode: 'navigate' });
    expect(await page!.text()).toBe(newBuild.body);
    expect(await (await worker.fetch({ url: `${SCOPE}assets/index-abc.js` }))!.text()).toBe(SHELL['assets/index-abc.js'].body);
    expect(worker.server.requests.map((r) => r.url)).toEqual(['']);
    // The new build's bundle is not in this worker's shell: left to the browser, and not cached
    expect(await worker.fetch({ url: `${SCOPE}assets/index-new.js` })).toBeNull();
    expect(await (await worker.shell()!.match(`${SCOPE}index.html`))!.text()).toBe(SHELL['index.html'].body);
    expect(worker.shell()!.entries.size).toBe(Object.keys(SHELL).length);
  });
});
