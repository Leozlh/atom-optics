"""Compose publication-ready multi-panel figures (a, b, c...) from vector optics and images."""
import argparse
import json
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf as pdf
from PIL import Image

from diagrams import set_png_dpi
from draw import JOURNALS, ROOT, layout, read_job, write_scene

MM_TO_PT = 72.0 / 25.4
TAG_COLOR = (0.06, 0.12, 0.19)
TITLE_COLOR = (0.22, 0.32, 0.40)
RULE_COLOR = (0.85, 0.89, 0.91)


def _format_tag(raw, style):
    if style == "prl":
        return f"({raw.lower()})"
    if style == "upper":
        return raw.upper()
    return raw.lower()


def _resolve_path(path_str, base_dir):
    candidate = Path(path_str)
    if candidate.is_absolute():
        return candidate
    for root in (base_dir, ROOT):
        resolved = (root / candidate).resolve()
        if resolved.exists():
            return resolved
    return (base_dir / candidate).resolve()


def _fit_pdf_body(doc, spec, width_mm, destination):
    """Place a specified body at final size, preserving the source footer as text.

    This opt-in mode is for PDFs with white margins and a text-only footer.
    All source edits are in memory. Reject any partially selected text.
    """
    page = doc[0]
    body = pdf.Rect([float(v) * MM_TO_PT for v in spec["body_mm"]])
    if body.is_empty or not page.rect.contains(body) or page.rotation:
        raise ValueError("body_mm 需要未旋转 PDF 页内的有效矩形")
    footer = []
    for block in page.get_text("dict", flags=0)["blocks"]:
        for line in block.get("lines", []):
            rect = pdf.Rect(line["bbox"])
            if body.contains(rect):
                continue
            if rect.y0 < body.y1:
                raise ValueError("body_mm 会裁掉正文，请扩大面板范围")
            footer.append("".join(s["text"] for s in line["spans"]))
            page.add_redact_annot(rect, fill=False)
    if footer:
        page.apply_redactions(images=0, graphics=0)
    width = width_mm * MM_TO_PT
    height = width * body.height / body.width
    fs = float(spec.get("footer_pt", 6.5))
    if not 1 <= fs <= 72:
        raise ValueError("footer_pt 须在 1 到 72 之间")
    font = pdf.Font("china-s" if re.search(r"[\u3400-\u9fff]", "".join(footer)) else "helv")
    lines = []
    for text in footer:
        if any(not font.has_glyph(ord(c)) for c in text if not c.isspace()):
            raise ValueError("页脚含无法排印的字符，请检查 PDF 字体")
        line = ""
        for word in text.split():
            test = (line + " " + word).strip()
            if font.text_length(test, fontsize=fs) > width-4:
                if not line or font.text_length(word, fontsize=fs) > width-4:
                    raise ValueError("页脚过长，请为该面板分配更多宽度")
                lines.append(line)
                line = word
            else:
                line = test
        if line:
            lines.append(line)
    with pdf.open() as out:
        total = height + (1.28*len(lines)+.55)*fs if lines else height
        dest = out.new_page(width=width, height=total)
        dest.show_pdf_page(pdf.Rect(0, 0, width, height), doc, 0, clip=body)
        if lines:
            dest.insert_font(fontname="Foot", fontbuffer=font.buffer)
            for i, text in enumerate(lines):
                dest.insert_text((2, height+(1.2+1.28*i)*fs), text, fontname="Foot",
                                 fontsize=fs, color=TITLE_COLOR)
        out.subset_fonts()
        out.save(destination, deflate=True, garbage=4)
    return destination, total / width


