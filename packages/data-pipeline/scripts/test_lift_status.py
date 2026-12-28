"""Lifts that OSM marks as not operating are drawn but serve no runs.

Run from the repository root:
    python -m unittest discover -s packages/data-pipeline/scripts -p "test_*.py"
"""

from __future__ import annotations

import unittest

from build_resorts import link_lifts_to_runs, lift_is_operating


def lift(lift_id: str, top: tuple[float, float, float], elev: float, status: str | None = None) -> dict:
    record = {"id": lift_id, "topStation": {"pos": list(top), "elevM": elev}, "servesRunIds": []}
    if status:
        record["status"] = status
    return record


def run(run_id: str, start: tuple[float, float, float], elev: float) -> dict:
    point = [start[0], start[1], start[2], elev, 10.0, 0.0]
    return {"id": run_id, "segments": [{"points": [point, point]}], "servedByLiftIds": []}


class LiftStatusTest(unittest.TestCase):
    def test_only_lifts_without_a_status_operate(self) -> None:
        self.assertTrue(lift_is_operating(lift("a", (0, 0, 0), 2000)))
        self.assertTrue(lift_is_operating({"status": "operating"}))
        self.assertFalse(lift_is_operating(lift("b", (0, 0, 0), 2000, "proposed")))

    def test_proposed_lifts_serve_no_runs(self) -> None:
        built = lift("built", (0, 0, 0), 2000)
        planned = lift("planned", (10, 0, 0), 2000, "proposed")
        runs = [run("r1", (50, 0, 0), 1990)]
        link_lifts_to_runs([built, planned], runs)
        self.assertEqual(built["servesRunIds"], ["r1"])
        self.assertEqual(planned["servesRunIds"], [])
        self.assertEqual(runs[0]["servedByLiftIds"], ["built"])


if __name__ == "__main__":
    unittest.main()
