"""Sequential optical design estimates for neutral-atom diagrams.

The models include thick lenses, equivalent plates, an ideal compensated
objective, Gaussian ABCD propagation, sampled rays, scalar diffraction and
tolerance studies. External ZMX exchange supports a sequential subset only.
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import re
import sys
from pathlib import Path
from typing import Any

import numpy as np
from scipy.optimize import least_squares

from optics_trap import calc_dipole_trap

ROOT = Path(__file__).resolve().parent
EDITOR = ROOT / "editor"
OUT_DIR = ROOT / "build" / "design"

from optics_glass import (  # noqa: E402
    CATALOG as CATALOG,
    COATINGS as COATINGS,
    GLASS as GLASS,
    PRESETS as PRESETS,
    SOURCES as SOURCES,
    _SurfaceList as _SurfaceList,
    compute_transmission as compute_transmission,
    eval_glass_record as eval_glass_record,
    list_glasses as list_glasses,
    parse_agf as parse_agf,
    read_agf as read_agf,
    refractive_index as refractive_index,
    surface_index as surface_index,
    surface_reflectance as surface_reflectance,
    use_custom_glasses as use_custom_glasses,
)


def resolve_part(comp: dict[str, Any]) -> dict[str, Any]:
    part = comp.get("part", "")
    if part and part not in CATALOG and not any(k in comp for k in ("r1", "f", "g", "glass", "surfaces")):
        raise ValueError(f"器件库没有型号 {part}，请提供完整处方")
    base = CATALOG.get(part, {}) if part else {}
    return {**base, **comp}


def expand_surfaces(design: dict[str, Any], *, normalize_stop: bool = True) -> list[dict[str, Any]]:
    """Expand component-level LDE into sequential optical surfaces with global z."""
    surfs: list[dict[str, Any]] = []
    z = 0.0
    for ci, raw in enumerate(design.get("components", [])):
        c = resolve_part(raw)
        cid = c.get("id", f"S{ci}")
        label = c.get("label", cid)
        d_after = float(c.get("d", 0.0))
        ca = float(c.get("ca", 12.0))
        kind = c.get("kind", "STOP")
        dx = float(c.get("decenterX", 0.0))
        dy = float(c.get("decenterY", 0.0))
        tx = float(c.get("tiltXDeg", 0.0))
        ty = float(c.get("tiltYDeg", 0.0))
        pert_elem = {"decenterX": dx, "decenterY": dy, "tiltXDeg": tx, "tiltYDeg": ty, "deltaN": float(c.get("deltaN", 0.0))}
        pert_s1 = {
            **pert_elem,
            "deltaR": float(c.get("deltaR", 0.0)),
            "tirrWaves": float(c.get("tirrWaves", 0.0)),
            "tirrAngle": float(c.get("tirrAngle", 0.0)),
            "surfTiltX": float(c.get("surfTiltX", 0.0)),
            "surfTiltY": float(c.get("surfTiltY", 0.0)),
        }
        pert = pert_elem

        if kind in ("STOP", "IMAGE"):
            surfs.append({
                "ci": ci, "id": cid, "label": label, "surfType": kind,
                "R": 0.0, "d": d_after, "glass": "AIR", "ca": ca, "z": z,
                "isStop": (kind == "STOP" and c.get("isStop") is not False), "isImage": kind == "IMAGE",
                "part": c.get("part", ""), **pert,
            })
            z += d_after
        elif kind == "DOUBLET":
            rev = bool(c.get("reversed", False))
            r1 = -float(c.get("r3", 0.0)) if rev else float(c.get("r1", 0.0))
            r2 = -float(c.get("r2", 0.0)) if rev else float(c.get("r2", 0.0))
            r3 = -float(c.get("r1", 0.0)) if rev else float(c.get("r3", 0.0))
            t1 = float(c.get("t2", 2.2)) if rev else float(c.get("t1", 5.0))
            t2 = float(c.get("t1", 5.0)) if rev else float(c.get("t2", 2.2))
            g1 = c.get("g2", "N-SF6HT") if rev else c.get("g1", "N-BAF10")
            g2 = c.get("g1", "N-BAF10") if rev else c.get("g2", "N-SF6HT")
            stop_sub = int(c.get("stopSubIndex", 0)) if c.get("isStop") else -1
            surfs.append({"ci": ci, "id": cid, "label": f"{label} (S1)", "surfType": "STANDARD",
                          "R": r1, "d": t1, "glass": g1, "ca": ca, "z": z, **({"isStop": True} if stop_sub == 0 else {}), "part": c.get("part", ""), **pert_s1})
            z += t1
            surfs.append({"ci": ci, "id": cid, "label": f"{label} (胶合)", "surfType": "STANDARD",
                          "R": r2, "d": t2, "glass": g2, "ca": ca, "z": z, **({"isStop": True} if stop_sub == 1 else {}), "part": c.get("part", ""), **pert})
            z += t2
            surfs.append({"ci": ci, "id": cid, "label": f"{label} (S3)", "surfType": "STANDARD",
                          "R": r3, "d": d_after, "glass": "AIR", "ca": ca, "z": z, **({"isStop": True} if stop_sub == 2 else {}), "part": c.get("part", ""), **pert})
            z += d_after
        elif kind == "SINGLET":
            rev = bool(c.get("reversed", False))
            r1 = -float(c.get("r2", 0.0)) if rev else float(c.get("r1", 0.0))
            r2 = -float(c.get("r1", 0.0)) if rev else float(c.get("r2", 0.0))
            t1 = float(c.get("t1", c.get("t", 3.2)))
            g1 = c.get("g1", c.get("g", "N-BK7"))
            stop_sub = int(c.get("stopSubIndex", 0)) if c.get("isStop") else -1
            surfs.append({"ci": ci, "id": cid, "label": f"{label} (S1)", "surfType": "STANDARD",
                          "R": r1, "d": t1, "glass": g1, "ca": ca, "z": z, **({"isStop": True} if stop_sub == 0 else {}), "part": c.get("part", ""), **pert_s1})
            z += t1
            surfs.append({"ci": ci, "id": cid, "label": f"{label} (S2)", "surfType": "STANDARD",
                          "R": r2, "d": d_after, "glass": "AIR", "ca": ca, "z": z, **({"isStop": True} if stop_sub == 1 else {}), "part": c.get("part", ""), **pert})
            z += d_after
        elif kind in ("WINDOW", "PLATE"):
            t = float(c.get("t", 4.0))
            g = c.get("g", "F_SILICA")
            stop_sub = int(c.get("stopSubIndex", 0)) if c.get("isStop") else -1
            surfs.append({"ci": ci, "id": cid, "label": f"{label} (前)", "surfType": "STANDARD",
                          "R": 0.0, "d": t, "glass": g, "ca": ca, "z": z, **({"isStop": True} if stop_sub == 0 else {}), "part": c.get("part", ""), **pert_s1})
            z += t
            surfs.append({"ci": ci, "id": cid, "label": f"{label} (后)", "surfType": "STANDARD",
                          "R": 0.0, "d": d_after, "glass": "AIR", "ca": ca, "z": z, **({"isStop": True} if stop_sub == 1 else {}), "part": c.get("part", ""), **pert})
            z += d_after
        elif kind in ("OBJECTIVE", "PARAXIAL"):
            f = float(c.get("f", 20.0))
            na = float(c.get("na", min(0.85, ca / max(1.0, f))))
            surfs.append({
                "ci": ci, "id": cid, "label": label, "surfType": kind,
                "R": 0.0, "d": d_after, "glass": "AIR", "ca": ca, "z": z,
                "f": f, "na": na, **({"isStop": True} if c.get("isStop") else {}),
                "compThickness": float(c.get("compThickness", 0.0)),
                "compGlass": c.get("compGlass", "F_SILICA"),
                "part": c.get("part", ""), **pert,
            })
            z += d_after
        elif kind == "REAL_OBJECTIVE":
            sub_surfs = c.get("surfaces") or []
            if not sub_surfs:
                raise ValueError(f"REAL_OBJECTIVE {cid} 缺少 surfaces 处方列表")
            rev = bool(c.get("reversed", False))
            items = list(reversed(sub_surfs)) if rev else list(sub_surfs)
            for si, ss in enumerate(items):
                is_last_sub = si == len(items) - 1
                r_val = -float(ss.get("R", 0.0)) if rev else float(ss.get("R", 0.0))
                # On reversal the gap following a face is the gap that preceded it.
                gap = sub_surfs[-si-2] if rev and not is_last_sub else ss
                d_val = d_after if is_last_sub else float(gap.get("d", 0.0))
                g_val = "AIR" if is_last_sub else gap.get("glass", "AIR")
                asph_val = [(-1 if rev else 1) * float(v) for v in ss.get("asphere", [])]
                st = ss.get("surfType", "EVENASPH" if asph_val else "STANDARD")
                is_sub_stop = bool(ss.get("isStop", False)) or (bool(c.get("isStop", False)) and si == int(c.get("stopSubIndex", 0)))
                surfs.append({
                    "ci": ci, "id": f"{cid}_{si+1}",
                    "label": ss.get("label", f"{label} S{si+1}"),
                    "surfType": st, "R": r_val, "d": d_val, "glass": g_val,
                    "ca": float(ss.get("ca", ca)), "z": z,
                    "conic": float(ss.get("conic", 0.0)), "asphere": asph_val,
                    **{key: ss[key] for key in ("coating", "coatingR") if key in ss},
                    **({"isStop": True} if is_sub_stop else {}),
                    "part": c.get("part", ""), **(pert_s1 if si == 0 else pert),
                })
                z += d_val
            group = surfs[-len(items):]
            for front, back in zip(group, group[1:]):
                # Check both the glass and intervening air over their common clear aperture.
                y = np.linspace(0., min(front["ca"], back["ca"]), 129)
                def sag(face):
                    c = 1/face["R"] if face["R"] else 0.
                    if np.any((1+face["conic"])*(c*y)**2 > 1):
                        raise ValueError(f"{face['id']} 通光口径超出圆锥面定义范围")
                    return _surface_sag_and_grad(0., y, c, face["conic"], face["asphere"])[0]
                if np.any(front["d"] + sag(back) - sag(front) < -1e-9):
                    raise ValueError(f"{front['id']} 与 {back['id']} 在通光口径内相交，请核对半径和间距")
        elif kind == "SURFACE":
            asph = [float(v) for v in (c.get("asphere") or [])]
            has_asph = any(abs(v) > 0 for v in asph)
            st = "EVENASPH" if (c.get("surfType") == "EVENASPH" or has_asph) else c.get("surfType", "STANDARD")
            surfs.append({
                "ci": ci, "id": cid, "label": label,
                "surfType": st,
                "R": float(c.get("R", c.get("r", 0.0))),
                "d": d_after, "glass": c.get("glass", c.get("g", "AIR")),
                "ca": ca, "z": z, "conic": float(c.get("conic", 0.0)),
                "asphere": asph, **({"isStop": True} if c.get("isStop") else {}),
                "part": c.get("part", ""), **pert_s1,
            })
            z += d_after
        else:
            raise ValueError(f"尚不支持元件类型 {kind}")
    if normalize_stop:
        stop_candidates = [idx for idx, s in enumerate(surfs) if s.get("isStop") and not s.get("isImage")]
        if not stop_candidates and len(surfs) >= 2 and not surfs[0].get("isImage"):
            surfs[0]["isStop"] = True
        elif len(stop_candidates) > 1:
            chosen = next((idx for idx in stop_candidates if surfs[idx]["surfType"] != "STOP"), stop_candidates[0])
            for idx, s in enumerate(surfs):
                if idx == chosen:
                    s["isStop"] = True
                elif "isStop" in s:
                    s["isStop"] = False
    for surf in surfs:
        if surf["surfType"] not in {"STOP", "IMAGE", "OBJECTIVE", "PARAXIAL", "STANDARD", "EVENASPH"}:
            raise ValueError(f"尚不支持表面类型 {surf['surfType']}")
        if not all(math.isfinite(v) for v in [surf["R"], surf["d"], surf["ca"], surf.get("conic", 0), *surf.get("asphere", [])]) or surf["ca"] <= 0 or surf.get("f") == 0 or not math.isfinite(surf.get("f", 1)):
            raise ValueError(f"请检查 {surf['id']} 的曲率、口径与间距")
    custom = design.get("customGlasses")
    if custom:
        return _SurfaceList(surfs, custom)
    return surfs


def surface_sag(face: dict[str, Any], r: float) -> float:
    """Exact even-asphere + conic surface sag z(r) in mm (NaN outside conic domain)."""
    R = float(face.get("R", 0.0))
    c = (1.0 / R) if abs(R) > 1e-9 else 0.0
    k = float(face.get("conic", 0.0))
    arg = 1.0 - (1.0 + k) * c * c * r * r
    if arg < 0.0:
        return math.nan
    sag = c * r * r / (1.0 + math.sqrt(arg))
    for j, a in enumerate(face.get("asphere", [])):
        if a:
            sag += float(a) * (r ** (4 + 2 * j))
    return sag


def paraxial_efl(surfs: list[dict[str, Any]], wave_nm: float) -> float:
    """Image-space EFL in mm for a centered refractive train, using (y, n*u)."""
    with use_custom_glasses(getattr(surfs, "custom_glasses", None)):
        return _paraxial_efl(surfs, wave_nm)


def _paraxial_efl(surfs: list[dict[str, Any]], wave_nm: float) -> float:
    y, nu, n = 1.0, 0.0, 1.0
    for s in surfs:
        if s["glass"] == "MIRROR" or s["surfType"] not in ("STANDARD", "EVENASPH", "STOP", "IMAGE"):
            raise ValueError("Expected centered refracting surfaces")
        if s["surfType"] in ("STANDARD", "EVENASPH"):
            after = surface_index(s, wave_nm)
            if s["R"]:
                nu -= y * (after - n) / s["R"]
            n = after
        y += s["d"] * nu / n
    return -n / nu if nu else math.inf


def paraxial_efl_general(surfs: list[dict[str, Any]], wave_nm: float) -> float:
    """Image-space EFL in mm including ideal PARAXIAL / OBJECTIVE surfaces."""
    with use_custom_glasses(getattr(surfs, "custom_glasses", None)):
        return _paraxial_efl_general(surfs, wave_nm)


def _paraxial_efl_general(surfs: list[dict[str, Any]], wave_nm: float) -> float:
    y, nu, n = 1.0, 0.0, 1.0
    for i, s in enumerate(surfs):
        if s["surfType"] in ("OBJECTIVE", "PARAXIAL"):
            nu -= y / max(1e-6, float(s.get("f", 20.0)))
        else:
            after = surface_index(s, wave_nm)
            if abs(float(s.get("R", 0.0))) > 1e-9:
                nu -= y * (after - n) / float(s["R"])
            n = after
        if i + 1 < len(surfs):
            y += float(s.get("d", 0.0)) * nu / n
    return -n / nu if abs(nu) > 1e-12 else math.inf


def paraxial_bfl(surfs: list[dict[str, Any]], wave_nm: float) -> float:
    """Image-space BFL in mm from the last optical surface vertex to the paraxial image."""
    with use_custom_glasses(getattr(surfs, "custom_glasses", None)):
        return _paraxial_bfl(surfs, wave_nm)


def _paraxial_bfl(surfs: list[dict[str, Any]], wave_nm: float) -> float:
    if len(surfs) < 2:
        return math.inf
    y, nu, n = 1.0, 0.0, 1.0
    for i, s in enumerate(surfs[:-1]):
        if s["surfType"] in ("OBJECTIVE", "PARAXIAL"):
            nu -= y / max(1e-6, float(s.get("f", 20.0)))
        else:
            after = surface_index(s, wave_nm)
            if abs(float(s.get("R", 0.0))) > 1e-9:
                nu -= y * (after - n) / float(s["R"])
            n = after
        if i < len(surfs) - 2:
            y += float(s.get("d", 0.0)) * nu / n
    return (-n * y) / nu if abs(nu) > 1e-12 else math.inf


def geometry_metrics(surfs: list[dict[str, Any]]) -> dict[str, float | None]:
    """Compute MNCA (min air), MNCG (min center glass), MNEG (min edge glass) in mm."""
    min_air = math.inf
    min_gc = math.inf
    min_ge = math.inf
    has_air = False
    has_glass = False
    for i, s in enumerate(surfs[:-1]):
        d = float(s.get("d", 0.0))
        g = s.get("glass", "AIR")
        if not g or g in ("AIR", "MIRROR"):
            has_air = True
            min_air = min(min_air, d)
        else:
            has_glass = True
            min_gc = min(min_gc, d)
            nxt = surfs[i + 1]
            ca = min(float(s.get("ca", 0.0)), float(nxt.get("ca", 0.0)))
            s1 = surface_sag(s, ca)
            s2 = surface_sag(nxt, ca)
            edge = (d + s2 - s1) if (math.isfinite(s1) and math.isfinite(s2)) else -math.inf
            min_ge = min(min_ge, edge)
    return {
        "min_air_mm": min_air if has_air else None,
        "min_glass_center_mm": min_gc if has_glass else None,
        "min_glass_edge_mm": (min_ge if math.isfinite(min_ge) else -999.0) if has_glass else None,
    }


def trace_gaussian(surfs: list[dict[str, Any]], wave_nm: float, w0_mm: float,
                   z0_mm: float = 0.0, m2: float = 1.0) -> dict[str, Any]:
    """Complex-q reduced-angle ABCD Gaussian propagation."""
    with use_custom_glasses(getattr(surfs, "custom_glasses", None)):
        return _trace_gaussian(surfs, wave_nm, w0_mm, z0_mm, m2)


def _trace_gaussian(surfs: list[dict[str, Any]], wave_nm: float, w0_mm: float,
                    z0_mm: float = 0.0, m2: float = 1.0) -> dict[str, Any]:
    lam_mm = wave_nm * 1e-6
    zR0 = math.pi * w0_mm ** 2 / (m2 * lam_mm)
    q = complex(-z0_mm, zR0)  # reduced q_tilde = q / n
    n_cur = 1.0

    def w_of(qv: complex) -> float:
        inv_im = (1.0 / qv).imag
        return math.sqrt(max(1e-12, -(m2 * lam_mm) / (math.pi * min(-1e-18, inv_im))))

    z_pts, w_pts = [], []
    at_surface = []
    z_acc = 0.0
    for si, s in enumerate(surfs):
        w_here = w_of(q)
        at_surface.append({"si": si, "ci": s["ci"], "id": s["id"], "z": s["z"],
                           "w": w_here, "ca": s["ca"], "surfType": s["surfType"]})
        n_next = n_cur if s["glass"] == "MIRROR" else surface_index(s, wave_nm)
        C = 0.0
        if s["surfType"] in ("OBJECTIVE", "PARAXIAL"):
            C = -1.0 / s["f"]
        elif s["surfType"] in ("STANDARD", "EVENASPH") and abs(s["R"]) > 1e-9:
            C = -(n_next - n_cur) / s["R"]
        if abs(C) > 1e-15:
            q = 1.0 / ((1.0 / q) + C)
        n_cur = n_next
        d = float(s.get("d", 0.0))
        if d > 0:
            steps = max(8, min(48, int(math.ceil(d / 6.0))))
            for k in range(steps + 1):
                dz = d * k / steps
                if k > 0 or not z_pts:
                    z_pts.append(z_acc + dz)
                    w_pts.append(w_of(q + dz / n_cur))
            q = q + d / n_cur
            z_acc += d
        elif not z_pts:
            z_pts.append(z_acc)
            w_pts.append(w_here)

    w_img = w_of(q)
    z_waist_offset = -q.real * n_cur
    w_waist = w_of(complex(0.0, q.imag))
    z_rayleigh = math.pi * w_waist ** 2 / (m2 * lam_mm)
    return {
        "wave_nm": wave_nm,
        "z": np.array(z_pts),
        "w": np.array(w_pts),
        "at_surface": at_surface,
        "total_length": z_acc,
        "w_at_image": w_img,
        "w_waist": w_waist,
        "z_waist_offset": z_waist_offset,
        "z_rayleigh": z_rayleigh,
    }


def _surface_sag_and_grad(x: np.ndarray, y: np.ndarray, c: float, kappa: float,
                          asphere: list[float]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    r2 = x * x + y * y
    arg = np.maximum(1e-12, 1.0 - (1.0 + kappa) * (c * c) * r2)
    sq = np.sqrt(arg)
    z = (c * r2) / (1.0 + sq)
    dz_dr2 = c / (2.0 * sq) if abs(c) > 1e-12 else np.zeros_like(r2)
    for idx, coeff in enumerate(asphere):
        if coeff == 0:
            continue
        p = idx + 2  # A4 -> r^4 (r2^2), A6 -> r^6 (r2^3), ...
        z = z + coeff * (r2 ** p)
        dz_dr2 = dz_dr2 + coeff * p * (r2 ** (p - 1))
    return z, 2.0 * x * dz_dr2, 2.0 * y * dz_dr2


def trace_rays_3d(surfs: list[dict[str, Any]], wave_nm: float,
                  x0: np.ndarray, y0: np.ndarray,
                  L0: np.ndarray, M0: np.ndarray, N0: np.ndarray,
                  record_paths: bool = False) -> dict[str, Any]:
    """Exact vectorized 3D skew ray tracing with spherical, conic, even-asphere & window-compensated objective."""
    with use_custom_glasses(getattr(surfs, "custom_glasses", None)):
        return _trace_rays_3d(surfs, wave_nm, x0, y0, L0, M0, N0, record_paths=record_paths)


def _trace_rays_3d(surfs: list[dict[str, Any]], wave_nm: float,
                   x0: np.ndarray, y0: np.ndarray,
                   L0: np.ndarray, M0: np.ndarray, N0: np.ndarray,
                   record_paths: bool = False) -> dict[str, Any]:
    x = np.asarray(x0, dtype=float).copy()
    y = np.asarray(y0, dtype=float).copy()
    z_local = np.zeros_like(x)
    L = np.asarray(L0, dtype=float).copy()
    M = np.asarray(M0, dtype=float).copy()
    N = np.asarray(N0, dtype=float).copy()
    n_cur = 1.0
    opl = x * L + y * M  # tilted incoming plane wave phase
    clipped = np.zeros_like(x, dtype=bool)

    path_z = [np.zeros_like(x)] if record_paths else None
    path_y = [y.copy()] if record_paths else None

    for i, s in enumerate(surfs):
        R = float(s.get("R", 0.0))
        delta_r = float(s.get("deltaR", 0.0))
        if abs(R) > 1e-9 and abs(delta_r) > 1e-12:
            R = R + delta_r
        c = (1.0 / R) if abs(R) > 1e-9 else 0.0
        kappa = float(s.get("conic", 0.0))
        asphere = s.get("asphere") or []
        dx_s = float(s.get("decenterX", 0.0))
        dy_s = float(s.get("decenterY", 0.0))
        tx_rad = math.radians(float(s.get("tiltXDeg", 0.0)) + float(s.get("surfTiltX", 0.0)))
        ty_rad = math.radians(float(s.get("tiltYDeg", 0.0)) + float(s.get("surfTiltY", 0.0)))

        # Apply small-angle local element decenter/tilt transform if present (for tolerance analysis).
        xl = x - dx_s
        yl = y - dy_s
        zl = z_local
        Ll, Ml, Nl = L, M, N
        if abs(tx_rad) > 1e-12 or abs(ty_rad) > 1e-12:
            cx, sx = math.cos(tx_rad), math.sin(tx_rad)
            cy, sy = math.cos(ty_rad), math.sin(ty_rad)
            # Rotate around X then Y.
            y1 = yl * cx + zl * sx
            z1 = -yl * sx + zl * cx
            x2 = xl * cy - z1 * sy
            z2 = xl * sy + z1 * cy
            xl, yl, zl = x2, y1, z2
            M1 = M * cx + N * sx
            N1 = -M * sx + N * cx
            L2 = L * cy - N1 * sy
            N2 = L * sy + N1 * cy
            Ll, Ml, Nl = L2, M1, N2

        # 1. Surface intersection
        if abs(c) < 1e-12 and not any(asphere):
            t_hit = -zl / np.where(np.abs(Nl) > 1e-12, Nl, 1e-12)
        else:
            A = c * (Ll * Ll + Ml * Ml + (1.0 + kappa) * Nl * Nl)
            B = c * (xl * Ll + yl * Ml + (1.0 + kappa) * zl * Nl) - Nl
            C = c * (xl * xl + yl * yl + (1.0 + kappa) * zl * zl) - 2.0 * zl
            disc = B * B - A * C
            bad = disc < 0
            clipped |= bad
            sq = np.sqrt(np.maximum(0.0, disc))
            t_hit = np.where(np.abs(B) < 1e-12, (-B - sq) / np.where(np.abs(A) > 1e-15, A, 1.0),
                             np.where(B < 0, C / np.where(np.abs(-B + sq) > 1e-15, -B + sq, 1.0),
                                      (-B - sq) / np.where(np.abs(A) > 1e-15, A, 1.0)))
            if any(asphere):
                # 6 iterations of Newton-Raphson for exact EVENASPH intersection.
                for _ in range(6):
                    xh = xl + t_hit * Ll
                    yh = yl + t_hit * Ml
                    zh = zl + t_hit * Nl
                    zs, dzx, dzy = _surface_sag_and_grad(xh, yh, c, kappa, asphere)
                    f_val = zs - zh
                    df_dt = dzx * Ll + dzy * Ml - Nl
                    t_hit = t_hit - f_val / np.where(np.abs(df_dt) > 1e-12, df_dt, -1.0)

        xl = xl + t_hit * Ll
        yl = yl + t_hit * Ml
        zs_hit = zl + t_hit * Nl
        opl = opl + n_cur * t_hit

        if not s.get("isImage") and s.get("ca", 0.0) > 0:
            clipped |= (np.hypot(xl, yl) > float(s["ca"]) + 1e-6)

        # 2. Refraction / bending
        stype = s["surfType"]
        if stype == "OBJECTIVE":
            f = float(s["f"])
            xf = f * (Ll / np.maximum(1e-9, Nl))
            yf = f * (Ml / np.maximum(1e-9, Nl))
            ddx = xf - xl
            ddy = yf - yl
            r_p = np.hypot(ddx, ddy)
            t_comp = max(0.0, float(s.get("compThickness", 0.0)))
            n_w = refractive_index(s.get("compGlass", "F_SILICA"), wave_nm) if t_comp > 0 else 1.0
            z_foc = f + t_comp * (1.0 - 1.0 / n_w)
            z_air = max(1e-3, z_foc - t_comp)
            sin_t = np.minimum(0.95, r_p / np.hypot(r_p, z_foc))
            for _ in range(6):
                cos_t = np.sqrt(np.maximum(1e-9, 1.0 - sin_t * sin_t))
                den_w = np.sqrt(np.maximum(1e-9, n_w * n_w - sin_t * sin_t))
                val = z_air * (sin_t / cos_t) + t_comp * (sin_t / den_w) - r_p
                dval = z_air / (cos_t ** 3) + t_comp * (n_w * n_w) / (den_w ** 3)
                sin_t = np.clip(sin_t - val / np.maximum(1e-9, dval), 0.0, 0.96)
            cos_t = np.sqrt(np.maximum(1e-9, 1.0 - sin_t * sin_t))
            den_w = np.sqrt(np.maximum(1e-9, n_w * n_w - sin_t * sin_t))
            safe_rp = np.where(r_p > 1e-12, r_p, 1.0)
            uX = np.where(r_p > 1e-12, (ddx / safe_rp) * sin_t, 0.0)
            uY = np.where(r_p > 1e-12, (ddy / safe_rp) * sin_t, 0.0)
            uZ = cos_t
            opl_prop = z_air / cos_t + (t_comp * n_w * n_w / den_w if t_comp > 0 else 0.0)
            opl_ax = z_air + t_comp * n_w
            opl = opl + (opl_ax - opl_prop) - (xl * Ll + yl * Ml)
            Ll, Ml, Nl = uX, uY, uZ
        elif stype == "PARAXIAL":
            f = float(s["f"])
            sx_s = Ll / Nl - xl / f
            sy_s = Ml / Nl - yl / f
            norm = np.sqrt(sx_s * sx_s + sy_s * sy_s + 1.0)
            Ll, Ml, Nl = sx_s / norm, sy_s / norm, 1.0 / norm
            opl = opl - (xl * xl + yl * yl) / (2.0 * f)
        elif stype in ("STANDARD", "EVENASPH"):
            n_next = n_cur if s["glass"] == "MIRROR" else surface_index(s, wave_nm)
            if s["glass"] not in ("AIR", "MIRROR") and abs(float(s.get("deltaN", 0.0))) > 1e-12:
                n_next = max(1.01, n_next + float(s["deltaN"]))
            if abs(n_next - n_cur) > 1e-12 or s["glass"] == "MIRROR":
                if any(asphere):
                    _, dzx, dzy = _surface_sag_and_grad(xl, yl, c, kappa, asphere)
                    nx, ny, nz = dzx, dzy, -np.ones_like(xl)
                else:
                    nx = c * xl
                    ny = c * yl
                    nz = c * (1.0 + kappa) * zs_hit - 1.0
                # ISO 10110-5 TIRR surface irregularity (50% spherical + 50% astigmatism PV in HeNe waves).
                tirr_w = float(s.get("tirrWaves", 0.0))
                if abs(tirr_w) > 1e-12 and float(s.get("ca", 0.0)) > 1e-6:
                    ca_s = float(s["ca"])
                    amp_mm = 0.5 * tirr_w * 0.6328e-3  # PV waves at 632.8 nm -> sag amplitude in mm
                    phi = float(s.get("tirrAngle", 0.0))
                    cp, sp = math.cos(phi), math.sin(phi)
                    xr = (xl * cp + yl * sp) / ca_s
                    yr = (-xl * sp + yl * cp) / ca_s
                    rho2 = xr * xr + yr * yr
                    # z_irr = amp * [0.5*(2*rho^4 - 2*rho^2) + 0.5*(xr^2 - yr^2)]
                    z_irr = amp_mm * (rho2 * rho2 - rho2 + 0.5 * (xr * xr - yr * yr))
                    dz_dxr = amp_mm * (4.0 * rho2 * xr - xr) / ca_s
                    dz_dyr = amp_mm * (4.0 * rho2 * yr - 3.0 * yr) / ca_s
                    dz_dx = dz_dxr * cp - dz_dyr * sp
                    dz_dy = dz_dxr * sp + dz_dyr * cp
                    nx = nx + dz_dx
                    ny = ny + dz_dy
                    # Exact OPD contribution of surface sag error across interface (n_next - n_cur).
                    opl = opl + ((n_next - n_cur) if s["glass"] != "MIRROR" else (-2.0 * n_cur)) * z_irr
                nlen = np.sqrt(nx * nx + ny * ny + nz * nz)
                nlen = np.where(nlen > 1e-15, nlen, 1.0)
                nx, ny, nz = nx / nlen, ny / nlen, nz / nlen
                flip = (nx * Ll + ny * Ml + nz * Nl) > 0
                nx = np.where(flip, -nx, nx)
                ny = np.where(flip, -ny, ny)
                nz = np.where(flip, -nz, nz)
                cosi = -(nx * Ll + ny * Ml + nz * Nl)
                if s["glass"] == "MIRROR":
                    Ll = Ll + 2.0 * cosi * nx
                    Ml = Ml + 2.0 * cosi * ny
                    Nl = Nl + 2.0 * cosi * nz
                else:
                    mu = n_cur / n_next
                    sin2t = mu * mu * (1.0 - cosi * cosi)
                    clipped |= (sin2t >= 1.0)
                    cost = np.sqrt(np.maximum(0.0, 1.0 - sin2t))
                    fac = mu * cosi - cost
                    Ll = mu * Ll + fac * nx
                    Ml = mu * Ml + fac * ny
                    Nl = mu * Nl + fac * nz
                    klen = np.sqrt(Ll * Ll + Ml * Ml + Nl * Nl)
                    klen = np.where(klen > 1e-15, klen, 1.0)
                    Ll, Ml, Nl = Ll / klen, Ml / klen, Nl / klen
                    n_cur = n_next

        # Transform back to global frame if tilted/decentered.
        if abs(tx_rad) > 1e-12 or abs(ty_rad) > 1e-12:
            cx, sx = math.cos(tx_rad), math.sin(tx_rad)
            cy, sy = math.cos(ty_rad), math.sin(ty_rad)
            x1 = xl * cy + zs_hit * sy
            z1 = -xl * sy + zs_hit * cy
            y0_g = yl * cx - z1 * sx
            z0_g = yl * sx + z1 * cx
            x, y, z_surf = x1 + dx_s, y0_g + dy_s, z0_g
            L1 = Ll * cy + Nl * sy
            N1 = -Ll * sy + Nl * cy
            M = Ml * cx - N1 * sx
            N = Ml * sx + N1 * cx
            L = L1
        else:
            x, y, z_surf = xl + dx_s, yl + dy_s, zs_hit
            L, M, N = Ll, Ml, Nl

        if record_paths:
            path_z.append(s["z"] + z_surf)
            path_y.append(y.copy())

        if i < len(surfs) - 1:
            z_local = z_surf - float(s.get("d", 0.0))

    return {
        "x": x, "y": y, "L": L, "M": M, "N": N,
        "opl": opl, "clipped": clipped, "n_image": n_cur,
        "path_z": np.array(path_z) if record_paths else None,
        "path_y": np.array(path_y) if record_paths else None,
    }


def calc_rb87_trap(wave_nm: float, power_mw: float, waist_um: float, strehl: float = 1.0, *,
                   peak_i_mw_um2: float | None = None) -> dict[str, Any]:
    """Compatibility readout, restricted to red-detuned Rb trapping."""
    if abs(wave_nm - 780.24) < 2.0 or abs(wave_nm - 794.98) < 2.0:
        return {"valid": False, "note": "波长接近 Rb-87 共振线（荧光/冷却用，非偶极阱）"}
    if not waist_um > 0:
        raise ValueError("束腰须为正数")
    trap = calc_dipole_trap("Rb87", wave_nm, power_mw, waist_um, strehl=strehl, peak_i_mw_um2=peak_i_mw_um2)
    if trap["valid"]:
        trap.update(valid=wave_nm > 796 and trap["is_red_detuned"], waist_um=waist_um,
                    z_rayleigh_um=trap["zR_um"], gamma_sc=trap["gamma_sc_s"])
    return trap


def pupil_reference(surfs, wave_nm, chief):
    """Signed exit-pupil radius (mm), negative for pupils beyond the image."""
    # Thin phase elements and the custom window-compensating objective
    # use an effective image-plane phase, not a physical refracting train.
    if any(s["surfType"] not in ("STOP", "STANDARD", "EVENASPH", "IMAGE")
           or s["glass"] == "MIRROR" for s in surfs) or not surfs[-1].get("isImage"):
        return None
    # Trace a unit reduced-angle ray from the stop center. At the image
    # its height and reduced angle are the B,D entries of the transfer matrix.
    b, d, n = 0.0, 1.0, 1.0
    for i, s in enumerate(surfs):
        if s.get("isStop"):
            b, d = 0.0, 1.0
        if s["surfType"] in ("STANDARD", "EVENASPH"):
            after = surface_index(s, wave_nm)
            if s["R"]:
                d -= b * (after - n) / s["R"]
            n = after
        if i + 1 < len(surfs):
            b += s["d"] * d / n
    axial = n * b / d if d else math.inf
    # The reference point is where the chief meets the paraxial pupil
    # plane, which can be displaced from the optical axis off field.
    return axial / float(chief.get("N", [1.0])[0])


def sphere_correction(rays, x, y, radius):
    """Signed OPL change relative to the chief, excluding the common radius."""
    p = x * rays["L"] + y * rays["M"]
    q = np.maximum(0., x*x + y*y - p*p)
    if radius == 0 or np.any((q > radius**2) & ~rays["clipped"]):
        raise ValueError("有效光线与参考球面无交点，请检查像面与出瞳")
    # Choose the intersection on the pupil side of the image. Rationalize
    # the small sag to avoid cancellation. A pupil at infinity gives -p.
    root = np.sqrt(np.maximum(0., radius**2 - q))
    sag = q / (radius + np.copysign(root, radius))
    return rays["n_image"] * (sag - p)


def wavefront_opd(surfs, wave_nm, rays, chief):
    """OPL relative to the chief ray on the exit-pupil sphere, in waves."""
    with use_custom_glasses(getattr(surfs, "custom_glasses", None)):
        return _wavefront_opd(surfs, wave_nm, rays, chief)


def _wavefront_opd(surfs, wave_nm, rays, chief):
    radius = pupil_reference(surfs, wave_nm, chief)
    x = rays["x"] - chief["x"][0]
    y = rays["y"] - chief["y"][0]
    if radius is None:
        proj = x * chief["L"][0] + y * chief["M"][0]
        return (rays["opl"] - chief["opl"][0] - proj) / (wave_nm * 1e-6)
    correction = sphere_correction(rays, x, y, radius)
    return (rays["opl"] - chief["opl"][0] + correction) / (wave_nm * 1e-6)


def field_dir(fx_deg: float, fy_deg: float) -> tuple[float, float, float]:
    """Zemax Angle Field (FTYP 0) direction cosines via tangent projection."""
    tx = math.tan(math.radians(fx_deg))
    ty = math.tan(math.radians(fy_deg))
    inv = 1.0 / math.sqrt(1.0 + tx * tx + ty * ty)
    return tx * inv, ty * inv, inv


def paraxial_entrance_pupil(surfs: list[dict[str, Any]], wave_nm: float) -> dict[str, Any]:
    """Locate paraxial entrance pupil (z_ep from surface 0, magnification ep_mag) for arbitrary stop."""
    with use_custom_glasses(getattr(surfs, "custom_glasses", None)):
        return _paraxial_entrance_pupil(surfs, wave_nm)


def _paraxial_entrance_pupil(surfs: list[dict[str, Any]], wave_nm: float) -> dict[str, Any]:
    stop_idx = next((i for i, s in enumerate(surfs) if s.get("isStop") and not s.get("isImage")), 0)
    if stop_idx <= 0:
        return {"stop_index": 0, "z_ep": 0.0, "ep_mag": 1.0}
    n_cur = 1.0 if surfs[stop_idx - 1]["glass"] == "MIRROR" else surface_index(surfs[stop_idx - 1], wave_nm)
    y, nu = 0.0, 1.0
    for i in range(stop_idx - 1, -1, -1):
        s = surfs[i]
        y += float(s.get("d", 0.0)) * nu / n_cur
        n_prev = 1.0 if i == 0 else (n_cur if surfs[i - 1]["glass"] == "MIRROR" else surface_index(surfs[i - 1], wave_nm))
        if s["surfType"] in ("OBJECTIVE", "PARAXIAL"):
            nu -= y / max(1e-6, float(s.get("f", 20.0)))
        elif s["surfType"] in ("STANDARD", "EVENASPH") and abs(float(s.get("R", 0.0))) > 1e-9:
            nu -= y * (n_prev - n_cur) / (-float(s["R"]))
        n_cur = n_prev
    z_ep = (y / nu) if abs(nu) > 1e-15 else 0.0
    ep_mag = (1.0 / nu) if abs(nu) > 1e-15 else 1.0
    return {"stop_index": stop_idx, "z_ep": z_ep, "ep_mag": ep_mag}


def resolve_aperture(design: dict[str, Any], surfs: list[dict[str, Any]], wave_nm: float | None = None) -> dict[str, Any]:
    """Resolve entrance pupil radius, stop/entrance-pupil aiming, apodization, and beam parameters."""
    w_nm = float(wave_nm) if wave_nm is not None else float(resolve_wavelengths(design)["primary_nm"])
    ep = paraxial_entrance_pupil(surfs, w_nm)
    stop_surf = surfs[ep["stop_index"]] if surfs else {"ca": 10.0}
    stop_ca = float(stop_surf["ca"])
    stop_ep_ca = abs(ep["ep_mag"]) * stop_ca
    w0 = float(design.get("w0", 2.0))
    z0 = float(design.get("z0", 0.0))
    m2 = float(design.get("m2", 1.0))
    ap_type = str(design.get("apertureType") or "gaussian")
    apod = str(design.get("apodization") or "gaussian")
    if ap_type not in ("gaussian", "epd", "float_stop"):
        raise ValueError(f"不支持的孔径类型：{ap_type}")
    if apod not in ("gaussian", "uniform"):
        raise ValueError(f"不支持的切趾类型：{apod}")
    if not all(math.isfinite(v) for v in (w0, z0, m2)) or w0 <= 0 or m2 < 1:
        raise ValueError("请检查束腰 w₀、腰位 z₀ 与 M²")
    if ap_type == "epd":
        epd = float(design.get("epdMm") or 0.0)
        if not math.isfinite(epd) or epd <= 0:
            raise ValueError("入瞳直径 EPD 须为正数")
        r_pupil = epd / 2.0
    elif ap_type == "float_stop":
        if not (math.isfinite(stop_ep_ca) and stop_ep_ca > 0):
            raise ValueError("光阑半口径无效")
        r_pupil = stop_ep_ca
    else:
        r_pupil = min(w0 * 1.25, stop_ep_ca * 0.95)
    if not (math.isfinite(r_pupil) and r_pupil > 0):
        raise ValueError("入瞳半径无效")
    fill = w0 / r_pupil
    apod_g = 0.0 if apod == "uniform" else (r_pupil / w0) ** 2
    t_clip = 1.0 if apod == "uniform" else -math.expm1(-2.0 * apod_g)
    return {
        "aperture_type": ap_type,
        "apodization": apod,
        "r_pupil": r_pupil,
        "epd_mm": 2.0 * r_pupil,
        "stop_index": ep["stop_index"],
        "z_ep": ep["z_ep"],
        "ep_mag": ep["ep_mag"],
        "w0": w0,
        "z0": z0,
        "m2": m2,
        "fill": fill,
        "apod_factor": apod_g,
        "clip_transmission": t_clip,
        "polarization": str(design.get("polarization") or "H"),
        "species": str(design.get("species") or "Rb87"),
    }


def resolve_wavelengths(design: dict[str, Any]) -> dict[str, Any]:
    """Resolve Zemax-style wavelength list with weights and primary index."""
    raw = design.get("wavelengths")
    if isinstance(raw, list) and raw:
        if len(raw) > 12:
            raise ValueError("波长数量不能超过 12 个")
        items = []
        for idx, entry in enumerate(raw, 1):
            nm = float(entry.get("nm", 0.0))
            wgt = float(entry.get("weight", 1.0))
            if not math.isfinite(nm) or not (150.0 <= nm <= 20000.0):
                raise ValueError(f"第 {idx} 行波长超出范围 (150–20000 nm)")
            if not math.isfinite(wgt) or wgt < 0:
                raise ValueError(f"第 {idx} 行波长权重无效")
            items.append({"nm": nm, "weight": wgt, "primary": bool(entry.get("primary"))})
        if not any(w["weight"] > 0 for w in items):
            raise ValueError("至少一个波长权重须大于 0")
        pri_idx = next((i for i, w in enumerate(items) if w["primary"]), 0)
        for i, w in enumerate(items):
            w["primary"] = (i == pri_idx)
    else:
        w1 = float(design.get("wave", 813.0))
        w2 = float(design.get("wave2", 0.0) or 0.0)
        if not all(math.isfinite(v) for v in (w1, w2)) or w1 <= 0 or w2 < 0:
            raise ValueError("请检查波长、束腰、M² 与视场角")
        items = [{"nm": w1, "weight": 1.0, "primary": True}]
        if w2 > 0 and abs(w2 - w1) > 1e-9:
            items.append({"nm": w2, "weight": 0.5, "primary": False})
        pri_idx = 0
    pri_nm = items[pri_idx]["nm"]
    sec_nm = next((w["nm"] for i, w in enumerate(items) if i != pri_idx and abs(w["nm"] - pri_nm) > 1e-9), 0.0)
    return {"list": items, "primary_index": pri_idx, "primary_nm": pri_nm, "secondary_nm": sec_nm}


def resolve_fields(design: dict[str, Any]) -> list[dict[str, float]]:
    """Resolve 2D angle fields (x, y, weight, vdx, vdy, vcx, vcy) from `fields` or legacy `fieldsDeg`."""
    raw = design.get("fields")
    if isinstance(raw, list) and raw:
        if len(raw) > 12:
            raise ValueError("视场数量不能超过 12 个")
        items = []
        for idx, entry in enumerate(raw, 1):
            fx = float(entry.get("x", 0.0))
            fy = float(entry.get("y", 0.0))
            wgt = float(entry.get("weight", 1.0))
            vdx = float(entry.get("vdx", 0.0))
            vdy = float(entry.get("vdy", 0.0))
            vcx = float(entry.get("vcx", 0.0))
            vcy = float(entry.get("vcy", 0.0))
            if (not all(math.isfinite(v) for v in (fx, fy, wgt, vdx, vdy, vcx, vcy))
                    or math.hypot(fx, fy) > 75.0 or wgt < 0
                    or abs(vdx) > 0.95 or abs(vdy) > 0.95
                    or not (-0.95 <= vcx <= 0.99) or not (-0.95 <= vcy <= 0.99)):
                raise ValueError(f"第 {idx} 行视场或渐晕参数无效")
            items.append({"x": fx, "y": fy, "weight": wgt, "vdx": vdx, "vdy": vdy, "vcx": vcx, "vcy": vcy})
        if not any(f["weight"] > 0 for f in items):
            raise ValueError("至少一个视场权重须大于 0")
        return items
    raw_deg = [float(v) for v in (design.get("fieldsDeg") or [0.0, 0.5, 1.0])]
    if not all(math.isfinite(v) for v in raw_deg):
        raise ValueError("请检查波长、束腰、M² 与视场角")
    return [{"x": 0.0, "y": fy, "weight": 1.0, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0} for fy in raw_deg]


def compute_vignetting(design: dict[str, Any]) -> list[dict[str, float]]:
    """Compute Zemax-style per-field vignetting factors (VDX, VDY, VCX, VCY) via ray-trace bisection."""
    surfs = expand_surfaces(design)
    if len(surfs) < 2 or not surfs[-1].get("isImage"):
        raise ValueError("设计须含光学元件并以 IMAGE 像面结束")
    wave = resolve_wavelengths(design)["primary_nm"]
    ap = resolve_aperture(design, surfs, wave)
    f_list = resolve_fields(design)
    r_pupil, z_ep = ap["r_pupil"], ap["z_ep"]

    def _clean(v: float) -> float:
        return 0.0 if abs(v) < 1e-4 else round(v, 4)

    out = []
    for f in f_list:
        l0_s, m0_s, n0_s = field_dir(f["x"], f["y"])
        xc_in = -z_ep * (l0_s / n0_s)
        yc_in = -z_ep * (m0_s / n0_s)
        l0_a, m0_a, n0_a = np.array([l0_s]), np.array([m0_s]), np.array([n0_s])

        def _ok(px: float, py: float) -> bool:
            r = trace_rays_3d(surfs, wave, np.array([px * r_pupil + xc_in]),
                              np.array([py * r_pupil + yc_in]), l0_a, m0_a, n0_a)
            return not bool(r["clipped"][0])

        cx, cy = 0.0, 0.0
        if not _ok(0.0, 0.0):
            found = False
            for rad in (0.15, 0.3, 0.5, 0.7, 0.85):
                for dx, dy in ((0, rad), (0, -rad), (rad, 0), (-rad, 0), (rad, rad), (-rad, rad), (rad, -rad), (-rad, -rad)):
                    if _ok(dx, dy):
                        cx, cy, found = dx, dy, True
                        break
                if found:
                    break
            if not found:
                out.append({**f, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0})
                continue

        def _edge(dx: float, dy: float) -> float:
            hi = (1.0 - cx if dx > 0 else 1.0 + cx) if dx else (1.0 - cy if dy > 0 else 1.0 + cy)
            if _ok(cx + dx * hi, cy + dy * hi):
                return hi
            lo = 0.0
            for _ in range(22):
                mid = 0.5 * (lo + hi)
                if _ok(cx + dx * mid, cy + dy * mid):
                    lo = mid
                else:
                    hi = mid
            return lo

        px_max, px_min = cx + _edge(1.0, 0.0), cx - _edge(-1.0, 0.0)
        py_max, py_min = cy + _edge(0.0, 1.0), cy - _edge(0.0, -1.0)
        out.append({
            **f,
            "vdx": max(-0.95, min(0.95, _clean(0.5 * (px_max + px_min)))),
            "vdy": max(-0.95, min(0.95, _clean(0.5 * (py_max + py_min)))),
            "vcx": max(-0.95, min(0.99, _clean(1.0 - 0.5 * (px_max - px_min)))),
            "vcy": max(-0.95, min(0.99, _clean(1.0 - 0.5 * (py_max - py_min)))),
        })
    return out


def compute_pop_psf(surfs: list[dict[str, Any]], wave_nm: float, w0_mm: float,
                    r_pupil: float, field_deg: float = 0.0,
                    n_grid: int = 65, pad: int = 512, *,
                    field_x_deg: float = 0.0, apodization: str = "gaussian",
                    z_ep: float = 0.0, vdx: float = 0.0, vdy: float = 0.0,
                    vcx: float = 0.0, vcy: float = 0.0) -> dict[str, Any]:
    """2D FFT Pupil-to-Focus Physical Optics Propagation (scalar diffraction PSF + Strehl)."""
    l0_s, m0_s, n0_s = field_dir(field_x_deg, field_deg)
    xc_in = -z_ep * (l0_s / n0_s)
    yc_in = -z_ep * (m0_s / n0_s)
    L0 = np.array([l0_s])
    M0 = np.array([m0_s])
    N0 = np.array([n0_s])
    chief = trace_rays_3d(surfs, wave_nm, np.array([xc_in]), np.array([yc_in]), L0, M0, N0)

    # Sample 2D square grid over entrance pupil [-r_pupil, r_pupil]^2.
    coords = np.linspace(-1.0, 1.0, n_grid)
    px, py = np.meshgrid(coords, coords)
    mask = (px * px + py * py) <= 1.0
    px_v = vdx + px[mask] * (1.0 - vcx)
    py_v = vdy + py[mask] * (1.0 - vcy)
    x_in = px_v * r_pupil + xc_in
    y_in = py_v * r_pupil + yc_in
    ones = np.ones_like(x_in)
    res = trace_rays_3d(surfs, wave_nm, x_in, y_in, l0_s * ones, m0_s * ones, n0_s * ones)

    opd_waves_1d = wavefront_opd(surfs, wave_nm, res, chief)
    valid = ~res["clipped"]
    if not np.any(valid):
        raise ValueError("瞳面无有效光线，无法估算焦斑")
    opd_waves_1d -= np.mean(opd_waves_1d[valid])

    sin_na_arr = np.hypot(res["L"] - chief["L"][0], res["M"] - chief["M"][0])
    na_eff = float(np.max(sin_na_arr[valid]))
    if not na_eff > 0:
        raise ValueError("没有有效聚焦孔径，无法估算焦斑")

    opd_map = np.full((n_grid, n_grid), np.nan)
    opd_map[mask] = np.where(valid, opd_waves_1d, np.nan)

    # Pupil amplitude illumination: uniform (1.0) or Gaussian exp(-r^2 / w0^2) truncated at r_pupil.
    amp = np.zeros((n_grid, n_grid), dtype=float)
    r_grid = np.hypot(vdx + px * (1.0 - vcx), vdy + py * (1.0 - vcy)) * r_pupil
    inside_ok = np.zeros((n_grid, n_grid), dtype=bool)
    inside_ok[mask] = valid
    incident = np.ones_like(px) if apodization == "uniform" else np.exp(-(r_grid / w0_mm)**2)
    amp[inside_ok] = incident[inside_ok]
    pupil_energy = float(np.sum(amp**2))
    aperture_t = pupil_energy / float(np.sum(incident[mask]**2))

    phase = np.zeros((n_grid, n_grid), dtype=float)
    phase[inside_ok] = 2.0 * math.pi * np.nan_to_num(opd_map[inside_ok])

    E_aberr = np.zeros((pad, pad), dtype=complex)
    off = (pad - n_grid) // 2
    E_aberr[off:off + n_grid, off:off + n_grid] = amp * np.exp(1j * phase)

    psf_aberr = np.abs(np.fft.fftshift(np.fft.fft2(np.fft.ifftshift(E_aberr)))) ** 2
    # For a real, non-negative pupil the ideal peak is its DC intensity.
    peak_ideal = float(amp.sum() ** 2)
    strehl_pop = float(np.max(psf_aberr) / peak_ideal)
    psf_norm = psf_aberr / peak_ideal

    # linspace includes both pupil edges, giving n_grid - 1 intervals.
    lam_um = wave_nm * 1e-3
    # Clipping already narrows the sampled pupil. Extrapolate from the last
    # surviving radius to maintain the Fourier scale of the full grid.
    rho = float(np.max(np.hypot(px[inside_ok], py[inside_ok])))
    na_grid = na_eff / max(rho, 1e-9)
    du_um = lam_um * (n_grid - 1) / (2.0 * max(1e-4, na_grid) * pad)
    axis_um = (np.arange(pad) - pad // 2) * du_um

    # Extract 1/e^2 waist from central horizontal slice of PSF.
    cy = int(np.unravel_index(np.argmax(psf_norm), psf_norm.shape)[0])
    cx = int(np.unravel_index(np.argmax(psf_norm), psf_norm.shape)[1])
    slice_1d = psf_norm[cy, :] / (psf_norm[cy, cx] + 1e-30)
    right = slice_1d[cx:]
    below = np.where(right <= math.exp(-2.0))[0]
    if len(below) > 0 and below[0] > 0:
        idx = below[0]
        # Linear interpolation for sub-pixel waist accuracy.
        y0v, y1v = right[idx - 1], right[idx]
        frac = (y0v - math.exp(-2.0)) / max(1e-12, y0v - y1v)
        waist_pop_um = float(((idx - 1) + frac) * du_um)
    else:
        raise ValueError("采样范围内未找到 1/e² 半径，请检查聚焦与采样范围")

    return {
        "opd_map": opd_map,
        "psf": psf_norm,
        "axis_um": axis_um,
        "du_um": du_um,
        "strehl_pop": strehl_pop,
        "aperture_transmission": aperture_t,
        "peak_i_per_trans_um2": float(np.max(psf_aberr)) / (pad**2 * pupil_energy * du_um**2),
        "waist_pop_um": waist_pop_um,
        "na_eff": na_eff,
    }


def _ring_transmission(clipped, factor):
    """Approximate clipped power on the quick model's five concentric zones."""
    if not np.any(clipped):
        return 1.0
    boundaries = np.array([0., .15, .45, .71, .89, 1.])**2
    weights = np.diff(boundaries) if factor == 0 else -np.diff(np.exp(-2*factor*boundaries))
    counts = np.array([1, 6, 12, 18, 24])
    return float(np.average(~clipped, weights=np.repeat(weights/counts, counts)))


