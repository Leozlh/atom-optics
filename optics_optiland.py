"""Optiland-backed sequential optical design kernel for local optical analysis.

Bridges the project's component-level design schema (and standard Zemax .zmx
files) into Optiland 0.7+ to provide:
- Exact Sellmeier dispersion (including F_SILICA, Schott/Ohara/CDGM/rii catalog,
  and optional user-supplied Zemax .AGF glass catalogs via agf_dirs / ZEMAX_AGF_DIR)
- Real multi-element lenses, even/odd aspheres, toroids, coordinate breaks,
  Abbe-sine ideal objectives, and custom Zernike phase surfaces (for importing
  commercial Black-Box objective wavefronts exported from Zemax or SLM masks)
- High-NA Vectorial FFT PSF (Richards-Wolf / Debye-Wolf polarization effects),
  Scalar FFT PSF, Spot Diagrams, OPD / Noll-Zernike decomposition, Grid Distortion,
  Chromatic Focal Shift, Lateral Color, and Ghost Reflection Analysis
- Native Optiland optimization and Monte Carlo / sensitivity tolerancing
"""
from __future__ import annotations

import copy
import math
import os
import re
import warnings as _warnings
from pathlib import Path
from typing import Any

import numpy as np

import optics_design as od
from optics_trap import calc_dipole_trap

try:
    import optiland
    import optiland.backend as be
    from optiland import analysis as ol_analysis
    from optiland import materials as ol_materials
    from optiland import optic as ol_optic
    from optiland import optimization as ol_opt
    from optiland import psf as ol_psf
    from optiland import tolerancing as ol_tol
    from optiland import wavefront as ol_wf
    from optiland.fileio import load_zemax_file, save_zemax_file
    from optiland.phase.base import BasePhaseProfile
    from optiland.rays import create_polarization

    OPTILAND_AVAILABLE = True
except ImportError:  # pragma: no cover - optional runtime dependency
    OPTILAND_AVAILABLE = False
    optiland = None  # type: ignore[assignment]
    BasePhaseProfile = object  # type: ignore[assignment,misc]


def optiland_version() -> str | None:
    """Return installed Optiland distribution version, or None if unavailable."""
    if not OPTILAND_AVAILABLE:
        return None
    from importlib.metadata import PackageNotFoundError, version

    try:
        return version("optiland")
    except PackageNotFoundError:
        return "unknown"


def require_optiland() -> None:
    if not OPTILAND_AVAILABLE:
        raise ImportError(
            "未安装 Optiland 内核。请运行 `make setup-venv` 或 `pip install optiland` 后重试。"
        )


# Zemax Fringe -> orthonormal Noll mapping for low-order terms
# Note: Fringe polynomials are unnormalized; conversion factors align RMS scale to Noll.
_FRINGE_TO_NOLL_SCALE: dict[int, tuple[int, float]] = {
    1: (1, 1.0),
    2: (2, 0.5),
    3: (3, 0.5),
    4: (4, 1.0 / math.sqrt(3.0)),
    5: (6, 1.0 / math.sqrt(6.0)),
    6: (5, 1.0 / math.sqrt(6.0)),
    7: (8, 1.0 / math.sqrt(8.0)),
    8: (7, 1.0 / math.sqrt(8.0)),
    9: (11, 1.0 / math.sqrt(5.0)),
    10: (10, 1.0 / math.sqrt(8.0)),
    11: (9, 1.0 / math.sqrt(8.0)),
    12: (12, 1.0 / math.sqrt(10.0)),
    13: (13, 1.0 / math.sqrt(10.0)),
    14: (16, 1.0 / math.sqrt(12.0)),
    15: (17, 1.0 / math.sqrt(12.0)),
    16: (22, 1.0 / math.sqrt(7.0)),
}


def normalize_zernikes(coeffs, convention):
    """Validate and convert OPD coefficients without requiring Optiland."""
    if convention not in ("fringe", "noll"):
        raise ValueError("Zernike convention 必须是 fringe 或 noll")
    noll_coeffs: dict[int, float] = {}
    for k, v in coeffs.items():
        idx = int(str(k).lstrip("Zz"))
        val = float(v)
        if not math.isfinite(val):
            raise ValueError(f"Zernike 系数 Z{idx} 必须有限")
        if val == 0:
            continue
        if convention == "fringe":
            if idx not in _FRINGE_TO_NOLL_SCALE:
                raise ValueError(f"暂不支持 Fringe Zernike 项 Z{idx}")
            noll_j, scale = _FRINGE_TO_NOLL_SCALE[idx]
            noll_coeffs[noll_j] = noll_coeffs.get(noll_j, 0.0) + val * scale
        else:
            if not (1 <= idx <= 17 or idx == 22):
                raise ValueError(f"暂不支持 Noll Zernike 项 Z{idx}")
            noll_coeffs[idx] = noll_coeffs.get(idx, 0.0) + val
    return noll_coeffs


# ---- Exact Sellmeier & Zernike Phase Extensions for Optiland ----

