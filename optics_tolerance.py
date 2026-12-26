"""Sensitivity, inverse sensitivity and sampled tolerances for sequential designs.

Supported tolerance models for cold-atom optics:
- TDE tolerance operands:
    TTHI (thickness / air spacing / vacuum window thickness, mm)
    TRAD (lens curvature radius tolerance, mm or %)
    TIND (glass refractive index tolerance Δn)
    TIRR (ISO 10110-5 surface irregularity PV waves @ 632.8 nm: spherical + astigmatism)
    TEDX / TEDY (element lateral decenter, mm)
    TETX / TETY (element tilt, deg)
    TSTX / TSTY (single-surface wedge/tilt, deg)
- Multi-DOF Compensators (COMP):
    Simultaneous bounded DLS compensation on arbitrary axial spacings & lateral alignment stages
    with exact tracking of required lab alignment travel (mm).
- Sensitivity Analysis + Worst Offenders Top-10 Ranking + RSS Estimate
- Inverse Sensitivity Analysis (binary/secant solver for maximum allowable tolerance per item)
- Monte Carlo Analysis (Normal / Uniform / Parabolic distributions) + Worst-Case .zmx export
- Publication-grade 6-panel Aberration + Tolerance Engineering Report (PDF / PNG)
"""
from __future__ import annotations

import copy
import math
from pathlib import Path
from typing import Any

import numpy as np
from scipy.optimize import least_squares

import optics_design as od


# Standard optical shop & lab mounting grades (Commercial / Standard / Precision).
GRADE_PRESETS: dict[str, dict[str, float]] = {
    "commercial": {
        "air_d_mm": 0.50, "win_t_mm": 0.15, "trad_pct": 0.50, "tind": 0.0010,
        "tirr_waves": 0.50, "decenter_mm": 0.25, "tilt_deg": 0.20,
    },
    "standard": {
        "air_d_mm": 0.25, "win_t_mm": 0.08, "trad_pct": 0.20, "tind": 0.0005,
        "tirr_waves": 0.25, "decenter_mm": 0.12, "tilt_deg": 0.10,
    },
    "precision": {
        "air_d_mm": 0.10, "win_t_mm": 0.03, "trad_pct": 0.10, "tind": 0.0002,
        "tirr_waves": 0.10, "decenter_mm": 0.05, "tilt_deg": 0.04,
    },
}


def default_tde(design: dict[str, Any], grade: str = "standard") -> list[dict[str, Any]]:
    """Generate a Zemax-style Tolerance Data Editor (TDE) list for all optical components."""
    g = GRADE_PRESETS.get(grade, GRADE_PRESETS["standard"])
    tde: list[dict[str, Any]] = []
    comps = design.get("components", [])
    for ci, raw in enumerate(comps[:-1]):
        c = od.resolve_part(raw)
        cid = c.get("id", f"C{ci}")
        kind = c.get("kind", "")
        if kind in ("DOUBLET", "SINGLET", "SURFACE"):
            tde.append({"op": "TTHI", "ci": ci, "id": cid, "label": f"{cid} 后间距", "tol": g["air_d_mm"], "unit": "mm"})
            tde.append({"op": "TEDY", "ci": ci, "id": cid, "label": f"{cid} 偏心 Y", "tol": g["decenter_mm"], "unit": "mm"})
            tde.append({"op": "TETX", "ci": ci, "id": cid, "label": f"{cid} 倾斜 X", "tol": g["tilt_deg"], "unit": "deg"})
            tde.append({"op": "TIND", "ci": ci, "id": cid, "label": f"{cid} 折射率 Δn", "tol": g["tind"], "unit": "Δn"})
            tde.append({"op": "TIRR", "ci": ci, "id": cid, "label": f"{cid} 面形不规则", "tol": g["tirr_waves"], "unit": "λ PV"})
            r_ref = abs(float(c.get("r1", c.get("R", 0.0))))
            if r_ref > 1e-3:
                tde.append({"op": "TRAD", "ci": ci, "id": cid, "label": f"{cid} 曲率半径", "tol": round(r_ref * g["trad_pct"] / 100.0, 4), "unit": "mm"})
        elif kind in ("OBJECTIVE", "REAL_OBJECTIVE"):
            tde.append({"op": "TTHI", "ci": ci, "id": cid, "label": f"{cid} 到窗口距", "tol": g["air_d_mm"] * 0.6, "unit": "mm"})
            tde.append({"op": "TEDY", "ci": ci, "id": cid, "label": f"{cid} 物镜偏心", "tol": g["decenter_mm"] * 0.6, "unit": "mm"})
            tde.append({"op": "TETX", "ci": ci, "id": cid, "label": f"{cid} 物镜倾斜", "tol": g["tilt_deg"] * 0.6, "unit": "deg"})
        elif kind == "WINDOW":
            tde.append({"op": "TTHI_WIN", "ci": ci, "id": cid, "label": f"{cid} 真空窗厚度", "tol": g["win_t_mm"], "unit": "mm"})
            tde.append({"op": "TIRR", "ci": ci, "id": cid, "label": f"{cid} 窗口面形(TIRR)", "tol": g["tirr_waves"], "unit": "λ PV"})
            tde.append({"op": "TETX", "ci": ci, "id": cid, "label": f"{cid} 窗口倾斜", "tol": g["tilt_deg"] * 2.0, "unit": "deg"})
            tde.append({"op": "TIND", "ci": ci, "id": cid, "label": f"{cid} 石英折射率", "tol": g["tind"], "unit": "Δn"})
        elif kind == "PLATE":
            tde.append({"op": "TIRR", "ci": ci, "id": cid, "label": f"{cid} 基板面形(TIRR)", "tol": g["tirr_waves"], "unit": "λ PV"})
            tde.append({"op": "TETX", "ci": ci, "id": cid, "label": f"{cid} 基板倾斜", "tol": g["tilt_deg"] * 1.5, "unit": "deg"})
    return tde


