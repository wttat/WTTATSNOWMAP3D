import type { ManifestData, ManifestResortEntry, ResortData, ResortId } from '../types/resort';

const RESORT_BASE = './resorts';
const RESORT_CACHE_NAME = 'wttatsnowmap3d-resorts-v2';
// Cache-only keys (never requested over the network) recording each resort's last complete file set.
const OFFLINE_BUNDLE_BASE = './__offline__/resorts';
const CACHE_MATCH: CacheQueryOptions = { ignoreVary: true };
const RESORT_FILE_PATH = /\/resorts\/([^/]+)\/([^/]+)$/;

export type ResortFiles = ManifestResortEntry['files'];
export type ResortFileName = 'resort.json' | 'terrain.glb' | 'albedo.webp' | 'slope.webp' | 'satellite.webp';

/** Files a resort needs to open. satellite.webp is lazy-loaded and optional. */
export const REQUIRED_RESORT_FILES: readonly ResortFileName[] = [
  'resort.json',
  'terrain.glb',
  'albedo.webp',
  'slope.webp',
];
export const ALL_RESORT_FILES: readonly ResortFileName[] = [...REQUIRED_RESORT_FILES, 'satellite.webp'];

export interface ResortAssetUrls {
  json: string;
  glb: string;
  albedo: string;
  slope: string;
  satellite: string;
}

export interface ResortBundle {
  /** Sizes and sha256 versions from manifest.json; null when no manifest is available. */
  files: ResortFiles | null;
  urls: ResortAssetUrls;
}

export interface ResortLoadPlan {
  primary: ResortBundle;
  /** Last complete set in the offline cache, tried only if the primary set fails to load. */
  fallback: ResortBundle | null;
}

/**
 * Appends the manifest sha256 as ?v= so every build of a file has its own cache key. A rebuilt
 * file is fetched fresh, and offline use never combines files from different builds.
 */
export function getResortFileUrl(
  resortId: ResortId,
  fileName: ResortFileName,
  files?: ResortFiles | null
): string {
  const url = `${RESORT_BASE}/${resortId}/${fileName}`;
  const version = files?.[fileName]?.sha256;
  return version ? `${url}?v=${encodeURIComponent(version)}` : url;
}

export function getResortAssetUrls(resortId: ResortId, files?: ResortFiles | null): ResortAssetUrls {
  return {
    json: getResortFileUrl(resortId, 'resort.json', files),
    glb: getResortFileUrl(resortId, 'terrain.glb', files),
    albedo: getResortFileUrl(resortId, 'albedo.webp', files),
    slope: getResortFileUrl(resortId, 'slope.webp', files),
    satellite: getResortFileUrl(resortId, 'satellite.webp', files),
  };
}

const MANIFEST_NETWORK_TIMEOUT_MS = 5000;
const MANIFEST_MAX_AGE_MS = 5 * 60_000;
let manifestInFlight: Promise<ManifestData> | null = null;
const loadedFiles = new Map<ResortId, ResortFiles>();
let networkManifest: { data: ManifestData; fetchedAt: number } | null = null;

/** Concurrent callers share one request; a later call fetches the manifest again. */
export function fetchManifest(): Promise<ManifestData> {
  if (!manifestInFlight) {
    manifestInFlight = requestManifest().finally(() => {
      manifestInFlight = null;
    });
  }
  return manifestInFlight;
}

/**
 * Manifest for loading a resort. Reuses a copy fetched from the network in the last few minutes, so
 * switching resorts adds no request, while a home-screen app resumed after a deploy sees new versions.
 */
export async function loadManifest(): Promise<ManifestData | null> {
  if (networkManifest && Date.now() - networkManifest.fetchedAt < MANIFEST_MAX_AGE_MS) {
    return networkManifest.data;
  }
  try {
    return await fetchManifest();
  } catch {
    return null;
  }
}

async function requestManifest(): Promise<ManifestData> {
  // Query-bust bypasses legacy v1 SW Cache-First on the very first reload; falls back to clean URL offline
  const controller = typeof AbortController === 'undefined' ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), MANIFEST_NETWORK_TIMEOUT_MS) : null;
  try {
    const fresh = await fetch(`${RESORT_BASE}/manifest.json?v=${Date.now()}`, {
      cache: 'no-cache',
      signal: controller?.signal,
    });
    if (fresh.ok) {
      const body = await fresh.text();
      const data = JSON.parse(body) as ManifestData;
      networkManifest = { data, fetchedAt: Date.now() };
      await keepManifestCopy(body);
      return data;
    }
  } catch {
    // Offline or stalled: fall back to the copy the service worker cached
  } finally {
    if (timer) clearTimeout(timer);
  }
  const cached = await readCachedManifest();
  if (cached) return cached;
  const res = await fetch(`${RESORT_BASE}/manifest.json`);
  if (!res.ok) {
    throw new Error(`无法加载雪场清单 (${res.status})`);
  }
  return (await res.json()) as ManifestData;
}

