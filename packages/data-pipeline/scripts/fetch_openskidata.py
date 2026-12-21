"""Stream-extract configured ski resorts from OpenSkiData GeoJSON endpoints.

Avoids writing multi-hundred-MB global GeoJSON files to disk by streaming line-by-line
from `curl --compressed` and keeping only features belonging to configured resorts.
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
OUT_FILE = CACHE_DIR / "openskidata_resorts.json"

TARGET_RESORTS: dict[str, list[str]] = {
    # 崇礼 (UTM 50N)
    "wanlong": ["Wanlong Paradise", "万龙度假天堂", "万龙滑雪场"],
    "genting": ["密苑云顶", "Yunding Resort", "Genting Resort", "云顶滑雪公园"],
    "thaiwoo": ["太舞滑雪场", "太舞滑雪小镇", "Thaiwoo"],
    "fulong": ["富龙滑雪场", "Fulong"],
    "xueruyi": ["雪如意滑雪场", "雪如意", "Snow Ruyi"],
    # 承德 (UTM 50N)
    "jinshanling": ["金山岭滑雪场", "金山岭银河", "Jinshanling"],
    # 吉林 (UTM 52N)
    "beidahu": ["Beidahu Ski Resort", "北大湖滑雪度假区", "北大湖滑雪场", "北大湖"],
    "songhuahu": ["Songhua Lake Ski Resort", "Vanke Songhua", "松花湖滑雪场", "松花湖"],
    "changbaishan": ["ChangBaiShan International Resort", "长白山国际度假区", "万达长白山", "(长白山)"],
    # 新疆 (UTM 45N / 46N)
    "jikepulin": ["禾木（吉克普林）", "吉克普林", "Jikepulin"],
    "koktokay": ["Koktokay Ski Resort", "可可托海滑雪场", "可可托海国际滑雪"],
    "jiangjunshan": ["将军山滑雪场", "将军山国际滑雪", "Jiangjunshan"],
    "silkroad": ["丝绸之路滑雪场", "丝绸之路国际", "Silk Road Ski Resort"],
    # Washington (UTM 10N)
    "snoqualmie": [
        "Three Summits", "The Summit at Snoqualmie", "Alpental",
        "Summit West", "Summit Central", "Summit East",
    ],
    "stevens-pass": ["Stevens Pass"],
    "crystal-mountain": ["Crystal Mountain"],
    "mt-baker": ["Mt Baker", "Mt. Baker", "Mount Baker"],
    # British Columbia (UTM 10N)
    "whistler-blackcomb": [
        "Whistler Blackcomb", "Whistler-Blackcomb", "Whistler - Blackcomb",
        "Whistler Mountain", "Blackcomb Mountain",
    ],
}

ENDPOINTS = {
    "ski_areas": "https://tiles.openskimap.org/geojson/ski_areas.geojson",
    "lifts": "https://tiles.openskimap.org/geojson/lifts.geojson",
    "runs": "https://tiles.openskimap.org/geojson/runs.geojson",
    "spots": "https://tiles.openskimap.org/geojson/spots.geojson",
}

# Per-resort geographic bounding boxes (lon_min, lat_min, lon_max, lat_max)
RESORT_BBOXES: dict[str, tuple[float, float, float, float]] = {
    "wanlong": (115.32, 40.91, 115.46, 41.01),
    "genting": (115.36, 40.91, 115.48, 41.01),
    "thaiwoo": (115.38, 40.86, 115.50, 40.96),
    "fulong": (115.25, 40.92, 115.36, 41.02),
    "xueruyi": (115.445, 40.895, 115.535, 40.960),
    "jinshanling": (117.44, 40.74, 117.55, 40.84),
    "beidahu": (126.45, 43.30, 126.80, 43.54),
    "songhuahu": (126.45, 43.55, 126.80, 43.80),
    "changbaishan": (127.43, 42.04, 127.58, 42.17),
    "jikepulin": (87.30, 48.45, 87.80, 48.75),
    "koktokay": (89.80, 47.00, 90.30, 47.35),
    "jiangjunshan": (87.95, 47.70, 88.35, 47.98),
    "silkroad": (87.25, 43.32, 87.60, 43.58),
    "snoqualmie": (-121.455, 47.373, -121.386, 47.456),
    "stevens-pass": (-121.120, 47.716, -121.058, 47.754),
    "crystal-mountain": (-121.519, 46.900, -121.456, 46.965),
    "mt-baker": (-121.696, 48.838, -121.636, 48.873),
    "whistler-blackcomb": (-123.020, 50.035, -122.840, 50.139),
}

# Who's On First country codes narrow the stream before JSON parsing.
PREFILTER_BYTES = (b'"CN"', b'"US"', b'"CA"')
REQUIRE_AREA_LINK = {"snoqualmie", "stevens-pass", "crystal-mountain", "mt-baker", "whistler-blackcomb"}


def match_resort_from_text(text: str, candidate_slugs: list[str] | None = None) -> str | None:
    slugs = candidate_slugs if candidate_slugs is not None else list(TARGET_RESORTS.keys())
    for slug in slugs:
        for kw in TARGET_RESORTS[slug]:
            if kw in text:
                return slug
    return None


def feature_first_point(geom: dict[str, Any]) -> tuple[float, float] | None:
    coords = geom.get("coordinates")
    if not coords:
        return None

    def first_point(c: Any) -> tuple[float, float] | None:
        if isinstance(c, (list, tuple)) and c:
            if isinstance(c[0], (int, float)) and len(c) >= 2:
                return float(c[0]), float(c[1])
            return first_point(c[0])
        return None

    return first_point(coords)


def matching_bbox_slugs(geom: dict[str, Any]) -> list[str]:
    pt = feature_first_point(geom)
    if not pt:
        return []
    lon, lat = pt
    hits: list[str] = []
    for slug, (lon_min, lat_min, lon_max, lat_max) in RESORT_BBOXES.items():
        if lon_min <= lon <= lon_max and lat_min <= lat <= lat_max:
            hits.append(slug)
    return hits


def stream_filter_geojson(url: str, label: str, area_id_to_slug: dict[str, str] | None = None) -> list[dict[str, Any]]:
    print(f"[fetch] Streaming {label} from {url} ...", flush=True)
    cmd = [CURL_BIN, "-fsSL", "--compressed", "--max-time", "300", url]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdout is not None

    matched: list[dict[str, Any]] = []
    line_count = 0

    for raw_line in proc.stdout:
        line_count += 1
        if not any(tok in raw_line for tok in PREFILTER_BYTES):
            continue
        text = raw_line.decode("utf-8", errors="ignore").strip().rstrip(",")
        if not text.startswith("{") or '"Feature"' not in text:
            continue
        try:
            feat = json.loads(text)
        except json.JSONDecodeError:
            continue

        geom = feat.get("geometry") or {}
        bbox_slugs = matching_bbox_slugs(geom)
        if not bbox_slugs:
            continue

        props = feat.get("properties") or {}
        slug: str | None = None

        if label == "ski_areas":
            slug = match_resort_from_text(str(props.get("name") or ""), bbox_slugs)
        else:
            for sa in props.get("skiAreas") or []:
                sa_props = sa.get("properties") or {}
                sa_id = sa_props.get("id")
                if area_id_to_slug and sa_id in area_id_to_slug and area_id_to_slug[sa_id] in bbox_slugs:
                    slug = area_id_to_slug[sa_id]
                    break
                slug = match_resort_from_text(str(sa_props.get("name") or ""), bbox_slugs)
                if slug:
                    break
            # Proximity alone would incorrectly count nearby backcountry pistes.
            if (
                slug is None and len(bbox_slugs) == 1 and not props.get("skiAreas")
                and (label == "spots" or bbox_slugs[0] not in REQUIRE_AREA_LINK)
            ):
                slug = bbox_slugs[0]

        if slug:
            feat["_resortSlug"] = slug
            matched.append(feat)

    stderr_out = proc.stderr.read().decode("utf-8", errors="ignore") if proc.stderr else ""
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"curl failed for {url} (exit {ret}): {stderr_out}")

    print(f"[fetch] {label}: scanned {line_count:,} lines, matched {len(matched)} target resort features.", flush=True)
    return matched


def main() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    # Clean up temporary CSVs if present
    for csv_name in ("ski_areas.csv", "lifts.csv", "runs.csv", "spots.csv"):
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