if OPTILAND_AVAILABLE:

    class SellmeierMaterial(ol_materials.BaseMaterial):
        """Exact 3-term Sellmeier dispersion matching Zemax and catalog.json."""

        def __init__(self, name: str, B: tuple[float, ...], C: tuple[float, ...]):
            super().__init__()
            self.name = name
            self.B = tuple(float(v) for v in B)
            self.C = tuple(float(v) for v in C)

        def _calculate_n(self, wavelength, **kwargs):
            w = be.asarray(wavelength)
            l2 = w * w
            n2 = 1.0 + sum(b * l2 / (l2 - c) for b, c in zip(self.B, self.C))
            return be.sqrt(be.maximum(1.0, n2))

        def _calculate_k(self, wavelength, **kwargs):
            w = be.asarray(wavelength)
            return be.zeros_like(w)

        def to_dict(self) -> dict[str, Any]:
            return {
                "type": "SellmeierMaterial",
                "name": self.name,
                "B": list(self.B),
                "C": list(self.C),
            }

        @classmethod
        def from_dict(cls, data: dict[str, Any]) -> "SellmeierMaterial":
            return cls(data["name"], tuple(data["B"]), tuple(data["C"]))

    class SchottPolynomialMaterial(ol_materials.BaseMaterial):
        """Exact 6-term Schott polynomial dispersion (Zemax AGF Dispersion Formula 1)."""

        def __init__(self, name: str, A: tuple[float, ...]):
            super().__init__()
            self.name = name
            self.A = tuple(float(v) for v in A[:6])

        def _calculate_n(self, wavelength, **kwargs):
            w = be.asarray(wavelength)
            l2 = w * w
            inv2 = 1.0 / l2
            inv4 = inv2 * inv2
            inv6 = inv4 * inv2
            inv8 = inv4 * inv4
            a = self.A
            n2 = a[0] + a[1] * l2 + a[2] * inv2 + a[3] * inv4 + a[4] * inv6 + a[5] * inv8
            return be.sqrt(be.maximum(1.0, n2))

        def _calculate_k(self, wavelength, **kwargs):
            w = be.asarray(wavelength)
            return be.zeros_like(w)

        def to_dict(self) -> dict[str, Any]:
            return {"type": "SchottPolynomialMaterial", "name": self.name, "A": list(self.A)}

        @classmethod
        def from_dict(cls, data: dict[str, Any]) -> "SchottPolynomialMaterial":
            return cls(data["name"], tuple(data["A"]))

    def _noll_val_and_grad(noll: int, u: Any, v: Any) -> tuple[Any, Any, Any]:
        """Return (Z_j(u,v), dZ/du, dZ/dv) for orthonormal Noll Zernike j in 1..17, 22."""
        r2 = u * u + v * v
        z0 = be.zeros_like(u)
        o1 = be.ones_like(u)
        if noll == 1:
            return o1, z0, z0
        if noll == 2:
            return 2.0 * u, 2.0 * o1, z0
        if noll == 3:
            return 2.0 * v, z0, 2.0 * o1
        if noll == 4:
            s = math.sqrt(3.0)
            return s * (2.0 * r2 - 1.0), 4.0 * s * u, 4.0 * s * v
        if noll == 5:
            s = math.sqrt(6.0)
            return s * (2.0 * u * v), 2.0 * s * v, 2.0 * s * u
        if noll == 6:
            s = math.sqrt(6.0)
            return s * (u * u - v * v), 2.0 * s * u, -2.0 * s * v
        if noll == 7:
            s = math.sqrt(8.0)
            return s * (3.0 * r2 - 2.0) * v, 6.0 * s * u * v, s * (3.0 * u * u + 9.0 * v * v - 2.0)
        if noll == 8:
            s = math.sqrt(8.0)
            return s * (3.0 * r2 - 2.0) * u, s * (9.0 * u * u + 3.0 * v * v - 2.0), 6.0 * s * u * v
        if noll == 9:
            s = math.sqrt(8.0)
            return s * (3.0 * u * u * v - v * v * v), 6.0 * s * u * v, s * (3.0 * u * u - 3.0 * v * v)
        if noll == 10:
            s = math.sqrt(8.0)
            return s * (u * u * u - 3.0 * u * v * v), s * (3.0 * u * u - 3.0 * v * v), -6.0 * s * u * v
        if noll == 11:
            s = math.sqrt(5.0)
            d = s * (24.0 * r2 - 12.0)
            return s * (6.0 * r2 * r2 - 6.0 * r2 + 1.0), d * u, d * v
        if noll == 12:
            s = math.sqrt(10.0)
            # (4*r^2 - 3) * (u^2 - v^2)
            p = 4.0 * r2 - 3.0
            q = u * u - v * v
            return s * p * q, s * (8.0 * u * q + 2.0 * u * p), s * (8.0 * v * q - 2.0 * v * p)
        if noll == 13:
            s = math.sqrt(10.0)
            # (4*r^2 - 3) * (2*u*v)
            p = 4.0 * r2 - 3.0
            return s * p * (2.0 * u * v), s * (16.0 * u * u * v + 2.0 * v * p), s * (16.0 * u * v * v + 2.0 * u * p)
        if noll == 14:
            s = math.sqrt(10.0)
            # u^4 - 6 u^2 v^2 + v^4
            return (
                s * (u**4 - 6.0 * u * u * v * v + v**4),
                s * (4.0 * u**3 - 12.0 * u * v * v),
                s * (-12.0 * u * u * v + 4.0 * v**3),
            )
        if noll == 15:
            s = math.sqrt(10.0)
            # 4 u^3 v - 4 u v^3
            return (
                s * (4.0 * u**3 * v - 4.0 * u * v**3),
                s * (12.0 * u * u * v - 4.0 * v**3),
                s * (4.0 * u**3 - 12.0 * u * v * v),
            )
        if noll in (16, 17):
            scale = math.sqrt(12.0)
            poly = scale * (10*r2*r2 - 12*r2 + 3)
            axis = u if noll == 16 else v
            deriv = scale * (40*r2 - 24) * axis
            return poly * axis, deriv * u + (poly if noll == 16 else 0), deriv * v + (poly if noll == 17 else 0)
        if noll == 22:
            s = math.sqrt(7.0)
            d = s * (120.0 * r2 * r2 - 120.0 * r2 + 24.0)
            return s * (20.0 * r2**3 - 30.0 * r2 * r2 + 12.0 * r2 - 1.0), d * u, d * v
        raise ValueError(f"暂不支持 Noll Zernike 项 Z{noll}")

    class ZernikePhaseProfile(BasePhaseProfile):
        """Thin phase sheet encoding Noll or Fringe Zernike OPD coefficients (in waves).

        Used for:
        1. Commercial Black-Box objective surrogate modeling (wavefront Zernike
           coefficients exported from Zemax OpticStudio)
        2. SLM wavefront aberration pre-compensation masks
        """

        phase_type = "cold_atom_zernike"

        def __init__(
            self,
            coeffs: dict[int, float] | dict[str, float],
            norm_radius: float,
            ref_wave_um: float = 0.813,
            convention: str = "noll",
            achromatic_opl: bool = True,
        ):
            super().__init__()
            self.norm_radius = float(norm_radius)
            self.ref_wave_um = float(ref_wave_um)
            self.convention = convention.lower()
            if not all(math.isfinite(x) and x > 0 for x in (self.norm_radius, self.ref_wave_um)):
                raise ValueError("Zernike 归一化半径和参考波长须为有限正数")
            self.achromatic_opl = bool(achromatic_opl)
            self.noll_coeffs = normalize_zernikes(coeffs, self.convention)

        def _rad_scale(self, wavelength: Any) -> Any:
            if self.achromatic_opl and wavelength is not None:
                # Fixed physical OPL = ref_wave * OPD_waves -> phase = 2*pi * (ref_wave / lam) * OPD_waves
                return 2.0 * math.pi * (self.ref_wave_um / be.asarray(wavelength))
            return 2.0 * math.pi

        def get_phase(self, x: Any, y: Any, wavelength: Any = None) -> Any:
            u = x / self.norm_radius
            v = y / self.norm_radius
            opd_w = be.zeros_like(u)
            for j, cj in self.noll_coeffs.items():
                zj, _, _ = _noll_val_and_grad(j, u, v)
                opd_w = opd_w + cj * zj
            return self._rad_scale(wavelength) * opd_w

        def get_gradient(self, x: Any, y: Any, wavelength: Any = None) -> tuple[Any, Any, Any]:
            u = x / self.norm_radius
            v = y / self.norm_radius
            gx = be.zeros_like(u)
            gy = be.zeros_like(u)
            for j, cj in self.noll_coeffs.items():
                _, dz_du, dz_dv = _noll_val_and_grad(j, u, v)
                gx = gx + cj * dz_du
                gy = gy + cj * dz_dv
            scale = self._rad_scale(wavelength) / self.norm_radius
            return scale * gx, scale * gy, be.zeros_like(u)

        def get_paraxial_gradient(self, y: Any, wavelength: Any = None) -> Any:
            # Paraxial power contribution comes only from Z4 (defocus) and Z6 (0° astigmatism)
            c4 = self.noll_coeffs.get(4, 0.0)
            c6 = self.noll_coeffs.get(6, 0.0)
            d_opd_dy = (4.0 * math.sqrt(3.0) * c4 - 2.0 * math.sqrt(6.0) * c6) * (y / (self.norm_radius**2))
            return self._rad_scale(wavelength) * d_opd_dy

        def to_dict(self) -> dict[str, Any]:
            return {
                "phase_type": self.phase_type,
                "coeffs": {str(k): v for k, v in self.noll_coeffs.items()},
                "norm_radius": self.norm_radius,
                "ref_wave_um": self.ref_wave_um,
                "convention": "noll",
                "achromatic_opl": self.achromatic_opl,
            }

        @classmethod
        def from_dict(cls, data: dict[str, Any]) -> "ZernikePhaseProfile":
            return cls(
                coeffs=data["coeffs"],
                norm_radius=data["norm_radius"],
                ref_wave_um=data.get("ref_wave_um", 0.813),
                convention=data.get("convention", "noll"),
                achromatic_opl=data.get("achromatic_opl", True),
            )

    class WindowCompPhaseProfile(BasePhaseProfile):
        """Exact on-axis spherical-aberration pre-compensation phase for a flat window.

        Computes the exact marginal-ray optical path residual introduced by a
        parallel plate of thickness t and index n_w in a converging cone of focal
        length f, matching an ideal window-compensated microscope objective.
        """

        phase_type = "cold_atom_window_comp"

        def __init__(
            self,
            focal_length: float,
            comp_thickness: float,
            comp_glass: str = "F_SILICA",
            ref_wave_nm: float = 813.0,
        ):
            super().__init__()
            self.focal_length = float(focal_length)
            self.comp_thickness = float(comp_thickness)
            self.comp_glass = comp_glass
            self.ref_wave_nm = float(ref_wave_nm)
            self._n_ref = od.refractive_index(comp_glass, ref_wave_nm)

        def _opl_and_grad(self, x: Any, y: Any, n_w: float) -> tuple[Any, Any, Any]:
            # For an ideal objective focusing at f through a plate (t, n_w):
            # OPL_plate(theta) = t * (n_w - sqrt(n_w^2 - sin^2(theta))) - axial shift
            # With Abbe sine condition sin(theta) = r / f:
            # Removing the paraxial defocus term t*(1 - 1/n_w)*r^2/(2*f^2) leaves pure
            # higher-order spherical aberration to pre-cancel.
            r2 = x * x + y * y
            f = self.focal_length
            t = self.comp_thickness
            s2 = be.minimum(0.92, r2 / (f * f))
            root = be.sqrt(be.maximum(1e-9, n_w * n_w - s2))
            # Plate wavefront aberration relative to Gaussian focus:
            # W_plate(r) = t * (n_w - root - s2 / (2 * n_w))  [positive for outer rays]
            # Wait: let's match exact spherical aberration of a parallel plate in converging beam:
            # Exact OPD_plate(theta) = t * [sqrt(n_w^2 - sin^2(theta)) - n_w*cos(theta) ...];
            # More cleanly, subtracting exact optical path difference relative to paraxial focus:
            cos_t = be.sqrt(be.maximum(1e-9, 1.0 - s2))
            # Exact OPL from wave sphere of radius f to focus through plate vs air:
            # dOPL = t * (sqrt(n_w^2 - s2) - n_w + (n_w - 1/n_w)*(1 - cos_t) - (1 - 1/n_w)*(1 - cos_t))
            # Simply: OPL_err(s2) = t * [sqrt(n_w^2 - s2) - n_w + (1 - 1/n_w)*(1 - cos_t)] ... let's verify:
            # Expand in s2:
            # sqrt(n^2 - s2) - n = -s2/(2n) - s2^2/(8n^3) - ...
            # (1 - cos_t)/n = [s2/2 + s2^2/8 + ...]/n = +s2/(2n) + s2^2/(8n) + ...
            # Sum = s2^2 * (n^2 - 1)/(8 n^3) + O(s2^3)!
            # Notice the s2^1 (defocus) cancels identically, and the s2^2 term is the exact
            # textbook spherical aberration W040 = t * (n^2 - 1)/(8 n^3) * sin^4(theta)!
            opl = -t * (root - n_w + (1.0 - cos_t) / n_w)
            # Derivative d(opl)/d(s2) = -t * (-1/(2*root) + 1/(2*n_w*cos_t))
            dopl_ds2 = -t * (-0.5 / root + 0.5 / (n_w * cos_t))
            factor = dopl_ds2 * (2.0 / (f * f))
            return opl, factor * x, factor * y

        def get_phase(self, x: Any, y: Any, wavelength: Any = None) -> Any:
            lam_um = float(self.ref_wave_nm) * 1e-3 if wavelength is None else be.asarray(wavelength)
            k0 = 2.0 * math.pi / (lam_um * 1e-3)
            opl, _, _ = self._opl_and_grad(x, y, self._n_ref)
            return k0 * opl

        def get_gradient(self, x: Any, y: Any, wavelength: Any = None) -> tuple[Any, Any, Any]:
            lam_um = float(self.ref_wave_nm) * 1e-3 if wavelength is None else be.asarray(wavelength)
            k0 = 2.0 * math.pi / (lam_um * 1e-3)
            _, dx, dy = self._opl_and_grad(x, y, self._n_ref)
            return k0 * dx, k0 * dy, be.zeros_like(x)

        def get_paraxial_gradient(self, y: Any, wavelength: Any = None) -> Any:
            # Defocus is already cancelled identically, so paraxial power = 0.
            return be.zeros_like(y)

        def to_dict(self) -> dict[str, Any]:
            return {
                "phase_type": self.phase_type,
                "focal_length": self.focal_length,
                "comp_thickness": self.comp_thickness,
                "comp_glass": self.comp_glass,
                "ref_wave_nm": self.ref_wave_nm,
            }

        @classmethod
        def from_dict(cls, data: dict[str, Any]) -> "WindowCompPhaseProfile":
            return cls(
                focal_length=data["focal_length"],
                comp_thickness=data["comp_thickness"],
                comp_glass=data.get("comp_glass", "F_SILICA"),
                ref_wave_nm=data.get("ref_wave_nm", 813.0),
            )