def default_compensators(design: dict[str, Any]) -> list[dict[str, Any]]:
    """Build default lab alignment compensators (axial focus on final gap + optional relay spacing)."""
    comps = design.get("components", [])
    out: list[dict[str, Any]] = []
    if len(comps) >= 2:
        ci = len(comps) - 2
        out.append({"ci": ci, "id": comps[ci].get("id", f"C{ci}"), "attr": "d",
                    "min_delta": -3.0, "max_delta": 3.0, "label": f"{comps[ci].get('id', 'IMG')} 像面调焦"})
    # Also add first V-marked relay spacing if present (classic 2-DOF cold-atom lab compensator!).
    for ci, c in enumerate(comps[:-2]):
        if c.get("varD"):
            out.append({"ci": ci, "id": c.get("id", f"C{ci}"), "attr": "d",
                        "min_delta": -5.0, "max_delta": 5.0, "label": f"{c.get('id', f'C{ci}')} 中继间距补偿"})
            break
    return out


def apply_tde_perturbation(design: dict[str, Any], item: dict[str, Any], value: float,
                           tirr_angle: float = 0.0) -> None:
    """Apply a single TDE perturbation value to a design copy in-place."""
    c = design["components"][item["ci"]]
    op = item["op"].upper()
    if op == "TTHI":
        c["d"] = max(0.2, float(c.get("d", 0.0)) + value)
    elif op == "TTHI_WIN":
        base_t = float(od.resolve_part(c).get("t", 4.0))
        c["t"] = max(0.2, base_t + value)
    elif op == "TRAD":
        c["deltaR"] = float(c.get("deltaR", 0.0)) + value
    elif op == "TIND":
        c["deltaN"] = float(c.get("deltaN", 0.0)) + value
    elif op == "TIRR":
        c["tirrWaves"] = float(c.get("tirrWaves", 0.0)) + value
        c["tirrAngle"] = tirr_angle
    elif op == "TEDX":
        c["decenterX"] = float(c.get("decenterX", 0.0)) + value
    elif op == "TEDY":
        c["decenterY"] = float(c.get("decenterY", 0.0)) + value
    elif op == "TETX":
        c["tiltXDeg"] = float(c.get("tiltXDeg", 0.0)) + value
    elif op == "TETY":
        c["tiltYDeg"] = float(c.get("tiltYDeg", 0.0)) + value
    elif op == "TSTX":
        c["surfTiltX"] = float(c.get("surfTiltX", 0.0)) + value
    elif op == "TSTY":
        c["surfTiltY"] = float(c.get("surfTiltY", 0.0)) + value


