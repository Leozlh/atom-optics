"""Build, re-label or check the optical figures. See README.md for commands."""
import argparse
import ctypes
import json
import os
import shutil
import struct
import subprocess
import sys
import zlib
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf as pdf
from PIL import Image

from figure_layout import prepare
from optics_project import FIGURES, ROOT, output_dir, use_scripts


def has_metal():
    """Return True if macOS Metal device is available (or on non-macOS hosts)."""
    if sys.platform != "darwin":
        return True
    metal = ctypes.CDLL("/System/Library/Frameworks/Metal.framework/Metal")
    device = metal.MTLCreateSystemDefaultDevice
    device.argtypes = []
    device.restype = ctypes.c_void_p
    return bool(device())


def find_blender():
    candidates = ["blender", "~/Applications/Blender.app/Contents/MacOS/Blender",
                  "/Applications/Blender.app/Contents/MacOS/Blender"]
    if os.getenv("BLENDER"):
        candidates = [os.environ["BLENDER"]]
    for name in candidates:
        exe = shutil.which(os.path.expanduser(name))
        if exe:
            return exe
    raise FileNotFoundError("找不到 Blender，请设置 BLENDER 为可执行文件路径")


def blender_command(device="auto"):
    # Some macOS background/sandboxed sessions have no Metal device. Blender 4.5
    # may crash during initialization in this situation unless run natively.
    if sys.platform == "darwin" and not has_metal():
        raise RuntimeError("当前会话没有可用的 Metal 设备，未启动 Blender。请在原生本机终端运行，或用 python3 diagrams.py label 处理已有底图。")
    return find_blender()


def doctor():
    """Print an environment report for Blender 4.5, Metal GPU, and shared optics scripts."""
    ok = True
    print(f"Platform: {sys.platform}")
    metal_ok = has_metal()
    print(f"Metal GPU: {'OK' if metal_ok else 'UNAVAILABLE (sandboxed/headless session)'}")
    if sys.platform == "darwin" and not metal_ok:
        ok = False
    try:
        exe = find_blender()
        out = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=10)
        ver = (out.stdout.splitlines() or ["unknown"])[0]
        print(f"Blender: {exe} ({ver})")
    except Exception as exc:
        print(f"Blender: MISSING ({exc})")
        ok = False
    try:
        scripts = use_scripts("optics_core", "annotate_pdf")
        print(f"Optics scripts: {scripts}")
    except Exception as exc:
        print(f"Optics scripts: MISSING ({exc})")
        ok = False
    missing_assets = [k for k, f in FIGURES.items() if not (f.original_dir / f"{f.stem}.anchors.json").is_file()]
    print(f"3D figures ready: {len(FIGURES) - len(missing_assets)}/{len(FIGURES)}")
    return ok


def textures(figure, directory=None):
    if not figure.textures:
        return
    target = directory or figure.source.parent / "textures"
    first, second = [target / name for name in figure.textures]
    if not (first.is_file() and second.is_file()):
        use_scripts("generate_patterns")
        if figure.stem == "slm_4f":
            from generate_patterns import generate_lg_donut_spot, generate_slm_vortex_grating

            if not first.exists():
                generate_slm_vortex_grating(first, charge=1, grating_angle_deg=18)
            if not second.exists():
                generate_lg_donut_spot(second, charge=1, bg_rgb=(0.04, 0.05, 0.08))
        else:
            from examples.benchmarks.case3_odt_slm.gen_textures import generate

            generate(target)
    for path in (first, second):
        with Image.open(path) as image:
            image.verify()


