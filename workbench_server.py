"""Zero-dependency local bridge server connecting the offline HTML workbench to Python/Optiland.

Binds strictly to 127.0.0.1. Opening the standalone HTML via file:// never
requires this server; launching `make serve` enables one-click native Optiland
vectorial array evaluation and TRF optimization directly inside the browser.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
EDITOR_DIR = ROOT / "editor"
MAX_BODY_BYTES = 2 * 1024 * 1024


def _optiland_available() -> bool:
    try:
        import optics_optiland as oo
        return bool(oo.OPTILAND_AVAILABLE)
    except Exception:
        return False


def _sanitize_json(obj: Any) -> Any:
    """Replace non-finite floats with None so JSON serialization always succeeds."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(v) for v in obj]
    if hasattr(obj, "item") and callable(obj.item):
        return _sanitize_json(obj.item())
    return obj


def _request_design(payload: dict[str, Any]) -> dict[str, Any]:
    design = payload.get("design")
    comps = design.get("components") if isinstance(design, dict) else None
    if (not isinstance(comps, list) or len(comps) < 2 or not all(isinstance(c, dict) for c in comps)
            or comps[-1].get("kind") != "IMAGE"):
        raise ValueError("请求缺少有效的 design 对象，至少需要一个光学元件和末端 IMAGE")
    return design


def _flag(payload: dict[str, Any], name: str, default: bool | None = None) -> bool | None:
    if name not in payload:
        return default
    if not isinstance(payload[name], bool):
        raise ValueError(f"{name} 必须是布尔值")
    return payload[name]


def _handle_array(payload: dict[str, Any]) -> dict[str, Any]:
    import optics_neutral_atom as na
    import optics_optiland as oo

    design = _request_design(payload)
    grid = payload.get("grid", [3, 3])
    if not (isinstance(grid, list) and len(grid) == 2 and all(type(n) is int and 1 <= n <= 9 for n in grid)):
        raise ValueError("grid 必须为 [nx, ny]，行列数均为 1–9 的整数")
    nx, ny = grid
    span_um = payload.get("span_um", 200.0)
    if type(span_um) not in (int, float) or not math.isfinite(span_um) or span_um <= 0:
        raise ValueError("span_um 必须为有限正数")
    vectorial = _flag(payload, "vectorial", True)
    pol = payload.get("pol", design.get("polarization") or "H")
    species = payload.get("species", design.get("species") or "Rb87")
    if vectorial and pol not in ("H", "V", "RCP", "LCP", "unpolarized"):
        raise ValueError("不支持的入射偏振态")
    if not isinstance(species, str) or species not in na.ATOM_SPECIES:
        raise ValueError("不支持的原子种类")
    offsets, waves = payload.get("focus_offsets_um"), payload.get("focus_waves_nm")
    if waves is not None and offsets is None:
        raise ValueError("focus_waves_nm 需要配合 focus_offsets_um")
    for key, values, limit in (("focus_offsets_um", offsets, na.MAX_FOCUS_PLANES),
                               ("focus_waves_nm", waves, na.MAX_FOCUS_WAVES)):
        if values is not None and (not isinstance(values, list) or not 1 <= len(values) <= limit
                                   or not all(type(v) in (int, float) and math.isfinite(v) for v in values)):
            raise ValueError(f"{key} 必须为 1–{limit} 个有限数值组成的列表")

    analysis = oo.analyze_optiland(design, vectorial=vectorial, polarization=pol, psf_images=False, psf_rays=64)
    array = na.evaluate_tweezer_array(
        design,
        nx=nx,
        ny=ny,
        span_um=span_um,
        species=species,
        vectorial=vectorial,
        polarization=pol,
        edge_image=False,
    )
    if offsets is not None:
        array["focus_scan"] = na.scan_array_focus(design, array, offsets, waves_nm=waves, workers=0)
    return _sanitize_json({
        "design": design,
        "analysis": analysis,
        "array": array,
        "calibration": na.build_slm_aod_calibration(array),
    })


def _handle_optimize(payload: dict[str, Any]) -> dict[str, Any]:
    import optics_aberration as oa
    import optics_optiland as oo

    design = _request_design(payload)
    for component in design["components"]:
        for name in ("varD", "varR", "varConic", "varAsphere", "varA4", "varA6"):
            _flag(component, name)
    options = {key: _flag(payload, key) for key in ("allow_curv", "allow_conic", "allow_asphere")}
    # Optiland's native objective is not the browser's editor. Preserve all saved rows and hard bounds.
    saved = design.get("meritEditor") is not None
    native = oo.OPTILAND_AVAILABLE and not saved
    optimize = oo.optimize_optiland if native else oa.optimize_mfe
    res = optimize(design, with_analysis=False, **options)
    if not all(math.isfinite(res[key]) for key in ("merit_before", "merit_after")):
        raise ValueError("优化目标值无效，请检查变量、物镜口径与视场")
    return _sanitize_json({
        "engine": "optiland" if native else "builtin_mfe",
        "objective": "editor" if saved else "spot" if native else "default_mfe",
        "design": res["design"],
        "n_vars": res["n_vars"],
        "nfev": res["nfev"],
        "merit_before": res["merit_before"],
        "merit_after": res["merit_after"],
        "success": res["success"],
        "feasible": res.get("feasible", True),
    })


class WorkbenchHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(EDITOR_DIR), **kwargs)

    def log_message(self, fmt: str, *args: Any) -> None:
        if getattr(self.server, "verbose", True):
            sys.stderr.write(f"[workbench] {fmt % args}\n")

    def _send_json(self, status: int, data: dict[str, Any]) -> None:
        raw = json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        if self.path == "/api/health":
            self._send_json(HTTPStatus.OK, {
                "ok": True,
                "optiland": _optiland_available(),
                "version": "2.0",
            })
            return
        super().do_GET()

    def do_POST(self) -> None:
        if self.path not in ("/api/optiland/array", "/api/optiland/optimize"):
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未知接口"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > MAX_BODY_BYTES:
                raise ValueError("请求体大小超出允许范围")
            body = self.rfile.read(length)
            payload = json.loads(body.decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("请求体必须为 JSON 对象")
            result = _handle_array(payload) if self.path == "/api/optiland/array" else _handle_optimize(payload)
            self._send_json(HTTPStatus.OK, {"ok": True, **result})
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})


def create_server(host: str = "127.0.0.1", port: int = 8765, *, verbose: bool = True) -> ThreadingHTTPServer:
    if host not in ("127.0.0.1", "localhost"):
        raise ValueError("出于安全原因，本地桥接服务仅允许绑定 127.0.0.1 / localhost")
    srv = ThreadingHTTPServer((host, port), WorkbenchHandler)
    srv.verbose = verbose  # type: ignore[attr-defined]
    return srv


def main() -> None:
    parser = argparse.ArgumentParser(description="启动冷原子光学工作台本机 Optiland 桥接服务 (仅 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="本地监听端口 (默认 8765)")
    parser.add_argument("--quiet", action="store_true", help="静默请求日志")
    args = parser.parse_args()
    srv = create_server("127.0.0.1", args.port, verbose=not args.quiet)
    actual_port = srv.server_address[1]
    print(f"冷原子光学工作台已启动: http://127.0.0.1:{actual_port}/  (Optiland={'就绪' if _optiland_available() else '未安装'})", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止本地桥接服务。")
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
