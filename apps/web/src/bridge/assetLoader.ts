import type { ManifestData, ResortData, ResortId } from '../types/resort';

const RESORT_BASE = './resorts';
const RESORT_CACHE_NAME = 'wttatsnowmap3d-resorts-v2';

export function getResortAssetUrls(resortId: ResortId) {
  return {
    json: `${RESORT_BASE}/${resortId}/resort.json`,
    glb: `${RESORT_BASE}/${resortId}/terrain.glb`,
    albedo: `${RESORT_BASE}/${resortId}/albedo.webp`,
    slope: `${RESORT_BASE}/${resortId}/slope.webp`,
    satellite: `${RESORT_BASE}/${resortId}/satellite.webp`,
  };
}

export async function fetchManifest(): Promise<ManifestData> {
  // Query-bust bypasses legacy v1 SW Cache-First on the very first reload; falls back to clean URL offline
  try {
    const fresh = await fetch(`${RESORT_BASE}/manifest.json?v=${Date.now()}`, { cache: 'no-cache' });
    if (fresh.ok) {
      return (await fresh.json()) as ManifestData;
    }
  } catch {
    // Offline fallback below
  }
  const res = await fetch(`${RESORT_BASE}/manifest.json`);
  if (!res.ok) {
    throw new Error(`无法加载雪场清单 (${res.status})`);
  }
  return (await res.json()) as ManifestData;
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

export async function fetchBufferWithProgress(
  url: string,
  expectedBytes: number,
  onBytes: (loaded: number, total: number) => void
): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`资源加载失败 ${url} (${res.status})`);
  }
  const headerLen = Number(res.headers.get('content-length') || 0);
  const total = headerLen > 0 ? headerLen : expectedBytes;

  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = await res.arrayBuffer();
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
  onBytes(loaded, Math.max(total, loaded));
  return merged.buffer;
}

export async function fetchResortData(
  resortId: ResortId,
  expectedBytes = 220_000,
  onBytes?: (loaded: number, total: number) => void
): Promise<ResortData> {
  const urls = getResortAssetUrls(resortId);
  if (onBytes) {
    const buf = await fetchBufferWithProgress(urls.json, expectedBytes, onBytes);
    const text = new TextDecoder('utf-8').decode(buf);
    return JSON.parse(text) as ResortData;
  }
  const res = await fetch(urls.json);
  if (!res.ok) {
    throw new Error(`无法加载雪场数据 ${resortId} (${res.status})`);
  }
  return (await res.json()) as ResortData;
}

export async function isResortCachedOffline(resortId: ResortId): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) return false;
  try {
    const cache = await caches.open(RESORT_CACHE_NAME);
    const urls = getResortAssetUrls(resortId);
    const checks = await Promise.all([
      cache.match(urls.json),
      cache.match(urls.glb),
      cache.match(urls.albedo),
      cache.match(urls.satellite),
    ]);
    return checks.every(Boolean);
  } catch {
    return false;
  }
}

export async function cacheResortForOffline(resortId: ResortId): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) return false;
  try {
    const cache = await caches.open(RESORT_CACHE_NAME);
    const urls = Object.values(getResortAssetUrls(resortId)).filter((u): u is string => Boolean(u));
    await Promise.all(
      urls.map(async (u) => {
        const res = await fetch(u);
        if (res.ok) await cache.put(u, res);
      })
    );
    return true;
  } catch {
    return false;
  }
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