def apply_compensators(design: dict[str, Any], compensators: list[dict[str, Any]],
                       fast: bool = False) -> tuple[dict[str, Any], list[float]]:
    """Run bounded multi-DOF DLS compensator optimization (mimicking Zemax COMP)."""
    if not compensators:
        return od.analyze(design, with_pop=False), []

    comps = design["components"]
    base = np.array([float(comps[cp["ci"]].get(cp["attr"], 0.0)) for cp in compensators])
    lb = np.array([float(cp.get("min_delta", -3.0)) for cp in compensators])
    ub = np.array([float(cp.get("max_delta", 3.0)) for cp in compensators])
    for k, cp in enumerate(compensators):
        if cp["attr"] == "d":
            lb[k] = max(lb[k], min(0.0, 0.2 - base[k]))
    if not np.all((lb <= 0) & (ub >= 0) & np.isfinite(lb) & np.isfinite(ub)):
        raise ValueError("补偿器行程必须有限并包含原位 0")

    def move(deltas):
        for cp, value in zip(compensators, base + deltas):
            comps[cp["ci"]][cp["attr"]] = float(value)

    best = np.zeros_like(base)
    best_var = math.inf
    wave = od.resolve_wavelengths(design)["primary_nm"]
    field = od.resolve_fields(design)[:1]

    def probe(deltas):
        nonlocal best, best_var
        move(deltas)
        with od.use_custom_glasses(design.get("customGlasses")):
            surfaces = od.expand_surfaces(design)
            ap = od.resolve_aperture(design, surfaces, wave)
            f = od._trace_fields(surfaces, wave, field, ap)[0][0]
        variance = f["opd_rms"] ** 2
        if variance < best_var:
            best, best_var = deltas.copy(), variance
        return variance

    # Fit local OPD variance versus final spacing, then trace the predicted
    # minimum. Keep the unshifted trial in the candidate set even for DLS.
    zero = np.zeros_like(base)
    f0 = probe(zero)
    if compensators[0]["attr"] == "d" and compensators[0]["ci"] == len(comps) - 2:
        def axial(dz):
            delta = zero.copy()
            delta[0] = dz
            return probe(delta)

        h = min(0.001, (ub[0] - lb[0]) / 4)
        if h > 0:
            if ub[0] < h:
                h = -h
            x = -h if lb[0] <= -h <= ub[0] else 2*h
            sx, sh = (axial(x) - f0) / x, (axial(h) - f0) / h
            curvature = (sh - sx) / (h - x)
            if curvature > 0:
                axial(np.clip((h - sh / curvature) / 2, lb[0], ub[0]))

    free = lb < ub
    if free.any() and (not fast or len(base) > 1 or compensators[0]["ci"] != len(comps) - 2
                       or compensators[0]["attr"] != "d"):
        def residual(x):
            delta = zero.copy()
            delta[free] = x
            return [math.sqrt(probe(delta))]

        least_squares(residual, best[free], bounds=(lb[free], ub[free]), x_scale=0.1,
                      xtol=1e-5, ftol=1e-5, max_nfev=10 if fast else 28)
    move(best)
    return od.analyze(design, with_pop=False), best.tolist()


def _active_tde(design, tde, grade):
    items = tde if tde is not None else default_tde(design, grade=grade)
    return [row for row in items if row.get("enabled") is not False and
            math.isfinite(float(row["tol"])) and float(row["tol"]) > 0]