/**
 * The service worker stores the manifest when the request passes through it, but on the first visit
 * the request usually starts before the worker takes over the page. Without this copy, an app opened
 * offline after a single visit would not know the other resorts or their current files.
 */
async function keepManifestCopy(body: string): Promise<void> {
  const cache = await openResortCache();
  if (!cache || typeof location === 'undefined') return;
  try {
    const key = new URL(`${RESORT_BASE}/manifest.json`, location.href).href;
    await cache.put(key, new Response(body, { headers: { 'content-type': 'application/json' } }));
  } catch {
    // Storage full or unavailable: nothing else depends on this copy
  }
}

async function readCachedManifest(): Promise<ManifestData | null> {
  const cache = await openResortCache();
  if (!cache || typeof location === 'undefined') return null;
  try {
    const key = new URL(`${RESORT_BASE}/manifest.json`, location.href).href;
    const res = await cache.match(key, CACHE_MATCH);
    return res ? ((await res.json()) as ManifestData) : null;
  } catch {
    return null;
  }
}

export interface ProgressTracker {
  update: (key: string, loaded: number, total: number) => void;
  setStage: (stage: string) => void;
  finishDownloads: () => void;
}

export function createByteProgressTracker(
  expectedSizes: Record<string, number>,
  onReport: (percent: number, loadedBytes: number, totalBytes: number, stage: string) => void
): ProgressTracker {
  const loadedMap = new Map<string, number>();
  const totalMap = new Map<string, number>(Object.entries(expectedSizes));
  let currentStage = '加载雪场数据…';

  const emit = (maxPercent = 94) => {
    let loaded = 0;
    let total = 0;
    for (const [k, t] of totalMap.entries()) {
      const safeT = Math.max(1, t);
      total += safeT;
      loaded += Math.min(safeT, loadedMap.get(k) ?? 0);
    }
    const rawPct = total > 0 ? Math.round((loaded / total) * maxPercent) : 0;
    onReport(Math.max(0, Math.min(maxPercent, rawPct)), loaded, total, currentStage);
  };

  return {
    update(key, loaded, total) {
      if (total > 0) totalMap.set(key, total);
      loadedMap.set(key, loaded);
      emit(94);
    },
    setStage(stage) {
      currentStage = stage;
      emit(94);
    },
    finishDownloads() {
      for (const [k, t] of totalMap.entries()) {
        loadedMap.set(k, t);
      }
      emit(95);
    },
  };
}

class VersionMismatchError extends Error {}

export async function fetchBufferWithProgress(
  url: string,
  expectedBytes: number,
  onBytes: (loaded: number, total: number) => void
): Promise<ArrayBuffer> {
  try {
    return await fetchBufferOnce(url, expectedBytes, onBytes);
  } catch (err) {
    if (!(err instanceof VersionMismatchError)) throw err;
    // A wrong copy may sit in the offline cache or the HTTP cache: drop it and fetch once more
    const cache = await openResortCache();
    await cache?.delete(url, CACHE_MATCH).catch(() => false);
    return fetchBufferOnce(url, expectedBytes, onBytes, 'reload');
  }
}

async function fetchBufferOnce(
  url: string,
  expectedBytes: number,
  onBytes: (loaded: number, total: number) => void,
  cacheMode?: RequestCache
): Promise<ArrayBuffer> {
  const res = await fetch(url, cacheMode ? { cache: cacheMode } : undefined);
  if (!res.ok) {
    throw new Error(`资源加载失败 ${url} (${res.status})`);
  }
  const headerLen = Number(res.headers.get('content-length') || 0);
  const total = headerLen > 0 ? headerLen : expectedBytes;

  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = await res.arrayBuffer();
    await assertVersion(url, buf);
    onBytes(buf.byteLength, Math.max(total, buf.byteLength));
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onBytes(loaded, Math.max(total, loaded));
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  await assertVersion(url, merged.buffer);
  onBytes(loaded, Math.max(total, loaded));
  return merged.buffer;
}

/**
 * Rejects a body that does not match the ?v= version in its URL. Right after a deploy a CDN edge
 * can still serve the previous file under the new URL, and mixing builds misplaces trails and lifts.
 */
