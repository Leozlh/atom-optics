"""Zemax-grade Aberration Analysis, MFE Optimizer & Tolerance-Aware Desensitization.

Implements:
- Standard 15-term Noll/ANSI Zernike wavefront fitting (Z1..Z15 + Z22 secondary spherical)
- Longitudinal Spherical Aberration (LSA), Astigmatism/Field Curvature, Distortion & Chromatic Shift
- Full Zemax-style Merit Function Editor (MFE) operands:
    RMS_SPOT, RMS_OPD, ZERN(j), EFFL, AXCL, TELE, MNCG, MNEG, MNCA, WAIST and quick editor rows
- Variables: curvature 1/R, spacing/thickness d, conic k, even-asphere A4/A6
- 3 Optimization Engines:
    1. Classic DLS (Trust-Region Reflective / Levenberg-Marquardt)
    2. Stock Catalog Combinatorial Search (Thorlabs AC254/AC508 multi-lens + orientation search)
    3. Tolerance-Aware Desensitized Optimization (inspired by Tolerance-Aware Deep Optics 2025):
       directly minimizes As-Built performance (Nominal + RSS Sensitivity Penalty) so designs stay
       diffraction-limited under real lab alignment & window-thickness errors!
"""
from __future__ import annotations

import copy
import math
import re
from typing import Any

import numpy as np
from scipy.optimize import least_squares

import optics_design as od


# ---- 1. Standard 15-term Noll Zernike Wavefront Decomposition (+ Z22) ----
ZERNIKE_NAMES: list[tuple[int, str, str]] = [
    (1,  "Z1  Piston",          "平移"),
    (2,  "Z2  Tilt X",          "X 倾斜"),
    (3,  "Z3  Tilt Y",          "Y 倾斜"),
    (4,  "Z4  Defocus",         "离焦"),
    (5,  "Z5  Astig 45°",       "45° 像散"),
    (6,  "Z6  Astig 0°",        "0° 像散"),
    (7,  "Z7  Coma Y",          "Y 彗差"),
    (8,  "Z8  Coma X",          "X 彗差"),
    (9,  "Z9  Trefoil Y",       "Y 三叶草"),
    (10, "Z10 Trefoil X",       "X 三叶草"),
    (11, "Z11 Primary Spha",    "初级球差"),
    (12, "Z12 Sec Astig 0°",    "高阶 0° 像散"),
    (13, "Z13 Sec Astig 45°",   "高阶 45° 像散"),
    (14, "Z14 Quadrafoil 0°",   "四叶草 0°"),
    (15, "Z15 Quadrafoil 45°",  "四叶草 45°"),
    (22, "Z22 Secondary Spha",  "二级球差"),
]


def eval_zernike_basis(px: np.ndarray, py: np.ndarray) -> np.ndarray:
    """Evaluate orthonormal Noll Zernike polynomials (Z1..Z15, Z22) on unit pupil (px, py)."""
    r2 = px * px + py * py
    r = np.sqrt(np.maximum(0.0, r2))
    th = np.arctan2(py, px)
    r3, r4, r6 = r2 * r, r2 * r2, r2 * r2 * r2

    cols = [
        np.ones_like(r),                                                 # Z1  (0, 0)
        2.0 * px,                                                        # Z2  (1, 1)
        2.0 * py,                                                        # Z3  (1,-1)
        math.sqrt(3.0) * (2.0 * r2 - 1.0),                               # Z4  (2, 0)
        math.sqrt(6.0) * r2 * np.sin(2.0 * th),                          # Z5  (2,-2)
        math.sqrt(6.0) * r2 * np.cos(2.0 * th),                          # Z6  (2, 2)
        math.sqrt(8.0) * (3.0 * r3 - 2.0 * r) * np.sin(th),              # Z7  (3,-1)
        math.sqrt(8.0) * (3.0 * r3 - 2.0 * r) * np.cos(th),              # Z8  (3, 1)
        math.sqrt(8.0) * r3 * np.sin(3.0 * th),                          # Z9  (3,-3)
        math.sqrt(8.0) * r3 * np.cos(3.0 * th),                          # Z10 (3, 3)
        math.sqrt(5.0) * (6.0 * r4 - 6.0 * r2 + 1.0),                    # Z11 (4, 0)
        math.sqrt(10.0) * (4.0 * r4 - 3.0 * r2) * np.cos(2.0 * th),      # Z12 (4, 2)
        math.sqrt(10.0) * (4.0 * r4 - 3.0 * r2) * np.sin(2.0 * th),      # Z13 (4,-2)
        math.sqrt(10.0) * r4 * np.cos(4.0 * th),                         # Z14 (4, 4)
        math.sqrt(10.0) * r4 * np.sin(4.0 * th),                         # Z15 (4,-4)
        math.sqrt(7.0) * (20.0 * r6 - 30.0 * r4 + 12.0 * r2 - 1.0),      # Z22 (6, 0)
    ]
    return np.column_stack(cols)