# ---- Material Resolution (Catalog Sellmeier -> User AGF -> Optiland RII) ----

_RII_ALIASES: dict[str, tuple[str, str | None, str | None]] = {
    "F_SILICA": ("SiO2", "SiO2", "Malitson"),
    "FUSED_SILICA": ("SiO2", "SiO2", "Malitson"),
    "SILICA": ("SiO2", "SiO2", "Malitson"),
    "CAF2": ("CaF2", "CaF2", "Malitson"),
    "SAPPHIRE": ("Al2O3", "Al2O3", "Malitson-o"),
    "AL2O3": ("Al2O3", "Al2O3", "Malitson-o"),
    "SF5": ("SF5", "schott", None),
}


def _find_agf_material(name: str, agf_dirs: list[Path]) -> Any | None:
    for d in agf_dirs:
        if not d.is_dir():
            continue
        for agf_file in sorted(d.glob("*.agf")) + sorted(d.glob("*.AGF")):
            try:
                return ol_materials.AGFMaterial(name, str(agf_file))
            except Exception:
                continue
    return None


def resolve_material(
    glass: str,
    *,
    agf_dirs: list[str | Path] | None = None,
    custom_glasses: dict[str, Any] | None = None,
) -> Any:
    """Resolve a glass name into an Optiland material with zero spurious warnings."""
    require_optiland()
    key = (glass or "AIR").strip().upper()
    if key in ("AIR", "VACUUM", ""):
        return "air"
    if key == "MIRROR":
        return "mirror"

    # Check design-attached custom glasses first (from .AGF import or manual Sellmeier/Schott)
    if custom_glasses:
        cg = custom_glasses.get(key) or custom_glasses.get(re.sub(r"^SCHOTT[_-]", "", key))
        if cg is not None:
            if "nFixed" in cg:
                return ol_materials.IdealMaterial(n=float(cg["nFixed"]))
            if cg.get("formula") == "schott" and len(cg.get("A") or []) >= 6:
                return SchottPolynomialMaterial(key, tuple(cg["A"][:6]))
            return SellmeierMaterial(key, tuple(cg["B"]), tuple(cg["C"]))

    dirs: list[Path] = []
    if agf_dirs:
        dirs.extend(Path(p).expanduser() for p in agf_dirs)
    env_dir = os.environ.get("ZEMAX_AGF_DIR")
    if env_dir:
        dirs.append(Path(env_dir).expanduser())
    if dirs:
        agf_mat = _find_agf_material(key, dirs)
        if agf_mat is not None:
            return agf_mat

    # Check exact Sellmeier table from editor/catalog.json first
    g = od.GLASS.get(key)
    if g is None and key == "FUSED_SILICA":
        g = od.GLASS.get("F_SILICA")
    if g is not None:
        if "nFixed" in g:
            return ol_materials.IdealMaterial(n=float(g["nFixed"]))
        return SellmeierMaterial(key, tuple(g["B"]), tuple(g["C"]))

    # Known aliases into Optiland's refractiveindex.info catalog
    if key in _RII_ALIASES:
        mat_name, catalog, ref = _RII_ALIASES[key]
        with _warnings.catch_warnings():
            _warnings.simplefilter("ignore")
            kwargs: dict[str, Any] = {}
            if catalog:
                kwargs["catalog"] = catalog
            if ref:
                kwargs["reference"] = ref
            return ol_materials.Material(mat_name, **kwargs)

    # General fallback: Optiland's full glass catalog (Schott/Ohara/CDGM/Hoya/etc.)
    with _warnings.catch_warnings():
        _warnings.simplefilter("ignore")
        return ol_materials.Material(glass.strip())


# ---- Design -> Optiland Optic Compiler ----

def _expand_for_optiland(design: dict[str, Any]) -> tuple[list[dict[str, Any]], list[str]]:
    """Expand design components into Optiland-ready surface records.

    Supports all existing optics_design.py kinds plus:
    - REAL_OBJECTIVE: multi-surface real glass lens group (surfaces list in component or catalog)
    - COORDBRK: coordinate break (tilt/decenter without optical power)
    - ZERNIKE_PHASE: thin Zernike phase sheet (Black-Box objective or SLM compensation)
    """
    notes: list[str] = []
    surfs: list[dict[str, Any]] = []
    default_wave = od.resolve_wavelengths(design)["primary_nm"]

    def reference_um(component):
        if "refWaveNm" in component:
            return float(component["refWaveNm"]) * 1e-3
        return float(component.get("refWaveUm", default_wave * 1e-3))

    for ci, raw in enumerate(design.get("components", [])):
        c = od.resolve_part(raw)
        kind = c.get("kind", "STOP")
        cid = c.get("id", f"S{ci}")
        label = c.get("label", cid)
        d_after = float(c.get("d", 0.0))
        ca = float(c.get("ca", 12.0))
        pert = {
            "dx": float(c.get("decenterX", 0.0)),
            "dy": float(c.get("decenterY", 0.0)),
            "rx": math.radians(float(c.get("tiltXDeg", 0.0))),
            "ry": math.radians(float(c.get("tiltYDeg", 0.0))),
            "rz": math.radians(float(c.get("tiltZDeg", 0.0))),
        }

        if kind == "REAL_OBJECTIVE":
            # Use the very same radii, signed aspheres and gaps as the ZMX writer.
            for si, face in enumerate(od.expand_surfaces({"components": [raw]}, normalize_stop=False)):
                face.update(ci=ci, isImage=False)
                face.update(pert if si == 0 else dict(dx=0., dy=0., rx=0., ry=0., rz=0.))
                surfs.append(face)
        elif kind == "ZERNIKE_PHASE":
            surfs.append({
                "ci": ci,
                "id": cid,
                "label": label,
                "surfType": "ZERNIKE_PHASE",
                "R": 0.0,
                "d": d_after,
                "glass": "AIR",
                "ca": ca,
                "zernikeCoeffs": dict(c.get("zernikeCoeffs", c.get("coeffs", {}))),
                "normRadius": float(c.get("normRadius", ca)),
                "refWaveUm": reference_um(c),
                "convention": str(c.get("convention", "noll")),
                "isStop": False,
                "isImage": False,
                **pert,
            })
        elif kind == "COORDBRK":
            surfs.append({
                "ci": ci,
                "id": cid,
                "label": label,
                "surfType": "COORDBRK",
                "R": 0.0,
                "d": d_after,
                "glass": "AIR",
                "ca": ca,
                "isStop": False,
                "isImage": False,
                **pert,
            })
        else:
            # Delegate standard component kinds to optics_design.expand_surfaces
            single = {**design, "components": [raw]}
            for s in od.expand_surfaces(single, normalize_stop=False):
                s["ci"] = ci
                s["dx"] = float(s.get("decenterX", 0.0))
                s["dy"] = float(s.get("decenterY", 0.0))
                s["rx"] = math.radians(float(s.get("tiltXDeg", 0.0)) + float(s.get("surfTiltX", 0.0)))
                s["ry"] = math.radians(float(s.get("tiltYDeg", 0.0)) + float(s.get("surfTiltY", 0.0)))
                s["rz"] = 0.0
                if s["surfType"] == "OBJECTIVE" and c.get("zernikeCoeffs"):
                    s["refWaveUm"] = reference_um(c)
                    s["zernikeCoeffs"] = dict(c["zernikeCoeffs"])
                    s["zernikeConvention"] = str(c.get("convention", "noll"))
                    s["zernikeNormRadius"] = float(c.get("normRadius", s["ca"]))
                surfs.append(s)
    stop_candidates = [idx for idx, s in enumerate(surfs) if s.get("isStop") and not s.get("isImage")]
    if not stop_candidates and len(surfs) >= 2 and not surfs[0].get("isImage"):
        surfs[0]["isStop"] = True
    elif len(stop_candidates) > 1:
        chosen = next((idx for idx in stop_candidates if surfs[idx]["surfType"] != "STOP"), stop_candidates[0])
        for idx, s in enumerate(surfs):
            s["isStop"] = (idx == chosen)
    return surfs, notes