def run_sensitivity(design: dict[str, Any], tde: list[dict[str, Any]] | None = None,
                    compensators: list[dict[str, Any]] | None = None,
                    grade: str = "standard") -> dict[str, Any]:
    """Zemax-style Sensitivity Analysis: perturbs each TDE item ±tol with compensators + Worst Offenders."""
    tde_list = _active_tde(design, tde, grade)
    comp_list = compensators if compensators is not None else default_compensators(design)

    nom = od.analyze(design, with_pop=False)
    nom_strehl = nom["fields"][0]["strehl"]
    nom_opd = nom["fields"][0]["opd_rms"]
    nom_rms = nom["fields"][0]["rms_um"]

    rows: list[dict[str, Any]] = []
    for item in tde_list:
        tol = float(item["tol"])
        # Evaluate -tol and +tol independently.
        res_pair = {}
        for sign_key, sgn in (("minus", -1.0), ("plus", 1.0)):
            trial = copy.deepcopy(design)
            apply_tde_perturbation(trial, item, sgn * tol, tirr_angle=0.0)
            a, travel = apply_compensators(trial, comp_list, fast=True)
            f0 = a["fields"][0]
            res_pair[sign_key] = {
                "strehl": f0["strehl"], "opd_rms": f0["opd_rms"], "rms_um": f0["rms_um"],
                "travel": travel,
            }
        worst_strehl = min(res_pair["minus"]["strehl"], res_pair["plus"]["strehl"])
        worst_opd = max(res_pair["minus"]["opd_rms"], res_pair["plus"]["opd_rms"])
        worst_rms = max(res_pair["minus"]["rms_um"], res_pair["plus"]["rms_um"])
        d_strehl = max(0.0, nom_strehl - worst_strehl)
        d_opd = max(0.0, worst_opd - nom_opd)
        d_rms = max(0.0, worst_rms - nom_rms)
        max_travel = max(
            max((abs(v) for v in res_pair["minus"]["travel"]), default=0.0),
            max((abs(v) for v in res_pair["plus"]["travel"]), default=0.0),
        )
        rows.append({
            **item,
            "strehl_minus": res_pair["minus"]["strehl"],
            "strehl_plus": res_pair["plus"]["strehl"],
            "worst_strehl": worst_strehl,
            "delta_strehl": d_strehl,
            "delta_opd": d_opd,
            "delta_rms_um": d_rms,
            "max_comp_travel": max_travel,
        })

    # RSS Statistical Estimate (Zemax standard formula).
    rss_opd = math.sqrt(sum(r["delta_opd"] ** 2 for r in rows))
    est_opd = math.sqrt(nom_opd ** 2 + rss_opd ** 2)
    est_strehl = math.exp(-((2.0 * math.pi * min(est_opd, 1.5)) ** 2))
    rss_rms = math.sqrt(nom_rms ** 2 + sum(r["delta_rms_um"] ** 2 for r in rows))

    worst_offenders = sorted(rows, key=lambda r: (r["delta_opd"], r["delta_strehl"]), reverse=True)
    return {
        "nominal": {"strehl": nom_strehl, "opd_rms": nom_opd, "rms_um": nom_rms},
        "rows": rows,
        "worst_offenders": worst_offenders[:10],
        "rss": {"delta_opd": rss_opd, "est_opd": est_opd, "est_strehl": est_strehl, "est_rms_um": rss_rms},
        "compensators": comp_list,
    }


def run_inverse_sensitivity(design: dict[str, Any], tde: list[dict[str, Any]] | None = None,
                            compensators: list[dict[str, Any]] | None = None,
                            max_delta_opd: float = 0.025, grade: str = "standard") -> list[dict[str, Any]]:
    """Zemax/Optiland Inverse Sensitivity: solve max allowable tolerance limit per TDE item for a fixed ΔOPD budget."""
    tde_list = _active_tde(design, tde, grade)
    comp_list = compensators if compensators is not None else default_compensators(design)
    nom_opd = od.analyze(design, with_pop=False)["fields"][0]["opd_rms"]
    target_opd = nom_opd + max_delta_opd

    results: list[dict[str, Any]] = []
    for item in tde_list:
        nom_tol = max(1e-5, float(item["tol"]))

        def eval_signed(val: float) -> float:
            trial = copy.deepcopy(design)
            apply_tde_perturbation(trial, item, val)
            a, _ = apply_compensators(trial, comp_list, fast=True)
            return a["fields"][0]["opd_rms"]

        def eval_delta(val):
            return max(eval_signed(val), eval_signed(-val))

        # Bracket the symmetric tolerance using the worse of the two signs.
        lo, hi = 0.0, nom_tol
        # Expand upper bracket if nominal tolerance is already well within budget.
        for _ in range(4):
            if eval_delta(hi) >= target_opd or hi >= nom_tol * 12.0:
                break
            lo = hi
            hi = min(nom_tol * 12.0, hi * 2.5)
        if eval_delta(hi) < target_opd:
            allow_limit = hi
            capped = True
        else:
            capped = False
            for _ in range(10):
                mid = 0.5 * (lo + hi)
                if eval_delta(mid) > target_opd:
                    hi = mid
                else:
                    lo = mid
            allow_limit = lo
        ratio = allow_limit / nom_tol
        status = "宽松(可降本)" if ratio >= 1.5 else ("达标" if ratio >= 0.95 else "需加严!")
        results.append({
            **item,
            "allowable_tol": allow_limit,
            "capped": capped,
            "ratio_to_nominal": ratio,
            "status": status,
        })
    results.sort(key=lambda r: r["ratio_to_nominal"])
    return results


