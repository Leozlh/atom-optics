"""End-to-end tests for the local Optiland workbench bridge server (P24)."""
from __future__ import annotations

import copy
import json
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.request import Request, urlopen

import optics_aberration as oa
import optics_optiland as oo
import workbench_server as ws

ROOT = Path(__file__).resolve().parent.parent


class TestWorkbenchRequests(unittest.TestCase):
    def setUp(self):
        self.design = json.loads((ROOT / "examples/open_objective_na047.optics.json").read_text(encoding="utf-8"))
        self.design["components"][-2]["d"] += 0.004
        self.singlet = {
            "wave": 813, "w0": 4, "fieldsDeg": [0, 0.4],
            "components": [
                {"id": "S1", "kind": "SURFACE", "surfType": "EVENASPH", "R": 22, "d": 5, "glass": "F_SILICA",
                 "ca": 10, "conic": 0, "asphere": [0, 0], "varR": True, "varConic": True},
                {"id": "S2", "kind": "SURFACE", "R": 0, "d": 44, "glass": "AIR", "ca": 10},
                {"id": "IMG", "kind": "IMAGE", "ca": 4, "d": 0},
            ],
        }

    def test_builtin_fallback_returns_actual_merit_without_expensive_report(self):
        original = copy.deepcopy(self.design)
        with patch.object(oo, "OPTILAND_AVAILABLE", False), patch.object(oa, "compute_aberration_diagnostics") as diag:
            result = ws._handle_optimize({"design": self.design})
        diag.assert_not_called()
        self.assertEqual(self.design, original)
        self.assertEqual(result["engine"], "builtin_mfe")
        self.assertTrue(result["success"] and result["feasible"])
        self.assertLess(result["merit_after"], result["merit_before"])
        self.assertEqual(result["n_vars"], 1)
        self.assertEqual(result["design"]["components"][:-2], original["components"][:-2])

    def test_surface_only_request_honors_switches_and_explicit_override(self):
        orig = copy.deepcopy(self.singlet)
        result = ws._handle_optimize({"design": self.singlet})
        self.assertEqual(self.singlet, orig)
        self.assertEqual(result["n_vars"], 2)
        self.assertLess(result["merit_after"], result["merit_before"])
        result = ws._handle_optimize({"design": self.singlet, "allow_conic": False})
        self.assertEqual(result["n_vars"], 1)
        self.assertEqual(result["design"]["components"][0]["conic"], 0)
        self.assertNotEqual(result["design"]["components"][0]["R"], 22)
        with self.assertRaisesRegex(ValueError, "varD"):
            ws._handle_optimize({"design": self.singlet, "allow_conic": False, "allow_curv": False})

    def test_both_solvers_only_change_the_selected_aspheric_coefficient(self):
        face = self.singlet["components"][0]
        face.update(varR=False, varConic=False, asphere=[0, 0, 1.2e-15])
        solvers = [oa.optimize_mfe] + ([oo.optimize_optiland] if oo.OPTILAND_AVAILABLE else [])
        for solve in solvers:
            for idx, (key, limit) in enumerate((("a4", 3e-6), ("a6", 8e-8))):
                with self.subTest(solver=solve.__name__, key=key):
                    face.update(varA4=idx == 0, varA6=idx == 1)
                    self.singlet["meritEditor"] = {"mode": "quick", "rows": [{"key": "rmsUm"}],
                                                   "vars": [{"ci": 0, "id": "S1", "attr": key, "min": -limit, "max": limit}]}
                    original = copy.deepcopy(self.singlet)
                    result = solve(self.singlet, with_analysis=False)
                    self.assertIsNone(result["analysis"])
                    self.assertEqual(self.singlet, original)
                    self.assertEqual(result["n_vars"], 1)
                    self.assertLess(result["merit_after"], result["merit_before"])
                    trial = result["design"]["components"][0]["asphere"]
                    self.assertGreater(trial[idx], 0)
                    self.assertLessEqual(trial[idx], limit)
                    self.assertEqual(trial[1 - idx], 0)
                    self.assertEqual(trial[2], 1.2e-15)

    def test_saved_goal_and_hard_constraints_are_not_replaced_by_native_spot_cost(self):
        self.design["meritEditor"] = {"mode": "quick", "rows": [
            {"key": "defocus", "target": 0, "weight": 1},
            {"key": "strehl", "target": 1.1, "weight": 0, "hard": True, "relation": "ge"},
        ]}
        result = ws._handle_optimize({"design": self.design})
        self.assertEqual(result["objective"], "editor")
        self.assertEqual(result["engine"], "builtin_mfe")
        self.assertFalse(result["feasible"])
        self.design["meritEditor"]["mode"] = "vector"
        with self.assertRaisesRegex(ValueError, "矢量"):
            ws._handle_optimize({"design": self.design})

    def test_reject_invalid_settings_instead_of_replacing_parameters(self):
        for options in ({"grid": [3, 10]}, {"grid": [0, 2]}, {"grid": [2.5, 3]}, {"span_um": 0},
                        {"vectorial": "false"}, {"focus_offsets_um": []}, {"focus_waves_nm": [813]},
                        {"species": "unknown"}, {"pol": "other"}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                ws._handle_array({"design": self.design, **options})
        with self.assertRaisesRegex(ValueError, "布尔"):
            ws._handle_optimize({"design": self.design, "allow_curv": "false"})
        for bad in ({"id": "OLD", "min": -1, "max": 1}, {"id": "S1", "min": 1, "max": 1}):
            self.singlet["meritEditor"] = {"mode": "quick", "rows": [{"key": "rmsUm"}],
                                           "vars": [{"ci": 0, "attr": "curv", **bad}]}
            with self.assertRaises(ValueError):
                ws._handle_optimize({"design": self.singlet})


class TestWorkbenchServer(unittest.TestCase):
    def setUp(self) -> None:
        self.server = ws.create_server("127.0.0.1", 0, verbose=False)
        self.port = self.server.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3.0)

    def _post(self, path: str, payload: dict) -> dict:
        req = Request(
            self.base + path,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urlopen(req, timeout=90) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def test_health_and_static_editor(self) -> None:
        with urlopen(self.base + "/api/health", timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        self.assertTrue(data["ok"])
        self.assertEqual(data["version"], "2.0")
        with urlopen(self.base + "/", timeout=5) as resp:
            html = resp.read().decode("utf-8")
        self.assertIn("光路工作台", html)

    @unittest.skipUnless(oo.OPTILAND_AVAILABLE, "Optiland not installed")
    def test_optiland_array_and_optimize_api(self) -> None:
        design = json.loads((ROOT / "examples/open_objective_na047.optics.json").read_text(encoding="utf-8"))
        arr_res = self._post("/api/optiland/array", {
            "design": design,
            "grid": [3, 3],
            "span_um": 300.0,
            "vectorial": True,
            "pol": "H",
            "species": "Rb87",
        })
        self.assertTrue(arr_res["ok"])
        array, cal = arr_res["array"], arr_res["calibration"]
        self.assertEqual(array["grid_shape"], [3, 3])
        self.assertEqual(array["n_sites"], 9)
        self.assertEqual(sum(r["dist_err_um"] > 0 for r in cal["rows"]), 8)
        self.assertAlmostEqual(cal["max_dist_um"], array["summary"]["max_position_error_um"], places=12)
        for site, row in zip(array["sites"], cal["rows"], strict=True):
            self.assertEqual([row["ix"], row["iy"]], [site["ix"], site["iy"]])
            self.assertEqual([row["x_actual_um"], row["y_actual_um"]], site["real_um"])
            self.assertAlmostEqual(row["dx_precomp_um"], -site["pos_error_um"][0], places=12)
            self.assertAlmostEqual(row["dy_precomp_um"], -site["pos_error_um"][1], places=12)
        self.assertGreater(arr_res["analysis"]["psf"]["strehl"], 0.9)

        # Slightly defocus WIN gap (explicitly unlocking varD) and optimize back via local bridge API
        defocused = json.loads(json.dumps(design))
        defocused["components"][-2]["d"] = float(defocused["components"][-2]["d"]) + 0.004
        defocused["components"][-2]["varD"] = True
        opt_res = self._post("/api/optiland/optimize", {"design": defocused})
        self.assertTrue(opt_res["ok"])
        self.assertTrue(opt_res["success"] and opt_res["feasible"])
        self.assertEqual(opt_res["engine"], "optiland")
        self.assertGreaterEqual(opt_res["n_vars"], 1)
        self.assertLessEqual(opt_res["merit_after"], opt_res["merit_before"] + 1e-6)


if __name__ == "__main__":
    unittest.main()
