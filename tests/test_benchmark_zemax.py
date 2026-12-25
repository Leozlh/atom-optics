"""Catalog source-of-truth parity and Zemax/Optiland/Built-in benchmark tests."""
import json
import unittest

from zemax_reference import reference_checks, verification_status
from pathlib import Path

import optics_optiland as oo

ROOT = Path(__file__).resolve().parents[1]


class CatalogAndBenchmarkTests(unittest.TestCase):
    def test_catalog_json_and_catalog_js_are_strictly_synced(self):
        json_data = json.loads((ROOT / "editor" / "catalog.json").read_text(encoding="utf-8"))
        js_text = (ROOT / "editor" / "catalog.js").read_text(encoding="utf-8")
        js_data = json.JSONDecoder().raw_decode(js_text.split("const OpticsCatalog = ", 1)[1])[0]
        self.assertEqual(json_data, js_data)
        self.assertIn("OBJ-OPEN-NA047-F26", json_data["CATALOG"])
        self.assertIn("CAF2", json_data["GLASS"])
        self.assertIn("SAPPHIRE", json_data["GLASS"])

    def test_partial_reference_does_not_satisfy_three_way_check(self):
        local = {"builtin": {"efl_mm": 25., "rms_axis_um": .3}, "optiland": {"efl_mm": 25., "rms_axis_um": .3}}
        for ref, expected in [({}, "unverified"), ({"efl_mm": 25}, "unverified"),
                              ({"efl_mm": 25, "rms_axis_um": .3}, "unverified"),
                              ({"efl_mm": 26}, "fail")]:
            checks = reference_checks(ref, local)
            self.assertEqual(verification_status(checks.values()), expected)
            if "rms_axis_um" not in ref:
                self.assertEqual(checks["rms_axis_um"], {"status": "unverified"})
        self.assertEqual(verification_status([]), "unverified")
        self.assertEqual(verification_status([{"status": "pass"}]), "pass")

    @unittest.skipUnless(oo.OPTILAND_AVAILABLE, "Optiland not installed in this Python environment")
    def test_pure_physical_surface_benchmarks_pass_optiland_vs_builtin(self):
        from benchmarks.zemax.run_benchmark import run_benchmark

        report = run_benchmark(ref_path=None)
        self.assertTrue(report["local_passed"])
        self.assertFalse(report["all_passed"])
        self.assertEqual(report["zemax_status"], "unverified")
        self.assertEqual(len(report["cases"]), 4)
        for row in report["cases"]:
            with self.subTest(case=row["case"]):
                self.assertTrue(row["bi_ol_passed"])
                self.assertLess(row["efl_rel_diff"], 5e-4)
                self.assertGreater(row["optiland"]["strehl_axis"], 0.97)


if __name__ == "__main__":
    unittest.main()
