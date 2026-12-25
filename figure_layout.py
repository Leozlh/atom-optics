"""Vector layout refinements applied to projected anchors, never to the base render."""
from copy import deepcopy
from math import hypot

import numpy as np
from PIL import Image


def visible_projections(rays, base):
    """Keep floor lines on the white floor and off lenses, mounts and mirrors."""
    with Image.open(base) as image:
        w, h = image.size
        floor = np.asarray(image.convert("L")) >= 248
    for ray in rays:
        x, y = ray["x0"], ray["y0"]
        dx, dy = ray["x1"] - x, ray["y1"] - y
        length = hypot(dx * w, dy * h)
        t = np.linspace(0, 1, int(length) + 2)
        ix = np.clip(((x + t * dx) * w).astype(int), 0, w - 1)
        iy = np.clip(((y + t * dy) * h).astype(int), 0, h - 1)
        edges = np.flatnonzero(np.diff(np.r_[False, floor[iy, ix], False]))
        for start, stop in edges.reshape(-1, 2):
            if stop - start < 0.008 * w:
                continue
            a, b = t[start + 1], t[stop - 2]
            yield dict(ray, x0=x + a * dx, y0=y + a * dy, x1=x + b * dx, y1=y + b * dy)


def chamber_legend(meta, sem):
    """Use the empty inset for a beam key unless an actual micrograph is supplied."""
    slot = next((l for l in meta["labels"] if l["text"] == "External SEM inset slot"), None)
    if slot is None:
        if sem:
            raise ValueError("缺少 SEM 插图锚点")
        return
    meta["labels"].remove(slot)
    x, y = slot["x"], slot["y"] + 0.007
    if sem:
        meta.setdefault("insets", []).append({
            "path": str(sem.resolve()), "border": False, "bg_rgb": [1, 1, 1],
            "rect_norm": [x - 0.082, y - 0.065, x + 0.082, y + 0.065],
        })
        return
    for i, (text, color) in enumerate((
        ("Optical tweezers", [0.92, 0.28, 0.14]),
        ("Fluorescence", [0.86, 0.32, 0.46]),
        ("Device coupling", [0.74, 0.11, 0.15]),
    )):
        row = y + (i - 1) * 0.036
        meta.setdefault("dashed_polylines", []).append({
            "points": [[x - 0.069, row], [x - 0.040, row]],
            "width": 2.4, "dash": "[] 0", "color_rgb": color, "opacity": 1,
        })
        meta["labels"].append(dict(text=text, x=x - 0.031, y=row + 0.006,
                                   fontsize_scale=0.78, align="left"))


def prepare(key, original, base, sem=None):
    meta = deepcopy(original)
    labels = {lb["text"]: lb for lb in meta["labels"]}
    if meta["style"] == "paper" and meta.get("floor_rays"):
        meta["floor_rays"] = list(visible_projections(meta["floor_rays"], base))
    if meta["style"] == "slide":
        # Start extension lines beyond the bases of the upright posts.
        for ruler in meta["rulers"]:
            for side in ("p", "q"):
                for axis in ("x", "y"):
                    anchor = side + "s" + axis
                    ruler[anchor] += 0.52 * (ruler[side + axis] - ruler[anchor])
    if key.startswith("mzi-"):
        meta["label_halo"] = False
        meta["note_text"] = "Mach–Zehnder interferometer · Schematic only. Phase and intensity are not simulated."
        if key == "mzi-bench":
            labels["BS2"]["offset_px"] = [-125, -300]
            labels["M2"]["offset_px"] = [-20, -124]
            labels["PD1"]["offset_px"] = [75, -98]
        else:
            labels["BS1"]["offset_px"] = [-60, 120]
        # The exported arrow vector spans half a scene unit in the orthographic view.
        # Input, four arms, then outputs (the paper figure also has two focal arrows).
        exits = (5, 7) if key == "mzi-paper" else (5, 6)
        for i in (0, *exits):
            arrow = meta["arrows"][i]
            delta = -0.72 if i == 0 else (0.54 if key == "mzi-paper" else 0.32)
            arrow["x"] += delta * arrow["dx"] / meta["res_x"]
            arrow["y"] += delta * arrow["dy"] / meta["res_y"]
            arrow["scale"] = 0.80
    elif key.startswith("slm-"):
        labels["+1st order"]["offset_px"] = [34, -22]
        labels["0th order"]["offset_px"] = [-5, -15]
        labels["Beam dump"]["offset_px"] = [180, 110]
        # Move the incident arrow off the wave plate.
        arrow = meta["arrows"][0]
        arrow["x"] -= 1.58 * arrow["dx"] / meta["res_x"]
        arrow["y"] -= 1.58 * arrow["dy"] / meta["res_y"]
        arrow["scale"] = 0.60
    elif key == "case1":
        labels["Self-learning shadow tomography"].update(fontsize_scale=0.82, offset_px=[-37, -37])
        labels["Metasurface"]["offset_px"] = [78, 50]
        labels["Tube lens"]["offset_px"] = [-225, 6]
        meta["note_text"] = "Adapted from An et al., Nat. Commun. 15, 3944 (2024), Fig. 2a · CC BY 4.0 · doi.org/10.1038/s41467-024-48213-4"
    elif key == "case2":
        chamber_legend(meta, sem)
        meta["note_text"] = "Adapted from Menon et al., Nat. Commun. 15, 6156 (2024), Fig. 1a · CC BY 4.0 · doi.org/10.1038/s41467-024-50355-4"
    elif key == "case3":
        labels["BS1"]["offset_px"] = [-42, 25]
        labels["532 nm"]["offset_px"] = [-18, -29]
        next(lb for lb in meta["labels"] if lb["text"] == "DPSS laser")["offset_px"] = [-18, -26]
        # Earlier exports have no sample point. Interpolate between the two
        # objective labels in the orthographic projection of the XZ plane.
        location = meta.get("custom_points", {}).get("sample")
        if not location:
            cl, ol = labels["CL"], labels["OL"]
            x = cl["x"] - (cl["x"] - labels["L2"]["x"]) * 1.12 / 3.42
            y = cl["y"] + (ol["y"] - cl["y"]) * (3.44 - 1.48) / (3.44 + 0.38)
            location = (x, y)
        x, y = location
        meta["labels"].append(dict(text="Sample cell", x=x - 0.13, y=y + 0.007,
                                   fontsize_scale=0.89, align="right"))
        meta["dashed_polylines"].append({
            "points": [[x - 0.117, y], [x - 0.052, y]], "dash": "[] 0",
            "color_rgb": [0.24, 0.32, 0.40], "width": 0.55,
        })
        meta["note_text"] = "Adapted from Lee et al. (2021), Fig. 1a · CC BY 4.0 · doi.org/10.1038/s41377-021-00535-4"
    return meta