def _prepare_panel(spec, panel_width_mm, stage_dir, index, base_dir, dpi):
    """Materialize a panel as a PDF or raster file and return (path, aspect_h_over_w)."""
    if "source" in spec:
        path = _resolve_path(spec["source"], base_dir)
        if not path.is_file():
            raise FileNotFoundError(f"找不到面板文件：{spec['source']}")
        suffix = path.suffix.lower()
        if suffix == ".pdf":
            with pdf.open(path) as doc:
                if "body_mm" in spec:
                    return _fit_pdf_body(doc, spec, panel_width_mm, stage_dir / f"inset_{index}.pdf")
                rect = doc[0].rect
                return path, rect.height / rect.width
        if suffix in (".png", ".jpg", ".jpeg"):
            with Image.open(path) as im:
                w, h = im.size
                return path, h / w
        if suffix in (".json", ".txt", ".opt", ".zmx"):
            job = read_job(path, detail=spec.get("options", {}).get("detail", False),
                           overrides={**spec.get("options", {}), "width": round(panel_width_mm, 2)})
            opts = dict(job.get("options") or {})
            opts.update(spec.get("options") or {})
            opts["width"] = round(panel_width_mm, 2)
            scene = layout({"source": job["source"], "options": opts})
            stem = stage_dir / f"panel_{index}"
            write_scene(scene, stem, min(dpi, 300))
            return stem.with_suffix(".pdf"), scene["height"] / scene["width"]
        raise ValueError(f"不支持的面板文件格式：{path.suffix}")

    if "recipe" in spec:
        opts = {**spec.get("options", {}), "width": round(panel_width_mm, 2)}
        job = layout({"recipe": spec["recipe"], "options": opts})
        scene = layout(job)
        stem = stage_dir / f"panel_{index}"
        write_scene(scene, stem, min(dpi, 300))
        return stem.with_suffix(".pdf"), scene["height"] / scene["width"]

    if "design_preset" in spec:
        name = spec["design_preset"]
        designs = layout({"designPresets": True})
        if name not in designs:
            raise ValueError(f"找不到设计模板 {name}")
        opts = {**spec.get("options", {}), "width": round(panel_width_mm, 2)}
        scene = layout(layout({"design": designs[name], "options": opts}))
        stem = stage_dir / f"panel_{index}"
        write_scene(scene, stem, min(dpi, 300))
        return stem.with_suffix(".pdf"), scene["height"] / scene["width"]

    if "preset" in spec:
        presets = layout({"examples": True})
        name = spec["preset"]
        if name not in presets:
            raise ValueError(f"找不到内置光路模板：{name}")
        wave, source, *defaults = presets[name]
        opts = {"wave": wave, **(defaults[0] if defaults else {})}
        opts.update(spec.get("options") or {})
        opts["width"] = round(panel_width_mm, 2)
        scene = layout({"source": source, "options": opts})
        stem = stage_dir / f"panel_{index}"
        write_scene(scene, stem, min(dpi, 300))
        return stem.with_suffix(".pdf"), scene["height"] / scene["width"]

    if "optics" in spec:
        opts = dict(spec.get("options") or {})
        opts["width"] = round(panel_width_mm, 2)
        scene = layout({"source": spec["optics"], "options": opts})
        stem = stage_dir / f"panel_{index}"
        write_scene(scene, stem, min(dpi, 300))
        return stem.with_suffix(".pdf"), scene["height"] / scene["width"]

    raise ValueError("每个面板必须指定 source、recipe、preset、design_preset 或 optics 之一")


