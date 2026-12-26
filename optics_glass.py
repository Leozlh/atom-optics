"""Glass dispersion catalog, Zemax .AGF parser, and coating transmission budget.

Shared by optics_design.py, optics_optiland.py and CLI tools. Keeps built-in
editor/catalog.json immutable while supporting per-design custom Sellmeier 1
and Schott polynomial glasses via thread-local context and _SurfaceList.
"""
from __future__ import annotations

import contextlib
import json
import math
import re
import threading
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
EDITOR = ROOT / "editor"


def _catalog_data() -> dict[str, Any]:
    json_path = EDITOR / "catalog.json"
    if json_path.is_file():
        return json.loads(json_path.read_text(encoding="utf-8"))
    source = (EDITOR / "catalog.js").read_text(encoding="utf-8")
    return json.JSONDecoder().raw_decode(source.split("const OpticsCatalog = ", 1)[1])[0]


_DATA = _catalog_data()
ATOM_DATA = _DATA["ATOM_SPECIES"]
GLASS, CATALOG, PRESETS, SOURCES = (_DATA[key] for key in ("GLASS", "CATALOG", "PRESETS", "SOURCES"))

COATINGS: dict[str, dict[str, Any]] = {
    "auto": {"name": "按型号自动推断", "bandNm": None, "rIn": 0.004},
    "AR-B": {"name": "AR-B (650–1050 nm)", "bandNm": [650.0, 1050.0], "rIn": 0.004},
    "AR-A": {"name": "AR-A (350–700 nm)", "bandNm": [350.0, 700.0], "rIn": 0.005},
    "AR-C": {"name": "AR-C (1050–1700 nm)", "bandNm": [1050.0, 1700.0], "rIn": 0.005},
    "AR-UV": {"name": "AR-UV (250–450 nm)", "bandNm": [250.0, 450.0], "rIn": 0.006},
    "AR-COLD-ATOM": {"name": "冷原子双/三色 AR (775–860 nm)", "bandNm": [775.0, 860.0], "rIn": 0.0025},
    "UNCOATED": {"name": "无镀膜 (Fresnel)", "bandNm": None, "rIn": None},
}

_GLASS_TLS = threading.local()


class _SurfaceList(list):
    """List subclass carrying optional custom_glasses without mutating surface dicts."""

    def __init__(self, items: list[dict[str, Any]], custom_glasses: dict[str, Any] | None = None):
        super().__init__(items)
        self.custom_glasses = custom_glasses


def _active_custom_glasses() -> dict[str, Any] | None:
    return getattr(_GLASS_TLS, "custom", None)


@contextlib.contextmanager
def use_custom_glasses(custom_glasses: dict[str, Any] | None):
    if not custom_glasses:
        yield
        return
    prev = getattr(_GLASS_TLS, "custom", None)
    merged = {**(prev or {}), **{str(k).strip().upper(): v for k, v in custom_glasses.items()}}
    _GLASS_TLS.custom = merged
    try:
        yield
    finally:
        _GLASS_TLS.custom = prev


def _lookup_glass(glass: str, custom_glasses: dict[str, Any] | None = None) -> tuple[str, dict[str, Any] | None]:
    key = (glass or "AIR").strip().upper()
    stripped = re.sub(r"^SCHOTT[_-]", "", key)
    for src in (custom_glasses, _active_custom_glasses(), GLASS):
        if not src:
            continue
        g = src.get(key) or src.get(stripped) or (src.get("F_SILICA") if key == "FUSED_SILICA" else None)
        if g is not None:
            return key, g
    return key, None


def list_glasses(design: dict[str, Any] | None = None) -> list[str]:
    out = list(GLASS.keys())
    seen = set(out)
    custom = (design or {}).get("customGlasses") or _active_custom_glasses()
    if custom:
        for k in custom:
            up = str(k).strip().upper()
            if up and up not in seen:
                seen.add(up)
                out.append(up)
    return out


