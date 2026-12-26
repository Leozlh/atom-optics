"""Neutral-atom quantum computing optical engineering domain layer.

Built on top of the Optiland sequential kernel (`optics_optiland.py`), this
module provides domain-specific analyses that general-purpose tools (including
stock Zemax OpticStudio) do not compute out of the box:

1. Multi-species optical dipole trap calculator (Rb-87, Cs-133, Sr-88, Yb-171)
   supporting elliptical high-NA vectorial focal spots (w_x, w_y).
2. 2D Tweezer Array Evaluator: site-by-site trap depth, trap frequencies,
   Strehl, vectorial ellipticity, distortion-induced position error (dx, dy),
   array uniformity (PV% / RMS%), and AOD/SLM pre-distortion calibration table.
3. Multi-Wavelength Co-Registration Analyzer: axial chromatic focal shift and
   edge-of-FOV lateral color offset across trap / imaging / Raman / Rydberg beams.
4. Zemax Black-Box Commercial Objective Zernike Importer: converts Zemax-exported
   Fringe/Noll Zernike wavefront tables into an Abbe-sine + ZernikePhase surrogate
   for Mac-native simulation without needing encrypted .ZBB files.
5. AOD Scan Pivot & Vacuum-Window Ghost Hazard Auditor.
"""
from __future__ import annotations

import copy
from concurrent.futures import ProcessPoolExecutor
from decimal import Decimal, InvalidOperation
from functools import partial
import json
import math
import multiprocessing
import os
from pathlib import Path
from typing import Any

import numpy as np

import optics_design as od
import optics_optiland as oo
from optics_trap import ATOM_SPECIES as ATOM_SPECIES, calc_dipole_trap

# ---- 2. 2D Tweezer Array Evaluation ----

def parse_sites_matrix(sites_text: str) -> list[list[str]]:
    """Parse `@sites` row string (e.g. 'o.o./.oo.') into a 2D character grid."""
    rows = [r.strip().lower() for r in sites_text.strip().split("/")]
    if not rows or not rows[0]:
        raise ValueError("位点矩阵为空")
    cols = len(rows[0])
    if any(len(r) != cols for r in rows):
        raise ValueError("位点矩阵每行长度必须一致")
    if any(c not in "o.*-" for row in rows for c in row):
        raise ValueError("位点仅支持 o . * - 四种标记")
    return [list(r) for r in rows]


def _field_extent_deg(design: dict[str, Any]) -> float:
    """Use the same 2D field table and radial normalization as the design engine."""
    if not design.get("fields") and not design.get("fieldsDeg"):
        return 0.5
    return max(math.hypot(f["x"], f["y"]) for f in od.resolve_fields(design))


