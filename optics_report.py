"""A 183 mm Optiland figure and its reproducible numerical snapshot."""
from __future__ import annotations

import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from matplotlib import colormaps, rc_context
from matplotlib.figure import Figure
from matplotlib.lines import Line2D
from matplotlib.ticker import MaxNLocator

import optics_design as od

INK, MUTED, RULE = "#142e42", "#476273", "#d4e0e5"
TEAL, BLUE, RED = "#007766", "#3960a8", "#ba492d"
WIDTH, HEIGHT = 183, 183


def _section(ax, data):
    z, y = np.asarray(data["rays_z"]), np.asarray(data["rays_y"])
    for face in data["faces"]:
        if face.get("edge"):
            ax.fill(*np.asarray(face["edge"]).T, color=face["color"], ec="#38647a", lw=.55)
        else:
            ax.plot([face["z"]]*2, [-face["ca"], face["ca"]], color=INK, lw=.85)
    ax.axhline(0, lw=.45, color=MUTED, ls=":")
    ax.plot(z, y, color=RED, lw=.55, alpha=.84)
    ax.set_xlabel("Axial position (mm)")
    ax.set_ylabel("Height (mm)")
    ax.margins(x=.04, y=.09)
    ax.xaxis.set_major_locator(MaxNLocator(5))
    ax.yaxis.set_major_locator(MaxNLocator(4))
    ax.grid(False)


def _images(page, psf, array):
    edge = array["edge_psf"] if array else psf.get("edge")
    samples = [psf, edge] if edge else [psf]
    for i, data in enumerate(samples):
        left = (97 + 42*i) if len(samples) == 2 else 118
        ax = page.axes(left, 23, 37, 37, plain=True)
        w = data["half_width_um"]
        ax.imshow(data["image"], origin="lower", extent=(-w, w, -w, w),
                  cmap="inferno", vmin=0, vmax=1, interpolation="bilinear")
        length = 10**math.floor(math.log10(w*.8))
        ax.plot([-.83*w, -.83*w+length], [-.77*w]*2, color="white", lw=1.3)
        ax.text(-.83*w, -.62*w, f"{length:g} µm", color="white", fontsize=6.5, va="bottom")
        label = "On axis"
        if i:
            label = f"r = {data['radius_um']:.0f} µm" if array else f"{data['angle_deg']:.3g}°"
        ax.text(.06, .92, label, transform=ax.transAxes, color="white", va="top", weight="bold")
        state = f"S = {data['strehl']:.3f}" if data["converged"] else "Check sampling"
        if data["converged"] and "peak_i_mw_um2" in data:
            state += f"  ·  {data['peak_i_mw_um2']:.3g} mW/µm²"
        page.text(left+18, 64.5, state, ha="center", color=MUTED, fontsize=6.7)


def _matrix(page, left, arr, key):
    nx, ny = arr["grid_shape"]
    values = np.array([s[key] for s in arr["sites"]])
    lo, hi = float(values.min()), float(values.max())
    if key == "strehl":
        lo, hi = 0, 1
    elif hi-lo < 1e-5:
        lo, hi = min(0, lo), max(1e-5, hi)
    cmap = colormaps["viridis" if key == "strehl" else "magma"]
    scale = min(39 / ny, 52 / nx)
    w, h = scale*nx, scale*ny
    ax = page.axes(left+26-w/2, 97-h/2, w, h, plain=True)
    ax.set(xlim=(-.5, nx-.5), ylim=(ny-.5, -.5))
    from matplotlib.patches import Rectangle
    for site in arr["sites"]:
        x, y = site["ix"], site["iy"]
        val = site[key]
        color = cmap((val-lo)/(hi-lo))
        ax.add_patch(Rectangle((x-.5, y-.5), 1, 1, facecolor=color, ec="white", lw=.45 if scale > 3 else .1))
        if scale >= 6.25 and abs(val) < 10:
            text = f"{val:.2f}" if site["converged"] else "?"
            # Use linear luminance when choosing between black and white labels.
            rgb = np.array(color[:3])
            lin = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055)**2.4)
            lum = float(lin @ [.2126, .7152, .0722])
            ax.text(x, y, text, color="black" if lum > .179 else "white",
                    fontsize=6.4, ha="center", va="center")
    cb = page.axes(left+58, 77.5, 2.5, 39)
    cb.pcolormesh([0., 1.], np.linspace(lo, hi, 129), np.linspace(0, 1, 128)[:, None], cmap=cmap, edgecolors="face")
    cb.yaxis.tick_right()
    cb.set_xticks([])
    cb.set_yticks(np.linspace(lo, hi, 5))
    cb.set_yticklabels([f"{v:.2f}" for v in np.linspace(lo, hi, 5)])
    cb.grid(False)
    for spine in cb.spines.values():
        spine.set_visible(False)