def eval_glass_record(g: dict[str, Any], wave_nm: float) -> float:
    if "nFixed" in g:
        return float(g["nFixed"])
    lam = wave_nm * 1e-3
    l2 = lam * lam
    if g.get("formula") == "schott" and isinstance(g.get("A"), (list, tuple)) and len(g["A"]) >= 6:
        a = [float(v) for v in g["A"][:6]]
        inv2 = 1.0 / l2
        inv4 = inv2 * inv2
        inv6 = inv4 * inv2
        inv8 = inv4 * inv4
        n2 = a[0] + a[1] * l2 + a[2] * inv2 + a[3] * inv4 + a[4] * inv6 + a[5] * inv8
        return math.sqrt(max(1.0, n2))
    B, C = g["B"], g["C"]
    n2 = 1.0 + sum(float(b) * l2 / (l2 - float(c)) for b, c in zip(B, C))
    return math.sqrt(max(1.0, n2))


def refractive_index(glass: str, wave_nm: float, custom_glasses: dict[str, Any] | None = None) -> float:
    key, g = _lookup_glass(glass, custom_glasses)
    if g is None:
        raise ValueError(f"未知玻璃材料 {key}，请提供色散数据或导入 .AGF 玻璃库")
    return eval_glass_record(g, wave_nm)


def surface_index(surface: dict[str, Any], wave_nm: float) -> float:
    """Use a prescription's measured monochromatic index only at its stated wavelength."""
    if "indexSample" not in surface:
        return refractive_index(surface["glass"], wave_nm)
    wavelength, index = surface["indexSample"]
    if wave_nm != wavelength or not math.isfinite(index) or index <= 0:
        raise ValueError("Invalid index or wavelength for monochromatic prescription")
    return index


def parse_agf(text: str, source_name: str = "AGF") -> dict[str, Any]:
    """Parse Zemax .AGF glass catalog (Dispersion Formula 1 Schott & Formula 2 Sellmeier 1)."""
    clean = str(text or "").lstrip("\ufeff").replace("\x00", "")
    glasses: dict[str, dict[str, Any]] = {}
    cur: dict[str, Any] | None = None
    total = 0
    skipped = 0

    def flush() -> None:
        nonlocal cur, total, skipped
        if cur is None:
            return
        total += 1
        cd = cur.get("cd")
        disp = cur.get("dispform")
        if disp == 2 and cd and len(cd) >= 6:
            B = [cd[0], cd[2], cd[4]]
            C = [cd[1], cd[3], cd[5]]
            if all(math.isfinite(v) for v in (*B, *C)):
                rec: dict[str, Any] = {"formula": "sellmeier1", "B": B, "C": C, "source": source_name}
                if math.isfinite(cur["nd"]):
                    rec["nd"] = cur["nd"]
                if math.isfinite(cur["vd"]):
                    rec["vd"] = cur["vd"]
                glasses[cur["name"]] = rec
                cur = None
                return
        elif disp == 1 and cd and len(cd) >= 6:
            A = cd[:6]
            if all(math.isfinite(v) for v in A):
                rec = {"formula": "schott", "A": A, "source": source_name}
                if math.isfinite(cur["nd"]):
                    rec["nd"] = cur["nd"]
                if math.isfinite(cur["vd"]):
                    rec["vd"] = cur["vd"]
                glasses[cur["name"]] = rec
                cur = None
                return
        skipped += 1
        cur = None

    for raw in clean.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("NM "):
            flush()
            parts = line.split()
            if len(parts) >= 3:
                name = parts[1].strip().upper()
                try:
                    dispform = int(float(parts[2]))
                except ValueError:
                    dispform = -1
                nd = float(parts[4]) if len(parts) > 4 else math.nan
                vd = float(parts[5]) if len(parts) > 5 else math.nan
                if name:
                    cur = {"name": name, "dispform": dispform, "nd": nd, "vd": vd, "cd": None}
        elif cur is not None and line.startswith("CD "):
            vals = []
            for tok in line[3:].strip().split():
                try:
                    vals.append(float(tok))
                except ValueError:
                    vals.append(math.nan)
            cur["cd"] = vals
    flush()
    return {"glasses": glasses, "total": total, "skipped": skipped, "imported": len(glasses)}


def read_agf(path: Path) -> dict[str, Any]:
    raw = path.read_bytes()
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        text = raw.decode("utf-16")
    else:
        text = raw.decode("utf-8", errors="replace").replace("\x00", "")
    return parse_agf(text, source_name=path.name)