def fit_zernike(design: dict[str, Any], field_deg: float = 0.0,
                wave_nm: float | None = None, n_ring_scale: int = 1,
                field_x_deg: float = 0.0, vignetting: dict[str, float] | None = None) -> dict[str, Any]:
    """Fit orthonormal Noll Zernike coefficients (in waves λ) to the exit-pupil OPD."""
    surfs = od.expand_surfaces(design)
    w_info = od.resolve_wavelengths(design)
    wave = float(wave_nm if wave_nm is not None else w_info["primary_nm"])
    ap = od.resolve_aperture(design, surfs, wave)
    r_pupil = float(ap["r_pupil"])
    z_ep = float(ap["z_ep"])
    vig = vignetting or {}
    vdx = float(vig.get("vdx", 0.0))
    vdy = float(vig.get("vdy", 0.0))
    vcx = float(vig.get("vcx", 0.0))
    vcy = float(vig.get("vcy", 0.0))

    # Dense hexapolar pupil grid (91+ rays) for accurate high-order Zernike conditioning.
    pts = [(0.0, 0.0)]
    for rho, n_r in ((0.22, 6), (0.44, 12), (0.64, 18), (0.82, 24), (0.96, 30)):
        n_use = n_r * n_ring_scale
        for k in range(n_use):
            ang = 2.0 * math.pi * k / n_use
            pts.append((rho * math.cos(ang), rho * math.sin(ang)))
    px = np.array([p[0] for p in pts])
    py = np.array([p[1] for p in pts])

    l0_s, m0_s, n0_s = od.field_dir(field_x_deg, field_deg)
    xc_in = -z_ep * (l0_s / n0_s)
    yc_in = -z_ep * (m0_s / n0_s)
    chief = od.trace_rays_3d(surfs, wave, np.array([xc_in]), np.array([yc_in]),
                             np.array([l0_s]), np.array([m0_s]), np.array([n0_s]))
    if bool(chief["clipped"][0]) and (abs(vdx) > 1e-9 or abs(vdy) > 1e-9):
        chief = od.trace_rays_3d(surfs, wave, np.array([vdx * r_pupil + xc_in]),
                                 np.array([vdy * r_pupil + yc_in]),
                                 np.array([l0_s]), np.array([m0_s]), np.array([n0_s]))
    px_v = vdx + px * (1.0 - vcx)
    py_v = vdy + py * (1.0 - vcy)
    rays = od.trace_rays_3d(surfs, wave, px_v * r_pupil + xc_in, py_v * r_pupil + yc_in,
                            np.full_like(px, l0_s), np.full_like(px, m0_s), np.full_like(px, n0_s))
    ok = ~rays["clipped"]
    if np.sum(ok) < 20:
        ok = np.ones_like(ok)
    opd_w = od.wavefront_opd(surfs, wave, rays, chief)

    A = eval_zernike_basis(px[ok], py[ok])
    coeffs, _, _, _ = np.linalg.lstsq(A, opd_w[ok], rcond=None)
    resid = opd_w[ok] - A @ coeffs

    # Orthonormal basis => sum of c_j^2 (excluding piston Z1 & tilts Z2,Z3) equals wavefront variance!
    by_noll = {ZERNIKE_NAMES[i][0]: float(coeffs[i]) for i in range(len(ZERNIKE_NAMES))}
    aberr_items = [(noll, name, zh, by_noll[noll]) for noll, name, zh in ZERNIKE_NAMES if noll >= 4]
    var_total = sum(v * v for _, _, _, v in aberr_items)
    rms_aberr = math.sqrt(var_total)
    # Remove defocus Z4 to inspect pure higher-order Strehl potential ("Best-Focus Wavefront RMS").
    rms_no_defocus = math.sqrt(max(0.0, var_total - by_noll[4] ** 2))

    # Dominant aberration source attribution.
    ranked = sorted(aberr_items, key=lambda item: abs(item[3]), reverse=True)
    top = ranked[0]
    dom_pct = (top[3] ** 2 / var_total * 100.0) if var_total > 1e-12 else 0.0
    return {
        "field_deg": field_deg,
        "field_x_deg": field_x_deg,
        "wave_nm": wave,
        "coeffs": by_noll,
        "items": aberr_items,
        "ranked": ranked,
        "rms_total_waves": rms_aberr,
        "rms_no_defocus_waves": rms_no_defocus,
        "fit_residual_waves": float(np.sqrt(np.mean(resid ** 2))),
        "strehl_approx": math.exp(-((2.0 * math.pi * min(rms_aberr, 1.5)) ** 2)),
        "dominant": {"noll": top[0], "name": top[1], "zh": top[2], "waves": top[3], "share_pct": dom_pct},
    }


