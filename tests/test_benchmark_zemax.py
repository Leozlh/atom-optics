"""Catalog source-of-truth parity and Zemax/Optiland/Built-in benchmark tests."""
import json
import unittest

import numpy as np

from zemax_reference import MATCHED_PROTOCOL, matched_checks, reference_checks, verification_status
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
        for zmx_path in sorted((ROOT / "benchmarks" / "zemax" / "zmx").glob("*.zmx")):
            text = zmx_path.read_text(encoding="utf-8")
            self.assertIn("GCAT SCHOTT MISC INFRARED", text, zmx_path.name)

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

    def test_matched_reference_requires_provenance_all_fields_and_finite_samples(self):
        # Synthetic parser fixture only. No simulator reference data is bundled.
        spec = {"waves_nm": [813, 780]}
        samples = [[[0, 0, 0], [.5, .2, .01]], [[0, 1, 0], [.1, .2, .03]]]
        ref = {"protocol": MATCHED_PROTOCOL, "sampling": spec, "opticstudio_version": "test fixture",
               "samples": samples, "efl_mm": 20, "d_chr_um": -.85}
        local = {k: {"efl_mm": 20, "d_chr_um": -.85} for k in ("builtin", "optiland")}
        traces = {k: np.array(samples) for k in local}

        def status(record):
            return verification_status(matched_checks(record, spec, local, traces).values())

        self.assertEqual(status(ref), "pass")
        for key in ("opticstudio_version", "efl_mm", "d_chr_um", "samples"):
            self.assertEqual(status({k: v for k, v in ref.items() if k != key}), "unverified")
        for bad in (None, [.1, .2, .04], [.11, .2, .03]):
            self.assertEqual(status(dict(ref, samples=[samples[0], [samples[1][0], bad]])), "fail")
        for change in [dict(sampling={}), dict(samples=samples[:1]), dict(d_chr_um=True),
                       dict(samples=[samples[0], [[0, 1, 0], [0, 0, float("nan")]]])]:
            with self.assertRaises(ValueError):
                status(dict(ref, **change))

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
                self.assertEqual(row["ray_comparison"]["rays_per_field"], 3209)
                self.assertEqual(row["ray_comparison"]["fields"], 3)
                self.assertEqual(row["ray_comparison"]["clip_mismatches"], 0)
                self.assertLess(row["ray_comparison"]["max_opd_waves"], .002)
                self.assertLess(row["ray_comparison"]["max_xy_um"], .001)
                self.assertLess(row["rms_edge_diff_um"], .001)
                self.assertLess(row["strehl_axis_diff"], .002)
                self.assertLess(row["efl_rel_diff"], 1e-5)
                self.assertGreater(row["optiland"]["strehl_axis"], 0.97)


if __name__ == "__main__":
    unittest.main()
