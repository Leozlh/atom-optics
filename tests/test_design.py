"""Unit tests for Python Zemax-style optical design engine (optics_design.py)."""
import copy
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

import optics_design as od


class DesignEngineTests(unittest.TestCase):
    def test_batched_fields_keep_separate_chiefs_pupils_and_fans(self):
        design = copy.deepcopy(od.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"])
        design["fields"] = [
            {"y": 0}, {"x": -0.25, "y": 0.22, "vcx": 0.2, "vdy": 0.04, "weight": 0},
            {"x": 0.5, "y": -0.2, "vdx": 0.3, "vcy": 0.1, "weight": 2},
        ]
        design["wavelengths"] = [{"nm": 780}, {"nm": 813, "primary": True}]
        with patch.object(od, "trace_rays_3d", wraps=od.trace_rays_3d) as tracer:
            batch = od.analyze(design, with_pop=False, with_poly=True)
        self.assertEqual(tracer.call_count, 2)
        for f, result in zip(od.resolve_fields(design), batch["fields"]):
            with self.subTest(x=f["x"], y=f["y"]):
                solo = od.analyze(dict(design, fields=[dict(f, weight=1)]), with_pop=False)["fields"][0]
                for key in ("chief_x_um", "chief_y_um", "rms_um", "opd_rms", "clipped", "dx_um", "dy_um"):
                    np.testing.assert_allclose(result[key], solo[key], rtol=1e-11, atol=1e-12)
                pupil, z = batch["r_pupil"], batch["aperture"]["z_ep"]
                l, m, n = od.field_dir(f["x"], f["y"])
                x = np.full(5, f["vdx"] * pupil - z * (l / n))
                y = (f["vdy"] + np.linspace(-1, 1, 5) * (1 - f["vcy"])) * pupil - z * (m / n)
                fan = od.trace_rays_3d(batch["surfs"], 813, x, y, *(np.full(5, d) for d in (l, m, n)), record_paths=True)
                for key in ("path_y", "path_z", "clipped"):
                    np.testing.assert_allclose(result["fan"][key], fan[key], rtol=1e-11, atol=1e-12)

        # Removing the edge from the merit sum must not remove its lateral color.
        design["fields"][-1]["weight"] = 0
        masked = od.analyze(design, with_pop=False, with_poly=True)
        axis = od.analyze(dict(design, fields=[{"y": 0}]), with_pop=False, with_poly=True)
        self.assertAlmostEqual(masked["lacl_um"], batch["lacl_um"], places=11)
        for key in ("poly_rms_um", "poly_opd_rms"):
            self.assertAlmostEqual(masked[key], axis[key], places=11)

    def test_locked_spacings_do_not_create_an_implicit_variable(self):
        import optics_aberration as oa

        locked = copy.deepcopy(next(iter(od.PRESETS.values())))
        for c in locked["components"]:
            c["varD"] = False
        original = copy.deepcopy(locked)
        for optimize in (od.optimize_dls, oa.optimize_mfe, oa.optimize_desensitized):
            with self.subTest(optimize=optimize.__name__), self.assertRaisesRegex(ValueError, "varD"):
                optimize(locked)
            self.assertEqual(locked, original)

    @unittest.skipUnless(shutil.which("node"), "Node.js required for cross-engine check")
    def test_browser_and_python_share_zmx_quick_and_diffraction_models(self):
        script = """
          const fs=require("node:fs"),D=require("./editor/design.js"),file=process.argv[1];
          const d=D.fromZmx(fs.readFileSync(file,"utf8")),q=D.analyze(d),p=D.computePSF(d,q);
          fs.writeFileSync(file,D.toZmx(d));
          console.log(JSON.stringify([q.wEffUm,q.fields[0].rmsUm,q.fields[0].strehl,q.fields.at(-1).strehl,p.waistUm,p.strehl,p.rb87.uMk]));
        """
        with tempfile.TemporaryDirectory() as tmp:
            for name, design in od.PRESETS.items():
                with self.subTest(name=name):
                    p = od.write_zmx(design, Path(tmp) / "shared.zmx")
                    values = json.loads(subprocess.check_output(
                        ["node", "-e", script, str(p)], cwd=Path(od.__file__).parent))
                    self.assertEqual(od.read_zmx(p), od.snapshot_design(design))
                    q, a = od.analyze(design, with_pop=False), od.analyze(design)
                    expected = [q["w_eff_um"], q["fields"][0]["rms_um"], q["strehl_eff"],
                                q["fields"][-1]["strehl"], a["w_eff_um"], a["strehl_eff"], a["rb87"].get("u_mk")]
                    for js, py in zip(values, expected):
                        if py is None:
                            self.assertIsNone(js)
                        else:
                            self.assertAlmostEqual(js, py, delta=1e-7)

    def test_external_change_invalidates_design_notes(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy.deepcopy(next(iter(od.PRESETS.values())))
            d["wave"] = 812.75
            d["fieldsDeg"] = [0, .1, .2, .3]
            p = od.write_zmx(d, Path(tmp) / "design.zmx")
            data = p.read_text(encoding="utf-8").replace("DISZ 94.000000000", "DISZ 95.000000000")
            p.write_bytes(data.encode("utf-16"))
            flat = od.read_zmx(p)
            self.assertEqual(flat["components"][0]["d"], 95)
            self.assertIn("修改", flat["importWarnings"][0])
            self.assertEqual(flat["wave"], d["wave"])
            self.assertEqual(flat["fieldsDeg"], d["fieldsDeg"])
            p.write_text(data.replace("N-LAK22", "Unlisted"), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "未知玻璃"):
                od.read_zmx(p)

    def test_sellmeier_and_rb87_trap(self):
        self.assertAlmostEqual(od.refractive_index("F_SILICA", 813.0), 1.45310, places=4)
        self.assertAlmostEqual(od.refractive_index("N-BK7", 587.56), 1.51680, places=4)
        trap = od.calc_rb87_trap(1064.0, 1.0, 0.85, 1.0)
        self.assertTrue(trap["valid"])
        self.assertAlmostEqual(trap["alpha_au"], 686.2, delta=5.0)

    def test_dls_optimize_pop_and_tolerance(self):
        preset = copy.deepcopy(od.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"])
        opt = od.optimize_dls(preset, mode="focus")
        a = opt["analysis"]
        self.assertGreater(a["strehl_eff"], 0.95)
        self.assertLess(a["fields"][0]["rms_um"], 0.25)
        self.assertGreater(a["w_eff_um"], 0.6)
        self.assertLess(a["w_eff_um"], 2.0)
        self.assertTrue(a["rb87"]["valid"])

        tol = od.tolerance_monte_carlo(opt["design"], n_trials=12, seed=7)
        self.assertEqual(tol["n_trials"], 12)
        self.assertGreater(tol["strehl_median"], 0.5)
        self.assertLessEqual(tol["strehl_p05"], tol["strehl_median"])

    def test_zmx_utf16le_and_evenasph_roundtrip(self):
        # Verify UTF-16LE BOM Zemax file (native OpticStudio encoding) with EVENASPH parses & traces!
        asph_zmx = (
            "VERS 240101\nMODE SEQ\nNAME AsphereTest\nUNIT MM X W X CM MR CPMM\n"
            "ENPD 8.0\nWAVM 1 0.813000 1.0\nYFLN 0.0 0.5\n"
            "SURF 0\n  TYPE STANDARD\n  CURV 0.0\n  DISZ INFINITY\n  DIAM 0.0\n"
            "SURF 1\n  STOP\n  TYPE EVENASPH\n  COMM AL1\n  CURV 0.05\n  DISZ 4.0\n"
            "  GLAS F_SILICA 0 0 1.5 50 0\n  CONI -0.6\n  PARM 2 1.0e-6\n  DIAM 12.0\n"
            "SURF 2\n  TYPE STANDARD\n  COMM AL2\n  CURV 0.0\n  DISZ 41.5\n  DIAM 12.0\n"
            "SURF 3\n  TYPE STANDARD\n  COMM IMG\n  CURV 0.0\n  DISZ 0.0\n  DIAM 5.0\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            p_utf16 = Path(tmp) / "asphere_utf16.zmx"
            p_utf16.write_bytes(asph_zmx.encode("utf-16"))
            design = od.read_zmx(p_utf16)
            self.assertEqual(design["wave"], 813)
            self.assertEqual(design["components"][0]["surfType"], "EVENASPH")
            res = od.analyze(design, with_pop=False)
            self.assertTrue(np.isfinite(res["fields"][0]["rms_um"]))

            out_zmx = od.write_zmx(design, Path(tmp) / "roundtrip.zmx")
            self.assertIn("EVENASPH", out_zmx.read_text(encoding="utf-8"))

    def test_report_generation(self):
        preset = copy.deepcopy(od.PRESETS["780 nm 荧光读出筒镜成像"])
        res = od.analyze(preset, with_pop=True)
        with tempfile.TemporaryDirectory() as tmp:
            pdf_p, png_p = od.render_report(preset, res, None, Path(tmp) / "fluor_report")
            self.assertTrue(pdf_p.is_file() and pdf_p.stat().st_size > 10_000)
            self.assertTrue(png_p.is_file() and png_p.stat().st_size > 10_000)

    def test_zernike_mfe_asphere_and_desensitized_optimization(self):
        import optics_aberration as oa

        # Custom high-NA fused-silica singlet focusing at 813 nm: optimize R + conic + A4/A6!
        singlet = {
            "name": "CustomAsphere", "wave": 813, "wave2": 0, "w0": 4.0, "z0": 0.0, "m2": 1.0,
            "fieldsDeg": [0.0, 0.4],
            "components": [
                {"id": "S1", "kind": "SURFACE", "R": 22.0, "d": 5.0, "glass": "F_SILICA", "ca": 10.0,
                 "conic": 0.0, "asphere": [0.0, 0.0], "varR": True, "varConic": True, "varAsphere": True},
                {"id": "S2", "kind": "SURFACE", "R": 0.0, "d": 44.0, "glass": "AIR", "ca": 10.0, "varD": True},
                {"id": "IMG", "kind": "IMAGE", "ca": 4.0, "d": 0.0},
            ],
        }
        before = oa.fit_zernike(singlet, 0.0)
        self.assertGreater(abs(before["coeffs"][11]), 0.15)  # Strong spherical aberration before asphere opt
        opt = oa.optimize_mfe(singlet, allow_curv=True, allow_conic=True, allow_asphere=True, max_nfev=90)
        after = opt["diagnostics"]["zernikes"][0]
        self.assertLess(abs(after["coeffs"][11]), 0.02)
        self.assertGreater(opt["analysis"]["fields"][0]["strehl"], 0.98)

        # Tolerance-Aware Desensitized optimization runs cleanly and stays diffraction-limited.
        des = oa.optimize_desensitized(opt["design"], allow_curv=True, allow_conic=True, max_nfev=40)
        self.assertGreater(des["analysis"]["fields"][0]["strehl"], 0.95)

    def test_tde_tirr_sensitivity_inverse_mc_and_report(self):
        import optics_aberration as oa
        import optics_tolerance as ot

        preset = copy.deepcopy(od.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"])
        d = oa.optimize_mfe(preset)["design"]

        # Single-surface TIRR on L2 & WIN must NOT cancel between front & back faces!
        opd_nom = od.analyze(d, with_pop=False)["fields"][0]["opd_rms"]
        d_tirr_l2 = copy.deepcopy(d)
        for c in d_tirr_l2["components"]:
            if c["id"] == "L2":
                c["tirrWaves"] = 1.0
        self.assertGreater(od.analyze(d_tirr_l2, with_pop=False)["fields"][0]["opd_rms"] - opd_nom, 0.05)
        d_tirr_win = copy.deepcopy(d)
        for c in d_tirr_win["components"]:
            if c["id"] == "WIN":
                c["tirrWaves"] = 1.0
        # The best-fit spacing can leave residual defocus of either sign.
        # Exercise both directions of the tolerance, as the TDE evaluator does.
        plus = od.analyze(d_tirr_win, with_pop=False)["fields"][0]["opd_rms"]
        next(c for c in d_tirr_win["components"] if c["id"] == "WIN")["tirrWaves"] = -1.0
        minus = od.analyze(d_tirr_win, with_pop=False)["fields"][0]["opd_rms"]
        self.assertGreater(max(plus, minus) - opd_nom, 0.005)
        self.assertGreater(abs(plus - opd_nom), 1e-4)

        sens = ot.run_sensitivity(d, grade="standard")
        self.assertGreaterEqual(len(sens["worst_offenders"]), 6)
        self.assertGreater(sens["rss"]["delta_opd"], 0.02)

        inv = ot.run_inverse_sensitivity(d, max_delta_opd=0.015, grade="standard")
        self.assertGreater(len(inv), 5)
        self.assertLess(inv[0]["allowable_tol"], 0.16)  # Window tilt must tighten under 0.015λ per-operand budget

        with tempfile.TemporaryDirectory() as tmp:
            worst_zmx = Path(tmp) / "worst.zmx"
            mc = ot.run_monte_carlo(d, n_trials=12, dist="parabolic", seed=11, save_worst_zmx=worst_zmx)
            self.assertTrue(worst_zmx.is_file())
            worst = od.analyze(od.read_zmx(worst_zmx), with_pop=False)
            self.assertAlmostEqual(worst["fields"][0]["strehl"], mc["strehl_min"], places=8)
            self.assertEqual(len(mc["comp_stats"]), 2)
            diag = oa.compute_aberration_diagnostics(d)
            pdf_p, png_p = ot.render_aberration_tolerance_report(d, diag, sens, inv, mc, Path(tmp) / "tol_report")
            self.assertTrue(pdf_p.is_file() and pdf_p.stat().st_size > 15_000)
            self.assertTrue(png_p.is_file() and png_p.stat().st_size > 15_000)

    def test_saved_merit_never_drops_invalid_goals_or_zero_weight_constraints(self):
        import optics_aberration as oa

        design = copy.deepcopy(od.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"])
        rows = [{"key": "defocus", "target": 0, "weight": 1}]
        design["meritEditor"] = {"mode": "quick", "rows": rows}
        for bad in ({"key": "obsolete"}, {"key": "strehl", "field": "(0.1°, 0.2°)"},
                    {"key": "effl", "target": float("inf")}, {"key": "effl", "weight": -1},
                    {"key": "defocus", "hard": True, "relation": "eq"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                oa.operands_from_merit_editor(dict(design, meritEditor={"mode": "quick", "rows": rows + [bad]}))
        rows.append({"key": "strehl", "field": "worst", "target": 1.1, "weight": 0, "hard": True, "relation": "ge"})
        res = oa.optimize_mfe(design, with_analysis=False)
        self.assertFalse(res["feasible"])
        self.assertIsNone(res["analysis"])
        self.assertIsNone(res["diagnostics"])

    def test_p10_merit_editor_bridge_and_multidof_achromat(self):
        import optics_aberration as oa

        design = {
            "name": "P10 Synthetic 3-Wave Achromat",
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
                {"x": 0.5, "y": 0.0, "weight": 1.0},
                {"x": 0.35, "y": 0.35, "weight": 1.0},
            ],
            "components": [
                {"id": "S1", "kind": "SURFACE", "surfType": "STANDARD", "R": 32.0, "d": 6.0, "glass": "N-BK7", "ca": 9.0, "varR": True},
                {"id": "S2", "kind": "SURFACE", "surfType": "STANDARD", "R": -22.0, "d": 3.0, "glass": "N-SF6HT", "ca": 9.0, "varR": True},
                {"id": "S3", "kind": "SURFACE", "surfType": "EVENASPH", "R": -90.0, "d": 4.0, "glass": "AIR", "ca": 9.0, "varR": True, "varConic": True, "conic": 0.0, "asphere": [0.0, 0.0, 0.0]},
                {"id": "STO", "kind": "STOP", "d": 20.0, "ca": 8.0, "isStop": True},
                {"id": "W1", "kind": "SURFACE", "surfType": "STANDARD", "R": 0.0, "d": 4.0, "glass": "F_SILICA", "ca": 8.0},
                {"id": "W2", "kind": "SURFACE", "surfType": "STANDARD", "R": 0.0, "d": 19.0, "glass": "AIR", "ca": 8.0, "varD": True},
                {"id": "IMA", "kind": "IMAGE", "d": 0.0, "ca": 5.0},
            ],
            "meritEditor": {
                "mode": "quick",
                "rows": [
                    {"key": "polyOpd", "target": 0.0, "weight": 6000.0, "relation": "eq", "field": None, "hard": False},
                    {"key": "polyRms", "target": 0.0, "weight": 4.0, "relation": "eq", "field": None, "hard": False},
                    {"key": "effl", "target": 50.0, "weight": 400.0, "relation": "eq", "field": None, "hard": False},
                    {"key": "axcl", "target": 0.0, "weight": 0.5, "relation": "eq", "field": None, "hard": False},
                    {"key": "lacl", "target": 0.0, "weight": 4.0, "relation": "eq", "field": None, "hard": False},
                    {"key": "mneg", "target": 1.5, "weight": 200.0, "relation": "ge", "field": None, "hard": True},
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
        ops = oa.operands_from_merit_editor(design)
        self.assertIsNotNone(ops)
        self.assertEqual([o["op"] for o in ops], ["POLY_OPD", "POLY_RMS", "EFFL", "AXCL", "LACL", "MNEG"])

        opt = oa.optimize_mfe(design, max_nfev=150)
        self.assertEqual(opt["n_vars"], 5)
        self.assertLess(opt["merit_after"], opt["merit_before"] * 0.05)
        a_opt = od.analyze(opt["design"], with_pop=False, with_poly=True)
        self.assertAlmostEqual(a_opt["efl_mm"], 50.0, delta=0.25)
        self.assertLess(a_opt["paraxial_axcl_um"], 20.0)
        self.assertLess(a_opt["poly_opd_rms"], 0.06)
        self.assertGreater(a_opt["fields"][0]["strehl"], 0.96)
        self.assertGreaterEqual(a_opt["min_glass_edge_mm"], 1.5)


if __name__ == "__main__":
    unittest.main()