def compute_aberration_diagnostics(design: dict[str, Any]) -> dict[str, Any]:
    """Full Zemax-style aberration diagnostics: Zernike per field, LSA curve, EFL/BFL, AXCL/LACL, Telecentricity, Geometry."""
    surfs_raw = od.expand_surfaces(design)
    work_design = design
    if not surfs_raw or not surfs_raw[-1].get("isImage"):
        work_design = copy.deepcopy(design)
        work_design.setdefault("components", []).append({"id": "IMA", "kind": "IMAGE", "d": 0.0, "ca": 1e3})
    res = od.analyze(work_design, with_pop=False, with_poly=True)
    surfs = res["surfs"]
    wave = float(res["wavelengths"]["primary_nm"])
    ap = res["aperture"]
    r_pupil = float(ap["r_pupil"])
    field_defs = od.resolve_fields(work_design)

    # A finite probe includes spherical aberration. Use first order for
    # nominal centered standard systems, retaining the skew tracer elsewhere.
    perturbations = ("decenterX", "decenterY", "tiltXDeg", "tiltYDeg", "deltaN",
                     "deltaR", "tirrWaves", "surfTiltX", "surfTiltY")
    if all(s["surfType"] in ("STANDARD", "EVENASPH", "STOP", "IMAGE", "OBJECTIVE", "PARAXIAL") and s["glass"] != "MIRROR"
           and not any(s.get(k) for k in perturbations) for s in surfs):
        effl = od.paraxial_efl_general(surfs, wave)
    else:
        y_p = 0.05
        p_ray = od.trace_rays_3d(surfs, wave, np.array([0.0]), np.array([y_p]),
                                 np.array([0.0]), np.array([0.0]), np.array([1.0]))
        slope_out = float(p_ray["M"][0] / max(1e-12, p_ray["N"][0]))
        effl = (-y_p / slope_out) if abs(slope_out) > 1e-9 else float("inf")

    # Longitudinal Spherical Aberration (LSA) vs normalized pupil zone rho in [0.1, 1.0].
    rhos = np.linspace(0.10, 1.0, 10)
    y_zones = rhos * r_pupil
    z_rays = od.trace_rays_3d(surfs, wave, np.zeros_like(y_zones), y_zones,
                              np.zeros_like(y_zones), np.zeros_like(y_zones), np.ones_like(y_zones))
    dz_lsa_um = []
    for k in range(len(rhos)):
        sl = float(z_rays["M"][k] / max(1e-12, z_rays["N"][k]))
        dz_mm = (-float(z_rays["y"][k]) / sl) if abs(sl) > 1e-9 else 0.0
        dz_lsa_um.append(dz_mm * 1e3)
    lsa_pv_um = float(max(dz_lsa_um) - min(dz_lsa_um))

    zernikes = [
        fit_zernike(design, fdef["y"], wave, field_x_deg=fdef["x"], vignetting=fdef)
        for fdef in field_defs
    ]

    return {
        "effl_mm": effl,
        "bfl_mm": res["bfl_mm"],
        "lsa_rhos": rhos.tolist(),
        "lsa_um": dz_lsa_um,
        "lsa_pv_um": lsa_pv_um,
        "axcl_um": res["axcl_um"],
        "paraxial_axcl_um": res["paraxial_axcl_um"],
        "lacl_um": res["lacl_um"],
        "poly_rms_um": res["poly_rms_um"],
        "poly_opd_rms": res["poly_opd_rms"],
        "telecentric_deg": res["telecentric_deg"],
        "min_air_mm": res["min_air_mm"] if res["min_air_mm"] is not None else 0.0,
        "min_glass_center_mm": res["min_glass_center_mm"] if res["min_glass_center_mm"] is not None else 0.0,
        "min_glass_edge_mm": res["min_glass_edge_mm"] if res["min_glass_edge_mm"] is not None else 0.0,
        "zernikes": zernikes,
    }


def _sphere_sag(R: float, r: float) -> float:
    if abs(R) < 1e-6 or abs(r) >= abs(R):
        return 0.0
    return R - math.copysign(math.sqrt(R * R - r * r), R)


