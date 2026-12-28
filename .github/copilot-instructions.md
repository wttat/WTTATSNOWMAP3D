# Copilot Instructions — WTTATSNOWMAP3D

This repository hosts **WTTATSNOWMAP3D**, a zero-backend iOS mobile-web / PWA 3D ski resort explorer built with React + TypeScript + Vite + Three.js, deployed statically to GitHub Pages (`https://wttat.github.io/WTTATSNOWMAP3D/`).

## 1. Architecture & Performance Invariants (Do Not Violate)

- **Pure static architecture**: All 3D mountain meshes (`terrain.glb`), textures (`albedo.webp`, `slope.webp`, `satellite.webp`), and precomputed run/lift JSON (`resort.json`) live in `apps/web/public/resorts/<slug>/`. Never introduce a required backend server for core 3D map browsing.
- **Keep Three.js decoupled from React**: All 3D rendering lives in `apps/web/src/engine/`. Never call React `setState` inside `requestAnimationFrame`. Screen-space labels must go through `LabelOverlayManager` (direct DOM `transform` at 60fps).
- **Picking and labels respect terrain occlusion**: `pickFeatureAtScreenPoint` clips polylines to the camera's near/far planes before projecting (never project points behind the camera) and, given `isSightBlocked`, skips candidates hidden by terrain; `LabelOverlayManager` hides labels anchored behind terrain. Both use `TerrainDrape.hidesPoint`, which is exact on the terrain.glb triangles. Keep it off per-frame paths: picking runs once per tap and labels re-cull every 0.22 s.
- **iOS Safari 60fps & Liquid Glass guardrails**:
  - Follows Apple's **Liquid Glass** HIG (iOS 26/27): use grouped `GlassEffectContainer`-style capsules (`.lg-surface` / `.lg-surface-dark`) with concentric radii and specular rim highlights, strictly keeping **at most 4–5 concurrent `backdrop-filter` glass containers** on screen (never put individual blur passes on 15+ separate buttons).
  - Default terrain layer is `'winter'` (`albedo.webp`), switchable to `'satellite'` (lazy-loaded 4096×4096 `satellite.webp` on demand so default winter loads stay lightweight) and `'slope'`.
  - Resort files are requested with `?v=<sha256 prefix from manifest.json>` (`getResortAssetUrls(id, files)` in `bridge/assetLoader.ts`). `sw.js` serves versioned files cache-first, caches them only when the bytes match the version, and offline falls back to the resort's last complete set. Always load `resort.json`, `terrain.glb` and textures from the same manifest entry; never request resort files without a version.
  - The sun timelapse runs in `SceneManager` (`startSunTimelapse`), which reports the hour to the store about 10 times a second. Code that runs per frame (`applySunPosition`, `applyVisualState`) may only change uniforms: never dispose and recreate materials there, and never toggle `castShadow`/`receiveShadow`/`transparent` per frame, since each of those rebuilds shader programs. Fade shadows with `light.shadow.intensity`.
  - The app shell (`index.html`, hashed JS/CSS, `manifest.webmanifest`) is precached at service worker install from a list that `scripts/precacheAppShell.ts` writes into the built `sw.js` in place of `self.__APP_SHELL_MANIFEST`. Keep that expression exactly once in `public/sw.js`, and never cache shell files at runtime: only a complete, verified install may write the shell cache.
  - Solar shadow map uses `renderer.shadowMap.autoUpdate = false` and triggers `needsUpdate = true` only when solar time/date changes (0ms overhead while orbiting).
  - Keep mobile DPR capped at `<= 1.5` (`<= 2` on desktop) in `SceneManager.ts`.
  - Always `dispose()` geometries, materials, and textures on resort switch so only 1 mountain resides in GPU memory.
  - Keep visual `verticalExaggeration` strictly decoupled from reported metrics (all lengths, drops, elevations, slopes, and profiles must be computed from raw unexaggerated DEM elevations).
- **Coordinate System (Zero GCJ-02 Offset)**:
  - All terrain, trails, lifts, spots, satellite textures, and browser `navigator.geolocation` coordinates are strictly **WGS-84** projected into metric local UTM coordinates (`x = easting - originE`, `z = -(northing - originN)`, `y = (elevM - baseElevM) * verticalExaggeration`).
  - `apps/web/src/engine/projection.ts` must mirror `packages/data-pipeline/scripts/build_resorts.py` exactly.
  - iOS `webkitCompassHeading` is relative to magnetic north. Convert it with `magneticDeclinationDeg` (WMM2025, `engine/magneticDeclination.ts`, valid until 2029-12-31) plus `trueNorthGridBearingDeg` before rotating anything in the scene.
  - Compass events arrive 60 times a second: send headings through `subscribeGpsHeading` straight to `SceneManager.setGpsHeading`, never through React state, and never raycast per compass event.
  - `manifest.json` lists each resort's `footprint` (hull of runs and lifts, `scripts/resort_footprint.py`); `validate_bundle.py` recomputes it, and the app uses it to open the resort the user is at when they tap locate.
