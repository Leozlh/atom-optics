"""Approximate scalar dipole-trap conversion for single spots and arrays."""
from __future__ import annotations

import math
from typing import Any

from optics_glass import ATOM_DATA

# Input linewidths are Gamma/(2*pi) in Hz. Use angular frequency internally.
ATOM_SPECIES = {
    name: {
        "label": data["label"], "mass_kg": data["massU"] * 1.66053906660e-27,
        "transitions": [(nm, 2*math.pi*hz, weight) for nm, hz, weight in data["linesNmHzWeight"]],
        "reference": data["reference"],
    } for name, data in ATOM_DATA.items()
}


def calc_dipole_trap(
    species: str,
    wave_nm: float,
    power_mw: float,
    waist_x_um: float,
    waist_y_um: float | None = None,
    strehl: float = 1.0,
    *,
    peak_i_mw_um2: float | None = None,
) -> dict[str, Any]:
    """Calculate optical dipole trap depth, frequencies, and scattering rate.

    Supports both circular (waist_y_um=None) and elliptical (high-NA vectorial)
    focal spots. A PSF peak already includes aberrations and incident power scaling.
    Frequencies remain Gaussian-width estimates in both modes.
    """
    sp_key = species
    if sp_key not in ATOM_SPECIES:
        raise ValueError(f"未知原子种类 {species}，支持：{', '.join(ATOM_SPECIES)}")
    sp = ATOM_SPECIES[sp_key]

    wx_um = float(waist_x_um)
    wy_um = float(waist_y_um if waist_y_um is not None else waist_x_um)
    if not all(math.isfinite(v) and v > 0 for v in (wx_um, wy_um, power_mw)):
        return {"valid": False, "species": sp_key}

    c = 299792458.0
    hbar = 1.054571817e-34
    kB = 1.380649e-23
    eps0 = 8.8541878128e-12
    a0 = 5.29177210903e-11
    eQ = 1.602176634e-19
    Eh = 4.3597447222071e-18
    au_alpha = (eQ * eQ * a0 * a0) / Eh

    if not math.isfinite(wave_nm) or wave_nm <= 0 or not math.isfinite(strehl):
        return {"valid": False, "species": sp_key, "reason": "波长或 Strehl 无效"}
    lam_m = float(wave_nm) * 1e-9
    w = 2.0 * math.pi * c / lam_m

    # Approximate the omitted states by a constant background. Only the
    # *difference* from the published reference uses two-line dispersion.
    ref = sp["reference"]
    w_ref = 2.0 * math.pi * c / (ref["waveNm"] * 1e-9)
    alpha_au = ref["alphaAu"]
    for lam_i_nm, gam_i, g_w in sp["transitions"]:
        w_i = 2.0 * math.pi * c / (lam_i_nm * 1e-9)
        if abs(w - w_i) / w_i < 2e-4:
            return {"valid": False, "species": sp_key, "reason": f"波长 {wave_nm} nm 过于接近共振线 {lam_i_nm} nm"}
        scale = math.pi * eps0 * c**3 * g_w * gam_i / (au_alpha * w_i**3)
        disp = 1 / (w_i - w) + 1 / (w_i + w)
        anchor = 1 / (w_i - w_ref) + 1 / (w_i + w_ref)
        alpha_au += scale * (disp - anchor)

    alpha_si = alpha_au * au_alpha
    coeff_total = alpha_si / (2.0 * eps0 * c)

    wx_m = wx_um * 1e-6
    wy_m = wy_um * 1e-6
    if peak_i_mw_um2 is None:
        I0 = 2.0 * power_mw * 1e-3 / (math.pi * wx_m * wy_m) * max(0.0, min(1.0, float(strehl)))
    else:
        if not math.isfinite(peak_i_mw_um2) or peak_i_mw_um2 <= 0:
            raise ValueError("PSF 峰值光强必须为有限正数")
        I0 = peak_i_mw_um2 * 1e9  # mW/µm² -> W/m²

    U_J = coeff_total * I0
    is_red = U_J > 0.0
    u_mk = (U_J / kB) * 1e3
    u_mhz = (U_J / (2.0 * math.pi * hbar)) * 1e-6

    m_atom = sp["mass_kg"]
    zR_x = math.pi * wx_m * wx_m / lam_m
    zR_y = math.pi * wy_m * wy_m / lam_m
    zR_eff = math.sqrt(zR_x * zR_y)

    if is_red:
        fx_khz = math.sqrt(4.0 * U_J / (m_atom * wx_m * wx_m)) / (2.0 * math.pi) * 1e-3
        fy_khz = math.sqrt(4.0 * U_J / (m_atom * wy_m * wy_m)) / (2.0 * math.pi) * 1e-3
        fr_khz = math.sqrt(fx_khz * fy_khz)
        fz_khz = math.sqrt(2.0 * U_J / (m_atom * zR_eff * zR_eff)) / (2.0 * math.pi) * 1e-3
    else:
        fx_khz = fy_khz = fr_khz = fz_khz = 0.0

    # Elastic scalar Rayleigh cross section times photon flux. No Raman channels.
    gamma_sc = I0 * w**3 * alpha_si**2 / (6 * math.pi * hbar * eps0**2 * c**4)
    k_wave = 2.0 * math.pi / lam_m
    e_rec = (hbar * k_wave) ** 2 / (2.0 * m_atom)
    t_rec_uk = (2.0 * e_rec / kB) * 1e6
    # 3D photon-recoil heating rate: dT/dt = (2/3) * (E_rec / kB) * Gamma_sc = (1/3) * T_rec * Gamma_sc
    heating_uk_s = (t_rec_uk / 3.0) * gamma_sc
    eta_r = k_wave * math.sqrt(hbar / (2.0 * m_atom * (2.0 * math.pi * fr_khz * 1e3))) if fr_khz > 0 else 0.0
    eta_z = k_wave * math.sqrt(hbar / (2.0 * m_atom * (2.0 * math.pi * fz_khz * 1e3))) if fz_khz > 0 else 0.0
    return {
        "valid": True,
        "species": sp_key,
        "label": sp["label"],
        "is_red_detuned": is_red,
        "alpha_au": float(alpha_au),
        "alpha_reference": dict(ref),
        "alpha_model": "reference_plus_two_line_dispersion",
        "scattering_model": "scalar_elastic_rayleigh",
        "waist_x_um": wx_um,
        "waist_y_um": wy_um,
        "ellipticity": float(max(wx_um, wy_um) / min(wx_um, wy_um)),
        "peak_i_mw_um2": I0 * 1e-9,
        "intensity_model": "psf_peak" if peak_i_mw_um2 is not None else "gaussian_strehl",
        "u_mk": float(u_mk),
        "u_mhz": float(u_mhz),
        "fx_khz": float(fx_khz),
        "fy_khz": float(fy_khz),
        "fr_khz": float(fr_khz),
        "fz_khz": float(fz_khz),
        "gamma_sc_s": float(gamma_sc),
        "t_recoil_uk": float(t_rec_uk),
        "heating_uk_s": float(heating_uk_s),
        "eta_r": float(eta_r),
        "eta_z": float(eta_z),
        "zR_um": float(zR_eff * 1e6),
    }