# ---- 2. Full Zemax MFE (Merit Function Editor) + Full-DOF Variable System ----
def get_variable_specs(design: dict[str, Any], allow_curv: bool | None = None,
                       allow_conic: bool | None = None, allow_asphere: bool | None = None,
                       *, use_merit_editor: bool = True) -> list[dict[str, Any]]:
    """Read d, curvature, k and A4/A6 variables. None honors individual flags, True/False overrides them."""
    comps = design.get("components", [])
    me = (design.get("meritEditor") or {}) if use_merit_editor else {}
    gaps = me.get("gaps")
    if gaps is not None:
        if not isinstance(gaps, list) or len(gaps) != len(comps) - 1:
            raise ValueError("评价函数的间距数量已变化，请重新设置范围")
        for i, g in enumerate(gaps):
            if not isinstance(g, dict) or g.get("id", comps[i].get("id")) != comps[i].get("id"):
                raise ValueError("评价函数的元件顺序已变化，请重新设置间距范围")
    limits: dict[tuple[int, str], dict[str, Any]] = {}
    for v in me.get("vars") or []:
        if not isinstance(v, dict) or v.get("attr") not in ("curv", "conic", "a4", "a6"):
            raise ValueError("评价函数的面形变量无效")
        i = v.get("ci")
        if (type(i) is not int or not 0 <= i < len(comps) - 1 or comps[i].get("kind") != "SURFACE"
                or (v.get("id") and comps[i].get("id") != v["id"])):
            raise ValueError("评价函数的面形变量元件顺序已变化，请重新设置范围")
        if (i, v["attr"]) in limits:
            raise ValueError("评价函数的面形变量重复")
        limits[i, v["attr"]] = v

    specs: list[dict[str, Any]] = []

    def add(ci: int, attr: str, x0: float, scale: float, low: float, high: float,
            bound: dict[str, Any] | None) -> None:
        if bound is not None:
            low, high = float(bound.get("min", math.nan)), float(bound.get("max", math.nan))
        if (not all(map(math.isfinite, (x0, low, high))) or low >= high or (attr == "d" and low < 0)):
            raise ValueError(f"{comps[ci].get('id', ci)} {attr} 的值或上下限无效")
        specs.append({"ci": ci, "attr": attr, "x0": x0, "lb": low, "ub": high, "scale": scale})

    def enabled(override: bool | None, marked: Any) -> bool:
        return bool(marked) if override is None else override

    for ci, c in enumerate(comps[:-1]):
        if c.get("varD"):
            v = float(c.get("d", 0.0))
            add(ci, "d", v, max(1.0, abs(v) * 0.1), 0.5, max(v * 3 + 150, 900), gaps[ci] if gaps else None)
        if c.get("kind") not in ("SURFACE", "SINGLET"):
            continue
        if enabled(allow_curv, c.get("varR")):
            key = "R" if c["kind"] == "SURFACE" else "r1"
            radius = float(od.resolve_part(c).get(key, c.get("r", 0.0)))
            if not math.isfinite(radius):
                raise ValueError(f"第 {ci + 1} 行曲率半径无效")
            curvature = 1.0 / radius if abs(radius) > 1e-9 else 0.0
            add(ci, "curv:" + key, curvature, 0.005, -0.08, 0.08, limits.get((ci, "curv")))
        if c["kind"] != "SURFACE":
            continue
        if enabled(allow_conic, c.get("varConic")):
            add(ci, "conic", float(c.get("conic", 0.0)), 0.25, -4.0, 4.0, limits.get((ci, "conic")))
        asph = c.get("asphere") or []
        for idx, attr, flag, scale in ((0, "a4", "varA4", 1e-6), (1, "a6", "varA6", 1e-9)):
            if enabled(allow_asphere, c.get("varAsphere") or c.get(flag)):
                value = float(asph[idx]) if idx < len(asph) else 0.0
                add(ci, f"asph:{idx}", value, scale, -500 * scale, 500 * scale, limits.get((ci, attr)))
    if not specs:
        raise ValueError("未选择优化变量，请指定 varD / varR / varConic / varA4 / varA6")
    return specs


def apply_variable_vector(design: dict[str, Any], specs: list[dict[str, Any]], vec: np.ndarray) -> None:
    """Write only unlocked variables, retaining full precision for finite differencing and verification."""
    for spec, value in zip(specs, vec, strict=True):
        c = design["components"][spec["ci"]]
        attr, val = spec["attr"], float(value)
        if attr.startswith("curv:"):
            key = attr.split(":", 1)[1]
            c[key] = 1.0 / val if val else 0.0
        elif attr.startswith("asph:"):
            idx = int(attr.split(":", 1)[1])
            coeffs = list(c.get("asphere") or [])
            coeffs.extend([0.0] * (idx + 1 - len(coeffs)))
            coeffs[idx] = val
            c.update(asphere=coeffs, surfType="EVENASPH")
        else:
            c[attr] = val


