"""Unit tests for how same-name OpenSkiData pieces become runs.

Run from the repository root:
    python -m unittest discover -s packages/data-pipeline/scripts -p "test_*.py"
"""

from __future__ import annotations

import math
import unittest

from build_resorts import split_run_group


def piece(x0: float, z0: float, x1: float, z1: float, e0: float, e1: float, step: float = 12.0) -> dict:
    """A straight piece from (x0, z0) at e0 m to (x1, z1) at e1 m, shaped like process_run_segment output."""
    horiz = math.hypot(x1 - x0, z1 - z0)
    n = max(2, int(round(horiz / step)) + 1)
    slope = math.degrees(math.atan2(abs(e0 - e1), horiz))
    points = []
    for k in range(n):
        t = k / (n - 1)
        points.append([x0 + (x1 - x0) * t, 0.0, z0 + (z1 - z0) * t, e0 + (e1 - e0) * t, slope, math.hypot(horiz, e0 - e1) * t])
    return {
        "seg": {
            "points": points,
            "horizLengthM": horiz,
            "length3dM": math.hypot(horiz, e0 - e1),
            "startElevM": e0,
            "endElevM": e1,
            "maxElevM": max(e0, e1),
            "minElevM": min(e0, e1),
            "maxSlopeDeg": slope,
        }
    }


def avg_deg(part: dict) -> float:
    return math.degrees(math.atan(part["avgGradient"]))


class SplitRunGroupTest(unittest.TestCase):
    def test_single_piece_keeps_the_existing_formula(self) -> None:
        [part] = split_run_group([piece(0, 0, 500, 0, 1500, 1400)])
        self.assertAlmostEqual(part["verticalDropM"], 100.0)
        self.assertAlmostEqual(part["horizLengthM"], 500.0)
        self.assertAlmostEqual(avg_deg(part), math.degrees(math.atan2(100, 500)))
        self.assertEqual(part["gapBefore3dM"], [0.0])

    def test_touching_chain_is_one_run_over_its_full_drop(self) -> None:
        upper = piece(0, 0, 400, 0, 1500, 1440)
        lower = piece(400, 0, 900, 0, 1440, 1340)
        [part] = split_run_group([lower, upper])
        self.assertIs(part["items"][0], upper)
        self.assertAlmostEqual(part["verticalDropM"], 160.0)
        self.assertAlmostEqual(part["horizLengthM"], 900.0)
        self.assertAlmostEqual(avg_deg(part), math.degrees(math.atan2(160, 900)))
        self.assertEqual(part["gapBefore3dM"], [0.0, 0.0])

    def test_same_name_far_apart_becomes_separate_runs(self) -> None:
        # Whistler "Expressway Access": two short spurs 4.5 km and 570 m of elevation apart.
        parts = split_run_group([piece(0, 0, 160, 0, 1870, 1863), piece(4700, 0, 4745, 0, 1297, 1296)])
        self.assertEqual(len(parts), 2)
        drops = sorted(round(p["verticalDropM"]) for p in parts)
        self.assertEqual(drops, [1, 7])
        for p in parts:
            self.assertLessEqual(avg_deg(p), p["maxSlopeDeg"] + 1e-9)

    def test_hole_in_a_descending_run_is_bridged(self) -> None:
        # Jikepulin 将军山道: OSM misses ~650 m in the middle of one run.
        upper = piece(0, 0, 800, 0, 2442, 2204)
        lower = piece(1450, 0, 3990, 0, 2088, 1436)
        [part] = split_run_group([upper, lower])
        self.assertAlmostEqual(part["verticalDropM"], 2442 - 1436)
        self.assertAlmostEqual(part["horizLengthM"], 800 + 650 + 2540)
        self.assertAlmostEqual(part["gapBefore3dM"][1], math.hypot(650, 2204 - 2088))
        self.assertAlmostEqual(
            part["length3dM"],
            upper["seg"]["length3dM"] + lower["seg"]["length3dM"] + math.hypot(650, 2204 - 2088),
        )
        self.assertLessEqual(avg_deg(part), part["maxSlopeDeg"])

    def test_hole_longer_than_the_mapped_pieces_is_not_bridged(self) -> None:
        # Whistler "Crabapple Connector": 280 m and 254 m pieces, 648 m apart.
        parts = split_run_group([piece(0, 0, 279, 0, 1031, 994), piece(927, 0, 1181, 0, 888, 841)])
        self.assertEqual(len(parts), 2)
        self.assertEqual(sorted(round(p["verticalDropM"]) for p in parts), [37, 47])

    def test_parallel_lines_stay_one_run_without_inflating_length_into_the_slope(self) -> None:
        # A bowl mapped as three lines 100 m apart, each 155 m down over 400 m.
        lines = [piece(x, 0, x, 400, 2055, 1900) for x in (0, 100, 200)]
        [part] = split_run_group(lines)
        self.assertEqual(len(part["items"]), 3)
        self.assertAlmostEqual(part["verticalDropM"], 155.0)
        self.assertAlmostEqual(avg_deg(part), math.degrees(math.atan2(155, 400)))
        self.assertEqual(part["gapBefore3dM"], [0.0, 0.0, 0.0])

    def test_hole_much_steeper_than_the_run_is_not_bridged(self) -> None:
        upper = piece(0, 0, 300, 0, 1500, 1490)
        lower = piece(400, 0, 700, 0, 1300, 1290)  # 190 m down over a 100 m hole
        [part] = split_run_group([upper, lower])  # 100 m apart: same area, but no bridge
        self.assertAlmostEqual(part["verticalDropM"], 20.0)
        self.assertEqual(part["gapBefore3dM"], [0.0, 0.0])
        self.assertLessEqual(avg_deg(part), part["maxSlopeDeg"] + 1e-9)


if __name__ == "__main__":
    unittest.main()
