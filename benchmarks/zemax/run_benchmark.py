"""Zemax OpticStudio / Optiland / Built-in 3-way optical benchmark harness.

Provides pure physical-surface neutral-atom benchmark cases (zero paraxial/ideal
objective shortcuts), exports clean .zmx files for Windows Zemax OpticStudio,
and compares Optiland vs Built-in vs optional `zemax_reference.json` against
strict numerical tolerances.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import optics_design as od
import optics_optiland as oo
from zemax_reference import MATCHED_PROTOCOL, compare_samples, matched_checks, reference_checks, verification_status

BENCH_DIR = Path(__file__).resolve().parent
ZMX_DIR = BENCH_DIR / "zmx"
REF_JSON = BENCH_DIR / "zemax_reference.json"


def build_benchmark_cases() -> dict[str, dict[str, Any]]:
    """Return 4 pure physical-surface benchmark optical systems (no ideal OBJECTIVE)."""
    cases: dict[str, dict[str, Any]] = {}

    # Case 1: Single Thorlabs AC254-100-B NIR achromatic doublet at 813/780 nm
    cases["01_ac254_100_doublet"] = {
        "name": "01_AC254-100-B_NIR_Doublet",
        "wave": 813.0,
        "wave2": 780.0,
        "w0": 4.0,
        "z0": 0.0,
        "m2": 1.0,
        "powerMw": 1.5,
        "fieldsDeg": [0.0, 0.5, 1.0],
        "components": [
            {"id": "STOP", "kind": "STOP", "label": "入瞳", "ca": 11.4, "d": 5.0},
            {"id": "L1", "kind": "DOUBLET", "part": "AC254-100-B", "label": "AC254-100-B", "reversed": False, "d": 97.060523},
            {"id": "IMG", "kind": "IMAGE", "label": "焦面", "ca": 6.0, "d": 0.0},
        ],
    }

    # Case 2: 780 nm fluorescence readout tube lens (DMLP805 + AC508-300-B)
    cases["02_fluor_tube_lens_300"] = copy.deepcopy(od.PRESETS["780 nm 荧光读出筒镜成像"])
    cases["02_fluor_tube_lens_300"]["name"] = "02_Fluor_TubeLens_300"

    # Case 3: Dual-color Rydberg 480 / 1013 nm focusing through 4 mm F_SILICA window
    cases["03_rydberg_dual_color"] = copy.deepcopy(od.PRESETS["里德堡 480/1013 nm 双色聚焦对比"])
    cases["03_rydberg_dual_color"]["name"] = "03_Rydberg_480_1013_Window"

    # Case 4: Open-source MIT all-glass 4-element NA=0.46, f=27.1mm, 4mm F_SILICA window objective
    open_obj_path = ROOT / "examples" / "open_objective_na047.optics.json"
    cases["04_open_na047_atom_obj"] = json.loads(open_obj_path.read_text(encoding="utf-8"))
    cases["04_open_na047_atom_obj"]["name"] = "04_Open_NA046_F27.1_4mmFS"

    # The exported .zmx files must launch the same uniform pupil as the benchmark.
    for design in cases.values():
        design["apodization"] = "uniform"
    return cases


def export_benchmark_zmx(out_dir: Path = ZMX_DIR) -> list[Path]:
    """Export all benchmark cases as clean sequential .zmx files (without project notes)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for cid, design in build_benchmark_cases().items():
        p = od.write_zmx(design, out_dir / f"{cid}.zmx", include_project=False)
        written.append(p)
    return written


GRID = 65
FFT_SIZE = 512