async function assertVersion(url: string, body: ArrayBuffer): Promise<void> {
  const version = new URL(url, 'http://localhost/').searchParams.get('v');
  // crypto.subtle only exists on secure origins; plain-HTTP LAN previews skip the check
  if (!version || !globalThis.crypto?.subtle) return;
  if (!(await matchesVersion(body, version))) {
    throw new VersionMismatchError(`资源版本不一致 ${url}，请稍后重试`);
  }
}

export async function fetchResortData(
  url: string,
  expectedBytes = 220_000,
  onBytes?: (loaded: number, total: number) => void
): Promise<ResortData> {
  if (onBytes) {
    const buf = await fetchBufferWithProgress(url, expectedBytes, onBytes);
    const text = new TextDecoder('utf-8').decode(buf);
    return JSON.parse(text) as ResortData;
  }
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`无法加载雪场数据 (${res.status})`);
  }
  return (await res.json()) as ResortData;
}

/**
 * Chooses which file set to load. The manifest's current set comes first. A different set that
 * is complete in the offline cache becomes the fallback, so a resort still opens offline when the
 * manifest has moved on but the new files were never downloaded.
 */
export async function planResortLoad(
  resortId: ResortId,
  manifestFiles?: ResortFiles | null
): Promise<ResortLoadPlan> {
  const cache = await openResortCache();
  let saved: ResortFiles | null = null;
  if (cache) {
    try {
      if (manifestFiles) await adoptLegacyEntries(cache, resortId, manifestFiles);
      saved = await readOfflineBundle(cache, resortId);
      if (saved && !(await hasCachedFiles(cache, resortId, saved, REQUIRED_RESORT_FILES))) saved = null;
    } catch {
      saved = null;
    }
  }
  const primaryFiles = manifestFiles ?? saved;
  return {
    primary: toBundle(resortId, primaryFiles),
    fallback: saved && !sameVersions(saved, primaryFiles) ? toBundle(resortId, saved) : null,
  };
}

/**
 * Called after a resort opens. Makes sure the required files of the loaded set are cached, records
 * the set as the resort's offline set and removes other versions of its files. Returns whether the
 * whole set, including satellite.webp, is available offline.
 */
export async function rememberLoadedBundle(resortId: ResortId, files: ResortFiles | null): Promise<boolean> {
  if (!files) return false;
  loadedFiles.set(resortId, files);
  const cache = await openResortCache();
  if (!cache) return false;
  try {
    await adoptLegacyEntries(cache, resortId, files);
    if (!(await ensureCachedFiles(cache, resortId, files, REQUIRED_RESORT_FILES))) return false;
    // A resort the user cached in full stays cached in full when a rebuild changes satellite.webp.
    // The record is written first so the set is usable offline even if satellite.webp never arrives.
    const previous = await readOfflineBundle(cache, resortId);
    await writeOfflineBundle(cache, resortId, files);
    if (previous && !sameVersions(previous, files) && (await hasCachedFiles(cache, resortId, previous, ALL_RESORT_FILES))) {
      await ensureCachedFiles(cache, resortId, files, ALL_RESORT_FILES);
    }
    await pruneOtherVersions(cache, resortId, files);
    return await hasCachedFiles(cache, resortId, files, ALL_RESORT_FILES);
  } catch {
    return false;
  }
}

/** The file set the resort was last opened with in this session, used by the offline-cache button. */
export function getLoadedResortFiles(resortId: ResortId): ResortFiles | null {
  return loadedFiles.get(resortId) ?? null;
}

/** Downloads every file of the set, including satellite.webp, and records it as the offline set. */
export async function cacheResortForOffline(resortId: ResortId, files: ResortFiles | null | undefined): Promise<boolean> {
  if (!files) return false;
  const cache = await openResortCache();
  if (!cache) return false;
  try {
    await adoptLegacyEntries(cache, resortId, files);
    if (!(await ensureCachedFiles(cache, resortId, files, ALL_RESORT_FILES))) return false;
    await writeOfflineBundle(cache, resortId, files);
    await pruneOtherVersions(cache, resortId, files);
    return true;
  } catch {
    return false;
  }
}

function toBundle(resortId: ResortId, files: ResortFiles | null): ResortBundle {
  return { files, urls: getResortAssetUrls(resortId, files) };
}

function sameVersions(a: ResortFiles, b: ResortFiles | null): boolean {
  return Boolean(b) && ALL_RESORT_FILES.every((name) => a[name]?.sha256 === b?.[name]?.sha256);
}

async function openResortCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(RESORT_CACHE_NAME);
  } catch {
    return null;
  }
}

async function hasCachedFiles(
  cache: Cache,
  resortId: ResortId,
  files: ResortFiles,
  names: readonly ResortFileName[]
): Promise<boolean> {
  const hits = await Promise.all(
    names.map((name) =>
      files[name] ? cache.match(getResortFileUrl(resortId, name, files), CACHE_MATCH) : undefined
    )
  );
  return hits.every(Boolean);
}