def _pupil_coordinates() -> tuple[np.ndarray, np.ndarray]:
    """61-ray hexapolar grid shared by every field and wavelength."""
    pts = [(0.0, 0.0)]
    for rho, count in ((0.30, 6), (0.60, 12), (0.82, 18), (0.96, 24)):
        for k in range(count):
            angle = 2 * math.pi * k / count
            pts.append((rho * math.cos(angle), rho * math.sin(angle)))
    u, v = np.asarray(pts).T
    return u, v


_PUPIL_U, _PUPIL_V = _pupil_coordinates()
_FAN_V = np.linspace(-1.0, 1.0, 5)


def _trace_fields(surfs: list[dict[str, Any]], wave: float, field_defs: list[dict[str, float]],
                  ap: dict[str, Any], *, with_fans: bool = False) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Trace one wavelength in a single batch, keeping each field's own chief and pupil.

    Columns are the unshifted chief, the vignetted pupil (centre first), then
    the optional meridional fan. Reductions and tilt fits remain field-local.
    """
    u_arr, v_arr = _PUPIL_U, _PUPIL_V
    r_pupil, z_ep = ap["r_pupil"], ap["z_ep"]
    stop = 1 + len(u_arr)
    shape = (len(field_defs), stop + (len(_FAN_V) if with_fans else 0))
    x, y = np.empty(shape), np.empty(shape)
    dirs = np.array([field_dir(f["x"], f["y"]) for f in field_defs])
    for i, f in enumerate(field_defs):
        l0, m0, n0 = dirs[i]
        x[i, 0], y[i, 0] = -z_ep * (l0 / n0), -z_ep * (m0 / n0)
        x[i, 1:stop] = (f["vdx"] + u_arr * (1 - f["vcx"])) * r_pupil + x[i, 0]
        y[i, 1:stop] = (f["vdy"] + v_arr * (1 - f["vcy"])) * r_pupil + y[i, 0]
        if with_fans:
            x[i, stop:] = x[i, 1]
            y[i, stop:] = (f["vdy"] + _FAN_V * (1 - f["vcy"])) * r_pupil + y[i, 0]
    directions = (np.broadcast_to(d[:, None], shape) for d in dirs.T)
    batch = trace_rays_3d(surfs, wave, x, y, *directions, record_paths=with_fans)

    def bundle(i: int, columns: slice) -> dict[str, Any]:
        return {key: batch[key][i, columns] for key in ("x", "y", "L", "M", "N", "opl", "clipped")} | {
            "n_image": batch["n_image"],
        }

    field_results, chiefs = [], []
    for i, fdef in enumerate(field_defs):
        fx, fy, fwgt = fdef["x"], fdef["y"], fdef["weight"]
        vdx, vdy, vcx, vcy = fdef["vdx"], fdef["vdy"], fdef["vcx"], fdef["vcy"]
        fdeg = fy if abs(fx) <= 1e-9 else round(math.hypot(fx, fy), 6)
        chief = bundle(i, slice(0, 1))
        chiefs.append(chief)
        if chief["clipped"][0] and (abs(vdx) > 1e-9 or abs(vdy) > 1e-9):
            chief = bundle(i, slice(1, 2))
        rays = bundle(i, slice(1, stop))
        use = ~rays["clipped"]
        if not np.any(use):
            raise ValueError(f"{wave} nm、({fx:g}°, {fy:g}°) 视场无有效光线，请检查遮挡与口径")
        dx_um = (rays["x"] - chief["x"][0]) * 1e3
        dy_um = (rays["y"] - chief["y"][0]) * 1e3
        mx, my = float(np.mean(dx_um[use])), float(np.mean(dy_um[use]))
        rms_um = float(np.sqrt(np.mean((dx_um[use] - mx) ** 2 + (dy_um[use] - my) ** 2)))
        geo_um = float(np.max(np.hypot(dx_um[use] - mx, dy_um[use] - my)))
        opd_w = wavefront_opd(surfs, wave, rays, chief)
        # Remove piston and linear pupil tilt after referencing to the chief sphere.
        u_use = u_arr[use]
        v_use = v_arr[use]
        w_use = opd_w[use]
        if len(w_use) >= 3:
            A = np.column_stack([np.ones_like(w_use), u_use, v_use])
            if np.linalg.matrix_rank(A) == 3:
                coef, *_ = np.linalg.lstsq(A, w_use, rcond=None)
                opd_valid = w_use - A @ coef
            else:
                opd_valid = w_use - np.mean(w_use)
        else:
            opd_valid = w_use - np.mean(w_use)
        opd_rms = float(np.sqrt(np.mean(opd_valid ** 2)))
        opd_pv = float(np.max(opd_valid) - np.min(opd_valid))
        strehl = math.exp(-((2 * math.pi * min(opd_rms, 1.5)) ** 2))
        sin_na = np.hypot(rays["L"] - chief["L"][0], rays["M"] - chief["M"][0])
        na_eff = max(1e-4, float(np.max(sin_na[use])))
        airy_um = 1.22 * (wave * 1e-3) / (2.0 * na_eff)
        fan = None
        if with_fans:
            fan = bundle(i, slice(stop, None))
            for key in ("path_z", "path_y"):
                fan[key] = batch[key][:, i, stop:].copy()
        field_results.append({
            "field_deg": fdeg, "field_x_deg": fx, "field_y_deg": fy, "field_weight": fwgt,
            "vignetting": {"vdx": vdx, "vdy": vdy, "vcx": vcx, "vcy": vcy},
            "chief_x_um": float(chief["x"][0] * 1e3), "chief_y_um": float(chief["y"][0] * 1e3),
            "dx_um": dx_um, "dy_um": dy_um, "clipped": rays["clipped"],
            "rms_um": rms_um, "geo_um": geo_um, "airy_um": airy_um,
            "na_eff": na_eff, "opd_rms": opd_rms, "opd_pv": opd_pv,
            "strehl": strehl, "fan": fan,
        })
    return field_results, chiefs


def secondary_axis_strehl(analysis: dict[str, Any]) -> float:
    """Match the editor's unvignetted on-axis bundle at the secondary wavelength."""
    wave = analysis["wavelengths"]["secondary_nm"]
    if not wave:
        raise ValueError("次波长轴上 Strehl 需要不同于主波长的次波长")
    axis = resolve_fields({"fieldsDeg": [0.0]})
    fields, _ = _trace_fields(analysis["surfs"], wave, axis, analysis["aperture"])
    return fields[0]["strehl"]


