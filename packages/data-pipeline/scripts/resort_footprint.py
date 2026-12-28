"""Footprint of a resort: the convex hull of its run and lift network as [lat, lng] pairs.

manifest.json lists the footprint of every resort, so the web app can tell which resort a GPS
position belongs to without downloading every resort.json. validate_bundle.py recomputes it from
resort.json in CI, where numpy is not installed, so this module uses the standard library only."""

from __future__ import annotations

import math
from typing import Any

WGS84_A = 6378137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)
WGS84_EP2 = WGS84_E2 / (1.0 - WGS84_E2)
UTM_K0 = 0.9996

GRID_M = 10.0  # Network points are snapped to this grid first, which keeps the hull small and stable
DECIMALS = 5  # About 1 m

Point = tuple[int, int]


def utm_to_latlon(easting: float, northing: float, utm_zone: int) -> tuple[float, float]:
    """Inverse UTM North -> WGS-84 (lat, lon) in degrees. Same series as build_resorts.utm_to_latlon_grid."""
    x = easting - 500000.0
    e2 = WGS84_E2
    e4 = e2 * e2
    e6 = e4 * e2
    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))

    mu = (northing / UTM_K0) / (WGS84_A * (1.0 - e2 / 4.0 - 3.0 * e4 / 64.0 - 5.0 * e6 / 256.0))
    phi1 = (
        mu
        + (3.0 * e1 / 2.0 - 27.0 * (e1**3) / 32.0) * math.sin(2.0 * mu)
        + (21.0 * e1 * e1 / 16.0 - 55.0 * (e1**4) / 32.0) * math.sin(4.0 * mu)
        + (151.0 * (e1**3) / 96.0) * math.sin(6.0 * mu)
        + (1097.0 * (e1**4) / 512.0) * math.sin(8.0 * mu)
    )

    sin_p = math.sin(phi1)
    cos_p = math.cos(phi1)
    tan_p = math.tan(phi1)
    n1 = WGS84_A / math.sqrt(1.0 - e2 * sin_p * sin_p)
    r1 = WGS84_A * (1.0 - e2) / math.pow(1.0 - e2 * sin_p * sin_p, 1.5)
    t1 = tan_p * tan_p
    c1 = WGS84_EP2 * cos_p * cos_p
    d = x / (n1 * UTM_K0)

    lat = phi1 - (n1 * tan_p / r1) * (
        d * d / 2.0
        - (5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * WGS84_EP2) * (d**4) / 24.0
        + (61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1 * t1 - 252.0 * WGS84_EP2 - 3.0 * c1 * c1) * (d**6) / 720.0
    )
    lon0 = math.radians((utm_zone - 1) * 6.0 - 180.0 + 3.0)
    lon = lon0 + (
        d
        - (1.0 + 2.0 * t1 + c1) * (d**3) / 6.0
        + (5.0 - 2.0 * c1 + 28.0 * t1 - 3.0 * c1 * c1 + 8.0 * WGS84_EP2 + 24.0 * t1 * t1) * (d**5) / 120.0
    ) / cos_p
    return math.degrees(lat), math.degrees(lon)


def network_points(resort: dict[str, Any]) -> list[Point]:
    """Run points and lift cable points in scene coordinates (x east, z south), snapped to GRID_M."""
    snapped: set[Point] = set()
    for run in resort.get("runs", []):
        for segment in run.get("segments", []):
            for p in segment.get("points", []):
                snapped.add((round(p[0] / GRID_M), round(p[2] / GRID_M)))
    for lift in resort.get("lifts", []):
        for p in lift.get("cableUp", []):
            snapped.add((round(p[0] / GRID_M), round(p[2] / GRID_M)))
    return sorted(snapped)


def convex_hull(points: list[Point]) -> list[Point]:
    """Andrew's monotone chain on sorted, distinct points; collinear points are dropped."""
    if len(points) < 3:
        return list(points)

    def cross(o: Point, a: Point, b: Point) -> int:
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[Point] = []
    for p in points:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: list[Point] = []
    for p in reversed(points):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def resort_footprint(resort: dict[str, Any]) -> list[list[float]]:
    """Convex hull of the resort's runs and lifts as [lat, lng] pairs, rounded to about 1 m."""
    projection = resort["projection"]
    footprint: list[list[float]] = []
    for gx, gz in convex_hull(network_points(resort)):
        easting = projection["originE"] + gx * GRID_M
        northing = projection["originN"] - gz * GRID_M
        lat, lon = utm_to_latlon(easting, northing, int(projection["utmZone"]))
        footprint.append([round(lat, DECIMALS), round(lon, DECIMALS)])
    return footprint