def _field_curve(ax, fields, key, label, color):
    xy = sorted((math.hypot(s["field_x_deg"], s["field_y_deg"]), s[key]) for s in fields)
    ax.plot(*zip(*xy), marker="o", markersize=4, lw=1.15, color=color)
    ax.set(xlabel="Field angle (deg)", ylabel=label)
    ax.set_ylim(bottom=0)


def _registration(page, ol, reg):
    if reg is None:
        channels = [(ol["wave_nm"], 0., 0.)]
        if len(ol["waves_nm"]) > 1:
            channels.append((ol["waves_nm"][1], ol["chromatic"]["axial_shift_um"],
                             ol["chromatic"]["lateral_color_um"]))
    else:
        ordered = sorted(reg["channels"], key=lambda name: name != reg["ref_channel"])
        channels = [(s["wave_nm"], s["axial_shift_um"], s["lateral_offset_edge_um"])
                    for s in (reg["channels"][name] for name in ordered)]
    for k, (label, color) in enumerate([("Axial shift (µm)", TEAL), ("Lateral shift (µm)", BLUE)], 1):
        ax = page.axes(20+(k-1)*38, 139, 30, 26)
        ax.axvline(0, color=MUTED, lw=.65)
        ax.set_yticks(range(len(channels)), [f"{row[0]:g} nm" for row in channels] if k == 1 else [])
        ax.set_ylim(len(channels)-.5, -.5)
        values = [row[k] for row in channels]
        margin = max(.001, max(map(abs, values))*.15)
        ax.set_xlim(min(0, min(values))-margin, max(0, max(values))+margin)
        ax.xaxis.set_major_locator(MaxNLocator(3))
        for y, v in enumerate(values):
            ax.plot([0., v], [y, y], lw=1.3, color=color)
            ax.plot(v, y, "o", ms=4, color=color)
        ax.set_xlabel(label)
    f = reg["max_field_deg"] if reg else max(math.hypot(s["field_x_deg"], s["field_y_deg"]) for s in ol["fields"])
    page.text(5, 178, f"Reference {channels[0][0]:g} nm   ·   lateral shift at {f:.3g}° along y", color=MUTED)


class _Page:
    def __init__(self):
        self.fig = Figure(figsize=(WIDTH/25.4, HEIGHT/25.4), facecolor="white")

    def text(self, x, y, value, **kwargs):
        self.fig.text(x/WIDTH, 1-y/HEIGHT, value, va="center", **kwargs)

    def axes(self, x, y, w, h, plain=False):
        ax = self.fig.add_axes((x/WIDTH, 1-(y+h)/HEIGHT, w/WIDTH, h/HEIGHT))
        if plain:
            ax.set_axis_off()
        else:
            ax.grid(axis="y", color=RULE, lw=.45)
            ax.tick_params(length=2, color=MUTED, pad=2)
            ax.spines[["top", "right"]].set_visible(False)
        return ax

    def panel(self, x, y, letter, title):
        self.text(x, y, letter, weight="bold", color=TEAL, fontsize=10)
        self.text(x+6, y, title, weight="bold", fontsize=8.5)

    def rule(self, y):
        self.fig.add_artist(Line2D([5/WIDTH, 1-5/WIDTH], [1-y/HEIGHT]*2, color=RULE, linewidth=.6))