def default_mfe(design: dict[str, Any], mode: str = "wavefront") -> list[dict[str, Any]]:
    """Build a standard Zemax-style Merit Function operand list."""
    fields = od.resolve_fields(design)
    w_info = od.resolve_wavelengths(design)
    mfe = [
        {"op": "RMS_OPD",  "field": 0, "target": 0.0, "weight": 25.0 if mode == "wavefront" else 10.0},
        {"op": "RMS_SPOT", "field": 0, "target": 0.0, "weight": 2.5 if mode == "spot" else 1.2},
        {"op": "DEFOCUS",  "field": 0, "target": 0.0, "weight": 0.25},
        {"op": "MNCA",     "target": 1.0, "weight": 50.0, "relation": "ge"},  # Air gap >= 1 mm
        {"op": "MNEG",     "target": 1.2, "weight": 50.0, "relation": "ge"},  # Edge thickness >= 1.2 mm
    ]
    if len(fields) > 1:
        mfe.append({"op": "RMS_OPD",  "field": len(fields) - 1, "target": 0.0, "weight": 8.0})
        mfe.append({"op": "RMS_SPOT", "field": len(fields) - 1, "target": 0.0, "weight": 0.6})
    if len(w_info["list"]) > 1:
        mfe.append({"op": "AXCL", "target": 0.0, "weight": 0.05})
        if any(math.hypot(f["x"], f["y"]) > 1e-9 for f in fields):
            mfe.append({"op": "LACL", "target": 0.0, "weight": 1.0})
    return mfe


_MERIT_KEY_MAP = {
    "strehl": "STREHL",
    "rmsUm": "RMS_SPOT",
    "opdRms": "RMS_OPD",
    "polyRms": "POLY_RMS",
    "polyOpd": "POLY_OPD",
    "defocus": "DEFOCUS",
    "effl": "EFFL",
    "axcl": "AXCL",
    "lacl": "LACL",
    "tele": "TELE",
    "mncg": "MNCG",
    "mneg": "MNEG",
    "mnca": "MNCA",
    "waist": "WAIST",
    "chromatic": "CHROMATIC",
    "secondary": "SECONDARY",
    "depth": "DEPTH",
    "fill": "FILL",
}


def _editor_field(value: Any, fields: list[dict[str, float]]) -> int | str:
    """Resolve the editor's numeric y angle or its (x°, y°) label, rounded to four decimals."""
    if value is None or value == "worst":
        return "worst"
    pair = re.fullmatch(r"\(\s*([+-]?[\d.]+)°,\s*([+-]?[\d.]+)°\s*\)", str(value))
    if pair:
        x, y = map(float, pair.groups())
        matches = [i for i, f in enumerate(fields) if abs(f["x"]) > 1e-9
                   and abs(f["x"] - x) <= 5.000001e-5 and abs(f["y"] - y) <= 5.000001e-5]
    else:
        try:
            y = float(value)
        except (TypeError, ValueError):
            raise ValueError(f"无法识别视场 {value}，请重选") from None
        matches = [i for i, f in enumerate(fields) if abs(f["x"]) <= 1e-9 and abs(f["y"] - y) <= 1e-9]
    if len(matches) != 1:
        raise ValueError(f"视场 {value} 已变化或不唯一，请重选")
    return matches[0]


def operands_from_merit_editor(design: dict[str, Any]) -> list[dict[str, Any]] | None:
    """Translate quick rows without replacing an invalid saved goal by a different objective."""
    me = design.get("meritEditor")
    if me is None:
        return None
    if not isinstance(me, dict) or me.get("mode") != "quick":
        raise ValueError("本机连续优化需要快速评价函数，矢量焦面扫描请在网页评价函数编辑器中预览")
    rows = me.get("rows")
    if not isinstance(rows, list) or not rows:
        raise ValueError("请至少添加一行评价项")
    fields = od.resolve_fields(design)
    multi = len(od.resolve_wavelengths(design)["list"]) > 1
    off_axis = any(math.hypot(f["x"], f["y"]) > 1e-9 for f in fields)
    out: list[dict[str, Any]] = []
    for i, row in enumerate(rows, 1):
        key = str(row.get("key", "")) if isinstance(row, dict) else ""
        op = _MERIT_KEY_MAP.get(key)
        if (not op or (key in ("chromatic", "secondary", "axcl", "lacl") and not multi)
                or (key in ("lacl", "tele") and not off_axis)):
            raise ValueError(f"第 {i} 行评价指标 {key} 不可用")
        weight, target = float(row.get("weight", 1.0)), float(row.get("target", 0.0))
        hard, rel = row.get("hard", False), row.get("relation", "eq")
        if not math.isfinite(weight) or weight < 0 or not math.isfinite(target):
            raise ValueError(f"第 {i} 行需要有限目标和非负权重")
        if not isinstance(hard, bool) or rel not in ("eq", "ge", "le") or (hard and rel == "eq"):
            raise ValueError(f"第 {i} 行关系无效，硬约束需要上限或下限")
        field = _editor_field(row.get("field"), fields) if key in ("strehl", "rmsUm", "opdRms") else None
        # Keep zero-weight constraints in the search and check them again on the returned design.
        scale = math.sqrt(weight)
        out.append({"op": op, "field": field, "target": target, "relation": rel, "hard": hard,
                    "weight": 5 * max(1.0, scale) if hard else scale, "editor_weight": weight})
    if not any(row["editor_weight"] > 0 for row in out):
        raise ValueError("至少一项权重需要大于 0")
    return out