def analyze(design: dict[str, Any], with_pop: bool = True, with_poly: bool = False) -> dict[str, Any]:
    """Run full Zemax-style analysis: Gaussian ABCD + 3D multi-field raytrace + POP diffraction."""
    with use_custom_glasses(design.get("customGlasses")):
        return _analyze(design, with_pop=with_pop, with_poly=with_poly)


def _analyze(design: dict[str, Any], with_pop: bool = True, with_poly: bool = False) -> dict[str, Any]:
    surfs = expand_surfaces(design)
    if len(surfs)<2 or not surfs[-1].get("isImage"):
        raise ValueError("设计须含光学元件并以 IMAGE 像面结束")
    w_info = resolve_wavelengths(design)
    wave = w_info["primary_nm"]
    wave2 = w_info["secondary_nm"]
    ap = resolve_aperture(design, surfs, wave)
    field_defs = resolve_fields(design)
    w0, z0, m2, r_pupil, z_ep = ap["w0"], ap["z0"], ap["m2"], ap["r_pupil"], ap["z_ep"]

    warnings = list(design.get("importWarnings", []))
    all_waves = [w["nm"] for w in w_info["list"]]
    for c in design["components"]:
        part = c.get("part")
        band = CATALOG.get(part, {}).get("bandNm")
        if band:
            outside = [f"{v:g}" for v in all_waves if v > 0 and not band[0] <= v <= band[1]]
            if outside:
                warnings.append(f"{c.get('id', '')} ({part}) 的 {'/'.join(outside)} nm 超出标称镀膜范围 {band[0]}–{band[1]} nm，仅供几何参考")
    g1 = trace_gaussian(surfs, wave, w0, z0, m2)
    g2 = trace_gaussian(surfs, wave2, w0, z0, m2) if wave2 > 0 and wave2 != wave else None

    field_results, primary_chiefs = _trace_fields(surfs, wave, field_defs, ap, with_fans=True)

    if any(f["strehl"] < 0.8 for f in field_results[1:]):
        warnings.append("部分离轴视场 Strehl 低于 0.80，请检查扫描边缘的成像质量")
    if any(np.any(f["clipped"]) for f in field_results):
        warnings.append("存在渐晕，请检查各视场的有效口径")
    f0_def = field_defs[0]
    pop = compute_pop_psf(
        surfs, wave, w0, r_pupil, f0_def["y"],
        field_x_deg=f0_def["x"], apodization=ap["apodization"],
        z_ep=z_ep, vdx=f0_def["vdx"], vdy=f0_def["vdy"],
        vcx=f0_def["vcx"], vcy=f0_def["vcy"],
    ) if with_pop else None
    w_eff_um = pop["waist_pop_um"] if pop else max(g1["w_at_image"] * 1e3, 0.42 * (wave * 1e-3) / field_results[0]["na_eff"])
    aperture_t = pop["aperture_transmission"] if pop else _ring_transmission(field_results[0]["clipped"], ap["apod_factor"])
    efl_mm = paraxial_efl_general(surfs, wave)
    na_grid = r_pupil / abs(efl_mm) if efl_mm else 0.
    # The peak-equivalent radius excludes defocus, already accounted for in Strehl.
    if (not pop and 0 < na_grid <= 1 and aperture_t > 0
            and any(c.get("kind") == "REAL_OBJECTIVE" for c in design["components"])):
        g = ap["apod_factor"]
        q = (2*math.tanh(g/2)/g if g else 1.) * _ring_transmission(field_results[0]["clipped"], g/2)**2 / aperture_t
        w_eff_um = math.sqrt(2/q) * wave * 1e-3 / (math.pi * na_grid)
    strehl_eff = pop["strehl_pop"] if pop else field_results[0]["strehl"]
    rb87 = calc_rb87_trap(wave, float(design.get("powerMw", 1.5)), w_eff_um, strehl_eff)
    transmission = compute_transmission(design, surfs, w_info)
    # Keep the unattenuated rb87 estimate and coating-only power for existing API callers.
    transmitted = transmission["effective_power_mw"] * ap["clip_transmission"] * aperture_t
    peak = pop["peak_i_per_trans_um2"] * transmitted if pop else None
    rb87_effective = calc_rb87_trap(wave, transmitted, w_eff_um, strehl_eff, peak_i_mw_um2=peak)
    transmission.update(aperture_transmission=aperture_t, power_transmitted_mw=transmitted,
                        effective_trap_u_mk=rb87_effective.get("u_mk", 0.) if rb87_effective.get("valid") else 0.)
    d_chr_um = float((g2["z_waist_offset"] - g1["z_waist_offset"]) * 1e3) if g2 else 0.0

    # Zemax-aligned system, chromatic, polychromatic & geometry metrics.
    bfl_mm = paraxial_bfl(surfs, wave)
    wave_list = w_info["list"]
    edge_idx = max(range(len(field_defs)), key=lambda idx: math.hypot(field_defs[idx]["x"], field_defs[idx]["y"]))
    edge_def = field_defs[edge_idx]
    edge_mag = math.hypot(edge_def["x"], edge_def["y"])
    edge_chiefs = {}
    weighted_indices = [i for i, f in enumerate(field_defs) if f["weight"] > 0]
    weighted_fields = [field_defs[i] for i in weighted_indices]
    weighted_edge = weighted_indices.index(edge_idx) if edge_idx in weighted_indices else None
    poly_w_sum = 0.0
    poly_rms_sq = 0.0
    poly_opd_sq = 0.0
    bfls = []
    z_waists = []
    for w_item in wave_list:
        wnm = float(w_item["nm"])
        ww = max(0.0, float(w_item.get("weight", 1.0)))
        wbfl = bfl_mm if w_item["primary"] else paraxial_bfl(surfs, wnm)
        bfls.append((w_item["primary"], wbfl))
        wg = g1 if w_item["primary"] else (g2 if (g2 is not None and abs(wnm - wave2) <= 1e-9) else trace_gaussian(surfs, wnm, w0, z0, m2))
        z_waists.append((w_item["primary"], wg["z_waist_offset"] * 1e3))
        if ww <= 0.0 or (not with_poly and not w_item["primary"]):
            continue
        if w_item["primary"]:
            bundles = field_results
        else:
            bundles, chiefs = _trace_fields(surfs, wnm, weighted_fields, ap)
            if weighted_edge is not None:
                edge_chiefs[wnm] = chiefs[weighted_edge]
        for bundle in bundles:
            fw = bundle["field_weight"]
            if fw <= 0.0:
                continue
            rms_v, opd_v = bundle["rms_um"], bundle["opd_rms"]
            w_tot = ww * fw
            poly_w_sum += w_tot
            poly_rms_sq += w_tot * rms_v * rms_v
            poly_opd_sq += w_tot * opd_v * opd_v

    poly_rms_um = math.sqrt(poly_rms_sq / poly_w_sum) if poly_w_sum > 0 else field_results[0]["rms_um"]
    poly_opd_rms = math.sqrt(poly_opd_sq / poly_w_sum) if poly_w_sum > 0 else field_results[0]["opd_rms"]

    axcl_um = 0.0
    paraxial_axcl_um = 0.0
    if len(wave_list) == 2:
        sec_z = next((z for is_p, z in z_waists if not is_p), g1["z_waist_offset"] * 1e3)
        axcl_um = float(sec_z - g1["z_waist_offset"] * 1e3)
        sec_bfl = next((b for is_p, b in bfls if not is_p), bfl_mm)
        paraxial_axcl_um = float((sec_bfl - bfl_mm) * 1e3) if (math.isfinite(sec_bfl) and math.isfinite(bfl_mm)) else axcl_um
    elif len(wave_list) > 2:
        zs = [z for _, z in z_waists]
        axcl_um = float(max(zs) - min(zs))
        bs = [b for _, b in bfls if math.isfinite(b)]
        paraxial_axcl_um = float((max(bs) - min(bs)) * 1e3) if len(bs) >= 2 else axcl_um

    chief_edge_p = primary_chiefs[edge_idx]
    telecentric_deg = math.degrees(math.asin(min(1.0, math.hypot(float(chief_edge_p["L"][0]), float(chief_edge_p["M"][0])))))
    lacl_um = 0.0
    if edge_mag > 1e-9 and len(wave_list) >= 2:
        cx_p, cy_p = float(chief_edge_p["x"][0]), float(chief_edge_p["y"][0])
        for w_item in wave_list:
            if w_item["primary"]:
                continue
            wnm = w_item["nm"]
            c_sec = edge_chiefs.get(wnm)
            if c_sec is None:  # Quick model or a zero-weight row still needs lateral color.
                l0, m0, n0 = field_dir(edge_def["x"], edge_def["y"])
                c_sec = trace_rays_3d(surfs, wnm, [-z_ep * (l0 / n0)], [-z_ep * (m0 / n0)], [l0], [m0], [n0])
            cx_s, cy_s = float(c_sec["x"][0]), float(c_sec["y"][0])
            if len(wave_list) == 2:
                lacl_um = (cy_s - cy_p) * 1e3 if abs(edge_def["x"]) <= 1e-9 else (math.hypot(cx_s, cy_s) - math.hypot(cx_p, cy_p)) * 1e3
            else:
                lacl_um = max(lacl_um, math.hypot(cx_s - cx_p, cy_s - cy_p) * 1e3)

    geom = geometry_metrics(surfs)

    return {
        "surfs": surfs, "gauss1": g1, "gauss2": g2, "fields": field_results,
        "warnings": warnings, "pop": pop, "r_pupil": r_pupil, "aperture": ap,
        "wavelengths": w_info, "efl_mm": efl_mm, "bfl_mm": bfl_mm,
        "axcl_um": axcl_um, "paraxial_axcl_um": paraxial_axcl_um, "lacl_um": lacl_um,
        "telecentric_deg": telecentric_deg, "poly_rms_um": poly_rms_um, "poly_opd_rms": poly_opd_rms,
        "min_air_mm": geom["min_air_mm"], "min_glass_center_mm": geom["min_glass_center_mm"],
        "min_glass_edge_mm": geom["min_glass_edge_mm"],
        "w_eff_um": w_eff_um,
        "strehl_eff": strehl_eff, "d_chr_um": d_chr_um, "rb87": rb87,
        "transmission": transmission, "rb87_effective": rb87_effective,
    }


