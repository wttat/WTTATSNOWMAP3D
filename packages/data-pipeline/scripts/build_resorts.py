"""Build 3D terrain (.glb + winter albedo & slope heatmap WebP) and resort.json
bundles for configured ski resorts.

Inputs:
  - packages/data-pipeline/cache/openskidata_resorts.json  (from fetch_openskidata.py)
  - packages/data-pipeline/overrides/<slug>.yaml
  - Mapterhorn zoom-12 (512px Copernicus GLO-30) elevation tiles (with AWS Terrarium Z13 fallback)

Outputs (to apps/web/public/resorts/):
  - manifest.json
  - <slug>/terrain.glb
  - <slug>/albedo.webp
  - <slug>/slope.webp
  - <slug>/resort.json
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path
from typing import Any

import numpy as np
import yaml
from PIL import Image

from resort_footprint import resort_footprint
from resort_schema import SURFACE_LIFT_TYPES

CURL_BIN = shutil.which("curl.exe") or shutil.which("curl") or "curl"
PIPELINE_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = PIPELINE_DIR / "cache"
TILE_CACHE_DIR = CACHE_DIR / "terrarium" / "13"
MAPTERHORN_CACHE_DIR = CACHE_DIR / "mapterhorn" / "12"
OVERRIDES_DIR = PIPELINE_DIR / "overrides"
OUT_ROOT = PIPELINE_DIR.parent.parent / "apps" / "web" / "public" / "resorts"
# Fresh builds are written here first (git-ignored) and only replace published files once
# every requested resort has built successfully.
STAGING_ROOT = CACHE_DIR / "staging"
GENERATED_FILES = ("resort.json", "terrain.glb", "albedo.webp", "slope.webp")
BUNDLE_FILES = (*GENERATED_FILES, "satellite.webp")  # satellite.webp comes from bake_satellite.py

MAPTERHORN_URL = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"
MAPTERHORN_ZOOM = 12  # 512x512 Terrarium-encoded WebP (Copernicus GLO-30, equivalent ground resolution to 256px Z13)
TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
TERRARIUM_ZOOM = 13
GRID_SIZE = 193  # 193x193 vertices -> 73,728 terrain triangles (fast & crisp on iOS)
TEX_SIZE = 1024  # 1024x1024 WebP textures (~80-180 KB each)

# ---------------------------------------------------------------------------
# WGS-84 <-> Multi-Zone UTM North projection (pure math, sub-mm accuracy)
# ---------------------------------------------------------------------------
WGS84_A = 6378137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)
WGS84_EP2 = WGS84_E2 / (1.0 - WGS84_E2)
UTM_K0 = 0.9996


def utm_central_meridian_deg(utm_zone: int) -> float:
    return (utm_zone - 1) * 6.0 - 180.0 + 3.0


def latlon_to_utm(lat_deg: float, lon_deg: float, utm_zone: int = 50) -> tuple[float, float]:
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    lon0 = math.radians(utm_central_meridian_deg(utm_zone))

    sin_lat = math.sin(lat)
    cos_lat = math.cos(lat)
    tan_lat = math.tan(lat)

    n = WGS84_A / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
    t = tan_lat * tan_lat
    c = WGS84_EP2 * cos_lat * cos_lat
    a_coef = cos_lat * (lon - lon0)

    e2 = WGS84_E2
    e4 = e2 * e2
    e6 = e4 * e2
    m = WGS84_A * (
        (1.0 - e2 / 4.0 - 3.0 * e4 / 64.0 - 5.0 * e6 / 256.0) * lat
        - (3.0 * e2 / 8.0 + 3.0 * e4 / 32.0 + 45.0 * e6 / 1024.0) * math.sin(2.0 * lat)
        + (15.0 * e4 / 256.0 + 45.0 * e6 / 1024.0) * math.sin(4.0 * lat)
        - (35.0 * e6 / 3072.0) * math.sin(6.0 * lat)
    )

    easting = 500000.0 + UTM_K0 * n * (
        a_coef
        + (1.0 - t + c) * (a_coef**3) / 6.0
        + (5.0 - 18.0 * t + t * t + 72.0 * c - 58.0 * WGS84_EP2) * (a_coef**5) / 120.0
    )
    northing = UTM_K0 * (
        m
        + n
        * tan_lat
        * (
            a_coef * a_coef / 2.0
            + (5.0 - t + 9.0 * c + 4.0 * c * c) * (a_coef**4) / 24.0
            + (61.0 - 58.0 * t + t * t + 600.0 * c - 330.0 * WGS84_EP2) * (a_coef**6) / 720.0
        )
    )
    return easting, northing


def utm_to_latlon_grid(
    easting: np.ndarray, northing: np.ndarray, utm_zone: int = 50
) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized inverse UTM North -> WGS-84 (lat_deg, lon_deg)."""
    x = easting - 500000.0
    y = northing
    e2 = WGS84_E2
    e4 = e2 * e2
    e6 = e4 * e2
    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))

    m = y / UTM_K0
    mu = m / (WGS84_A * (1.0 - e2 / 4.0 - 3.0 * e4 / 64.0 - 5.0 * e6 / 256.0))
    phi1 = (
        mu
        + (3.0 * e1 / 2.0 - 27.0 * (e1**3) / 32.0) * np.sin(2.0 * mu)
        + (21.0 * e1 * e1 / 16.0 - 55.0 * (e1**4) / 32.0) * np.sin(4.0 * mu)
        + (151.0 * (e1**3) / 96.0) * np.sin(6.0 * mu)
        + (1097.0 * (e1**4) / 512.0) * np.sin(8.0 * mu)
    )

    sin_p = np.sin(phi1)
    cos_p = np.cos(phi1)
    tan_p = np.tan(phi1)
    n1 = WGS84_A / np.sqrt(1.0 - e2 * sin_p * sin_p)
    r1 = WGS84_A * (1.0 - e2) / np.power(1.0 - e2 * sin_p * sin_p, 1.5)
    t1 = tan_p * tan_p
    c1 = WGS84_EP2 * cos_p * cos_p
    d = x / (n1 * UTM_K0)

    lat = phi1 - (n1 * tan_p / r1) * (
        d * d / 2.0
        - (5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * WGS84_EP2) * (d**4) / 24.0
        + (61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1 * t1 - 252.0 * WGS84_EP2 - 3.0 * c1 * c1) * (d**6) / 720.0
    )
    lon = math.radians(utm_central_meridian_deg(utm_zone)) + (
        d
        - (1.0 + 2.0 * t1 + c1) * (d**3) / 6.0
        + (5.0 - 2.0 * c1 + 28.0 * t1 - 3.0 * c1 * c1 + 8.0 * WGS84_EP2 + 24.0 * t1 * t1) * (d**5) / 120.0
    ) / cos_p

    return np.degrees(lat), np.degrees(lon)


def latlon_to_utm50n(lat_deg: float, lon_deg: float) -> tuple[float, float]:
    return latlon_to_utm(lat_deg, lon_deg, 50)


