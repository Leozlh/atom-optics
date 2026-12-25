"""Regression tests for the neutral-atom optical domain layer (optics_neutral_atom.py)."""
import copy
import json
import unittest
from pathlib import Path

import optics_design as od
import optics_neutral_atom as na
import optics_optiland as oo


class NeutralAtomPhysicsTests(unittest.TestCase):
    def test_calibration_requires_complete_coordinates(self):
        site = {"ideal_um": [1, 2], "real_um": [1.25, 1.5], "actual_um": [1, 2], "u_mk": 1}
        row = na.build_slm_aod_calibration({"sites": [site]})["rows"][0]
        self.assertEqual((row["dx_precomp_um"], row["dy_precomp_um"]), (-0.25, 0.5))
        for value in (None, [1], [1, None], [1, float("nan")], [True, 2]):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "坐标"):
                na.build_slm_aod_calibration({"sites": [dict(site, real_um=value)]})
        for key in ("ideal_um", "real_um"):
            with self.assertRaisesRegex(ValueError, "坐标"):
                na.build_slm_aod_calibration({"sites": [{key: [1, 2], "u_mk": 1}]})

    def test_multi_species_dipole_trap_and_rb87_parity(self):
        t_na = na.calc_dipole_trap("Rb87", 813.0, 1.5, 0.90, 0.90, 1.0)
        t_bi = od.calc_rb87_trap(813.0, 1.5, 0.90, 1.0)
        self.assertTrue(t_na["valid"])
        self.assertAlmostEqual(t_na["u_mk"], t_bi["u_mk"], delta=0.01)
        self.assertAlmostEqual(t_na["fr_khz"], t_bi["fr_khz"], delta=0.2)
        self.assertAlmostEqual(t_na["gamma_sc_s"], t_bi["gamma_sc"], delta=0.5)

        # Elliptical high-NA focal spot yields distinct fx vs fy trap frequencies
        t_ell = na.calc_dipole_trap("Rb87", 813.0, 1.5, 0.95, 0.85, 0.95)
        self.assertGreater(t_ell["fy_khz"], t_ell["fx_khz"])
        self.assertAlmostEqual(t_ell["ellipticity"], 0.95 / 0.85, places=6)

        for sp, wl in (("Cs133", 1064.0), ("Sr88", 813.4), ("Yb171", 759.0)):
            res = na.calc_dipole_trap(sp, wl, 2.0, 0.85)
            self.assertTrue(res["valid"] and res["is_red_detuned"])
            self.assertGreater(res["u_mk"], 0.01)
            self.assertGreater(res["fr_khz"], 5.0)
            self.assertGreater(res["gamma_sc_s"], 0.0)