def optimize_dls(design: dict[str, Any], mode: str = "focus") -> dict[str, Any]:
    """Damped Least Squares (Levenberg-Marquardt / TRF) optimization on V-marked spacings."""
    out = copy.deepcopy(design)
    comps = out.get("components", [])
    var_idx = [i for i, c in enumerate(comps[:-1]) if c.get("varD")]
    if not var_idx:
        raise ValueError("未选择优化间距，请在镜头表勾选优化 V (varD)")

    x0 = np.array([max(0.5, float(comps[i].get("d", 10.0))) for i in var_idx], dtype=float)
    lb = np.full_like(x0, 0.5)
    ub = np.maximum(x0 * 3.0 + 100.0, 800.0)

    def residuals(vec: np.ndarray) -> np.ndarray:
        for k, ci in enumerate(var_idx):
            comps[ci]["d"] = float(vec[k])
        res = analyze(out, with_pop=False)
        f0 = res["fields"][0]
        fe = res["fields"][-1]
        terms = [
            f0["rms_um"] * 2.0,
            f0["opd_rms"] * 12.0,
            res["gauss1"]["z_waist_offset"] * 1e3 * 0.4,
            fe["rms_um"] * (0.8 if mode == "4f" else 0.35),
        ]
        if res["gauss2"] is not None:
            terms.append(res["d_chr_um"] * 0.03)
        return np.array(terms, dtype=float)

    sol = least_squares(residuals, x0, bounds=(lb, ub), xtol=1e-6, ftol=1e-6, max_nfev=80)
    for k, ci in enumerate(var_idx):
        comps[ci]["d"] = round(float(sol.x[k]), 6)
    return {"design": out, "analysis": analyze(out, with_pop=True), "nfev": int(sol.nfev), "cost": float(sol.cost)}


