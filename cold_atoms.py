"""Rebuild the neutral-atom deliverables independently of Blender and the 3D atlas."""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

import pymupdf as pdf

from compose import compose
from draw import ROOT, bundle, export, layout

BUILD = ROOT / "build"
TARGET = BUILD / "cold_atoms"
BOOK = "冷原子光路图集.pdf"
SINGLE_BOOK = "冷原子单栏图集.pdf"
PLATE = "冷原子光学设计四联图"
DESIGN_BOOK = "光路设计单栏图集.pdf"
DESIGN_TARGET = BUILD / "design_drawings"
MODULE_TARGET = BUILD / "module_drawings"
MODULE_BOOK = "冷原子组合光路图集.pdf"
DESIGN_NAMES = ["01-光镊中继", "02-原子重排", "03-荧光收集", "04-双色聚焦", "05-多片物镜"]
ARCHIVE = "冷原子绘图包.zip"


def _verify_atlas(path, count, width_mm):
    with pdf.open(path) as check:
        if len(check) != count or len(check.get_toc()) != count:
            raise ValueError(f"{path.name} 书签或页数错误")
        for i, page in enumerate(check):
            if page.get_images() or not page.get_text() or abs(page.rect.width * 25.4 / 72 - width_mm) > .02:
                raise ValueError(f"{path.name} 第 {i+1} 页矢量输出校验失败")


def _build_designs(stage):
    folder = stage / "design_drawings"
    folder.mkdir()
    designs = layout({"designPresets": True})
    with pdf.open() as atlas:
        for filename, design in zip(DESIGN_NAMES, designs.values(), strict=True):
            job = layout({"design": design})
            stem = folder / filename
            for suffix, obj in (".json", job), (".optics.json", job["design"]):
                stem.with_suffix(suffix).write_text(
                    json.dumps(obj, indent=2, ensure_ascii=False), encoding="utf-8")
            stem.with_suffix(".zmx").write_text(layout({"exportZmx": design}), encoding="utf-8")
            export(job, stem)
            detailed = layout({"design": design, "options": {"detail": True}})
            detail_stem = folder / (filename + "-参数")
            detail_stem.with_suffix(".json").write_text(
                json.dumps(detailed, indent=2, ensure_ascii=False), encoding="utf-8")
            export(detailed, detail_stem)
            with pdf.open(stem.with_suffix(".pdf")) as doc:
                atlas.insert_pdf(doc)
        atlas.set_toc([[1, name, i] for i, name in enumerate(designs, 1)])
        atlas.set_metadata({"title": "光路设计单栏图集", "subject": "89 mm schematics. Distances and focus separation are not to scale."})
        atlas.save(stage / DESIGN_BOOK, garbage=4, deflate=True)
    _verify_atlas(stage / DESIGN_BOOK, len(designs), 89)
    return sorted(folder.iterdir())


def _build_modules(stage):
    folder = stage / MODULE_TARGET.name
    folder.mkdir()
    recipes = layout({"moduleExamples": True})
    with pdf.open() as atlas:
        for title, modules in recipes.items():
            job = layout({"recipe": {"modules": modules}})
            stem = folder / title
            stem.with_suffix(".json").write_text(json.dumps(job, indent=2, ensure_ascii=False), encoding="utf-8")
            export(job, stem)
            with pdf.open(stem.with_suffix(".pdf")) as doc:
                page = doc[0]
                sizes = [span["size"] for block in page.get_text("dict", flags=0)["blocks"]
                         for line in block.get("lines", []) for span in line["spans"] if span["text"].strip()]
                if not sizes or min(sizes) < 6.195:
                    raise ValueError(f"{title} 的单栏标签未达 6.2 pt")
                atlas.insert_pdf(doc)
        atlas.set_toc([[1, name, i] for i, name in enumerate(recipes, 1)])
        atlas.set_metadata({"title": MODULE_BOOK[:-4], "subject": "Modular neutral-atom schematics, 89 mm. Illustrative site maps."})
        atlas.save(stage / MODULE_BOOK, garbage=4, deflate=True)
    _verify_atlas(stage / MODULE_BOOK, len(recipes), 89)
    return sorted(folder.iterdir())