def build_optic(
    design: dict[str, Any],
    *,
    polarization: str | None = None,
    apodize_gaussian: bool | None = False,
    agf_dirs: list[str | Path] | None = None,
    fields_xy: list[tuple[float, float]] | None = None,
    extra_waves_nm: list[float] | None = None,
) -> tuple[Any, dict[str, Any]]:
    """Compile a project design into an Optiland optic.

    None uses scalar rays. An explicit "unpolarized" launches two incoherent
    polarization states, whose exit fields are needed for vectorial PSFs.
    """
    require_optiland()
    surfs, notes = _expand_for_optiland(design)
    if len(surfs) < 2:
        raise ValueError("光路至少需要入瞳和像面两个表面")

    w_info = od.resolve_wavelengths(design)
    wave1_nm = float(w_info["primary_nm"])
    with od.use_custom_glasses(design.get("customGlasses")):
        ap = od.resolve_aperture(design, surfs, wave1_nm)
    w0 = ap["w0"]
    r_pupil = ap["r_pupil"]
    epd = ap["epd_mm"]

    lens = ol_optic.Optic(name=str(design.get("name", "ColdAtomOptic")))
    lens.set_aperture(aperture_type="EPD", value=epd)
    lens.fields.set_type("angle")

    if fields_xy is not None:
        for fx, fy in fields_xy:
            lens.fields.add(x=float(fx), y=float(fy))
    else:
        f_defs = od.resolve_fields(design)
        has_vdec = False
        for fdef in f_defs:
            if abs(fdef["vdx"]) > 1e-9 or abs(fdef["vdy"]) > 1e-9:
                has_vdec = True
            lens.fields.add(
                x=float(fdef["x"]),
                y=float(fdef["y"]),
                vx=float(fdef["vcx"]),
                vy=float(fdef["vcy"]),
                weight=float(fdef["weight"]),
            )
        if has_vdec:
            notes.append("Optiland 视场接口应用 VCX/VCY 渐晕压缩；VDX/VDY 瞳偏心仅在内置追迹与 .zmx 中保留。")

    ordered_waves = [w_info["primary_nm"]] + [
        w["nm"] for i, w in enumerate(w_info["list"]) if i != w_info["primary_index"]
    ]
    waves_um: list[float] = []
    for wn in ordered_waves:
        wu = float(wn) * 1e-3
        if wu > 0 and all(abs(wu - existing) > 1e-7 for existing in waves_um):
            waves_um.append(wu)
    if extra_waves_nm:
        for wn in extra_waves_nm:
            wu = float(wn) * 1e-3
            if wu > 0 and all(abs(wu - existing) > 1e-7 for existing in waves_um):
                waves_um.append(wu)
    for idx_w, wu in enumerate(waves_um):
        lens.wavelengths.add(value=wu, is_primary=(idx_w == 0))

    # Optiland applies exp(-rho²/(2 sigma²)) to intensity, not amplitude.
    # powerMw is incident before this circular pupil. Coating loss is applied after PSF normalization.
    use_gauss = (ap["apodization"] == "gaussian") if apodize_gaussian is None else bool(apodize_gaussian)
    pupil = {"profile": "uniform", "epd_mm": epd, "clip_transmission": 1.0}
    if use_gauss:
        fill = w0 / r_pupil
        sigma = fill / 2.0
        lens.updater.set_apodization("GaussianApodization", sigma=sigma)
        pupil.update(profile="gaussian", w0_mm=w0, fill=fill, sigma=sigma,
                     clip_transmission=-math.expm1(-2.0 / fill**2))

    if polarization is not None:
        lens.updater.set_polarization(create_polarization(polarization))

    # Surface 0: object at infinity
    lens.surfaces.add(index=0, thickness=np.inf)

    has_stop = any(s.get("isStop") for s in surfs)
    surface_map: list[dict[str, Any]] = []
    component_surfaces: dict[int, list[int]] = {}
    physical_indices = []
    ol_idx = 1
    has_ideal_objective = False

    for i, s in enumerate(surfs):
        stype = s["surfType"]
        is_stop = bool(s.get("isStop")) or (not has_stop and i == 0)
        is_image = bool(s.get("isImage")) or (i == len(surfs) - 1)
        thickness = 0.0 if is_image else float(s.get("d", 0.0))
        mat = "air" if is_image else resolve_material(
            s.get("glass", "AIR"), agf_dirs=agf_dirs, custom_glasses=design.get("customGlasses")
        )

        common: dict[str, Any] = {
            "index": ol_idx,
            "comment": f"{s['id']} {s.get('label', '')}".strip(),
        }
        if not is_image and stype != "COORDBRK":
            if not math.isfinite(s["ca"]) or s["ca"] <= 0:
                raise ValueError(f"{s['id']} 通光半径须为有限正数")
            common["aperture"] = 2.0 * s["ca"]  # Optiland numeric aperture is a diameter.
        if not is_image:
            common["thickness"] = thickness
            common["material"] = mat
        if is_stop and not is_image:
            common["is_stop"] = True

        # Optional decenter / tilt (Coordinate break support on any surface)
        for k_attr in ("dx", "dy", "rx", "ry", "rz"):
            val = float(s.get(k_attr, 0.0))
            if abs(val) > 1e-12:
                common[k_attr] = val

        if is_image:
            lens.surfaces.add(**common)
            surface_map.append({"ol_index": ol_idx, "id": s["id"], "type": "IMAGE"})
            ol_idx += 1
            continue

        if stype == "OBJECTIVE":
            has_ideal_objective = True
            f_val = float(s["f"])
            t_comp = float(s.get("compThickness", 0.0))
            z_coeffs = s.get("zernikeCoeffs")
            if t_comp > 0:
                comp_prof = WindowCompPhaseProfile(
                    focal_length=f_val,
                    comp_thickness=t_comp,
                    comp_glass=s.get("compGlass", "F_SILICA"),
                    ref_wave_nm=wave1_nm,
                )
                lens.surfaces.add(
                    index=ol_idx,
                    thickness=0.0,
                    material="air",
                    surface_type="standard",
                    interaction_type="phase",
                    phase_profile=comp_prof,
                    comment=f"{s['id']}_wincomp",
                )
                surface_map.append({"ol_index": ol_idx, "id": f"{s['id']}_wincomp", "type": "PHASE_WINCOMP"})
                ol_idx += 1
            if z_coeffs:
                z_prof = ZernikePhaseProfile(
                    coeffs=z_coeffs,
                    norm_radius=float(s.get("zernikeNormRadius", s["ca"])),
                    ref_wave_um=s["refWaveUm"],
                    convention=str(s.get("zernikeConvention", "noll")),
                )
                lens.surfaces.add(
                    index=ol_idx,
                    thickness=0.0,
                    material="air",
                    surface_type="standard",
                    interaction_type="phase",
                    phase_profile=z_prof,
                    comment=f"{s['id']}_zernike",
                )
                surface_map.append({"ol_index": ol_idx, "id": f"{s['id']}_zernike", "type": "PHASE_ZERNIKE"})
                ol_idx += 1

            # Abbe-sine compliant ideal objective lens
            obj_kwargs = {**common, "index": ol_idx, "surface_type": "abbe_lens", "f": f_val}
            lens.surfaces.add(**obj_kwargs)
            surface_map.append({"ol_index": ol_idx, "id": s["id"], "type": "ABBE_OBJECTIVE"})
            ol_idx += 1
        elif stype == "PARAXIAL":
            lens.surfaces.add(**common, surface_type="paraxial", f=float(s["f"]))
            surface_map.append({"ol_index": ol_idx, "id": s["id"], "type": "PARAXIAL"})
            ol_idx += 1
        elif stype == "ZERNIKE_PHASE":
            z_prof = ZernikePhaseProfile(
                coeffs=s["zernikeCoeffs"],
                norm_radius=float(s["normRadius"]),
                ref_wave_um=float(s["refWaveUm"]),
                convention=str(s["convention"]),
            )
            lens.surfaces.add(
                **common,
                surface_type="standard",
                interaction_type="phase",
                phase_profile=z_prof,
            )
            surface_map.append({"ol_index": ol_idx, "id": s["id"], "type": "ZERNIKE_PHASE"})
            ol_idx += 1
        elif stype in ("STOP", "COORDBRK"):
            lens.surfaces.add(**common, radius=np.inf)
            surface_map.append({"ol_index": ol_idx, "id": s["id"], "type": stype})
            ol_idx += 1
        elif stype == "EVENASPH" or any(s.get("asphere") or []):
            R = float(s.get("R", 0.0))
            radius = np.inf if abs(R) < 1e-9 else R
            # Optiland even_asphere coefficients correspond to [A2, A4, A6, ...] (r^2, r^4, r^6, ...);
            # project schema stores [A4, A6, ...] so prepend 0.0 for r^2 term!
            asph = [0.0] + [float(a) for a in (s.get("asphere") or [])]
            lens.surfaces.add(
                **common,
                surface_type="even_asphere",
                radius=radius,
                conic=float(s.get("conic", 0.0)),
                coefficients=asph,
            )
            surface_map.append({"ol_index": ol_idx, "id": s["id"], "type": "EVENASPH"})
            ol_idx += 1
        elif stype == "TOROIDAL":
            R = float(s.get("R", 0.0))
            Rx = float(s.get("Rx", 0.0))
            lens.surfaces.add(
                **common,
                surface_type="toroidal",
                radius_y=np.inf if abs(R) < 1e-9 else R,
                radius_x=np.inf if abs(Rx) < 1e-9 else Rx,
                conic=float(s.get("conic", 0.0)),
            )
            surface_map.append({"ol_index": ol_idx, "id": s["id"], "type": "TOROIDAL"})
            ol_idx += 1
        else:
            R = float(s.get("R", 0.0))
            radius = np.inf if abs(R) < 1e-9 else R
            conic = float(s.get("conic", 0.0))
            kwargs_std = {**common, "radius": radius}
            if abs(conic) > 1e-12:
                kwargs_std["conic"] = conic
            lens.surfaces.add(**kwargs_std)
            surface_map.append({"ol_index": ol_idx, "id": s["id"], "type": "STANDARD"})
            ol_idx += 1
        # Only the physical surface carries the component's spacing, never its inserted phase sheets.
        component_surfaces.setdefault(s["ci"], []).append(ol_idx - 1)
        physical_indices.append(ol_idx - 1)

    if has_ideal_objective:
        notes.append("当前包含理想窗补/Zernike等效物镜；高精度装调建议替换为 REAL_OBJECTIVE 真实多片处方或导入 Zemax 导出波前。")

    # Use the exact same materials as the compiled lens, including AGF files.
    def index_at(i, nm):
        return float(np.asarray(lens.surfaces[physical_indices[i]].material_post.n(nm * 1e-3)).item())

    meta = {
        "transmission": od.compute_transmission(design, surfs, w_info, index_at=index_at),
        "primary_indices": [index_at(i, wave1_nm) for i, face in enumerate(surfs)
                            if not face.get("isImage") and face.get("glass") != "MIRROR"],
        "epd_mm": epd,
        "r_pupil_mm": r_pupil,
        "pupil": pupil,
        "waves_um": waves_um,
        "surface_map": surface_map,
        "component_surfaces": component_surfaces,
        "has_ideal_objective": has_ideal_objective,
        "notes": notes,
    }
    return lens, meta