def render(key, directory, preview, device="auto"):
    exe = blender_command()
    scripts = use_scripts("optics_core", "annotate_pdf")
    figure = FIGURES[key]
    textures(figure)
    env = dict(os.environ, OPTICS_SCRIPTS=str(scripts), OPTICS_OUTPUT=str(directory),
               STYLE=figure.style, SIZE="45" if preview else "100")
    if device != "auto":
        env["CYCLES_DEVICE"] = device.upper()
    if preview:
        env["SAMPLES"] = "6"
    else:
        env.pop("SAMPLES", None)
    subprocess.run([exe, "-b", "--factory-startup", "--python-exit-code", "1",
                    "-P", str(figure.source)], env=env, cwd=ROOT, check=True)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def inputs(key, source, preview=False, sem=None):
    fig = FIGURES[key]
    anchor = source / f"{fig.stem}.anchors.json"
    meta = json.loads(anchor.read_text(encoding="utf-8"))
    require(meta["style"] == fig.style and abs(meta["width_mm"] - fig.width_mm) < 0.02,
            f"{anchor} 的样式或物理宽度与目标不一致")
    require(meta["base_png"] == fig.stem + ".png", f"{anchor} 的底图文件名不匹配")
    base = source / meta["base_png"]
    expected = (meta["res_x"], meta["res_y"])
    with Image.open(base) as image:
        if preview:
            # Blender truncates each scaled side independently. Legacy SIZE can vary.
            scale = round(100 * image.width / expected[0])
            require(1 <= scale <= 100, "预览图尺寸超出范围")
            expected = tuple(side * scale // 100 for side in expected)
        require(image.size == expected, f"底图尺寸 {image.size} 与预期 {expected} 不符，请检查是否混用了预览图")
        image.verify()
    meta = prepare(key, meta, base, sem)
    # The temporary JSON lives outside the source folder. Resolve every relative asset first.
    meta["base_png"] = str(base.resolve())
    for field, attr in [("icons", "screen_path"), ("insets", "path")]:
        for item in meta.get(field, []):
            if attr in item:
                path = (source / item[attr]).resolve()
                with Image.open(path) as image:
                    image.verify()
                item[attr] = str(path)
    custom = meta.get("custom_points", {})
    for item in meta["labels"] + meta["arrows"]:
        require(0 <= item["x"] <= 1 and 0 <= item["y"] <= 1, f"锚点越界 {item}")
    points = [pt for line in meta.get("dashed_polylines", []) for pt in line["points"]]
    points.extend(wire[k] for wire in meta.get("beziers", []) for k in ("p0", "c1", "c2", "p3"))
    points.extend(icon["pos"] for icon in meta.get("icons", []) if "pos" in icon)
    for point in points:
        if isinstance(point, str):
            require(point in custom, f"缺少投影点 {point}")
    return meta


def check_outputs(meta, pdf_path, png_path, dpi, preview=False):
    """Verify size, embedded raster, text and physical PNG resolution."""
    with pdf.open(pdf_path) as doc:
        require(len(doc) == 1, "单图 PDF 应为一页")
        page = doc[0]
        width = page.rect.width * 25.4 / 72
        require(abs(width - meta["width_mm"]) < 0.02, "PDF 物理宽度错误")
        require(abs(page.rect.height / page.rect.width - meta["res_y"] / meta["res_x"]) < 1e-5,
                "PDF 纵横比错误")
        fonts = page.get_fonts()
        require(len(fonts) == 1 and doc.extract_font(fonts[0][0])[3], "PDF 字体未嵌入或存在重复字体")
        blocks = page.get_text("dict", flags=0)["blocks"]
        spans = [s for b in blocks for line in b["lines"] for s in line["spans"]]
        texts = Counter(s["text"].strip() for s in spans)
        expected = Counter(lb[k] for lb in meta["labels"] for k in ("text", "subtext") if lb.get(k))
        expected.update(r["text"] for r in meta.get("rulers", []))
        for item in meta.get("icons", []) + meta.get("beziers", []):
            expected.update(item.get("label", "").splitlines())
        if meta.get("note_text"):
            expected[meta["note_text"]] += 1
        require(not (expected - texts), f"PDF 文字缺失或被截断 {list(expected - texts)}")
        for span in spans:
            require(page.rect.contains(pdf.Rect(span["bbox"])), f"PDF 文字越界 {span['text']}")
        images = page.get_images()
        extras = len(meta.get("insets", [])) + sum("screen_path" in i for i in meta.get("icons", []))
        require(len(images) == 1 + extras, "PDF 底图、插图或屏幕纹理数量错误")
        with Image.open(meta["base_png"]) as base:
            require(pdf.Pixmap(doc, images[0][0]).samples == base.convert("RGB").tobytes(),
                    "PDF 内嵌图像与底图不匹配")
            effective = round(base.width * 25.4 / width)
        require(preview or meta["style"] == "slide" or effective >= 300, "底图不足 300 dpi")
        zoom = min(dpi / 72, 3600 / page.rect.width)
        target = page.get_pixmap(matrix=pdf.Matrix(zoom, zoom), alpha=False)
        with Image.open(png_path) as image:
            require(image.size == (target.width, target.height), "PNG 宽高与 PDF 输出设置不符")
            require(image.convert("RGB").tobytes() == target.samples, "PNG 内容与 PDF 不一致")
            actual = image.info.get("dpi", (0, 0))
            require(all(abs(d - round(72 * zoom)) < 0.1 for d in actual), "PNG 打印分辨率不匹配")
            if meta["style"] == "paper":
                w, h = image.size
                for rect in [(0, 0, w, 1), (0, h - 1, w, h), (0, 0, 1, h), (w - 1, 0, w, h)]:
                    require(min(lo for lo, hi in image.crop(rect).getextrema()) >= 243, "白底图有内容触边")
        return f"{width:.1f} mm | 底图 {effective} dpi | PNG {target.width}×{target.height} @ {round(72*zoom)} dpi"


def set_png_dpi(path, dpi):
    """Replace the pHYs chunk without decoding or re-compressing any pixels."""
    data = path.read_bytes()
    ppm = round(dpi / 0.0254)
    chunk = b"pHYs" + struct.pack(">IIB", ppm, ppm, 1)
    replacement = struct.pack(">I", 9) + chunk + struct.pack(">I", zlib.crc32(chunk))
    pos = 8
    while pos + 12 <= len(data):
        length, kind = struct.unpack_from(">I4s", data, pos)
        if kind in (b"pHYs", b"IDAT"):
            end = pos + length + 12 if kind == b"pHYs" else pos
            path.write_bytes(data[:pos] + replacement + data[end:])
            return
        pos += length + 12
    raise ValueError(f"PNG 数据不完整 {path}")


def label(key, source, dest, preview=False, sem=None):
    use_scripts("annotate_pdf")
    from annotate_pdf import annotate_from_anchors

    fig = FIGURES[key]
    meta = inputs(key, source, preview, sem)
    dest.mkdir(parents=True, exist_ok=True)
    # Render both outputs into a private directory. A failed check leaves the old pair intact.
    with TemporaryDirectory(dir=dest) as temp:
        anchor = Path(temp) / f"{fig.stem}.anchors.json"
        anchor.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        dpi = 120 if preview else fig.dpi
        doc, png = annotate_from_anchors(anchor, clean_border=False, draw_floor_proj=fig.style == "paper",
                                         png_dpi=dpi, font_pt_override=fig.font_pt)
        with Image.open(png) as im:
            actual_dpi = round(im.width * 25.4 / fig.width_mm)
        set_png_dpi(png, actual_dpi)
        report = check_outputs(meta, doc, png, dpi, preview)
        for path in (doc, png):
            path.replace(dest / path.name)
    return report


def legacy_label(key):
    source = output_dir(key)
    preview = int(os.getenv("SIZE", "100")) != 100
    print(label(key, source, source, preview))


def book(directory):
    """Preserve page sizes, vector labels and embedded images in the nine-page atlas."""
    titles = {
        "mzi-paper": "马赫–曾德尔干涉仪 · 聚焦输出",
        "mzi-bench": "马赫–曾德尔干涉仪 · 光学平台",
        "aom-paper": "AOM 4f 光开关 · 论文版",
        "aom-slide": "AOM 4f 光开关 · 演示版",
        "slm-paper": "反射式 SLM 4f 相位调制 · 论文版",
        "slm-slide": "反射式 SLM 4f 相位调制 · 演示版",
        "case1": "偏振纠缠光源与阴影层析",
        "case2": "原子芯片与光镊",
        "case3": "双波长成像与全息光镊",
    }
    with pdf.open() as atlas, TemporaryDirectory(dir=directory) as temp:
        for key, fig in FIGURES.items():
            with pdf.open(directory / key / f"{fig.stem}-labeled.pdf") as doc:
                atlas.insert_pdf(doc)
        atlas.set_metadata({"title": "光路图集"})
        atlas.set_toc([[1, titles[key], i] for i, key in enumerate(FIGURES, 1)])
        path = Path(temp) / "光路图集.pdf"
        atlas.save(path, garbage=3, deflate=True)
        with pdf.open(path) as check:
            require(len(check) == len(FIGURES) == len(check.get_toc()), "图集页数或书签数错误")
        path.replace(directory / path.name)
        print(directory / path.name)


def main():
    parser = argparse.ArgumentParser(description="光路图复现、标注与质检")
    parser.add_argument("action", choices=("label", "check", "render", "textures", "doctor"))
    parser.add_argument("keys", nargs="*", metavar="图名", help="留空处理全部，支持 " + ", ".join(FIGURES))
    parser.add_argument("--source", choices=("original", "preview", "final"), default="original",
                        help="标注或质检的数据来源，默认使用项目原图")
    parser.add_argument("--preview", action="store_true", help="仅用于 render，45%% 尺寸、6 采样")
    parser.add_argument("--device", choices=("auto", "metal", "cpu"), default="auto",
                        help="仅用于 render，指定 Cycles 设备")
    parser.add_argument("--book", action="store_true", help="处理全部九图后另存带书签的合订 PDF")
    parser.add_argument("--sem", type=Path, help="给 case2 嵌入真实 SEM 照片")
    args = parser.parse_args()
    if args.action == "doctor":
        sys.exit(0 if doctor() else 1)
    keys = list(dict.fromkeys(args.keys or FIGURES))
    for key in keys:
        if key not in FIGURES:
            parser.error(f"未知图名 {key}，可选 " + ", ".join(FIGURES))
    if args.preview and args.action != "render":
        parser.error("仅 render 使用 --preview，标注或质检预览请使用 --source preview")
    if args.action in ("textures", "render") and args.source != "original":
        parser.error("--source 只用于 label 或 check")
    if args.sem and ("case2" not in keys or not args.sem.is_file() or args.action == "textures"):
        parser.error("--sem 需要选择 case2 并提供有效照片路径")
    if args.book and (args.action == "textures" or set(keys) != set(FIGURES)):
        parser.error("--book 需要处理全部九图")
    mode = ("preview" if args.preview else "final") if args.action == "render" else args.source
    preview = mode == "preview"
    directory = ROOT / "build" / ("exports" if mode == "original" else mode)
    for key in keys:
        fig = FIGURES[key]
        dest = directory / key
        source = fig.original_dir if mode == "original" else dest
        sem = args.sem if key == "case2" else None
        try:
            if args.action == "textures":
                if fig.textures:
                    textures(fig)
                    print(f"{key}  纹理已就绪")
                continue
            if args.action == "render":
                render(key, dest, preview, device=args.device)
            if args.action == "check":
                stem = dest / f"{fig.stem}-labeled"
                report = check_outputs(inputs(key, source, preview, sem), stem.with_suffix(".pdf"),
                                       stem.with_suffix(".png"), 120 if preview else fig.dpi, preview)
            else:
                report = label(key, source, dest, preview, sem)
            print(f"{key}  {report}  {dest.relative_to(ROOT)}", flush=True)
        except (OSError, ValueError, RuntimeError, KeyError, IndexError, ImportError, subprocess.CalledProcessError) as exc:
            parser.exit(1, f"{key}  {exc}\n")
    if args.book:
        book(directory)


if __name__ == "__main__":
    main()