- **Weather, UV & Wind Display**:
  - Uses live free Open-Meteo (`apps/web/src/bridge/weather.ts`) queried at both summit (`bounds.maxElevM`) and base (`bounds.minElevM`) elevations for 7-day daily + 168h hourly breakdown (including `cloud_cover`, `direct_radiation`, `uv_index`, `uv_index_max`).
  - Wind force is displayed using the **Chinese WMO Beaufort scale (蒲福风级, 0–12级)** with `>= 6级` highlighted as high-wind warning.

## 2. Automated 3D Asset & Texture Pipeline (Cross-Platform)

All 3D models and textures are 100% script-generated (zero manual 3D modeling). All scripts use cross-platform `curl` and work on Windows, macOS, and Linux (including GitHub Cloud Sessions and `.github/workflows/build-resorts.yml`).

### Setup Python environment
```bash
python3 -m venv packages/data-pipeline/.venv
packages/data-pipeline/.venv/bin/pip install -r packages/data-pipeline/requirements.txt
```

### Refresh existing resorts (OpenSkiData + Mapterhorn GLO-30 DEM + 4K Esri Satellite)
```bash
# 1. Stream-extract latest OpenSkiData GeoJSON features into cache/openskidata_resorts.json
python3 packages/data-pipeline/scripts/fetch_openskidata.py

# 2. Fetch Mapterhorn Z12 512px (Copernicus GLO-30, fallback AWS Terrarium Z13) DEM tiles & build
#    terrain.glb (193x193 or 251x251 for >6.5km mega-resorts, uint16 indices), albedo.webp, slope.webp, resort.json, manifest.json
#    Builds go to packages/data-pipeline/cache/staging/ first; published files and manifest.json change only after every requested resort succeeds.
python3 packages/data-pipeline/scripts/build_resorts.py

# 3. Fetch Esri World Imagery Z16/Z17 WGS-84 tiles concurrently & bake 4096px satellite.webp onto exact UTM UVs
python3 packages/data-pipeline/scripts/bake_satellite.py

# 4. Validate all generated bundles (schema, numeric sanity, GLB header, bundle byte budget <= 9.5 MB incl. lazy 4K satellite,
#    manifest bytes/sha256 match the files, terrain.glb extent matches resort.json bounds, no stray files or unlisted resort dirs).
#    CI runs this plus pyflakes on pull requests and before every Pages deploy (.github/workflows/pipeline-checks.yml).
python3 packages/data-pipeline/scripts/validate_bundle.py
```

## 3. Checklist: How to Add a New Ski Resort

1. **Data extraction (`packages/data-pipeline/scripts/fetch_openskidata.py`)**:
   - Add the new slug and OpenSkiData/OSM name keywords to `TARGET_RESORTS`.
   - Add the resort's `(lon_min, lat_min, lon_max, lat_max)` entry to `RESORT_BBOXES`.
2. **Resort override YAML (`packages/data-pipeline/overrides/<slug>.yaml`)**:
   - Create `overrides/<slug>.yaml` following `wanlong.yaml` / `jinshanling.yaml` (`id`, `nameZh`, `nameEn`, `tagline`, `region`, `utmZone`, `verticalExaggeration`, `paddingM`, `nightSkiing`, `liftNameOverrides`, `runOverrides`).
3. **UTM Zone check (`packages/data-pipeline/scripts/build_resorts.py`)**:
   - `utmZone` is parameterized per resort (`lon0 = (utmZone - 1) * 6 - 180 + 3`):
     - Chongli / Chengde / Beijing: **Zone 50N** (`117°E`)
     - Jilin / Heilongjiang: **Zone 52N** (`129°E`)
     - Xinjiang Altay / Urumqi: **Zone 45N** (`87°E`), Koktokay: **Zone 46N** (`93°E`)
   - Add the new `<slug>` to `ALL_RESORT_SLUGS` in `build_resorts.py`.
4. **Run pipeline**: Execute steps 1–4 above (pass `<slug>` to `build_resorts.py` and `bake_satellite.py` to build only the new resort while preserving existing entries in `manifest.json`).
5. **Frontend registration (`apps/web/src/`)**:
   - Add `<slug>` to `RESORT_IDS` in `src/types/resort.ts` to register its type and allow it to be restored on startup.
   - Add the resort entry under its region group (or create a new region group) in `RESORT_REGIONS` inside `src/components/TopHeader.tsx`.
6. **Verify & Deploy**:
   - Run `cd apps/web && npm run typecheck && npm test && npm run build`.
   - Push to `main`: `.github/workflows/deploy-pages.yml` runs typecheck, Vitest, Vite build, and deploys automatically to GitHub Pages.

## 4. Attribution Requirements

Preserve attribution in `apps/web/src/components/InfoModal.tsx` and `manifest.json`:
- OpenSkiData / OpenSkiMap.org & © OpenStreetMap contributors (ODbL)
- Skimap.org, Who's On First
- Mapterhorn (Copernicus GLO-30; fallback AWS Terrain Tiles), Esri World Imagery, Open-Meteo.com (CC BY 4.0)