def load_zmx_optiland(path: str | Path, *, agf_dirs: list[str | Path] | None = None) -> Any:
    """Load an external Zemax .zmx file directly via Optiland, fixing F_SILICA if needed."""
    require_optiland()
    dirs = [str(Path(p).expanduser()) for p in (agf_dirs or [])]
    env_dir = os.environ.get("ZEMAX_AGF_DIR")
    if env_dir:
        dirs.append(str(Path(env_dir).expanduser()))
    with _warnings.catch_warnings():
        _warnings.simplefilter("ignore")
        lens = load_zemax_file(str(path), agf_dirs=dirs or None)
    # Upgrade any Abbe-approximated catalog glass (e.g. F_SILICA, CAF2, SAPPHIRE) to exact Sellmeier
    aliases = {"SILICA": "F_SILICA", "FUSED_SILICA": "F_SILICA"}
    raw_text = Path(path).read_bytes()
    text = raw_text.decode("utf-16") if raw_text.startswith((b"\xff\xfe", b"\xfe\xff")) else raw_text.decode("utf-8", errors="replace")
    surf_glass: dict[int, str] = {}
    cur_idx = -1
    for line in text.splitlines():
        s = line.strip()
        if s.upper().startswith("SURF "):
            try:
                cur_idx = int(s.split()[1])
            except ValueError:
                cur_idx = -1
        elif s.upper().startswith("GLAS ") and len(s.split()) >= 2:
            gname = aliases.get(s.split()[1].upper(), s.split()[1].upper())
            if gname in od.GLASS and "B" in od.GLASS[gname]:
                surf_glass[cur_idx] = gname
    for idx, gname in surf_glass.items():
        if 0 <= idx < len(lens.surfaces):
            surf = lens.surfaces[idx]
            if isinstance(surf.material_post, ol_materials.AbbeMaterial):
                gdata = od.GLASS[gname]
                surf.material_post = SellmeierMaterial(gname, tuple(gdata["B"]), tuple(gdata["C"]))
    return lens


def export_zmx_optiland(lens: Any, path: str | Path) -> Path:
    """Save an Optiland `Optic` to standard Zemax .zmx."""
    require_optiland()
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    save_zemax_file(lens, str(out))
    return out


def _zero_opd_intensity(obj: Any) -> float:
    """Remove only OPD phase. Retain signed complex exit fields for every state."""
    wd = obj.get_data(obj.fields[0], obj.wavelengths[0])
    valid = np.asarray(wd.intensity) > 0
    if wd.E_exits is None or not np.any(valid):
        raise ValueError("矢量 Strehl 需要有效的出瞳电场")
    # Sum coherently over rays, incoherently over Cartesian components and states.
    exit_fields = np.asarray(wd.E_exits, dtype=np.complex128)
    return float(np.sum(np.abs(exit_fields[:, valid, :].sum(axis=1))**2))