def tolerance_monte_carlo(design: dict[str, Any], n_trials: int = 50, seed: int = 42,
                          d_tol_mm: float = 0.25, decenter_mm: float = 0.15,
                          tilt_deg: float = 0.10, win_tol_mm: float = 0.08) -> dict[str, Any]:
    """Monte Carlo tolerance study for laboratory assembly errors."""
    from optics_tolerance import apply_compensators, default_compensators

    focus = default_compensators(design)[:1] if any((d_tol_mm, decenter_mm, tilt_deg, win_tol_mm)) else []
    rng = np.random.default_rng(seed)
    strehls, rms_vals = [], []
    for _ in range(n_trials):
        trial = copy.deepcopy(design)
        comps = trial.get("components", [])
        for c in comps[:-1]:
            kind = resolve_part(c).get("kind", "")
            if kind in ("DOUBLET", "SINGLET", "OBJECTIVE", "REAL_OBJECTIVE", "WINDOW", "PLATE"):
                c["d"] = max(0.0, float(c.get("d", 0.0)) + float(rng.uniform(-d_tol_mm, d_tol_mm)))
                c["decenterX"] = float(c.get("decenterX", 0)) + float(rng.uniform(-decenter_mm, decenter_mm))
                c["decenterY"] = float(c.get("decenterY", 0)) + float(rng.uniform(-decenter_mm, decenter_mm))
                c["tiltXDeg"] = float(c.get("tiltXDeg", 0)) + float(rng.uniform(-tilt_deg, tilt_deg))
                c["tiltYDeg"] = float(c.get("tiltYDeg", 0)) + float(rng.uniform(-tilt_deg, tilt_deg))
            if kind == "WINDOW":
                base_t = float(resolve_part(c).get("t", 4.0))
                c["t"] = max(0.5, base_t + float(rng.uniform(-win_tol_mm, win_tol_mm)))
        res, _ = apply_compensators(trial, focus, fast=True)
        strehls.append(res["fields"][0]["strehl"])
        rms_vals.append(res["fields"][0]["rms_um"])
    s_arr = np.array(strehls)
    r_arr = np.array(rms_vals)
    return {
        "n_trials": n_trials,
        "strehl_median": float(np.median(s_arr)),
        "strehl_p05": float(np.percentile(s_arr, 5)),
        "rms_median_um": float(np.median(r_arr)),
        "rms_p95_um": float(np.percentile(r_arr, 95)),
        "yield_diffraction_pct": float(np.mean(s_arr >= 0.80) * 100.0),
        "strehls": s_arr,
        "rms_vals": r_arr,
    }