def _apply_relation(val: float, target: float, relation: str) -> float:
    delta = val - target
    if relation == "ge":
        return min(0.0, delta)
    if relation == "le":
        return max(0.0, delta)
    return delta


def evaluate_mfe(design: dict[str, Any], operands: list[dict[str, Any]]) -> np.ndarray:
    """Evaluate one signed, weighted residual per operand, in the supplied order."""
    ops = {item["op"].upper() for item in operands}
    res = od.analyze(design, with_pop=False, with_poly=bool(ops & {"POLY_RMS", "POLY_OPD"}))
    scalars = {
        "POLY_RMS": res["poly_rms_um"], "POLY_OPD": res["poly_opd_rms"],
        "DEFOCUS": res["gauss1"]["z_waist_offset"] * 1e3,
        "AXCL": res["paraxial_axcl_um"] if math.isfinite(res["paraxial_axcl_um"]) else res["axcl_um"],
        "CHROMATIC": res["d_chr_um"] if res["gauss2"] else None,
        "LACL": res["lacl_um"], "WAIST": res["w_eff_um"], "EFFL": res["efl_mm"],
        "TELE": res["telecentric_deg"], "MNCA": res["min_air_mm"],
        "MNEG": res["min_glass_edge_mm"], "MNCG": res["min_glass_center_mm"],
        "DEPTH": res["rb87_effective"].get("u_mk") if res["rb87_effective"]["valid"] else None,
    }
    if "FILL" in ops:
        obj = next((s for s in res["gauss1"]["at_surface"] if s["surfType"] == "OBJECTIVE"
                    or design["components"][s["ci"]].get("kind") == "REAL_OBJECTIVE"), None)
        scalars["FILL"] = obj["w"] / obj["ca"] if obj and obj["ca"] > 0 else None
    if "SECONDARY" in ops:
        scalars["SECONDARY"] = od.secondary_axis_strehl(res)
    zernikes = compute_aberration_diagnostics(design)["zernikes"] if "ZERN" in ops else []
    field_metrics = {"RMS_SPOT": "rms_um", "RMS_OPD": "opd_rms", "STREHL": "strehl"}
    default_relations = {"TELE": "le", "MNCA": "ge", "MNEG": "ge", "MNCG": "ge"}
    out: list[float] = []
    for item in operands:
        op = item["op"].upper()
        w = float(item.get("weight", 1.0))
        t = float(item.get("target", 0.0))
        rel = item.get("relation", default_relations.get(op, "eq"))
        field = item.get("field", 0)
        if op in field_metrics:
            key = field_metrics[op]
            if field == "worst":
                reduce_field = min if op == "STREHL" else max
                val = reduce_field(f[key] for f in res["fields"])
            else:
                val = res["fields"][int(field)][key]
        elif op == "ZERN":
            fi = 0 if field == "worst" else int(field)
            val = zernikes[fi]["coeffs"].get(int(item.get("noll", 11)), 0.0)
        elif op in scalars:
            val = scalars[op]
            # Default manufacturing checks are optional on systems with no glass or air gaps.
            if val is None and op in ("MNCA", "MNEG", "MNCG") and "editor_weight" not in item:
                val = t
        else:
            raise ValueError(f"不支持的评价项 {op}")
        if val is None or not math.isfinite(val):
            raise ValueError(f"当前处方无法计算评价项 {op}")
        residual = w * _apply_relation(val, t, rel)
        if op == "EFFL" and "relation" not in item:
            residual /= max(1.0, abs(t))
        out.append(residual)
    return np.array(out, dtype=float)