def _page(ol, array, registration):
    page = _Page()
    px, psf = ol["paraxial"], ol["psf"]
    heading = f"{array['species']}   /   {array['grid_shape'][0]} × {array['grid_shape'][1]} tweezer array" if array else "Optical performance"
    page.text(5, 7, heading, weight="bold", fontsize=11)
    page.text(178, 7, f"{ol['wave_nm']:g} nm    ·    {psf['mode']} PSF    ·    {psf['polarization']}    ·    NA ≈ {px['na_image']:.3f}",
              color=MUTED, ha="right")
    for y in [12, 68, 126]:
        page.rule(y)
    page.panel(5, 17, "a", "Meridional ray trace")
    page.panel(96, 17, "b", "Focal intensity")
    page.text(178, 17, "Peak normalized", ha="right", color=MUTED)
    _section(page.axes(17, 24, 70, 31), ol["section"])
    _images(page, psf, array)
    if array:
        sm = array["summary"]
        page.panel(5, 73, "c", "Estimated trap depth (mK)")
        page.panel(96, 73, "d", "Strehl ratio")
        if array.get("strehl_reference") == "zero_opd_vector":
            page.text(178, 73, "Zero-OPD vector reference", ha="right", color=MUTED)
        _matrix(page, 7, array, "u_mk")
        _matrix(page, 98, array, "strehl")
        power = f"{array['power_mw_per_trap']:g} mW per trap"
        if "power_transmitted_min_mw" in sm:
            power = f"{array['power_mw_per_trap']:g} mW in   ·   {sm['power_transmitted_min_mw']:.3f} mW min out"
        elif "power_mw_per_trap_pupil" in array:
            power = f"{array['power_mw_per_trap']:g} mW in   ·   {array['power_mw_per_trap_pupil']:.3f} mW in pupil"
        page.text(5, 121, f"{power}   ·   depth RMS {sm['trap_depth_rms_pct']:.2f}%", color=MUTED)
        span = " × ".join(f"{v:.1f}" for v in array["span_um"])
        page.text(96, 121, f"Array span {span} µm   ·   {array['n_sites']} sites", color=MUTED)
    else:
        page.panel(5, 73, "c", "RMS spot radius")
        page.panel(96, 73, "d", "Wavefront error")
        _field_curve(page.axes(18, 80, 68, 33), ol["fields"], "rms_um", "RMS (µm)", TEAL)
        _field_curve(page.axes(110, 80, 67, 33), ol["fields"], "opd_rms_waves", "RMS (waves)", BLUE)
    page.panel(5, 131, "e", "Chromatic registration")
    _registration(page, ol, registration)
    ax = page.axes(109, 138, 68, 27)
    if array:
        page.panel(96, 131, "f", "Radial field performance")
        ax.axhline(.80, ls="--", lw=.8, color=MUTED)
        for site in array["sites"]:
            value = site["strehl"]
            ax.plot(math.hypot(*site["ideal_um"]), value, "o" if site["converged"] else "x",
                    ms=4, color=TEAL if value >= .80 else RED)
        ax.set(xlabel="Distance from axis (µm)", ylabel="Strehl", ylim=(0, 1.04))
        ax.set_yticks([0, .4, .8, 1])
        txt = (f"{sm['unconverged_sites']} sites require finer sampling" if sm["unconverged_sites"]
               else f"Sites with Strehl ≥ 0.80     {sm['diffraction_limited_pct']:.1f}%")
        scan = array.get("focus_scan")
        if scan and not sm["unconverged_sites"]:
            nominal = next((p for p in scan["planes"] if p["dz_um"] == 0), None)
            if nominal and len(scan["waves_nm"]) <= 3:
                minima = [f"{w:g} nm {min(scores):.3f}" for w, scores in
                          zip(scan["waves_nm"], nominal["strehl"], strict=True)]
                line = "Min S    " + "   ·   ".join(minima)
                if len(line) <= 54:
                    txt = line
        page.text(96, 178, txt, color=MUTED)
    else:
        page.panel(96, 131, "f", "Field distortion")
        _field_curve(ax, ol["fields"], "distortion_pct", "Distortion (%)", TEAL)
    return page.fig


def render(design, ol, stem: Path, *, array=None, registration=None):
    """Stage PDF, PNG and a reloadable JSON snapshot before replacing prior results."""
    import pymupdf as pdf

    snapshot = od.snapshot_design(design)
    for result in (ol, array, (array or {}).get("focus_scan")):
        if result is not None and result.get("source_design") != snapshot:
            raise ValueError("结果与导出处方不一致，请重新计算")
    stem.parent.mkdir(parents=True, exist_ok=True)
    style = {"font.family": "DejaVu Sans", "font.size": 7.4, "pdf.fonttype": 42,
             "text.color": INK, "axes.labelcolor": INK, "axes.edgecolor": MUTED, "axes.linewidth": .6,
             "xtick.color": MUTED, "ytick.color": MUTED, "xtick.labelsize": 6.8, "ytick.labelsize": 6.8}
    with TemporaryDirectory(dir=stem.parent) as temp, rc_context(style):
        files = [Path(temp)/(stem.name+ext) for ext in (".pdf", ".png", ".json")]
        fig = _page(ol, array, registration)
        fig.savefig(files[0], dpi=600, metadata={"Title": str(design.get("name", stem.name))})
        with pdf.open(files[0]) as doc:
            if len(doc) != 1 or abs(doc[0].rect.width * 25.4 / 72 - WIDTH) > .02:
                raise ValueError("报告版面尺寸异常")
            doc[0].get_pixmap(dpi=600).save(files[1])
        # Keep the scalar results and sampling history. The PSF pixels are in the figure.
        def serial(value):
            if isinstance(value, dict):
                return {k: serial(v) for k, v in value.items() if k not in ("image", "section")}
            if isinstance(value, (tuple, list)):
                return [serial(v) for v in value]
            if isinstance(value, (np.floating, float)):
                return float(value) if np.isfinite(value) else None
            return value
        payload = dict(design=snapshot, analysis=serial(ol),
                       array=serial(array), registration=serial(registration))
        files[2].write_text(json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
        return [p.replace(stem.parent/p.name) for p in files]
