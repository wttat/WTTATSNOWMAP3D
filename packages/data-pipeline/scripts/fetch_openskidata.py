"""Stream-extract Chongli 4 major ski resorts from OpenSkiData GeoJSON endpoints.

Avoids writing multi-hundred-MB global GeoJSON files to disk by streaming line-by-line
from `curl --compressed` and keeping only features belonging to Wanlong, Genting,
Thaiwoo, and Fulong.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

CURL_BIN = shutil.which("curl.exe") or shutil.which("curl") or "curl"
CACHE_DIR = Path(__file__).resolve().parent.parent / "cache"
OUT_FILE = CACHE_DIR / "chongli_openskidata.json"

TARGET_RESORTS: dict[str, list[str]] = {
    "wanlong": ["Wanlong Paradise", "万龙度假天堂"],
    "genting": ["密苑云顶", "Yunding Resort", "云顶滑雪公园"],
    "thaiwoo": ["太舞滑雪场", "Thaiwoo"],
    "fulong": ["富龙滑雪场", "Fulong"],
}

ENDPOINTS = {
    "ski_areas": "https://tiles.openskimap.org/geojson/ski_areas.geojson",
    "lifts": "https://tiles.openskimap.org/geojson/lifts.geojson",
    "runs": "https://tiles.openskimap.org/geojson/runs.geojson",
    "spots": "https://tiles.openskimap.org/geojson/spots.geojson",
}

# Chongli broad bounding box (lon_min, lat_min, lon_max, lat_max)
CHONGLI_BBOX = (115.25, 40.85, 115.50, 41.02)


def match_resort_from_text(text: str) -> str | None:
    for slug, keywords in TARGET_RESORTS.items():
        for kw in keywords:
            if kw in text:
                return slug
    return None


def feature_in_bbox(geom: dict[str, Any], bbox: tuple[float, float, float, float]) -> bool:
    lon_min, lat_min, lon_max, lat_max = bbox
    coords = geom.get("coordinates")
    if not coords:
        return False

    def first_point(c: Any) -> tuple[float, float] | None:
        if isinstance(c, (list, tuple)) and c:
            if isinstance(c[0], (int, float)) and len(c) >= 2:
                return float(c[0]), float(c[1])
            return first_point(c[0])
        return None

    pt = first_point(coords)
    if not pt:
        return False
    lon, lat = pt
    return lon_min <= lon <= lon_max and lat_min <= lat <= lat_max


def stream_filter_geojson(url: str, label: str, area_id_to_slug: dict[str, str] | None = None) -> list[dict[str, Any]]:
    print(f"[fetch] Streaming {label} from {url} ...", flush=True)
    cmd = [CURL_BIN, "-sSL", "--compressed", "--max-time", "240", url]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdout is not None

    matched: list[dict[str, Any]] = []
    line_count = 0

    for raw_line in proc.stdout:
        line_count += 1
        # Fast byte-level prefilter: China ISO code or known resort substrings
        if b'"CN"' not in raw_line and b'115.' not in raw_line:
            continue
        text = raw_line.decode("utf-8", errors="ignore").strip().rstrip(",")
        if not text.startswith("{") or '"Feature"' not in text:
            continue
        try:
            feat = json.loads(text)
        except json.JSONDecodeError:
            continue

        geom = feat.get("geometry") or {}
        if not feature_in_bbox(geom, CHONGLI_BBOX):
            continue

        props = feat.get("properties") or {}
        slug: str | None = None

        if label == "ski_areas":
            slug = match_resort_from_text(str(props.get("name") or ""))
        else:
            for sa in props.get("skiAreas") or []:
                sa_props = sa.get("properties") or {}
                sa_id = sa_props.get("id")
                if area_id_to_slug and sa_id in area_id_to_slug:
                    slug = area_id_to_slug[sa_id]
                    break
                slug = match_resort_from_text(str(sa_props.get("name") or ""))
                if slug:
                    break

        if slug:
            feat["_resortSlug"] = slug
            matched.append(feat)

    stderr_out = proc.stderr.read().decode("utf-8", errors="ignore") if proc.stderr else ""
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"curl failed for {url} (exit {ret}): {stderr_out}")

    print(f"[fetch] {label}: scanned {line_count:,} lines, matched {len(matched)} Chongli features.", flush=True)
    return matched


def main() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    # Clean up temporary CSVs if present
    for csv_name in ("ski_areas.csv", "lifts.csv", "runs.csv", "spots.csv", "chongli_osm.json"):
        p = CACHE_DIR / csv_name
        if p.exists():
            p.unlink()

    ski_areas = stream_filter_geojson(ENDPOINTS["ski_areas"], "ski_areas")
    area_id_to_slug: dict[str, str] = {}
    for feat in ski_areas:
        sa_id = (feat.get("properties") or {}).get("id")
        if sa_id:
            area_id_to_slug[sa_id] = feat["_resortSlug"]

    lifts = stream_filter_geojson(ENDPOINTS["lifts"], "lifts", area_id_to_slug)
    runs = stream_filter_geojson(ENDPOINTS["runs"], "runs", area_id_to_slug)
    spots = stream_filter_geojson(ENDPOINTS["spots"], "spots", area_id_to_slug)

    bundle = {
        "ski_areas": ski_areas,
        "lifts": lifts,
        "runs": runs,
        "spots": spots,
    }
    OUT_FILE.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")
    print(f"[fetch] Saved {OUT_FILE} ({OUT_FILE.stat().st_size / 1024:.1f} KB)")

    # Print summary per resort
    for slug in TARGET_RESORTS:
        r_cnt = sum(1 for f in runs if f["_resortSlug"] == slug)
        l_cnt = sum(1 for f in lifts if f["_resortSlug"] == slug)
        s_cnt = sum(1 for f in spots if f["_resortSlug"] == slug)
        print(f"  - {slug:10s}: runs={r_cnt:2d}, lifts={l_cnt:2d}, spots={s_cnt:2d}")


if __name__ == "__main__":
    main()
