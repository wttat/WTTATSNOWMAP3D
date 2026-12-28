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
