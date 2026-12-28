"""Validate all generated 3D ski resort bundles for integrity,
numeric sanity, non-clipping lifts, and mobile bundle size budgets.

Integrity means manifest.json, each resort's files and resort.json describe the same build:
recorded sizes and sha256 prefixes match the files, terrain.glb has the footprint stated in
resort.json, the manifest footprint matches the runs and lifts, and no stray files or unlisted
resort directories would be published."""

from __future__ import annotations

import hashlib
import json
import math
import struct
import sys
from pathlib import Path
from typing import Any

from resort_footprint import resort_footprint
from resort_schema import SURFACE_LIFT_TYPES

OUT_ROOT = Path(__file__).resolve().parent.parent.parent.parent / "apps" / "web" / "public" / "resorts"
MAX_BUNDLE_BYTES = 9_500_000  # 9.5 MB ceiling per resort (accommodates 251x251 mega-resort GLB + lazy-loaded 4096px satellite.webp)
BUNDLE_FILES = ("resort.json", "terrain.glb", "albedo.webp", "slope.webp", "satellite.webp")
IGNORED_FILES = {".DS_Store", "Thumbs.db"}  # OS junk that .gitignore keeps out of the repo
EXTENT_TOLERANCE_M = 1.5  # resort.json rounds the terrain footprint to whole metres


def check_finite(val: float, label: str, errors: list[str]) -> None:
    if not isinstance(val, (int, float)) or not math.isfinite(val):
        errors.append(f"Non-finite number at {label}: {val!r}")


def read_glb(path: Path, errors: list[str]) -> dict[str, Any] | None:
    """Check the GLB header and return its glTF JSON chunk."""
    raw = path.read_bytes()
    if len(raw) < 20:
        errors.append(f"{path}: GLB too small")
        return None
    magic, version, length = struct.unpack("<III", raw[:12])
    if magic != 0x46546C67 or version != 2 or length != len(raw):
        errors.append(f"{path}: Invalid GLB header (magic={hex(magic)}, v={version}, len={length}/{len(raw)})")
        return None
    chunk_len, chunk_type = struct.unpack("<II", raw[12:20])
    if chunk_type != 0x4E4F534A:
        errors.append(f"{path}: first GLB chunk is not JSON")
        return None
    try:
        return json.loads(raw[20 : 20 + chunk_len])
    except ValueError as exc:
        errors.append(f"{path}: unreadable glTF JSON ({exc})")
        return None


def check_terrain_extent(slug: str, gltf: dict[str, Any], bounds: dict[str, Any], errors: list[str]) -> None:
    """terrain.glb must span exactly the footprint resort.json was built for."""
    try:
        position = gltf["meshes"][0]["primitives"][0]["attributes"]["POSITION"]
        accessor = gltf["accessors"][position]
        (min_x, _, min_z), (max_x, _, max_z) = accessor["min"], accessor["max"]
    except (KeyError, IndexError, TypeError, ValueError):
        errors.append(f"{slug}: terrain.glb has no POSITION min/max to compare with resort.json bounds")
        return
    for axis, lo, hi, key in (("x", min_x, max_x, "widthM"), ("z", min_z, max_z, "depthM")):
        expected = float(bounds[key])
        if abs((hi - lo) - expected) > EXTENT_TOLERANCE_M or abs(hi + lo) > EXTENT_TOLERANCE_M:
            errors.append(
                f"{slug}: terrain.glb spans {lo:.1f}..{hi:.1f} m on {axis}, but resort.json "
                f"bounds.{key}={expected:g} (terrain and resort.json come from different builds)"
            )


