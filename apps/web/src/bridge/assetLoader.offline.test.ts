import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResortFiles } from './assetLoader';

const ORIGIN = 'https://example.test/app/';
const CACHE_NAME = 'wttatsnowmap3d-resorts-v2';
const NAMES = ['resort.json', 'terrain.glb', 'albedo.webp', 'slope.webp', 'satellite.webp'] as const;
type FileName = (typeof NAMES)[number];

class MemoryCache {
  readonly entries = new Map<string, { body: ArrayBuffer; headers: Headers }>();

  private key(request: RequestInfo | URL): string {
    const raw = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    return new URL(raw, ORIGIN).href;
  }

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const entry = this.entries.get(this.key(request));
    return entry ? new Response(entry.body.slice(0), { headers: entry.headers }) : undefined;
  }

  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(this.key(request), { body: await response.arrayBuffer(), headers: new Headers(response.headers) });
  }

  async delete(request: RequestInfo | URL): Promise<boolean> {
    return this.entries.delete(this.key(request));
  }

  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
}

function bytesOf(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

async function shaOf(body: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

/** A build of one resort: file bodies plus the manifest entry describing them. */
async function makeBuild(resortId: string, tag: string) {
  const bodies = {} as Record<FileName, ArrayBuffer>;
  const files = {} as ResortFiles;
  for (const name of NAMES) {
    bodies[name] = name === 'resort.json' ? bytesOf(JSON.stringify({ id: resortId, tag })) : bytesOf(`${name}:${tag}`);
    files[name] = { bytes: bodies[name].byteLength, sha256: await shaOf(bodies[name]) };
  }
  return { bodies, files };
}

type Build = Awaited<ReturnType<typeof makeBuild>>;

let cache: MemoryCache;
let server: Map<string, ArrayBuffer>;
let online: boolean;
let fetchCalls: string[];

function serve(resortId: string, build: Build) {
  for (const name of NAMES) server.set(`/app/resorts/${resortId}/${name}`, build.bodies[name]);
}

async function seedCache(url: string, body: ArrayBuffer) {
  await cache.put(url, new Response(body));
}

beforeEach(() => {
  cache = new MemoryCache();
  server = new Map();
  online = true;
  fetchCalls = [];
  vi.stubGlobal('location', new URL(ORIGIN));
  vi.stubGlobal('caches', {
    open: async (name: string) => {
      expect(name).toBe(CACHE_NAME);
      return cache;
    },
  });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, ORIGIN);
    fetchCalls.push(url.pathname + url.search);
    if (!online) throw new TypeError('Failed to fetch');
    const body = server.get(url.pathname);
    return body
      ? new Response(body.slice(0), { status: 200, headers: { 'content-encoding': 'gzip', 'content-length': '7' } })
      : new Response('not found', { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function loader() {
  return import('./assetLoader');
}

describe('versioned resort asset URLs', () => {
  it('appends the manifest sha256 so each build of a file has its own cache key', async () => {
    const { getResortAssetUrls } = await loader();
    const { files } = await makeBuild('wanlong', 'a');
    const urls = getResortAssetUrls('wanlong', files);
    expect(urls.glb).toBe(`./resorts/wanlong/terrain.glb?v=${files['terrain.glb'].sha256}`);
    expect(urls.json).toBe(`./resorts/wanlong/resort.json?v=${files['resort.json'].sha256}`);
    expect(getResortAssetUrls('wanlong').glb).toBe('./resorts/wanlong/terrain.glb');
  });
});

describe('offline file sets', () => {
  it('records the loaded set, prunes other versions and reports full offline availability', async () => {
    const { getResortFileUrl, rememberLoadedBundle, planResortLoad } = await loader();
    const oldBuild = await makeBuild('jikepulin', 'old');
    const newBuild = await makeBuild('jikepulin', 'new');
    serve('jikepulin', newBuild);
    for (const name of NAMES) {
      await seedCache(getResortFileUrl('jikepulin', name, oldBuild.files), oldBuild.bodies[name]);
    }
    await seedCache(getResortFileUrl('wanlong', 'terrain.glb', (await makeBuild('wanlong', 'x')).files), bytesOf('other'));

    // Opening the new build fetches its required files; satellite.webp was never viewed
    expect(await rememberLoadedBundle('jikepulin', newBuild.files)).toBe(false);
    const keys = [...cache.entries.keys()].filter((k) => k.includes('/resorts/jikepulin/'));
    expect(keys.sort()).toEqual(
      ['resort.json', 'terrain.glb', 'albedo.webp', 'slope.webp']
        .map((name) => new URL(getResortFileUrl('jikepulin', name as FileName, newBuild.files), ORIGIN).href)
        .sort()
    );
    expect([...cache.entries.keys()].some((k) => k.includes('/resorts/wanlong/'))).toBe(true);
    await seedCache('./resorts/jikepulin/terrain.glb', oldBuild.bodies['terrain.glb']);
    await rememberLoadedBundle('jikepulin', newBuild.files);
    expect(await cache.match('./resorts/jikepulin/terrain.glb')).toBeDefined();
    await cache.delete('./resorts/jikepulin/terrain.glb');
    const stored = cache.entries.get(new URL(getResortFileUrl('jikepulin', 'terrain.glb', newBuild.files), ORIGIN).href);
    expect(stored?.headers.get('content-encoding')).toBeNull();
    expect(stored?.headers.get('content-length')).toBe(String(newBuild.files['terrain.glb'].bytes));

    const plan = await planResortLoad('jikepulin', newBuild.files);
    expect(plan.primary.files).toEqual(newBuild.files);
    expect(plan.fallback).toBeNull();
  });

  it('keeps the previous complete set as the fallback when the manifest moves ahead offline', async () => {
    const { getResortFileUrl, rememberLoadedBundle, planResortLoad } = await loader();
    const oldBuild = await makeBuild('jikepulin', 'old');
    const newBuild = await makeBuild('jikepulin', 'new');
    serve('jikepulin', oldBuild);
    expect(await rememberLoadedBundle('jikepulin', oldBuild.files)).toBe(false);

    online = false;
    const plan = await planResortLoad('jikepulin', newBuild.files);
    expect(plan.primary.urls.glb).toBe(getResortFileUrl('jikepulin', 'terrain.glb', newBuild.files));
    expect(plan.fallback?.files).toEqual(oldBuild.files);
    expect(plan.fallback?.urls.json).toBe(getResortFileUrl('jikepulin', 'resort.json', oldBuild.files));
    expect(plan.fallback?.urls.glb).toBe(getResortFileUrl('jikepulin', 'terrain.glb', oldBuild.files));

    // Without a manifest at all, the saved set becomes the primary set
    const noManifest = await planResortLoad('jikepulin', null);
    expect(noManifest.primary.files).toEqual(oldBuild.files);
    expect(noManifest.fallback).toBeNull();
  });

  it('drops a saved set whose required files are no longer cached', async () => {
    const { getResortFileUrl, rememberLoadedBundle, planResortLoad } = await loader();
    const oldBuild = await makeBuild('jikepulin', 'old');
    serve('jikepulin', oldBuild);
    await rememberLoadedBundle('jikepulin', oldBuild.files);
    await cache.delete(getResortFileUrl('jikepulin', 'terrain.glb', oldBuild.files));

    const plan = await planResortLoad('jikepulin', (await makeBuild('jikepulin', 'new')).files);
    expect(plan.fallback).toBeNull();
  });

  it('adopts files cached without ?v= by the previous app version when their sha256 matches', async () => {
    const { getResortFileUrl, planResortLoad } = await loader();
    const build = await makeBuild('wanlong', 'current');
    for (const name of NAMES) await seedCache(`./resorts/wanlong/${name}`, build.bodies[name]);
    await seedCache('./resorts/wanlong/terrain.glb', bytesOf('rebuilt since it was cached'));

    online = false;
    await planResortLoad('wanlong', build.files);
    // The previous service worker may still be active and reads these, so the page keeps them
    expect(await cache.match('./resorts/wanlong/resort.json')).toBeDefined();
    for (const name of NAMES) {
      const hit = await cache.match(getResortFileUrl('wanlong', name, build.files));
      if (name === 'terrain.glb') {
        expect(hit).toBeUndefined();
      } else {
        expect(hit).toBeDefined();
      }
    }
    expect(fetchCalls).toEqual([]);
  });

  it('refuses to cache a downloaded file whose sha256 does not match its version', async () => {
    const { cacheResortForOffline, getResortFileUrl } = await loader();
    const build = await makeBuild('wanlong', 'a');
    serve('wanlong', build);
    server.set('/app/resorts/wanlong/albedo.webp', bytesOf('a file from another build'));

    expect(await cacheResortForOffline('wanlong', build.files)).toBe(false);
    expect(await cache.match(getResortFileUrl('wanlong', 'albedo.webp', build.files))).toBeUndefined();
    expect(await cache.match('./__offline__/resorts/wanlong.json')).toBeUndefined();
  });

  it('caches satellite.webp too when the user saves a resort for offline use, and keeps that across rebuilds', async () => {
    const { cacheResortForOffline, getLoadedResortFiles, getResortFileUrl, rememberLoadedBundle } = await loader();
    const oldBuild = await makeBuild('wanlong', 'old');
    const newBuild = await makeBuild('wanlong', 'new');
    serve('wanlong', oldBuild);
    expect(await cacheResortForOffline('wanlong', oldBuild.files)).toBe(true);
    expect(await cache.match(getResortFileUrl('wanlong', 'satellite.webp', oldBuild.files))).toBeDefined();

    serve('wanlong', newBuild);
    expect(await rememberLoadedBundle('wanlong', newBuild.files)).toBe(true);
    expect(getLoadedResortFiles('wanlong')).toEqual(newBuild.files);
    expect(await cache.match(getResortFileUrl('wanlong', 'satellite.webp', newBuild.files))).toBeDefined();
    expect(await cache.match(getResortFileUrl('wanlong', 'satellite.webp', oldBuild.files))).toBeUndefined();
  });
});

describe('manifest fallback', () => {
  it('uses the manifest cached by the service worker when the network fails', async () => {
    const { fetchManifest } = await loader();
    const manifest = { schemaVersion: '1', builtAt: 'x', attribution: 'a', resorts: [] };
    await seedCache('./resorts/manifest.json', bytesOf(JSON.stringify(manifest)));
    online = false;
    await expect(fetchManifest()).resolves.toEqual(manifest);
  });
});

describe('downloaded file verification', () => {
  it('rejects a body that does not match the ?v= version in its URL', async () => {
    const { fetchBufferWithProgress, getResortFileUrl } = await loader();
    const build = await makeBuild('wanlong', 'a');
    serve('wanlong', build);
    const good = getResortFileUrl('wanlong', 'terrain.glb', build.files);
    await expect(fetchBufferWithProgress(good, 1, () => {})).resolves.toBeInstanceOf(ArrayBuffer);

    server.set('/app/resorts/wanlong/terrain.glb', bytesOf('stale copy from a CDN edge'));
    await expect(fetchBufferWithProgress(good, 1, () => {})).rejects.toThrow('资源版本不一致');
  });

  it('drops a wrong cached copy and refetches it once past the HTTP cache', async () => {
    const { fetchBufferWithProgress, getResortFileUrl } = await loader();
    const build = await makeBuild('wanlong', 'a');
    serve('wanlong', build);
    const url = getResortFileUrl('wanlong', 'terrain.glb', build.files);
    await seedCache(url, bytesOf('wrong bytes cached by an older service worker'));
    const modes: (string | undefined)[] = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      modes.push(init?.cache);
      const hit = await cache.match(typeof input === 'string' ? input : String(input));
      return hit ?? realFetch(input, init);
    });

    const body = await fetchBufferWithProgress(url, 1, () => {});
    expect(new TextDecoder().decode(body)).toBe('terrain.glb:a');
    expect(modes).toEqual([undefined, 'reload']);
    expect(await cache.match(url)).toBeUndefined();
  });
});

describe('manifest cached from the page', () => {
  it('keeps a copy of the fetched manifest, so an app opened offline after one visit finds it', async () => {
    const manifest = { schemaVersion: '1', builtAt: 'x', attribution: 'a', resorts: [] };
    server.set('/app/resorts/manifest.json', bytesOf(JSON.stringify(manifest)));
    const firstVisit = await loader();
    await expect(firstVisit.fetchManifest()).resolves.toEqual(manifest);
    expect(await (await cache.match('./resorts/manifest.json'))?.json()).toEqual(manifest);

    vi.resetModules();
    online = false;
    const offlineStart = await loader();
    await expect(offlineStart.fetchManifest()).resolves.toEqual(manifest);
  });
});

describe('which resorts open without a network', () => {
  it('counts a resort once its required files are cached, satellite.webp or not', async () => {
    const { isResortAvailableOffline, listOfflineResorts, rememberLoadedBundle } = await loader();
    const wanlong = await makeBuild('wanlong', 'a');
    serve('wanlong', wanlong);
    expect(await isResortAvailableOffline('wanlong')).toBe(false);

    // Opening a resort caches its required files; satellite.webp was never viewed
    expect(await rememberLoadedBundle('wanlong', wanlong.files)).toBe(false);
    expect(await isResortAvailableOffline('wanlong')).toBe(true);
    expect(await isResortAvailableOffline('genting')).toBe(false);
    expect(await listOfflineResorts(['genting', 'wanlong', 'thaiwoo'])).toEqual(['wanlong']);

    // A cache that lost a required file no longer counts
    await cache.delete(`./resorts/wanlong/terrain.glb?v=${wanlong.files['terrain.glb'].sha256}`);
    expect(await isResortAvailableOffline('wanlong')).toBe(false);
  });

  it('only rules a resort out when the browser reports no network', async () => {
    const { canOpenResortNow, rememberLoadedBundle } = await loader();
    const wanlong = await makeBuild('wanlong', 'a');
    serve('wanlong', wanlong);
    await rememberLoadedBundle('wanlong', wanlong.files);

    vi.stubGlobal('navigator', { onLine: true });
    expect(await canOpenResortNow('genting')).toBe(true);
    vi.stubGlobal('navigator', { onLine: false });
    expect(await canOpenResortNow('genting')).toBe(false);
    expect(await canOpenResortNow('wanlong')).toBe(true);
  });

  it('explains a failed load in words', async () => {
    const { describeLoadError } = await loader();
    const { NetworkError, httpError } = await import('./network');
    expect(describeLoadError(new NetworkError('offline', '网络不可用'), false)).toBe('没有网络，这个雪场也还没离线缓存');
    expect(describeLoadError(new NetworkError('stalled', '网络太慢，20 秒没有收到数据'), false)).toBe('网络太慢，20 秒没有收到数据');
    expect(describeLoadError(httpError(404), false)).toBe('服务器返回 404，请稍后重试');
    expect(describeLoadError(new Error('雪场数据不匹配 (genting)'), true)).toBe('雪场数据不匹配 (genting)');
  });

  it('stops saving a resort for offline use when the downloads stall, keeping what arrived', async () => {
    const { cacheResortForOffline, getResortFileUrl, STALL_TIMEOUT_MS } = await loader();
    const wanlong = await makeBuild('wanlong', 'a');
    serve('wanlong', wanlong);
    const realFetch = globalThis.fetch;
    // satellite.webp never arrives; the other files do
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('satellite.webp')) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }
      return realFetch(input, init);
    });
    vi.useFakeTimers();
    try {
      const result = cacheResortForOffline('wanlong', wanlong.files);
      await vi.advanceTimersByTimeAsync(STALL_TIMEOUT_MS + 1);
      expect(await result).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    expect(await cache.match(getResortFileUrl('wanlong', 'terrain.glb', wanlong.files))).toBeDefined();
    expect(await cache.match(getResortFileUrl('wanlong', 'satellite.webp', wanlong.files))).toBeUndefined();
  });
});