# Focus sweep grid around nominal image plane (um).
FOCUS_UM = sorted({round(i * 0.2, 3) for i in range(-6, 7)})


def _focus_series(design, array, offsets=FOCUS_UM, *, workers=1):
    """Compare the published array at fixed input field angles across colours."""
    import optics_neutral_atom as na

    return na.scan_array_focus(
        design,
        array,
        offsets,
        waves_nm=[array["wave_nm"], 780.0, 795.0],
        workers=workers,
    )


def _build_report(stage, *, focus_workers):
    import optics_design as od
    import optics_neutral_atom as na
    import optics_optiland as oo
    from optics_report import render

    design = json.loads((ROOT / "examples/open_objective_na047.optics.json").read_text())
    res = oo.analyze_optiland(design, vectorial=True, psf_images=True, psf_rays=64)
    arr = na.evaluate_tweezer_array(design, span_um=300, edge_image=True)
    reg = na.evaluate_multiwavelength_registration(design, max_field_deg=abs(arr["sites"][0]["field_deg"][1]))
    if arr["summary"]["unconverged_sites"] or not res["psf"]["converged"]:
        raise ValueError("示例 PSF 未收敛，停止发布")
    arr["focus_scan"] = _focus_series(design, arr, workers=focus_workers)
    base_files = list(render(design, res, stage / "冷原子阵列性能六联图", array=arr, registration=reg))
    base_files.append(od.write_zmx(design, stage / "open_objective_na047.zmx", include_project=False))
    return base_files