def check_manifest_files(slug: str, entry: dict[str, Any], r_dir: Path, errors: list[str]) -> None:
    """Sizes and sha256 prefixes recorded in manifest.json must match the files on disk."""
    files = entry.get("files") or {}
    for fname in sorted(set(files) - set(BUNDLE_FILES)):
        errors.append(f"{slug}: manifest.json lists unexpected file {fname}")
    total = 0
    for fname in BUNDLE_FILES:
        meta = files.get(fname)
        if not isinstance(meta, dict):
            errors.append(f"{slug}: manifest.json has no size/sha256 for {fname}")
            continue
        total += int(meta.get("bytes") or 0)
        fp = r_dir / fname
        if not fp.is_file():
            continue  # already reported as missing
        raw = fp.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        recorded = str(meta.get("sha256") or "")
        if meta.get("bytes") != len(raw) or len(recorded) < 16 or not digest.startswith(recorded):
            errors.append(
                f"{slug}: {fname} does not match manifest.json (file {len(raw)} B, sha256 {digest[:16]}; "
                f"manifest {meta.get('bytes')} B, sha256 {recorded or '-'})"
            )
    if entry.get("bundleBytes") != total:
        errors.append(f"{slug}: manifest.json bundleBytes={entry.get('bundleBytes')}, but its files add up to {total}")


def check_footprint(slug: str, entry: dict[str, Any], data: dict[str, Any], errors: list[str]) -> None:
    """manifest.json footprint must be the hull of the runs and lifts in resort.json. The web app
    uses it to pick the resort for a GPS position. A 2e-5 degree tolerance absorbs libm differences."""
    expected = resort_footprint(data)
    recorded = entry.get("footprint")
    if (
        not isinstance(recorded, list)
        or len(recorded) != len(expected)
        or any(
            not isinstance(p, list) or len(p) != 2 or abs(p[0] - e[0]) > 2e-5 or abs(p[1] - e[1]) > 2e-5
            for p, e in zip(recorded, expected)
        )
    ):
        errors.append(f"{slug}: manifest.json footprint does not match the runs and lifts in resort.json")