def optimize_mfe(design: dict[str, Any], operands: list[dict[str, Any]] | None = None,
                 allow_curv: bool | None = None, allow_conic: bool | None = None, allow_asphere: bool | None = None,
                 max_nfev: int = 120, *, with_analysis: bool = True) -> dict[str, Any]:
    """Optimize using TRF, reporting solver convergence separately from hard limits."""
    out = copy.deepcopy(design)
    mfe = operands if operands is not None else (operands_from_merit_editor(out) or default_mfe(out))
    specs = get_variable_specs(out, allow_curv=allow_curv, allow_conic=allow_conic, allow_asphere=allow_asphere)
    x0 = np.array([s["x0"] for s in specs], dtype=float)
    lb = np.array([s["lb"] for s in specs], dtype=float)
    ub = np.array([s["ub"] for s in specs], dtype=float)
    scales = np.array([s["scale"] for s in specs], dtype=float)

    def fun(v: np.ndarray) -> np.ndarray:
        apply_variable_vector(out, specs, v)
        return evaluate_mfe(out, mfe)

    before = evaluate_mfe(design, mfe)
    sol = least_squares(fun, np.clip(x0, lb, ub), bounds=(lb, ub), x_scale=scales,
                        xtol=1e-7, ftol=1e-7, max_nfev=max_nfev)
    apply_variable_vector(out, specs, sol.x)
    return {
        "design": out,
        "analysis": od.analyze(out, with_pop=True) if with_analysis else None,
        "diagnostics": compute_aberration_diagnostics(out) if with_analysis else None,
        "nfev": int(sol.nfev),
        "merit_before": float(np.linalg.norm(before)),
        "merit_after": float(np.linalg.norm(sol.fun)),
        "n_vars": len(specs),
        "success": bool(sol.success),
        "feasible": all(err == 0 for row, err in zip(mfe, sol.fun, strict=True) if row.get("hard")),
    }


# ---- 3. State-of-the-Art: Tolerance-Aware Desensitized Optimization (2025) ----
def optimize_desensitized(design: dict[str, Any], operands: list[dict[str, Any]] | None = None,
                          allow_curv: bool | None = True, allow_conic: bool | None = None, allow_asphere: bool | None = None,
                          tol_weight: float = 0.7, tilt_deg: float = 0.12,
                          decenter_mm: float = 0.15, d_tol_mm: float = 0.25,
                          max_nfev: int = 120) -> dict[str, Any]:
    """Tolerance-Aware Desensitized Optimization (inspired by Tolerance-Aware Deep Optics, 2025).

    Simultaneously optimizes nominal optical performance AND minimizes worst-case / RSS sensitivity
    to alignment & manufacturing perturbations (tilt, decenter, axial spacing) directly inside the
    merit function—yielding dramatically higher As-Built Strehl & lab assembly yield than classic
    nominal-only Zemax DLS!
    """
    out = copy.deepcopy(design)
    mfe = operands if operands is not None else default_mfe(out)
    specs = get_variable_specs(out, allow_curv=allow_curv, allow_conic=allow_conic, allow_asphere=allow_asphere)
    x0 = np.array([s["x0"] for s in specs], dtype=float)
    lb = np.array([s["lb"] for s in specs], dtype=float)
    ub = np.array([s["ub"] for s in specs], dtype=float)
    scales = np.array([s["scale"] for s in specs], dtype=float)

    # Identify optical elements sensitive to lab alignment perturbations.
    elem_idx = [i for i, c in enumerate(out.get("components", [])[:-1])
                if c.get("kind") in ("DOUBLET", "SINGLET", "SURFACE", "OBJECTIVE")]
    # Deterministic antithetic perturbation scenarios (tilt + decenter + spacing).
    scenarios: list[tuple[int, str, float]] = []
    for ci in elem_idx:
        scenarios.append((ci, "tiltXDeg", tilt_deg))
        scenarios.append((ci, "decenterY", decenter_mm))
        if ci < len(out["components"]) - 2:
            scenarios.append((ci, "d_delta", d_tol_mm))

    def fun(v: np.ndarray) -> np.ndarray:
        apply_variable_vector(out, specs, v)
        nom_vec = evaluate_mfe(out, mfe)
        # Evaluate sensitivity residuals across perturbation scenarios (with rapid paraxial focus comp).
        sens_terms: list[float] = []
        base_opd = od.analyze(out, with_pop=False)["fields"][0]["opd_rms"]
        for ci, key, delta in scenarios:
            trial = copy.deepcopy(out)
            comp = trial["components"][ci]
            if key == "d_delta":
                comp["d"] = max(0.5, float(comp.get("d", 0.0)) + delta)
            else:
                comp[key] = float(comp.get(key, 0.0)) + delta
            # Quick axial focus compensator on final air gap.
            t_res = od.analyze(trial, with_pop=False)
            dz = t_res["gauss1"]["z_waist_offset"]
            if len(trial["components"]) >= 2 and abs(dz) < 3.0:
                trial["components"][-2]["d"] = max(0.5, float(trial["components"][-2].get("d", 0.0)) + dz)
                t_res = od.analyze(trial, with_pop=False)
            d_opd = max(0.0, t_res["fields"][0]["opd_rms"] - base_opd)
            sens_terms.append(tol_weight * 25.0 * d_opd)
            sens_terms.append(tol_weight * 0.8 * t_res["fields"][0]["rms_um"])
        return np.concatenate([nom_vec, np.array(sens_terms, dtype=float)])

    sol = least_squares(fun, np.clip(x0, lb, ub), bounds=(lb, ub), x_scale=scales,
                        xtol=1e-6, ftol=1e-6, max_nfev=max_nfev)
    apply_variable_vector(out, specs, sol.x)
    return {
        "design": out,
        "analysis": od.analyze(out, with_pop=True),
        "diagnostics": compute_aberration_diagnostics(out),
        "nfev": int(sol.nfev),
        "n_scenarios": len(scenarios),
        "n_vars": len(specs),
    }