def _sample_dist(rng: np.random.Generator, dist: str) -> float:
    if dist == "uniform":
        return float(rng.uniform(-1.0, 1.0))
    if dist == "parabolic":
        # Zemax parabolic distribution (higher density near ±1 extremes).
        u = float(rng.uniform(-1.0, 1.0))
        return math.copysign(abs(u) ** (1.0 / 3.0), u)
    # Default: truncated Normal (2σ = ±tol, clipped at ±1.25*tol).
    return float(np.clip(rng.normal(0.0, 0.5), -1.25, 1.25))


def run_monte_carlo(design: dict[str, Any], tde: list[dict[str, Any]] | None = None,
                    compensators: list[dict[str, Any]] | None = None,
                    n_trials: int = 80, dist: str = "normal", seed: int = 42,
                    grade: str = "standard", save_worst_zmx: Path | None = None) -> dict[str, Any]:
    """Full Zemax-grade Monte Carlo Tolerance Analysis with multi-DOF compensators & worst-case .zmx export."""
    tde_list = _active_tde(design, tde, grade)
    comp_list = compensators if compensators is not None else default_compensators(design)
    rng = np.random.default_rng(seed)

    strehls, opds, rms_list, trap_u_list = [], [], [], []
    travels = []
    worst_strehl = 2.0
    worst_design = None

    for _ in range(n_trials):
        trial = copy.deepcopy(design)
        for item in tde_list:
            v = _sample_dist(rng, dist) * float(item["tol"])
            ang = float(rng.uniform(0.0, math.pi)) if item["op"].upper() == "TIRR" else 0.0
            apply_tde_perturbation(trial, item, v, tirr_angle=ang)
        if tde_list:
            a, travel = apply_compensators(trial, comp_list, fast=True)
        else:
            a, travel = od.analyze(trial, with_pop=False), [0.0] * len(comp_list)
        f0 = a["fields"][0]
        s_val = f0["strehl"]
        strehls.append(s_val)
        opds.append(f0["opd_rms"])
        rms_list.append(f0["rms_um"])
        trap_u_list.append(a["rb87_effective"]["u_mk"] if a["rb87_effective"].get("valid") else 0.0)
        travels.append(travel)
        if s_val < worst_strehl:
            worst_strehl = s_val
            worst_design = trial

    s_arr = np.array(strehls)
    o_arr = np.array(opds)
    r_arr = np.array(rms_list)
    u_arr = np.array(trap_u_list)
    tr_arr = np.array(travels) if travels and travels[0] else np.zeros((n_trials, 0))

    worst_zmx_path = None
    if save_worst_zmx is not None and worst_design is not None:
        worst_design["name"] = f"{design.get('name', 'Design')}_WorstMC_S{worst_strehl:.3f}"
        worst_zmx_path = od.write_zmx(worst_design, save_worst_zmx)

    comp_stats = []
    for k, cp in enumerate(comp_list):
        col = np.abs(tr_arr[:, k]) if tr_arr.shape[1] > k else np.zeros(1)
        comp_stats.append({
            "label": cp["label"], "p95_mm": float(np.percentile(col, 95)), "max_mm": float(np.max(col)),
        })

    return {
        "n_trials": n_trials,
        "dist": dist,
        "grade": grade,
        "strehl_mean": float(np.mean(s_arr)),
        "strehl_median": float(np.median(s_arr)),
        "strehl_p10": float(np.percentile(s_arr, 10)),
        "strehl_p05": float(np.percentile(s_arr, 5)),
        "strehl_min": float(np.min(s_arr)),
        "opd_p95": float(np.percentile(o_arr, 95)),
        "rms_median_um": float(np.median(r_arr)),
        "rms_p95_um": float(np.percentile(r_arr, 95)),
        "trap_u_p05_mk": float(np.percentile(u_arr, 5)) if np.any(u_arr > 0) else 0.0,
        "yield_s80_pct": float(np.mean(s_arr >= 0.80) * 100.0),
        "yield_s90_pct": float(np.mean(s_arr >= 0.90) * 100.0),
        "comp_stats": comp_stats,
        "worst_zmx": str(worst_zmx_path) if worst_zmx_path else None,
        "strehls": s_arr,
        "rms_vals": r_arr,
        "opd_vals": o_arr,
    }


