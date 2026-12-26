import importlib.util
import math
import unittest

import numpy as np

import optics_design as od
from zemax_reference import reference_checks


class ReferenceSphereTests(unittest.TestCase):
    def test_oblique_ray_intersection(self):
        # Propagate from a known point on the 10 mm sphere to the image plane.
        s = od.expand_surfaces(dict(components=[dict(kind="STOP", d=10), dict(kind="IMAGE")]))
        chief = dict(x=[0.], y=[0.], opl=[10.])
        travel = 8 / math.sqrt(1 - 0.4**2)
        ray = dict(x=np.array([6 - 0.4*travel]), y=np.zeros(1), L=np.array([-0.4]),
                   M=np.zeros(1), n_image=1., opl=np.array([travel + 0.0002]),
                   clipped=np.array([False]))
        self.assertAlmostEqual(od.wavefront_opd(s, 800, ray, chief)[0], 0.25, places=10)
        ray["x"][0] = 20
        with self.assertRaises(ValueError):
            od.wavefront_opd(s, 800, ray, chief)

    def test_plane_parallel_plate_pupil(self):
        s = od.expand_surfaces(dict(components=[
            dict(kind="STOP", d=3), dict(kind="WINDOW", t=4, g="N-BK7", d=5),
            dict(kind="IMAGE")]))
        expected = 8 + 4/od.refractive_index("N-BK7", 813)
        self.assertAlmostEqual(od.pupil_reference(s, 813, dict(x=[0], y=[0])), expected)

    def test_partial_data_is_not_full_verification(self):
        local = {"builtin": dict(efl_mm=20.), "optiland": dict(efl_mm=21.)}
        self.assertEqual(reference_checks({}, local)["efl_mm"]["status"], "unverified")
        report = reference_checks({"efl_mm": 20.}, local)
        self.assertEqual(report["efl_mm"]["status"], "fail")
        self.assertEqual(report["rms_axis_um"], dict(status="unverified"))
        self.assertEqual(report["wavefront"], dict(status="unverified"))
        for bad in [True, None, math.nan, math.inf, 0]:
            with self.assertRaises(ValueError):
                reference_checks({"efl_mm": bad}, local)

    @unittest.skipUnless(importlib.util.find_spec("optics_optiland") and
                         importlib.util.find_spec("optiland"), "Optional Optiland adapter")
    def test_high_na_polychromatic_wavefront(self):
        import optics_optiland as oo
        from benchmarks.zemax.run_benchmark import build_benchmark_cases

        design = build_benchmark_cases()["04_open_na047_atom_obj"]
        for wave in (813, 780):
            trial = dict(design, wave=wave, wave2=0, wavelengths=[{"nm": wave, "weight": 1.0, "primary": True}])
            bi = od.analyze(trial, with_pop=False)
            ol = oo.analyze_optiland(trial, with_psf=False)
            self.assertAlmostEqual(bi["efl_mm"], ol["paraxial"]["efl_mm"], places=6)
            # Compare equal-weight centroid RMS on identical rays. SpotDiagram's
            # default six rings differ from the built-in 61-point pupil.
            optic, _ = oo.build_optic(trial, apodize_gaussian=False)
            ray = optic.trace_generic(Hx=0., Hy=0., Px=od._PUPIL_U, Py=od._PUPIL_V, wavelength=wave*1e-3)
            valid = ray.i > 0
            np.testing.assert_array_equal(valid, ~bi["fields"][0]["clipped"])
            rms_um = 1e3 * np.sqrt(np.var(ray.x[valid]) + np.var(ray.y[valid]))
            self.assertLess(abs(bi["fields"][0]["rms_um"] - rms_um), 0.001)