def surface_reflectance(
    n1: float,
    n2: float,
    wave_nm: float,
    coating_code: str = "auto",
    comp_band: list[float] | tuple[float, float] | None = None,
) -> float:
    r_fresnel = ((n1 - n2) / (n1 + n2)) ** 2
    if n1 > 1.01 and n2 > 1.01:
        return r_fresnel
    code = str(coating_code or "auto")
    if code == "UNCOATED":
        return r_fresnel
    spec = COATINGS.get(code, COATINGS["auto"])
    band = (comp_band or COATINGS["AR-B"]["bandNm"]) if code == "auto" else spec.get("bandNm")
    r_in = 0.004 if code == "auto" else float(spec.get("rIn") if spec.get("rIn") is not None else 0.004)
    if not band or len(band) < 2:
        return r_fresnel
    lo, hi = float(band[0]), float(band[1])
    if lo <= wave_nm <= hi:
        return min(r_fresnel, r_in)
    delta = (lo - wave_nm) if wave_nm < lo else (wave_nm - hi)
    shoulder = 1.0 - math.exp(-((delta / 60.0) ** 2))
    return r_in + shoulder * max(0.0, r_fresnel - r_in)


def compute_transmission(
    design: dict[str, Any],
    surfs: list[dict[str, Any]],
    wavelengths: dict[str, Any],
    *, index_at=None,
) -> dict[str, Any]:
    global_coat = str(design.get("coating") or "auto")
    comps = design.get("components", [])
    custom = design.get("customGlasses") or getattr(surfs, "custom_glasses", None)
    with use_custom_glasses(custom):
        by_wave = []
        for w in wavelengths["list"]:
            wnm = float(w["nm"])
            total_t = 1.0
            n_cur = 1.0
            surface_count = 0
            worst = None
            for i, s in enumerate(surfs):
                st = s.get("surfType", "STANDARD")
                if st in ("IMAGE", "STOP", "COORDBRK", "ZERNIKE_PHASE"):
                    continue
                if st in ("OBJECTIVE", "PARAXIAL"):
                    n_cur = 1.0
                    continue
                comp = comps[s["ci"]] if 0 <= int(s.get("ci", -1)) < len(comps) else {}
                part_band = CATALOG.get(s.get("part", ""), {}).get("bandNm")
                coat = s.get("coating") or comp.get("coating") or global_coat
                coating_r = s.get("coatingR", comp.get("coatingR"))
                r_surf = 0.0
                if s.get("glass") == "MIRROR":
                    r_surf = max(0.0, min(1.0, float(coating_r))) if coating_r is not None else 0.005
                else:
                    n_next = index_at(i, wnm) if index_at is not None else surface_index(s, wnm)
                    if abs(n_next - n_cur) > 1e-6:
                        if coating_r is not None:
                            r_surf = max(0.0, min(1.0, float(coating_r)))
                        else:
                            r_surf = surface_reflectance(n_cur, n_next, wnm, coat, part_band)
                    n_cur = n_next
                if r_surf > 0.0:
                    surface_count += 1
                    total_t *= 1.0 - r_surf
                    if worst is None or r_surf > worst["reflectance"]:
                        worst = {
                            "surface": i, "id": s["id"], "label": s["label"],
                            "reflectance": r_surf, "loss_pct": r_surf * 100.0, "coating": coat,
                        }
            by_wave.append({
                "nm": wnm,
                "primary": bool(w.get("primary")),
                "total_t": total_t,
                "total_loss_pct": (1.0 - total_t) * 100.0,
                "surface_count": surface_count,
                "worst_surface": worst,
            })
        primary = next((x for x in by_wave if x["primary"]), by_wave[0] if by_wave else None)
        power_mw = float(design.get("powerMw", 1.5))
        pri_t = primary["total_t"] if primary else 1.0
        return {
            "coating": global_coat,
            "by_wave": by_wave,
            "primary_t": pri_t,
            "primary_loss_pct": (1.0 - pri_t) * 100.0,
            "effective_power_mw": power_mw * pri_t,
        }