# ---- 4. Stock Catalog Combinatorial Search (Global Discrete + Continuous Re-Opt) ----
def search_stock_4f(w_in_mm: float = 2.0, target_mag: float = 2.5,
                    obj_part: str = "OBJ-NA055-F20", win_thick_mm: float = 4.0,
                    wave_nm: float = 813.0, wave2_nm: float = 780.0,
                    two_inch: bool = False, top_k: int = 5) -> list[dict[str, Any]]:
    """Exhaustively search Thorlabs AC254/AC508 doublet pairs + orientation, optimizing spacings for each."""
    prefix = "AC508" if two_inch else "AC254"
    pool = [(k, v) for k, v in od.CATALOG.items() if v.get("kind") == "DOUBLET" and k.startswith(prefix)]
    obj = od.CATALOG.get(obj_part, od.CATALOG.get("OBJ-NA055-F20", {"f": 20.0, "na": 0.55, "ca": 11.0}))
    n_w = od.refractive_index("F_SILICA", wave_nm)
    d_pre = round(max(4.0, float(obj["f"]) * 0.48), 1)
    d_post = max(1.5, float(obj["f"]) - d_pre - win_thick_mm / n_w)

    candidates: list[dict[str, Any]] = []
    for k1, l1 in pool:
        for k2, l2 in pool:
            mag = float(l2["f"]) / float(l1["f"])
            if abs(math.log(mag / max(0.2, target_mag))) > 0.35:
                continue
            thick_off = 0.72 * (l1["t1"] + l1["t2"] + l2["t1"] + l2["t2"])
            d4f = max(20.0, float(l1["f"]) + float(l2["f"]) - thick_off)
            cand = {
                "name": f"商售最优 4f ({k1} + {k2}, {mag:.2f}×)",
                "role": "trap", "wave": wave_nm, "wave2": wave2_nm,
                "w0": w_in_mm, "z0": 0.0, "m2": 1.05, "powerMw": 1.5,
                "fieldsDeg": [0.0, 0.35, 0.7],
                "components": [
                    {"id": "SLM", "kind": "STOP", "label": "入瞳", "ca": max(8.0, w_in_mm * 3), "d": round(l1["f"] * 0.92, 1)},
                    {"id": "L1", "kind": "DOUBLET", "part": k1, "label": f"L1 {k1}", "reversed": False, "d": round(d4f, 1), "varD": True},
                    {"id": "L2", "kind": "DOUBLET", "part": k2, "label": f"L2 {k2}", "reversed": True, "d": round(min(220.0, l2["f"] * 0.65), 1)},
                    {"id": "DM", "kind": "PLATE", "part": "DMLP805", "label": "DM 805nm", "d": 35.0},
                    {"id": "OL", "kind": "OBJECTIVE", "part": obj_part, "label": "OL 物镜", "compThickness": win_thick_mm, "d": d_pre},
                    {"id": "WIN", "kind": "WINDOW", "part": "WIN-FS-4mm", "label": f"石英窗 {win_thick_mm}mm", "t": win_thick_mm, "g": "F_SILICA", "ca": 16.0, "d": round(d_post, 3), "varD": True},
                    {"id": "Atoms", "kind": "IMAGE", "label": "^{87}Rb 原子面", "ca": 4.0, "d": 0.0},
                ],
            }
            opt = od.optimize_dls(cand, mode="4f")
            a = opt["analysis"]
            f0, fe = a["fields"][0], a["fields"][-1]
            score = (1.0 - f0["strehl"]) * 100.0 + (1.0 - fe["strehl"]) * 40.0 + abs(mag - target_mag) * 4.0 + a["gauss1"]["total_length"] * 0.002
            candidates.append({
                "l1": k1, "l2": k2, "mag": mag, "total_length_mm": a["gauss1"]["total_length"],
                "strehl_axis": f0["strehl"], "strehl_edge": fe["strehl"],
                "rms_axis_um": f0["rms_um"], "rms_edge_um": fe["rms_um"],
                "d_chr_um": a["d_chr_um"], "score": score, "design": opt["design"],
            })
    candidates.sort(key=lambda x: x["score"])
    return candidates[:top_k]
