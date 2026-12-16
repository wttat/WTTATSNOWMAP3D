# Copilot Instructions — WTTATSNOWMAP3D

This repository hosts **WTTATSNOWMAP3D**, a zero-backend iOS mobile-web / PWA 3D ski resort explorer built with React + TypeScript + Vite + Three.js, deployed statically to GitHub Pages (`https://wttat.github.io/WTTATSNOWMAP3D/`).

## 1. Architecture & Performance Invariants (Do Not Violate)

- **Pure static architecture**: All 3D mountain meshes (`terrain.glb`), textures (`albedo.webp`, `slope.webp`, `satellite.webp`), and precomputed run/lift JSON (`resort.json`) live in `apps/web/public/resorts/<slug>/`. Never introduce a required backend server for core 3D map browsing.
- **Keep Three.js decoupled from React**: All 3D rendering lives in `apps/web/src/engine/`. Never call React `setState` inside `requestAnimationFrame`. Screen-space labels must go through `LabelOverlayManager` (direct DOM `transform` at 60fps).
- **iOS Safari 60fps & Liquid Glass guardrails**:
  - Follows Apple's **Liquid Glass** HIG (iOS 26/27): use grouped `GlassEffectContainer`-style capsules (`.lg-surface` / `.lg-surface-dark`) with concentric radii and specular rim highlights, strictly keeping **at most 4–5 concurrent `backdrop-filter` glass containers** on screen (never put individual blur passes on 15+ separate buttons).
  - Default terrain layer is `'satellite'` (`satellite.webp`), switchable to `'slope'` and `'winter'`.
  - Keep mobile DPR capped at `<= 1.5` (`<= 2` on desktop) in `SceneManager.ts`.
  - Always `dispose()` geometries, materials, and textures on resort switch so only 1 mountain resides in GPU memory.
  - Keep visual `verticalExaggeration` strictly decoupled from reported metrics (all lengths, drops, elevations, slopes, and profiles must be computed from raw unexaggerated DEM elevations).
- **Coordinate System (Zero GCJ-02 Offset)**:
  - All terrain, trails, lifts, satellite textures, and browser `navigator.geolocation` coordinates are strictly **WGS-84** projected into metric local UTM coordinates (`x = easting - originE`, `z = -(northing - originN)`, `y = (elevM - baseElevM) * verticalExaggeration`).
  - `apps/web/src/engine/projection.ts` must mirror `packages/data-pipeline/scripts/build_resorts.py` exactly.
- **Weather & Wind Display**:
  - Uses live free Open-Meteo (`apps/web/src/bridge/weather.ts`) queried at both summit (`bounds.maxElevM`) and base (`bounds.minElevM`) elevations for 7-day daily + 168h hourly breakdown.
  - Wind force is displayed using the **Chinese WMO Beaufort scale (蒲福风级, 0–12级)** with `>= 6级` highlighted as high-wind warning.

## 2. Automated 3D Asset & Texture Pipeline (Cross-Platform)

All 3D models and textures are 100% script-generated (zero manual 3D modeling). All scripts use cross-platform `curl` and work on Windows, macOS, and Linux (including GitHub Cloud Sessions).

### Setup Python environment
```bash
python3 -m venv packages/data-pipeline/.venv
packages/data-pipeline/.venv/bin/pip install -r packages/data-pipeline/requirements.txt
```

### Refresh all existing resorts (OpenSkiData + DEM + Esri Satellite)
```bash
# 1. Stream-extract latest OpenSkiData GeoJSON features into cache/chongli_openskidata.json
python3 packages/data-pipeline/scripts/fetch_openskidata.py

# 2. Fetch AWS Terrarium DEM tiles & build terrain.glb, albedo.webp, slope.webp, resort.json, manifest.json
python3 packages/data-pipeline/scripts/build_resorts.py

# 3. Fetch Esri World Imagery Z15 WGS-84 tiles & bake 2048px satellite.webp onto exact UTM UVs
python3 packages/data-pipeline/scripts/bake_satellite.py wanlong genting thaiwoo fulong

# 4. Validate all generated bundles (schema, numeric sanity, GLB header, bundle byte budget <= 4.2 MB)
python3 packages/data-pipeline/scripts/validate_bundle.py
```

## 3. Checklist: How to Add a New Ski Resort (e.g. 雪如意, 北大湖, 松花湖, 禾木)

1. **Data extraction (`packages/data-pipeline/scripts/fetch_openskidata.py`)**:
   - Add the new slug and OpenSkiData/OSM name keywords to `TARGET_RESORTS`.
   - Expand `CHONGLI_BBOX` (or switch to per-resort bboxes) if the resort lies outside Chongli (`115.25..115.50°E, 40.85..41.02°N`).
2. **Resort override YAML (`packages/data-pipeline/overrides/<slug>.yaml`)**:
   - Create `overrides/<slug>.yaml` following `wanlong.yaml` (`id`, `nameZh`, `nameEn`, `tagline`, `region`, `verticalExaggeration`, `paddingM`, `nightSkiing`, `liftNameOverrides`, `runOverrides`).
3. **UTM Zone check (`packages/data-pipeline/scripts/build_resorts.py`)**:
   - Chongli / Beijing use **UTM Zone 50N** (`UTM_LON0_DEG = 117.0`).
   - If adding resorts in other Chinese provinces, parameterize `utmZone` per resort (`lon0 = (utmZone - 1) * 6 - 180 + 3`):
     - Jilin (北大湖 / 松花湖 / 长白山): **Zone 52N** (`129°E`)
     - Heilongjiang (亚布力): **Zone 52N** (`129°E`)
     - Xinjiang Altay / Urumqi (禾木吉克普林 / 可可托海 / 将军山 / 丝绸之路): **Zone 45N** (`87°E`)
   - Add the new `<slug>` to the loop in `build_resorts.py`'s `main()`.
4. **Run pipeline**: Execute steps 1–4 above (including `bake_satellite.py <slug>`).
5. **Frontend registration (`apps/web/src/`)**:
   - Add `<slug>` to `ResortId` union in `src/types/resort.ts`.
   - Add the tab entry to `RESORT_TABS` in `src/components/TopHeader.tsx` (and adjust `.resort-segmented` grid columns or make it horizontally scrollable if > 4 resorts).
6. **Verify & Deploy**:
   - Run `cd apps/web && npm run typecheck && npm test && npm run build`.
   - Push to `main`: `.github/workflows/deploy-pages.yml` runs typecheck, Vitest, Vite build, and deploys automatically to GitHub Pages.

## 4. Attribution Requirements

Preserve attribution in `apps/web/src/components/InfoModal.tsx` and `manifest.json`:
- OpenSkiData / OpenSkiMap.org & © OpenStreetMap contributors (ODbL)
- Skimap.org, Who's On First, © Mapterhorn
- AWS Terrain Tiles, Esri World Imagery, Open-Meteo.com (CC BY 4.0)
