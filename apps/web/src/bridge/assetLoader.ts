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

export async function fetchResortData(resortId: ResortId): Promise<ResortData> {
  const urls = getResortAssetUrls(resortId);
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