def utm50n_to_latlon_grid(easting: np.ndarray, northing: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    return utm_to_latlon_grid(easting, northing, 50)


# ---------------------------------------------------------------------------
# AWS Terrarium DEM tile fetching & bilinear sampling
# ---------------------------------------------------------------------------
def latlon_to_tile_float(lat_deg: np.ndarray, lon_deg: np.ndarray, zoom: int) -> tuple[np.ndarray, np.ndarray]:
    n = 2.0**zoom
    xt = (lon_deg + 180.0) / 360.0 * n
    lat_rad = np.radians(lat_deg)
    yt = (1.0 - np.log(np.tan(lat_rad) + 1.0 / np.cos(lat_rad)) / math.pi) / 2.0 * n
    return xt, yt


def fetch_mapterhorn_tile(z: int, x: int, y: int) -> np.ndarray:
    MAPTERHORN_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    tile_path = MAPTERHORN_CACHE_DIR / f"{x}_{y}.webp"
    if not tile_path.exists() or tile_path.stat().st_size < 1000:
        url = MAPTERHORN_URL.format(z=z, x=x, y=y)
        res = subprocess.run(
            [CURL_BIN, "-sSLf", "--max-time", "30", "-o", str(tile_path), url],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0 or not tile_path.exists() or tile_path.stat().st_size < 1000:
            if tile_path.exists():
                tile_path.unlink(missing_ok=True)
            raise RuntimeError(f"Failed to download Mapterhorn tile {url}: {res.stderr}")

    rgb = np.asarray(Image.open(tile_path).convert("RGB"), dtype=np.float64)
    return (rgb[:, :, 0] * 256.0 + rgb[:, :, 1] + rgb[:, :, 2] / 256.0) - 32768.0


def fetch_terrarium_tile(z: int, x: int, y: int) -> np.ndarray:
    TILE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    tile_path = TILE_CACHE_DIR / f"{x}_{y}.png"
    if not tile_path.exists() or tile_path.stat().st_size < 1000:
        url = TERRARIUM_URL.format(z=z, x=x, y=y)
        res = subprocess.run(
            [CURL_BIN, "-sSL", "--max-time", "30", "-o", str(tile_path), url],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0 or not tile_path.exists():
            raise RuntimeError(f"Failed to download Terrarium tile {url}: {res.stderr}")

    rgb = np.asarray(Image.open(tile_path).convert("RGB"), dtype=np.float64)
    return (rgb[:, :, 0] * 256.0 + rgb[:, :, 1] + rgb[:, :, 2] / 256.0) - 32768.0


def gaussian_blur_2d(arr: np.ndarray, sigma: float = 0.85) -> np.ndarray:
    if sigma <= 0:
        return arr.copy()
    radius = max(1, int(math.ceil(3.0 * sigma)))
    xs = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (xs / sigma) ** 2)
    kernel /= kernel.sum()

    # Separable convolution with edge replication
    pad_x = np.pad(arr, ((0, 0), (radius, radius)), mode="edge")
    tmp = np.zeros_like(arr)
    for k_i, w in enumerate(kernel):
        tmp += w * pad_x[:, k_i : k_i + arr.shape[1]]

    pad_y = np.pad(tmp, ((radius, radius), (0, 0)), mode="edge")
    out = np.zeros_like(arr)
    for k_i, w in enumerate(kernel):
        out += w * pad_y[k_i : k_i + arr.shape[0], :]
    return out


class TerrainField:
    """Unified smoothed metric heightfield for a single ski resort."""

    def __init__(
        self,
        origin_e: float,
        origin_n: float,
        half_w: float,
        half_d: float,
        elev_grid: np.ndarray,
        base_elev: float,
        vertical_exaggeration: float,
        utm_zone: int = 50,
    ) -> None:
        self.origin_e = origin_e
        self.origin_n = origin_n
        self.half_w = half_w  # x in [-half_w, +half_w]
        self.half_d = half_d  # z in [-half_d, +half_d]
        self.grid = elev_grid  # shape (ny, nx): row 0 is z = -half_d (North), row ny-1 is z = +half_d (South)
        self.ny, self.nx = elev_grid.shape
        self.base_elev = base_elev
        self.vex = vertical_exaggeration
        self.utm_zone = utm_zone

    def sample_elev(self, x: float, z: float) -> float:
        u = (x + self.half_w) / (2.0 * self.half_w) * (self.nx - 1)
        v = (z + self.half_d) / (2.0 * self.half_d) * (self.ny - 1)
        u = max(0.0, min(self.nx - 1.0001, u))
        v = max(0.0, min(self.ny - 1.0001, v))
        i0, j0 = int(math.floor(u)), int(math.floor(v))
        i1, j1 = min(i0 + 1, self.nx - 1), min(j0 + 1, self.ny - 1)
        fu, fv = u - i0, v - j0
        h00 = self.grid[j0, i0]
        h10 = self.grid[j0, i1]
        h01 = self.grid[j1, i0]
        h11 = self.grid[j1, i1]
        return float((h00 * (1 - fu) + h10 * fu) * (1 - fv) + (h01 * (1 - fu) + h11 * fu) * fv)

    def elev_to_y(self, elev_m: float) -> float:
        return (elev_m - self.base_elev) * self.vex

    def lonlat_to_local_xz(self, lon: float, lat: float) -> tuple[float, float]:
        e, n = latlon_to_utm(lat, lon, self.utm_zone)
        return e - self.origin_e, -(n - self.origin_n)


def sample_dem_grid(
    origin_e: float,
    origin_n: float,
    half_w: float,
    half_d: float,
    size: int,
    blur_sigma: float = 0.55,
    utm_zone: int = 50,
) -> np.ndarray:
    xs = np.linspace(-half_w, half_w, size)
    zs = np.linspace(-half_d, half_d, size)  # -half_d = North, +half_d = South
    xx, zz = np.meshgrid(xs, zs)
    ee = origin_e + xx
    nn = origin_n - zz

    lat_grid, lon_grid = utm_to_latlon_grid(ee, nn, utm_zone)

    # Prefer Mapterhorn Z12 (512x512 Copernicus GLO-30) and automatically fall back to AWS Terrarium Z13 if unavailable
    def sample_from_provider(zoom: int, tile_px: int, fetcher) -> np.ndarray:
        xt_f, yt_f = latlon_to_tile_float(lat_grid, lon_grid, zoom)
        tx_min = int(math.floor(float(xt_f.min())))
        tx_max = int(math.floor(float(xt_f.max())))
        ty_min = int(math.floor(float(yt_f.min())))
        ty_max = int(math.floor(float(yt_f.max())))

        mosaic_w = (tx_max - tx_min + 1) * tile_px
        mosaic_h = (ty_max - ty_min + 1) * tile_px
        mosaic = np.zeros((mosaic_h, mosaic_w), dtype=np.float64)

        for ty in range(ty_min, ty_max + 1):
            for tx in range(tx_min, tx_max + 1):
                tile = fetcher(zoom, tx, ty)
                ox = (tx - tx_min) * tile_px
                oy = (ty - ty_min) * tile_px
                mosaic[oy : oy + tile_px, ox : ox + tile_px] = tile

        px = (xt_f - tx_min) * float(tile_px) - 0.5
        py = (yt_f - ty_min) * float(tile_px) - 0.5
        px = np.clip(px, 0.0, mosaic_w - 1.0001)
        py = np.clip(py, 0.0, mosaic_h - 1.0001)

        x0 = np.floor(px).astype(np.int32)
        y0 = np.floor(py).astype(np.int32)
        x1 = np.minimum(x0 + 1, mosaic_w - 1)
        y1 = np.minimum(y0 + 1, mosaic_h - 1)
        fx = px - x0
        fy = py - y0

        return (
            mosaic[y0, x0] * (1.0 - fx) * (1.0 - fy)
            + mosaic[y0, x1] * fx * (1.0 - fy)
            + mosaic[y1, x0] * (1.0 - fx) * fy
            + mosaic[y1, x1] * fx * fy
        )

    try:
        sampled = sample_from_provider(MAPTERHORN_ZOOM, 512, fetch_mapterhorn_tile)
    except Exception as exc:
        print(f"[dem] Mapterhorn unavailable ({exc}); falling back to AWS Terrarium Z13", flush=True)
        sampled = sample_from_provider(TERRARIUM_ZOOM, 256, fetch_terrarium_tile)

    return gaussian_blur_2d(sampled, sigma=blur_sigma)


# ---------------------------------------------------------------------------
# glTF 2.0 (.glb) binary mesh exporter (terrain surface + solid diorama skirt)
# ---------------------------------------------------------------------------
def export_terrain_glb(field: TerrainField, out_path: Path) -> None:
    ny, nx = field.ny, field.nx
    xs = np.linspace(-field.half_w, field.half_w, nx, dtype=np.float32)
    zs = np.linspace(-field.half_d, field.half_d, ny, dtype=np.float32)
    xx, zz = np.meshgrid(xs, zs)
    yy = ((field.grid - field.base_elev) * field.vex).astype(np.float32)

    dx = (2.0 * field.half_w) / (nx - 1)
    dz = (2.0 * field.half_d) / (ny - 1)
    dy_dz, dy_dx = np.gradient(yy.astype(np.float64), dz, dx)
    # Normal for y = f(x, z): (-df/dx, 1, -df/dz)
    nx_arr = -dy_dx
    ny_arr = np.ones_like(dy_dx)
    nz_arr = -dy_dz
    n_len = np.sqrt(nx_arr**2 + ny_arr**2 + nz_arr**2)
    nx_arr = (nx_arr / n_len).astype(np.float32)
    ny_arr = (ny_arr / n_len).astype(np.float32)
    nz_arr = (nz_arr / n_len).astype(np.float32)

    u_grid = np.linspace(0.0, 1.0, nx, dtype=np.float32)
    v_grid = np.linspace(0.0, 1.0, ny, dtype=np.float32)
    uu, vv = np.meshgrid(u_grid, v_grid)

    top_pos = np.stack([xx, yy, zz], axis=-1).reshape(-1, 3)
    top_norm = np.stack([nx_arr, ny_arr, nz_arr], axis=-1).reshape(-1, 3)
    top_uv = np.stack([uu, vv], axis=-1).reshape(-1, 2)

    # Top surface triangle indices (CCW when viewed from +Y)
    j_idx, i_idx = np.meshgrid(np.arange(ny - 1, dtype=np.uint32), np.arange(nx - 1, dtype=np.uint32), indexing="ij")
    v00 = (j_idx * nx + i_idx).ravel()
    v10 = v00 + 1
    v01 = v00 + nx
    v11 = v01 + 1
    tri1 = np.stack([v00, v01, v10], axis=-1)
    tri2 = np.stack([v10, v01, v11], axis=-1)
    top_indices = np.concatenate([tri1, tri2], axis=0).reshape(-1)

    # Build clean alpine diorama pedestal skirt along all 4 outer edges
    skirt_y = float(yy.min()) - 140.0
    skirt_pos_list: list[np.ndarray] = []
    skirt_norm_list: list[np.ndarray] = []
    skirt_uv_list: list[np.ndarray] = []
    skirt_idx_list: list[np.ndarray] = []
    base_v = top_pos.shape[0]

    def add_edge(edge_xyzu: list[tuple[float, float, float, float, float]], normal: tuple[float, float, float]) -> None:
        nonlocal base_v
        n_pts = len(edge_xyzu)
        pos_arr = np.zeros((n_pts * 2, 3), dtype=np.float32)
        norm_arr = np.zeros((n_pts * 2, 3), dtype=np.float32)
        uv_arr = np.zeros((n_pts * 2, 2), dtype=np.float32)
        for k, (ex, ey, ez, eu, ev) in enumerate(edge_xyzu):
            pos_arr[2 * k] = (ex, ey, ez)
            pos_arr[2 * k + 1] = (ex, skirt_y, ez)
            norm_arr[2 * k] = normal
            norm_arr[2 * k + 1] = normal
            uv_arr[2 * k] = (eu, ev)
            uv_arr[2 * k + 1] = (eu, ev)
        idxs: list[int] = []
        for k in range(n_pts - 1):
            a = base_v + 2 * k
            b = a + 1
            c = a + 2
            d = a + 3
            idxs.extend([a, b, c, c, b, d])
        base_v += n_pts * 2
        skirt_pos_list.append(pos_arr)
        skirt_norm_list.append(norm_arr)
        skirt_uv_list.append(uv_arr)
        skirt_idx_list.append(np.array(idxs, dtype=np.uint32))

    # South edge (+Z, left-to-right +X)
    add_edge([(float(xx[-1, i]), float(yy[-1, i]), float(zz[-1, i]), float(uu[-1, i]), float(vv[-1, i])) for i in range(nx)], (0.0, 0.0, 1.0))
    # North edge (-Z, right-to-left -X)
    add_edge([(float(xx[0, i]), float(yy[0, i]), float(zz[0, i]), float(uu[0, i]), float(vv[0, i])) for i in range(nx - 1, -1, -1)], (0.0, 0.0, -1.0))
    # East edge (+X, South-to-North -Z)
    add_edge([(float(xx[j, -1]), float(yy[j, -1]), float(zz[j, -1]), float(uu[j, -1]), float(vv[j, -1])) for j in range(ny - 1, -1, -1)], (1.0, 0.0, 0.0))
    # West edge (-X, North-to-South +Z)
    add_edge([(float(xx[j, 0]), float(yy[j, 0]), float(zz[j, 0]), float(uu[j, 0]), float(vv[j, 0])) for j in range(ny)], (-1.0, 0.0, 0.0))

    positions = np.concatenate([top_pos] + skirt_pos_list, axis=0)
    normals = np.concatenate([top_norm] + skirt_norm_list, axis=0)
    uvs = np.concatenate([top_uv] + skirt_uv_list, axis=0)
    indices = np.concatenate([top_indices] + skirt_idx_list, axis=0)

    def pad4(b: bytes) -> bytes:
        rem = len(b) % 4
        return b if rem == 0 else b + b"\x00" * (4 - rem)

    pos_bytes = pad4(positions.astype("<f4").tobytes())
    norm_bytes = pad4(normals.astype("<f4").tobytes())
    uv_bytes = pad4(uvs.astype("<f4").tobytes())
    use_u16 = int(positions.shape[0]) <= 65535
    idx_bytes = pad4(indices.astype("<u2" if use_u16 else "<u4").tobytes())
    idx_comp_type = 5123 if use_u16 else 5125

    bin_blob = pos_bytes + norm_bytes + uv_bytes + idx_bytes
    off_pos = 0
    off_norm = off_pos + len(pos_bytes)
    off_uv = off_norm + len(norm_bytes)
    off_idx = off_uv + len(uv_bytes)

    pos_min = positions.min(axis=0).tolist()
    pos_max = positions.max(axis=0).tolist()

    gltf = {
        "asset": {"version": "2.0", "generator": "wttatsnowmap3d-pipeline"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": "TerrainMesh"}],
        "meshes": [
            {
                "name": "Terrain",
                "primitives": [
                    {
                        "attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2},
                        "indices": 3,
                        "mode": 4,
                    }
                ],
            }
        ],
        "buffers": [{"byteLength": len(bin_blob)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": off_pos, "byteLength": len(pos_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": off_norm, "byteLength": len(norm_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": off_uv, "byteLength": len(uv_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": off_idx, "byteLength": len(idx_bytes), "target": 34963},
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": int(positions.shape[0]),
                "type": "VEC3",
                "min": [float(v) for v in pos_min],
                "max": [float(v) for v in pos_max],
            },
            {"bufferView": 1, "componentType": 5126, "count": int(normals.shape[0]), "type": "VEC3"},
            {"bufferView": 2, "componentType": 5126, "count": int(uvs.shape[0]), "type": "VEC2"},
            {"bufferView": 3, "componentType": idx_comp_type, "count": int(indices.shape[0]), "type": "SCALAR"},
        ],
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    rem = len(json_bytes) % 4
    if rem:
        json_bytes += b" " * (4 - rem)

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    header = struct.pack("<III", 0x46546C67, 2, total_len)
    json_chunk = struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
    bin_chunk = struct.pack("<II", len(bin_blob), 0x004E4942) + bin_blob

    out_path.write_bytes(header + json_chunk + bin_chunk)


# ---------------------------------------------------------------------------
# Stylized Winter Alpine Albedo & Slope Heatmap WebP Texture Generation
# ---------------------------------------------------------------------------
def bake_terrain_textures(
    origin_e: float,
    origin_n: float,
    half_w: float,
    half_d: float,
    albedo_path: Path,
    slope_path: Path,
    utm_zone: int = 50,
) -> None:
    elev = sample_dem_grid(origin_e, origin_n, half_w, half_d, size=TEX_SIZE, blur_sigma=1.1, utm_zone=utm_zone)
    dx = (2.0 * half_w) / (TEX_SIZE - 1)
    dz = (2.0 * half_d) / (TEX_SIZE - 1)
    dz_dy, dz_dx = np.gradient(elev, dz, dx)  # Note: row axis is South (+Z)

    slope_rad = np.arctan(np.sqrt(dz_dx**2 + dz_dy**2))
    slope_deg = np.degrees(slope_rad)

    # Surface normal in real metric space
    nx = -dz_dx
    ny = np.ones_like(dz_dx)
    nz = -dz_dy
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    nx *= inv_len
    ny *= inv_len
    nz *= inv_len

    # Dual-light alpine hillshade (warm winter sun from SE + cool sky fill from NW)
    sun = np.array([0.48, 0.72, 0.50], dtype=np.float64)
    sun /= np.linalg.norm(sun)
    fill = np.array([-0.55, 0.65, -0.52], dtype=np.float64)
    fill /= np.linalg.norm(fill)

    shade_sun = np.clip(nx * sun[0] + ny * sun[1] + nz * sun[2], 0.0, 1.0)
    shade_fill = np.clip(nx * fill[0] + ny * fill[1] + nz * fill[2], 0.0, 1.0)
    hillshade = 0.58 + 0.34 * shade_sun + 0.14 * shade_fill

    # Normalized elevation [0, 1]
    e_min, e_max = float(elev.min()), float(elev.max())
    e_norm = np.clip((elev - e_min) / max(1.0, e_max - e_min), 0.0, 1.0)

    # Base crisp winter snow color (brighter cool white on summits, subtle blue-white in valleys)
    r = 228.0 + 22.0 * e_norm
    g = 236.0 + 16.0 * e_norm
    b = 246.0 + 8.0 * e_norm

    # Subtle alpine evergreen forest tint on lower-to-mid sheltered slopes (gives scale & realism)
    yy_i, xx_i = np.mgrid[0:TEX_SIZE, 0:TEX_SIZE]
    # Deterministic organic noise without external dependencies
    noise = (
        np.sin(xx_i * 0.07 + yy_i * 0.05) * 0.35
        + np.cos(xx_i * 0.19 - yy_i * 0.17) * 0.35
        + np.sin((xx_i + yy_i) * 0.37) * 0.30
    )
    forest_mask = np.clip((0.72 - e_norm) * 1.9, 0.0, 1.0) * np.clip((28.0 - slope_deg) / 14.0, 0.0, 1.0)
    forest_mask *= np.clip(0.45 + 0.35 * noise, 0.0, 0.65)
    # Soft winter pine-slate tone
    r = r * (1.0 - forest_mask * 0.36) + 148.0 * (forest_mask * 0.36)
    g = g * (1.0 - forest_mask * 0.28) + 174.0 * (forest_mask * 0.28)
    b = b * (1.0 - forest_mask * 0.30) + 170.0 * (forest_mask * 0.30)

    # Exposed alpine granite/slate rock on steep cliffs (>30 deg)
    rock_mask = np.clip((slope_deg - 28.0) / 16.0, 0.0, 0.72)
    r = r * (1.0 - rock_mask) + 146.0 * rock_mask
    g = g * (1.0 - rock_mask) + 160.0 * rock_mask
    b = b * (1.0 - rock_mask) + 178.0 * rock_mask

    # Apply alpine shading (cool blue shadows, warm lit faces)
    shadow_cool = np.clip(1.0 - shade_sun, 0.0, 1.0) * 0.14
    r = r * hillshade * (1.0 - shadow_cool * 0.85)
    g = g * hillshade * (1.0 - shadow_cool * 0.45)
    b = b * hillshade * (1.0 + shadow_cool * 0.18)

    # Crisp subtle 50m topographic contour lines (major every 100m, minor every 50m)
    mod50 = np.abs(((elev + 25.0) % 50.0) - 25.0)
    mod100 = np.abs(((elev + 50.0) % 100.0) - 50.0)
    minor_c = np.clip(1.0 - mod50 / 1.4, 0.0, 1.0) * 0.14
    major_c = np.clip(1.0 - mod100 / 1.9, 0.0, 1.0) * 0.24
    contour = np.maximum(minor_c, major_c)
    r = r * (1.0 - contour) + 115.0 * contour
    g = g * (1.0 - contour) + 145.0 * contour
    b = b * (1.0 - contour) + 175.0 * contour

    albedo_rgb = np.stack([np.clip(r, 0, 255), np.clip(g, 0, 255), np.clip(b, 0, 255)], axis=-1).astype(np.uint8)
    Image.fromarray(albedo_rgb, mode="RGB").save(albedo_path, format="WEBP", quality=86, method=5)

    # ---- Whole-mountain slope angle heatmap texture ----
    # Color ramp: 0° ice-white -> 10° mint -> 18° sky-blue -> 25° amber -> 32° orange-red -> 42° deep-magenta
    stops = np.array([0.0, 8.0, 15.0, 22.0, 29.0, 36.0, 45.0], dtype=np.float64)
    colors = np.array(
        [
            [236, 244, 250],  # 0 deg flat
            [185, 235, 210],  # 8 deg green/easy
            [92, 182, 245],   # 15 deg blue/intermediate
            [250, 204, 65],   # 22 deg steep blue / red
            [249, 115, 22],   # 29 deg steep black
            [225, 29, 72],    # 36 deg extreme
            [147, 51, 234],   # 45 deg cliff
        ],
        dtype=np.float64,
    )
    sr = np.interp(slope_deg, stops, colors[:, 0]) * (0.65 + 0.38 * shade_sun)
    sg = np.interp(slope_deg, stops, colors[:, 1]) * (0.65 + 0.38 * shade_sun)
    sb = np.interp(slope_deg, stops, colors[:, 2]) * (0.65 + 0.38 * shade_sun)
    # Add subtle contour lines onto slope map too
    sr = sr * (1.0 - major_c * 0.8) + 30.0 * (major_c * 0.8)
    sg = sg * (1.0 - major_c * 0.8) + 41.0 * (major_c * 0.8)
    sb = sb * (1.0 - major_c * 0.8) + 59.0 * (major_c * 0.8)

    slope_rgb = np.stack([np.clip(sr, 0, 255), np.clip(sg, 0, 255), np.clip(sb, 0, 255)], axis=-1).astype(np.uint8)
    Image.fromarray(slope_rgb, mode="RGB").save(slope_path, format="WEBP", quality=86, method=5)


# ---------------------------------------------------------------------------
# Name cleaning, trail aggregation, slope math & 3D lift generation
# ---------------------------------------------------------------------------
DIFF_RANK = {"novice": 0, "easy": 1, "intermediate": 2, "advanced": 3, "expert": 4}
DIFF_CN = {
    "novice": "新手道",
    "easy": "初级道",
    "intermediate": "中级道",
    "advanced": "高级道",
    "expert": "专家道",
}


def has_cjk(s: str) -> bool:
    return any("\u4e00" <= ch <= "\u9fff" for ch in s)


def parse_bilingual_name(
    raw_name: str | None, *, preserve_english_name: bool = False
) -> tuple[str, str, str]:
    """Return (code, nameZh, nameEn) from OpenSkiData composite name strings."""
    if not raw_name or not raw_name.strip():
        return "", "", ""
    parts = [p.strip() for p in raw_name.split(",") if p.strip()]
    zh_parts = [p for p in parts if has_cjk(p)]
    en_parts = [p for p in parts if not has_cjk(p)]

    zh = zh_parts[0] if zh_parts else parts[0]
    en = en_parts[0] if en_parts else ""

    # Extract leading trail code like "1 ", "22A ", "4C - ", "B10"
    code = ""
    m = re.match(r"^([A-Za-z]?\d+[A-Za-z]?)\s*(?:[-–—]\s*|\s+)?(.*)$", zh)
    if m:
        code = m.group(1).upper()
        rest = m.group(2).strip()
        if rest:
            zh = rest
    elif re.match(r"^[A-Za-z]\d+$", zh):
        code = zh.upper()

    # English-name resorts keep the first English name as written ("7th Heaven" stays whole). Later
    # comma parts are other names for the same feature, e.g. Squamish and Lil'wat names at Whistler.
    if en and not preserve_english_name:
        m_en = re.match(r"^([A-Za-z]?\d+[A-Za-z]?)\s*(?:[-–—]\s*|\s+)?(.*)$", en)
        if m_en and m_en.group(2).strip():
            en = m_en.group(2).strip()

    return code, zh, en


def resample_polyline_xz(pts_xz: list[tuple[float, float]], step_m: float = 12.0) -> list[tuple[float, float]]:
    if len(pts_xz) < 2:
        return pts_xz
    out: list[tuple[float, float]] = [pts_xz[0]]
    accum = 0.0
    for i in range(len(pts_xz) - 1):
        x0, z0 = pts_xz[i]
        x1, z1 = pts_xz[i + 1]
        seg_len = math.hypot(x1 - x0, z1 - z0)
        if seg_len < 1e-3:
            continue
        dist = step_m - accum
        while dist <= seg_len:
            t = dist / seg_len
            out.append((x0 + (x1 - x0) * t, z0 + (z1 - z0) * t))
            dist += step_m
        accum = seg_len - (dist - step_m)
    if math.hypot(out[-1][0] - pts_xz[-1][0], out[-1][1] - pts_xz[-1][1]) > 1.5:
        out.append(pts_xz[-1])
    return out


def smooth_1d(vals: list[float], passes: int = 2) -> list[float]:
    arr = list(vals)
    n = len(arr)
    if n < 3:
        return arr
    for _ in range(passes):
        nxt = list(arr)
        for i in range(1, n - 1):
            nxt[i] = 0.25 * arr[i - 1] + 0.50 * arr[i] + 0.25 * arr[i + 1]
        arr = nxt
    return arr


def process_run_segment(
    coords_lonlat: list[list[float]], field: TerrainField
) -> dict[str, Any]:
    raw_xz = [field.lonlat_to_local_xz(c[0], c[1]) for c in coords_lonlat]
    # Ensure downhill order (start elev >= end elev)
    e_start = field.sample_elev(*raw_xz[0])
    e_end = field.sample_elev(*raw_xz[-1])
    if e_end > e_start:
        raw_xz.reverse()

    sampled_xz = resample_polyline_xz(raw_xz, step_m=12.0)
    raw_elevs = [field.sample_elev(x, z) for x, z in sampled_xz]
    elevs = smooth_1d(raw_elevs, passes=2)

    # Cumulative horizontal distance & 3D length
    cum_horiz = [0.0]
    cum_3d = [0.0]
    for i in range(1, len(sampled_xz)):
        dh = math.hypot(sampled_xz[i][0] - sampled_xz[i - 1][0], sampled_xz[i][1] - sampled_xz[i - 1][1])
        dz = elevs[i] - elevs[i - 1]
        cum_horiz.append(cum_horiz[-1] + dh)
        cum_3d.append(cum_3d[-1] + math.hypot(dh, dz))

    # Centered ~36m window slope per vertex (smooth for heatmap rendering & profile)
    n = len(sampled_xz)
    slopes_deg: list[float] = []
    for i in range(n):
        j0 = max(0, i - 2)
        j1 = min(n - 1, i + 2)
        dh = cum_horiz[j1] - cum_horiz[j0]
        if dh < 2.0:
            slopes_deg.append(0.0)
        else:
            dz = abs(elevs[j0] - elevs[j1])
            slopes_deg.append(math.degrees(math.atan2(dz, dh)))

    # 40m sliding window max slope (robust against DEM stair-step spikes)
    max_slope_deg = 0.0
    for i in range(n):
        # Find first j with cum_horiz[j] - cum_horiz[i] >= 36m
        j = i + 1
        while j < n - 1 and (cum_horiz[j] - cum_horiz[i]) < 36.0:
            j += 1
        if j < n:
            dh = cum_horiz[j] - cum_horiz[i]
            if dh >= 12.0:
                ang = math.degrees(math.atan2(abs(elevs[i] - elevs[j]), dh))
                if ang > max_slope_deg:
                    max_slope_deg = ang
    if max_slope_deg == 0.0 and slopes_deg:
        max_slope_deg = max(slopes_deg)
    # Somewhere the run is at least as steep as its overall average (short pieces have no full window).
    if cum_horiz[-1] > 0.0:
        max_slope_deg = max(max_slope_deg, math.degrees(math.atan2(max(elevs) - min(elevs), cum_horiz[-1])))

    points: list[list[float]] = []
    for i, (x, z) in enumerate(sampled_xz):
        y = field.elev_to_y(elevs[i])
        points.append([
            round(x, 1),
            round(y, 1),
            round(z, 1),
            round(elevs[i], 1),
            round(slopes_deg[i], 1),
            round(cum_3d[i], 1),
        ])

    return {
        "points": points,
        "horizLengthM": cum_horiz[-1],
        "length3dM": cum_3d[-1],
        "startElevM": elevs[0],
        "endElevM": elevs[-1],
        "maxElevM": max(elevs),
        "minElevM": min(elevs),
        "maxSlopeDeg": max_slope_deg,
    }


def extract_linestrings(geom: dict[str, Any]) -> list[list[list[float]]]:
    gtype = geom.get("type")
    coords = geom.get("coordinates") or []
    if gtype == "LineString" and len(coords) >= 2:
        return [coords]
    if gtype == "MultiLineString":
        return [line for line in coords if isinstance(line, list) and len(line) >= 2]
    return []


def is_downhill_run(feat: dict[str, Any]) -> bool:
    uses = (feat.get("properties") or {}).get("uses") or []
    if not uses:
        return True
    return any(u in ("downhill", "playground", "snowpark", "snow_park", "connection") for u in uses)


def build_lift_3d(
    feat: dict[str, Any],
    idx: int,
    slug: str,
    field: TerrainField,
    overrides: dict[str, Any],
    unnamed_counters: dict[str, int],
    lift_spots: list[dict[str, Any]] | None = None,
    *,
    preserve_english_name: bool = False,
) -> dict[str, Any] | None:
    props = feat["properties"]
    raw_name = props.get("name")
    lines = extract_linestrings(feat["geometry"])
    if not lines:
        return None
    # Use the longest line part for MultiLineString lifts
    coords = max(lines, key=len)

    lift_ov_map = overrides.get("liftNameOverrides") or {}
    ov = lift_ov_map.get(raw_name, {}) if raw_name else {}
    lift_type = ov.get("type") or props.get("liftType") or "chair_lift"

    code, name_zh, name_en = parse_bilingual_name(raw_name, preserve_english_name=preserve_english_name)
    if code and name_zh and not name_zh.upper().startswith(code.upper()):
        # Preserve leading lift numbers like "3索 黄缆", "1号箱式缆车", "1号"
        sep = "" if name_zh[0] in ("号", "索", "线") else " "
        name_zh = f"{code}{sep}{name_zh}"
    elif code and not name_zh:
        name_zh = code
    if ov.get("nameZh"):
        name_zh = ov["nameZh"]
    if ov.get("nameEn"):
        name_en = ov["nameEn"]

    if not name_zh:
        unnamed_counters[lift_type] = unnamed_counters.get(lift_type, 0) + 1
        cnt = unnamed_counters[lift_type]
        base_label = (overrides.get("unnamedLiftLabels") or {}).get(
            lift_type, {"gondola": "箱式缆车", "chair_lift": "吊椅索道", "magic_carpet": "魔毯"}.get(lift_type, "缆车")
        )
        name_zh = f"{base_label} {cnt}号" if lift_type == "magic_carpet" or cnt > 1 else base_label
        name_en = f"{lift_type.replace('_', ' ').title()} {cnt}"

    raw_xz = [field.lonlat_to_local_xz(c[0], c[1]) for c in coords]
    # Ensure uphill direction: bottom station -> top station
    if field.sample_elev(*raw_xz[0]) > field.sample_elev(*raw_xz[-1]):
        raw_xz.reverse()

    p_bot = raw_xz[0]
    p_top = raw_xz[-1]
    e_bot = field.sample_elev(*p_bot)
    e_top = field.sample_elev(*p_top)

    dx_all = p_top[0] - p_bot[0]
    dz_all = p_top[1] - p_bot[1]
    horiz_len = max(1.0, math.hypot(dx_all, dz_all))
    dir_x, dir_z = dx_all / horiz_len, dz_all / horiz_len
    perp_x, perp_z = -dir_z, dir_x  # Perpendicular for dual up/down cables

    vert_rise = max(0.0, e_top - e_bot)
    length_3d = math.hypot(horiz_len, vert_rise)
    avg_slope_deg = math.degrees(math.atan2(vert_rise, horiz_len))

    is_surface = lift_type in SURFACE_LIFT_TYPES
    tower_h = 2.0 if is_surface else (15.5 if lift_type in ("gondola", "mixed_lift") else 12.5)
    cable_sep = 0.0 if is_surface else (3.6 if lift_type in ("gondola", "mixed_lift") else 2.8)
    station_h = 1.5 if is_surface else 9.5

    # Determine pylon positions along alignment
    pylons_xz: list[tuple[float, float]] = []
    if "pylons" in ov:
        # Preserve mapped support locations for long unsupported spans.
        pylons_xz = [field.lonlat_to_local_xz(lon, lat) for lon, lat in ov["pylons"]]
        pylons_xz.sort(key=lambda p: (p[0] - p_bot[0]) * dir_x + (p[1] - p_bot[1]) * dir_z)
    elif not is_surface:
        # Use real OSM intermediate points if available (npts >= 5), else auto-space along ridges/spans
        if len(raw_xz) >= 5:
            last = p_bot
            for pt in raw_xz[1:-1]:
                if math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 45.0 and math.hypot(pt[0] - p_top[0], pt[1] - p_top[1]) >= 45.0:
                    pylons_xz.append(pt)
                    last = pt
        # Subdivide any excessively long spans (>150m) or spans where cable would clip terrain
        anchors = [p_bot] + pylons_xz + [p_top]
        refined_pylons: list[tuple[float, float]] = []
        for s_i in range(len(anchors) - 1):
            a = anchors[s_i]
            b = anchors[s_i + 1]
            span = math.hypot(b[0] - a[0], b[1] - a[1])
            # Check mid-span terrain clearance
            h_a = field.sample_elev(*a) + (station_h if s_i == 0 else tower_h)
            h_b = field.sample_elev(*b) + (station_h if s_i + 1 == len(anchors) - 1 else tower_h)
            need_split = span > 155.0
            if not need_split and span > 70.0:
                for t in (0.25, 0.5, 0.75):
                    mx = a[0] + (b[0] - a[0]) * t
                    mz = a[1] + (b[1] - a[1]) * t
                    sag = 4.0 * t * (1.0 - t) * (span * 0.03)
                    cable_h = h_a + (h_b - h_a) * t - sag
                    if cable_h - field.sample_elev(mx, mz) < 7.0:
                        need_split = True
                        break
            if need_split:
                n_sub = max(2, int(math.ceil(span / 115.0)))
                for k in range(1, n_sub):
                    t = k / n_sub
                    refined_pylons.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
            if s_i + 1 < len(anchors) - 1:
                refined_pylons.append(b)
        pylons_xz = refined_pylons

    # Build pylon records & dual catenary cable curves
    pylon_records: list[dict[str, Any]] = []
    # Anchor points with top-of-sheave real elevation
    sheave_anchors: list[tuple[float, float, float]] = [(p_bot[0], p_bot[1], e_bot + station_h)]
    for px, pz in pylons_xz:
        pe = field.sample_elev(px, pz)
        pylon_records.append({
            "pos": [round(px, 1), round(field.elev_to_y(pe), 1), round(pz, 1)],
            "heightM": round(tower_h * field.vex, 1),
            "dir": [round(dir_x, 4), round(dir_z, 4)],
        })
        sheave_anchors.append((px, pz, pe + tower_h))
    sheave_anchors.append((p_top[0], p_top[1], e_top + station_h))

    cable_up: list[list[float]] = []
    cable_down: list[list[float]] = []

    if is_surface:
        # Magic carpet hugs terrain gently
        carpet_pts = resample_polyline_xz(raw_xz, step_m=10.0)
        for cx, cz in carpet_pts:
            cy = field.elev_to_y(field.sample_elev(cx, cz) + 1.4)
            cable_up.append([round(cx, 1), round(cy, 1), round(cz, 1)])
    else:
        for s_i in range(len(sheave_anchors) - 1):
            x0, z0, h0 = sheave_anchors[s_i]
            x1, z1, h1 = sheave_anchors[s_i + 1]
            span = math.hypot(x1 - x0, z1 - z0)
            sag_max = min(9.0, max(1.2, span * 0.028))
            steps = max(4, min(10, int(span / 22.0)))
            k_start = 0 if s_i == 0 else 1
            for k in range(k_start, steps + 1):
                t = k / steps
                cx = x0 + (x1 - x0) * t
                cz = z0 + (z1 - z0) * t
                sag = 4.0 * t * (1.0 - t) * sag_max
                ch = h0 + (h1 - h0) * t - sag
                # Guarantee cable never clips mountain surface
                min_clear = field.sample_elev(cx, cz) + 5.5
                if ch < min_clear:
                    ch = min_clear
                cy = field.elev_to_y(ch)
                cable_up.append([round(cx + perp_x * cable_sep, 1), round(cy, 1), round(cz + perp_z * cable_sep, 1)])
                cable_down.append([round(cx - perp_x * cable_sep, 1), round(cy, 1), round(cz - perp_z * cable_sep, 1)])

    # Attach real station names, entry/exit tags, and mid-stations from OpenSkiData spots
    bottom_station: dict[str, Any] = {
        "pos": [round(p_bot[0], 1), round(field.elev_to_y(e_bot), 1), round(p_bot[1], 1)],
        "elevM": round(e_bot),
        "dir": [round(dir_x, 4), round(dir_z, 4)],
    }
    top_station: dict[str, Any] = {
        "pos": [round(p_top[0], 1), round(field.elev_to_y(e_top), 1), round(p_top[1], 1)],
        "elevM": round(e_top),
        "dir": [round(dir_x, 4), round(dir_z, 4)],
    }
    mid_stations: list[dict[str, Any]] = []

    if lift_spots:
        for sp in lift_spots:
            sp_props = sp.get("properties") or {}
            pos_kind = sp_props.get("position")
            sp_name = (sp_props.get("name") or "").strip() or None
            entry_val = sp_props.get("entry")
            exit_val = sp_props.get("exit")

            if pos_kind == "bottom":
                if sp_name and not bottom_station.get("name"):
                    bottom_station["name"] = sp_name
                if isinstance(entry_val, bool):
                    bottom_station["entry"] = entry_val
                if isinstance(exit_val, bool):
                    bottom_station["exit"] = exit_val
            elif pos_kind == "top":
                if sp_name and not top_station.get("name"):
                    top_station["name"] = sp_name
                if isinstance(entry_val, bool):
                    top_station["entry"] = entry_val
                if isinstance(exit_val, bool):
                    top_station["exit"] = exit_val
            elif pos_kind == "mid":
                coords = (sp.get("geometry") or {}).get("coordinates") or []
                if len(coords) >= 2 and isinstance(coords[0], (int, float)):
                    mx, mz = field.lonlat_to_local_xz(float(coords[0]), float(coords[1]))
                    me = field.sample_elev(mx, mz)
                    my = field.elev_to_y(me)
                    # Deduplicate duplicate OSM mid-station nodes within 25m
                    merged = False
                    for existing in mid_stations:
                        if math.hypot(existing["pos"][0] - mx, existing["pos"][2] - mz) < 25.0:
                            if sp_name and not existing.get("name"):
                                existing["name"] = sp_name
                            if isinstance(entry_val, bool):
                                existing["entry"] = entry_val
                            if isinstance(exit_val, bool):
                                existing["exit"] = exit_val
                            merged = True
                            break
                    if not merged:
                        mid_obj: dict[str, Any] = {
                            "pos": [round(mx, 1), round(my, 1), round(mz, 1)],
                            "elevM": round(me),
                        }
                        if sp_name:
                            mid_obj["name"] = sp_name
                        if isinstance(entry_val, bool):
                            mid_obj["entry"] = entry_val
                        if isinstance(exit_val, bool):
                            mid_obj["exit"] = exit_val
                        mid_stations.append(mid_obj)
        mid_stations.sort(key=lambda m: m["elevM"])

    lift_id = f"{slug}-lift-{idx + 1:02d}"
    lift_obj: dict[str, Any] = {
        "id": lift_id,
        "nameZh": name_zh,
        "nameEn": name_en,
        "type": lift_type,
        "occupancy": ov.get("occupancy", props.get("occupancy")),
        "hasBubble": bool(ov.get("hasBubble", props.get("bubble") or False)),
        "isHeated": bool(ov.get("isHeated", props.get("heating") or False)),
        "metrics": {
            "length3dM": round(length_3d),
            "verticalRiseM": round(vert_rise),
            "minElevM": round(min(e_bot, e_top)),
            "maxElevM": round(max(e_bot, e_top)),
            "avgSlopeDeg": round(avg_slope_deg, 1),
        },
        "servesRunIds": [],
        "bottomStation": bottom_station,
        "topStation": top_station,
        "pylons": pylon_records,
        "cableUp": cable_up,
        "cableDown": cable_down,
    }
    if mid_stations:
        lift_obj["midStations"] = mid_stations
    status = str(props.get("status") or "operating")
    if status != "operating":
        # OSM marks it proposed, under construction or out of use: drawn, but nobody can ride it.
        lift_obj["status"] = status
    return lift_obj


def lift_is_operating(lift: dict[str, Any]) -> bool:
    return lift.get("status", "operating") == "operating"


def link_lifts_to_runs(lifts: list[dict[str, Any]], runs: list[dict[str, Any]]) -> None:
    """Fill servesRunIds / servedByLiftIds: a run is reachable from a lift whose top station is near
    its start. Lifts that are not operating serve no runs."""
    for lift in lifts:
        if not lift_is_operating(lift):
            continue
        tx, _, tz = lift["topStation"]["pos"]
        t_elev = lift["topStation"]["elevM"]
        for run in runs:
            first_pt = run["segments"][0]["points"][0]
            rx, _, rz = first_pt[0], first_pt[1], first_pt[2]
            r_elev = first_pt[3]
            d_start = math.hypot(rx - tx, rz - tz)
            # Reachable if run starts near lift top station and not significantly uphill of lift top
            reachable = d_start <= 340.0 and (r_elev <= t_elev + 35.0)
            if not reachable and d_start <= 520.0 and (r_elev <= t_elev + 15.0):
                # Also check upper 25% of run passing near lift top
                pts0 = run["segments"][0]["points"]
                for pt in pts0[: max(2, len(pts0) // 4)]:
                    if math.hypot(pt[0] - tx, pt[2] - tz) <= 220.0:
                        reachable = True
                        break
            if reachable:
                lift["servesRunIds"].append(run["id"])
                run["servedByLiftIds"].append(lift["id"])


# How OpenSkiData pieces sharing one run name become runs (see split_run_group).
RUN_PIECE_JOIN_M = 40.0  # pieces this close are physically connected
RUN_GAP_ALWAYS_BRIDGE_M = 150.0  # a downhill continuation after a shorter hole is the same run
RUN_GAP_MAX_BRIDGE_M = 1000.0  # never bridge a longer hole
RUN_GAP_ELEV_OVERLAP_M = 15.0  # DEM noise allowed where a hole's two ends meet
RUN_GAP_SLOPE_MARGIN_DEG = 5.0  # a hole may be this much steeper than the steepest mapped piece
RUN_SAME_AREA_M = 400.0  # unbridged pieces closer than this (bowl/glade lines) stay one run


def _min_piece_distance(a: np.ndarray, b: np.ndarray) -> float:
    diff = a[:, None, :] - b[None, :, :]
    return float(np.sqrt(np.min(np.einsum("ijk,ijk->ij", diff, diff))))


def _connected_groups(n: int, edges: list[tuple[int, int]]) -> list[list[int]]:
    parent = list(range(n))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, j in edges:
        parent[find(i)] = find(j)
    groups: dict[int, list[int]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    return list(groups.values())


def _union_length(intervals: list[tuple[float, float]]) -> float:
    total = 0.0
    cur_lo = cur_hi = None
    for lo, hi in sorted(intervals):
        if cur_hi is None or lo > cur_hi:
            if cur_hi is not None:
                total += cur_hi - cur_lo
            cur_lo, cur_hi = lo, hi
        else:
            cur_hi = max(cur_hi, hi)
    if cur_hi is not None:
        total += cur_hi - cur_lo
    return total


def split_run_group(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Turn the OpenSkiData pieces that share one run name into one or more runs.

    OSM often maps one run as several ways, leaves holes between them, or reuses a name for
    unrelated trails on other parts of the mountain. Pieces that touch form a cluster. A cluster
    that carries on downhill after a hole is bridged: the hole counts towards length, drop and
    average slope. Clusters near each other (parallel lines through a bowl or glade) stay one run
    without bridging. Anything else becomes a separate run with the same name.

    Drop is the elevation range the run actually covers. Average slope weights each piece by its
    horizontal length, so parallel lines are not stretched into one long, flat run.
    """
    n = len(items)
    xz = [np.array([[p[0], p[2]] for p in it["seg"]["points"]], dtype=float) for it in items]
    dist = np.zeros((n, n))
    touching: list[tuple[int, int]] = []
    for i in range(n):
        for j in range(i + 1, n):
            dist[i, j] = dist[j, i] = _min_piece_distance(xz[i], xz[j])
            if dist[i, j] <= RUN_PIECE_JOIN_M:
                touching.append((i, j))

    clusters: list[dict[str, Any]] = []
    for idx in _connected_groups(n, touching):
        segs = [items[i]["seg"] for i in idx]
        pts = [p for s in segs for p in s["points"]]
        top_pt = max(pts, key=lambda p: p[3])
        bot_pt = min(pts, key=lambda p: p[3])
        clusters.append({
            "idx": sorted(idx, key=lambda i: items[i]["seg"]["startElevM"], reverse=True),
            "top": max(s["maxElevM"] for s in segs),
            "bot": min(s["minElevM"] for s in segs),
            "topXZ": (top_pt[0], top_pt[2]),
            "botXZ": (bot_pt[0], bot_pt[2]),
            "horiz": sum(s["horizLengthM"] for s in segs),
            "length3d": sum(s["length3dM"] for s in segs),
            "descent": sum(s["maxElevM"] - s["minElevM"] for s in segs),
            "maxSlope": max(s["maxSlopeDeg"] for s in segs),
        })
    clusters.sort(key=lambda c: c["top"], reverse=True)
    m = len(clusters)

    # Each cluster may carry on from at most one higher cluster: the nearest acceptable hole.
    bridged_from: dict[int, tuple[int, float, float]] = {}  # lower -> (upper, hole horizontal m, hole drop m)
    for b in range(1, m):
        lower = clusters[b]
        best: tuple[int, float, float] | None = None
        for a in range(b):
            upper = clusters[a]
            hole_drop = upper["bot"] - lower["top"]
            if upper["top"] <= lower["top"] or hole_drop < -RUN_GAP_ELEV_OVERLAP_M:
                continue  # side by side, not one after the other
            hole = math.hypot(upper["botXZ"][0] - lower["topXZ"][0], upper["botXZ"][1] - lower["topXZ"][1])
            if hole > max(RUN_GAP_ALWAYS_BRIDGE_M, min(RUN_GAP_MAX_BRIDGE_M, upper["horiz"] + lower["horiz"])):
                continue
            steepest = max(upper["maxSlope"], lower["maxSlope"])
            descent = max(0.0, hole_drop)
            if math.degrees(math.atan2(descent, max(hole, 1.0))) > steepest + RUN_GAP_SLOPE_MARGIN_DEG:
                continue
            joined = math.atan2(upper["descent"] + lower["descent"] + descent, max(1.0, upper["horiz"] + lower["horiz"] + hole))
            if math.degrees(joined) > steepest:
                continue
            if best is None or hole < best[1]:
                best = (a, hole, hole_drop)
        if best is not None:
            bridged_from[b] = best

    near: list[tuple[int, int]] = [(b, a) for b, (a, _, _) in bridged_from.items()]
    for a in range(m):
        for b in range(a + 1, m):
            if min(dist[i, j] for i in clusters[a]["idx"] for j in clusters[b]["idx"]) <= RUN_SAME_AREA_M:
                near.append((a, b))

    children: dict[int, list[int]] = {}
    for b, (a, _, _) in sorted(bridged_from.items()):
        children.setdefault(a, []).append(b)

    parts: list[dict[str, Any]] = []
    for area in _connected_groups(m, near):
        order: list[int] = []

        def visit(c: int) -> None:
            order.append(c)
            for child in children.get(c, []):
                visit(child)

        for root in sorted((c for c in area if c not in bridged_from), key=lambda c: clusters[c]["top"], reverse=True):
            visit(root)

        part_items: list[dict[str, Any]] = []
        gap_before: list[float] = []
        holes: list[tuple[float, float]] = []
        intervals = [(clusters[c]["bot"], clusters[c]["top"]) for c in order]
        for c in order:
            hole_3d = 0.0
            if c in bridged_from:
                a, hole, hole_drop = bridged_from[c]
                hole_3d = math.hypot(hole, hole_drop)
                holes.append((hole, hole_drop))
                if hole_drop > 0:
                    intervals.append((clusters[c]["top"], clusters[a]["bot"]))
            for k, i in enumerate(clusters[c]["idx"]):
                part_items.append(items[i])
                gap_before.append(hole_3d if k == 0 else 0.0)

        horiz = sum(clusters[c]["horiz"] for c in order) + sum(h for h, _ in holes)
        descent = sum(clusters[c]["descent"] for c in order) + sum(max(0.0, d) for _, d in holes)
        parts.append({
            "items": part_items,
            "gapBefore3dM": gap_before,
            "length3dM": sum(clusters[c]["length3d"] for c in order) + sum(math.hypot(h, d) for h, d in holes),
            "horizLengthM": horiz,
            "verticalDropM": _union_length(intervals),
            "maxElevM": max(clusters[c]["top"] for c in order),
            "minElevM": min(clusters[c]["bot"] for c in order),
            "avgGradient": descent / max(1.0, horiz),
            "maxSlopeDeg": max(clusters[c]["maxSlope"] for c in order),
        })
    return parts


def build_resort(slug: str, raw_bundle: dict[str, Any], *, out_dir: Path) -> dict[str, Any]:
    """Build one resort's generated files into out_dir (a staging directory) and return its
    manifest entry. Published files under OUT_ROOT are not touched here."""
    overrides = yaml.safe_load((OVERRIDES_DIR / f"{slug}.yaml").read_text(encoding="utf-8"))
    raw_runs = [f for f in raw_bundle["runs"] if f["_resortSlug"] == slug and is_downhill_run(f) and extract_linestrings(f["geometry"])]
    raw_lifts = [f for f in raw_bundle["lifts"] if f["_resortSlug"] == slug and extract_linestrings(f["geometry"])]
    if not raw_runs and not raw_lifts:
        raise ValueError(f"No OpenSkiData runs or lifts matched for resort '{slug}'")

    # Compute geographic center first to determine UTM zone
    all_lon: list[float] = []
    all_lat: list[float] = []
    for f in raw_runs + raw_lifts:
        for line in extract_linestrings(f["geometry"]):
            for c in line:
                all_lon.append(float(c[0]))
                all_lat.append(float(c[1]))

    center_lat = 0.5 * (min(all_lat) + max(all_lat))
    center_lon = 0.5 * (min(all_lon) + max(all_lon))
    utm_zone = int(overrides.get("utmZone") or (int(math.floor((center_lon + 180.0) / 6.0)) + 1))

    # Compute local UTM bounding box across all runs and lifts
    all_e: list[float] = []
    all_n: list[float] = []
    for lat, lon in zip(all_lat, all_lon):
        e, n = latlon_to_utm(lat, lon, utm_zone)
        all_e.append(e)
        all_n.append(n)

    e_min, e_max = min(all_e), max(all_e)
    n_min, n_max = min(all_n), max(all_n)
    origin_e = 0.5 * (e_min + e_max)
    origin_n = 0.5 * (n_min + n_max)

    pad = float(overrides.get("paddingM", 900.0))
    span_w = (e_max - e_min) + 2.0 * pad
    span_d = (n_max - n_min) + 2.0 * pad
    # Keep near-square terrain aspect for clean diorama framing
    half_ext = 0.5 * max(span_w, span_d)
    half_w = half_ext
    half_d = half_ext
    vex = float(overrides.get("verticalExaggeration", 1.22))

    # Use denser 251x251 mesh (65,009 verts incl. skirt — fits uint16 indices cleanly!) on mega-resorts (>6.5km)
    mesh_grid_size = 251 if (half_ext * 2.0) > 6500.0 else GRID_SIZE
    mesh_blur = 0.35 if mesh_grid_size > GRID_SIZE else 0.55
    print(
        f"[build:{slug}] UTM {utm_zone}N · Sampling Mapterhorn GLO-30 DEM "
        f"({half_w*2:.0f}m x {half_d*2:.0f}m, {mesh_grid_size}x{mesh_grid_size} grid)...",
        flush=True,
    )
    elev_grid = sample_dem_grid(origin_e, origin_n, half_w, half_d, size=mesh_grid_size, blur_sigma=mesh_blur, utm_zone=utm_zone)
    base_elev = float(np.percentile(elev_grid, 1))
    field = TerrainField(origin_e, origin_n, half_w, half_d, elev_grid, base_elev, vex, utm_zone=utm_zone)

    out_dir.mkdir(parents=True, exist_ok=True)

    # Export terrain .glb and winter alpine + slope heatmap textures
    glb_path = out_dir / "terrain.glb"
    albedo_path = out_dir / "albedo.webp"
    slope_path = out_dir / "slope.webp"
    export_terrain_glb(field, glb_path)
    bake_terrain_textures(origin_e, origin_n, half_w, half_d, albedo_path, slope_path, utm_zone=utm_zone)

    # Process & aggregate runs (merges split OSM segments sharing the same canonical run name)
    run_ov_map = overrides.get("runOverrides") or {}
    run_widths_by_code = {str(k).upper(): float(v) for k, v in (overrides.get("runWidthsByCode") or {}).items()}
    grouped_runs: dict[str, list[dict[str, Any]]] = {}
    unnamed_run_idx = 0
    preserve_english_name = slug in ENGLISH_NAME_RESORT_SLUGS

    for feat in raw_runs:
        props = feat["properties"]
        raw_name = props.get("name")
        ov = run_ov_map.get(raw_name, {}) if raw_name else {}
        code, name_zh, name_en = parse_bilingual_name(raw_name)

        if ov.get("nameZh"):
            # Keep code prefix tidy
            ov_zh = str(ov["nameZh"])
            m_ov = re.match(r"^([A-Za-z]?\d+[A-Za-z]?)\s+(.+)$", ov_zh)
            if m_ov:
                code = m_ov.group(1).upper()
                name_zh = m_ov.group(2).strip()
            else:
                name_zh = ov_zh
        if "code" in ov:
            code = str(ov["code"]).strip().upper()
        if ov.get("nameEn"):
            name_en = str(ov["nameEn"])

        diff = ov.get("difficulty") or props.get("difficulty") or "intermediate"
        is_freeride = diff == "freeride"
        if is_freeride or diff == "extreme":
            diff = "expert"
        if diff not in DIFF_RANK:
            diff = "intermediate"
        is_lit = bool(ov.get("isLit") if "isLit" in ov else (props.get("lit") is True))
        raw_grooming = ov.get("grooming") if "grooming" in ov else props.get("grooming")
        if is_freeride and raw_grooming is None:
            raw_grooming = "backcountry"
        grooming = raw_grooming if raw_grooming in ("classic", "ungroomed", "backcountry", "mogul") else None
        raw_uses = props.get("uses") or []
        is_park = bool(ov.get("isPark")) if "isPark" in ov else any(u in ("snow_park", "snowpark") for u in raw_uses)
        is_connection = ("connection" in raw_uses) and ("downhill" not in raw_uses) and not is_park
        width_m = ov.get("widthM")
        if width_m is None and code:
            width_m = run_widths_by_code.get(code.upper())

        for line_coords in extract_linestrings(feat["geometry"]):
            seg_data = process_run_segment(line_coords, field)
            if seg_data["length3dM"] < 25.0:
                continue

            if not name_zh and not code:
                unnamed_run_idx += 1
                group_key = f"__unnamed_{unnamed_run_idx}"
                cur_zh = f"地形公园 {unnamed_run_idx}" if is_park else f"连接雪道 {unnamed_run_idx}"
                cur_en = f"Terrain Park {unnamed_run_idx}" if is_park else f"Connector Trail {unnamed_run_idx}"
            else:
                # Canonical merge key (strips parenthetical suffixes like Upper/上段 only if exact match)
                group_key = f"{code}|{name_zh}".lower()
                cur_zh = name_zh
                cur_en = name_en

            grouped_runs.setdefault(group_key, []).append({
                "code": code,
                "nameZh": cur_zh,
                "nameEn": cur_en,
                "difficulty": diff,
                "isLit": is_lit,
                "grooming": grooming,
                "isPark": is_park,
                "isConnection": is_connection,
                "widthM": float(width_m) if width_m is not None else None,
                "seg": seg_data,
            })

    run_parts: list[dict[str, Any]] = []
    for group_items in grouped_runs.values():
        run_parts.extend(split_run_group(group_items))

    runs_out: list[dict[str, Any]] = []
    for r_idx, part in enumerate(sorted(run_parts, key=lambda p: p["length3dM"], reverse=True)):
        # Pieces ordered top to bottom along the run (see split_run_group)
        items = part["items"]
        first = items[0]
        # Overall difficulty = hardest segment (safety-first ski convention)
        overall_diff = max((x["difficulty"] for x in items), key=lambda d: DIFF_RANK.get(d, 2))
        is_lit = any(x["isLit"] for x in items)
        groom_prio = {"mogul": 4, "backcountry": 3, "ungroomed": 2, "classic": 1}
        groom_candidates = [x["grooming"] for x in items if x.get("grooming")]
        overall_grooming = max(groom_candidates, key=lambda g: groom_prio.get(g, 0)) if groom_candidates else None
        is_park = any(x["isPark"] for x in items)
        is_connection = all(x["isConnection"] for x in items) and not is_park

        total_3d = part["length3dM"]
        total_horiz = part["horizLengthM"]
        max_elev = part["maxElevM"]
        min_elev = part["minElevM"]
        vert_drop = part["verticalDropM"]
        avg_slope_deg = math.degrees(math.atan(part["avgGradient"]))
        avg_slope_pct = part["avgGradient"] * 100.0
        max_slope_deg = part["maxSlopeDeg"]
        max_slope_pct = math.tan(math.radians(min(max_slope_deg, 60.0))) * 100.0

        # Build stitched profile across segments (ordered top -> bottom). A bridged hole advances
        # the distance by its straight-line length; unbridged neighbours restart at the same distance.
        profile: list[list[float]] = []
        dist_offset = 0.0
        segments_out: list[dict[str, Any]] = []
        for s_item, gap_before_m in zip(items, part["gapBefore3dM"]):
            dist_offset += gap_before_m
            pts = s_item["seg"]["points"]
            segments_out.append({
                "difficulty": s_item["difficulty"],
                "points": pts,
            })
            step = max(1, len(pts) // 45)
            for p_i, pt in enumerate(pts):
                if p_i % step == 0 or p_i == len(pts) - 1:
                    profile.append([
                        round(dist_offset + pt[5], 1),  # distM
                        pt[3],                           # elevM
                        pt[4],                           # slopeDeg
                        pt[0],                           # x
                        pt[1],                           # y
                        pt[2],                           # z
                    ])
            dist_offset += s_item["seg"]["length3dM"]

        display_zh = f"{first['code']} {first['nameZh']}".strip() if first["code"] and not first["nameZh"].startswith(first["code"]) else first["nameZh"]
        width_vals = [x["widthM"] for x in items if x.get("widthM") is not None]
        metrics_obj: dict[str, Any] = {
            "length3dM": round(total_3d),
            "horizLengthM": round(total_horiz),
            "verticalDropM": round(vert_drop),
            "maxElevM": round(max_elev),
            "minElevM": round(min_elev),
            "avgSlopeDeg": round(avg_slope_deg, 1),
            "avgSlopePct": round(avg_slope_pct, 1),
            "maxSlopeDeg": round(max_slope_deg, 1),
            "maxSlopePct": round(max_slope_pct, 1),
        }
        if width_vals:
            metrics_obj["avgWidthM"] = round(width_vals[0])

        run_record: dict[str, Any] = {
            "id": f"{slug}-run-{r_idx + 1:02d}",
            "code": first["code"],
            "nameZh": display_zh,
            "nameEn": first["nameEn"],
            "difficulty": overall_diff,
            "difficultyCn": DIFF_CN.get(overall_diff, "中级道"),
            "isLit": is_lit,
            "metrics": metrics_obj,
            "servedByLiftIds": [],
            "segments": segments_out,
            "profile": profile,
        }
        if overall_grooming:
            run_record["grooming"] = overall_grooming
        if is_park:
            run_record["isPark"] = True
        if is_connection:
            run_record["isConnection"] = True
        runs_out.append(run_record)

    # Index OpenSkiData spots (lift stations & halfpipes) for this resort
    raw_spots = [f for f in raw_bundle.get("spots", []) if f.get("_resortSlug") == slug]
    spots_by_lift: dict[str, list[dict[str, Any]]] = {}
    spots_out: list[dict[str, Any]] = []
    halfpipe_idx = 0
    for sp in raw_spots:
        sp_props = sp.get("properties") or {}
        sp_type = sp_props.get("spotType")
        if sp_type == "lift_station":
            lid = sp_props.get("liftId")
            if lid:
                spots_by_lift.setdefault(lid, []).append(sp)
        elif sp_type == "halfpipe":
            coords = (sp.get("geometry") or {}).get("coordinates") or []
            if len(coords) >= 2 and isinstance(coords[0], (int, float)):
                sx, sz = field.lonlat_to_local_xz(float(coords[0]), float(coords[1]))
                # Keep inside terrain bounds and deduplicate within 25m
                if abs(sx) <= half_w and abs(sz) <= half_d:
                    if not any(math.hypot(e["pos"][0] - sx, e["pos"][2] - sz) < 25.0 for e in spots_out):
                        se = field.sample_elev(sx, sz)
                        sy = field.elev_to_y(se)
                        halfpipe_idx += 1
                        raw_sp_name = (sp_props.get("name") or "").strip()
                        sp_name = raw_sp_name if raw_sp_name else (f"U型池 {halfpipe_idx}" if halfpipe_idx > 1 else "U型池")
                        spots_out.append({
                            "id": f"{slug}-spot-{halfpipe_idx:02d}",
                            "kind": "halfpipe",
                            "nameZh": sp_name,
                            "pos": [round(sx, 1), round(sy, 1), round(sz, 1)],
                            "elevM": round(se),
                        })

    # Process 3D Lifts
    unnamed_counters: dict[str, int] = {}
    lifts_out: list[dict[str, Any]] = []
    # Sort aerial lifts before magic carpets, longest first
    sorted_raw_lifts = sorted(
        raw_lifts,
        key=lambda f: (
            0 if f["properties"].get("liftType") not in SURFACE_LIFT_TYPES else 1,
            -len(f["geometry"]["coordinates"]),
        ),
    )
    for l_idx, l_feat in enumerate(sorted_raw_lifts):
        raw_lift_id = (l_feat.get("properties") or {}).get("id")
        matched_spots = spots_by_lift.get(raw_lift_id, []) if raw_lift_id else []
        built_lift = build_lift_3d(
            l_feat, l_idx, slug, field, overrides, unnamed_counters, matched_spots,
            preserve_english_name=preserve_english_name,
        )
        if built_lift is not None:
            lifts_out.append(built_lift)

    # Build lift <-> run reachability topology
    link_lifts_to_runs(lifts_out, runs_out)

    # Compute meaningful mountain stats & optimal default cameras
    run_elevs = [r["metrics"]["maxElevM"] for r in runs_out] + [r["metrics"]["minElevM"] for r in runs_out]
    min_run_e = min(run_elevs) if run_elevs else round(float(elev_grid.min()))
    max_run_e = max(run_elevs) if run_elevs else round(float(elev_grid.max()))
    mid_y = field.elev_to_y(0.5 * (min_run_e + max_run_e))
    radius_m = round(half_ext * 0.92)

    az = math.radians(float(overrides.get("cameraAzimuthDeg", 25.0)))
    el = math.radians(float(overrides.get("cameraElevationDeg", 34.0)))
    cam_dist = half_ext * 1.65
    cam_x = math.sin(az) * math.cos(el) * cam_dist
    cam_z = -math.cos(az) * math.cos(el) * cam_dist  # Look from North/base uphill toward South summit!
    # Wait: verify whether summit is South or North and always frame uphill!
    north_mean = float(elev_grid[: mesh_grid_size // 3, :].mean())
    south_mean = float(elev_grid[2 * mesh_grid_size // 3 :, :].mean())
    east_mean = float(elev_grid[:, 2 * mesh_grid_size // 3 :].mean())
    west_mean = float(elev_grid[:, : mesh_grid_size // 3].mean())
    # Put default camera on the LOWER side looking UPHILL toward the summit!
    slope_vec_x = east_mean - west_mean
    slope_vec_z = south_mean - north_mean
    low_angle = math.atan2(-slope_vec_x, -slope_vec_z) + math.radians(16.0)
    cam_x = math.sin(low_angle) * math.cos(el) * cam_dist
    cam_z = math.cos(low_angle) * math.cos(el) * cam_dist
    cam_y = mid_y + math.sin(el) * cam_dist

    # Summit point for summit preset camera
    max_idx = int(np.argmax(elev_grid))
    sj, si = divmod(max_idx, mesh_grid_size)
    sx = -half_w + (si / (mesh_grid_size - 1)) * 2.0 * half_w
    sz = -half_d + (sj / (mesh_grid_size - 1)) * 2.0 * half_d
    sy = field.elev_to_y(float(elev_grid[sj, si]))

    resort_json = {
        "id": slug,
        "nameZh": overrides["nameZh"],
        "nameEn": overrides["nameEn"],
        "tagline": overrides["tagline"],
        "region": overrides["region"],
        "version": date.today().strftime("%Y.%m.%d"),
        "bounds": {
            "minElevM": min_run_e,
            "maxElevM": max_run_e,
            "verticalDropM": max_run_e - min_run_e,
            "widthM": round(half_w * 2.0),
            "depthM": round(half_d * 2.0),
            "radiusM": radius_m,
        },
        "projection": {
            "utmZone": utm_zone,
            "originE": round(origin_e, 2),
            "originN": round(origin_n, 2),
            "baseElevM": round(base_elev, 2),
            "verticalExaggeration": vex,
            "centerLat": round(center_lat, 6),
            "centerLng": round(center_lon, 6),
        },
        "cameras": {
            "overview": {
                "position": [round(cam_x, 1), round(cam_y, 1), round(cam_z, 1)],
                "target": [0.0, round(mid_y, 1), 0.0],
            },
            "summit": {
                "position": [round(sx - math.sin(low_angle) * 650.0, 1), round(sy + 480.0, 1), round(sz - math.cos(low_angle) * 650.0, 1)],
                "target": [round(sx * 0.25, 1), round(mid_y, 1), round(sz * 0.25, 1)],
            },
            "topDown": {
                "position": [0.0, round(mid_y + half_ext * 2.35, 1), round(half_ext * 0.25, 1)],
                "target": [0.0, round(mid_y, 1), 0.0],
            },
        },
        "summary": {
            "runCount": len(runs_out),
            "totalRunLengthKm": round(sum(r["metrics"]["length3dM"] for r in runs_out) / 1000.0, 1),
            # Counts cover lifts people can ride; proposed or disused ones are drawn but not counted.
            "liftCount": sum(1 for l in lifts_out if lift_is_operating(l)),
            "aerialLiftCount": sum(
                1 for l in lifts_out if lift_is_operating(l) and l["type"] not in SURFACE_LIFT_TYPES
            ),
            "nightSkiing": bool(overrides.get("nightSkiing", False)),
            "litRunCount": sum(1 for r in runs_out if r["isLit"]),
        },
        "runs": runs_out,
        "lifts": lifts_out,
    }
    # weatherBaseElevM: elevation of the "山脚" forecast when the lowest run point is not a sensible base.
    for key in ("timeZone", "satelliteSource", "satelliteScenes", "weatherBaseElevM"):
        if key in overrides:
            resort_json[key] = overrides[key]
    if spots_out:
        resort_json["spots"] = spots_out

    # Process optional gladed tree-skiing zones (gladeZones in overrides YAML)
    glade_zones_out: list[dict[str, Any]] = []
    for gz in overrides.get("gladeZones") or []:
        poly_ll = gz.get("polygon") or []
        if len(poly_ll) < 3:
            continue
        poly_xyz: list[list[float]] = []
        elevs_gz: list[float] = []
        xs_gz: list[float] = []
        zs_gz: list[float] = []
        for lon_v, lat_v in poly_ll:
            gx, gz_coord = field.lonlat_to_local_xz(float(lon_v), float(lat_v))
            ge = field.sample_elev(gx, gz_coord)
            gy = field.elev_to_y(ge)
            poly_xyz.append([round(gx, 1), round(gy, 1), round(gz_coord, 1)])
            elevs_gz.append(ge)
            xs_gz.append(gx)
            zs_gz.append(gz_coord)

        # Compute polygon area (shoelace formula in m^2 -> hectares)
        area_m2 = 0.0
        n_v = len(xs_gz)
        for k in range(n_v):
            k2 = (k + 1) % n_v
            area_m2 += xs_gz[k] * zs_gz[k2] - xs_gz[k2] * zs_gz[k]
        area_ha = round(abs(area_m2) * 0.5 / 10000.0, 1)

        cx = sum(xs_gz) / n_v
        cz = sum(zs_gz) / n_v
        ce = field.sample_elev(cx, cz)
        cy = field.elev_to_y(ce)

        # Estimate interior slope stats on a 7x7 bbox grid inside the polygon
        min_x, max_x = min(xs_gz), max(xs_gz)
        min_z, max_z = min(zs_gz), max(zs_gz)
        slopes_in: list[float] = []
        elevs_in = list(elevs_gz)
        for xi in np.linspace(min_x, max_x, 9):
            for zi in np.linspace(min_z, max_z, 9):
                # Ray-cast point-in-polygon
                inside = False
                j_p = n_v - 1
                for i_p in range(n_v):
                    if ((zs_gz[i_p] > zi) != (zs_gz[j_p] > zi)) and (
                        xi < (xs_gz[j_p] - xs_gz[i_p]) * (zi - zs_gz[i_p]) / (zs_gz[j_p] - zs_gz[i_p] + 1e-9) + xs_gz[i_p]
                    ):
                        inside = not inside
                    j_p = i_p
                if inside:
                    e_c = field.sample_elev(float(xi), float(zi))
                    elevs_in.append(e_c)
                    gx_e = (field.sample_elev(float(xi) + 18.0, float(zi)) - field.sample_elev(float(xi) - 18.0, float(zi))) / 36.0
                    gz_e = (field.sample_elev(float(xi), float(zi) + 18.0) - field.sample_elev(float(xi), float(zi) - 18.0)) / 36.0
                    slopes_in.append(math.degrees(math.atan(math.hypot(gx_e, gz_e))))

        avg_s = round(sum(slopes_in) / len(slopes_in), 1) if slopes_in else 18.0
        max_s = round(float(np.percentile(slopes_in, 95)), 1) if slopes_in else 24.0
        e_max_gz = round(max(elevs_in))
        e_min_gz = round(min(elevs_in))

        # Match aerial lifts whose top station sits higher than glade upper entry and within 950m
        served_lifts: list[str] = []
        for lift in lifts_out:
            if lift["type"] in SURFACE_LIFT_TYPES or not lift_is_operating(lift):
                continue
            ltx, _, ltz = lift["topStation"]["pos"]
            if lift["topStation"]["elevM"] >= e_max_gz - 35 and math.hypot(ltx - cx, ltz - cz) <= 1350.0:
                served_lifts.append(lift["id"])

        gz_diff = gz.get("difficulty") or "advanced"
        glade_zones_out.append({
            "id": str(gz["id"]),
            "nameZh": str(gz["nameZh"]),
            "nameEn": str(gz.get("nameEn") or ""),
            "difficulty": gz_diff,
            "difficultyCn": DIFF_CN.get(gz_diff, "高级道"),
            "areaHa": area_ha,
            "minElevM": e_min_gz,
            "maxElevM": e_max_gz,
            "avgSlopeDeg": avg_s,
            "maxSlopeDeg": max_s,
            "forestCanopyPct": float(gz.get("forestCanopyPct") or 95.0),
            "adjacentRuns": list(gz.get("adjacentRuns") or []),
            "entryHint": str(gz.get("entryHint") or ""),
            "servedByLiftIds": served_lifts[:4],
            "centroid": [round(cx, 1), round(cy, 1), round(cz, 1)],
            "polygon": poly_xyz,
        })

    if glade_zones_out:
        resort_json["gladeZones"] = glade_zones_out
    if overrides.get("widthAttribution"):
        resort_json["widthAttribution"] = overrides["widthAttribution"]

    apply_official_run_specs(resort_json, overrides)
    write_resort_json(out_dir / "resort.json", resort_json)

    # Asset bundle stats for manifest: freshly built files come from the staging dir, while the
    # previously baked satellite.webp stays in the published bundle until bake_satellite.py runs.
    files_meta: dict[str, Any] = {}
    total_bytes = 0
    for fname in BUNDLE_FILES:
        fp = (out_dir if fname in GENERATED_FILES else OUT_ROOT / slug) / fname
        if not fp.exists():
            continue
        files_meta[fname] = file_metadata(fp)
        total_bytes += files_meta[fname]["bytes"]

    print(
        f"[build:{slug}] Done! runs={len(runs_out)} ({resort_json['summary']['totalRunLengthKm']}km), "
        f"lifts={len(lifts_out)}, elev={min_run_e}-{max_run_e}m, bundle={total_bytes/1024:.0f} KB",
        flush=True,
    )

    return {
        "id": slug,
        "nameZh": overrides["nameZh"],
        "nameEn": overrides["nameEn"],
        "tagline": overrides["tagline"],
        "minElevM": min_run_e,
        "maxElevM": max_run_e,
        "verticalDropM": max_run_e - min_run_e,
        "runCount": len(runs_out),
        "totalRunLengthKm": resort_json["summary"]["totalRunLengthKm"],
        "liftCount": resort_json["summary"]["liftCount"],
        "aerialLiftCount": resort_json["summary"]["aerialLiftCount"],
        "nightSkiing": resort_json["summary"]["nightSkiing"],
        # Read back from disk so the footprint is computed from exactly what validate_bundle.py sees
        "footprint": resort_footprint(json.loads((out_dir / "resort.json").read_text(encoding="utf-8"))),
        "bundleBytes": total_bytes,
        "files": files_meta,
    }


def apply_official_run_specs(resort: dict[str, Any], overrides: dict[str, Any]) -> None:
    by_name = overrides.get("officialRunSpecsByName") or {}
    runs = resort["runs"]
    for run in runs:
        run.pop("officialSpecs", None)
    resort.pop("officialRunAttribution", None)
    if not by_name:
        return

    resort["officialRunAttribution"] = overrides["officialRunAttribution"]
    # Apply full-run specs only after aggregation, not to individual OpenSkiData features.
    for name, config in by_name.items():
        matches = [run for run in runs if run["nameZh"] == name]
        if len(matches) != 1:
            raise ValueError(f"{resort['id']}: expected one aggregate run named {name!r}, found {len(matches)}")
        run = matches[0]
        specs = dict(config)
        if specs.pop("applyDifficultyToMap", False):
            if specs.get("mapCoverageIncomplete"):
                raise ValueError(f"{resort['id']}: cannot apply full-run difficulty to incomplete map run {name!r}")
            difficulty = specs["difficulty"]
            run["difficultyCn"] = DIFF_CN[difficulty]
            run["difficulty"] = difficulty
            for segment in run["segments"]:
                segment["difficulty"] = difficulty
        run["officialSpecs"] = specs


def write_text_atomic(path: Path, text: str) -> None:
    """Write via a sibling temp file and rename, so readers never see a half-written file."""
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def publish_staged_files(stage_dir: Path, out_dir: Path) -> None:
    """Replace the published generated files with freshly built ones, one atomic rename each."""
    out_dir.mkdir(parents=True, exist_ok=True)
    for fname in GENERATED_FILES:
        # Copy next to the target first so the rename also works when the cache is on another disk.
        tmp = out_dir / f".{fname}.tmp"
        shutil.copyfile(stage_dir / fname, tmp)
        os.replace(tmp, out_dir / fname)


def write_resort_json(path: Path, resort: dict[str, Any]) -> None:
    write_text_atomic(path, json.dumps(resort, ensure_ascii=False, separators=(",", ":")))


def file_metadata(path: Path) -> dict[str, Any]:
    raw = path.read_bytes()
    return {"bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()[:16]}


def update_official_run_specs(slug: str) -> None:
    overrides = yaml.safe_load((OVERRIDES_DIR / f"{slug}.yaml").read_text(encoding="utf-8"))
    resort_path = OUT_ROOT / slug / "resort.json"
    resort = json.loads(resort_path.read_text(encoding="utf-8"))
    manifest_path = OUT_ROOT / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    entry = next((entry for entry in manifest["resorts"] if entry["id"] == slug), None)
    if entry is None:
        raise ValueError(f"{slug}: missing manifest entry")

    apply_official_run_specs(resort, overrides)
    write_resort_json(resort_path, resort)
    entry["files"]["resort.json"] = file_metadata(resort_path)
    entry["bundleBytes"] = sum(file["bytes"] for file in entry["files"].values())
    write_text_atomic(manifest_path, json.dumps(manifest, ensure_ascii=False, indent=2))
    print(f"[build:{slug}] Updated official run specs and manifest without rebuilding geometry.")


ENGLISH_NAME_RESORT_SLUGS = (
    "snoqualmie",
    "stevens-pass",
    "crystal-mountain",
    "mt-baker",
    "whistler-blackcomb",
)


ALL_RESORT_SLUGS = (
    "wanlong",
    "genting",
    "thaiwoo",
    "fulong",
    "xueruyi",
    "jinshanling",
    "beidahu",
    "songhuahu",
    "changbaishan",
    "jikepulin",
    "koktokay",
    "jiangjunshan",
    "silkroad",
    *ENGLISH_NAME_RESORT_SLUGS,
)


def main() -> None:
    requested = sys.argv[1:]
    if requested[:1] == ["--official-run-specs-only"]:
        if len(requested) != 2 or requested[1] not in ALL_RESORT_SLUGS:
            raise SystemExit("Usage: build_resorts.py --official-run-specs-only <resort-slug>")
        update_official_run_specs(requested[1])
        return

    raw_path = CACHE_DIR / "openskidata_resorts.json"
    if not raw_path.exists():
        legacy_path = CACHE_DIR / "chongli_openskidata.json"
        raw_path = legacy_path if legacy_path.exists() else raw_path
    if not raw_path.exists():
        raise FileNotFoundError(f"Missing {raw_path}. Run fetch_openskidata.py first.")

    raw_bundle = json.loads(raw_path.read_text(encoding="utf-8"))
    OUT_ROOT.mkdir(parents=True, exist_ok=True)

    if requested:
        target_slugs = requested
    else:
        available = {f["_resortSlug"] for f in raw_bundle.get("runs", []) + raw_bundle.get("lifts", [])}
        target_slugs = [s for s in ALL_RESORT_SLUGS if s in available and (OVERRIDES_DIR / f"{s}.yaml").exists()]

    manifest_path = OUT_ROOT / "manifest.json"
    existing_by_id: dict[str, dict[str, Any]] = {}
    if requested and manifest_path.exists():
        prev = json.loads(manifest_path.read_text(encoding="utf-8"))
        for entry in prev.get("resorts", []):
            existing_by_id[entry["id"]] = entry

    built_by_id: dict[str, dict[str, Any]] = dict(existing_by_id)
    STAGING_ROOT.mkdir(parents=True, exist_ok=True)
    staging_dir = Path(tempfile.mkdtemp(prefix="build-", dir=STAGING_ROOT))
    try:
        for slug in target_slugs:
            try:
                built_by_id[slug] = build_resort(slug, raw_bundle, out_dir=staging_dir / slug)
            except Exception:
                print(
                    f"\n[build:{slug}] FAILED. No published resort files or manifest.json were changed.",
                    file=sys.stderr,
                    flush=True,
                )
                raise

        # Every requested resort built: publish their files, then the manifest that describes them.
        for slug in target_slugs:
            publish_staged_files(staging_dir / slug, OUT_ROOT / slug)

        ordered_ids = [s for s in ALL_RESORT_SLUGS if s in built_by_id] + [
            s for s in built_by_id if s not in ALL_RESORT_SLUGS
        ]
        resorts_manifest = [built_by_id[s] for s in ordered_ids]

        manifest = {
            "schemaVersion": "1.0.0",
            "builtAt": date.today().isoformat(),
            "attribution": (
                "Data from OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), "
                "Skimap.org, Who's On First; Elevation via Mapterhorn (Copernicus GLO-30), "
                "fallback AWS Terrain Tiles. U.S. orthoimagery: USDA, USGS The National Map. "
                "Contains modified Copernicus Sentinel data 2026."
            ),
            "resorts": resorts_manifest,
        }
        write_text_atomic(manifest_path, json.dumps(manifest, ensure_ascii=False, indent=2))
    finally:
        shutil.rmtree(staging_dir, ignore_errors=True)
    print(f"\n[build] Wrote {manifest_path} ({len(resorts_manifest)} resorts ready).")


if __name__ == "__main__":
    main()
