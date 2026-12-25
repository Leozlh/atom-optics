"""Batch-export the offline editor's vector scene with Node.js and PyMuPDF."""
import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
EDITOR = ROOT / "editor"
OUT = ROOT / "build" / "direct"
JOURNALS = {
    "nature-1col": 89.0,
    "nature-1.5col": 120.0,
    "nature-2col": 183.0,
    "prl-1col": 86.0,
    "prl-2col": 178.0,
    "optica-1col": 84.0,
    "optica-2col": 173.0,
}


def bundle(*, target=None, report=None):
    """Package the editor into one offline HTML file with no library or server."""
    page = (EDITOR / "index.html").read_text(encoding="utf-8")
    css = (EDITOR / "design.css").read_text(encoding="utf-8")
    page = page.replace('<link rel="stylesheet" href="design.css">', f"<style>\n{css}\n</style>")
    for script in ("atoms.js", "optics.js", "modules.js", "figure_composer.js", "app.js", "catalog.js", "glass.js", "zmx.js", "trap.js", "tolerance.js", "design.js", "analysis.js", "analysis_ui.js", "merit.js", "merit_ui.js", "design_ui.js", "i18n.js"):
        code = (EDITOR / script).read_text(encoding="utf-8")
        page = page.replace(f'<script src="{script}"></script>', f"<script>\n{code}\n</script>")
    if report is not None:
        # An inert JSON block, never interpolated into executable JavaScript.
        data = json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":")).replace("<", r"\u003c")
        page = page.replace("<!-- ARRAY_EXAMPLE -->", f'<script type="application/json" id="dArrayExample">{data}</script>')
    target = target or ROOT / "build" / "光路绘图.html"
    target.parent.mkdir(exist_ok=True)
    target.write_text(page, encoding="utf-8")
    print(target)


def layout(job):
    node = shutil.which("node")
    if not node:
        raise RuntimeError("命令行绘图需要 Node.js 18+。离线编辑器可直接用浏览器打开。")
    script = """
const optics = require("./optics.js");
const job = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
try {
    if(job.moduleExamples || (job.recipe && !Object.hasOwn(job,"source"))) {
        const M=require("./modules.js");
        console.log(JSON.stringify(job.moduleExamples ? M.examples : M.generate(job.recipe,job.options)));
    }
    else if(job.designPresets || job.exportZmx || (!job.source && (job.design || job.zmx))) {
        const D=require("./design.js");
        if (job.designPresets) console.log(JSON.stringify(D.PRESETS));
        else if (job.exportZmx) console.log(JSON.stringify(D.toZmx(job.exportZmx)));
        else console.log(JSON.stringify(D.toDrawing(job.design || D.fromZmx(job.zmx), job.options)));
    }
    else if(job.atoms) console.log(JSON.stringify(optics.atoms.examples));
    else if(job.examples) console.log(JSON.stringify(optics.examples));
    else console.log(JSON.stringify(optics.render(job.source,job.options)));
} catch (err) {console.error(err.message);process.exitCode=1}
"""
    proc = subprocess.run([node, "-e", script], cwd=EDITOR, input=json.dumps(job),
                          capture_output=True, encoding="utf-8")
    if proc.returncode:
        raise ValueError(proc.stderr.strip())
    return json.loads(proc.stdout)


def read_job(path, *, detail=False, overrides=None):
    """Read saved drawing text first. Its design snapshot only records provenance."""
    raw = Path(path).read_bytes()
    content = raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
    suffix = Path(path).suffix.lower()
    job = json.loads(content) if suffix == ".json" else {"source": content}
    if isinstance(job, dict) and "recipe" in job and "source" not in job:
        job = layout({"recipe": job["recipe"], "options": {**job.get("options", {}), **(overrides or {})}})
    if isinstance(job, dict) and "analysis" in job and "design" in job and "source" not in job:
        job = job["design"]
    if suffix == ".zmx" or (isinstance(job, dict) and "components" in job and "source" not in job):
        design_input = {"zmx": content} if suffix == ".zmx" else {"design": job}
        job = layout({**design_input, "options": {"detail": detail}})
        for line in job["source"].splitlines():
            if line.startswith("# 提示 "):
                print(line[2:], file=sys.stderr)
    if not isinstance(job, dict) or not isinstance(job.get("source"), str):
        raise ValueError("文件中没有有效的光路描述")
    return job


def export(job, stem):
    """Convert the same vector paths and add real text in an embedded font."""
    try:
        dpi = int(job["options"].get("dpi", 600))
    except (ValueError, TypeError, OverflowError) as exc:
        raise ValueError("DPI 应为 72 到 1200 之间的整数") from exc
    scene = layout({"source": job["source"], "options": job["options"]})
    write_scene(scene, stem, dpi)


