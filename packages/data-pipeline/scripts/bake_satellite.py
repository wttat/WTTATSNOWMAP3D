"""Bake high-res WGS-84 satellite imagery (Esri World Imagery) onto
a resort's exact UTM terrain UV grid so real-world imagery aligns tightly
against 3D trails and ski lifts."""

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
from pathlib import Path

import numpy as np
from PIL import Image

from build_resorts import latlon_to_tile_float, utm_to_latlon_grid

CURL_BIN = shutil.which("curl.exe") or shutil.which("curl") or "curl"
PIPELINE_DIR = Path(__file__).resolve().parent.parent
SAT_CACHE_DIR = PIPELINE_DIR / "cache" / "esri_sat"
OUT_ROOT = PIPELINE_DIR.parent.parent / "apps" / "web" / "public" / "resorts"

ESRI_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
SAT_TEX_SIZE = 4096  # Max iOS Safari WebGL2 single-texture resolution (~0.85-2.4m/px; lazy-loaded on demand)
MAX_Z17_TILES = 650  # Sub-meter Z17 (~0.9m/px) for compact/medium resorts (<= ~5.3km, where 4096px < 1.35m/px)
MAX_Z16_TILES = 700  # High-res Z16 (~1.6-1.8m/px) for large & mega resorts
MAX_WORKERS = 16


def fetch_sat_tile_raw(z: int, x: int, y: int) -> Path:
    z_dir = SAT_CACHE_DIR / str(z)
    z_dir.mkdir(parents=True, exist_ok=True)
    tile_path = z_dir / f"{x}_{y}.jpg"
    if not tile_path.exists() or tile_path.stat().st_size < 1000:
        url = ESRI_URL.format(z=z, x=x, y=y)
        tmp_path = z_dir / f"{x}_{y}.{threading.get_ident()}.tmp"
        res = subprocess.run(
            [CURL_BIN, "-sSL", "--max-time", "25", "-o", str(tmp_path), url],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0 or not tmp_path.exists():
            raise RuntimeError(f"Failed downloading {url}: {res.stderr}")
        os.replace(tmp_path, tile_path)
    return tile_path


def fetch_sat_tile(z: int, x: int, y: int) -> np.ndarray:
    tile_path = fetch_sat_tile_raw(z, x, y)
    # Esri returns a ~2521-byte "Map data not yet available" stub when z exceeds local imagery coverage;
    # fall back cleanly to the parent tile quadrant at z-1 if detected.
    if tile_path.stat().st_size <= 2650 and z > 15:
        parent = fetch_sat_tile(z - 1, x // 2, y // 2)
        qx = (x % 2) * 128
        qy = (y % 2) * 128
        sub = Image.fromarray(parent[qy : qy + 128, qx : qx + 128].astype(np.uint8), mode="RGB")
        return np.asarray(sub.resize((256, 256), Image.Resampling.BILINEAR), dtype=np.float32)
    return np.asarray(Image.open(tile_path).convert("RGB"), dtype=np.float32)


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

    xs = np.linspace(-half_w, half_w, SAT_TEX_SIZE)
    zs = np.linspace(-half_d, half_d, SAT_TEX_SIZE)  # -half_d = North (UV v=0)
    xx, zz = np.meshgrid(xs, zs)
    ee = origin_e + xx
    nn = origin_n - zz

    lat_grid, lon_grid = utm_to_latlon_grid(ee, nn, utm_zone)

    # Pick the sharpest zoom that fits cleanly within tile budget (Z17 -> Z16 -> Z15)
    zoom = 17
    for candidate_z, max_tiles in ((17, MAX_Z17_TILES), (16, MAX_Z16_TILES), (15, 9999)):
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
        f"[sat:{slug}] UTM {utm_zone}N · Baking {SAT_TEX_SIZE}px from {n_tiles} Esri Z{zoom} tiles "
        f"({tx_min}..{tx_max}, {ty_min}..{ty_max})...",
        flush=True,
    )

    mosaic_w = (tx_max - tx_min + 1) * 256
    mosaic_h = (ty_max - ty_min + 1) * 256
    mosaic = np.zeros((mosaic_h, mosaic_w, 3), dtype=np.float32)

    coords = [(tx, ty) for ty in range(ty_min, ty_max + 1) for tx in range(tx_min, tx_max + 1)]
    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
        results = list(pool.map(lambda c: (c[0], c[1], fetch_sat_tile(zoom, c[0], c[1])), coords))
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

    out_path = resort_dir / "satellite.webp"
    Image.fromarray(np.clip(sampled, 0, 255).astype(np.uint8), mode="RGB").save(
        out_path, format="WEBP", quality=80, method=4
    )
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
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")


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
    sync_manifest_satellite_sizes()
