"""Shared multilevel dipole-trap conversion for single spots and arrays."""
from __future__ import annotations

import math
from typing import Any

# Effective dominant transition tables: (wavelength_nm, natural_linewidth_Gamma_rad_s, g_weight)
# Plus core/higher-state polarizability offset in atomic units (a.u.) for NIR traps.
ATOM_SPECIES: dict[str, dict[str, Any]] = {
    "Rb87": {
        "label": "⁸⁷Rb",
        "mass_kg": 86.9091805 * 1.66053906660e-27,
        "transitions": [
            (794.97885, 2.0 * math.pi * 5.7500e6, 1.0),  # D1 5S1/2 -> 5P1/2
            (780.24121, 2.0 * math.pi * 6.0666e6, 2.0),  # D2 5S1/2 -> 5P3/2
        ],
        "core_alpha_au": 14.2,
    },
    "Cs133": {
        "label": "¹³³Cs",
        "mass_kg": 132.9054519 * 1.66053906660e-27,
        "transitions": [
            (894.59296, 2.0 * math.pi * 4.5612e6, 1.0),  # D1 6S1/2 -> 6P1/2
            (852.34728, 2.0 * math.pi * 5.2227e6, 2.0),  # D2 6S1/2 -> 6P3/2
        ],
        "core_alpha_au": 22.0,
    },
    "Sr88": {
        "label": "⁸⁸Sr",
        "mass_kg": 87.9056125 * 1.66053906660e-27,
        "transitions": [
            (460.8620, 2.0 * math.pi * 30.5e6, 3.0),     # 1S0 -> 1P1 (dominant)
            (689.4488, 2.0 * math.pi * 7.4e3, 3.0),      # 1S0 -> 3P1 intercombination
        ],
        "core_alpha_au": 8.0,
    },
    "Yb171": {
        "label": "¹⁷¹Yb",
        "mass_kg": 170.9363315 * 1.66053906660e-27,
        "transitions": [
            (398.9110, 2.0 * math.pi * 29.1e6, 3.0),     # 1S0 -> 1P1
            (555.8020, 2.0 * math.pi * 182.4e3, 3.0),    # 1S0 -> 3P1
        ],
        "core_alpha_au": 11.0,
    },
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

    lam_m = float(wave_nm) * 1e-9
    w = 2.0 * math.pi * c / lam_m

    # Sum dipole polarizability (counter-rotating terms included, Grimm et al. 2000)
    coeff_val = 0.0
    sc_sum = 0.0
    for lam_i_nm, gam_i, g_w in sp["transitions"]:
        w_i = 2.0 * math.pi * c / (lam_i_nm * 1e-9)
        if abs(w - w_i) / w_i < 2e-4:
            return {"valid": False, "species": sp_key, "reason": f"波长 {wave_nm} nm 过于接近共振线 {lam_i_nm} nm"}
        term = (g_w * gam_i / (w_i**3)) * (1.0 / (w_i - w) + 1.0 / (w_i + w))
        coeff_val += (math.pi * c * c / 2.0) * term
        sc_sum += g_w * ((gam_i**2) / (w_i**3)) * ((w / w_i) ** 3) * (1.0 / (w_i - w) + 1.0 / (w_i + w)) ** 2

    coeff_total = coeff_val + (sp["core_alpha_au"] * au_alpha) / (2.0 * eps0 * c)
    alpha_au = (2.0 * eps0 * c * coeff_total) / au_alpha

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

    gamma_sc = (math.pi * c * c * I0 / (2.0 * hbar)) * sc_sum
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
