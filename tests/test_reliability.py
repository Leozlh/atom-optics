"""Regression cases for the public high-NA lens, power normalization and metrology."""
import copy
import json
import math
from pathlib import Path

import numpy as np
import pytest

import optics_design as od
import optics_neutral_atom as na
import optics_optiland as oo
import optics_tolerance as ot


@pytest.fixture
def lens():
    return json.loads((Path(od.__file__).parent / "examples/open_objective_na047.optics.json").read_text())


def test_compensation_preserves_nominal_and_respects_travel(lens):
    rows = ot.default_tde(lens)
    assert [row["op"] for row in rows if row["id"] == "OL"] == ["TTHI", "TEDY", "TETX"]
    off = [dict(row, enabled=False) for row in rows]
    nominal = od.analyze(lens, with_pop=False)["fields"][0]["strehl"]
    mc = ot.run_monte_carlo(lens, off, n_trials=4)
    assert mc["yield_s80_pct"] == 100
    assert mc["comp_stats"][0]["max_mm"] == 0
    assert np.all(mc["strehls"] == nominal)
    assert ot.run_sensitivity(lens, off)["rows"] == []
    assert ot.run_inverse_sensitivity(lens, off) == []
    quick = od.tolerance_monte_carlo(lens, 2, d_tol_mm=0, decenter_mm=0, tilt_deg=0, win_tol_mm=0)
    np.testing.assert_allclose(quick["strehls"], nominal, atol=1e-12)
    raw = ot.run_monte_carlo(lens, rows, compensators=[], n_trials=8)
    focused = ot.run_monte_carlo(lens, rows, n_trials=8)
    assert np.all(focused["opd_vals"] <= raw["opd_vals"] + 1e-12)
    gap = lens["components"][-2]
    gap["d"] += .004
    start = gap["d"]
    cp = dict(ot.default_compensators(lens)[0], min_delta=-.0005, max_delta=.0005)
    _, travel = ot.apply_compensators(lens, [cp], fast=True)
    assert travel[0] == pytest.approx(-.0005)
    assert gap["d"] == pytest.approx(start + travel[0])


@pytest.mark.parametrize("species, nm, alpha", [
    ("Rb87", 1064, 687), ("Cs133", 1064, 1162), ("Sr88", 813.4, 286), ("Yb171", 759.37, 186),
])
def test_polarizability_and_elastic_photon_flux(species, nm, alpha):
    trap = na.calc_dipole_trap(species, nm, 1., .85, peak_i_mw_um2=1.)
    assert trap["alpha_au"] == alpha
    assert trap["alpha_reference"]["waveNm"] == nm
    k = 2*math.pi/(nm * 1e-9)
    volume = alpha * (5.29177210903e-11)**3
    cross_section = (8*math.pi/3) * k**4 * volume**2
    flux = 1e9 / (1.054571817e-34 * 299792458 * k)
    assert trap["gamma_sc_s"] == pytest.approx(cross_section * flux, rel=1e-8)
    assert not na.calc_dipole_trap(species, 0., 1., .85)["valid"]


requires_ol = pytest.mark.skipif(not oo.OPTILAND_AVAILABLE, reason="requires Optiland")


@requires_ol
def test_real_objective_internal_stop(lens):
    d = od.snapshot_design(lens)
    d["components"][0]["isStop"] = False
    d["components"][1]["surfaces"][4]["isStop"] = True
    d["apertureType"] = "float_stop"
    optic, meta = oo.build_optic(d)
    assert [i for i in range(len(optic.surfaces)) if optic.surfaces[i].is_stop] == [6]
    assert meta["epd_mm"] == pytest.approx(33.607782125)
    assert meta["epd_mm"] == pytest.approx(od.analyze(d, with_pop=False)["aperture"]["epd_mm"])


@requires_ol
def test_power_budget_scales_spots_array_and_scan(lens):
    def calc(d):
        return na.evaluate_tweezer_array(d, nx=1, ny=1)

    original = calc(lens)
    bare = calc(dict(lens, coating="UNCOATED"))
    ratio = bare["coating_transmission"] / original["coating_transmission"]
    assert ratio < .7
    first = original["sites"][0]
    for key in ("power_transmitted_mw", "peak_i_mw_um2", "u_mk", "gamma_sc_s"):
        assert bare["sites"][0][key]/first[key] == pytest.approx(ratio)
    lens["components"][-2]["ca"] = 1.
    small = calc(lens)
    spot = small["sites"][0]
    assert spot["converged"]
    # Independent 257 x 257 ray trace at the original Gaussian input pupil.
    grid = np.linspace(-1, 1, 257)
    u, v = np.meshgrid(grid, grid)
    inside = u**2 + v**2 <= 1
    x, y = u[inside]*12.5, v[inside]*12.5
    z = np.zeros_like(x)
    traced = od.trace_rays_3d(od.expand_surfaces(lens), 813, x, y, z, z, z+1)
    expected = np.average(~traced["clipped"], weights=np.exp(-2*(x*x+y*y)/100))
    assert expected == pytest.approx(.17106, abs=.0001)
    assert spot["aperture_transmission"] == pytest.approx(expected, abs=.002)
    assert spot["waist_x_um"] > 3 * first["waist_x_um"]
    assert spot["u_mk"] < first["u_mk"] * .02
    scan = na.scan_array_focus(lens, small, [0, .1], waves_nm=[813])
    moved = copy.deepcopy(lens)
    moved["components"][-2]["d"] += .0001
    assert scan["planes"][1]["depths_mk"][0] == pytest.approx(calc(moved)["sites"][0]["u_mk"])


