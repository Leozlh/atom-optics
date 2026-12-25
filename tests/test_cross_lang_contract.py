"""Cross-language JS <-> Python numerical contract test suite.

Ensures editor/design.js + editor/glass.js and optics_design.py + optics_glass.py
never drift on dispersion, paraxial pupils, 3D ray tracing, vignetting,
Zemax merit metrics, and coating transmission budgets.
"""
from __future__ import annotations

import json
import subprocess
import unittest
from pathlib import Path

import optics_aberration as oa
import optics_design as od

ROOT = Path(__file__).resolve().parent.parent


class CrossLanguageContractTests(unittest.TestCase):
    def test_all_browser_quick_merit_rows_match_python(self):
        design = dict(od.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"],
                      wavelengths=[{"nm": 852}, {"nm": 813, "primary": True}, {"nm": 780}],
                      fields=[{"y": 0, "vcx": 0.12}, {"x": -0.25123, "y": 0.34826, "vdy": 0.05},
                              {"x": 0.25123, "y": -0.34826, "vcx": 0.2}, {"y": -0.4}])
        script = """
        const D = require("./editor/design.js"), M = require("./editor/merit.js");
        const d = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
        const ctx = M.context(d,D.analyze(d)), cfg = M.defaults(ctx,"quick");
        cfg.rows = Object.entries(ctx.available).flatMap(([key,op]) =>
          (op.field ? [...ctx.fields, "worst"] : [null]).map(field =>
            ({key,field,weight:1,target:0,relation:"eq",hard:false})));
        console.log(JSON.stringify({cfg, values:M.current(ctx,cfg).items.map(item=>item.value)}));
        """
        js = json.loads(subprocess.check_output(["node", "-e", script], cwd=ROOT, input=json.dumps(design), text=True))
        design["meritEditor"] = js["cfg"]
        rows = js["cfg"]["rows"]
        self.assertEqual(len({r["key"] for r in rows}), 18)
        ops = oa.operands_from_merit_editor(design)
        values = oa.evaluate_mfe(design, ops)
        for row, py, expected in zip(rows, values, js["values"], strict=True):
            with self.subTest(key=row["key"], field=row["field"]):
                self.assertAlmostEqual(py, expected, delta=1e-8)

    def test_js_python_parity_on_full_feature_prescription(self):
        agf_text = "\n".join([
            "NM N-LASF9 2 850322 1.850250 32.170000 0.0 0 1 1",
            "CD 2.00029547 0.0121426017 0.298926886 0.0538736236 1.80691843 156.530829",
            "NM SCHOTT_K7 1 511604 1.511120 60.410000 0.0 0 1 1",
            "CD 2.2564148 -0.0091889964 0.0098878379 0.00018159506 0.0000046284593 0.0000001763596",
        ])
        parsed_py = od.parse_agf(agf_text, "CONTRACT.AGF")
        design = {
            "name": "CrossLang_Contract_P18",
            "wave": 813.0,
            "wave2": 480.0,
            "wavelengths": [
                {"nm": 852.0, "weight": 0.8, "primary": False},
                {"nm": 813.0, "weight": 1.0, "primary": True},
                {"nm": 480.0, "weight": 0.5, "primary": False},
            ],
            "apertureType": "epd",
            "epdMm": 12.0,
            "apodization": "gaussian",
            "w0": 4.8,
            "powerMw": 1.8,
            "fields": [
                {"x": 0.0, "y": 0.0, "weight": 1.0, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0},
                {"x": 0.2, "y": 0.3, "weight": 0.7, "vdx": 0.01, "vdy": -0.02, "vcx": 0.05, "vcy": 0.08},
            ],
            "customGlasses": parsed_py["glasses"],
            "coating": "AR-B",
            "components": [
                {"id": "S1", "kind": "SURFACE", "surfType": "STANDARD", "R": 32.0, "d": 5.5, "glass": "SCHOTT_K7", "ca": 9.0},
                {"id": "S2", "kind": "SURFACE", "surfType": "STANDARD", "R": -28.0, "d": 3.0, "glass": "N-LASF9", "ca": 9.0},
                {"id": "S3", "kind": "SURFACE", "surfType": "EVENASPH", "R": -85.0, "d": 4.5, "glass": "AIR", "ca": 9.0, "conic": -0.45, "asphere": [-1.2e-7, 2.5e-10]},
                {"id": "STO", "kind": "STOP", "d": 12.0, "ca": 7.5, "isStop": True},
                {"id": "W1", "kind": "SURFACE", "surfType": "STANDARD", "R": 0.0, "d": 4.0, "glass": "F_SILICA", "ca": 7.5},
                {"id": "W2", "kind": "SURFACE", "surfType": "STANDARD", "R": 0.0, "d": 35.0, "glass": "AIR", "ca": 7.5, "varD": True},
                {"id": "IMA", "kind": "IMAGE", "d": 0.0, "ca": 8.0},
            ],
        }
        py_res = od.analyze(design, with_pop=False, with_poly=True)

        js_script = """
        const D = require('./editor/design.js');
        const {agfText, design} = JSON.parse(require('fs').readFileSync(0, 'utf8'));
        const parsed = D.parseAgf(agfText, 'CONTRACT.AGF');
        const a = D.analyze(design);
        const aBare = D.analyze({...design, coating: 'UNCOATED'});
        console.log(JSON.stringify({
          n_nlasf9_813: D.refractiveIndex('N-LASF9', 813, parsed.glasses),
          n_k7_480: D.refractiveIndex('SCHOTT_K7', 480, parsed.glasses),
          efl: a.eflMm, bfl: a.bflMm, z_ep: a.aperture.zEp,
          axcl: a.paraxialAxclUm, lacl: a.laclUm, tele: a.telecentricDeg,
          poly_rms: a.polyRmsUm, poly_opd: a.polyOpdRms,
          min_air: a.minAirMm, min_gc: a.minGlassCenterMm, min_ge: a.minGlassEdgeMm,
          fields: a.fields.map(f => ({rms: f.rmsUm, opd: f.opdRms, strehl: f.strehl})),
          trans: a.transmission.byWave.map(w => w.totalT),
          eff_pow: a.transmission.effectivePowerMw,
          bare_t: aBare.transmission.primaryT,
        }));
        """
        proc = subprocess.run(
            ["node", "-e", js_script],
            cwd=ROOT,
            input=json.dumps({"agfText": agf_text, "design": design}),
            capture_output=True,
            text=True,
            check=True,
        )
        js_res = json.loads(proc.stdout)

        # 1. Exact dispersion parity
        self.assertAlmostEqual(js_res["n_nlasf9_813"], od.refractive_index("N-LASF9", 813.0, parsed_py["glasses"]), delta=1e-14)
        self.assertAlmostEqual(js_res["n_k7_480"], od.refractive_index("SCHOTT_K7", 480.0, parsed_py["glasses"]), delta=1e-14)
        # 2. Paraxial, chromatic, polychromatic & geometry parity
        self.assertAlmostEqual(js_res["efl"], py_res["efl_mm"], delta=1e-11)
        self.assertAlmostEqual(js_res["bfl"], py_res["bfl_mm"], delta=1e-11)
        self.assertAlmostEqual(js_res["z_ep"], py_res["aperture"]["z_ep"], delta=1e-11)
        self.assertAlmostEqual(js_res["axcl"], py_res["paraxial_axcl_um"], delta=1e-8)
        self.assertAlmostEqual(js_res["lacl"], py_res["lacl_um"], delta=1e-8)
        self.assertAlmostEqual(js_res["tele"], py_res["telecentric_deg"], delta=1e-10)
        self.assertAlmostEqual(js_res["poly_rms"], py_res["poly_rms_um"], delta=1e-8)
        self.assertAlmostEqual(js_res["poly_opd"], py_res["poly_opd_rms"], delta=1e-9)
        self.assertAlmostEqual(js_res["min_air"], py_res["min_air_mm"], delta=1e-12)
        self.assertAlmostEqual(js_res["min_gc"], py_res["min_glass_center_mm"], delta=1e-12)
        self.assertAlmostEqual(js_res["min_ge"], py_res["min_glass_edge_mm"], delta=1e-12)
        # 3. Multi-field raytrace & OPD parity (with 2D diagonal field + vignetting)
        for jf, pf in zip(js_res["fields"], py_res["fields"], strict=True):
            self.assertAlmostEqual(jf["rms"], pf["rms_um"], delta=1e-9)
            self.assertAlmostEqual(jf["opd"], pf["opd_rms"], delta=1e-10)
            self.assertAlmostEqual(jf["strehl"], pf["strehl"], delta=1e-10)
        # 4. Coating transmission budget parity across all 3 wavelengths + uncoated mode
        for jt, pw in zip(js_res["trans"], py_res["transmission"]["by_wave"], strict=True):
            self.assertAlmostEqual(jt, pw["total_t"], delta=1e-14)
        self.assertAlmostEqual(js_res["eff_pow"], py_res["transmission"]["effective_power_mw"], delta=1e-14)
        py_bare = od.analyze({**design, "coating": "UNCOATED"}, with_pop=False)
        self.assertAlmostEqual(js_res["bare_t"], py_bare["transmission"]["primary_t"], delta=1e-14)

    def test_multi_species_dipole_trap_parity(self):
        import optics_trap as ot

        cases = [
            ("Rb87", 813.0, 1.5, 0.92, 0.88, 0.94),
            ("Cs133", 935.0, 2.0, 1.05, 1.05, 0.91),
            ("Sr88", 813.4, 3.0, 0.85, 0.90, 0.96),
            ("Yb171", 532.0, 4.0, 0.72, 0.72, 0.93),
        ]
        js_script = """
const D = require("./editor/design.js");
const cases = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const out = cases.map(([sp, w, p, wx, wy, s]) => D.calcDipoleTrap(sp, w, p, wx, wy, s));
console.log(JSON.stringify(out));
"""
        proc = subprocess.run(
            ["node", "-e", js_script],
            cwd=ROOT,
            input=json.dumps(cases),
            capture_output=True,
            text=True,
            check=True,
        )
        js_outs = json.loads(proc.stdout)
        for (sp, w, p, wx, wy, s), j in zip(cases, js_outs, strict=True):
            py = ot.calc_dipole_trap(sp, w, p, wx, wy, s)
            self.assertTrue(py["valid"] and j["valid"])
            self.assertAlmostEqual(j["alphaAu"], py["alpha_au"], delta=1e-11)
            self.assertAlmostEqual(j["uMk"], py["u_mk"], delta=1e-11)
            self.assertAlmostEqual(j["uMhz"], py["u_mhz"], delta=1e-11)
            self.assertAlmostEqual(j["frKhz"], py["fr_khz"], delta=1e-11)
            self.assertAlmostEqual(j["fzKhz"], py["fz_khz"], delta=1e-11)
            self.assertAlmostEqual(j["gammaSc"], py["gamma_sc_s"], delta=1e-11)
            self.assertAlmostEqual(j["tRecoilUk"], py["t_recoil_uk"], delta=1e-11)
            self.assertAlmostEqual(j["heatingUkS"], py["heating_uk_s"], delta=1e-11)
            self.assertAlmostEqual(j["etaR"], py["eta_r"], delta=1e-12)
            self.assertAlmostEqual(j["etaZ"], py["eta_z"], delta=1e-12)
            self.assertGreater(py["heating_uk_s"], 0.0)
            self.assertGreater(py["eta_r"], 0.0)

    def test_slm_aod_calibration_parity(self):
        import optics_neutral_atom as na

        mock_array = {
            "species": "Cs133",
            "wave_nm": 935.0,
            "sites": [
                {"ix": 0, "iy": 0, "field_deg": [0.0, 0.0], "ideal_um": [0.0, 0.0], "real_um": [0.0, 0.0], "strehl": 0.97, "u_mk": 2.0, "converged": True},
                {"ix": 0, "iy": 1, "field_deg": [0.0, 0.25], "ideal_um": [0.0, 100.0], "real_um": [0.05, 99.98], "strehl": 0.89, "u_mk": 1.7, "converged": True},
                {"ix": 1, "iy": 0, "field_deg": [0.25, 0.0], "ideal_um": [100.0, 0.0], "actual_um": [100.38, 0.04], "strehl": 0.88, "u_mk": 1.6, "converged": True},
                {"ix": 1, "iy": 1, "field_deg": [0.25, 0.25], "ideal_um": [100.0, 100.0], "actual_um": [100.52, 100.49], "strehl": 0.84, "u_mk": 1.5, "converged": True},
            ],
        }
        py_cal = na.build_slm_aod_calibration(mock_array)
        js_script = """
const D = require("./editor/design.js");
const arr = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const cal = D.buildSlmAodCalibration(arr);
console.log(JSON.stringify({ cal, csv: D.slmAodCalibrationCsv(cal) }));
"""
        proc = subprocess.run(
            ["node", "-e", js_script],
            cwd=ROOT,
            input=json.dumps(mock_array),
            capture_output=True,
            text=True,
            check=True,
        )
        js_out = json.loads(proc.stdout)
        self.assertAlmostEqual(js_out["cal"]["targetUMk"], py_cal["target_u_mk"], delta=1e-12)
        self.assertAlmostEqual(js_out["cal"]["equalizeToMaxOverheadPct"], py_cal["equalize_to_max_overhead_pct"], delta=1e-12)
        self.assertEqual(js_out["csv"], na.format_slm_aod_calibration_csv(py_cal))

    def test_evenasph_zmx_and_three_engine_ray_parity(self):
        import tempfile
        import numpy as np
        import optics_optiland as oo

        asph_design = {
            "name": "EVENASPH Contract Singlet",
            "wave": 813,
            "w0": 4.0,
            "epdMm": 10.0,
            "apertureType": "epd",
            "apodization": "uniform",
            "fieldsDeg": [0.0, 2.0],
            "components": [
                {"id": "STO", "kind": "STOP", "d": 0.0, "ca": 6.0},
                {
                    "id": "S1", "kind": "SURFACE", "surfType": "EVENASPH",
                    "R": 15.2, "d": 4.0, "glass": "N-BK7", "ca": 7.0,
                    "conic": -0.62, "asphere": [-1.8e-6, 4.2e-9, -1.5e-12],
                },
                {
                    "id": "S2", "kind": "SURFACE", "surfType": "STANDARD",
                    "R": -85.0, "d": 22.8, "glass": "AIR", "ca": 7.0,
                    "conic": 0.0, "asphere": [],
                },
                {"id": "IMG", "kind": "IMAGE", "d": 0.0, "ca": 5.0},
            ],
        }
        with tempfile.TemporaryDirectory() as td:
            zmx_path = Path(td) / "asph.zmx"
            od.write_zmx(asph_design, zmx_path, include_project=False)
            zmx_text = zmx_path.read_text(encoding="utf-8")
            for parm in ("PARM 2", "PARM 3", "PARM 4"):
                self.assertIn(parm, zmx_text)
            rt_design = od.read_zmx(zmx_path)

        surfs = od.expand_surfaces(asph_design)
        rt_surfs = od.expand_surfaces(rt_design)
        r_py = od.trace_rays_3d(surfs, 813.0, np.array([0.0]), np.array([5.0]), np.array([0.0]), np.array([0.0]), np.array([1.0]))
        r_rt = od.trace_rays_3d(rt_surfs, 813.0, np.array([0.0]), np.array([5.0]), np.array([0.0]), np.array([0.0]), np.array([1.0]))
        js_script = """
const D = require("./editor/design.js");
const d = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const zmx = D.toZmx(d, { includeProject: false });
const rt = D.fromZmx(zmx, "RT");
const r1 = D.traceRay3D(D.expandSurfaces(d), 813.0, 0, 5.0, 0, 0, 1);
const r2 = D.traceRay3D(D.expandSurfaces(rt), 813.0, 0, 5.0, 0, 0, 1);
console.log(JSON.stringify({ y1: r1.y, y2: r2.y, hasParm: /PARM 2/.test(zmx) && /PARM 3/.test(zmx) && /PARM 4/.test(zmx) }));
"""
        proc = subprocess.run(
            ["node", "-e", js_script],
            cwd=ROOT,
            input=json.dumps(asph_design),
            capture_output=True,
            text=True,
            check=True,
        )
        js_out = json.loads(proc.stdout)
        self.assertTrue(js_out["hasParm"])
        self.assertAlmostEqual(js_out["y1"], float(r_py["y"][0]), delta=1e-12)
        self.assertAlmostEqual(js_out["y2"], float(r_py["y"][0]), delta=1e-12)
        self.assertAlmostEqual(float(r_rt["y"][0]), float(r_py["y"][0]), delta=1e-12)
        if oo.OPTILAND_AVAILABLE:
            optic = oo.build_optic(asph_design)[0]
            rays_ol = optic.trace_generic(Hx=0.0, Hy=0.0, Px=0.0, Py=1.0, wavelength=0.813)
            self.assertAlmostEqual(float(rays_ol.y[0]), float(r_py["y"][0]), delta=1e-12)


if __name__ == "__main__":
    unittest.main()
