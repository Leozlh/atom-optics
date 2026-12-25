"""Regression tests for the Optiland-backed optical design kernel (optics_optiland.py)."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import optics_design as od
import optics_optiland as oo


@unittest.skipUnless(oo.OPTILAND_AVAILABLE, "Optiland not installed in this Python environment")
class OptilandKernelTests(unittest.TestCase):
    @unittest.skipUnless(oo._SpotResiduals is not None, "Optiland residual blocks unavailable")
    def test_ray_residuals_minimize_the_original_weighted_spot_cost(self):
        design = copy.deepcopy(od.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"])
        design["wavelengths"] = [{"nm": 780, "weight": 0.55}, {"nm": 813, "primary": True, "weight": 2}]
        design["fields"] = [{"x": 0, "y": 0, "weight": 2}, {"x": -0.2, "y": 0.3, "weight": 0.7, "vcy": 0.1},
                            {"x": 0.1, "y": 0.2, "weight": 0}]
        design["components"][-2]["d"] += 0.004
        optimized = oo.optimize_optiland(design, with_analysis=False)
        self.assertTrue(optimized["success"])
        self.assertLess(optimized["merit_after"], optimized["merit_before"])
        # Independently retrace the exported prescription using Optiland's scalar RMS operand.
        with patch.object(oo, "_SpotResiduals", None):
            for key, sample in (("merit_before", design), ("merit_after", optimized["design"])):
                reference = oo.optimize_optiland(sample, maxiter=1, with_analysis=False)
                self.assertAlmostEqual(optimized[key], reference["merit_before"], delta=1e-14)

    def test_locked_spacings_remain_locked_in_optiland(self):
        locked = copy.deepcopy(od.PRESETS["780 nm 荧光读出筒镜成像"])
        for c in locked["components"]:
            c["varD"] = False
        with self.assertRaisesRegex(ValueError, "varD"):
            oo.optimize_optiland(locked)

    def test_exact_sellmeier_material_matches_catalog_and_window_glasses(self):
        for gname, wl in (("F_SILICA", 813.0), ("N-BK7", 587.56), ("CAF2", 780.0), ("SAPPHIRE", 813.0)):
            mat = oo.resolve_material(gname)
            n_ol = float(mat.n(wl * 1e-3))
            n_bi = od.refractive_index(gname, wl)
            self.assertAlmostEqual(n_ol, n_bi, places=12)

    def test_all_presets_analyze_cleanly_with_window_compensation(self):
        for name, preset in od.PRESETS.items():
            with self.subTest(preset=name):
                res = oo.analyze_optiland(preset, with_psf=True, vectorial=False, psf_rays=48, psf_grid=96)
                self.assertGreater(res["strehl_eff"], 0.965)
                self.assertLess(res["fields"][0]["rms_um"], 1.5)
                bi = od.analyze(preset, with_pop=False)
                self.assertAlmostEqual(res["chromatic"]["axial_shift_um"], bi["d_chr_um"], delta=max(2.0, abs(bi["d_chr_um"]) * 0.02))

    def test_real_all_glass_high_na_objective_vectorial_psf_and_zmx_roundtrip(self):
        real_path = Path(od.__file__).parent / "examples" / "open_objective_na047.optics.json"
        design = json.loads(real_path.read_text(encoding="utf-8"))
        res_vec = oo.analyze_optiland(
            design, with_psf=True, vectorial=True, polarization="H", psf_rays=64, psf_grid=128, with_ghosts=True
        )
        self.assertAlmostEqual(res_vec["paraxial"]["efl_mm"], 27.125, delta=0.05)
        self.assertGreater(res_vec["paraxial"]["na_image"], 0.45)
        self.assertGreater(res_vec["fields"][0]["strehl_marechal"], 0.96)
        self.assertGreater(res_vec["fields"][-1]["strehl_marechal"], 0.90)
        # High-NA linear polarization elongates focal spot along polarization axis (w_x > w_y)
        self.assertGreater(res_vec["psf"]["waist_x_um"], res_vec["psf"]["waist_y_um"])
        self.assertGreater(res_vec["psf"]["ellipticity"], 1.02)
        self.assertGreater(len(res_vec["ghosts"]), 0)

        # Clean ZMX export without project notes must reload identically in Optiland!
        with tempfile.TemporaryDirectory() as tmp:
            zmx_path = od.write_zmx(design, Path(tmp) / "real_obj.zmx", include_project=False)
            lens = oo.load_zmx_optiland(zmx_path)
            self.assertAlmostEqual(float(lens.paraxial.f2()), res_vec["paraxial"]["efl_mm"], delta=1e-3)
            sd = oo.ol_analysis.SpotDiagram(lens)
            rms_reload_um = float(sd.rms_spot_radius()[0][0]) * 1e3
            self.assertLess(rms_reload_um, 0.5)

    def test_coordbrk_and_zernike_phase_surface_support(self):
        design = copy.deepcopy(od.PRESETS["780 nm 荧光读出筒镜成像"])
        # Insert a Zernike phase plate injecting 0.15 waves of primary spherical aberration (Z11)
        design["components"].insert(
            1,
            {
                "id": "SLM_PHASE",
                "kind": "ZERNIKE_PHASE",
                "ca": 11.0,
                "d": 0.0,
                "normRadius": 8.125,
                "convention": "noll",
                "zernikeCoeffs": {"11": 0.15},
            },
        )
        res = oo.analyze_optiland(design, with_psf=False)
        self.assertGreater(res["fields"][0]["opd_rms_waves"], 0.10)
        self.assertLess(res["fields"][0]["strehl_marechal"], 0.70)

    def test_optiland_native_optimize_and_monte_carlo_tolerance(self):
        tube = copy.deepcopy(od.PRESETS["780 nm 荧光读出筒镜成像"])
        tube["components"][2]["d"] = 291.0  # detuned by 4 mm
        opt = oo.optimize_optiland(tube)
        self.assertLess(opt["merit_after"], opt["merit_before"] * 1e-3)
        self.assertGreater(opt["analysis"]["strehl_eff"], 0.99)

        tol = oo.tolerance_optiland(opt["design"], grade="standard", n_trials=6, seed=7)
        self.assertEqual(tol["n_trials"], 6)
        self.assertLess(tol["rms_median_um"], 5.0)

    def test_optiland_multidof_merit_editor_reciprocal_radius_and_conic(self):
        design = {
            "name": "P10 Optiland Multi-DOF",
            "apertureType": "epd",
            "epdMm": 14.0,
            "apodization": "uniform",
            "w0": 5.0,
            "wavelengths": [
                {"nm": 852.0, "weight": 1.0, "primary": False},
                {"nm": 813.0, "weight": 2.0, "primary": True},
                {"nm": 780.0, "weight": 1.0, "primary": False},
            ],
            "fields": [
                {"x": 0.0, "y": 0.0, "weight": 2.0},
                {"x": 0.0, "y": 0.5, "weight": 1.0},
            ],
            "components": [
                {"id": "S1", "kind": "SURFACE", "surfType": "STANDARD", "R": 35.0, "d": 6.0, "glass": "N-BK7", "ca": 9.0, "varR": True},
                {"id": "S2", "kind": "SURFACE", "surfType": "STANDARD", "R": -28.0, "d": 3.0, "glass": "N-SF6HT", "ca": 9.0, "varR": True},
                {"id": "S3", "kind": "SURFACE", "surfType": "EVENASPH", "R": -95.0, "d": 4.0, "glass": "AIR", "ca": 9.0, "varR": True, "varConic": True, "conic": 0.0, "asphere": [0.0, 0.0, 0.0]},
                {"id": "STO", "kind": "STOP", "d": 20.0, "ca": 8.0, "isStop": True},
                {"id": "W1", "kind": "SURFACE", "surfType": "STANDARD", "R": 0.0, "d": 4.0, "glass": "F_SILICA", "ca": 8.0},
                {"id": "W2", "kind": "SURFACE", "surfType": "STANDARD", "R": 0.0, "d": 20.0, "glass": "AIR", "ca": 8.0, "varD": True},
                {"id": "IMA", "kind": "IMAGE", "d": 0.0, "ca": 5.0},
            ],
            "meritEditor": {
                "mode": "quick",
                "rows": [
                    {"key": "polyOpd", "target": 0.0, "weight": 400.0, "relation": "eq", "field": None, "hard": False},
                    {"key": "effl", "target": 50.0, "weight": 100.0, "relation": "eq", "field": None, "hard": False},
                ],
                "gaps": [
                    {"id": "S1", "enabled": False, "min": 2.0, "max": 10.0},
                    {"id": "S2", "enabled": False, "min": 1.5, "max": 8.0},
                    {"id": "S3", "enabled": False, "min": 1.0, "max": 15.0},
                    {"id": "STO", "enabled": False, "min": 5.0, "max": 40.0},
                    {"id": "W1", "enabled": False, "min": 2.0, "max": 6.0},
                    {"id": "W2", "enabled": True, "min": 4.0, "max": 35.0},
                ],
            },
        }
        opt = oo.optimize_optiland(design, maxiter=30)
        self.assertEqual(opt["n_vars"], 5)
        self.assertLess(opt["merit_after"], opt["merit_before"] * 1e-3)
        self.assertAlmostEqual(opt["analysis"]["paraxial"]["efl_mm"], 50.0, delta=0.1)

    def test_p14_agf_custom_glass_and_coating_parity(self):
        agf_text = "\n".join([
            "NM N-LASF9 2 850322 1.850250 32.170000 0.0 0 1 1",
            "CD 2.00029547 0.0121426017 0.298926886 0.0538736236 1.80691843 156.530829",
            "NM SCHOTT_K7 1 511604 1.511120 60.410000 0.0 0 1 1",
            "CD 2.2564148 -0.0091889964 0.0098878379 0.00018159506 0.0000046284593 0.0000001763596",
        ])
        parsed = od.parse_agf(agf_text, "SYNTH.AGF")
        self.assertEqual(parsed["imported"], 2)
        design = {
            "name": "P14_CustomGlass_Optiland",
            "wave": 813.0, "wave2": 480.0,
            "wavelengths": [{"nm": 813.0, "weight": 1.0, "primary": True}, {"nm": 480.0, "weight": 1.0, "primary": False}],
            "apertureType": "epd", "epdMm": 12.0, "apodization": "uniform", "w0": 5.0, "powerMw": 2.0,
            "fields": [{"x": 0.0, "y": 0.0, "weight": 1.0}, {"x": 0.0, "y": 0.4, "weight": 1.0}],
            "customGlasses": parsed["glasses"],
            "coating": "AR-B",
            "components": [
                {"id": "S1", "kind": "SURFACE", "surfType": "STANDARD", "R": 32.0, "d": 5.0, "glass": "SCHOTT_K7", "ca": 8.0, "isStop": True},
                {"id": "S2", "kind": "SURFACE", "surfType": "STANDARD", "R": -28.0, "d": 3.0, "glass": "N-LASF9", "ca": 8.0},
                {"id": "S3", "kind": "SURFACE", "surfType": "STANDARD", "R": -90.0, "d": 40.0, "glass": "AIR", "ca": 8.0, "varD": True},
                {"id": "IMA", "kind": "IMAGE", "d": 0.0, "ca": 5.0},
            ],
        }
        py_res = od.analyze(design, with_pop=False)
        ol_res = oo.analyze_optiland(design, with_psf=False)
        self.assertAlmostEqual(py_res["efl_mm"], ol_res["paraxial"]["efl_mm"], delta=1e-8)
        tr = py_res["transmission"]
        t813 = next(w for w in tr["by_wave"] if w["nm"] == 813.0)
        t480 = next(w for w in tr["by_wave"] if w["nm"] == 480.0)
        self.assertGreater(t813["total_t"], 0.98)
        self.assertLess(t480["total_t"], 0.92)
        bare_res = od.analyze({**design, "coating": "UNCOATED"}, with_pop=False)
        self.assertLess(bare_res["transmission"]["primary_t"], 0.90)
        self.assertAlmostEqual(bare_res["rb87"]["u_mk"], py_res["rb87"]["u_mk"], places=12)


if __name__ == "__main__":
    unittest.main()