from optics_zmx import (  # noqa: E402
    _note_check as _note_check,
    _project_notes as _project_notes,
    _read_project_notes as _read_project_notes,
    read_zmx_file as _read_zmx_file,
    snapshot_design as _snapshot_design_impl,
    write_zmx_file as _write_zmx_file,
)


def snapshot_design(design: dict[str, Any]) -> dict[str, Any]:
    """Freeze the catalog values in archival files, preserving per-component overrides."""
    return _snapshot_design_impl(design, resolve_part)


def read_zmx(path: Path, custom_glasses: dict[str, Any] | None = None) -> dict[str, Any]:
    """Read Zemax OpticStudio Sequential .zmx file (UTF-16LE BOM or UTF-8/ASCII)."""
    return _read_zmx_file(
        path,
        expand_surfaces=expand_surfaces,
        paraxial_entrance_pupil=paraxial_entrance_pupil,
        custom_glasses=custom_glasses,
    )


def write_zmx(design: dict[str, Any], path: Path, *, include_project: bool = True) -> Path:
    """Export a sequential approximation with optional project-specific NOTE data."""
    return _write_zmx_file(
        design,
        path,
        expand_surfaces=expand_surfaces,
        resolve_wavelengths=resolve_wavelengths,
        resolve_aperture=resolve_aperture,
        resolve_fields=resolve_fields,
        resolve_part=resolve_part,
        include_project=include_project,
    )


def _report_fonts(plt):
    from matplotlib.font_manager import fontManager
    installed = {f.name for f in fontManager.ttflist}
    choices = ("PingFang SC", "PingFang SC Local", "Noto Sans CJK SC", "Microsoft YaHei",
               "Heiti SC", "Hiragino Sans GB", "SimHei")
    cjk = next((name for name in choices if name in installed), None)
    fonts = ["DejaVu Sans"] + ([cjk] if cjk else [])
    plt.rcParams["font.family"] = fonts
    plt.rcParams["axes.unicode_minus"] = False
    return fonts


def _field_label(x_deg: float, y_deg: float) -> str:
    return f"({x_deg:g}°, {y_deg:g}°)" if x_deg else f"{y_deg:g}°"


