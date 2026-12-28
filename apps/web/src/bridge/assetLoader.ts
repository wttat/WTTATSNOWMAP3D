import type { ManifestData, ManifestResortEntry, ResortData, ResortId } from '../types/resort';
import {
  httpError,
  isKnownOffline,
  NetworkError,
  readResponseBody,
  startStallWatchdog,
} from './network';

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
/** A resort file download gives up when no data has arrived for this long. */
export const STALL_TIMEOUT_MS = 20_000;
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
  const watchdog = startStallWatchdog(STALL_TIMEOUT_MS);
  try {
    const res = await fetch(`${RESORT_BASE}/manifest.json`, { signal: watchdog.signal });
    if (!res.ok) {
      throw new Error(`无法加载雪场清单 (${res.status})`);
    }
    return (await res.json()) as ManifestData;
  } catch (err) {
    throw watchdog.translate(err);
  } finally {
    watchdog.dispose();
  }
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

/**
 * Downloads a resort file, reporting decoded bytes. Fails with a NetworkError when the connection
 * is down or no data arrives for STALL_TIMEOUT_MS; aborting `signal` cancels the download.
 */
export async function fetchBufferWithProgress(
  url: string,
  expectedBytes: number,
  onBytes: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  try {
    return await fetchBufferOnce(url, expectedBytes, onBytes, undefined, signal);
  } catch (err) {
    if (!(err instanceof VersionMismatchError)) throw err;
    // A wrong copy may sit in the offline cache or the HTTP cache: drop it and fetch once more
    const cache = await openResortCache();
    await cache?.delete(url, CACHE_MATCH).catch(() => false);
    return fetchBufferOnce(url, expectedBytes, onBytes, 'reload', signal);
  }
}

async function fetchBufferOnce(
  url: string,
  expectedBytes: number,
  onBytes: (loaded: number, total: number) => void,
  cacheMode?: RequestCache,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  const watchdog = startStallWatchdog(STALL_TIMEOUT_MS, signal);
  let body: ArrayBuffer;
  let total = expectedBytes;
  try {
    const res = await fetch(url, cacheMode ? { cache: cacheMode, signal: watchdog.signal } : { signal: watchdog.signal });
    watchdog.kick();
    if (!res.ok) throw httpError(res.status);
    total = progressTotal(res, expectedBytes);
    body = await readResponseBody(res, watchdog, (loaded) => onBytes(loaded, Math.max(total, loaded)));
  } catch (err) {
    throw watchdog.translate(err);
  } finally {
    watchdog.dispose();
  }
  await assertVersion(url, body);
  onBytes(body.byteLength, Math.max(total, body.byteLength));
  return body;
}

/**
 * Bytes the progress bar should expect from a response. With gzip, content-length counts the
 * compressed bytes while the reader counts decoded ones, so every file looked finished early and
 * the bar sat at its cap; the manifest's decoded size is used instead.
 */
function progressTotal(res: Response, expectedBytes: number): number {
  const encoding = res.headers.get('content-encoding');
  const headerLen = Number(res.headers.get('content-length') || 0);
  return headerLen > 0 && (!encoding || encoding === 'identity') ? headerLen : expectedBytes;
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
  onBytes?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<ResortData> {
  const buf = await fetchBufferWithProgress(url, expectedBytes, onBytes ?? (() => {}), signal);
  return JSON.parse(new TextDecoder('utf-8').decode(buf)) as ResortData;
}

/**
 * Whether the resort opens without a network: it has a recorded offline set whose required files
 * are all in the cache. Every resort opened once has one; satellite.webp is not needed to open.
 */
export async function isResortAvailableOffline(resortId: ResortId): Promise<boolean> {
  const cache = await openResortCache();
  if (!cache) return false;
  try {
    const saved = await readOfflineBundle(cache, resortId);
    return saved !== null && (await hasCachedFiles(cache, resortId, saved, REQUIRED_RESORT_FILES));
  } catch {
    return false;
  }
}

export async function listOfflineResorts(resortIds: readonly ResortId[]): Promise<ResortId[]> {
  const available = await Promise.all(resortIds.map((id) => isResortAvailableOffline(id)));
  return resortIds.filter((_, i) => available[i]);
}

/**
 * Whether opening the resort now can work. Without a network only resorts with an offline set
 * open. navigator.onLine is only trusted when it reports offline, so with a connection that carries
 * no data this returns true and the load itself fails.
 */
export async function canOpenResortNow(resortId: ResortId): Promise<boolean> {
  return !isKnownOffline() || (await isResortAvailableOffline(resortId));
}

/** Why a resort did not open, in words for the error overlay and notices. */
export function describeLoadError(err: unknown, availableOffline: boolean): string {
  if (err instanceof NetworkError) {
    if (err.kind === 'offline') {
      return availableOffline ? '读取离线缓存失败' : '没有网络，这个雪场也还没离线缓存';
    }
    if (err.kind === 'stalled') return err.message;
    return `${err.message}，请稍后重试`;
  }
  return err instanceof Error && err.message ? err.message : '加载 3D 场景失败';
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
      const copy = await downloadVerified(url, version);
      if (!copy) return false;
      await cache.put(url, copy);
      return true;
    })
  );
  return results.every(Boolean);
}

/** A cacheable copy of the file, or null when it cannot be downloaded or does not match its version. */
async function downloadVerified(url: string, version: string): Promise<Response | null> {
  const watchdog = startStallWatchdog(STALL_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: watchdog.signal });
    watchdog.kick();
    if (!res.ok) return null;
    const body = await readResponseBody(res, watchdog);
    watchdog.dispose();
    if (!(await matchesVersion(body, version))) return null;
    return new Response(body, { status: 200, headers: cachedHeaders(res.headers, body.byteLength) });
  } catch {
    return null;
  } finally {
    watchdog.dispose();
  }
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