async function ensureCachedFiles(
  cache: Cache,
  resortId: ResortId,
  files: ResortFiles,
  names: readonly ResortFileName[]
): Promise<boolean> {
  const results = await Promise.all(
    names.map(async (name) => {
      const version = files[name]?.sha256;
      if (!version) return false;
      const url = getResortFileUrl(resortId, name, files);
      if (await cache.match(url, CACHE_MATCH)) return true;
      try {
        const res = await fetch(url);
        if (!res.ok) return false;
        const body = await res.arrayBuffer();
        if (!(await matchesVersion(body, version))) return false;
        await cache.put(url, new Response(body, { status: 200, headers: cachedHeaders(res.headers, body.byteLength) }));
        return true;
      } catch {
        return false;
      }
    })
  );
  return results.every(Boolean);
}

/**
 * Earlier app versions cached resort files without ?v=. Copies such an entry to the versioned key
 * when its sha256 matches, so offline resorts survive the upgrade without downloading again.
 */
async function adoptLegacyEntries(cache: Cache, resortId: ResortId, files: ResortFiles): Promise<void> {
  await Promise.all(
    ALL_RESORT_FILES.map(async (name) => {
      const version = files[name]?.sha256;
      if (!version) return;
      const url = getResortFileUrl(resortId, name, files);
      if (await cache.match(url, CACHE_MATCH)) return;
      const legacy = await cache.match(getResortFileUrl(resortId, name), CACHE_MATCH);
      if (!legacy) return;
      const body = await legacy.arrayBuffer();
      if (await matchesVersion(body, version)) {
        await cache.put(url, new Response(body, { status: 200, headers: cachedHeaders(legacy.headers, body.byteLength) }));
      }
    })
  );
}

/**
 * Deletes cached files of other builds of this resort. Copies without ?v= are left alone: until the
 * updated service worker takes over, the previous one still serves them offline. The updated service
 * worker migrates or deletes them.
 */
async function pruneOtherVersions(cache: Cache, resortId: ResortId, files: ResortFiles): Promise<void> {
  const keep = new Set(
    ALL_RESORT_FILES.filter((name) => files[name]).map((name) => `${name}?v=${files[name].sha256}`)
  );
  const keys = await cache.keys();
  await Promise.all(
    keys.map(async (request) => {
      const url = new URL(request.url);
      const match = RESORT_FILE_PATH.exec(url.pathname);
      const version = url.searchParams.get('v');
      if (!match || !version || decodeURIComponent(match[1]) !== resortId) return;
      if (keep.has(`${decodeURIComponent(match[2])}?v=${version}`)) return;
      await cache.delete(request, CACHE_MATCH);
    })
  );
}

async function readOfflineBundle(cache: Cache, resortId: ResortId): Promise<ResortFiles | null> {
  const res = await cache.match(`${OFFLINE_BUNDLE_BASE}/${resortId}.json`);
  if (!res) return null;
  try {
    const record = (await res.json()) as { files?: unknown };
    return isResortFiles(record.files) ? record.files : null;
  } catch {
    return null;
  }
}

async function writeOfflineBundle(cache: Cache, resortId: ResortId, files: ResortFiles): Promise<void> {
  const body = JSON.stringify({ files, savedAt: new Date().toISOString() });
  await cache.put(
    `${OFFLINE_BUNDLE_BASE}/${resortId}.json`,
    new Response(body, { headers: { 'content-type': 'application/json' } })
  );
}

function isResortFiles(value: unknown): value is ResortFiles {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, { bytes?: unknown; sha256?: unknown } | undefined>;
  return REQUIRED_RESORT_FILES.every(
    (name) => typeof record[name]?.sha256 === 'string' && typeof record[name]?.bytes === 'number'
  );
}

/** Cached bodies are already decoded, so content-encoding is dropped and content-length is the real size. */
function cachedHeaders(source: Headers, byteLength: number): Headers {
  const headers = new Headers(source);
  headers.delete('content-encoding');
  headers.set('content-length', String(byteLength));
  return headers;
}

/** Manifest versions are the first 16 hex characters of the file's sha256. */
async function matchesVersion(body: ArrayBuffer, version: string): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return false;
  const digest = new Uint8Array(await subtle.digest('SHA-256', body));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.startsWith(version.toLowerCase());
}

export function registerPwaServiceWorker(): void {
  if (typeof window !== 'undefined' && 'serviceWorker' in navigator && import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Non-fatal in non-HTTPS local preview
      });
    });
  }
}
