"""Shared settings for Blender's Python and the system Python entry points."""
import os
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent


@dataclass(frozen=True)
class Figure:
    script: str
    stem: str
    style: str = "paper"
    dpi: int = 400
    font_pt: float | None = None
    width_mm: float = 180.0
    textures: tuple[str, ...] = ()

    @property
    def source(self):
        return ROOT / self.script

    @property
    def original_dir(self):
        directory = self.source.parent
        return directory / self.style if self.stem in ("slm_4f", "aom_4f_switch") else directory


FIGURES = {
    "mzi-paper": Figure("paper/build.py", "MZI"),
    "mzi-bench": Figure("mzi.py", "MZI", style="bench", dpi=360, font_pt=8.6),
}
for key, stem, textures in (
    ("aom", "aom_4f_switch", ()),
    ("slm", "slm_4f", ("slm_vortex_l1.png", "cmos_lg01_633.png")),
):
    for style in ("paper", "slide"):
        FIGURES[f"{key}-{style}"] = Figure(
            f"examples/{stem}/build.py", stem, style, textures=textures,
            width_mm=338.67 if style == "slide" else 180.0,
        )
for key, stem, options in (
    ("case1", "case1_spdc_shadow", dict(font_pt=8.2)),
    ("case2", "case2_atomchip_chamber", dict(dpi=360)),
    ("case3", "case3_odt_slm", dict(font_pt=8.2, width_mm=92.0,
                                    textures=("slm_phase_odt.png", "pc_screen_odt.png"))),
):
    FIGURES[key] = Figure(f"examples/benchmarks/{stem}/build.py", stem, **options)


def use_scripts(*modules):
    """Resolve the shared renderer once, with a portable override."""
    default = Path.home() / ".agents/skills/blender-optics-diagram/scripts"
    path = Path(os.getenv("OPTICS_SCRIPTS", default)).expanduser().resolve()
    for name in modules:
        if not (path / f"{name}.py").is_file():
            raise FileNotFoundError(f"缺少 {path / (name + '.py')}，请将 OPTICS_SCRIPTS 指向光路工具的 scripts 目录")
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
    return path


def example_style():
    style = os.getenv("STYLE", "paper")
    if style not in ("paper", "slide"):
        raise ValueError("STYLE 只支持 paper 或 slide")
    return style


def output_dir(key):
    """Keep unscaled legacy commands compatible. Never mix previews with originals."""
    if "OPTICS_OUTPUT" in os.environ:
        return Path(os.environ["OPTICS_OUTPUT"]).resolve()
    if int(os.getenv("SIZE", "100")) != 100 or "SAMPLES" in os.environ:
        return ROOT / "build" / "preview" / key
    return FIGURES[key].original_dir
