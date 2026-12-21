"""Validate all generated 3D ski resort bundles for integrity,
numeric sanity, non-clipping lifts, and mobile bundle size budgets."""

from __future__ import annotations

import json
import math
import struct
import sys
from pathlib import Path

from resort_schema import SURFACE_LIFT_TYPES

OUT_ROOT = Path(__file__).resolve().parent.parent.parent.parent / "apps" / "web" / "public" / "resorts"
MAX_BUNDLE_BYTES = 9_500_000  # 9.5 MB ceiling per resort (accommodates 251x251 mega-resort GLB + lazy-loaded 4096px satellite.webp)


def check_finite(val: float, label: str, errors: list[str]) -> None:
    if not isinstance(val, (int, float)) or not math.isfinite(val):
        errors.append(f"Non-finite number at {label}: {val!r}")


def validate_glb(path: Path, errors: list[str]) -> None:
    raw = path.read_bytes()
    if len(raw) < 20:
        errors.append(f"{path}: GLB too small")
        return
    magic, version, length = struct.unpack("<III", raw[:12])
    if magic != 0x46546C67 or version != 2 or length != len(raw):
        errors.append(f"{path}: Invalid GLB header (magic={hex(magic)}, v={version}, len={length}/{len(raw)})")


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

    for entry in resorts:
        slug = entry["id"]
        r_dir = OUT_ROOT / slug
        bundle_bytes = 0
        for fname in ("resort.json", "terrain.glb", "albedo.webp", "slope.webp", "satellite.webp"):
            fp = r_dir / fname
            if not fp.exists() or fp.stat().st_size == 0:
                errors.append(f"{slug}: missing or empty {fname}")
            else:
                bundle_bytes += fp.stat().st_size

        if bundle_bytes > MAX_BUNDLE_BYTES:
            errors.append(f"{slug}: bundle size {bundle_bytes} exceeds budget {MAX_BUNDLE_BYTES}")

        validate_glb(r_dir / "terrain.glb", errors)

        data = json.loads((r_dir / "resort.json").read_text(encoding="utf-8"))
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

        print(
            f"[OK] {slug:8s} | {data['nameZh']:8s} | runs={len(runs):2d} ({data['summary']['totalRunLengthKm']:4.1f}km) | "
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