def build(*, with_report=False, focus_workers=1):
    TARGET.mkdir(parents=True, exist_ok=True)
    presets = layout({"atoms": True})
    with TemporaryDirectory(dir=BUILD) as temp, pdf.open() as atlas, pdf.open() as single:
        stage = Path(temp)
        reports = _build_report(stage, focus_workers=focus_workers) if with_report else []
        snapshot = json.loads((stage / "冷原子阵列性能六联图.json").read_bytes()) if with_report else None
        bundle(target=stage / "光路绘图.html", report=snapshot)
        design_files = _build_designs(stage)
        module_files = _build_modules(stage)
        spec = json.loads((ROOT / "examples/design_figure.json").read_text(encoding="utf-8"))
        plate_files = list(compose(spec, stage / PLATE))
        single_stage = stage / "single"
        single_stage.mkdir()
        files = []
        for title, (wave, source, defaults) in presets.items():
            options = dict(wave=wave, width=180, dpi=600, labels=True, arrows=True,
                           projection=False, maps=True, fan=True, channel="")
            options.update(defaults)
            job = dict(preset=title, source=source, options=options)
            stem = stage / title
            stem.with_suffix(".json").write_text(
                json.dumps(job, ensure_ascii=False, indent=2), encoding="utf-8")
            export(job, stem)
            files.extend(stem.with_suffix(suffix) for suffix in (".json", ".svg", ".pdf", ".png"))
            with pdf.open(stem.with_suffix(".pdf")) as doc:
                atlas.insert_pdf(doc)
            single_job = dict(preset=title, source=source, options={**options, "width": 89})
            single_stem = single_stage / title
            export(single_job, single_stem)
            with pdf.open(single_stem.with_suffix(".pdf")) as doc:
                single.insert_pdf(doc)
        toc = [[1, name, i] for i, name in enumerate(presets, 1)]
        atlas.set_toc(toc)
        atlas.set_metadata({"title": "冷原子光路图集", "subject": "Rb-87 neutral-atom schematics (180 mm). Illustrative site maps."})
        atlas.save(stage / BOOK, garbage=4, deflate=True)
        _verify_atlas(stage / BOOK, len(presets), 180)
        single.set_toc(toc)
        single.set_metadata({"title": "冷原子单栏图集", "subject": "Rb-87 neutral-atom schematics (89 mm single column). Illustrative site maps."})
        single.save(stage / SINGLE_BOOK, garbage=4, deflate=True)
        _verify_atlas(stage / SINGLE_BOOK, len(presets), 89)
        with pdf.open(stage / BOOK) as check:
            page = check[0]
            z = 1240 / page.rect.width
            page.get_pixmap(matrix=pdf.Matrix(z, z)).save(stage / "冷原子光路预览.png")
        with ZipFile(stage / ARCHIVE, "w", compression=ZIP_DEFLATED) as archive:
            for path in (stage / "光路绘图.html", stage / BOOK, stage / SINGLE_BOOK, stage / DESIGN_BOOK, stage / MODULE_BOOK, ROOT / "LICENSE"):
                archive.write(path, path.name)
            for path in plate_files + reports:
                archive.write(path, path.name)
            for path in design_files + module_files:
                archive.write(path, path.relative_to(stage))
            sources = ["LICENSE", "README.md", "README_zh.md", "CITATION.cff", "docs/VERIFICATION.md", "examples/design_figure.json", "examples/compare_focus.cjs", "diagrams.py", "figure_layout.py",
                       "optics_project.py", "cold_atoms.py", "draw.py", "compose.py", "workbench_server.py", "optics_glass.py", "optics_zmx.py", "optics_design.py",
                       "optics_aberration.py", "optics_tolerance.py", "requirements.txt",
                       "editor/index.html", "editor/design.css", "editor/figure_composer.js", "editor/app.js", "editor/atoms.js", "editor/optics.js", "editor/modules.js",
                       "editor/catalog.js", "editor/glass.js", "editor/zmx.js", "editor/trap.js", "editor/tolerance.js", "editor/design.js", "editor/analysis.js", "editor/analysis_ui.js",
                       "editor/merit.js", "editor/merit_ui.js", "editor/design_ui.js", "editor/i18n.js",
                       "tests/conftest.py", "tests/test_editor.js", "tests/test_design.js", "tests/test_analysis.js", "tests/test_modules.js", "tests/test_draw.py",
                       "tests/test_design.py", "tests/test_compose.py", "tests/test_cross_lang_contract.py", "tests/editor_e2e.cjs",
                       "tests/test_server.py", "tests/array_report_e2e.cjs"]
            sources += ["Makefile", "pyproject.toml", "editor/catalog.json",
                        "examples/open_objective_na047.optics.json",
                        "examples/zemax_blackbox_objective_template.json",
                        "optics_report.py", "optics_trap.py", "optics_optiland.py", "optics_neutral_atom.py", "zemax_reference.py",
                        "tests/test_neutral_atom.py", "tests/test_optiland.py", "tests/test_benchmark_zemax.py",
                        "tests/test_report.py", "tests/test_wavefront_reference.py", "tests/test_reliability.py", "benchmarks/zemax/run_benchmark.py", "benchmarks/zemax/README.md",
                        "benchmarks/zemax/export_zemax_reference.ZPL"]
            for name in sources:
                archive.write(ROOT / name, name)
            for path in files:
                archive.write(path, f"{path.suffix[1:].upper()}/{path.name}")
        DESIGN_TARGET.mkdir(exist_ok=True)
        MODULE_TARGET.mkdir(exist_ok=True)
        for path in design_files + module_files:
            path.replace(BUILD / path.relative_to(stage))
        for path in files:
            path.replace(TARGET / path.name)
        for name in ["光路绘图.html", BOOK, SINGLE_BOOK, DESIGN_BOOK, MODULE_BOOK, *(path.name for path in plate_files + reports), ARCHIVE, "冷原子光路预览.png"]:
            (stage / name).replace(BUILD / name)
            print(BUILD / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--with-report", action="store_true", help="加入 Optiland 多片物镜阵列性能六联图")
    parser.add_argument("--focus-workers", type=int, default=0, help="发布扫描进程数上限（0 自动，1 串行）")
    args = parser.parse_args()
    if args.focus_workers < 0:
        parser.error("--focus-workers 须为非负整数")
    build(with_report=args.with_report, focus_workers=args.focus_workers)