def compose(spec, output_stem, base_dir=None):
    """Build a multi-panel publication figure PDF + high-DPI PNG from a spec dict."""
    base_dir = Path(base_dir or ROOT)
    output_stem = Path(output_stem)
    if "journal" in spec and spec["journal"] not in JOURNALS:
        raise ValueError(f"未知期刊预设：{spec['journal']}，可选 {', '.join(JOURNALS)}")
    width_mm = float(spec.get("width_mm", JOURNALS.get(spec.get("journal", ""), 183.0)))
    if not (50.0 <= width_mm <= 400.0):
        raise ValueError("成图宽度须在 50 至 400 mm 之间")
    dpi = int(spec.get("dpi", 600))
    if not (72 <= dpi <= 1200):
        raise ValueError("DPI 须为 72 至 1200 之间的整数")

    min_label_pt = float(spec.get("min_label_pt", 6.2))
    if not 0 <= min_label_pt <= 72:
        raise ValueError("min_label_pt 应在 0 到 72 pt 之间")
    margin_mm = float(spec.get("margin_mm", 2.0))
    gutter_mm = float(spec.get("gutter_mm", 4.0))
    row_gap_mm = float(spec.get("row_gap_mm", 4.5))
    header_mm = float(spec.get("header_mm", 4.8))
    tag_style = spec.get("tag_style", "nature")
    tag_pt = float(spec.get("tag_pt", 8.5))
    title_pt = float(spec.get("title_pt", 7.6))
    rows = spec.get("rows") or []
    if not rows:
        raise ValueError("拼版配置至少需要一行 rows")

    content_w_mm = width_mm - 2 * margin_mm
    if content_w_mm <= 20:
        raise ValueError("页边距过大，内容宽度不足")

    output_stem.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output_stem.parent) as temp:
        stage = Path(temp)
        prepared_rows = []
        panel_idx = 0
        auto_tag = 0

        for row in rows:
            panels = row.get("panels") or []
            if not panels:
                raise ValueError("每一行至少需要一个面板")
            weights = [float(p.get("weight", 1.0)) for p in panels]
            if any(w <= 0 for w in weights):
                raise ValueError("面板 weight 必须大于 0")
            avail_w_mm = content_w_mm - gutter_mm * (len(panels) - 1)
            total_weight = sum(weights)
            row_items = []
            row_has_header = any(p.get("tag") or p.get("title") for p in panels)
            for p_spec, w in zip(panels, weights):
                pw_mm = avail_w_mm * (w / total_weight)
                asset_path, aspect = _prepare_panel(p_spec, pw_mm, stage, panel_idx, base_dir, dpi)
                panel_idx += 1
                raw_tag = p_spec.get("tag")
                if raw_tag is None:
                    raw_tag = chr(ord("a") + auto_tag)
                auto_tag += 1
                row_items.append({
                    "spec": p_spec,
                    "path": asset_path,
                    "w_mm": pw_mm,
                    "natural_h_mm": pw_mm * aspect,
                    "tag": _format_tag(str(raw_tag), tag_style) if raw_tag else "",
                    "title": str(p_spec.get("title", "")).strip(),
                })
            body_h_mm = float(row["height_mm"]) if row.get("height_mm") else max(it["natural_h_mm"] for it in row_items)
            prepared_rows.append({
                "items": row_items,
                "body_h_mm": body_h_mm,
                "header_mm": header_mm if row_has_header else 0.0,
                "divider": bool(row.get("divider", False)),
            })

        total_h_mm = (
            2 * margin_mm
            + sum(r["header_mm"] + r["body_h_mm"] for r in prepared_rows)
            + row_gap_mm * (len(prepared_rows) - 1)
        )
        page_w = width_mm * MM_TO_PT
        page_h = total_h_mm * MM_TO_PT

        all_titles = "".join(it["title"] for r in prepared_rows for it in r["items"])
        has_cjk = bool(re.search(r"[\u3400-\u9fff]", all_titles))
        tag_font = pdf.Font("hebo")
        title_font = pdf.Font("china-s" if has_cjk else "helv")

        with pdf.open() as doc:
            page = doc.new_page(width=page_w, height=page_h)
            page.insert_font(fontname="TagFont", fontbuffer=tag_font.buffer)
            page.insert_font(fontname="TitleFont", fontbuffer=title_font.buffer)

            slots = []
            cursor_y_mm = margin_mm
            for r_i, row in enumerate(prepared_rows):
                if r_i > 0 and row["divider"]:
                    div_y = (cursor_y_mm - row_gap_mm / 2) * MM_TO_PT
                    page.draw_line((margin_mm * MM_TO_PT, div_y),
                                   ((width_mm - margin_mm) * MM_TO_PT, div_y),
                                   color=RULE_COLOR, width=0.5)
                cursor_x_mm = margin_mm
                head_pt = row["header_mm"] * MM_TO_PT
                body_pt = row["body_h_mm"] * MM_TO_PT
                for item in row["items"]:
                    x0 = cursor_x_mm * MM_TO_PT
                    y0 = cursor_y_mm * MM_TO_PT
                    w_pt = item["w_mm"] * MM_TO_PT
                    if head_pt > 0:
                        baseline = y0 + tag_pt * 1.05
                        tx = x0
                        if item["tag"]:
                            page.insert_text((tx, baseline), item["tag"], fontname="TagFont",
                                             fontsize=tag_pt, color=TAG_COLOR)
                            tx += tag_font.text_length(item["tag"], fontsize=tag_pt) + 4.5
                        if item["title"]:
                            avail_text = max(20.0, (x0 + w_pt) - tx - 2.0)
                            t_size = title_pt
                            t_len = title_font.text_length(item["title"], fontsize=t_size)
                            if t_len > avail_text:
                                t_size *= avail_text / t_len
                            page.insert_text((tx, baseline), item["title"], fontname="TitleFont",
                                             fontsize=t_size, color=TITLE_COLOR)
                    slot = pdf.Rect(x0, y0 + head_pt, x0 + w_pt, y0 + head_pt + body_pt)
                    slots.append((item["tag"] or str(len(slots) + 1), pdf.Rect(x0, y0, slot.x1, slot.y1)))
                    asset = item["path"]
                    if asset.suffix.lower() == ".pdf":
                        with pdf.open(asset) as src_doc:
                            page.show_pdf_page(slot, src_doc, 0, keep_proportion=True)
                    else:
                        page.insert_image(slot, filename=str(asset), keep_proportion=True)
                    cursor_x_mm += item["w_mm"] + gutter_mm
                cursor_y_mm += row["header_mm"] + row["body_h_mm"] + row_gap_mm

            doc.subset_fonts()
            doc.set_metadata({
                "title": spec.get("title", output_stem.name),
                "subject": f"Multi-panel optical figure ({width_mm:.1f} mm)",
            })
            pdf_out = stage / (output_stem.name + ".pdf")
            png_out = stage / (output_stem.name + ".png")
            doc.save(pdf_out, garbage=4, deflate=True)

            with pdf.open(pdf_out) as proof:
                p0 = proof[0]
                actual_w = p0.rect.width / MM_TO_PT
                if abs(actual_w - width_mm) > 0.03:
                    raise ValueError(f"拼版宽度偏差：{actual_w:.2f} mm != {width_mm:.2f} mm")
                too_small = {}
                label_sizes = []
                for block in p0.get_text("dict", flags=0)["blocks"]:
                    for line in block.get("lines", []):
                        for span in line.get("spans", []):
                            if span["text"].strip() and not p0.rect.contains(pdf.Rect(span["bbox"])):
                                raise ValueError(f"文字越界：{span['text']}")
                            if not span["text"].strip():
                                continue
                            size = span["size"]
                            label_sizes.append(size)
                            if size + .005 < min_label_pt:
                                at = pdf.Point(span["origin"])
                                tag = next((tag for tag, rect in slots if at in rect), "?")
                                too_small.setdefault(tag, []).append((size, span["text"].strip()))
                if too_small:
                    parts = []
                    for tag, items in too_small.items():
                        size, label = min(items)
                        parts.append(f"面板 {tag} 有 {len(items)} 处，最小 {size:.2f} pt（{label[:32]}）")
                    warning = f"拼版后文字小于 {min_label_pt:g} pt，" + "，".join(parts)
                    if spec.get("strict"):
                        raise ValueError(warning)
                    print("提示", warning, file=sys.stderr)
                zoom = min(dpi / 72.0, 4800.0 / max(p0.rect.width, p0.rect.height))
                pix = p0.get_pixmap(matrix=pdf.Matrix(zoom, zoom), alpha=False)
                pix.save(png_out)
                actual_dpi = round(pix.width * 25.4 / width_mm)
                set_png_dpi(png_out, actual_dpi)

            pdf_out.replace(output_stem.with_suffix(".pdf"))
            png_out.replace(output_stem.with_suffix(".png"))
    size_info = f"最小可检文字 {min(label_sizes):.2f} pt" if label_sizes else "无可检文字"
    print(f"{output_stem}  {width_mm:.1f} × {total_h_mm:.1f} mm  PDF / PNG @ {actual_dpi} dpi  {size_info}")
    return output_stem.with_suffix(".pdf"), output_stem.with_suffix(".png")


