"""Zemax OpticStudio / Optiland / Built-in 3-way optical benchmark harness.

Provides pure physical-surface neutral-atom benchmark cases (zero paraxial/ideal
objective shortcuts), exports clean .zmx files for Windows Zemax OpticStudio,
and compares Optiland vs Built-in vs optional `zemax_reference.json` against
strict numerical tolerances.
"""
from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import optics_design as od
import optics_optiland as oo
from zemax_reference import reference_checks, verification_status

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

    # Case 4: Open-source MIT all-glass 4-element NA=0.47, f=26.4mm, 4mm F_SILICA window objective
    open_obj_path = ROOT / "examples" / "open_objective_na047.optics.json"
    cases["04_open_na047_atom_obj"] = json.loads(open_obj_path.read_text(encoding="utf-8"))
    cases["04_open_na047_atom_obj"]["name"] = "04_Open_NA047_F26_4mmFS"

    return cases


def export_benchmark_zmx(out_dir: Path = ZMX_DIR) -> list[Path]:
    """Export all benchmark cases as clean sequential .zmx files (without project notes)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for cid, design in build_benchmark_cases().items():
        p = od.write_zmx(design, out_dir / f"{cid}.zmx", include_project=False)
        written.append(p)
    return written


def _builtin_metrics(design: dict[str, Any]) -> dict[str, float]:
    res = od.analyze(design, with_pop=True)
    surfs = od.expand_surfaces(design)
    efl = od.paraxial_efl(surfs, float(design["wave"]))
    return {
        "efl_mm": efl,
        "rms_axis_um": float(res["fields"][0]["rms_um"]),
        "rms_edge_um": float(res["fields"][-1]["rms_um"]),
        "opd_axis_waves": float(res["fields"][0]["opd_rms"]),
        "strehl_axis": float(res["strehl_eff"]),
        "d_chr_um": float(res["d_chr_um"]),
    }


def _optiland_metrics(design: dict[str, Any], *, agf_dirs: list[str | Path] | None = None) -> dict[str, float]:
    res = oo.analyze_optiland(
        design,
        with_psf=True,
        vectorial=False,
        apodize_gaussian=False,  # Uniform pupil matches default Zemax spot/OPD/Strehl convention
        psf_rays=64,
        psf_grid=128,
        agf_dirs=agf_dirs,
    )
    return {
        "efl_mm": float(res["paraxial"]["efl_mm"]),
        "rms_axis_um": float(res["fields"][0]["rms_um"]),
        "rms_edge_um": float(res["fields"][-1]["rms_um"]),
        "opd_axis_waves": float(res["fields"][0]["opd_rms_waves"]),
        "strehl_axis": float(res["strehl_eff"]),
        "d_chr_um": float(res["chromatic"]["axial_shift_um"]),
    }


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
        bi = _builtin_metrics(design)
        ol = _optiland_metrics(design, agf_dirs=agf_dirs)
        zm = zemax_ref.get(cid, {})

        # Cross-engine parity tolerances (Optiland vs Built-in on pure physical surfaces)
        efl_rel = abs(ol["efl_mm"] - bi["efl_mm"]) / max(1e-6, abs(ol["efl_mm"]))
        rms_diff_um = abs(ol["rms_axis_um"] - bi["rms_axis_um"])
        dchr_diff_um = abs(ol["d_chr_um"] - bi["d_chr_um"])
        dchr_rel = dchr_diff_um / max(5.0, abs(ol["d_chr_um"]))

        bi_ol_ok = (efl_rel < 5e-4) and (rms_diff_um < max(0.35, 0.25 * ol["rms_axis_um"])) and (dchr_rel < 0.02)

        checks = reference_checks(zm, {"builtin": bi, "optiland": ol})
        rows.append({
            "case": cid,
            "optiland": ol,
            "builtin": bi,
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
    parser.add_argument("--ref", type=Path, default=REF_JSON, help="Zemax 参考结果 JSON 路径")
    parser.add_argument("--agf-dir", action="append", default=[], help="可选 Zemax .AGF 玻璃目录")
    parser.add_argument("--json", action="store_true", help="以 JSON 格式输出结果")
    parser.add_argument("--require-zemax", action="store_true", help="缺少完整外部验证时退出码为 2")
    args = parser.parse_args()

    if args.export_zmx:
        paths = export_benchmark_zmx()
        for p in paths:
            print(f"[导出 ZMX] {p}")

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
            if report["has_zemax_reference"]:
                print("  " + ", ".join(f"{k}={v['status']}" for k, v in r["zemax_check"].items()))
        print("本地一致性", report["local_passed"], "  Zemax 完整验证", report["zemax_status"])
        if not report["has_zemax_reference"]:
            print(f"\n提示：尚未找到 {args.ref}。可在 Windows Zemax OpticStudio 运行 benchmarks/zemax/export_zemax_reference.ZPL 导出官方基准值。")

    if not report["local_passed"] or report["zemax_status"] == "fail":
        sys.exit(1)
    if args.require_zemax and not report["all_passed"]:
        sys.exit(2)


if __name__ == "__main__":
    main()