def render_aberration_tolerance_report(design: dict[str, Any], diag: dict[str, Any],
                                       sens: dict[str, Any], inv_sens: list[dict[str, Any]],
                                       mc: dict[str, Any], stem: Path) -> tuple[Path, Path]:
    """Generate a publication-grade 6-panel Zemax Aberration + Tolerance Engineering Sheet (PDF + PNG)."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fonts = od._report_fonts(plt)

    fig = plt.figure(figsize=(15.4, 9.2), dpi=200, facecolor="white")
    gs = fig.add_gridspec(2, 3, hspace=0.40, wspace=0.58)
    z0 = diag["zernikes"][0]
    fig.suptitle(
        f"{design.get('name', 'Cold-Atom Optics')}  ·  像差与公差估算  "
        f"(Nominal Strehl={sens['nominal']['strehl']:.3f}  |  RSS Est={sens['rss']['est_strehl']:.3f}  |  "
        f"MC Yield(S≥0.8)={mc['yield_s80_pct']:.1f}%)",
        fontsize=11.5, fontweight=600, color="#153240", y=0.975,
    )

    # Panel (a): 15-term Noll Zernike Bar Chart (on-axis vs edge field)
    ax_z = fig.add_subplot(gs[0, 0])
    items0 = z0["items"][:10]  # Z4..Z13
    labels_z = [f"Z{n}" for n, _, _, _ in items0]
    vals0 = [v for _, _, _, v in items0]
    x_pos = np.arange(len(labels_z))
    ax_z.bar(x_pos - 0.18, vals0, width=0.36, color="#08766d", label=f"轴上 {z0['field_deg']}°")
    if len(diag["zernikes"]) > 1:
        ze = diag["zernikes"][-1]
        valse = [ze["coeffs"].get(n, 0.0) for n, _, _, _ in items0]
        ax_z.bar(x_pos + 0.18, valse, width=0.36, color="#d97706", alpha=0.85, label=f"边缘 {ze['field_deg']}°")
    ax_z.axhline(0, color="#64748b", lw=0.8)
    ax_z.set_xticks(x_pos)
    ax_z.set_xticklabels(labels_z, fontsize=8)
    ax_z.set_ylabel("Zernike 系数 (waves λ)")
    dom = z0["dominant"]
    ax_z.set_title(f"(a) Zernike 像差拆解 · 主项 {dom['zh']} ({dom['waves']:+.3f}λ)", fontsize=9.5, loc="left")
    ax_z.grid(True, axis="y", alpha=0.25)
    ax_z.legend(fontsize=7.5)

    # Panel (b): Longitudinal Spherical Aberration (LSA) vs Pupil Zone
    ax_lsa = fig.add_subplot(gs[0, 1])
    ax_lsa.plot(diag["lsa_um"], diag["lsa_rhos"], "o-", color="#0a7c72", lw=1.8, ms=4, label=f"λ₁={design.get('wave')} nm")
    ax_lsa.axvline(0, color="#94a3b8", ls="--", lw=1.0)
    ax_lsa.set_xlabel("纵向焦移 Δz (μm)")
    ax_lsa.set_ylabel("归一化瞳带 ρ")
    ax_lsa.set_title(f"(b) 纵向球差 LSA (PV={diag['lsa_pv_um']:.2f} μm · 色移={diag['axcl_um']:.1f} μm)", fontsize=9.5, loc="left")
    ax_lsa.grid(True, alpha=0.25)
    ax_lsa.legend(fontsize=7.5)

    # Panel (c): Worst Offenders Top-10 Tornado Bar Chart
    ax_wo = fig.add_subplot(gs[0, 2])
    top_wo = sens["worst_offenders"][:8][::-1]
    y_wo = np.arange(len(top_wo))
    d_opds = [r["delta_opd"] for r in top_wo]
    wo_labels = [f"{r['label']}\n(±{r['tol']}{r['unit']})" for r in top_wo]
    colors_wo = ["#c22525" if v > 0.04 else ("#d97706" if v > 0.015 else "#0d9488") for v in d_opds]
    ax_wo.barh(y_wo, d_opds, color=colors_wo, alpha=0.88)
    ax_wo.set_yticks(y_wo)
    ax_wo.set_yticklabels(wo_labels, fontsize=7.0)
    ax_wo.set_xlabel("单项 ΔOPD RMS (waves λ)")
    ax_wo.set_title("(c) Worst Offenders 灵敏度排行 (Top-8)", fontsize=9.5, loc="left")
    ax_wo.grid(True, axis="x", alpha=0.25)

    # Panel (d): Monte Carlo Strehl Distribution
    ax_mc = fig.add_subplot(gs[1, 0])
    ax_mc.hist(mc["strehls"], bins=16, range=(max(0.0, float(np.min(mc["strehls"])) - 0.05), 1.01),
               color="#0e7c73", alpha=0.78, edgecolor="white")
    ax_mc.axvline(0.80, color="#c22525", ls="--", lw=1.4, label="衍射极限 S=0.80")
    ax_mc.axvline(mc["strehl_median"], color="#163240", lw=1.6, label=f"中位 {mc['strehl_median']:.3f}")
    ax_mc.axvline(mc["strehl_p05"], color="#d97706", ls=":", lw=1.6, label=f"P05 {mc['strehl_p05']:.3f}")
    ax_mc.set_xlabel("As-Built Strehl Ratio")
    ax_mc.set_ylabel("样本数")
    ax_mc.set_title(f"(d) 蒙特卡洛 Strehl 分布 (N={mc['n_trials']}, {mc['dist']})", fontsize=9.5, loc="left")
    ax_mc.grid(True, axis="y", alpha=0.25)
    ax_mc.legend(fontsize=7.4)

    # Panel (e): Monte Carlo RMS Spot Distribution
    ax_rms = fig.add_subplot(gs[1, 1])
    ax_rms.hist(mc["rms_vals"], bins=16, color="#2563eb", alpha=0.72, edgecolor="white")
    ax_rms.axvline(mc["rms_median_um"], color="#163240", lw=1.5, label=f"中位 {mc['rms_median_um']:.2f} μm")
    ax_rms.axvline(mc["rms_p95_um"], color="#c22525", ls="--", lw=1.5, label=f"P95 {mc['rms_p95_um']:.2f} μm")
    ax_rms.set_xlabel("As-Built RMS Spot Radius (μm)")
    ax_rms.set_ylabel("样本数")
    ax_rms.set_title("(e) 蒙特卡洛点列图 RMS 分布", fontsize=9.5, loc="left")
    ax_rms.grid(True, axis="y", alpha=0.25)
    ax_rms.legend(fontsize=7.5)

    # Panel (f): Inverse Sensitivity Budget & Compensator Travel Table
    ax_tbl = fig.add_subplot(gs[1, 2])
    ax_tbl.axis("off")
    tightest = inv_sens[:7]
    lines = ["反灵敏度公差预算 (ΔOPD≤0.025λ):", "-" * 38]
    for r in tightest:
        cap_s = ">" if r["capped"] else "±"
        lines.append(f"{r['label']:<14} {cap_s}{r['allowable_tol']:.3g} {r['unit']:<4} [{r['status']}]")
    lines += ["", "多自由度补偿器行程 (P95 / Max):"]
    for cs in mc["comp_stats"]:
        lines.append(f"· {cs['label']}: {cs['p95_mm']:.3f} / {cs['max_mm']:.3f} mm")
    if mc["trap_u_p05_mk"] > 0:
        lines.append(f"· Rb-87 P05 阱深保底: {mc['trap_u_p05_mk']:.2f} mK")
    ax_tbl.text(0.02, 0.96, "\n".join(lines), va="top", ha="left", fontsize=8.1,
                family=fonts, color="#193847",
                bbox={"boxstyle": "round,pad=0.5", "facecolor": "#f4f9f9", "edgecolor": "#c7dcdc"})
    ax_tbl.set_title("(f) 反灵敏度预算与位移台行程", fontsize=9.5, loc="left")

    stem.parent.mkdir(parents=True, exist_ok=True)
    pdf_p, png_p = stem.with_suffix(".pdf"), stem.with_suffix(".png")
    fig.savefig(pdf_p, bbox_inches="tight")
    fig.savefig(png_p, dpi=220, bbox_inches="tight")
    plt.close(fig)
    return pdf_p, png_p
