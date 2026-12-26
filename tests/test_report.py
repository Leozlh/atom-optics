"""The same high-NA prescription must work from pupil sampling through print."""
import copy
import json
import math
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import pymupdf as pdf

import draw
import optics_design as od
import optics_neutral_atom as na
import optics_optiland as oo

SOURCE = Path(od.__file__).parent / "examples" / "open_objective_na047.optics.json"


def example():
    return json.loads(SOURCE.read_text(encoding="utf-8"))


class ObjectiveTests(unittest.TestCase):
    def test_nonphysical_front_group_and_reversal(self):
        d = od.snapshot_design(example())
        f = od.expand_surfaces(d)[1:8]
        d["components"][1]["reversed"] = True
        rev = od.expand_surfaces(d)[1:8]
        self.assertEqual(rev[0]["glass"], f[5]["glass"])
        self.assertEqual(rev[0]["d"], f[5]["d"])
        self.assertEqual(rev[1]["asphere"][0], -f[5]["asphere"][0])
        self.assertEqual(rev[-1]["glass"], "AIR")
        for face in d["components"][1]["surfaces"][:3]:
            face["ca"] = 22
        with self.assertRaisesRegex(ValueError, "相交"):
            od.expand_surfaces(d)
        self.assertEqual(od.expand_surfaces(example())[1]["ca"], 14.0)

    def test_invalid_site_codes_fail_before_tracing(self):
        for grid in ("", "oo/o", "o//o", "x.*"):
            with self.assertRaises(ValueError):
                na.parse_sites_matrix(grid)

    def test_focus_scan_parsers_handle_ranges_lists_and_reject_invalid(self):
        from cold_atoms import FOCUS_UM

        self.assertEqual(na.parse_focus_offsets("-1.2:1.2:0.2"), FOCUS_UM)
        self.assertEqual(na.parse_focus_offsets("-0.5,0.5"), [-0.5, 0.0, 0.5])
        self.assertEqual(na.parse_focus_offsets("-0.4:0.2:0.2"), [-0.4, -0.2, 0.0, 0.2])
        self.assertEqual(na.parse_focus_offsets("1:1:1e-50"), [0., 1.])
        for bad in ("", "0", "-1:1:0", "1:-1:0.2", "-1:1", "-1,,1", "nan,0", "-100:100:0.1",
                    "1e400", "1e400:1e400:1", "1:2:1e-900"):
            with self.assertRaises(ValueError):
                na.parse_focus_offsets(bad)

        d = {"wave": 852, "wave2": 780}
        self.assertEqual(na.parse_focus_waves(None, d), [852.0, 780.0])
        self.assertEqual(na.parse_focus_waves(None, {"wave": 813, "wave2": 0}), [813.0])
        self.assertEqual(na.parse_focus_waves("780,795", {"wave": 813}), [813.0, 780.0, 795.0])
        self.assertEqual(na.parse_focus_waves("780,852,795,780", d), [852.0, 780.0, 795.0])
        for bad in ("", "780,,795", "abc", "50", "1,2,3,4,5,6,7,8,9"):
            with self.assertRaises(ValueError):
                na.parse_focus_waves(bad, d)

    def test_subpixel_peak_of_a_tilted_pupil(self):
        n, grid = 32, 64
        yy, xx = np.indices((n, n))
        pupil = np.exp(2j*np.pi*(xx*1.37-yy*.48)/grid)
        class Model:
            pupils = [pupil]
            psf = np.abs(np.fft.fftshift(np.fft.fft2(pupil, s=(grid, grid))))**2
            def _get_pixel_pitch(self):
                return .2, .3, "µm"
            def strehl_ratio(self):
                return float(self.psf.max()/n**4)
        peak = oo._zoom_peak(Model())
        self.assertLess(peak["strehl_raw"], .90)
        self.assertAlmostEqual(peak["peak_i_per_trans_um2"], n**2/(grid**2*.2*.3), places=5)
        self.assertAlmostEqual(peak["strehl"], 1., places=6)
        np.testing.assert_allclose(peak["peak_offset_um"], [.274, -.144], atol=.0002)

    def test_vector_reference_preserves_component_sign_and_excludes_blocked_rays(self):
        class Data:
            intensity = [1., 1., 0.]
            E_exits = [[[1., 0., 1j], [1., 0., -1j], [100., 0., 0.]],
                       [[0., 1., 0.], [0., 1., 0.], [100., 0., 0.]]]

        class Model:
            fields = [(0., 0.)]
            wavelengths = [.813]

            def get_data(self, field, wavelength):
                return Data()

        self.assertAlmostEqual(oo._zero_opd_intensity(Model()), 8.)

    def test_peak_scaling_does_not_double_count_strehl(self):
        a = na.calc_dipole_trap("Rb87", 813., 1., .8, .75, .7, peak_i_mw_um2=1.)
        b = na.calc_dipole_trap("Rb87", 813., 2., .7, .9, .5, peak_i_mw_um2=2.)
        for key in ("u_mk", "u_mhz", "gamma_sc_s"):
            self.assertAlmostEqual(b[key], 2*a[key])
        for bad in (0., -1., float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                na.calc_dipole_trap("Rb87", 813., 1., .8, peak_i_mw_um2=bad)

    def test_peak_drift_blocks_apparent_convergence(self):
        data = [dict(pupil_samples=n, grid_size=2*n, strehl=.9, peak_i_per_trans_um2=i,
                     waist_x_um=1., waist_y_um=1.) for n, i in [(64, .8), (128, .9), (192, 1.)]]
        with patch.object(oo, "ol_psf", create=True), patch.object(oo, "_zoom_peak", side_effect=data), patch.object(oo, "_aperture_transmission", return_value=1.):
            metric = oo.sample_psf(None, (0., 0.), .813, vectorial=True, rays=64, grid=128)
            self.assertFalse(metric["converged"])
            self.assertAlmostEqual(metric["delta_peak_relative"], .1)

    def test_near_threshold_is_not_forced_to_pass(self):
        data = [dict(pupil_samples=n, grid_size=2*n, strehl=s, peak_i_per_trans_um2=1., waist_x_um=1., waist_y_um=1.)
                for n, s in [(64, .799), (96, .801), (144, .799)]]
        with patch.object(oo, "ol_psf", create=True) as mock, patch.object(oo, "_zoom_peak", side_effect=data), patch.object(oo, "_aperture_transmission", return_value=1.):
            metric = oo.sample_psf(None, (0., 0.), .813, vectorial=True, rays=64, grid=128)
            self.assertEqual(mock.VectorialFFTPSF.call_count, 3)
            self.assertFalse(metric["converged"])


@unittest.skipUnless(oo.OPTILAND_AVAILABLE, "requires Optiland")
class ReportTests(unittest.TestCase):
    def test_physical_gaussian_profile_and_power(self):
        d = example()
        for w0 in (11., 14.):
            d["w0"] = w0
            lens, meta = oo.build_optic(d, apodize_gaussian=True)
            r = meta["epd_mm"]/2
            for rho in (0., .25, .5, 1.):
                self.assertAlmostEqual(float(lens.apodization.get_intensity(rho, 0.)),
                                       math.exp(-2*(rho*r/w0)**2), places=12)
            self.assertAlmostEqual(meta["pupil"]["clip_transmission"], 1-math.exp(-2*(r/w0)**2))
        lens, meta = oo.build_optic(example(), apodize_gaussian=False)
        self.assertIsNone(lens.apodization)
        self.assertEqual(meta["pupil"]["clip_transmission"], 1.)
        for radius in (0., -1., float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                oo.build_optic(dict(d, w0=radius), apodize_gaussian=True)

    def test_zero_opd_vector_and_parseval_no_double_discount(self):
        d = example()
        arr = na.evaluate_tweezer_array(d, span_um=300)
        summary = arr["summary"]
        self.assertEqual(summary["unconverged_sites"], 0)
        self.assertEqual(summary["diffraction_limited_pct"], 100.)
        self.assertEqual(arr["strehl_reference"], "zero_opd_vector")
        self.assertAlmostEqual(arr["power_mw_per_trap_pupil"], 1.5*(1-math.exp(-3.125)), places=12)
        self.assertGreaterEqual(summary["strehl_min"], 0.90)
        self.assertAlmostEqual(arr["coating_transmission"], 0.967545936, places=8)
        self.assertGreaterEqual(summary["trap_depth_min_mk"], 1.15 * arr["coating_transmission"])
        self.assertLessEqual(summary["trap_depth_rms_pct"], 4.0)
        for site in arr["sites"]:
            self.assertGreaterEqual(site["strehl"], site["strehl_modulus"]-1e-12)
            self.assertAlmostEqual(site["peak_i_mw_um2"],
                                   site["peak_i_per_trans_um2"]*site["power_transmitted_mw"])
            self.assertAlmostEqual(site["power_transmitted_mw"], arr["power_mw_per_trap_pupil"]
                                   * arr["coating_transmission"] * site["aperture_transmission"])
            self.assertAlmostEqual(site["u_mk"]/site["peak_i_mw_um2"],
                                   arr["sites"][0]["u_mk"]/arr["sites"][0]["peak_i_mw_um2"])
        axis = oo.analyze_optiland(d, vectorial=True, psf_rays=64, psf_grid=128)
        self.assertAlmostEqual(arr["sites"][12]["u_mk"], axis["rb87"]["u_mk"], places=7)
        self.assertEqual(d, example())

    def test_focus_series_uses_fixed_fields_and_keeps_base_immutable(self):
        from cold_atoms import _focus_series

        d = example()
        # The weakest point moves from the four corners to the centre at 813 nm.
        arr = na.evaluate_tweezer_array(d, sites_matrix="o-o/-o-/o-o", span_um=300)
        result = _focus_series(d, arr, [-.6, 0.])
        best, base = result["planes"]
        self.assertEqual(d, example())
        self.assertEqual(result["source_design"], od.snapshot_design(d))
        self.assertEqual(result["waves_nm"], [813, 780, 795])
        self.assertAlmostEqual(best["gap_mm"], d["components"][-2]["d"] - .0006)
        self.assertEqual(base["strehl"][0], [s["strehl"] for s in arr["sites"]])
        self.assertEqual(base["depths_mk"], [s["u_mk"] for s in arr["sites"]])
        self.assertEqual([len(values) for values in best["strehl"]], [5, 5, 5])
        self.assertGreaterEqual(min(best["strehl"][0]), 0.85)
        self.assertGreaterEqual(min(best["strehl"][2]), 0.85)
        self.assertGreaterEqual(min(best["depths_mk"]), 1.10)
        with patch.object(oo, "sample_psf", return_value={"converged": False}):
            with self.assertRaisesRegex(ValueError, "未收敛"):
                _focus_series(d, arr, [0.])

    def test_parallel_focus_preserves_plane_order_nominal_values_and_mask(self):
        d = example()
        arr = na.evaluate_tweezer_array(d, sites_matrix="o-/-o", span_um=100, vectorial=False)
        # An image is never required by the worker or copied across processes.
        arr["edge_psf"] = {"image": lambda: None}
        offsets = [.2, -.5, 0.]
        serial = na.scan_array_focus(d, arr, offsets, waves_nm=[813, 795], workers=1)
        parallel = na.scan_array_focus(d, arr, offsets, waves_nm=[813, 795], workers=2)
        self.assertEqual([p["dz_um"] for p in parallel["planes"]], [-.5, 0., .2])
        self.assertEqual(parallel, serial)
        self.assertEqual(parallel["planes"][1]["depths_mk"], [s["u_mk"] for s in arr["sites"]])
        self.assertEqual(d, example())
        with patch.object(na, "ProcessPoolExecutor") as pool:
            self.assertEqual(na.scan_array_focus(d, arr, [0.], waves_nm=[813], workers=0)["planes"][0]["gap_mm"],
                             d["components"][-2]["d"])
            for workers in (-1, 1.25, True):
                with self.assertRaisesRegex(ValueError, "进程数"):
                    na.scan_array_focus(d, arr, offsets, workers=workers)
            with self.assertRaisesRegex(ValueError, "主波长"):
                na.scan_array_focus(dict(d, wave=852), arr, offsets, workers=2)
            pool.assert_not_called()

    def test_vectorial_sites_are_stable_under_fft_padding(self):
        runs = [na.evaluate_tweezer_array(example(), nx=3, ny=3, psf_rays=64, psf_grid=g)
                for g in (128, 512)]
        for result in runs:
            self.assertEqual(result["summary"]["unconverged_sites"], 0)
            self.assertAlmostEqual(result["summary"]["diffraction_limited_pct"], 100.0, places=5)
        for key in ("strehl", "waist_x_um", "waist_y_um", "peak_i_mw_um2", "u_mk"):
            a, b = [[s[key] for s in result["sites"]] for result in runs]
            np.testing.assert_allclose(a, b, rtol=.001)

    def test_report_cli_includes_reloadable_mask_and_physical_optics(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            args = ["optics_design.py", str(SOURCE), "--engine", "optiland", "--vectorial",
                    "--sites", "o.o/.o./o-*", "--span-um", "200", "--multiwave",
                    "--out", tmp, "--report"]
            with patch.object(sys, "argv", args), patch("builtins.print"):
                od.main()
            saved = root / "open_objective_na047_report.json"
            report = json.loads(saved.read_bytes())
            self.assertEqual(report["design"]["components"][1]["kind"], "REAL_OBJECTIVE")
            self.assertEqual(len(report["design"]["components"][1]["surfaces"]), 7)
            self.assertEqual(report["array"]["n_sites"], 8)
            self.assertEqual(report["array"]["pupil"], report["analysis"]["pupil"])
            self.assertEqual(report["array"]["intensity_model"], "parseval")
            self.assertEqual(report["array"]["strehl_reference"], "zero_opd_vector")
            self.assertGreater(report["array"]["edge_psf"]["peak_i_mw_um2"], 0)
            self.assertAlmostEqual(report["array"]["span_um"][0], 200.)
            self.assertTrue(report["array"]["edge_psf"]["converged"])
            self.assertNotIn("image", report["analysis"]["psf"])
            self.assertEqual(report["registration"]["ref_wave_nm"], 813)
            self.assertTrue(saved.with_suffix(".png").is_file())
            with pdf.open(saved.with_suffix(".pdf")) as doc:
                page = doc[0]
                self.assertAlmostEqual(page.rect.width*25.4/72, 183, places=2)
                self.assertEqual(len(page.get_images()), 2)
                self.assertIn("Chromatic registration", page.get_text())
                self.assertIn("8 sites", page.get_text())
                spans = [s for b in page.get_text("dict", flags=0)["blocks"]
                         for line in b.get("lines", []) for s in line["spans"] if s["text"].strip()]
                self.assertGreaterEqual(min(s["size"] for s in spans), 6.2)
                self.assertTrue(all(page.rect.contains(pdf.Rect(s["bbox"])) for s in spans))
            if shutil.which("node"):
                drawing = draw.read_job(saved)
                self.assertEqual(drawing["source"].count(" OL@"), 1)

    def test_cli_focus_scan_custom_prescription_csv_and_js_merit_roundtrip(self):
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Custom non-NA055-example prescription: 935 nm Cs133 magic tweezer + 852 nm D2 imaging
            custom = example()
            custom["name"] = "Custom_935_Cs133"
            custom["wave"] = 935
            custom["wave2"] = 852
            custom["powerMw"] = 2.0
            src = root / "custom_cs.optics.json"
            src.write_text(json.dumps(custom), encoding="utf-8")
            csv_path = root / "focus.csv"

            args = [
                "optics_design.py", str(src), "--engine", "optiland", "--vectorial", "--pol", "V",
                "--species", "Cs133", "--sites", "o-o/-o-/o-o", "--span-um", "200",
                "--focus-scan", "-0.6:0.6:0.6", "--focus-waves", "852",
                "--export-focus-csv", str(csv_path), "--out", tmp, "--report",
            ]
            with patch.object(sys, "argv", args), patch("builtins.print"):
                od.main()

            saved = root / "custom_cs_report.json"
            report = json.loads(saved.read_bytes())
            scan = report["array"]["focus_scan"]
            self.assertEqual(scan["waves_nm"], [935.0, 852.0])
            self.assertEqual([p["dz_um"] for p in scan["planes"]], [-0.6, 0.0, 0.6])
            self.assertEqual(report["array"]["species"], "Cs133")
            self.assertEqual(report["array"]["polarization"], "V")
            self.assertEqual(report["array"]["n_sites"], 5)
            self.assertEqual(scan["source_design"], report["design"])

            csv_text = csv_path.read_text(encoding="utf-8-sig")
            csv_lines = [line for line in csv_text.splitlines() if line.strip()]
            self.assertEqual(len(csv_lines), 4)
            self.assertIn("双色最低 Strehl", csv_lines[0])
            self.assertIn("935 nm 最低 Strehl", csv_lines[0])
            self.assertIn("852 nm 最低 Strehl", csv_lines[0])
            self.assertIn("weakest_935", csv_lines[0])

            # Cross-language verification: JS OpticsDesign.focusScan + OpticsMerit consumes CLI JSON
            if shutil.which("node"):
                script = (
                    "const fs=require('node:fs');"
                    "const D=require('./editor/design.js');"
                    "const M=require('./editor/merit.js');"
                    f"const r=JSON.parse(fs.readFileSync({json.dumps(str(saved))},'utf8'));"
                    "const s=D.focusScan(r.design,r);"
                    "if(!s.vector || s.rows.length!==3 || s.meta.species!=='Cs133' || s.meta.polarization!=='V' || s.meta.nSites!==5) process.exit(2);"
                    "const ctx=M.context(r.design,D.analyze(r.design),r);"
                    "const cfg=M.defaults(ctx);"
                    "if(cfg.mode!=='vector' || !Object.hasOwn(M.catalog(ctx,'vector'),'s852')) process.exit(3);"
                    "const it=M.search(ctx,cfg); let st; do{st=it.next();}while(!st.done);"
                    "console.log(JSON.stringify({score:st.value.after.score,d:st.value.after.ds.at(-1),count:st.value.count}));"
                )
                proc = subprocess.run(
                    ["node", "-e", script],
                    cwd=Path(od.__file__).parent,
                    check=True,
                    capture_output=True,
                    text=True,
                )
                out = json.loads(proc.stdout)
                self.assertEqual(out["count"], 3)
                self.assertTrue(math.isfinite(out["score"]))

            # Verify CLI rejects invalid combinations early
            for bad_args in (
                ["optics_design.py", str(src), "--focus-scan", "-0.5,0.5"],
                ["optics_design.py", str(src), "--array", "1x1", "--focus-waves", "780"],
                ["optics_design.py", str(src), "--array", "1x1", "--export-focus-csv", str(csv_path)],
                ["optics_design.py", str(src), "--array", "1x1", "--focus-workers", "2"],
                ["optics_design.py", str(src), "--array", "1x1", "--focus-scan", "0,1", "--focus-workers", "-1"],
            ):
                with patch.object(sys, "argv", bad_args), self.assertRaises(SystemExit):
                    od.main()

    def test_cli_scalar_single_wave_focus_scan(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            args = [
                "optics_design.py", str(SOURCE), "--engine", "optiland",
                "--sites", "o-o/-o-/o-o", "--span-um", "200",
                "--focus-scan", "-0.6,0,0.4", "--focus-waves", "813",
                "--out", tmp, "--report",
            ]
            with patch.object(sys, "argv", args), patch("builtins.print"):
                od.main()
            report = json.loads((root / "open_objective_na047_report.json").read_bytes())
            self.assertEqual(report["array"]["psf_mode"], "scalar")
            self.assertEqual(report["array"]["strehl_reference"], "same_amplitude_scalar")
            self.assertEqual(report["array"]["focus_scan"]["waves_nm"], [813.0])
            self.assertEqual(len(report["array"]["focus_scan"]["planes"]), 3)

    def test_zemax_system_explorer_fields_waves_aperture_parity_across_python_optiland_and_zmx(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            d = example()
            d["apertureType"] = "epd"
            d["epdMm"] = 24.0
            d["apodization"] = "uniform"
            d["w0"] = 10.0
            d["polarization"] = "V"
            d["species"] = "Rb87"
            d["wavelengths"] = [
                {"nm": 852.0, "weight": 0.8, "primary": False},
                {"nm": 813.0, "weight": 1.0, "primary": True},
                {"nm": 780.0, "weight": 0.6, "primary": False},
            ]
            d["wave"] = 813.0
            d["wave2"] = 852.0
            d["fields"] = [
                {"x": 0.0, "y": 0.0, "weight": 1.0},
                {"x": 0.0, "y": 0.35, "weight": 1.0},
                {"x": 0.35, "y": 0.0, "weight": 1.0},
                {"x": 0.25, "y": 0.25, "weight": 0.5},
            ]
            d["fieldsDeg"] = [0.0, 0.35, 0.35, round(math.hypot(0.25, 0.25), 6)]

            # 1) Built-in Python analysis
            py_res = od.analyze(d, with_pop=True)
            self.assertEqual(py_res["aperture"]["epd_mm"], 24.0)
            self.assertEqual(py_res["aperture"]["apodization"], "uniform")
            self.assertEqual(py_res["wavelengths"]["primary_index"], 1)
            self.assertEqual(len(py_res["fields"]), 4)
            self.assertAlmostEqual(py_res["fields"][1]["rms_um"], py_res["fields"][2]["rms_um"], places=9)
            self.assertAlmostEqual(abs(py_res["fields"][1]["chief_y_um"]), abs(py_res["fields"][2]["chief_x_um"]), places=8)

            # 2) Optiland build_optic honors explicit EPD, uniform apodization, all 3 waves (primary first), and 2D fields
            lens, meta = oo.build_optic(d, apodize_gaussian=None)
            self.assertEqual(meta["epd_mm"], 24.0)
            self.assertEqual(meta["pupil"]["profile"], "uniform")
            self.assertEqual(meta["pupil"]["clip_transmission"], 1.0)
            self.assertAlmostEqual(meta["waves_um"][0], 0.813, places=9)
            self.assertEqual(len(meta["waves_um"]), 3)
            self.assertEqual(len(lens.fields.fields), 4)

            # 3) parse_focus_waves(None, d) automatically inherits all 3 wavelengths with primary first
            self.assertEqual(na.parse_focus_waves(None, d), [813.0, 852.0, 780.0])

            # 4) Plain ZMX (no project notes) round-trips ENPD, APTP 0, 3 waves, PWAV 2, XFLN/YFLN/FWGN
            zmx_path = root / "p8_plain.zmx"
            od.write_zmx(d, zmx_path, include_project=False)
            zmx_txt = zmx_path.read_text(encoding="utf-8")
            self.assertIn("ENPD 24.0000", zmx_txt)
            self.assertIn("APTP 0", zmx_txt)
            self.assertIn("PWAV 2", zmx_txt)
            self.assertIn("XFLN 0.0000 0.0000 0.3500 0.2500", zmx_txt)
            reloaded = od.read_zmx(zmx_path)
            self.assertEqual(reloaded["apertureType"], "epd")
            self.assertEqual(reloaded["epdMm"], 24.0)
            self.assertEqual(reloaded["apodization"], "uniform")
            self.assertEqual(len(reloaded["wavelengths"]), 3)
            self.assertTrue(reloaded["wavelengths"][1]["primary"])
            self.assertEqual(reloaded["wave"], 813.0)
            self.assertEqual(len(reloaded["fields"]), 4)
            self.assertEqual(reloaded["fields"][2]["x"], 0.35)
            self.assertEqual(reloaded["fields"][3]["weight"], 0.5)

    def test_p9_internal_stop_and_vignetting_parity_across_python_optiland_js_and_zmx(self):
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            d = {
                "name": "P9_Internal_Stop",
                "apertureType": "epd",
                "epdMm": 14.0,
                "apodization": "uniform",
                "w0": 7.0,
                "z0": 0.0,
                "m2": 1.0,
                "powerMw": 1.5,
                "wavelengths": [
                    {"nm": 852.0, "weight": 1.0, "primary": False},
                    {"nm": 813.0, "weight": 1.0, "primary": True},
                    {"nm": 780.0, "weight": 1.0, "primary": False},
                ],
                "wave": 813.0,
                "wave2": 852.0,
                "fields": [
                    {"x": 0.0, "y": 0.0, "weight": 1.0, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0},
                    {"x": 0.0, "y": 0.5, "weight": 1.0, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0},
                    {"x": 0.5, "y": 0.0, "weight": 1.0, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0},
                    {"x": 0.35, "y": 0.35, "weight": 1.0, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0},
                ],
                "components": [
                    {"id": "S1", "kind": "SURFACE", "surfType": "STANDARD", "R": 45.0, "d": 5.0, "glass": "N-BK7", "ca": 12.0, "conic": 0.0, "asphere": []},
                    {"id": "S2", "kind": "SURFACE", "surfType": "STANDARD", "R": -120.0, "d": 6.0, "glass": "AIR", "ca": 12.0, "conic": 0.0, "asphere": []},
                    {"id": "STO", "kind": "STOP", "d": 4.0, "ca": 8.0, "isStop": True},
                    {"id": "S4", "kind": "SURFACE", "surfType": "EVENASPH", "R": 26.0, "d": 7.0, "glass": "N-BK7", "ca": 12.0, "conic": -0.65, "asphere": [-1.2e-6, 3.5e-9, -2.0e-12]},
                    {"id": "S5", "kind": "SURFACE", "surfType": "STANDARD", "R": -85.0, "d": 8.0, "glass": "AIR", "ca": 12.0, "conic": 0.0, "asphere": []},
                    {"id": "W1", "kind": "SURFACE", "surfType": "STANDARD", "R": 0.0, "d": 4.0, "glass": "F_SILICA", "ca": 10.0, "conic": 0.0, "asphere": []},
                    {"id": "W2", "kind": "SURFACE", "surfType": "STANDARD", "R": 0.0, "d": 8.0348, "glass": "AIR", "ca": 10.0, "conic": 0.0, "asphere": [], "varD": True},
                    {"id": "IMG", "kind": "IMAGE", "ca": 10.0, "d": 0.0},
                ],
            }
            py_res = od.analyze(d, with_pop=True)
            self.assertEqual(py_res["aperture"]["stop_index"], 2)
            self.assertAlmostEqual(py_res["aperture"]["z_ep"], 10.606479, places=4)
            self.assertAlmostEqual(py_res["fields"][1]["rms_um"], py_res["fields"][2]["rms_um"], places=9)

            # Verify JS and Python match on internal stop chief ray & spot RMS
            if shutil.which("node"):
                script = (
                    "const D=require('./editor/design.js');"
                    f"const d={json.dumps(d)};"
                    "const r=D.analyze(d);"
                    "console.log(JSON.stringify({stop:r.aperture.stopIndex,zEp:r.aperture.zEp,"
                    "rms:r.fields.map(f=>f.rmsUm),opd:r.fields.map(f=>f.opdRms),"
                    "cy:r.fields[1].chiefYUm,cx:r.fields[2].chiefXUm}));"
                )
                proc = subprocess.run(["node", "-e", script], cwd=Path(od.__file__).parent,
                                      check=True, capture_output=True, text=True)
                js_res = json.loads(proc.stdout)
                self.assertEqual(js_res["stop"], 2)
                self.assertAlmostEqual(js_res["zEp"], py_res["aperture"]["z_ep"], places=9)
                self.assertAlmostEqual(js_res["cy"], py_res["fields"][1]["chief_y_um"], places=7)
                self.assertAlmostEqual(js_res["cx"], py_res["fields"][2]["chief_x_um"], places=7)
                for a, b in zip(js_res["rms"], [f["rms_um"] for f in py_res["fields"]]):
                    self.assertAlmostEqual(a, b, places=7)
                for a, b in zip(js_res["opd"], [f["opd_rms"] for f in py_res["fields"]]):
                    self.assertAlmostEqual(a, b, places=7)

            # Optiland builds exact internal stop + passes VCX/VCY vignetting factors
            d_vig = copy.deepcopy(d)
            d_vig["fields"][1]["vcx"] = 0.08
            d_vig["fields"][1]["vcy"] = 0.12
            d_vig["fields"][1]["vdy"] = -0.04
            lens, meta = oo.build_optic(d_vig, apodize_gaussian=None)
            self.assertEqual(lens.surfaces.stop_index, 3)  # +1 for Object surface 0
            self.assertAlmostEqual(lens.fields.fields[1].vx, 0.08, places=9)
            self.assertAlmostEqual(lens.fields.fields[1].vy, 0.12, places=9)
            self.assertTrue(any("VCX/VCY" in n for n in meta["notes"]))

            # Auto compute_vignetting eliminates clipping on a clipped off-axis field and round-trips plain ZMX
            clipped = copy.deepcopy(d)
            clipped["components"][0]["ca"] = 7.4
            clipped["fields"] = [{"x": 0.0, "y": 0.0, "weight": 1.0}, {"x": 0.0, "y": 4.0, "weight": 1.0}]
            before_v = od.analyze(clipped, with_pop=False)
            self.assertTrue(np.any(before_v["fields"][1]["clipped"]))
            vfields = od.compute_vignetting(clipped)
            self.assertGreater(vfields[1]["vcy"], 0.0)
            clipped["fields"] = vfields
            after_v = od.analyze(clipped, with_pop=False)
            self.assertFalse(np.any(after_v["fields"][1]["clipped"]))

            zmx_path = root / "p9_vig.zmx"
            od.write_zmx(clipped, zmx_path, include_project=False)
            txt = zmx_path.read_text(encoding="utf-8")
            self.assertIn("VDYN ", txt)
            self.assertIn("VCYN ", txt)
            reloaded = od.read_zmx(zmx_path)
            self.assertEqual(od.analyze(reloaded, with_pop=False)["aperture"]["stop_index"], 2)
            self.assertAlmostEqual(reloaded["fields"][1]["vcy"], vfields[1]["vcy"], places=5)
            self.assertAlmostEqual(reloaded["fields"][1]["vdy"], vfields[1]["vdy"], places=5)

    def test_open_objective_full_array_performance(self):
        base = json.loads(SOURCE.read_text(encoding="utf-8"))
        self.assertEqual(base["wave"], 813.0)
        self.assertEqual(base["wave2"], 780.0)
        arr = na.evaluate_tweezer_array(base, span_um=300, edge_image=False)
        self.assertEqual(arr["summary"]["unconverged_sites"], 0)
        self.assertEqual(arr["summary"]["diffraction_limited_pct"], 100.0)
        self.assertGreaterEqual(arr["summary"]["strehl_min"], 0.90)
        self.assertAlmostEqual(arr["summary"]["power_transmitted_min_mw"], 1.3875524, places=6)
        self.assertAlmostEqual(arr["summary"]["trap_depth_min_mk"], 1.14618, delta=0.005)