@unittest.skipUnless(oo.OPTILAND_AVAILABLE, "Optiland not installed in this Python environment")
class NeutralAtomOptilandDomainTests(unittest.TestCase):
    def test_vectorial_unpolarized_is_incoherent_and_survives_refocus(self):
        design = json.loads((Path(od.__file__).parent / "examples/open_objective_na047.optics.json").read_text())
        arr = na.evaluate_tweezer_array(design, nx=1, ny=1, polarization="unpolarized")
        site = arr["sites"][0]
        self.assertEqual((arr["psf_mode"], arr["polarization"]), ("vectorial", "unpolarized"))
        self.assertAlmostEqual(site["waist_x_um"], site["waist_y_um"], places=10)
        # On axis the H and V peaks coincide, so equal-weight *intensities* add.
        spots = [oo.analyze_optiland(design, polarization=pol, vectorial=True, psf_rays=64, psf_grid=128)["psf"]
                 for pol in ("H", "V", "unpolarized")]
        self.assertGreater(spots[0]["waist_x_um"], site["waist_x_um"])
        self.assertLess(spots[1]["waist_x_um"], site["waist_x_um"])
        self.assertAlmostEqual(spots[2]["peak_i_mw_um2"], sum(s["peak_i_mw_um2"] for s in spots[:2]) / 2, places=9)
        self.assertAlmostEqual(spots[2]["strehl"], site["strehl"], places=10)
        scan = na.scan_array_focus(design, arr, [0, -.2], waves_nm=[813])
        self.assertLess(scan["planes"][0]["strehl"][0][0], site["strehl"])

    def test_registration_uses_actual_primary_and_requested_y_edge(self):
        design = json.loads((Path(od.__file__).parent / "examples/open_objective_na047.optics.json").read_text())
        design.update(wavelengths=[{"nm": 795}, {"nm": 852, "primary": True}],
                      fields=[{"x": 0, "y": 0}, {"x": -.3, "y": -.4}])
        original = copy.deepcopy(design)
        reg = na.evaluate_multiwavelength_registration(design)
        self.assertEqual(reg["ref_wave_nm"], 852)
        self.assertEqual(reg["channels"]["imaging"]["wave_nm"], 795)
        self.assertAlmostEqual(reg["max_field_deg"], .5)
        for angle in (0., .1, .3):
            actual = na.evaluate_multiwavelength_registration(design, max_field_deg=angle)
            # Independently trace the equivalent two-field legacy prescription.
            legacy = dict(design, fields=[], fieldsDeg=[0., angle] if angle else [0.],
                          wavelengths=[], wave=852, wave2=795)
            expected = oo.analyze_optiland(legacy, with_psf=False)["chromatic"]
            self.assertAlmostEqual(actual["channels"]["imaging"]["lateral_offset_edge_um"],
                                   expected["lateral_color_um"], places=9)
            self.assertAlmostEqual(actual["channels"]["imaging"]["axial_shift_um"],
                                   expected["axial_shift_um"], places=9)
        arr = na.evaluate_tweezer_array(design, nx=1, ny=2, vectorial=False)
        self.assertEqual(arr["polarization"], "unpolarized")
        self.assertAlmostEqual(arr["sites"][0]["field_deg"][1], -.5)
        self.assertEqual(design, original)

    def test_2d_tweezer_array_evaluation_and_sites_matrix(self):
        real_path = Path(od.__file__).parent / "examples" / "open_objective_na047.optics.json"
        design = json.loads(real_path.read_text(encoding="utf-8"))
        arr = na.evaluate_tweezer_array(
            design,
            sites_matrix="o.o/.o./o-o",
            span_um=200.0,
            species="Rb87",
            power_mw=1.5,
            vectorial=True,
            polarization="H",
            psf_rays=48,
            psf_grid=96,
        )
        # '-' site excluded -> 8 active traps out of 3x3
        self.assertEqual(arr["n_sites"], 8)
        self.assertEqual(len(arr["calibration_table"]), 8)
        cal = na.build_slm_aod_calibration(arr)
        self.assertEqual(cal["n_sites"], 8)
        self.assertGreater(cal["max_dist_um"], 0)
        for site, row in zip(arr["sites"], cal["rows"], strict=True):
            self.assertAlmostEqual(row["dist_err_um"], site["pos_error_r_um"], places=12)
        self.assertGreater(arr["summary"]["trap_depth_mean_mk"], 0.5)
        self.assertGreater(arr["summary"]["diffraction_limited_pct"], 80.0)
        self.assertGreater(arr["summary"]["max_ellipticity"], 1.02)

    def test_multiwavelength_registration(self):
        real_path = Path(od.__file__).parent / "examples" / "open_objective_na047.optics.json"
        design = json.loads(real_path.read_text(encoding="utf-8"))
        mw = na.evaluate_multiwavelength_registration(
            design, {"trap": 813.0, "read": 780.0, "raman": 795.0}
        )
        self.assertEqual(mw["channels"]["trap"]["status"], "REF")
        self.assertEqual(mw["channels"]["read"]["status"], "PASS")
        self.assertLess(abs(mw["channels"]["read"]["lateral_offset_edge_um"]), 0.25)

    def test_zemax_blackbox_zernike_template_import(self):
        tpl = Path(od.__file__).parent / "examples" / "zemax_blackbox_objective_template.json"
        preset = copy.deepcopy(od.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"])
        d_bb = na.apply_blackbox_objective(preset, tpl)
        res = oo.analyze_optiland(d_bb, with_psf=True, psf_rays=48, psf_grid=96)
        self.assertGreater(res["strehl_eff"], 0.90)
        self.assertLess(res["fields"][0]["rms_um"], 1.0)

    def test_aod_pivot_and_ghost_audit(self):
        aod = copy.deepcopy(od.PRESETS["2D AOD 重排 4f 远心扫描"])
        audit = na.check_aod_pivot_and_ghosts(aod)
        self.assertGreater(audit["n_ghosts_total"], 0)
        self.assertGreaterEqual(audit["pupil_chief_walk_mm"], 0.0)


if __name__ == "__main__":
    unittest.main()