@requires_ol
def test_reject_stale_nominal_plane(lens):
    arr = na.evaluate_tweezer_array(lens, nx=1, ny=1)
    for param in ("d", "ca"):
        changed = copy.deepcopy(lens)
        changed["components"][-2][param] += .004
        with pytest.raises(ValueError, match="重新计算阵列"):
            na.scan_array_focus(changed, arr, [0, .1])
    for wrong in (dict(arr, species="Cs133"), dict(arr, polarization="V"), dict(arr, source_design=None)):
        with pytest.raises(ValueError, match="重新计算阵列"):
            na.scan_array_focus(lens, wrong, [0])
    stale = copy.deepcopy(arr)
    stale["sites"][0]["u_mk"] *= 2
    with pytest.raises(ValueError, match="重新计算阵列"):
        na.scan_array_focus(lens, stale, [0])
    restored = json.loads(json.dumps(arr))
    assert na.scan_array_focus(lens, restored, [0], waves_nm=[813])["planes"][0]["strehl"][0] == [arr["sites"][0]["strehl"]]


@requires_ol
def test_fringe_secondary_coma_derivatives_reference_wave_and_errors(lens):
    spec = dict(f_mm=20, na=.5, ref_wave_nm=780, zernike_waves={"14": .04, "15": -.08})
    d = na.apply_blackbox_objective(lens, spec)
    obj = oo._expand_for_optiland(d)[0][1]
    assert obj["refWaveUm"] == pytest.approx(.780)
    prof = oo.ZernikePhaseProfile(obj["zernikeCoeffs"], obj["zernikeNormRadius"], obj["refWaveUm"], "fringe")
    assert set(prof.noll_coeffs) == {16, 17}
    from unittest.mock import patch
    with patch.object(oo, "ZernikePhaseProfile", wraps=oo.ZernikePhaseProfile) as compile_profile:
        oo.build_optic(d)
    assert compile_profile.call_args.kwargs["ref_wave_um"] == pytest.approx(.780)
    x, y, h = np.array([2.]), np.array([-3.]), 1e-5
    def phase(x, y):
        return prof.get_phase(x, y, .813)
    expected = 2*math.pi*(780/813)*(.04*.2+.08*.3)*(10*.13**2-12*.13+3)
    np.testing.assert_allclose(phase(x, y), expected)
    gx, gy, _ = prof.get_gradient(x, y, .813)
    np.testing.assert_allclose(gx, (phase(x+h, y)-phase(x-h, y))/(2*h), atol=1e-9)
    np.testing.assert_allclose(gy, (phase(x, y+h)-phase(x, y-h))/(2*h), atol=1e-9)
    for conv, key in (("fringe", 17), ("noll", 18)):
        with pytest.raises(ValueError, match="Zernike"):
            oo.ZernikePhaseProfile({key: 1e-6}, 10, convention=conv)
    for change in (dict(ref_wave_nm=0), dict(norm_radius_mm=-1), dict(zernike_waves={"4": math.nan})):
        with pytest.raises(ValueError):
            na.import_zemax_objective_zernike(dict(spec, **change))

def test_scalar_power_and_psf_scale_with_clipping(lens):
    import subprocess

    base = od.analyze(lens)
    nominal = od.analyze(lens, with_pop=False)
    assert nominal["rb87_effective"]["u_mk"] == pytest.approx(base["rb87_effective"]["u_mk"], rel=.02)
    lens["components"][-2]["ca"] = 1
    clipped = od.analyze(lens)
    assert clipped["pop"]["waist_pop_um"] / base["pop"]["waist_pop_um"] == pytest.approx(3.5, rel=.15)
    assert clipped["pop"]["aperture_transmission"] == pytest.approx(.171, abs=.01)
    assert clipped["rb87_effective"]["u_mk"] < base["rb87_effective"]["u_mk"]*.02
    code = """
const D = require("./editor/design.js");
const lens = JSON.parse(require("node:fs").readFileSync(0));
const a = D.analyze(lens), p = D.computePSF(lens, a);
console.log(JSON.stringify([p.waistUm, p.apertureTransmission, p.powerTransmittedMw,
                            p.atomTrap.uMk, a.transmission.powerTransmittedMw]));
"""
    js = json.loads(subprocess.check_output(["node", "-e", code], input=json.dumps(lens),
                                            cwd=Path(od.__file__).parent, text=True))
    quick = od.analyze(lens, with_pop=False)
    assert js == pytest.approx([clipped["w_eff_um"], clipped["pop"]["aperture_transmission"],
                                clipped["transmission"]["power_transmitted_mw"], clipped["rb87_effective"]["u_mk"],
                                quick["transmission"]["power_transmitted_mw"]], abs=1e-7)
