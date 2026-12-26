"""Zemax OpticStudio sequential (.zmx) reader/writer with CRC-protected project notes."""
from __future__ import annotations

import base64
import copy
import json
import math
import re
import zlib
from pathlib import Path
from typing import Any

from optics_glass import GLASS, refractive_index, use_custom_glasses


def snapshot_design(design: dict[str, Any], resolve_part) -> dict[str, Any]:
    """Freeze the catalog values in archival files, preserving per-component overrides."""
    return copy.deepcopy({**design, "components": [resolve_part(c) for c in design["components"]]})


def _note_check(lines: list[str], payload: str) -> str:
    # Matches editor/zmx.js. Edits to the sequential body invalidate old notes.
    body = "\n".join(s.strip() for s in lines if s.strip() and not re.match(r"^NOTE\s", s.strip(), re.I))
    return f"{zlib.crc32((body + chr(10) + payload).encode('utf-8')):08x}"


def _project_notes(design: dict[str, Any], lines: list[str], resolve_part) -> list[str]:
    raw = json.dumps(snapshot_design(design, resolve_part), ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    payload = base64.b64encode(raw.encode("utf-8")).decode("ascii")
    return [
        "NOTE 0 OpticsDraw: ideal objectives use PARAXIAL and omit tolerances. Use project JSON for the full model.",
        "NOTE 1 ODX1 " + _note_check(lines, payload),
        *(f"NOTE {i//160+2} ODX+ {payload[i:i+160]}" for i in range(0, len(payload), 160)),
    ]


def _read_project_notes(text: str) -> dict[str, Any] | None:
    lines = text.splitlines()
    parts = [m for s in lines if (m := re.fullmatch(r"NOTE\s+\d+\s+ODX([1+])\s+(\S+)", s.strip()))]
    if not parts:
        return None
    payload = "".join(m[2] for m in parts[1:])
    if parts[0][1] != "1" or _note_check(lines, payload) != parts[0][2]:
        return None
    design = json.loads(base64.b64decode(payload, validate=True))
    if not isinstance(design, dict) or not isinstance(design.get("components"), list):
        raise ValueError("无效的光路设计附注")
    return design


def read_zmx_file(
    path: Path,
    *,
    expand_surfaces,
    paraxial_entrance_pupil,
    custom_glasses: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Read Zemax OpticStudio Sequential .zmx file (UTF-16LE BOM or UTF-8/ASCII)."""
    with use_custom_glasses(custom_glasses):
        return _read_zmx(
            path,
            expand_surfaces=expand_surfaces,
            paraxial_entrance_pupil=paraxial_entrance_pupil,
            custom_glasses=custom_glasses,
        )


def _read_zmx(
    path: Path,
    *,
    expand_surfaces,
    paraxial_entrance_pupil,
    custom_glasses: dict[str, Any] | None = None,
) -> dict[str, Any]:
    raw = path.read_bytes()
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        text = raw.decode("utf-16")
    else:
        text = raw.decode("utf-8", errors="replace").replace("\x00", "")
    saved = _read_project_notes(text)
    if saved is not None:
        return saved
    warnings = ["仅导入序列表面。物镜窗补、光束参数和公差可能缺失，请核对后再使用。"]
    if " ODX1 " in text:
        warnings.insert(0, "表面数据或附注有修改，未套用原设计快照")
    name = path.stem
    enpd: float | None = None
    is_float = False
    aptp: int | None = None
    apod_g: float | None = None
    wave_map: dict[int, dict[str, float]] = {}
    pwav = 1
    x_fields: list[float] = []
    y_fields: list[float] = []
    f_weights: list[float] = []
    vdx_list: list[float] = []
    vdy_list: list[float] = []
    vcx_list: list[float] = []
    vcy_list: list[float] = []
    surfs_raw: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None

    for line in text.splitlines():
        s = line.strip()
        if not s:
            continue
        parts = s.split()
        kw = parts[0].upper()
        if kw == "UNIT" and parts[1].upper() != "MM":
            raise ValueError("仅支持毫米 (MM) 处方")
        if kw == "MODE" and parts[1].upper() != "SEQ":
            raise ValueError("仅支持顺序光路 (SEQ)")
        if kw == "FTYP" and int(parts[1]) != 0:
            raise ValueError("目前仅支持角度视场，请检查 FTYP")
        if kw == "NAME":
            name = s[4:].strip() or name
        elif kw == "ENPD" and len(parts) > 1:
            val = float(parts[1])
            if math.isfinite(val) and val > 0:
                enpd = val
        elif kw == "FLOA":
            is_float = True
        elif kw == "APTP" and len(parts) > 1:
            aptp = int(float(parts[1]))
        elif kw == "APOD" and len(parts) > 1:
            apod_g = float(parts[1])
        elif kw == "PWAV" and len(parts) > 1:
            idx_p = int(float(parts[1]))
            if idx_p >= 1:
                pwav = idx_p
        elif kw == "WAVM" and len(parts) > 2:
            slot = int(float(parts[1]))
            w_um = float(parts[2])
            wgt = float(parts[3]) if len(parts) > 3 else 1.0
            if slot >= 1 and 0.1 < w_um < 20.0:
                wave_map[slot] = {"nm": round(w_um * 1000, 9), "weight": wgt if (math.isfinite(wgt) and wgt >= 0) else 1.0}
        elif kw == "XFLN":
            x_fields = [float(v) for v in parts[1:] if re.match(r"^[+-]?\d", v)]
        elif kw == "YFLN":
            y_fields = [float(v) for v in parts[1:] if re.match(r"^[+-]?\d", v)]
        elif kw == "FWGN":
            f_weights = [float(v) for v in parts[1:] if re.match(r"^[+-]?\d", v)]
        elif kw == "VDXN":
            vdx_list = [float(v) for v in parts[1:] if re.match(r"^[+-]?\d", v)]
        elif kw == "VDYN":
            vdy_list = [float(v) for v in parts[1:] if re.match(r"^[+-]?\d", v)]
        elif kw == "VCXN":
            vcx_list = [float(v) for v in parts[1:] if re.match(r"^[+-]?\d", v)]
        elif kw == "VCYN":
            vcy_list = [float(v) for v in parts[1:] if re.match(r"^[+-]?\d", v)]
        elif kw == "SURF":
            cur = {"type": "STANDARD", "curv": 0.0, "disz": 0.0, "glass": "AIR",
                   "diam": 12.7, "comm": "", "conic": 0.0, "stop": False, "parm": {}}
            surfs_raw.append(cur)
        elif cur is not None:
            if kw == "TYPE" and len(parts) > 1:
                cur["type"] = parts[1].upper()
            elif kw == "CURV" and len(parts) > 1:
                cur["curv"] = float(parts[1])
            elif kw == "DISZ" and len(parts) > 1:
                cur["disz"] = math.inf if parts[1].upper().startswith("INF") else float(parts[1])
            elif kw == "GLAS" and len(parts) > 1:
                cur["glass"] = parts[1].upper()
            elif kw == "DIAM" and len(parts) > 1:
                cur["diam"] = float(parts[1])
            elif kw == "CONI" and len(parts) > 1:
                cur["conic"] = float(parts[1])
            elif kw == "COMM":
                cur["comm"] = s[4:].strip()
            elif kw == "STOP":
                cur["stop"] = True
            elif kw == "PARM" and len(parts) > 2:
                cur["parm"][int(parts[1])] = float(parts[2])

    usable = [s for idx, s in enumerate(surfs_raw) if not (idx == 0 and not math.isfinite(s["disz"]))]
    if len(usable) < 2:
        raise ValueError(f"{path.name} 中未解析到有效序列光学表面")
    wavelengths = (
        [{"nm": w["nm"], "weight": w["weight"], "primary": slot == pwav} for slot, w in sorted(wave_map.items())]
        if wave_map else [{"nm": 813.0, "weight": 1.0, "primary": True}]
    )
    if not any(w["primary"] for w in wavelengths):
        wavelengths[0]["primary"] = True
    pri_wave = next(w["nm"] for w in wavelengths if w["primary"])
    sec_wave = next((w["nm"] for w in wavelengths if not w["primary"] and abs(w["nm"] - pri_wave) > 1e-9), 0.0)
    components = []
    for idx, s in enumerate(usable):
        if s["type"] not in ("STANDARD", "EVENASPH", "PARAXIAL"):
            raise ValueError(f"尚不支持表面类型 {s['type']}")
        if s["type"] == "EVENASPH" and any(v and not 2 <= k <= 9 for k, v in s["parm"].items()):
            raise ValueError("仅支持 A4 至 A18 偶次非球面系数")
        refractive_index(s["glass"], pri_wave)
        is_last = idx == len(usable) - 1
        d = s["disz"] if math.isfinite(s["disz"]) else 0.0
        cid = re.sub(r"[^A-Za-z0-9_]", "", (s["comm"].split()[0] if s["comm"] else "")) or (
            "IMG" if is_last else ("STOP" if s["stop"] else f"S{idx + 1}")
        )
        if is_last:
            components.append({"id": cid, "kind": "IMAGE", "label": s["comm"] or "像面", "ca": s["diam"], "d": 0.0})
        elif s["type"] == "PARAXIAL":
            comp_p: dict[str, Any] = {"id": cid, "kind": "PARAXIAL", "label": s["comm"] or "近轴透镜",
                                      "f": s["parm"].get(1, 100.0), "ca": s["diam"], "d": d, "varD": idx == len(usable) - 2}
            if s["stop"]:
                comp_p["isStop"] = True
            components.append(comp_p)
        elif s["stop"] and abs(s["curv"]) < 1e-9 and s["glass"] == "AIR" and abs(s["conic"]) < 1e-12 and s["type"] == "STANDARD":
            components.append({"id": cid, "kind": "STOP", "label": s["comm"] or "入瞳", "ca": s["diam"], "d": d, "isStop": True})
        else:
            asphere = [s["parm"].get(k, 0.0) for k in range(2, min(9, max(s["parm"], default=1)) + 1)] if s["type"] == "EVENASPH" else []
            comp_s: dict[str, Any] = {
                "id": cid, "kind": "SURFACE", "surfType": s["type"],
                "label": s["comm"] or f"表面 {idx + 1}",
                "R": 1.0 / s["curv"] if abs(s["curv"]) > 1e-12 else 0.0,
                "d": d, "glass": s["glass"], "ca": s["diam"], "conic": s["conic"],
                "asphere": asphere, "varD": idx == len(usable) - 2,
            }
            if s["stop"]:
                comp_s["isStop"] = True
            components.append(comp_s)
    n_fields = max(len(x_fields), len(y_fields))
    fields = (
        [{
            "x": x_fields[i] if i < len(x_fields) else 0.0,
            "y": y_fields[i] if i < len(y_fields) else 0.0,
            "weight": f_weights[i] if (i < len(f_weights) and math.isfinite(f_weights[i]) and f_weights[i] >= 0) else 1.0,
            "vdx": vdx_list[i] if (i < len(vdx_list) and math.isfinite(vdx_list[i])) else 0.0,
            "vdy": vdy_list[i] if (i < len(vdy_list) and math.isfinite(vdy_list[i])) else 0.0,
            "vcx": vcx_list[i] if (i < len(vcx_list) and math.isfinite(vcx_list[i])) else 0.0,
            "vcy": vcy_list[i] if (i < len(vcy_list) and math.isfinite(vcy_list[i])) else 0.0,
        } for i in range(n_fields)]
        if n_fields else [
            {"x": 0.0, "y": 0.0, "weight": 1.0, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0},
            {"x": 0.0, "y": 0.5, "weight": 1.0, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0},
            {"x": 0.0, "y": 1.0, "weight": 1.0, "vdx": 0.0, "vdy": 0.0, "vcx": 0.0, "vcy": 0.0},
        ]
    )
    fields_deg = [f["y"] if abs(f["x"]) <= 1e-9 else round(math.hypot(f["x"], f["y"]), 6) for f in fields]
    ap_type = "float_stop" if is_float else ("epd" if enpd is not None else "gaussian")
    tmp_surfs = expand_surfaces({"components": components})
    tmp_ep = paraxial_entrance_pupil(tmp_surfs, pri_wave)
    stop_ca = tmp_surfs[tmp_ep["stop_index"]]["ca"] if tmp_surfs else 10.0
    r_eff = (abs(tmp_ep["ep_mag"]) * stop_ca) if is_float else ((enpd or 6.0) / 2.0)
    apod = "uniform" if aptp == 0 else "gaussian"
    w0_val = (
        round(r_eff / math.sqrt(apod_g), 6)
        if (apod == "gaussian" and apod_g is not None and math.isfinite(apod_g) and apod_g > 0)
        else round(max(0.2, r_eff / 1.25), 4)
    )
    used_custom = {}
    if custom_glasses:
        for s in usable:
            gkey = str(s["glass"] or "AIR").strip().upper()
            if gkey not in GLASS and gkey in custom_glasses:
                used_custom[gkey] = copy.deepcopy(custom_glasses[gkey])
    out = {
        "name": name, "role": "", "importWarnings": warnings,
        "wave": pri_wave, "wave2": sec_wave, "wavelengths": wavelengths,
        "apertureType": ap_type, "apodization": apod,
        "w0": w0_val, "z0": 0.0, "m2": 1.0, "powerMw": 1.5,
        "fields": fields, "fieldsDeg": fields_deg, "components": components,
    }
    if used_custom:
        out["customGlasses"] = used_custom
    if enpd is not None:
        out["epdMm"] = enpd
    return out


def write_zmx_file(
    design: dict[str, Any],
    path: Path,
    *,
    expand_surfaces,
    resolve_wavelengths,
    resolve_aperture,
    resolve_fields,
    resolve_part,
    include_project: bool = True,
) -> Path:
    """Export a sequential approximation with optional project-specific NOTE data."""
    with use_custom_glasses(design.get("customGlasses")):
        surfs = expand_surfaces(design)
        w_info = resolve_wavelengths(design)
        ap = resolve_aperture(design, surfs, w_info["primary_nm"])
        f_list = resolve_fields(design)
        has_vig = any(
            abs(f["vdx"]) > 1e-9 or abs(f["vdy"]) > 1e-9 or abs(f["vcx"]) > 1e-9 or abs(f["vcy"]) > 1e-9
            for f in f_list
        )
        lines = [
            "VERS 240101 100 12345",
            "MODE SEQ",
            f"NAME {design.get('name', 'ColdAtom_Optics')}",
            "UNIT MM X W X CM MR CPMM",
            "FLOA" if ap["aperture_type"] == "float_stop" else f"ENPD {ap['epd_mm']:.4f}",
            f"APTP {0 if ap['apodization'] == 'uniform' else 1}",
            f"APOD {ap['apod_factor']:.6f}",
            f"FTYP 0 0 {len(f_list)} {len(w_info['list'])} 0 0 0",
            "XFLN " + " ".join(f"{float(f['x']):.4f}" for f in f_list),
            "YFLN " + " ".join(f"{float(f['y']):.4f}" for f in f_list),
            "FWGN " + " ".join(f"{float(f['weight']):.4f}" for f in f_list),
        ]
        if has_vig:
            lines += [
                "VDXN " + " ".join(f"{float(f['vdx']):.6f}" for f in f_list),
                "VDYN " + " ".join(f"{float(f['vdy']):.6f}" for f in f_list),
                "VCXN " + " ".join(f"{float(f['vcx']):.6f}" for f in f_list),
                "VCYN " + " ".join(f"{float(f['vcy']):.6f}" for f in f_list),
            ]
        for idx_w, w in enumerate(w_info["list"], 1):
            lines.append(f"WAVM {idx_w} {w['nm'] * 1e-3:.6f} {w['weight']:.4f}")
        note_index = len(lines) + 2
        lines += [f"PWAV {w_info['primary_index'] + 1}", "GCAT SCHOTT MISC INFRARED",
                  "SURF 0", "  TYPE STANDARD", "  CURV 0.0", "  DISZ INFINITY", "  DIAM 0.0"]
        for i, s in enumerate(surfs, 1):
            lines.append(f"SURF {i}")
            if s.get("isStop"):
                lines.append("  STOP")
            ztype = "PARAXIAL" if s["surfType"] in ("OBJECTIVE", "PARAXIAL") else (
                "EVENASPH" if s["surfType"] == "EVENASPH" or any(s.get("asphere", [])) else "STANDARD"
            )
            lines.append(f"  TYPE {ztype}")
            lines.append(f"  COMM {s['id']} {s.get('part') or s['label']}".strip())
            curv = f"{1.0 / s['R']:.12e}" if abs(s.get("R", 0.0)) > 1e-9 else "0.0"
            lines.append(f"  CURV {curv}")
            lines.append(f"  DISZ {float(s.get('d', 0.0)):.9f}")
            if s.get("glass") and s["glass"] != "AIR":
                gname = s["glass"]
                nd = refractive_index(gname, 587.5618)
                nf = refractive_index(gname, 486.1327)
                nc = refractive_index(gname, 656.2725)
                vd = (nd - 1.0) / max(1e-6, nf - nc)
                lines.append(f"  GLAS {gname} 0 0 {nd:.6f} {vd:.3f} 0")
            if ztype == "PARAXIAL":
                lines.append(f"  PARM 1 {float(s.get('f', 20.0)):.4f}")
            if s.get("conic"):
                lines.append(f"  CONI {float(s['conic']):.6f}")
            if ztype == "EVENASPH":
                for k, val in enumerate(s.get("asphere", []), 2):
                    lines.append(f"  PARM {k} {float(val):.12e}")
            lines.append(f"  DIAM {float(s.get('ca', 12.0)):.3f}")
        if include_project:
            lines[note_index:note_index] = _project_notes(design, lines, resolve_part)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return path