def write_scene(scene, stem, dpi):
    import pymupdf as pdf

    for warning in scene["warnings"]:
        print("提示", warning, file=sys.stderr)
    if not 72 <= dpi <= 1200 or scene["width"] * scene["height"] * (dpi / 25.4) ** 2 > 40_000_000:
        raise ValueError("请降低 DPI，当前设置超出导出尺寸范围")
    # MuPDF's SVG reader can substitute a non-Unicode font. Reuse the renderer’s
    # original text anchors and draw all labels once at the final page scale.
    geometry = re.sub(r"<text\b[^>]*>.*?</text>", "", scene["svg"])
    with pdf.open(stream=geometry.encode(), filetype="svg") as svg:
        data = svg.convert_to_pdf()
    with pdf.open(stream=data, filetype="pdf") as doc:
        page = doc[0]
        left, top, w, h = scene["view"]
        scale = min(page.rect.width / w, page.rect.height / h)
        text = "".join(t["text"] for t in scene["texts"])
        font = pdf.Font("china-s" if re.search(r"[\u3400-\u9fff]", text) else "helv")
        if scene["texts"]:
            page.insert_font(fontname="Label", fontbuffer=font.buffer)
        for label in scene["texts"]:
            runs = label.get("runs") or [{"text": label["text"], "scale": 1, "dy": 0}]
            fs = label["size"] * scale
            lengths = [font.text_length(r["text"], fontsize=fs*r["scale"]) for r in runs]
            x = (label["x"] - left) * scale - (0 if label.get("left") else sum(lengths) / 2)
            y = (label["y"] - top) * scale
            color = tuple(bytes.fromhex(label["color"][1:]))
            for run, length in zip(runs, lengths):
                page.insert_text((x, y + fs*run["dy"]), run["text"], fontname="Label",
                                 fontsize=fs*run["scale"], color=tuple(c / 255 for c in color))
                x += length
        if scene["texts"]:
            doc.subset_fonts()
        doc.set_metadata({"title": stem.name})
        stem.parent.mkdir(parents=True, exist_ok=True)
        # Render from the saved PDF, so a font or rasterization failure leaves
        # the previously exported diagram in place.
        with TemporaryDirectory(dir=stem.parent) as staging:
            svg_path, pdf_path, png_path = [Path(staging) / (stem.name + ext)
                                            for ext in (".svg", ".pdf", ".png")]
            svg_path.write_text(scene["svg"], encoding="utf-8")
            doc.save(pdf_path, garbage=4, deflate=True)
            with pdf.open(pdf_path) as saved:
                proof = saved[0]
                if proof.get_images() or abs(proof.rect.width * 25.4 / 72 - scene["width"]) > .02:
                    raise ValueError("PDF 格式或成图宽度错误")
                missing = set(text) - set(proof.get_text())
                if any(not c.isspace() for c in missing):
                    raise ValueError("PDF 字体缺少部分字符，请使用编辑器导出 SVG 或调整标签")
                proof.get_pixmap(dpi=dpi).save(png_path)
            for output in (svg_path, pdf_path, png_path):
                output.replace(stem.parent / output.name)
    print(f"{stem}  SVG / PDF / PNG")


def main():
    parser = argparse.ArgumentParser(description="从光路描述直接导出矢量图与 PNG")
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("file", nargs="?", type=Path, help="绘图 JSON、设计 .optics.json、.zmx 或纯文本光路")
    choice.add_argument("--path", help="直接输入一条光路，如 'Laser > L1 > PD'")
    choice.add_argument("--modules", nargs="+", help="选择 trap move raman rydberg read，可用空格或逗号分隔")
    parser.add_argument("--layout", choices=("auto", "folded", "linear"), help="组合光路的布置偏好")
    parser.add_argument("--trap-nm", type=int, choices=(813, 830, 852, 1064), help="静态与移动光镊使用同一波长")
    parser.add_argument("--no-sites", action="store_true", help="隐藏位点图")
    choice.add_argument("--examples", action="store_true", help="生成全部示例")
    choice.add_argument("--bundle", action="store_true", help="打包单文件离线编辑器")
    parser.add_argument("--wave", type=float, help="波长 nm")
    parser.add_argument("--journal", choices=tuple(JOURNALS), help="期刊栏宽预设，如 nature-1col、prl-2col")
    parser.add_argument("--width", type=float, help="纸面宽度 50 至 400 mm")
    parser.add_argument("--dpi", type=int, help="PNG 分辨率")
    parser.add_argument("--detail", action="store_true", help="从设计处方出图时加注型号与焦距")
    view = parser.add_mutually_exclusive_group()
    view.add_argument("--top", action="store_true", default=None, help="俯视图")
    view.add_argument("--oblique", action="store_false", dest="top", default=None, help="斜视图")
    args = parser.parse_args()
    if not args.modules and (args.trap_nm is not None or args.layout):
        parser.error("--trap-nm 和 --layout 仅用于 --modules")
    if args.modules and args.wave is not None:
        parser.error("组合光路可用 --trap-nm 指定光镊波长")
    overrides = {}
    if args.journal is not None:
        overrides["width"] = JOURNALS[args.journal]
    for key in ("wave", "width", "dpi", "top"):
        if getattr(args, key) is not None:
            overrides[key] = getattr(args, key)
    if args.no_sites:
        overrides["maps"] = False
    if args.bundle:
        bundle()
        return
    if args.modules:
        modules = [name.strip() for token in args.modules for name in token.split(",")]
        recipe = dict(modules=modules, layout=args.layout or "auto", trapNm=args.trap_nm or 852)
        job = layout({"recipe": recipe, "options": overrides})
        jobs = {job["fileStem"]: job}
    elif args.examples:
        jobs = {}
        for title, (wave, source, *defaults) in layout({"examples": True}).items():
            settings = defaults[0] if defaults else {}
            jobs[title] = {"source": source, "options": {"wave": wave, **settings}}
    elif args.file:
        jobs = {args.file.stem: read_job(args.file, detail=args.detail, overrides=overrides)}
    else:
        jobs = {"光路": {"source": args.path}}
    for name, job in jobs.items():
        if not isinstance(job, dict) or not isinstance(job.get("source"), str):
            parser.error("文件中没有有效的光路描述")
        settings = job.setdefault("options", {})
        if not isinstance(settings, dict):
            parser.error("options 应为绘图参数对象")
        settings.update(overrides)
        export(job, OUT / name)
        if args.modules:
            (OUT / (name + ".json")).write_text(json.dumps(job, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, ImportError) as exc:
        sys.exit(str(exc))