def _zoom_peak(obj: Any, *, image: bool = False, vectorial: bool = False) -> dict[str, Any]:
    """Locate the continuous FFT peak and measure its two first 1/e² crossings.

    Evaluate the same sampled pupils at fractional DFT bins. Padding only adds a
    phase to each complex amplitude, which cancels in the incoherent sum.
    """
    pupils = np.asarray(obj.pupils, dtype=np.complex128)
    psf = np.asarray(obj.psf)
    n, grid = pupils.shape[-1], psf.shape[0]
    modulus_ideal = float(np.sum(np.abs(pupils).sum(axis=(1, 2)) ** 2))
    ideal = _zero_opd_intensity(obj) if vectorial else modulus_ideal
    pupil_energy = float(np.sum(np.abs(pupils)**2))
    pitch = np.asarray(obj._get_pixel_pitch()[:2], dtype=float)
    if (not np.isfinite(ideal) or ideal <= 0 or not np.isfinite(psf).all()
            or not math.isfinite(pupil_energy) or pupil_energy <= 0
            or not np.isfinite(pitch).all() or np.any(pitch <= 0)):
        raise ValueError("瞳面无有效光线或像面采样无效")
    freq = (-2j * np.pi / grid) * np.arange(n)

    def intensity(x, y):
        ax, ay = np.exp(np.outer(x, freq)), np.exp(np.outer(y, freq))
        # Sum intensities, not fields, for orthogonal polarization components.
        return np.sum(np.abs((ay @ pupils) @ ax.T) ** 2, axis=0) / ideal

    iy, ix = np.unravel_index(np.argmax(psf), psf.shape)
    x, y = float(ix - grid // 2), float(iy - grid // 2)
    for level in range(4):
        offsets = np.arange(-6, 7) / 6.0 ** (level + 1)
        patch = intensity(x + offsets, y + offsets)
        row, col = np.unravel_index(np.argmax(patch), patch.shape)
        x += offsets[col]
        y += offsets[row]
    peak = float(patch[row, col])
    if peak <= 0 or abs(x) >= grid / 2 - 1 or abs(y) >= grid / 2 - 1:
        raise ValueError("PSF 峰值超出有效范围，请提高瞳面采样")
    # Use two 1D cuts through the refined peak. First find a bracket on each
    # side, then interpolate the crossing, without a huge zero-padded 2D FFT.
    step = grid / (n * 64)
    cut = np.arange(-n * 32, n * 32 + 1) * step
    center = len(cut) // 2
    target = peak * math.exp(-2)
    widths = []
    for axis in range(2):
        for radius in (192, center):
            t = cut[center-radius:center+radius+1]
            line = (intensity(x+t, [y]) if axis == 0 else intensity([x], y+t)).ravel()
            left = np.flatnonzero(line[:radius] <= target)
            right = np.flatnonzero(line[radius+1:] <= target)
            if len(left) and len(right):
                i, j = left[-1], radius+1+right[0]
                a = t[i] + step * (target-line[i]) / (line[i+1]-line[i])
                b = t[j] - step * (target-line[j]) / (line[j-1]-line[j])
                if max(abs(a + (x, y)[axis]), abs(b + (x, y)[axis])) >= grid / 2:
                    raise ValueError("PSF 主瓣越界，请提高瞳面采样")
                widths.append(float((b-a) * pitch[axis] / 2))
                break
        else:
            raise ValueError("PSF 未覆盖两侧 1/e² 边界，无法估算束腰")
    wx, wy = widths
    # Parseval: integrated unscaled DFT intensity = grid² * sum |P|² * dx * dy.
    raw_peak = peak * ideal
    per_power = raw_peak / (grid**2 * pupil_energy * float(pitch[0]*pitch[1]))
    out = dict(strehl=peak, strehl_raw=float(obj.strehl_ratio()),
               strehl_reference="zero_opd_vector" if vectorial else "same_amplitude_scalar",
               strehl_modulus=raw_peak/modulus_ideal, peak_i_per_trans_um2=per_power,
               waist_x_um=wx, waist_y_um=wy,
               waist_mean_um=math.sqrt(wx*wy), ellipticity=max(widths)/min(widths),
               peak_offset_um=(float(x*pitch[0]), float(y*pitch[1])),
               pixel_pitch_um=tuple(map(float, pitch)), grid_size=grid, pupil_samples=n)
    if image:
        # Sample the actual image, at a common physical pitch in both axes.
        half_width = min(2.8*max(widths), min((grid/2 - np.abs([x, y])) * pitch))
        extent = np.linspace(-half_width, half_width, 161)
        out["image"] = intensity(x+extent/pitch[0], y+extent/pitch[1]) / peak
        out["half_width_um"] = float(half_width)
    return out


def _aperture_transmission(obj):
    """Fraction of *incident pupil* power surviving all physical apertures."""
    data = obj.get_data(obj.fields[0], obj.wavelengths[0])
    intensity = np.asarray(data.intensity)
    valid = np.isfinite(intensity) & (intensity > 0)
    apod = obj.optic.apodization
    weights = np.ones_like(intensity) if apod is None else np.asarray(
        apod.get_intensity(obj.distribution.x, obj.distribution.y))
    total = float(weights.sum())
    if not math.isfinite(total) or total <= 0 or not valid.any():
        raise ValueError("瞳面无有效光功率")
    return float(weights[valid].sum()) / total


def scale_psf_power(spot, pupil_power_mw, transmission):
    """Parseval normalizes the PSF to unit transmitted power. Apply each loss once."""
    spot["coating_transmission"] = transmission["primary_t"]
    power = pupil_power_mw * spot["coating_transmission"] * spot["aperture_transmission"]
    spot["power_transmitted_mw"] = power
    spot["peak_i_mw_um2"] = power * spot["peak_i_per_trans_um2"]
    return power


def sample_psf(lens, field, wave_um, *, vectorial, rays, grid, image=False):
    """Adapt pupil resolution separately from focal-plane peak refinement."""
    if rays < 16 or grid < rays:
        raise ValueError("PSF 采样要求 grid ≥ rays ≥ 16")
    cls = ol_psf.VectorialFFTPSF if vectorial else ol_psf.FFTPSF
    last = None
    history = []
    # Resolve the high-NA exit field even for coarse initial grids.
    minimum = 128 if vectorial else 96
    sizes = [rays, max(minimum, math.ceil(1.5*rays)), max(minimum*3//2, 2*rays)]
    for n in sizes:
        obj = cls(lens, field=field, wavelength=wave_um, num_rays=n, grid_size=max(grid, 2*n))
        current = _zoom_peak(obj, vectorial=vectorial)
        current["aperture_transmission"] = _aperture_transmission(obj)
        history.append({k: current[k] for k in ("aperture_transmission", "pupil_samples", "grid_size", "strehl", "waist_x_um", "waist_y_um", "peak_i_per_trans_um2")})
        if last is not None:
            ds = abs(last["strehl"]-current["strehl"])
            dw = max(abs(last[k]/current[k]-1) for k in ("waist_x_um", "waist_y_um"))
            di = abs(last["peak_i_per_trans_um2"]/current["peak_i_per_trans_um2"]-1)
            dt = abs(last["aperture_transmission"]/current["aperture_transmission"]-1)
            stable = (last["strehl"] >= 0.80) == (current["strehl"] >= 0.80)
            if ds <= 0.005 and dw <= 0.01 and di <= 0.01 and dt <= 0.01 and stable:
                break
        # A sharply clipped beam needs more samples at its aperture boundary.
        if len(history) == 3 and current["aperture_transmission"] < 0.999 and n < 384:
            sizes.extend(k for k in (256, 384) if k > n)
        last = current
    else:
        stable = False
    if image:
        current.update(_zoom_peak(obj, image=True, vectorial=vectorial))
    current.update(converged=stable, delta_aperture_relative=dt, delta_strehl=ds, delta_waist_relative=dw, delta_peak_relative=di, sampling=history)
    return current


# ---- Full Optiland Analysis ----

def _trace_section(lens, meta, design):
    """Extract layout coordinates from the same Optiland model as the PSF."""
    faces, _ = _expand_for_optiland(design)
    surf = list(lens.surfaces)[1:]
    tags = meta["surface_map"]
    surfaces = []
    keep = [j for j, tag in enumerate(tags) if tag["type"] not in ("PHASE_WINCOMP", "PHASE_ZERNIKE")]
    for i, face in enumerate(faces):
        j = keep[i]
        front = surf[j]
        z = float(front.geometry.cs.z)
        if face.get("glass", "AIR") == "AIR" or j+1 >= len(surf):
            if tags[j]["type"] in ("STOP", "IMAGE", "ABBE_OBJECTIVE", "PARAXIAL", "ZERNIKE_PHASE"):
                surfaces.append(dict(z=z, ca=face["ca"]))
            continue
        back = surf[j+1]
        h = min(face["ca"], faces[i+1]["ca"])
        yy = np.linspace(-h, h, 101)
        points = []
        for surface, y in ((front, yy), (back, yy[::-1])):
            geom = surface.geometry
            zz = geom.cs.z + geom.sag(np.zeros_like(y), y)
            points.extend(zip(zz, geom.cs.y+y))
        surfaces.append(dict(edge=points, color="#c4dbea" if "SF" in face["glass"] else "#d2eee9"))
    v = np.linspace(-.98, .98, 9)
    lens.trace_generic(Hx=0., Hy=0., Px=v*0, Py=v, wavelength=meta["waves_um"][0])
    return dict(faces=surfaces, rays_z=[np.asarray(s.z).copy() for s in surf],
                rays_y=[np.asarray(s.y).copy() for s in surf])


def analyze_optiland(
    design: dict[str, Any],
    *,
    with_psf: bool = True,
    vectorial: bool = False,
    polarization: str = "H",
    apodize_gaussian: bool | None = None,
    psf_rays: int = 96,
    psf_grid: int = 256,
    with_ghosts: bool = False,
    psf_images: bool = False,
    agf_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Run full Optiland sequential optical analysis on a project design."""
    require_optiland()
    pol_use = polarization if vectorial else None
    lens, meta = build_optic(
        design,
        polarization=pol_use,
        apodize_gaussian=apodize_gaussian,
        agf_dirs=agf_dirs,
    )
    w1_um = meta["waves_um"][0]
    w1_nm = w1_um * 1e3

    # 1. Paraxial summary
    efl = float(np.asarray(lens.paraxial.f2()).item())
    fno = float(np.asarray(lens.paraxial.FNO()).item())
    na_img = 1.0 / (2.0 * abs(fno)) if abs(fno) > 1e-9 else 0.0
    total_len = float(sum(float(s.thickness) for s in lens.surfaces[1:-1] if np.isfinite(float(s.thickness))))

    paraxial = {
        "efl_mm": efl,
        "fno": fno,
        "na_image": na_img,
        "epd_mm": meta["epd_mm"],
        "total_length_mm": total_len,
    }

    # 2. Multi-field Spot Diagram & OPD Wavefront
    sd = ol_analysis.SpotDiagram(lens, fields="all", wavelengths=[w1_um], num_rings=6)
    rms_matrix = sd.rms_spot_radius()
    geo_matrix = sd.geometric_spot_radius()
    airy_um = float(sd.airy_radius(abs(fno), w1_um))

    wf = ol_wf.Wavefront(lens, fields="all", wavelengths=[w1_um], num_rays=12, remove_tilt=True)

    norm_fields = lens.fields.get_field_coords()
    max_field_deg = float(lens.fields.max_field)
    fields_out: list[dict[str, Any]] = []

    for fi, (hx, hy) in enumerate(norm_fields):
        rms_um = float(np.asarray(rms_matrix[fi][0]).item()) * 1e3
        geo_um = float(np.asarray(geo_matrix[fi][0]).item()) * 1e3
        wd = wf.get_data((hx, hy), w1_um)
        opd_arr = np.asarray(wd.opd, dtype=float)
        inten = np.asarray(wd.intensity, dtype=float)
        valid = np.isfinite(opd_arr) & (inten > 0)
        if np.any(valid):
            w_int = inten[valid]
            mean_opd = float(np.sum(w_int * opd_arr[valid]) / np.sum(w_int))
            opd_rms = float(math.sqrt(np.sum(w_int * (opd_arr[valid] - mean_opd) ** 2) / np.sum(w_int)))
        else:
            opd_rms = float("nan")
        strehl_m = float(math.exp(-((2.0 * math.pi * opd_rms) ** 2))) if np.isfinite(opd_rms) else 0.0

        # Chief ray & paraxial ideal height -> distortion
        chief = lens.trace_generic(Hx=hx, Hy=hy, Px=0.0, Py=0.0, wavelength=w1_um)
        cx_mm = float(np.asarray(chief.x).item())
        cy_mm = float(np.asarray(chief.y).item())
        fx_deg = hx * max_field_deg
        fy_deg = hy * max_field_deg
        # Paraxial f*tan(theta) reference (sign follows EFL convention)
        ideal_x_mm = abs(efl) * math.tan(math.radians(fx_deg)) * (1.0 if cx_mm * fx_deg >= 0 else -1.0)
        ideal_y_mm = abs(efl) * math.tan(math.radians(fy_deg)) * (1.0 if cy_mm * fy_deg >= 0 else -1.0)
        dist_x_um = (cx_mm - ideal_x_mm) * 1e3
        dist_y_um = (cy_mm - ideal_y_mm) * 1e3
        r_ideal = math.hypot(ideal_x_mm, ideal_y_mm)
        dist_pct = (math.hypot(dist_x_um, dist_y_um) * 1e-3 / r_ideal * 100.0) if r_ideal > 1e-6 else 0.0

        fields_out.append({
            "hx": float(hx),
            "hy": float(hy),
            "field_x_deg": float(fx_deg),
            "field_y_deg": float(fy_deg),
            "rms_um": rms_um,
            "geo_um": geo_um,
            "airy_um": airy_um,
            "opd_rms_waves": opd_rms,
            "strehl_marechal": strehl_m,
            "chief_x_mm": cx_mm,
            "chief_y_mm": cy_mm,
            "ideal_x_mm": ideal_x_mm,
            "ideal_y_mm": ideal_y_mm,
            "distortion_x_um": dist_x_um,
            "distortion_y_um": dist_y_um,
            "distortion_pct": dist_pct,
        })

    # 3. Noll Zernike decomposition on axis (and edge field if multi-field)
    z0 = ol_wf.ZernikeOPD(lens, field=(0.0, 0.0), wavelength=w1_um, num_rings=10, zernike_type="noll", num_terms=15)
    zernike_axis = {i + 1: float(z0.coeffs[i]) for i in range(len(z0.coeffs))}

    # 4. Scalar or Vectorial FFT PSF on axis
    psf_res: dict[str, Any] | None = None
    if with_psf:
        psf_res = sample_psf(lens, (0., 0.), w1_um, vectorial=vectorial,
                             rays=psf_rays, grid=psf_grid, image=psf_images)
        psf_res.update(mode="vectorial" if vectorial else "scalar", polarization=pol_use or "unpolarized")
        if not psf_res["converged"]:
            meta["notes"].append("轴上 PSF 采样未收敛，请提高瞳面采样后复核")
        if psf_images:
            edge = max(norm_fields, key=lambda f: math.hypot(*f))
            if math.hypot(*edge) > 0:
                psf_res["edge"] = sample_psf(lens, edge, w1_um, vectorial=vectorial,
                                              rays=psf_rays, grid=psf_grid, image=True)
                psf_res["edge"]["angle_deg"] = float(math.hypot(*edge) * max_field_deg)
                if not psf_res["edge"]["converged"]:
                    meta["notes"].append("边缘 PSF 采样未收敛，请提高瞳面采样后复核")

    # 5. Chromatic shift & Lateral color when multiple wavelengths exist
    chromatic: dict[str, Any] = {"axial_shift_um": 0.0, "lateral_color_um": 0.0}
    if len(meta["waves_um"]) >= 2:
        w2_um = meta["waves_um"][1]
        # Exact paraxial back-focus difference between wave1 and wave2
        def _bf_mm(w_um: float) -> float:
            y, u = lens.paraxial.trace_generic(y=meta["epd_mm"] / 2.0, u=0.0, z=-10.0, wavelength=w_um)
            y_img = float(np.asarray(y[-1]).item())
            u_img = float(np.asarray(u[-1]).item())
            return -y_img / u_img if abs(u_img) > 1e-12 else 0.0

        chromatic["axial_shift_um"] = (_bf_mm(w2_um) - _bf_mm(w1_um)) * 1e3
        if max_field_deg > 1e-6:
            c1 = lens.trace_generic(Hx=0.0, Hy=1.0, Px=0.0, Py=0.0, wavelength=w1_um)
            c2 = lens.trace_generic(Hx=0.0, Hy=1.0, Px=0.0, Py=0.0, wavelength=w2_um)
            chromatic["lateral_color_um"] = (float(np.asarray(c2.y).item()) - float(np.asarray(c1.y).item())) * 1e3

    # 6. Optional Ghost Reflection Analysis
    ghosts_out: list[dict[str, Any]] | None = None
    if with_ghosts:
        with np.errstate(divide="ignore", invalid="ignore"):
            gh = ol_analysis.GhostAnalysis(lens, field=(0.0, 0.0), wavelength=w1_um, num_rings=6)
        ghosts_out = []
        for idx_g, pair in enumerate(gh.data["surfaces"]):
            fshift = float(gh.data["focus_shift"][idx_g])
            rms_g = float(gh.data["rms_radius"][idx_g])
            irr_g = float(gh.data["irradiance"][idx_g])
            efrac = float(gh.data["energy_fraction"][idx_g])
            if not (math.isfinite(fshift) and math.isfinite(rms_g)):
                continue
            # Hazard if ghost focuses within 2 mm of atom plane or has tight spot < 0.2 mm
            hazard = (abs(fshift) < 2.0) or (rms_g < 0.2)
            ghosts_out.append({
                "surfaces": tuple(int(x) for x in pair),
                "focus_shift_mm": fshift,
                "rms_radius_mm": rms_g,
                "energy_fraction": efrac,
                "irradiance": irr_g,
                "hazard": hazard,
            })
        ghosts_out.sort(key=lambda g: abs(g["focus_shift_mm"]))

    # 7. Effective waist & Rb-87 trap quick readout
    w_eff_um = psf_res["waist_mean_um"] if psf_res is not None else max(airy_um / 1.22, fields_out[0]["rms_um"])
    strehl_eff = psf_res["strehl"] if psf_res is not None else fields_out[0]["strehl_marechal"]
    power = float(design.get("powerMw", 1.5))
    pupil_power = power * meta["pupil"]["clip_transmission"]
    if psf_res is not None:
        for spot in [psf_res] + ([psf_res["edge"]] if "edge" in psf_res else []):
            scale_psf_power(spot, pupil_power, meta["transmission"])
    if psf_res is not None and w1_nm > 796 and abs(w1_nm-794.98) >= 2.0:
        # Keep the workbench's Rb-87 validity range and legacy summary keys.
        rb87 = calc_dipole_trap("Rb87", w1_nm, psf_res["power_transmitted_mw"], psf_res["waist_x_um"],
                                psf_res["waist_y_um"], peak_i_mw_um2=psf_res["peak_i_mw_um2"])
        if rb87["valid"]:
            rb87.update(waist_um=w_eff_um, z_rayleigh_um=rb87["zR_um"], gamma_sc=rb87["gamma_sc_s"])
    else:
        aperture_t = psf_res["aperture_transmission"] if psf_res else _aperture_transmission(wf)
        transmitted = pupil_power * meta["transmission"]["primary_t"] * aperture_t
        rb87 = od.calc_rb87_trap(w1_nm, transmitted, w_eff_um, strehl_eff)

    return {
        "engine": f"optiland-{optiland_version()}",
        "source_design": od.snapshot_design(design),
        "name": design.get("name", "ColdAtomOptic"),
        "wave_nm": w1_nm,
        "waves_nm": [w * 1e3 for w in meta["waves_um"]],
        "paraxial": paraxial,
        "pupil": meta["pupil"],
        "transmission": meta["transmission"],
        "fields": fields_out,
        "zernike_axis_noll": zernike_axis,
        "psf": psf_res,
        "chromatic": chromatic,
        "ghosts": ghosts_out,
        "w_eff_um": w_eff_um,
        "strehl_eff": strehl_eff,
        "rb87": rb87,
        "notes": meta["notes"],
        "surface_map": meta["surface_map"],
        "section": _trace_section(lens, meta, design) if psf_images else None,
    }


# Older Optiland builds without residual blocks can still use their scalar RMS operand.
if OPTILAND_AVAILABLE and hasattr(ol_opt.OptimizationProblem, "add_residual_block"):
    from optiland.distribution import create_distribution
    from optiland.optimization.block import BundleRequest, ResidualBlock

    class _SpotResiduals(ResidualBlock):
        """Expose the Jacobian of each ray displacement without changing the weighted RMS² objective."""

        def __init__(self, lens: Any, wave_um: float, hx: float, hy: float, rings: int, weight: float):
            pupil = create_distribution("hexapolar")
            pupil.generate_points(rings)
            self.request = BundleRequest(lens, wave_um, hx, hy, pupil.x, pupil.y)
            self.scale = weight / math.sqrt(self.request.size)

        def trace_requests(self):
            return [self.request]

        def size(self):
            return 2 * self.request.size

        def residuals(self, context):
            x, y = context.read(self.request, "x"), context.read(self.request, "y")
            return be.concatenate([x - be.mean(x), y - be.mean(y)]) * self.scale

        def describe(self):
            return {"kind": "spot", "reference": "centroid", "rays": self.request.size}
else:
    _SpotResiduals = None


def optimize_optiland(
    design: dict[str, Any],
    *,
    allow_curv: bool | None = None,
    allow_conic: bool | None = None,
    allow_asphere: bool | None = None,
    target_efl_mm: float | None = None,
    use_merit_editor: bool = True,
    with_analysis: bool = True,
    maxiter: int = 200,
    agf_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Optimize V-marked variables for Optiland's weighted spot objective and optional wavefront/EFL terms."""
    from optics_aberration import apply_variable_vector, get_variable_specs

    require_optiland()
    out_design = copy.deepcopy(design)
    specs = get_variable_specs(out_design, allow_curv, allow_conic, allow_asphere, use_merit_editor=use_merit_editor)
    aspheres = [s for s in specs if s["attr"].startswith("asph:")]
    # Allocate the requested polynomial orders before compiling even a previously spherical surface.
    apply_variable_vector(out_design, aspheres, np.array([s["x0"] for s in aspheres]))
    lens, meta = build_optic(out_design, agf_dirs=agf_dirs)
    w_info = od.resolve_wavelengths(out_design)
    field_defs = od.resolve_fields(out_design)

    me = out_design.get("meritEditor") if (use_merit_editor and isinstance(out_design.get("meritEditor"), dict)) else {}
    me_rows = me.get("rows") if me.get("mode") == "quick" and isinstance(me.get("rows"), list) else []

    problem = ol_opt.OptimizationProblem()
    norm_fields = lens.fields.get_field_coords()
    use_wavefront = any(isinstance(r, dict) and r.get("key") in ("opdRms", "polyOpd") and float(r.get("weight", 0)) > 0 for r in me_rows)

    for w_item in w_info["list"]:
        w_um = float(w_item["nm"]) * 1e-3
        w_wt = max(0.0, float(w_item.get("weight", 1.0)))
        if w_wt <= 0.0:
            continue
        for fi, (hx, hy) in enumerate(norm_fields):
            f_wt = max(0.0, float(field_defs[fi].get("weight", 1.0))) if fi < len(field_defs) else 1.0
            if f_wt <= 0.0:
                continue
            base_w = (2.0 if (hx == 0.0 and hy == 0.0) else 1.0) * math.sqrt(w_wt * f_wt)
            if _SpotResiduals is not None:
                problem.add_residual_block(_SpotResiduals(lens, w_um, float(hx), float(hy), 6, base_w))
            else:
                problem.add_operand(
                    operand_type="rms_spot_size", target=0.0, weight=base_w,
                    input_data={"optic": lens, "surface_number": -1, "Hx": float(hx), "Hy": float(hy),
                                "num_rays": 6, "wavelength": w_um, "distribution": "hexapolar"},
                )
            if use_wavefront and w_item["primary"] and fi in (0, len(norm_fields) - 1):
                problem.add_operand(
                    operand_type="rms_wavefront",
                    target=0.0,
                    weight=base_w * 0.5,
                    input_data={
                        "optic": lens,
                        "Hx": float(hx),
                        "Hy": float(hy),
                        "num_rays": 6,
                        "wavelength": w_um,
                        "distribution": "hexapolar",
                    },
                )

    efl_target = target_efl_mm
    efl_weight = 0.5
    if efl_target is None:
        for r in me_rows:
            if isinstance(r, dict) and r.get("key") == "effl" and float(r.get("weight", 0)) > 0:
                efl_target = float(r.get("target"))
                efl_weight = max(0.1, math.sqrt(float(r.get("weight", 1.0))))
                break
    if efl_target is not None:
        problem.add_operand(
            operand_type="f2",
            target=float(efl_target),
            weight=efl_weight,
            input_data={"optic": lens},
        )

    # Keep bounds in physical units. Optiland applies its own scaling to each variable.
    signs = []
    for spec in specs:
        ci, attr = spec["ci"], spec["attr"]
        surfaces = meta["component_surfaces"].get(ci)
        if not surfaces:
            raise ValueError(f"找不到第 {ci + 1} 行元件在 Optiland 中的表面")
        surf_idx = surfaces[0]
        sign = 1
        extra = {}
        if attr == "d":
            var_type, surf_idx = "thickness", surfaces[-1]
        elif attr.startswith("curv:"):
            var_type = "reciprocal_radius"
            if attr == "curv:r1" and od.resolve_part(out_design["components"][ci]).get("reversed"):
                surf_idx, sign = surfaces[-1], -1
        elif attr.startswith("asph:"):
            var_type = "asphere_coeff"
            extra["coeff_number"] = int(attr.split(":")[1]) + 1  # Optiland starts at A2.
        elif attr == "conic":
            var_type = "conic"
        else:
            raise ValueError(f"不支持的 Optiland 变量 {attr}")
        lb, ub = spec["lb"], spec["ub"]
        if sign < 0:
            lb, ub = -ub, -lb
        problem.add_variable(lens, var_type, surface_number=surf_idx, min_val=lb, max_val=ub, **extra)
        signs.append(sign)

    merit_before = float(problem.sum_squared())
    optimizer = ol_opt.LeastSquares(problem)
    res = optimizer.optimize(method_choice="trf", tol=1e-8, maxiter=maxiter, x_scale="jac")
    merit_after = float(problem.sum_squared())
    values = np.array([sign * float(var.variable.get_value())
                       for sign, var in zip(signs, problem.variables, strict=True)])
    if not np.isfinite(values).all() or not all(map(math.isfinite, (merit_before, merit_after))):
        raise ValueError("Optiland 优化返回了非有限数值，请检查变量和光线遮挡")
    apply_variable_vector(out_design, specs, values)
    return {
        "design": out_design,
        "analysis": analyze_optiland(out_design, with_psf=True, agf_dirs=agf_dirs) if with_analysis else None,
        "n_vars": len(specs),
        "merit_before": merit_before,
        "merit_after": merit_after,
        "success": bool(res.success),
        "nfev": int(res.nfev),
    }


def tolerance_optiland(
    design: dict[str, Any],
    *,
    grade: str = "standard",
    n_trials: int = 30,
    seed: int = 42,
    agf_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Run Optiland native Sensitivity + Monte Carlo tolerancing with back-focus compensator."""
    require_optiland()
    lens, meta = build_optic(design, agf_dirs=agf_dirs)
    w1_um = meta["waves_um"][0]

    # Grade tolerances (thickness mm, tilt rad)
    grades = {
        "commercial": (0.20, math.radians(0.15)),
        "standard": (0.10, math.radians(0.08)),
        "precision": (0.04, math.radians(0.03)),
    }
    t_tol, tilt_rad = grades.get(grade, grades["standard"])

    tol = ol_tol.Tolerancing(lens)
    tol.add_operand(
        operand_type="rms_spot_size",
        input_data={
            "optic": lens,
            "surface_number": -1,
            "Hx": 0.0,
            "Hy": 0.0,
            "num_rays": 6,
            "wavelength": w1_um,
            "distribution": "hexapolar",
        },
    )

    from optiland.tolerancing.perturbation import DistributionSampler

    n_surfs = len(lens.surfaces)
    # Perturb interior real surfaces (exclude object=0, image=n-1, and last air gap used as compensator)
    comp_idx = n_surfs - 2
    for s_idx in range(1, comp_idx):
        tol.add_perturbation(
            "thickness",
            sampler=DistributionSampler(
                "normal",
                loc=float(lens.surfaces[s_idx].thickness),
                scale=t_tol / 2.0,
                seed=seed + s_idx * 2,
            ),
            surface_number=s_idx,
        )
        tol.add_perturbation(
            "tilt",
            sampler=DistributionSampler(
                "normal",
                loc=0.0,
                scale=tilt_rad / 2.0,
                seed=seed + s_idx * 2 + 1,
            ),
            surface_number=s_idx,
            axis="x",
        )

    from optiland.tolerancing.monte_carlo import MonteCarlo

    tol.add_compensator("thickness", surface_number=comp_idx)

    mc = MonteCarlo(tol)
    mc.run(num_iterations=int(n_trials))
    res_df = mc.get_results() if hasattr(mc, "get_results") else mc.results
    op_cols = [c for c in res_df.columns if str(c).startswith("0:")]
    op_col = op_cols[0] if op_cols else res_df.columns[-1]
    vals_mm = np.asarray(res_df[op_col], dtype=float)
    vals_um = vals_mm * 1e3
    comp_cols = [c for c in res_df.columns if str(c).startswith("C0:")]
    comp_std_mm = float(np.std(np.asarray(res_df[comp_cols[0]], dtype=float))) if comp_cols else 0.0

    return {
        "engine": f"optiland-{optiland_version()}",
        "grade": grade,
        "n_trials": int(n_trials),
        "rms_median_um": float(np.median(vals_um)),
        "rms_p95_um": float(np.percentile(vals_um, 95)),
        "rms_max_um": float(np.max(vals_um)),
        "comp_shift_std_mm": comp_std_mm,
        "rms_vals_um": vals_um.tolist(),
    }
