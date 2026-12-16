"""Bake high-res WGS-84 satellite imagery (Esri World Imagery) onto
a resort's exact UTM terrain UV grid so real-world imagery aligns tightly
against 3D trails and ski lifts."""

from __future__ import annotations

import hashlib
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from build_resorts import latlon_to_tile_float, utm_to_latlon_grid

CURL_BIN = shutil.which("curl.exe") or shutil.which("curl") or "curl"
PIPELINE_DIR = Path(__file__).resolve().parent.parent
SAT_CACHE_DIR = PIPELINE_DIR / "cache" / "esri_sat"
OUT_ROOT = PIPELINE_DIR.parent.parent / "apps" / "web" / "public" / "resorts"

ESRI_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
SAT_ZOOM = 15
SAT_TEX_SIZE = 2048  # Crisp ~2.5m/px over a 5.2km resort; ~350-550 KB as WebP
MAX_Z15_TILES = 225  # Step down to Z14 on extra-wide mountains (> ~10 km)


def fetch_sat_tile(z: int, x: int, y: int) -> np.ndarray:
    z_dir = SAT_CACHE_DIR / str(z)
    z_dir.mkdir(parents=True, exist_ok=True)
    tile_path = z_dir / f"{x}_{y}.jpg"
    if not tile_path.exists() or tile_path.stat().st_size < 1000:
        url = ESRI_URL.format(z=z, x=x, y=y)
        res = subprocess.run(
            [CURL_BIN, "-sSL", "--max-time", "25", "-o", str(tile_path), url],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0 or not tile_path.exists():
            raise RuntimeError(f"Failed downloading {url}: {res.stderr}")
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
    zoom = SAT_ZOOM
    xt_f, yt_f = latlon_to_tile_float(lat_grid, lon_grid, zoom)

    tx_min = int(math.floor(float(xt_f.min())))
    tx_max = int(math.floor(float(xt_f.max())))
    ty_min = int(math.floor(float(yt_f.min())))
    ty_max = int(math.floor(float(yt_f.max())))
    n_tiles = (tx_max - tx_min + 1) * (ty_max - ty_min + 1)

    if n_tiles > MAX_Z15_TILES and zoom > 14:
        zoom = 14
        xt_f, yt_f = latlon_to_tile_float(lat_grid, lon_grid, zoom)
        tx_min = int(math.floor(float(xt_f.min())))
        tx_max = int(math.floor(float(xt_f.max())))
        ty_min = int(math.floor(float(yt_f.min())))
        ty_max = int(math.floor(float(yt_f.max())))
        n_tiles = (tx_max - tx_min + 1) * (ty_max - ty_min + 1)

    print(
        f"[sat:{slug}] UTM {utm_zone}N · Downloading/loading {n_tiles} Esri Z{zoom} tiles "
        f"({tx_min}..{tx_max}, {ty_min}..{ty_max})...",
        flush=True,
    )

    mosaic_w = (tx_max - tx_min + 1) * 256
    mosaic_h = (ty_max - ty_min + 1) * 256
    mosaic = np.zeros((mosaic_h, mosaic_w, 3), dtype=np.float32)

    for ty in range(ty_min, ty_max + 1):
        for tx in range(tx_min, tx_max + 1):
            tile = fetch_sat_tile(zoom, tx, ty)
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
        out_path, format="WEBP", quality=82, method=5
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