def main():
    parser = argparse.ArgumentParser(description="将光路矢量图、3D 渲染图与实验图片拼版为多子图投稿 Figure")
    parser.add_argument("spec", type=Path, help="多子图拼版 JSON 配置文件")
    parser.add_argument("-o", "--output", type=Path, help="输出路径前缀（不含后缀，默认写到 build/）")
    parser.add_argument("--journal", choices=tuple(JOURNALS), help="覆盖期刊栏宽预设")
    parser.add_argument("--width", type=float, help="覆盖成图宽度 mm")
    parser.add_argument("--dpi", type=int, help="覆盖 PNG 输出分辨率")
    parser.add_argument("--strict", action="store_true", help="拼版后发现小字时停止导出，保留旧文件")
    parser.add_argument("--min-label-pt", type=float, help="最小可检字号，默认 6.2 pt")
    args = parser.parse_args()
    spec = json.loads(args.spec.read_text(encoding="utf-8-sig"))
    if args.strict:
        spec["strict"] = True
    if args.min_label_pt is not None:
        spec["min_label_pt"] = args.min_label_pt
    if args.journal:
        spec["journal"] = args.journal
        spec.pop("width_mm", None)
    if args.width is not None:
        spec["width_mm"] = args.width
    if args.dpi is not None:
        spec["dpi"] = args.dpi
    out_stem = args.output or (ROOT / "build" / spec.get("output", args.spec.stem))
    compose(spec, out_stem, base_dir=args.spec.parent)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, KeyError, ImportError) as exc:
        sys.exit(str(exc))
