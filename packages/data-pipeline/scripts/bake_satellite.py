"""Bake Esri, USGS NAIP, or Copernicus Sentinel-2 imagery onto the terrain's UTM grid."""

from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path

import numpy as np
from PIL import Image

from build_resorts import latlon_to_tile_float, utm_to_latlon_grid, write_text_atomic

CURL_BIN = shutil.which("curl.exe") or shutil.which("curl") or "curl"
PIPELINE_DIR = Path(__file__).resolve().parent.parent
OUT_ROOT = PIPELINE_DIR.parent.parent / "apps" / "web" / "public" / "resorts"

SAT_SOURCES = {
    "esri": (
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        PIPELINE_DIR / "cache" / "esri_sat",
        17,
    ),
    "naip": (
        "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}",
        PIPELINE_DIR / "cache" / "naip_sat",
        16,
    ),
}
SAT_TEX_SIZE = 4096  # Max iOS Safari WebGL2 single-texture resolution (~0.85-2.4m/px; lazy-loaded on demand)
MAX_Z17_TILES = 650  # Sub-meter Z17 (~0.9m/px) for compact/medium resorts (<= ~5.3km, where 4096px < 1.35m/px)
MAX_Z16_TILES = 700  # High-res Z16 (~1.6-1.8m/px) for large & mega resorts
MAX_WORKERS = 16