def sampling_spec(design):
    """Self-contained launch instructions, with no computed reference answers."""
    snapshot = json.dumps(od.snapshot_design(design), sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    waves = od.resolve_wavelengths(design)
    return {
        "design_sha256": hashlib.sha256(snapshot.encode()).hexdigest(),
        "waves_nm": [waves["primary_nm"], waves["secondary_nm"]],
        "fields_deg": [[f["x"], f["y"]] for f in od.resolve_fields(design)],
        "epd_mm": od.resolve_aperture(design, od.expand_surfaces(design), waves["primary_nm"])["epd_mm"],
        "pupil": {"size": GRID, "extent": [-1, 1], "mask": "x*x+y*y<=1", "order": "y_then_x_ascending"},
        "opd": "ray_minus_chief_exit_pupil_sphere_waves",
        "columns": ["x_um", "y_um", "opd_waves"],
    }


def export_template(path):
    cases = {cid: {"protocol": MATCHED_PROTOCOL, "sampling": sampling_spec(d), "opticstudio_version": ""}
             for cid, d in build_benchmark_cases().items()}
    path.parent.mkdir(exist_ok=True, parents=True)
    with path.open("x", encoding="utf-8") as stream:
        json.dump(cases, stream, indent=2)


def _summarize(samples, efl, axial, strehl):
    # Identical centroid and piston conventions. Do not remove residual tilt.
    def metrics(field):
        data = field[np.isfinite(field).all(axis=1)]
        if not len(data):
            raise ValueError("No transmitted rays in benchmark field")
        return float(np.linalg.norm(np.std(data[:, :2], axis=0))), float(np.std(data[:, 2]))

    rms0, opd0 = metrics(samples[0])
    edge, opd_edge = metrics(samples[-1])
    return dict(efl_mm=float(efl), rms_axis_um=rms0, rms_edge_um=edge, opd_axis_waves=opd0,
                opd_edge_waves=opd_edge, strehl_axis=float(strehl), d_chr_um=float(axial))


def _matched_traces(design, agf_dirs):
    """Trace the same uniform pupil through each engine at all primary fields."""
    uniform = dict(design, apodization="uniform")
    bi = od.analyze(uniform, with_pop=True)
    optic, meta = oo.build_optic(uniform, apodize_gaussian=False, agf_dirs=agf_dirs)
    wave = bi["wavelengths"]["primary_nm"]
    wave_um = wave * 1e-3
    coords = np.linspace(-1., 1., GRID)
    gx, gy = np.meshgrid(coords, coords)
    mask = gx*gx + gy*gy <= 1.
    u, v = gx[mask], gy[mask]
    center = int(np.argmin(u*u + v*v))
    traces = {"builtin": [], "optiland": []}
    for fi, (f, field) in enumerate(zip(od.resolve_fields(uniform), optic.fields.get_field_coords(), strict=True)):
        l, m, n = od.field_dir(f["x"], f["y"])
        x = u * bi["r_pupil"] - bi["aperture"]["z_ep"] * l/n
        y = v * bi["r_pupil"] - bi["aperture"]["z_ep"] * m/n
        rays = od.trace_rays_3d(bi["surfs"], wave, x, y, *[np.full_like(x, q) for q in (l, m, n)])
        chief = {k: rays[k][center:center+1] for k in ("x", "y", "N", "opl")}
        opd = od.wavefront_opd(bi["surfs"], wave, rays, chief)
        builtin = np.column_stack([rays["x"]*1e3, rays["y"]*1e3, opd])
        builtin[rays["clipped"]] = np.nan
        traces["builtin"].append(builtin)

        psf = oo.ol_psf.FFTPSF(optic, field=field, wavelength=wave_um, num_rays=GRID, grid_size=FFT_SIZE)
        if not (np.array_equal(psf.distribution.x, u) and np.array_equal(psf.distribution.y, v)):
            raise ValueError("Optiland pupil grid differs from the benchmark")
        wf = psf.get_data(psf.fields[0], psf.wavelengths[0])
        ray = optic.trace_generic(Hx=field[0], Hy=field[1], Px=u, Py=v, wavelength=wave_um)
        if not np.array_equal(wf.intensity > 0, ray.i > 0):
            raise ValueError("Optiland wavefront and ray clipping masks disagree")
        # Optiland stores chief minus ray, the opposite OPD sign.
        ol = np.column_stack([ray.x*1e3, ray.y*1e3, -wf.opd])
        ol[ray.i <= 0] = np.nan
        traces["optiland"].append(ol)
        if fi == 0:
            ol_strehl = float(psf.strehl_ratio())

    def focus(w):
        y, slope = optic.paraxial.trace_generic(y=meta["r_pupil_mm"], u=0., z=-10., wavelength=w)
        return float(np.asarray(-y[-1] / slope[-1]).item())

    shift = (focus(meta["waves_um"][1])-focus(wave_um))*1e3
    arrays = {name: np.stack(fields) for name, fields in traces.items()}
    local = {
        "builtin": _summarize(arrays["builtin"], bi["efl_mm"], bi["paraxial_axcl_um"], bi["strehl_eff"]),
        "optiland": _summarize(arrays["optiland"], optic.paraxial.f2(), shift, ol_strehl),
    }
    return local, arrays


def run_benchmark(
    *,
    ref_path: Path | None = REF_JSON,
    agf_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Compare Optiland vs Built-in (and Zemax reference JSON if present)."""
    oo.require_optiland()
    cases = build_benchmark_cases()
    zemax_ref: dict[str, Any] = {}
    if ref_path is not None and ref_path.is_file():
        zemax_ref = json.loads(ref_path.read_text(encoding="utf-8"))

    rows: list[dict[str, Any]] = []
    if not isinstance(zemax_ref, dict) or set(zemax_ref) - set(cases):
        raise ValueError("Unexpected Zemax case IDs")

    for cid, design in cases.items():
        local, traces = _matched_traces(design, agf_dirs)
        bi, ol = local["builtin"], local["optiland"]
        samples = compare_samples(traces["builtin"], traces["optiland"])
        zm = zemax_ref.get(cid, {})

        # Cross-engine parity tolerances (Optiland vs Built-in on pure physical surfaces)
        efl_rel = abs(ol["efl_mm"] - bi["efl_mm"]) / max(1e-6, abs(ol["efl_mm"]))
        rms_diff_um = abs(ol["rms_axis_um"] - bi["rms_axis_um"])
        dchr_diff_um = abs(ol["d_chr_um"] - bi["d_chr_um"])
        dchr_rel = dchr_diff_um / max(5.0, abs(ol["d_chr_um"]))

        edge_diff = abs(ol["rms_edge_um"] - bi["rms_edge_um"])
        strehl_diff = abs(ol["strehl_axis"] - bi["strehl_axis"])
        bi_ol_ok = (samples["status"] == "pass" and efl_rel <= 1e-5 and dchr_diff_um <= .05
                    and max(rms_diff_um, edge_diff) <= .001 and strehl_diff <= .002
                    and all(math.isfinite(x) for values in local.values() for x in values.values()))

        if isinstance(zm, dict) and "protocol" in zm:
            checks = matched_checks(zm, sampling_spec(design), local, traces)
        else:
            checks = reference_checks(zm, local)
        rows.append({
            "case": cid,
            "optiland": ol,
            "builtin": bi,
            "ray_comparison": samples,
            "rms_edge_diff_um": edge_diff,
            "strehl_axis_diff": strehl_diff,
            "efl_rel_diff": efl_rel,
            "rms_axis_diff_um": rms_diff_um,
            "d_chr_rel_diff": dchr_rel,
            "bi_ol_passed": bi_ol_ok,
            "zemax_check": checks,
            "zemax_status": verification_status(checks.values()),
        })

    local_passed = all(r["bi_ol_passed"] for r in rows)
    status = verification_status(item for r in rows for item in r["zemax_check"].values())
    return {
        "optiland_version": oo.optiland_version(),
        "has_zemax_reference": bool(zemax_ref),
        "local_passed": local_passed,
        "zemax_status": status,
        "all_passed": local_passed and status == "pass",
        "cases": rows,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Zemax / Optiland / Built-in 三方光学基准对标工具")
    parser.add_argument("--export-zmx", action="store_true", help="导出 4 套纯物理面 .zmx 对标文件到 benchmarks/zemax/zmx/")
    parser.add_argument("--export-template", type=Path, help="写出逐点外部验证的输入模板（新文件）")
    parser.add_argument("--ref", type=Path, default=REF_JSON, help="Zemax 参考结果 JSON 路径")
    parser.add_argument("--agf-dir", action="append", default=[], help="可选 Zemax .AGF 玻璃目录")
    parser.add_argument("--json", action="store_true", help="以 JSON 格式输出结果")
    parser.add_argument("--require-zemax", action="store_true", help="缺少完整外部验证时退出码为 2")
    args = parser.parse_args()

    if args.export_template:
        export_template(args.export_template)
    if args.export_zmx:
        paths = export_benchmark_zmx()
        for p in paths:
            print(f"[导出 ZMX] {p}", file=sys.stderr)

    report = run_benchmark(ref_path=args.ref, agf_dirs=args.agf_dir or None)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(f"\n=== Zemax / Optiland ({report['optiland_version']}) / Built-in 基准对标 ===")
        print(f"{'Case':<26} {'EFL(OL)':>9} {'EFL(BI)':>9} {'RMS0(OL)':>9} {'RMS0(BI)':>9} {'dChr(OL)':>9} {'S(OL)':>7} {'Local':>7}  Zemax")
        for r in report["cases"]:
            ol, bi = r["optiland"], r["builtin"]
            st = "PASS" if r["bi_ol_passed"] else "FAIL"
            print(
                f"{r['case']:<26} {ol['efl_mm']:9.4f} {bi['efl_mm']:9.4f} "
                f"{ol['rms_axis_um']:8.3f}u {bi['rms_axis_um']:8.3f}u "
                f"{ol['d_chr_um']:8.2f}u {ol['strehl_axis']:7.4f} {st:>7}  {r['zemax_status']}"
            )
            comp = r["ray_comparison"]
            print(f"  RMS edge OL/BI {ol['rms_edge_um']:.6f}/{bi['rms_edge_um']:.6f} µm"
                  f" | max Δxy {comp['max_xy_um']:.3g} µm | max ΔOPD {comp['max_opd_waves']:.3g} λ"
                  f" | clip mismatches {comp['clip_mismatches']}")
            if report["has_zemax_reference"]:
                print("  " + ", ".join(f"{k}={v['status']}" for k, v in r["zemax_check"].items()))
        print("本地一致性", report["local_passed"], "  Zemax 完整验证", report["zemax_status"])
        if not report["has_zemax_reference"]:
            print(f"\n提示：尚未找到 {args.ref}。逐点参考格式见 benchmarks/zemax/README.md，旧 ZPL 只能做部分检查。")

    if not report["local_passed"] or report["zemax_status"] == "fail":
        sys.exit(1)
    if args.require_zemax and not report["all_passed"]:
        sys.exit(2)


if __name__ == "__main__":
    main()