def evaluate_tweezer_array(
    design: dict[str, Any],
    *,
    nx: int = 5,
    ny: int = 5,
    span_um: float | None = None,
    max_field_deg: float | None = None,
    species: str = "Rb87",
    power_mw: float | None = None,
    vectorial: bool = True,
    polarization: str = "H",
    psf_rays: int = 64,
    psf_grid: int = 128,
    sites_matrix: str | None = None,
    edge_image: bool = False,
    agf_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Evaluate an entire 2D optical tweezer array across the optical field of view.

    Uses Optiland to trace every site (or active occupied sites from `sites_matrix`),
    extracts real vs ideal chief-ray landing coordinates (distortion error), OPD RMS,
    Strehl, and high-NA vectorial focal spot waists (w_x, w_y), then computes
    site-resolved dipole trap depth, trap frequencies, array uniformity, and an
    AOD/SLM pre-distortion calibration lookup table.
    """
    oo.require_optiland()
    if sites_matrix is not None:
        grid = parse_sites_matrix(sites_matrix)
        ny = len(grid)
        nx = len(grid[0])
    else:
        grid = [["o"] * nx for _ in range(ny)]

    if min(nx, ny) < 1 or (span_um is not None and (not math.isfinite(span_um) or span_um <= 0)):
        raise ValueError("光镊行列数和跨度须为正")
    if all(ch == "-" for row in grid for ch in row):
        raise ValueError("至少需要一个有效光镊")
    p_mw = float(power_mw if power_mw is not None else design.get("powerMw", 1.5))
    if not math.isfinite(p_mw) or p_mw <= 0:
        raise ValueError("单阱入射功率必须为有限正数")
    pol_use = polarization if vectorial else None

    # First build a baseline optic to determine EFL and field scaling
    use_gauss = str(design.get("apodization") or "gaussian") == "gaussian"
    base_lens, base_meta = oo.build_optic(
        design, polarization=pol_use, apodize_gaussian=use_gauss, agf_dirs=agf_dirs
    )
    efl_mm = float(np.asarray(base_lens.paraxial.f2()).item())
    abs_efl_mm = max(1e-3, abs(efl_mm))
    w1_um = base_meta["waves_um"][0]
    w1_nm = w1_um * 1e3

    # Determine half-field angle corresponding to the array corner/edge
    if span_um is not None:
        half_span_mm = (float(span_um) * 1e-3) / 2.0
        half_deg_x = math.degrees(math.atan(half_span_mm / abs_efl_mm))
        half_y = half_span_mm * ((ny-1)/(nx-1)) if nx > 1 else half_span_mm
        half_deg_y = math.degrees(math.atan(half_y / abs_efl_mm))
    else:
        f_edge = float(max_field_deg) if max_field_deg is not None else (_field_extent_deg(design) or 0.5)
        if not math.isfinite(f_edge) or not 0 < f_edge < 90:
            raise ValueError("阵列半视场角须在 0° 与 90° 之间")
        half_deg_x = f_edge
        half_deg_y = f_edge

    # Generate normalized field coordinates for every site in the 2D array
    def angle_grid(half_angle, count):
        if count == 1:
            return [0.0]
        # A uniformly spaced target in the image plane follows f*tan(theta).
        t = math.tan(math.radians(half_angle))
        return np.degrees(np.arctan(np.linspace(-t, t, count))).tolist()

    xs_deg = angle_grid(half_deg_x, nx)
    ys_deg = angle_grid(half_deg_y, ny)

    # Build the multi-field Optiland optic with exact 2D site field coordinates
    site_coords: list[tuple[int, int, float, float, str]] = []
    for iy, fy in enumerate(ys_deg):
        for ix, fx in enumerate(xs_deg):
            ch = grid[iy][ix]
            if ch != "-":  # '-' means no trap in @sites notation
                site_coords.append((ix, iy, float(fx), float(fy), ch))

    fields_xy = [(fx, fy) for _, _, fx, fy, _ in site_coords]
    lens, meta = oo.build_optic(
        design,
        polarization=pol_use,
        apodize_gaussian=use_gauss,
        agf_dirs=agf_dirs,
        fields_xy=fields_xy,
    )

    sd = oo.ol_analysis.SpotDiagram(lens, fields="all", wavelengths=[w1_um], num_rings=5)
    rms_mat = sd.rms_spot_radius()
    wf = oo.ol_wf.Wavefront(lens, fields="all", wavelengths=[w1_um], num_rays=10, remove_tilt=True)

    norm_fields = lens.fields.get_field_coords()
    if len(norm_fields) != len(site_coords):
        raise ValueError("视场与位点数不匹配，无法定位光镊")
    # Evaluate signed fields independently: decenter, tilt and phase masks
    # need not preserve quadrant symmetry.

    # Determine image sign (inverting vs erect) using a small test chief ray
    sign_x = 1.0
    sign_y = 1.0
    for (ix, iy, fx, fy, _), (hx, hy) in zip(site_coords, norm_fields):
        if abs(fx) > 1e-6:
            c_test = lens.trace_generic(Hx=hx, Hy=hy, Px=0.0, Py=0.0, wavelength=w1_um)
            sign_x = 1.0 if float(np.asarray(c_test.x).item()) * fx >= 0 else -1.0
            break
    for (ix, iy, fx, fy, _), (hx, hy) in zip(site_coords, norm_fields):
        if abs(fy) > 1e-6:
            c_test = lens.trace_generic(Hx=hx, Hy=hy, Px=0.0, Py=0.0, wavelength=w1_um)
            sign_y = 1.0 if float(np.asarray(c_test.y).item()) * fy >= 0 else -1.0
            break

    pupil_power = p_mw * meta["pupil"]["clip_transmission"]
    edge_index = max(range(len(site_coords)), key=lambda i: math.hypot(*fields_xy[i]))
    edge_psf = None
    sites_out: list[dict[str, Any]] = []
    cal_table: list[dict[str, Any]] = []

    for fi, ((ix, iy, fx_deg, fy_deg, state), (hx, hy)) in enumerate(zip(site_coords, norm_fields)):
        rms_um = float(np.asarray(rms_mat[fi][0]).item()) * 1e3
        wd = wf.get_data((hx, hy), w1_um)
        opd_arr = np.asarray(wd.opd, dtype=float)
        inten = np.asarray(wd.intensity, dtype=float)
        ok = np.isfinite(opd_arr) & (inten > 0)
        if np.any(ok):
            wi = inten[ok]
            mu = float(np.sum(wi * opd_arr[ok]) / np.sum(wi))
            opd_rms = float(math.sqrt(np.sum(wi * (opd_arr[ok] - mu) ** 2) / np.sum(wi)))
        else:
            opd_rms = float("nan")

        chief = lens.trace_generic(Hx=hx, Hy=hy, Px=0.0, Py=0.0, wavelength=w1_um)
        rx_um = float(np.asarray(chief.x).item()) * 1e3
        ry_um = float(np.asarray(chief.y).item()) * 1e3
        ix_um = sign_x * abs_efl_mm * math.tan(math.radians(fx_deg)) * 1e3
        iy_um = sign_y * abs_efl_mm * math.tan(math.radians(fy_deg)) * 1e3
        err_x_um = rx_um - ix_um
        err_y_um = ry_um - iy_um
        err_r_um = math.hypot(err_x_um, err_y_um)

        p_met = oo.sample_psf(lens, (hx, hy), w1_um, vectorial=vectorial, rays=psf_rays, grid=psf_grid,
                              image=edge_image and fi == edge_index)
        p_trans = oo.scale_psf_power(p_met, pupil_power, meta["transmission"])
        if edge_image and fi == edge_index and math.hypot(fx_deg, fy_deg) > 0:
            edge_psf = dict(p_met, radius_um=math.hypot(ix_um, iy_um), ix=ix, iy=iy)
        trap = calc_dipole_trap(
            species,
            w1_nm,
            p_trans,
            p_met["waist_x_um"],
            p_met["waist_y_um"],
            peak_i_mw_um2=p_met["peak_i_mw_um2"],
        )

        if not trap["valid"]:
            raise ValueError(trap.get("reason", "功率或束腰无效，无法估算阱深"))
        # Pre-distortion angular correction for AOD/SLM calibration
        corr_fx_deg = fx_deg - sign_x * math.degrees(err_x_um * 1e-3 / abs_efl_mm)
        corr_fy_deg = fy_deg - sign_y * math.degrees(err_y_um * 1e-3 / abs_efl_mm)

        sites_out.append({
            "ix": ix,
            "iy": iy,
            "state": state,
            "field_deg": (fx_deg, fy_deg),
            "ideal_um": (ix_um, iy_um),
            "real_um": (rx_um, ry_um),
            "pos_error_um": (err_x_um, err_y_um),
            "pos_error_r_um": err_r_um,
            "rms_um": rms_um,
            "opd_rms_waves": opd_rms,
            "strehl": p_met["strehl"],
            "strehl_modulus": p_met["strehl_modulus"],
            "power_transmitted_mw": p_trans,
            "aperture_transmission": p_met["aperture_transmission"],
            "peak_i_mw_um2": p_met["peak_i_mw_um2"],
            "peak_i_per_trans_um2": p_met["peak_i_per_trans_um2"],
            "converged": p_met["converged"],
            "sampling": p_met["sampling"],
            "waist_x_um": p_met["waist_x_um"],
            "waist_y_um": p_met["waist_y_um"],
            "ellipticity": p_met["ellipticity"],
            "u_mk": trap.get("u_mk", 0.0),
            "fr_khz": trap.get("fr_khz", 0.0),
            "fz_khz": trap.get("fz_khz", 0.0),
            "gamma_sc_s": trap.get("gamma_sc_s", 0.0),
        })
        cal_table.append({
            "ix": ix,
            "iy": iy,
            "target_um": [round(ix_um, 4), round(iy_um, 4)],
            "nominal_angle_deg": [round(fx_deg, 6), round(fy_deg, 6)],
            "predistorted_angle_deg": [round(corr_fx_deg, 6), round(corr_fy_deg, 6)],
            "error_um": [round(err_x_um, 4), round(err_y_um, 4)],
        })

    depths = np.array([s["u_mk"] for s in sites_out], dtype=float)
    strehls = np.array([s["strehl"] for s in sites_out], dtype=float)
    errs = np.array([s["pos_error_r_um"] for s in sites_out], dtype=float)
    ellips = np.array([s["ellipticity"] for s in sites_out], dtype=float)

    mean_u = float(np.mean(depths))
    pv_pct = float((np.max(depths) - np.min(depths)) / max(1e-9, abs(mean_u)) * 100.0)
    rms_pct = float(np.std(depths) / max(1e-9, abs(mean_u)) * 100.0)

    # Physical span on atom plane
    xs_ideal = [abs_efl_mm*math.tan(math.radians(a))*1e3 for a in xs_deg]
    ys_ideal = [abs_efl_mm*math.tan(math.radians(a))*1e3 for a in ys_deg]
    pitch_x_um = (max(xs_ideal) - min(xs_ideal)) / max(1, nx - 1) if nx > 1 else 0.0
    pitch_y_um = (max(ys_ideal) - min(ys_ideal)) / max(1, ny - 1) if ny > 1 else 0.0

    result = {
        "source_design": od.snapshot_design(design),
        "design_name": design.get("name", "TweezerArray"),
        "species": species,
        "alpha_au": trap["alpha_au"],
        "alpha_reference": trap["alpha_reference"],
        "alpha_model": trap["alpha_model"],
        "scattering_model": trap["scattering_model"],
        "wave_nm": w1_nm,
        "power_mw_per_trap": p_mw,
        "power_mw_per_trap_pupil": pupil_power,
        "coating_transmission": meta["transmission"]["primary_t"],
        "pupil": meta["pupil"],
        "intensity_model": "parseval",
        "strehl_reference": p_met["strehl_reference"],
        "psf_mode": "vectorial" if vectorial else "scalar",
        "polarization": pol_use or "unpolarized",
        "grid_shape": (nx, ny),
        "n_sites": len(sites_out),
        "pitch_um": (float(pitch_x_um), float(pitch_y_um)),
        "span_um": (float(max(xs_ideal) - min(xs_ideal)), float(max(ys_ideal) - min(ys_ideal))),
        "summary": {
            "power_transmitted_min_mw": min(s["power_transmitted_mw"] for s in sites_out),
            "power_transmitted_max_mw": max(s["power_transmitted_mw"] for s in sites_out),
            "unconverged_sites": sum(not s["converged"] for s in sites_out),
            "trap_depth_mean_mk": mean_u,
            "trap_depth_min_mk": float(np.min(depths)),
            "trap_depth_max_mk": float(np.max(depths)),
            "trap_depth_pv_pct": pv_pct,
            "trap_depth_rms_pct": rms_pct,
            "strehl_min": float(np.min(strehls)),
            "strehl_mean": float(np.mean(strehls)),
            "diffraction_limited_pct": float(np.mean(strehls >= 0.80) * 100.0) if all(s["converged"] for s in sites_out) else None,
            "max_position_error_um": float(np.max(errs)),
            "max_ellipticity": float(np.max(ellips)),
        },
        "sites": sites_out,
        "edge_psf": edge_psf,
        "calibration_table": cal_table,
    }
    result["source_settings"] = _array_settings(result, meta["primary_indices"])
    return result


def _array_settings(array, indices):
    """Freeze the inputs that are not determined by the lens prescription."""
    keys = ("species", "wave_nm", "power_mw_per_trap", "power_mw_per_trap_pupil", "pupil",
            "coating_transmission", "psf_mode", "polarization", "strehl_reference", "intensity_model")
    return {
        **{key: copy.deepcopy(array[key]) for key in keys},
        "sites": [[s["ix"], s["iy"], *s["field_deg"], s["strehl"], s["u_mk"]] for s in array["sites"]],
        "primary_indices": indices,
        "optiland_version": oo.optiland_version(),
    }


# ---- 3. Multi-Wavelength Co-Registration Analyzer ----

def evaluate_multiwavelength_registration(
    design: dict[str, Any],
    channels: dict[str, float] | None = None,
    *,
    ref_channel: str | None = None,
    max_field_deg: float | None = None,
    agf_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Compute axial focal shift and edge-of-FOV lateral color co-registration.

    Evaluates whether addressing (Raman/Rydberg) or fluorescence imaging beams
    stay aligned to optical tweezers across the full atomic array FOV.
    """
    oo.require_optiland()
    if channels is None:
        waves = od.resolve_wavelengths(design)
        w1, w2 = waves["primary_nm"], waves["secondary_nm"]
        channels = {"trap": w1}
        if w2:
            channels["imaging"] = w2
        if abs(w1 - 795.0) > 1.0 and abs(w2 - 795.0) > 1.0:
            channels["raman"] = 795.0

    if not channels:
        raise ValueError("至少需要一个波长通道")

    if ref_channel is not None and ref_channel not in channels:
        raise ValueError("参考通道不在给定的波长通道中")
    if any(not math.isfinite(float(w)) or float(w) <= 0 for w in channels.values()):
        raise ValueError("套准波长须为有限正数")
    ref_name = ref_channel if ref_channel is not None else next(iter(channels))
    ref_wave_nm = float(channels[ref_name])
    f_edge = float(max_field_deg) if max_field_deg is not None else _field_extent_deg(design)
    if not math.isfinite(f_edge) or not 0 <= f_edge < 90:
        raise ValueError("套准半视场角须在 [0°, 90°) 内")

    # Override the modern tables as well as the legacy aliases. Otherwise the
    # selected reference and the reported y-edge can differ from the traced ones.
    d_eval = dict(design, wave=ref_wave_nm, wave2=0.0, wavelengths=[])
    extra_waves = [float(w) for k, w in channels.items() if k != ref_name]

    lens, meta = oo.build_optic(
        d_eval,
        fields_xy=[(0.0, 0.0), (0.0, f_edge)] if f_edge else [(0.0, 0.0)],
        apodize_gaussian=None,
        extra_waves_nm=extra_waves,
        agf_dirs=agf_dirs,
    )
    field_coords = lens.fields.get_field_coords()
    hx, hy = field_coords[-1]

    def _paraxial_bf_mm(w_um: float) -> float:
        y, u = lens.paraxial.trace_generic(y=meta["epd_mm"] / 2.0, u=0.0, z=-10.0, wavelength=w_um)
        y_img = float(np.asarray(y[-1]).item())
        u_img = float(np.asarray(u[-1]).item())
        return -y_img / u_img if abs(u_img) > 1e-12 else 0.0

    ref_um = ref_wave_nm * 1e-3
    ref_bf = _paraxial_bf_mm(ref_um)
    ref_chief = lens.trace_generic(Hx=hx, Hy=hy, Px=0.0, Py=0.0, wavelength=ref_um)
    ref_y_mm = float(np.asarray(ref_chief.y).item())

    # Estimate diffraction-limited waist of reference trap for engineering pass/fail grading
    fno = abs(float(np.asarray(lens.paraxial.FNO()).item()))
    ref_waist_um = max(0.3, 0.82 * ref_um * 2.0 * fno)

    results: dict[str, dict[str, Any]] = {}
    for ch_name, w_nm in channels.items():
        w_um = float(w_nm) * 1e-3
        axial_um = (_paraxial_bf_mm(w_um) - ref_bf) * 1e3
        c_ray = lens.trace_generic(Hx=hx, Hy=hy, Px=0.0, Py=0.0, wavelength=w_um)
        lat_um = (float(np.asarray(c_ray.y).item()) - ref_y_mm) * 1e3

        sd = oo.ol_analysis.SpotDiagram(lens, fields="all", wavelengths=[w_um], num_rings=5)
        rms_m = sd.rms_spot_radius()
        rms_axis_um = float(np.asarray(rms_m[0][0]).item()) * 1e3
        rms_edge_um = float(np.asarray(rms_m[-1][0]).item()) * 1e3

        ratio_lat = abs(lat_um) / ref_waist_um
        if ch_name == ref_name:
            status = "REF"
        elif ratio_lat <= 0.25 and abs(axial_um) <= 3.0 * ref_waist_um:
            status = "PASS"
        elif ratio_lat <= 0.50:
            status = "WARN"
        else:
            status = "FAIL"

        results[ch_name] = {
            "wave_nm": float(w_nm),
            "axial_shift_um": float(axial_um),
            "lateral_offset_edge_um": float(lat_um),
            "lateral_offset_in_waists": float(ratio_lat),
            "rms_axis_um": rms_axis_um,
            "rms_edge_um": rms_edge_um,
            "status": status,
        }

    return {
        "design_name": design.get("name", "MultiWave"),
        "ref_channel": ref_name,
        "ref_wave_nm": ref_wave_nm,
        "ref_waist_est_um": float(ref_waist_um),
        "max_field_deg": f_edge,
        "channels": results,
    }


# ---- 4. Zemax Black-Box Objective Zernike Importer ----

def import_zemax_objective_zernike(spec_or_path: dict[str, Any] | str | Path) -> dict[str, Any]:
    """Convert a Zemax-exported commercial objective Zernike wavefront table
    into a drop-in `OBJECTIVE` component dict compatible with `optics_optiland`.

    Expected JSON schema:
    {
      "model": "SpecialOptics-54-17-20",
      "f_mm": 20.0,
      "na": 0.55,
      "norm_radius_mm": 11.0,
      "ref_wave_nm": 813.0,
      "convention": "fringe",        # "fringe" (Zemax Zernike Fringe) or "noll"
      "window_mm": 4.0,
      "zernike_waves": {"4": 0.01, "9": -0.025, ...}
    }
    """
    if isinstance(spec_or_path, (str, Path)):
        spec = json.loads(Path(spec_or_path).read_text(encoding="utf-8"))
    else:
        spec = dict(spec_or_path)

    for req in ("f_mm", "na", "zernike_waves"):
        if req not in spec:
            raise ValueError(f"Zemax 物镜波前文件缺少必需字段: {req}")

    f_mm = float(spec["f_mm"])
    na = float(spec["na"])
    ca = float(spec.get("norm_radius_mm", f_mm * na))
    conv = str(spec.get("convention", "fringe")).lower()
    if conv not in ("fringe", "noll"):
        raise ValueError("convention 必须为 'fringe' 或 'noll'")

    ref_nm = float(spec.get("ref_wave_nm", 813.0))
    if not all(math.isfinite(x) and x > 0 for x in (f_mm, ca, ref_nm, na)) or na > 1:
        raise ValueError("物镜焦距、半径、参考波长及空气中 NA 无效")
    coeffs = {str(k): float(v) for k, v in spec["zernike_waves"].items()}
    oo.normalize_zernikes(coeffs, conv)
    return {
        "id": str(spec.get("id", "OL")),
        "kind": "OBJECTIVE",
        "label": str(spec.get("model", "Commercial BlackBox Objective")),
        "f": f_mm,
        "na": na,
        "ca": ca,
        # Window thickness for which the commercial objective is designed/compensated
        "compThickness": float(spec.get("window_mm", 4.0)),
        "compGlass": str(spec.get("window_glass", "F_SILICA")),
        "zernikeCoeffs": coeffs,
        "convention": conv,
        "normRadius": ca,
        "refWaveNm": ref_nm,
        "d": float(spec.get("wd_mm", max(4.0, f_mm * 0.5))),
        "sourceNote": f"Zemax Black-Box Zernike ({conv}) surrogate",
    }


def apply_blackbox_objective(
    design: dict[str, Any],
    spec_or_path: dict[str, Any] | str | Path,
    *,
    objective_id: str = "OL",
) -> dict[str, Any]:
    """Replace an ideal objective in `design` with a Zemax-exported Zernike surrogate."""
    out = copy.deepcopy(design)
    comp_new = import_zemax_objective_zernike(spec_or_path)
    replaced = False
    for idx, c in enumerate(out.get("components", [])):
        if c.get("id") == objective_id and c.get("kind") in ("OBJECTIVE", "REAL_OBJECTIVE"):
            comp_new["id"] = c.get("id", objective_id)
            if "d" in c:
                comp_new["d"] = c["d"]
            out["components"][idx] = comp_new
            replaced = True
            break
    if not replaced:
        raise ValueError(f"设计中未找到待替换物镜 ({objective_id})")
    return out


# ---- 5. AOD Pivot Walk & Vacuum-Window Ghost Hazard Auditor ----

def check_aod_pivot_and_ghosts(
    design: dict[str, Any],
    *,
    objective_id: str = "OL",
    agf_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Check AOD chief-ray walk on objective pupil (vignetting/telecentricity) and ghost hazards."""
    oo.require_optiland()
    lens, meta = oo.build_optic(design, apodize_gaussian=True, agf_dirs=agf_dirs)
    w1_um = meta["waves_um"][0]

    # Trace edge chief ray and inspect intercept at objective surface
    obj_entries = [m for m in meta["surface_map"] if m["id"] == objective_id or m["id"].startswith(f"{objective_id}_")]
    chief_walk_mm = 0.0
    chief_angle_deg = 0.0
    if obj_entries:
        ol_idx = obj_entries[0]["ol_index"]
        # Trace edge field chief ray through full system and read recorded surface position
        lens.trace_generic(Hx=0.0, Hy=1.0, Px=0.0, Py=0.0, wavelength=w1_um)
        surf_obj = lens.surfaces[ol_idx]
        if hasattr(surf_obj, "y") and surf_obj.y is not None and len(np.atleast_1d(surf_obj.y)) > 0:
            chief_walk_mm = abs(float(np.asarray(surf_obj.y).ravel()[0]))

        # Image-space telecentricity (chief ray angle at image plane)
        img_chief = lens.trace_generic(Hx=0.0, Hy=1.0, Px=0.0, Py=0.0, wavelength=w1_um)
        m_img = float(np.asarray(img_chief.M).item())
        n_img = float(np.asarray(img_chief.N).item())
        chief_angle_deg = abs(math.degrees(math.atan2(m_img, max(1e-9, n_img))))

    # Ghost hazard audit via analyze_optiland
    res = oo.analyze_optiland(design, with_psf=False, with_ghosts=True, agf_dirs=agf_dirs)
    hazards = [g for g in (res["ghosts"] or []) if g["hazard"]]
    advice: list[str] = []
    if chief_walk_mm > 1.0:
        advice.append(f"满视场主光线在物镜入瞳处偏移 {chief_walk_mm:.2f} mm，建议微调 4f 间距使 AOD 与物镜后焦面严格共轭，降低边缘晕光。")
    if chief_angle_deg > 1.0:
        advice.append(f"像方主光线倾角 {chief_angle_deg:.2f}°（非远心），离焦时将引入阵列缩放误差。")
    if hazards:
        top = hazards[0]
        advice.append(
            f"检测到 {len(hazards)} 组近焦面鬼像（最近：表面 {top['surfaces']}，距原子面 {top['focus_shift_mm']:.2f} mm），建议给真空窗或分光片增加 0.5°–1° 倾角并核查 AR 镀膜。"
        )

    return {
        "objective_id": objective_id,
        "pupil_chief_walk_mm": float(chief_walk_mm),
        "image_chief_angle_deg": float(chief_angle_deg),
        "n_ghosts_total": len(res["ghosts"] or []),
        "n_ghost_hazards": len(hazards),
        "top_hazards": hazards[:5],
        "advice": advice,
    }


# ---- 6. General Multi-Wavelength Array Through-Focus Scan ----

MAX_FOCUS_PLANES = 201
MAX_FOCUS_WAVES = 8


def _parse_decimal(token: str, label: str) -> Decimal:
    try:
        val = Decimal(token.strip())
    except InvalidOperation as exc:
        raise ValueError(f"{label}数值无效：{token!r}") from exc
    if not val.is_finite() or not math.isfinite(float(val)):
        raise ValueError(f"{label}须为有限实数：{token!r}")
    return val


def parse_focus_offsets(spec: str) -> list[float]:
    """Parse CLI `--focus-scan` spec into sorted unique µm offsets (always including 0.0).

    Supports `start:stop:step` ranges, comma-separated lists, or mixed segments
    such as `-1.2:0.2:0.2,-0.872,-0.788,-0.735,-0.595`.
    """
    raw = str(spec or "").strip()
    if not raw:
        raise ValueError("焦面扫描参数不能为空，例如 -1.2:0.2:0.2 或 -1.0,-0.5,0,0.5")
    values: list[float] = [0.0]
    for part in raw.split(","):
        token = part.strip()
        if not token:
            raise ValueError(f"焦面扫描列表包含空项：{spec!r}")
        if ":" in token:
            pieces = token.split(":")
            if len(pieces) != 3:
                raise ValueError(f"焦面范围格式应为 start:stop:step：{token!r}")
            start, stop, step = (_parse_decimal(p, "焦面范围") for p in pieces)
            if step <= 0 or float(step) == 0:
                raise ValueError("焦面扫描步长须为正数")
            if start > stop:
                raise ValueError("焦面扫描范围起点不能大于终点")
            span_steps = (stop - start) / step
            if span_steps > MAX_FOCUS_PLANES + 2:
                raise ValueError(f"焦面采样点数超过上限 {MAX_FOCUS_PLANES}")
            # Count, don't repeatedly add: a tiny step next to a large
            # starting value can round back to that value indefinitely.
            for i in range(int(span_steps + Decimal("1e-9")) + 1):
                v = float(start + i * step)
                values.append(0.0 if abs(v) <= 1e-12 else v)
        else:
            v = float(_parse_decimal(token, "焦面偏移"))
            values.append(0.0 if abs(v) <= 1e-12 else v)

    offsets: list[float] = []
    for v in sorted(values):
        if offsets and abs(v - offsets[-1]) <= 1e-9:
            if v == 0.0:
                offsets[-1] = 0.0
            continue
        offsets.append(0.0 if v == 0.0 else v)
    if len(offsets) < 2:
        raise ValueError("焦面扫描至少需要 2 个不同焦面（自动包含 0 µm 原像面）")
    if len(offsets) > MAX_FOCUS_PLANES:
        raise ValueError(f"焦面采样点数 {len(offsets)} 超过上限 {MAX_FOCUS_PLANES}")
    return offsets


def parse_focus_waves(spec: str | None, design: dict[str, Any]) -> list[float]:
    """Resolve ordered unique wavelengths (nm) for focus scan, with primary wave first."""
    w_info = od.resolve_wavelengths(design)
    primary = float(w_info["primary_nm"])
    if not math.isfinite(primary) or not (150.0 <= primary <= 20000.0):
        raise ValueError("处方主波长无效")
    waves: list[float] = [primary]

    def _add(w: float) -> None:
        if not math.isfinite(w) or not (150.0 <= w <= 20000.0):
            raise ValueError(f"焦面扫描波长超出范围 (150–20000 nm)：{w}")
        if not any(abs(w - prev) <= 1e-6 for prev in waves):
            waves.append(float(w))

    if spec is None:
        for i, entry in enumerate(w_info["list"]):
            if i != w_info["primary_index"]:
                _add(float(entry["nm"]))
    else:
        raw = str(spec).strip()
        if not raw:
            raise ValueError("--focus-waves 不能为空")
        for part in raw.split(","):
            token = part.strip()
            if not token:
                raise ValueError(f"波长列表包含空项：{spec!r}")
            try:
                val = float(token)
            except ValueError as exc:
                raise ValueError(f"波长数值无效：{token!r}") from exc
            _add(val)

    if len(waves) > MAX_FOCUS_WAVES:
        raise ValueError(f"焦面扫描波长数 {len(waves)} 超过上限 {MAX_FOCUS_WAVES}")
    return waves


def _focus_plane(
    dz: float, *, design: dict[str, Any], waves: list[float], fields: list,
    pupil: dict[str, Any], polarization: str | None, species: str, power: float,
    nominal: tuple[list[float], list[float]], rays: int, grid: int, agf_dirs: list[str | Path] | None,
) -> dict[str, Any]:
    """Trace one independent plane. No Optiland object or PSF image crosses processes."""
    trial = copy.deepcopy(design)
    gap = trial["components"][-2]
    gap["d"] = round(float(gap.get("d", 0.0)) + dz / 1000.0, 12)
    trial.pop("wavelengths", None)
    # An implicit Zernike reference is the original primary, even on a colour scan.
    for component in trial["components"]:
        if component.get("zernikeCoeffs") or component.get("kind") == "ZERNIKE_PHASE":
            if "refWaveUm" not in component:
                component.setdefault("refWaveNm", waves[0])
    row: dict[str, Any] = {"dz_um": dz, "gap_mm": gap["d"], "strehl": [], "depths_mk": []}
    for wi, wave in enumerate(waves):
        if dz == 0.0 and wi == 0:
            row["strehl"].append(nominal[0])
            row["depths_mk"] = nominal[1]
            continue
        trial.update(wave=wave, wave2=0.0)
        lens, meta = oo.build_optic(
            trial, fields_xy=fields, polarization=polarization,
            apodize_gaussian=pupil.get("profile", "gaussian") == "gaussian", agf_dirs=agf_dirs,
        )
        coords = lens.fields.get_field_coords()
        if len(coords) != len(fields) or meta["pupil"] != pupil:
            raise ValueError("焦面扫描的入瞳或视场与原报告不一致")
        scores: list[float] = []
        for field in coords:
            spot = oo.sample_psf(lens, field, wave * 0.001, vectorial=polarization is not None, rays=rays, grid=grid)
            if not spot["converged"]:
                raise ValueError(f"焦面 {dz} µm、{wave:g} nm、{field} 未收敛")
            scores.append(spot["strehl"])
            if wi == 0:
                transmitted = oo.scale_psf_power(spot, power, meta["transmission"])
                trap = calc_dipole_trap(
                    species, wave, transmitted, spot["waist_x_um"], spot["waist_y_um"],
                    peak_i_mw_um2=spot["peak_i_mw_um2"],
                )
                if not trap["valid"]:
                    raise ValueError(trap.get("reason", "焦面阱深计算无效"))
                row["depths_mk"].append(trap["u_mk"])
        row["strehl"].append(scores)
    return row


def scan_array_focus(
    design: dict[str, Any],
    array: dict[str, Any],
    offsets_um: list[float] | tuple[float, ...],
    *,
    waves_nm: list[float] | None = None,
    psf_rays: int = 64,
    psf_grid: int = 128,
    agf_dirs: list[str | Path] | None = None,
    workers: int = 1,
) -> dict[str, Any]:
    """Compare an evaluated 2D array across axial image-plane offsets and wavelengths.

    Evaluates fixed input field angles (matching `array["sites"]`) at each axial
    offset `dz_um` and wavelength in `waves_nm` (with primary wavelength first).
    Reuses the nominal `dz_um == 0` primary-wavelength metrics from `array["sites"]`.
    Library callers run serially by default. Use workers=0 for automatic sizing
    or a positive worker limit in a script guarded by if __name__ == "__main__".
    """
    oo.require_optiland()
    if type(workers) is not int or workers < 0:
        raise ValueError("焦面扫描进程数须为非负整数")
    comps = design.get("components")
    if not isinstance(comps, list) or len(comps) < 2 or comps[-1].get("kind") != "IMAGE":
        raise ValueError("焦面扫描需要至少一个光学元件和末端像面")
    if not array.get("sites") or array["summary"]["unconverged_sites"]:
        raise ValueError("焦面扫描需要已收敛的 Optiland 阵列")

    vectorial = array.get("psf_mode", "vectorial") == "vectorial"
    expected_ref = "zero_opd_vector" if vectorial else "same_amplitude_scalar"
    if array.get("strehl_reference") != expected_ref:
        raise ValueError("焦面扫描的 Strehl 归一化参考与阵列模式不匹配")

    primary = float(array["wave_nm"])
    if not math.isclose(primary, od.resolve_wavelengths(design)["primary_nm"], rel_tol=0.0, abs_tol=1e-6):
        raise ValueError("焦面扫描处方与原阵列的主波长不一致")
    if array.get("source_design") != od.snapshot_design(design) or not array.get("source_settings"):
        raise ValueError("焦面扫描处方与原阵列不一致，请重新计算阵列")
    # Resolve glass data afresh, including AGF overrides that may have changed
    # without an edit to the prescription. Do not export local catalog paths.
    _, current_meta = oo.build_optic(design, agf_dirs=agf_dirs)
    if array["source_settings"] != _array_settings(array, current_meta["primary_indices"]):
        raise ValueError("焦面扫描处方或计算条件与原阵列不一致，请重新计算阵列")
    if waves_nm is None:
        waves = parse_focus_waves(None, design)
    else:
        if not waves_nm or len(waves_nm) > MAX_FOCUS_WAVES:
            raise ValueError(f"焦面扫描波长数须在 1–{MAX_FOCUS_WAVES} 之间")
        waves = []
        for w in waves_nm:
            wf = float(w)
            if not math.isfinite(wf) or not (150.0 <= wf <= 20000.0):
                raise ValueError(f"焦面扫描波长无效：{w}")
            if any(abs(wf - prev) <= 1e-6 for prev in waves):
                raise ValueError(f"焦面扫描波长重复：{w}")
            waves.append(wf)
        if not math.isclose(waves[0], primary, rel_tol=0.0, abs_tol=1e-6):
            raise ValueError("焦面扫描首个波长须与阵列主波长一致")

    clean_offsets: list[float] = []
    for dz in offsets_um:
        val = float(dz)
        if not math.isfinite(val):
            raise ValueError(f"焦面偏移须为有限实数：{dz}")
        clean_offsets.append(0.0 if val == 0.0 else val)
    clean_offsets = sorted(clean_offsets)
    if not clean_offsets or len(clean_offsets) > MAX_FOCUS_PLANES:
        raise ValueError(f"焦面数量须在 1–{MAX_FOCUS_PLANES} 之间")
    if any(abs(b - a) <= 1e-9 for a, b in zip(clean_offsets, clean_offsets[1:])):
        raise ValueError("焦面扫描存在重复偏移量")

    base_gap = float(comps[-2].get("d", 0.0))
    if not math.isfinite(base_gap):
        raise ValueError("原像距须为有限数")
    for dz in clean_offsets:
        if round(base_gap + dz / 1000.0, 12) < 0:
            raise ValueError(f"候选像距不能为负（Δz = {dz} µm）")

    sites = array["sites"]
    trace = partial(
        _focus_plane, design=design, waves=waves, fields=[s["field_deg"] for s in sites],
        pupil=array["pupil"], polarization=array["polarization"] if vectorial else None,
        species=array["species"], power=float(array["power_mw_per_trap_pupil"]),
        nominal=([s["strehl"] for s in sites], [s["u_mk"] for s in sites]),
        rays=psf_rays, grid=psf_grid, agf_dirs=agf_dirs,
    )
    if workers == 0:
        # Importing Optiland in spawned processes costs more than a short scan.
        samples = len(sites) * (len(clean_offsets) * len(waves) - int(0.0 in clean_offsets))
        workers = 4 if samples >= (96 if vectorial else 384) else 1
    cores = getattr(os, "process_cpu_count", os.cpu_count)() or 1
    workers = min(workers, len(clean_offsets), cores)
    if os.name == "nt":
        workers = min(workers, 61)  # Windows ProcessPoolExecutor limit
    if workers == 1:
        series = list(map(trace, clean_offsets))
    else:
        # map preserves plane order. A failed or unconverged plane fails the
        # whole scan, just as on the serial path.
        with ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context("spawn")) as pool:
            series = list(pool.map(trace, clean_offsets))

    return {
        "waves_nm": waves,
        "planes": series,
        "source_design": od.snapshot_design(design),
    }


def _weakest_site_label(scores: list[float], sites: list[dict[str, Any]], grid_shape: tuple[int, int] | list[int]) -> str:
    nx, ny = int(grid_shape[0]), int(grid_shape[1])
    low = min(scores)
    group = [s for s, val in zip(sites, scores, strict=True) if val - low <= 1e-8]
    if nx >= 2 and ny >= 2 and len(group) == 4 and all(
        s["ix"] in (0, nx - 1) and s["iy"] in (0, ny - 1) for s in group
    ):
        return "四角"
    if nx % 2 == 1 and ny % 2 == 1 and len(group) == 1 and group[0]["ix"] == nx // 2 and group[0]["iy"] == ny // 2:
        return "中心"
    if len(group) == 1:
        return f"第 {group[0]['iy'] + 1} 行第 {group[0]['ix'] + 1} 列"
    return f"{len(group)} 个并列位点"


def _wave_label(w: float) -> str:
    return f"{float(w):g}"


def format_focus_scan_csv(array: dict[str, Any]) -> str:
    """Format `array['focus_scan']` as CSV aligned with the browser export schema."""
    scan = array.get("focus_scan")
    if not scan or not scan.get("planes"):
        raise ValueError("阵列结果中缺少焦面扫描数据")
    waves = scan["waves_nm"]
    w0 = _wave_label(waves[0])
    n_sites = int(array["n_sites"])
    model = array.get("psf_mode", "vectorial")
    multi_label = {2: "双色最低 Strehl", 3: "三色最低 Strehl"}.get(len(waves), f"{len(waves)} 色最低 Strehl")

    header = ["model", "delta_z_um", "gap_mm"]
    if len(waves) > 1:
        header.append(multi_label)
    header.append(f"{w0} nm 最低 Strehl")
    for w in waves[1:]:
        header.append(f"{_wave_label(w)} nm 最低 Strehl")
    header.extend([
        f"{w0} nm 最低阱深 (mK)",
        "阱深 RMS (%)",
        f"{w0} nm 达标数 / {n_sites}",
        f"weakest_{w0}",
        "limiting_nm",
        "status",
    ])
    lines = [",".join(header)]
    for p in scan["planes"]:
        minima = [min(vals) for vals in p["strehl"]]
        common = min(minima)
        limiting = "/".join(_wave_label(w) for w, m in zip(waves, minima, strict=True) if m - common <= 1e-8)
        depths = p["depths_mk"]
        mean_u = sum(depths) / len(depths)
        unif = 100.0 * math.sqrt(sum((v - mean_u) ** 2 for v in depths) / len(depths)) / mean_u
        passing = sum(1 for v in p["strehl"][0] if v >= 0.8)
        weak = _weakest_site_label(p["strehl"][0], array["sites"], array["grid_shape"])
        row = [model, f"{p['dz_um']:g}", f"{p['gap_mm']:.12g}"]
        if len(waves) > 1:
            row.append(f"{common:.12g}")
        row.extend(f"{m:.12g}" for m in minima)
        row.extend([
            f"{min(depths):.12g}",
            f"{unif:.12g}",
            str(passing),
            weak,
            limiting,
            "ok",
        ])
        lines.append(",".join(row))
    return "\r\n".join(lines) + "\r\n"


def _calibration_pair(values: Any, index: int) -> tuple[float, float]:
    if not isinstance(values, (tuple, list)) or len(values) != 2 or not all(
        isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in values
    ):
        raise ValueError(f"位点 {index} 的理想或实际坐标无效，无法计算预补偿")
    return float(values[0]), float(values[1])


def build_slm_aod_calibration(array: dict[str, Any]) -> dict[str, Any]:
    """Compute SLM/AOD pre-distortion offsets and power equalization weights from an array evaluation."""
    sites = array.get("sites")
    if not isinstance(sites, list) or not sites:
        raise ValueError("阵列结果中缺少位点数据")
    valid = [s for s in sites if s.get("converged", True) and math.isfinite(float(s.get("u_mk", math.nan))) and float(s["u_mk"]) > 0]
    if not valid:
        raise ValueError("阵列中没有已收敛且阱深为正的位点")
    min_u = min(float(s["u_mk"]) for s in valid)
    max_u = max(float(s["u_mk"]) for s in valid)
    inv_sum = sum(min_u / float(s["u_mk"]) for s in valid)
    target_u = min_u * (len(valid) / inv_sum)
    rows: list[dict[str, Any]] = []
    for idx, s in enumerate(sites, 1):
        ix = int(s.get("ix", idx - 1))
        iy = int(s.get("iy", 0))
        ideal = s.get("ideal_um", [s.get("x_ideal_um"), s.get("y_ideal_um")])
        actual = s.get("real_um", s.get("actual_um", [s.get("x_actual_um"), s.get("y_actual_um")]))
        xi, yi = _calibration_pair(ideal, idx)
        xa, ya = _calibration_pair(actual, idx)
        dx, dy = xi - xa, yi - ya
        u = float(s.get("u_mk", math.nan))
        ok = s.get("converged", True) and math.isfinite(u) and u > 0
        pw = (target_u / u) if ok else None
        rows.append({
            "index": idx,
            "ix": ix,
            "iy": iy,
            "field_x_deg": float((s.get("field_deg") or [0.0, 0.0])[0]),
            "field_y_deg": float((s.get("field_deg") or [0.0, 0.0])[1]),
            "x_ideal_um": xi,
            "y_ideal_um": yi,
            "x_actual_um": xa,
            "y_actual_um": ya,
            "dx_precomp_um": dx,
            "dy_precomp_um": dy,
            "dist_err_um": math.hypot(dx, dy),
            "strehl": float(s.get("strehl", math.nan)),
            "u_mk": u,
            "power_weight": pw,
            "aod_amp_scale": math.sqrt(pw) if pw is not None else None,
        })
    overhead = (sum(max_u / float(s["u_mk"]) for s in valid) / len(valid) - 1.0) * 100.0
    return {
        "species": array.get("species", "Rb87"),
        "wave_nm": float(array.get("wave_nm", 813.0)),
        "n_sites": len(rows),
        "target_u_mk": target_u,
        "min_u_mk": min_u,
        "max_u_mk": max_u,
        "max_dist_um": max(r["dist_err_um"] for r in rows),
        "equalize_to_max_overhead_pct": overhead,
        "rows": rows,
    }


def format_slm_aod_calibration_csv(cal: dict[str, Any]) -> str:
    """Format SLM/AOD pre-distortion & equalization calibration as CSV."""
    head = [
        "site_index", "ix", "iy", "field_x_deg", "field_y_deg",
        "x_ideal_um", "y_ideal_um", "x_actual_um", "y_actual_um",
        "slm_precomp_dx_um", "slm_precomp_dy_um", "distortion_err_um",
        "strehl", "raw_u_mk", "equalized_power_weight", "aod_rf_amp_scale",
    ]
    lines = [",".join(head)]
    for r in cal["rows"]:
        lines.append(",".join([
            str(r["index"]), str(r["ix"]), str(r["iy"]),
            f"{r['field_x_deg']:.6f}", f"{r['field_y_deg']:.6f}",
            f"{r['x_ideal_um']:.4f}", f"{r['y_ideal_um']:.4f}",
            f"{r['x_actual_um']:.4f}", f"{r['y_actual_um']:.4f}",
            f"{r['dx_precomp_um']:.4f}", f"{r['dy_precomp_um']:.4f}",
            f"{r['dist_err_um']:.4f}",
            f"{r['strehl']:.5f}" if math.isfinite(r["strehl"]) else "",
            f"{r['u_mk']:.5f}" if math.isfinite(r["u_mk"]) else "",
            f"{r['power_weight']:.6f}" if r["power_weight"] is not None else "",
            f"{r['aod_amp_scale']:.6f}" if r["aod_amp_scale"] is not None else "",
        ]))
    return "\r\n".join(lines) + "\r\n"