def main() -> None:
    errors: list[str] = []
    manifest_path = OUT_ROOT / "manifest.json"
    if not manifest_path.exists():
        print("ERROR: manifest.json missing")
        sys.exit(1)

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    resorts = manifest.get("resorts", [])
    if len(resorts) < 1:
        errors.append("Expected at least 1 ski resort in manifest")

    ids = [entry.get("id") for entry in resorts]
    for dup in sorted({i for i in ids if ids.count(i) > 1}):
        errors.append(f"{dup}: listed more than once in manifest.json")
    for name in sorted(p.name for p in OUT_ROOT.iterdir() if p.is_dir() and p.name not in ids):
        errors.append(f"{name}: resort directory is not listed in manifest.json")

    for entry in resorts:
        slug = entry["id"]
        r_dir = OUT_ROOT / slug
        errors_before = len(errors)
        if not r_dir.is_dir():
            errors.append(f"{slug}: listed in manifest.json, but {r_dir.name}/ does not exist")
            print(f"[FAIL] {slug}")
            continue

        bundle_bytes = 0
        missing = False
        for fname in BUNDLE_FILES:
            fp = r_dir / fname
            if not fp.is_file() or fp.stat().st_size == 0:
                errors.append(f"{slug}: missing or empty {fname}")
                missing = True
            else:
                bundle_bytes += fp.stat().st_size
        for name in sorted(p.name for p in r_dir.iterdir() if p.name not in BUNDLE_FILES and p.name not in IGNORED_FILES):
            errors.append(f"{slug}: unexpected file {name} in the bundle directory")
        check_manifest_files(slug, entry, r_dir, errors)

        if bundle_bytes > MAX_BUNDLE_BYTES:
            errors.append(f"{slug}: bundle size {bundle_bytes} exceeds budget {MAX_BUNDLE_BYTES}")
        if missing:
            print(f"[FAIL] {slug}")
            continue

        gltf = read_glb(r_dir / "terrain.glb", errors)

        data = json.loads((r_dir / "resort.json").read_text(encoding="utf-8"))
        if data.get("id") != slug:
            errors.append(f"{slug}: resort.json id is {data.get('id')!r}")
        if gltf is not None:
            check_terrain_extent(slug, gltf, data["bounds"], errors)
        check_footprint(slug, entry, data, errors)

        base = data.get("weatherBaseElevM")
        if base is not None and not (
            isinstance(base, (int, float)) and data["bounds"]["minElevM"] <= base < data["bounds"]["maxElevM"]
        ):
            errors.append(f"{slug}: weatherBaseElevM={base!r} must lie between the lowest and highest run point")

        runs = data.get("runs", [])
        lifts = data.get("lifts", [])
        if len(runs) < 5:
            errors.append(f"{slug}: unexpectedly few runs ({len(runs)})")
        if len(lifts) < 2:
            errors.append(f"{slug}: unexpectedly few lifts ({len(lifts)})")

        for r in runs:
            m = r["metrics"]
            for k in ("length3dM", "verticalDropM", "maxElevM", "minElevM", "avgSlopeDeg", "maxSlopeDeg"):
                check_finite(m[k], f"{slug}.{r['id']}.{k}", errors)
            if m["length3dM"] <= 0:
                errors.append(f"{slug}.{r['id']}: non-positive length")
            if m["maxSlopeDeg"] > 62.0:
                errors.append(f"{slug}.{r['id']}: unrealistic maxSlopeDeg={m['maxSlopeDeg']}")
            if m["avgSlopeDeg"] > m["maxSlopeDeg"] + 0.1:
                errors.append(f"{slug}.{r['id']}: avgSlopeDeg={m['avgSlopeDeg']} exceeds maxSlopeDeg={m['maxSlopeDeg']}")
            if m["verticalDropM"] > m["maxElevM"] - m["minElevM"] + 1:
                errors.append(f"{slug}.{r['id']}: verticalDropM={m['verticalDropM']} exceeds its elevation range")
            if not r.get("profile"):
                errors.append(f"{slug}.{r['id']}: missing elevation profile")

        for l in lifts:
            m = l["metrics"]
            check_finite(m["length3dM"], f"{slug}.{l['id']}.length3dM", errors)
            if l["type"] in SURFACE_LIFT_TYPES:
                if len(l.get("cableUp", [])) < 2:
                    errors.append(f"{slug}.{l['id']}: surface lift missing uphill track")
            else:
                if not l.get("pylons"):
                    errors.append(f"{slug}.{l['id']}: aerial lift missing pylons")
                if len(l.get("cableUp", [])) < 2 or len(l.get("cableDown", [])) < 2:
                    errors.append(f"{slug}.{l['id']}: aerial lift missing dual cables")
            if l.get("status") == "operating":
                errors.append(f"{slug}.{l['id']}: operating lifts must omit status")
            if "status" in l and l["servesRunIds"]:
                errors.append(f"{slug}.{l['id']}: {l['status']} lift must not serve runs")

        # Lifts that are not operating are drawn but cannot be ridden or counted.
        idle = {l["id"] for l in lifts if "status" in l}
        for item in runs + data.get("gladeZones", []):
            for lid in sorted(idle.intersection(item.get("servedByLiftIds", []))):
                errors.append(f"{slug}.{item['id']}: served by non-operating lift {lid}")
        operating = [l for l in lifts if "status" not in l]
        aerial = sum(1 for l in operating if l["type"] not in SURFACE_LIFT_TYPES)
        summary = data["summary"]
        if (summary["liftCount"], summary["aerialLiftCount"]) != (len(operating), aerial):
            errors.append(
                f"{slug}: summary counts {summary['liftCount']}/{summary['aerialLiftCount']} lifts, "
                f"but {len(operating)}/{aerial} operate"
            )
        if (entry.get("liftCount"), entry.get("aerialLiftCount")) != (summary["liftCount"], summary["aerialLiftCount"]):
            errors.append(f"{slug}: manifest lift counts differ from resort.json")

        status = "OK" if len(errors) == errors_before else "FAIL"
        print(
            f"[{status}] {slug:8s} | {data['nameZh']:8s} | runs={len(runs):2d} ({data['summary']['totalRunLengthKm']:4.1f}km) | "
            f"lifts={len(lifts):2d} | drop={data['bounds']['verticalDropM']:3d}m | "
            f"bundle={bundle_bytes/1024:6.1f} KB"
        )

    if errors:
        print("\nVALIDATION FAILED:")
        for err in errors:
            print("  -", err)
        sys.exit(1)

    print(f"\nALL {len(resorts)} RESORT BUNDLES PASSED VALIDATION.")


if __name__ == "__main__":
    main()