def fetch_sat_tile_raw(source: str, z: int, x: int, y: int) -> Path:
    url_template, cache_dir, _ = SAT_SOURCES[source]
    z_dir = cache_dir / str(z)
    z_dir.mkdir(parents=True, exist_ok=True)
    tile_path = z_dir / f"{x}_{y}.jpg"
    if not tile_path.exists() or tile_path.stat().st_size < 1000:
        url = url_template.format(z=z, x=x, y=y)
        tmp_path = z_dir / f"{x}_{y}.{threading.get_ident()}.tmp"
        res = subprocess.run(
            [CURL_BIN, "-fsSL", "--retry", "2", "--retry-max-time", "30",
             "--max-time", "25", "-o", str(tmp_path), url],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0 or not tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
            raise RuntimeError(f"Failed downloading {url}: {res.stderr.strip()}")
        os.replace(tmp_path, tile_path)
    return tile_path


def fetch_sat_tile(source: str, z: int, x: int, y: int) -> np.ndarray:
    tile_path = fetch_sat_tile_raw(source, z, x, y)
    # Esri returns a ~2521-byte "Map data not yet available" stub when z exceeds local imagery coverage;
    # fall back cleanly to the parent tile quadrant at z-1 if detected.
    if source == "esri" and tile_path.stat().st_size <= 2650 and z > 15:
        parent = fetch_sat_tile(source, z - 1, x // 2, y // 2)
        qx = (x % 2) * 128
        qy = (y % 2) * 128
        sub = Image.fromarray(parent[qy : qy + 128, qx : qx + 128].astype(np.uint8), mode="RGB")
        return np.asarray(sub.resize((256, 256), Image.Resampling.BILINEAR), dtype=np.float32)
    return np.asarray(Image.open(tile_path).convert("RGB"), dtype=np.float32)


def bake_sentinel2(
    urls: list[str], utm_zone: int, bounds: tuple[float, float, float, float], out_path: Path
) -> None:
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.merge import merge

    left, bottom, right, top = bounds
    dx = (right - left) / (SAT_TEX_SIZE - 1)
    dy = (top - bottom) / (SAT_TEX_SIZE - 1)
    bounds = (left - dx / 2, bottom - dy / 2, right + dx / 2, top + dy / 2)

    # Read only the required windows of the public Cloud-Optimized GeoTIFFs.
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_TIMEOUT="45"), ExitStack() as stack:
        sources = [stack.enter_context(rasterio.open(url)) for url in urls]
        if not sources or any(ds.count < 3 or ds.crs is None or ds.crs.to_epsg() != 32600 + utm_zone for ds in sources):
            raise ValueError(f"Sentinel-2 scenes must be RGB in UTM {utm_zone}N")
        rgb, _ = merge(
            sources, bounds=bounds, res=(dx, dy), indexes=(1, 2, 3),
            resampling=Resampling.bilinear, masked=True,
        )
    if rgb.shape != (3, SAT_TEX_SIZE, SAT_TEX_SIZE) or np.any(np.all(np.ma.getmaskarray(rgb), axis=0)):
        raise ValueError("Sentinel-2 scenes do not cover the full terrain texture")
    Image.fromarray(rgb.filled(0).transpose(1, 2, 0)).save(out_path, "WEBP", quality=80, method=4)


def bake_satellite_for_resort(slug: str) -> None:
    resort_dir = OUT_ROOT / slug
    resort_json = json.loads((resort_dir / "resort.json").read_text(encoding="utf-8"))
    proj = resort_json["projection"]
    bounds = resort_json["bounds"]

    utm_zone = int(proj.get("utmZone", 50))
    origin_e = float(proj["originE"])
    origin_n = float(proj["originN"])
    half_w = float(bounds["widthM"]) * 0.5
    half_d = float(bounds["depthM"]) * 0.5
    out_path = resort_dir / "satellite.webp"
    # Encode next to the target, then rename, so a failed bake never leaves a truncated image.
    tmp_path = resort_dir / ".satellite.webp.tmp"
    source = resort_json.get("satelliteSource", "esri")
    if source == "sentinel2":
        print(f"[sat:{slug}] Baking {SAT_TEX_SIZE}px from Sentinel-2 scenes in UTM {utm_zone}N...", flush=True)
        bake_sentinel2(
            resort_json["satelliteScenes"], utm_zone,
            (origin_e - half_w, origin_n - half_d, origin_e + half_w, origin_n + half_d), tmp_path,
        )
        os.replace(tmp_path, out_path)
        print(f"[sat:{slug}] Wrote {out_path} ({out_path.stat().st_size / 1024:.1f} KB)")
        return
    if source not in SAT_SOURCES:
        raise ValueError(f"Unknown satellite source {source!r} for {slug}")
    _, _, max_zoom = SAT_SOURCES[source]

    xs = np.linspace(-half_w, half_w, SAT_TEX_SIZE)
    zs = np.linspace(-half_d, half_d, SAT_TEX_SIZE)  # -half_d = North (UV v=0)
    xx, zz = np.meshgrid(xs, zs)
    ee = origin_e + xx
    nn = origin_n - zz

    lat_grid, lon_grid = utm_to_latlon_grid(ee, nn, utm_zone)

    # Pick the sharpest zoom that fits cleanly within tile budget (Z17 -> Z16 -> Z15)
    zoom = max_zoom
    for candidate_z, max_tiles in ((17, MAX_Z17_TILES), (16, MAX_Z16_TILES), (15, 9999)):
        if candidate_z > max_zoom:
            continue
        xt_try, yt_try = latlon_to_tile_float(lat_grid, lon_grid, candidate_z)
        tx0, tx1 = int(math.floor(float(xt_try.min()))), int(math.floor(float(xt_try.max())))
        ty0, ty1 = int(math.floor(float(yt_try.min()))), int(math.floor(float(yt_try.max())))
        if (tx1 - tx0 + 1) * (ty1 - ty0 + 1) <= max_tiles:
            zoom = candidate_z
            xt_f, yt_f = xt_try, yt_try
            tx_min, tx_max, ty_min, ty_max = tx0, tx1, ty0, ty1
            break

    n_tiles = (tx_max - tx_min + 1) * (ty_max - ty_min + 1)
    print(
        f"[sat:{slug}] UTM {utm_zone}N · Baking {SAT_TEX_SIZE}px from {n_tiles} {source} Z{zoom} tiles "
        f"({tx_min}..{tx_max}, {ty_min}..{ty_max})...",
        flush=True,
    )

    mosaic_w = (tx_max - tx_min + 1) * 256
    mosaic_h = (ty_max - ty_min + 1) * 256
    mosaic = np.zeros((mosaic_h, mosaic_w, 3), dtype=np.float32)

    coords = [(tx, ty) for ty in range(ty_min, ty_max + 1) for tx in range(tx_min, tx_max + 1)]
    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
        results = list(pool.map(lambda c: (c[0], c[1], fetch_sat_tile(source, zoom, c[0], c[1])), coords))
    for tx, ty, tile in results:
        ox = (tx - tx_min) * 256
        oy = (ty - ty_min) * 256
        mosaic[oy : oy + 256, ox : ox + 256, :] = tile

    px = np.clip((xt_f - tx_min) * 256.0 - 0.5, 0.0, mosaic_w - 1.0001)
    py = np.clip((yt_f - ty_min) * 256.0 - 0.5, 0.0, mosaic_h - 1.0001)

    x0 = np.floor(px).astype(np.int32)
    y0 = np.floor(py).astype(np.int32)
    x1 = np.minimum(x0 + 1, mosaic_w - 1)
    y1 = np.minimum(y0 + 1, mosaic_h - 1)
    fx = (px - x0)[:, :, None]
    fy = (py - y0)[:, :, None]

    sampled = (
        mosaic[y0, x0] * (1.0 - fx) * (1.0 - fy)
        + mosaic[y0, x1] * fx * (1.0 - fy)
        + mosaic[y1, x0] * (1.0 - fx) * fy
        + mosaic[y1, x1] * fx * fy
    )

    Image.fromarray(np.clip(sampled, 0, 255).astype(np.uint8), mode="RGB").save(
        tmp_path, format="WEBP", quality=80, method=4
    )
    os.replace(tmp_path, out_path)
    print(f"[sat:{slug}] Wrote {out_path} ({out_path.stat().st_size / 1024:.1f} KB)")


def sync_manifest_satellite_sizes() -> None:
    manifest_path = OUT_ROOT / "manifest.json"
    if not manifest_path.exists():
        return
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    for entry in manifest.get("resorts", []):
        r_dir = OUT_ROOT / entry["id"]
        sat_path = r_dir / "satellite.webp"
        if sat_path.exists():
            raw = sat_path.read_bytes()
            files = entry.setdefault("files", {})
            files["satellite.webp"] = {
                "bytes": len(raw),
                "sha256": hashlib.sha256(raw).hexdigest()[:16],
            }
            entry["bundleBytes"] = sum(
                int(f["bytes"]) for f in files.values() if isinstance(f, dict) and "bytes" in f
            )
    write_text_atomic(manifest_path, json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    if len(sys.argv) > 1:
        slugs = sys.argv[1:]
    else:
        manifest_path = OUT_ROOT / "manifest.json"
        if manifest_path.exists():
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            slugs = [r["id"] for r in manifest.get("resorts", [])]
        else:
            slugs = ["wanlong"]
    for s in slugs:
        bake_satellite_for_resort(s)
        # Record each new image right away, so a failure on a later resort cannot leave
        # manifest.json describing a satellite.webp that has already been replaced.
        sync_manifest_satellite_sizes()
