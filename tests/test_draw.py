"""End-to-end checks of the same layout consumed by the offline editor."""
import json
import shutil
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import patch

import pymupdf as pdf
from PIL import Image

import draw


class DrawingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)

    @unittest.skipUnless(shutil.which("node"), "Node.js required for vector export")
    def test_design_and_utf16_zmx_produce_same_editable_drawing(self):
        d = next(iter(draw.layout({"designPresets": True}).values()))
        src = self.directory / "lens.optics.json"
        src.write_text(json.dumps(d), encoding="utf-8")
        zmx = self.directory / "lens.zmx"
        zmx.write_bytes(draw.layout({"exportZmx": d}).encode("utf-16"))
        a, b = draw.read_job(src), draw.read_job(zmx)
        self.assertEqual(a, b)
        self.assertIn("AC254-100-B", draw.read_job(src, detail=True)["source"].split("L1 = ")[1])
        a["source"] += "\nSLM = Test"
        self.assertIn("Test", draw.layout(a)["svg"])
        with patch("builtins.print"):
            draw.export(b, self.directory / "lens")
        with pdf.open(self.directory / "lens.pdf") as doc:
            self.assertAlmostEqual(doc[0].rect.width*25.4/72, 89, places=2)
            self.assertFalse(doc[0].get_images())
            self.assertIn("SLM", doc[0].get_text())
            self.assertNotIn("Laser", doc[0].get_text())

    @unittest.skipUnless(shutil.which("node"), "Node.js required for optical modules")
    def test_module_cli_and_saved_drawing(self):
        args = ["draw.py", "--modules", "trap,move", "read", "--width", "89", "--trap-nm", "813",
                "--dpi", "144", "--oblique", "--no-sites"]
        with patch.object(draw, "OUT", self.directory), patch("sys.argv", args), patch("builtins.print"):
            draw.main()
        job = draw.read_job(self.directory / "光镊重排与成像.json")
        self.assertEqual(job["recipe"]["modules"], ["trap", "move", "read"])
        self.assertFalse(job["options"]["top"])
        self.assertFalse(job["options"]["maps"])
        with pdf.open(self.directory / "光镊重排与成像.pdf") as doc:
            self.assertFalse(doc[0].get_images())
            self.assertIn("813 nm", doc[0].get_text())
            self.assertNotIn("Loaded", doc[0].get_text())
        p = self.directory / "job.json"
        p.write_text(json.dumps({"recipe": job["recipe"]}))
        restored = draw.read_job(p, overrides={"width": 120})
        self.assertEqual(restored["options"]["width"], 120)
        restored["source"] = "Laser > M v PD"
        p.write_text(json.dumps(restored))
        self.assertEqual(draw.read_job(p)["source"], restored["source"])
        self.assertEqual(draw.layout(restored)["count"], 3)

    def test_snapshot_in_bundle_is_inert_and_opt_in(self):
        example = {"design": {"name": "</script><script>alert(1)</script>炉"}}
        target = self.directory / "snapshot.html"
        with patch("builtins.print"):
            draw.bundle(target=target, report=example)
        html = target.read_text()
        encoded = html.split('id="dArrayExample">', 1)[1].split("</script>", 1)[0]
        self.assertNotIn("<", encoded)
        self.assertEqual(json.loads(encoded), example)
        with patch("builtins.print"):
            draw.bundle(target=target)
        self.assertNotIn('id="dArrayExample"', target.read_text())

    def test_bundle_inlines_local_scripts(self):
        with patch.object(draw, "ROOT", self.directory), patch("builtins.print"):
            draw.bundle()
        html = (self.directory / "build/光路绘图.html").read_text()
        self.assertNotIn("<script src=", html)
        self.assertNotIn('<link rel="stylesheet"', html)
        self.assertIn((draw.EDITOR / "design.css").read_text(), html)
        for script in ("atoms.js", "optics.js", "modules.js", "figure_composer.js", "app.js", "catalog.js", "glass.js", "zmx.js", "trap.js", "tolerance.js", "design.js", "analysis.js", "analysis_ui.js", "merit.js", "merit_ui.js", "design_ui.js", "i18n.js"):
            self.assertIn((draw.EDITOR / script).read_text(), html)

    @unittest.skipUnless(shutil.which("node"), "Node.js required for batch export")
    def test_chinese_json_with_period_in_filename_and_two_wavelengths(self):
        job = {"source": "Laser > DM > OL > Cell@.05\n525: Cell < OL < DM v PD\nCell = 样品腔",
               "options": {"width": 89, "wave": 488, "top": True, "dpi": 300}}
        root = self.directory
        path = root / "fig.1.json"
        path.write_text(json.dumps(job))
        with patch.object(draw, "OUT", root), patch("sys.argv", ["draw.py", str(path)]), patch("builtins.print"):
            draw.main()
        svg = ET.parse(root / "fig.1.svg").getroot()
        self.assertEqual(svg.attrib["width"], "89mm")
        with pdf.open(root / "fig.1.pdf") as doc:
            page = doc[0]
            self.assertFalse(page.get_images())
            self.assertAlmostEqual(page.rect.width*25.4/72, 89, places=2)
            self.assertTrue(doc.extract_font(page.get_fonts()[0][0])[-1])
            for label in ("488 nm", "525 nm", "样品腔"):
                self.assertIn(label, page.get_text())
        with Image.open(root / "fig.1.png") as im:
            self.assertAlmostEqual(im.info["dpi"][0], 300, delta=.1)
            self.assertAlmostEqual(im.width, 89*300/25.4, delta=1)

    @unittest.skipUnless(shutil.which("node"), "Node.js required for batch export")
    def test_failed_png_render_keeps_prior_exports(self):
        for ext in (".svg", ".pdf", ".png"):
            (self.directory / ("draft" + ext)).write_bytes(b"previous")
        job = {"source": "Laser > PD", "options": {}}
        with patch.object(pdf.Page, "get_pixmap", side_effect=RuntimeError("render failed")):
            with self.assertRaisesRegex(RuntimeError, "render failed"):
                draw.export(job, self.directory / "draft")
        self.assertEqual(len(list(self.directory.iterdir())), 3)
        for output in self.directory.iterdir():
            self.assertEqual(output.read_bytes(), b"previous")

    @unittest.skipUnless(shutil.which("node"), "Node.js required for batch export")
    def test_script_baselines_and_custom_width(self):
        stem = self.directory / "isotope"
        with patch("builtins.print"):
            draw.export({"source": "Laser > Atoms\nAtoms = ^{87}Rb 5S_{1/2}",
                         "options": {"width": 115.5, "dpi": 90}}, stem)
        with pdf.open(stem.with_suffix(".pdf")) as doc:
            page = doc[0]
            self.assertAlmostEqual(page.rect.width*25.4/72, 115.5, places=2)
            spans = {s["text"]: s["origin"][1] for b in page.get_text("dict")["blocks"]
                     for line in b["lines"] for s in line["spans"]}
            self.assertLess(spans["87"], spans["Rb 5S"])
            self.assertGreater(spans["1/2"], spans["Rb 5S"])