def render_report(design: dict[str, Any], analysis: dict[str, Any],
                  tol: dict[str, Any] | None, stem: Path) -> tuple[Path, Path]:
    """Generate a 6-panel Zemax engineering diagnostic sheet (PDF + PNG)."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    _report_fonts(plt)

    method = "FFT" if analysis.get("pop") else "quick"
    wave = analysis["wavelengths"]["primary_nm"]
    wave2 = analysis["wavelengths"]["secondary_nm"]
    fig = plt.figure(figsize=(14.0, 8.8), dpi=200, facecolor="white")
    gs = fig.add_gridspec(2, 3, height_ratios=[1.05, 1.0], hspace=0.36, wspace=0.52)
    title_str = (
        f"{design.get('name', 'Optical Design')}   |   λ={wave:g} nm"
        + (f" / {wave2:g} nm" if wave2 else "")
        + f"   |   L={analysis['gauss1']['total_length']:.1f} mm"
        + f"   |   w_eff={analysis['w_eff_um']:.2f} μm   |   Strehl({method})={analysis['strehl_eff']:.3f}"
    )
    fig.suptitle(title_str, fontsize=11.5, fontweight=600, color="#163240", y=0.975)

    # Panel (a): 2D Layout + Ray Fan + Gaussian Envelope
    ax_lay = fig.add_subplot(gs[0, :2])
    g1 = analysis["gauss1"]
    ax_lay.fill_between(g1["z"], -g1["w"], g1["w"], color="#0d9488", alpha=0.14, label=f"Gaussian 1/e^2 ({wave:g} nm)")
    ax_lay.plot(g1["z"], g1["w"], color="#0d9488", lw=1.0, alpha=0.7)
    ax_lay.plot(g1["z"], -g1["w"], color="#0d9488", lw=1.0, alpha=0.7)
    surfs = analysis["surfs"]
    for i, s in enumerate(surfs):
        ca = s["ca"]
        if s["glass"] != "AIR" and i + 1 < len(surfs):
            nxt = surfs[i + 1]
            ax_lay.fill([s["z"], nxt["z"], nxt["z"], s["z"]], [-ca, -ca, ca, ca],
                        color="#cbe7f2", edgecolor="#2a5a70", lw=0.9, alpha=0.75)
        elif s["surfType"] in ("OBJECTIVE", "PARAXIAL"):
            ax_lay.plot([s["z"], s["z"]], [-ca, ca], color="#0c5c54", lw=3.0)
        elif s.get("isStop") or s.get("isImage"):
            ax_lay.plot([s["z"], s["z"]], [-ca, ca], color="#b91c1c" if s.get("isImage") else "#64748b",
                        lw=1.6 if s.get("isImage") else 1.0, ls="-" if s.get("isImage") else "--")
    fcolors = ["#08766d", "#d97706", "#b91c1c"]
    for fi, fr in enumerate(analysis["fields"]):
        pz, py = fr["fan"]["path_z"], fr["fan"]["path_y"]
        for r_idx in range(pz.shape[1]):
            ax_lay.plot(pz[:, r_idx], py[:, r_idx], color=fcolors[fi % 3], lw=0.85, alpha=0.82,
                        label="Field " + _field_label(fr["field_x_deg"], fr["field_y_deg"]) if r_idx == 0 else None)
    ax_lay.set_title("(a) 2D Optical Layout, Real Rays & Gaussian Envelope", fontsize=10, loc="left")
    ax_lay.set_xlabel("z (mm)")
    ax_lay.set_ylabel("y (mm)")
    ax_lay.grid(True, alpha=0.25)
    ax_lay.legend(fontsize=7.5, loc="upper left", ncol=2, frameon=True)

    # Panel (b): Gaussian Beam w(z) vs Clear Aperture Limit
    ax_beam = fig.add_subplot(gs[0, 2])
    ax_beam.plot(g1["z"], g1["w"], color="#08766d", lw=1.8, label=f"{wave:g} nm")
    if analysis["gauss2"] is not None:
        g2 = analysis["gauss2"]
        ax_beam.plot(g2["z"], g2["w"], color="#d97706", lw=1.3, ls="--", label=f"{wave2:g} nm")
    z_ca = [s["z"] for s in surfs if not s.get("isImage")]
    lim_ca = [s["ca"] / 1.5 for s in surfs if not s.get("isImage")]
    ax_beam.scatter(z_ca, lim_ca, marker="_", s=90, color="#dc2626", lw=2, label="CA / 1.5 limit")
    ax_beam.set_title("(b) Beam Radius w(z) & Clipping Check", fontsize=10, loc="left")
    ax_beam.set_xlabel("z (mm)")
    ax_beam.set_ylabel("w(z) (mm)")
    ax_beam.grid(True, alpha=0.25)
    ax_beam.legend(fontsize=7.5)

    # Panel (c): Multi-Field Spot Diagram + Airy Disk
    ax_spot = fig.add_subplot(gs[1, 0])
    ang = np.linspace(0, 2 * math.pi, 120)
    airy0 = analysis["fields"][0]["airy_um"]
    ax_spot.plot(airy0 * np.cos(ang), airy0 * np.sin(ang), "k--", lw=1.1, label=f"Airy (r={airy0:.2f} μm)")
    for fi, fr in enumerate(analysis["fields"]):
        ok = ~fr["clipped"]
        ax_spot.scatter(fr["dx_um"][ok], fr["dy_um"][ok], s=14, alpha=0.75, color=fcolors[fi % 3],
                        label=f"{_field_label(fr['field_x_deg'], fr['field_y_deg'])} RMS={fr['rms_um']:.2f} μm")
    ax_spot.set_aspect("equal", "box")
    ax_spot.set_title("(c) Spot Diagram (Image Plane)", fontsize=10, loc="left")
    ax_spot.set_xlabel("Δx (μm)")
    ax_spot.set_ylabel("Δy (μm)")
    ax_spot.grid(True, alpha=0.25)
    ax_spot.legend(fontsize=7.2, loc="upper right")

    # Panel (d): Wavefront OPD Map (waves)
    ax_opd = fig.add_subplot(gs[1, 1])
    pop = analysis["pop"]
    if pop is not None:
        im = ax_opd.imshow(pop["opd_map"], origin="lower", extent=[-1, 1, -1, 1], cmap="RdBu_r")
        cb = plt.colorbar(im, ax=ax_opd, fraction=0.046, pad=0.03)
        cb.set_label("OPD (λ)", fontsize=8.5, labelpad=2)
        cb.ax.tick_params(labelsize=7.5)
    ax_opd.set_title(f"(d) Exit Pupil OPD (RMS={analysis['fields'][0]['opd_rms']:.3f} λ)", fontsize=10, loc="left")
    ax_opd.set_xlabel("Normalized Px")
    ax_opd.set_ylabel("Normalized Py")

    # Panel (e): 2D POP Diffraction Focal PSF OR Tolerance Histogram
    ax_psf = fig.add_subplot(gs[1, 2])
    if pop is not None:
        ax_u = pop["axis_um"]
        span = max(2.5, pop["waist_pop_um"] * 4.0)
        sel = np.abs(ax_u) <= span
        sub = pop["psf"][np.ix_(sel, sel)]
        ax_psf.imshow(sub, origin="lower", extent=[-span, span, -span, span], cmap="inferno", interpolation="bilinear")
        rb = analysis["rb87_effective"]
        subtitle = (f"w_FFT={pop['waist_pop_um']:.2f} μm · U0={rb['u_mk']:.2f} mK · fr={rb['fr_khz']:.0f} kHz"
                    if rb.get("valid") else f"w_FFT={pop['waist_pop_um']:.2f} μm · Strehl={pop['strehl_pop']:.3f}")
        ax_psf.set_title(f"(e) Scalar PSF\n{subtitle}", fontsize=9.2, loc="left")
        ax_psf.set_xlabel("x (μm)")
        ax_psf.set_ylabel("y (μm)")

    if tol is not None:
        footer = (
            f"Monte Carlo Tolerance ({tol['n_trials']} trials, ±0.25 mm axial, ±0.15 mm decenter, ±0.1° tilt, ±0.08 mm window):   "
            f"Median Strehl = {tol['strehl_median']:.3f}  |  5th-pct Strehl = {tol['strehl_p05']:.3f}  |  "
            f"95th-pct RMS = {tol['rms_p95_um']:.2f} μm  |  Diffraction-Limited Yield (S≥0.8) = {tol['yield_diffraction_pct']:.1f}%"
        )
        fig.text(0.5, 0.014, footer, ha="center", fontsize=8.8, color="#1f4152",
                 bbox={"boxstyle": "round,pad=0.35", "facecolor": "#eef6f6", "edgecolor": "#bdd6d6"})

    stem.parent.mkdir(parents=True, exist_ok=True)
    pdf_path = stem.with_suffix(".pdf")
    png_path = stem.with_suffix(".png")
    fig.savefig(pdf_path, bbox_inches="tight")
    fig.savefig(png_path, dpi=220, bbox_inches="tight")
    plt.close(fig)
    return pdf_path, png_path


def main():
    parser = argparse.ArgumentParser(description="冷原子顺序光路设计与估算")
    parser.add_argument("file", nargs="?", type=Path, help="输入 .optics.json 或 Zemax .zmx 文件")
    parser.add_argument("--list", action="store_true", help="列出内置冷原子光路设计模板")
    parser.add_argument("--preset", help="使用指定内置模板名称")
    parser.add_argument("--optimize", choices=("focus", "4f", "mfe", "desensitize"), help="运行优化：focus/4f/mfe(全自由度)/desensitize(2025抗公差脱敏)")
    parser.add_argument("--allow-curv", action="store_true", help="优化时开放曲率半径 R 为自由变量")
    parser.add_argument("--allow-conic", action="store_true", help="优化时开放圆锥系数 k 为自由变量")
    parser.add_argument("--allow-asphere", action="store_true", help="优化时开放圆锥系数与偶次非球面 A4/A6 为自由变量")
    parser.add_argument("--save-design", type=Path, help="将最终（或优化后）处方另存为 .optics.json")
    parser.add_argument("--tolerance", type=int, default=0, help="运行蒙特卡洛公差分析样本数（如 60）")
    parser.add_argument("--full-tolerance", action="store_true", help="运行完整 Zemax TDE 灵敏度(Worst Offenders)+反灵敏度+多补偿器蒙特卡洛+6联图公差报告")
    parser.add_argument("--tol-grade", choices=("commercial", "standard", "precision"), default="standard", help="公差等级")
    parser.add_argument("--tol-dist", choices=("normal", "uniform", "parabolic"), default="normal", help="蒙特卡洛采样分布")
    parser.add_argument("--stock-search", action="store_true", help="搜索 Thorlabs 商售 4f 双胶合最优组合")
    parser.add_argument("--report", action="store_true", help="生成六联诊断图 PDF、PNG，Optiland 另存设计与结果 JSON")
    parser.add_argument("--export-zmx", action="store_true", help="导出标准 Zemax OpticStudio .zmx 文件")
    parser.add_argument("--engine", choices=("builtin", "optiland", "auto"), default="builtin",
                        help="光学计算内核：builtin(内置快速引擎) / optiland(Optiland 0.7+ 精确内核) / auto")
    parser.add_argument("--vectorial", action="store_true", help="使用高 NA 矢量 FFT PSF（需 Optiland 内核）")
    polarizations = ("H", "V", "RCP", "LCP", "unpolarized")
    parser.add_argument("--pol", choices=polarizations, default=None, help="矢量 PSF 入射偏振态（默认读取处方设置或 H）")
    parser.add_argument("--ghosts", action="store_true", help="运行双反射鬼像风险检查（需 Optiland 内核）")
    array_input = parser.add_mutually_exclusive_group()
    array_input.add_argument("--sites", help="位点矩阵，例如 o.o/.o./o-o，- 表示无光镊")
    parser.add_argument("--span-um", type=float, help="阵列全宽 μm，单列时为全高，默认按处方视场")
    array_input.add_argument("--array", metavar="NxM", help="运行 2D 光镊阵列级评估（如 5x5），输出阱深均匀性与反畸变标定")
    parser.add_argument("--species", choices=("Rb87", "Cs133", "Sr88", "Yb171"), default=None, help="中性原子种类（默认读取处方设置或 Rb87）")
    parser.add_argument("--export-cal", type=Path, help="将 2D 阵列反畸变标定表导出为 JSON")
    parser.add_argument("--focus-scan", metavar="SPEC",
                        help="多波长阵列焦面扫描偏移 (µm)，如 -1.2:0.2:0.2 或 -1.0,-0.735,0（自动包含 0）")
    parser.add_argument("--focus-waves", metavar="W1,W2,...",
                        help="焦面扫描波长列表 (nm)，如 813,780,795；默认取处方波长表，主波长优先")
    parser.add_argument("--focus-workers", type=int, metavar="N",
                        help="焦面扫描的并行进程数上限（0 自动，1 串行，默认自动）")
    parser.add_argument("--export-focus-csv", type=Path, help="将焦面扫描汇总导出为 CSV（需配合 --focus-scan）")
    parser.add_argument("--multiwave", action="store_true", help="运行多波长套准与边缘横向色差检查")
    parser.add_argument("--blackbox", type=Path, help="加载 Zemax 导出的商用物镜 Zernike 波前 JSON 替换光路物镜")
    parser.add_argument("--agf-dir", action="append", default=[], help="指定 Zemax .AGF 玻璃目录（可多次传入）")
    parser.add_argument("--agf", action="append", default=[], type=Path, help="加载 Zemax .AGF 玻璃库文件（可多次传入）")
    parser.add_argument("--coating", choices=list(COATINGS.keys()), help="覆盖全局镀膜策略 (auto/AR-B/AR-A/AR-C/AR-UV/AR-COLD-ATOM/UNCOATED)")
    parser.add_argument("--out", type=Path, default=OUT_DIR, help="输出目录")
    raw_argv = list(sys.argv[1:])
    norm_argv: list[str] = []
    i = 0
    while i < len(raw_argv):
        tok = raw_argv[i]
        if tok in ("--focus-scan", "--sites") and i + 1 < len(raw_argv):
            nxt = raw_argv[i + 1]
            if nxt.startswith("-") and not nxt.startswith("--"):
                norm_argv.append(f"{tok}={nxt}")
                i += 2
                continue
        norm_argv.append(tok)
        i += 1
    args = parser.parse_args(norm_argv)

    cli_custom_glasses: dict[str, Any] = {}
    for agf_path in args.agf:
        cli_custom_glasses.update(read_agf(agf_path)["glasses"])
    for d in args.agf_dir:
        dp = Path(d).expanduser()
        if dp.is_dir():
            for fp in sorted(dp.glob("*.agf")) + sorted(dp.glob("*.AGF")):
                cli_custom_glasses.update(read_agf(fp)["glasses"])

    if args.list:
        for name, p in PRESETS.items():
            print(f"- {name}  ({p['wave']} nm" + (f" / {p['wave2']} nm" if p.get("wave2") else "") + ")")
        return

    if args.file:
        if args.file.suffix.lower() == ".zmx":
            design = read_zmx(args.file, custom_glasses=cli_custom_glasses or None)
        else:
            loaded = json.loads(args.file.read_text(encoding="utf-8-sig"))
            design = loaded.get("design", loaded)
            if "components" not in design:
                parser.error("文件缺少设计处方，请用设计 JSON 或带设计快照的绘图 JSON")
        stem_name = args.file.stem
    elif args.preset:
        if args.preset not in PRESETS:
            sys.exit(f"未找到模板：{args.preset}。可用：{' / '.join(PRESETS)}")
        design = copy.deepcopy(PRESETS[args.preset])
        stem_name = args.preset
    else:
        first = next(iter(PRESETS))
        design = copy.deepcopy(PRESETS[first])
        stem_name = first

    if cli_custom_glasses:
        merged_g = dict(design.get("customGlasses") or {})
        merged_g.update(cli_custom_glasses)
        design["customGlasses"] = merged_g
    if args.coating:
        design["coating"] = args.coating

    array_requested = args.array is not None or args.sites is not None
    if not array_requested and (args.span_um is not None or args.export_cal or args.focus_scan is not None):
        parser.error("--span-um、--export-cal 和 --focus-scan 需要 --array 或 --sites")
    if args.focus_scan is None and any(x is not None for x in (args.focus_waves, args.export_focus_csv, args.focus_workers)):
        parser.error("--focus-waves、--export-focus-csv 和 --focus-workers 需要配合 --focus-scan")
    if args.focus_workers is not None and args.focus_workers < 0:
        parser.error("--focus-workers 须为非负整数")
    focus_offsets = focus_waves = None
    if args.focus_scan is not None:
        import optics_neutral_atom as na
        focus_offsets = na.parse_focus_offsets(args.focus_scan)
        focus_waves = na.parse_focus_waves(args.focus_waves, design)
    if args.blackbox:
        import optics_neutral_atom as na
        design = na.apply_blackbox_objective(design, args.blackbox)
        print(f"[Black-Box 物镜替换] 已加载 {args.blackbox}")

    # An omitted CLI flag preserves the per-surface switches in the design.
    variable_options = {
        "allow_curv": args.allow_curv or None,
        "allow_conic": args.allow_conic or args.allow_asphere or None,
        "allow_asphere": args.allow_asphere or None,
    }

    want_optiland = (
        args.engine == "optiland"
        or args.vectorial
        or args.ghosts
        or array_requested
        or args.blackbox
        or args.multiwave
        or (args.engine == "auto")
    )
    if want_optiland:
        import optics_optiland as oo
        if args.engine == "auto" and not oo.OPTILAND_AVAILABLE and not (args.vectorial or args.ghosts or array_requested or args.multiwave or args.blackbox):
            want_optiland = False

    if want_optiland:
        import optics_optiland as oo
        if args.full_tolerance or args.stock_search or args.optimize == "desensitize":
            parser.error("完整公差、库存搜索和脱敏优化仅支持内置引擎，请单独使用 --engine builtin")
        agf_dirs = args.agf_dir or None
        pol_arg = args.pol or design.get("polarization") or "H"
        if args.vectorial and pol_arg not in polarizations:
            parser.error("未知入射偏振态，请用 --pol 指定 " + " / ".join(polarizations))
        species_arg = args.species or (design.get("species") if design.get("species") in ("Rb87", "Cs133", "Sr88", "Yb171") else "Rb87")
        arr = mw = None
        if args.optimize in ("focus", "4f", "mfe"):
            if design.get("meritEditor"):
                print("提示 Optiland 原生目标为加权光斑及可选的波前和焦距项。要逐行使用快速评价函数，请用 --engine builtin --optimize mfe。", file=sys.stderr)
            res_opt = oo.optimize_optiland(design, with_analysis=False, agf_dirs=agf_dirs, **variable_options)
            if not res_opt["success"]:
                parser.error("Optiland TRF 未收敛，请检查优化变量和上下限")
            design = res_opt["design"]
            print(f"[Optiland TRF 优化完成] vars={res_opt['n_vars']}, merit {res_opt['merit_before']:.4g} -> {res_opt['merit_after']:.4g}")

        ol = oo.analyze_optiland(
            design,
            with_psf=True,
            vectorial=args.vectorial,
            polarization=pol_arg,
            with_ghosts=args.ghosts,
            psf_images=args.report,
            agf_dirs=agf_dirs,
        )
        px = ol["paraxial"]
        f0 = ol["fields"][0]
        print(f"设计: {design.get('name', stem_name)}  [{ol['engine']}]")
        print(f"  EFL={px['efl_mm']:.3f} mm | F/#={px['fno']:.3f} (NA={px['na_image']:.3f}) | 总长={px['total_length_mm']:.2f} mm")
        f0_label = _field_label(f0["field_x_deg"], f0["field_y_deg"])
        print(f"  {f0_label}: RMS={f0['rms_um']:.3f} μm (Airy={f0['airy_um']:.2f} μm) | OPD_RMS={f0['opd_rms_waves']:.4f} λ | "
              f"轴上 Strehl({ol['psf']['mode']}, {ol['psf']['polarization']})={ol['strehl_eff']:.4f}")
        print(f"  焦斑: wx={ol['psf']['waist_x_um']:.3f} μm, wy={ol['psf']['waist_y_um']:.3f} μm (椭圆率 {ol['psf']['ellipticity']:.4f}) | "
              f"色焦移={ol['chromatic']['axial_shift_um']:.2f} μm | 边缘横向色差={ol['chromatic']['lateral_color_um']:.3f} μm")
        print(f"  轴上功率 {ol['psf']['power_transmitted_mw']:.4f} mW | 过瞳 {ol['pupil']['clip_transmission']:.2%}"
              f" | 通光口径 {ol['psf']['aperture_transmission']:.2%} | 镀膜 {ol['transmission']['primary_t']:.2%}")
        for note in ol["notes"]:
            print("提示", note, file=sys.stderr)
        if args.ghosts and ol["ghosts"] is not None:
            haz = [g for g in ol["ghosts"] if g["hazard"]]
            print(f"  [鬼像检查] 共 {len(ol['ghosts'])} 组，近焦面危险鬼像 {len(haz)} 组")
            for g in haz[:5]:
                print(f"    · 表面 {g['surfaces']}: Δz={g['focus_shift_mm']:+.2f} mm, RMS={g['rms_radius_mm']:.3f} mm, E={g['energy_fraction']:.2e}")
        if array_requested:
            import optics_neutral_atom as na
            nx = ny = 1
            if args.array is not None:
                m_arr = re.fullmatch(r"(\d+)[xX](\d+)", args.array.strip())
                if not m_arr:
                    parser.error("--array 格式应为 NxM，例如 5x5")
                nx, ny = map(int, m_arr.groups())
            arr = na.evaluate_tweezer_array(
                design, nx=nx, ny=ny, species=species_arg, sites_matrix=args.sites,
                span_um=args.span_um, edge_image=args.report, vectorial=args.vectorial, polarization=pol_arg, agf_dirs=agf_dirs,
            )
            nx, ny = arr["grid_shape"]
            sm = arr["summary"]
            print(f"  [2D 阵列评估 {nx}x{ny} · {species_arg}] 跨度 {arr['span_um'][0]:.1f}×{arr['span_um'][1]:.1f} μm")
            print(f"    阱深: 均={sm['trap_depth_mean_mk']:.3f} mK (最小 {sm['trap_depth_min_mk']:.3f} mK, PV={sm['trap_depth_pv_pct']:.2f}%, RMS={sm['trap_depth_rms_pct']:.2f}%)")
            ratio = f"{sm['diffraction_limited_pct']:.1f}%" if not sm["unconverged_sites"] else f"待复核（{sm['unconverged_sites']} 个位点未收敛）"
            print(f"    Strehl 最小={sm['strehl_min']:.4f} | 衍射受限占比={ratio} | 最大畸变位点误差={sm['max_position_error_um']:.3f} μm")
            if args.export_cal:
                args.export_cal.parent.mkdir(parents=True, exist_ok=True)
                args.export_cal.write_text(json.dumps(arr["calibration_table"], ensure_ascii=False, indent=2), encoding="utf-8")
                print(f"    已导出反畸变标定表: {args.export_cal}")
            if focus_offsets is not None:
                arr["focus_scan"] = na.scan_array_focus(
                    design, arr, focus_offsets, waves_nm=focus_waves, agf_dirs=agf_dirs, workers=args.focus_workers or 0,
                )
                planes = arr["focus_scan"]["planes"]
                waves_out = arr["focus_scan"]["waves_nm"]
                best_common = max(planes, key=lambda p: (min(min(s) for s in p["strehl"]), -abs(p["dz_um"])))
                best_pri = max(planes, key=lambda p: (min(p["strehl"][0]), -abs(p["dz_um"])))
                waves_txt = "/".join(f"{w:g}" for w in waves_out)
                print(f"  [阵列焦面扫描 {len(planes)} 面 · {waves_txt} nm · {arr['psf_mode']}]")
                print(f"    多色最低最优: Δz={best_common['dz_um']:+.3f} μm (d={best_common['gap_mm']:.6f} mm), "
                      f"最低 Strehl={min(min(s) for s in best_common['strehl']):.5f}, "
                      f"最低阱深={min(best_common['depths_mk']):.4f} mK")
                if len(waves_out) > 1:
                    print(f"    主波长最优:   Δz={best_pri['dz_um']:+.3f} μm (d={best_pri['gap_mm']:.6f} mm), "
                          f"{waves_out[0]:g} nm 最低 Strehl={min(best_pri['strehl'][0]):.5f}")
                if args.export_focus_csv:
                    args.export_focus_csv.parent.mkdir(parents=True, exist_ok=True)
                    args.export_focus_csv.write_text("\ufeff" + na.format_focus_scan_csv(arr), encoding="utf-8")
                    print(f"    已导出焦面扫描 CSV: {args.export_focus_csv}")
        if args.multiwave:
            import optics_neutral_atom as na
            edge = max(abs(s["field_deg"][1]) for s in arr["sites"]) if arr else None
            mw = na.evaluate_multiwavelength_registration(design, max_field_deg=edge, agf_dirs=agf_dirs)
            print(f"  [多波长套准] 参考通道={mw['ref_channel']} ({mw['ref_wave_nm']} nm, y 视场 {mw['max_field_deg']:.4g}°)")
            for cname, cv in mw["channels"].items():
                print(f"    · {cname:<8} ({cv['wave_nm']:6.1f} nm): Δz={cv['axial_shift_um']:+8.2f} μm, "
                      f"边缘横向偏移={cv['lateral_offset_edge_um']:+7.3f} μm ({cv['lateral_offset_in_waists']:.2f} w0) -> {cv['status']}")
        if args.tolerance > 0:
            tol_ol = oo.tolerance_optiland(design, grade=args.tol_grade, n_trials=args.tolerance, agf_dirs=agf_dirs)
            print(f"  [Optiland 公差 N={tol_ol['n_trials']}] RMS 中位={tol_ol['rms_median_um']:.3f} μm, "
                  f"P95={tol_ol['rms_p95_um']:.3f} μm, 补偿器抖动 σ={tol_ol['comp_shift_std_mm']:.3f} mm")
        if args.report:
            from optics_report import render
            stem = re.sub(r"[/\\:*?\"<>|\s]+", "_", stem_name).strip("_")
            if stem.endswith(".optics"):
                stem = stem[:-7]
            files = render(design, ol, args.out / (stem + "_report"), array=arr, registration=mw)
            print("  已导出报告", *files)
        safe_stem = re.sub(r"[/\\:*?\"<>|\s]+", "_", stem_name).strip("_")
        if args.save_design:
            args.save_design.parent.mkdir(parents=True, exist_ok=True)
            args.save_design.write_text(json.dumps(design, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"  已保存设计 JSON: {args.save_design}")
        if args.export_zmx:
            zmx_p = write_zmx(design, args.out / f"{safe_stem}.zmx")
            print(f"  已导出 ZMX: {zmx_p}")
        return

    if args.stock_search:
        import optics_aberration as oa
        top = oa.search_stock_4f(w_in_mm=float(design.get("w0", 2.0)), target_mag=2.5,
                                 wave_nm=float(design.get("wave", 813)), wave2_nm=float(design.get("wave2", 780)), top_k=5)
        print("[商售 Thorlabs 4f 组合寻优 Top-5]")
        for i, item in enumerate(top, 1):
            print(f"  {i}. {item['l1']} + {item['l2']} ({item['mag']:.2f}×, L={item['total_length_mm']:.0f} mm) | "
                  f"S_axis={item['strehl_axis']:.4f} | S_edge={item['strehl_edge']:.4f} | dChr={item['d_chr_um']:.1f} μm")
        design = top[0]["design"]

    if args.optimize in ("focus", "4f"):
        res_opt = optimize_dls(design, mode=args.optimize)
        design, analysis = res_opt["design"], res_opt["analysis"]
        print(f"[DLS 优化完成] mode={args.optimize}, nfev={res_opt['nfev']}, cost={res_opt['cost']:.4g}")
    elif args.optimize == "mfe":
        import optics_aberration as oa
        res_opt = oa.optimize_mfe(design, **variable_options)
        if not res_opt["success"] or not res_opt["feasible"]:
            parser.error("MFE 未收敛或候选未满足硬约束，请检查评价函数和变量范围")
        design, analysis = res_opt["design"], res_opt["analysis"]
        print(f"[MFE 全自由度优化完成] vars={res_opt['n_vars']}, nfev={res_opt['nfev']}, "
              f"merit {res_opt['merit_before']:.3g} -> {res_opt['merit_after']:.3g}")
    elif args.optimize == "desensitize":
        import optics_aberration as oa
        res_opt = oa.optimize_desensitized(design, **variable_options)
        design, analysis = res_opt["design"], res_opt["analysis"]
        print(f"[2025 脱敏抗公差优化完成] vars={res_opt['n_vars']}, scenarios={res_opt['n_scenarios']}, nfev={res_opt['nfev']}")
    else:
        analysis = analyze(design, with_pop=True)

    method = "标量 FFT" if analysis.get("pop") else "快速估算"
    f0 = analysis["fields"][0]
    for warning in analysis["warnings"]:
        print("提示", warning, file=sys.stderr)
    print(f"设计: {design.get('name', stem_name)}")
    print(f"  总长: {analysis['gauss1']['total_length']:.2f} mm | 等效束腰({method}): {analysis['w_eff_um']:.2f} μm | "
          f"色焦移: {analysis['d_chr_um']:.1f} μm")
    print(f"  {_field_label(f0['field_x_deg'], f0['field_y_deg'])}: RMS={f0['rms_um']:.3f} μm (Airy={f0['airy_um']:.2f} μm) | "
          f"OPD_RMS={f0['opd_rms']:.3f} λ | Strehl({method})={analysis['strehl_eff']:.3f}")
    if analysis["rb87_effective"].get("valid"):
        rb = analysis["rb87_effective"]
        print(f"  Rb-87 光镊: U0={rb['u_mk']:.2f} mK ({rb['u_mhz']:.1f} MHz) | "
              f"fr={rb['fr_khz']:.1f} kHz | fz={rb['fz_khz']:.1f} kHz | Γ_Rayleigh≈{rb['gamma_sc']:.1f} s^-1")

    tol = None
    if args.tolerance > 0:
        tol = tolerance_monte_carlo(design, n_trials=args.tolerance)
        print(f"  公差({tol['n_trials']}次): Strehl 中位={tol['strehl_median']:.3f}, "
              f"P05={tol['strehl_p05']:.3f}, RMS P95={tol['rms_p95_um']:.2f} μm, 衍射受限良率={tol['yield_diffraction_pct']:.1f}%")

    safe_stem = re.sub(r"[/\\:*?\"<>|\s]+", "_", stem_name).strip("_")
    if args.full_tolerance:
        import optics_aberration as oa
        import optics_tolerance as ot
        diag = oa.compute_aberration_diagnostics(design)
        sens = ot.run_sensitivity(design, grade=args.tol_grade)
        inv = ot.run_inverse_sensitivity(design, grade=args.tol_grade)
        n_mc = args.tolerance if args.tolerance > 0 else 60
        mc = ot.run_monte_carlo(design, n_trials=n_mc, dist=args.tol_dist, grade=args.tol_grade,
                                save_worst_zmx=args.out / f"{safe_stem}_worst_mc.zmx")
        print(f"  [灵敏度分析] Nominal S={sens['nominal']['strehl']:.3f} -> RSS Est S={sens['rss']['est_strehl']:.3f}")
        for r in sens["worst_offenders"][:5]:
            print(f"    · {r['op']:<8} {r['label']} (±{r['tol']}{r['unit']}): ΔOPD={r['delta_opd']:.4f}λ, ΔS=-{r['delta_strehl']:.3f}")
        print(f"  [蒙特卡洛 N={n_mc}] Median S={mc['strehl_median']:.3f}, P05={mc['strehl_p05']:.3f}, "
              f"良率(S≥0.8)={mc['yield_s80_pct']:.1f}%, 最差样本 ZMX: {mc['worst_zmx']}")
        t_pdf, t_png = ot.render_aberration_tolerance_report(design, diag, sens, inv, mc, args.out / f"{safe_stem}_tolerance_report")
        print(f"  已导出像差与公差报告: {t_pdf} / {t_png}")
    if args.save_design:
        args.save_design.parent.mkdir(parents=True, exist_ok=True)
        args.save_design.write_text(json.dumps(design, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"  已保存设计 JSON: {args.save_design}")
    if args.export_zmx:
        zmx_p = write_zmx(design, args.out / f"{safe_stem}.zmx")
        print(f"  已导出 ZMX: {zmx_p}（等效物镜用近轴面，多片处方逐面导出）")
    if args.report:
        pdf_p, png_p = render_report(design, analysis, tol, args.out / f"{safe_stem}_report")
        print(f"  已导出报告: {pdf_p} / {png_p}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as exc:
        sys.exit(str(exc))
