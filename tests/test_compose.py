"""Tests for journal presets, multi-panel figure composition, and 3D diagnostics."""
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pymupdf as pdf
from PIL import Image

import compose
import diagrams
import draw


class ComposeAndJournalTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)

    @unittest.skipUnless(shutil.which("node"), "Node.js required for vector export")
    def test_draw_journal_preset_sets_exact_width(self):
        root = self.directory
        with patch.object(draw, "OUT", root), \
             patch("sys.argv", ["draw.py", "--path", "Laser > L1 > PD", "--journal", "prl-1col", "--dpi", "300"]), \
             patch("builtins.print"):
            draw.main()
        with pdf.open(root / "光路.pdf") as doc:
            self.assertAlmostEqual(doc[0].rect.width * 25.4 / 72, 86.0, places=2)

    @unittest.skipUnless(shutil.which("node"), "Node.js required for multi-panel composition")
    def test_compose_mixes_preset_inline_optics_and_image(self):
        swatch = self.directory / "photo.png"
        Image.new("RGB", (320, 200), "#d8e6f0").save(swatch)
        spec = {
            "title": "Test Multi-Panel Figure",
            "journal": "nature-2col",
            "dpi": 300,
            "tag_style": "nature",
            "rows": [
                {
                    "panels": [
                        {"tag": "a", "title": "Rydberg excitation", "preset": "里德堡双光子激发", "options": {"top": True}},
                        {"tag": "b", "title": "Experimental inset", "source": str(swatch)},
                    ]
                },
                {
                    "divider": True,
                    "panels": [
                        {
                            "tag": "c",
                            "title": "Inline ^{87}Rb path",
                            "optics": "852 trap: Laser1 > HWP1 > OL >4 Atoms\nAtoms = ^{87}Rb / 5S_{1/2}",
                            "options": {"top": True},
                        }
                    ],
                },
            ],
        }
        out_stem = self.directory / "fig_composed"
        with patch("builtins.print"):
            pdf_path, png_path = compose.compose(spec, out_stem, base_dir=self.directory)
        with pdf.open(pdf_path) as doc:
            page = doc[0]
            self.assertAlmostEqual(page.rect.width * 25.4 / 72, 183.0, places=2)
            text = page.get_text()
            for needle in ("a", "b", "c", "Rydberg excitation", "Experimental inset", "87", "Rb"):
                self.assertIn(needle, text)
            self.assertEqual(len(page.get_images()), 1)
        with Image.open(png_path) as im:
            self.assertAlmostEqual(im.info["dpi"][0], 300, delta=1.0)

    def test_final_font_check_preserves_existing_exports(self):
        src = self.directory / "external.pdf"
        with pdf.open() as doc:
            doc.new_page(width=500, height=200).insert_text((30, 60), "small label", fontsize=9)
            doc.save(src)
        spec = {"width_mm": 89, "dpi": 100, "rows": [{"panels": [{"tag": "b", "source": str(src)}]}]}
        target = self.directory / "proof"
        with patch("sys.stderr") as err:
            files = compose.compose(spec, target)
            self.assertIn("面板 b", str(err.write.call_args_list))
        original = [p.read_bytes() for p in files]
        with self.assertRaisesRegex(ValueError, "小于 6.2 pt"):
            compose.compose({**spec, "strict": True}, target)
        self.assertEqual([p.read_bytes() for p in files], original)

    def test_pdf_body_keeps_credit_readable_once_and_rejects_clipped_labels(self):
        src = self.directory / "art.pdf"
        with pdf.open() as doc:
            page = doc.new_page(width=550, height=400)
            page.insert_text((170, 70), "Lens", fontsize=9)
            page.insert_text((25, 380), "Source author / CC BY 4.0 / doi.org/example", fontsize=5)
            doc.save(src)
        prior = src.read_bytes()
        panel = {"source": str(src), "body_mm": [40, 10, 130, 110]}
        spec = {"width_mm": 89, "dpi": 100, "strict": True, "rows": [{"panels": [panel]}]}
        with patch("builtins.print"):
            final, _ = compose.compose(spec, self.directory / "result")
        with pdf.open(final) as doc:
            text = doc[0].get_text()
            self.assertEqual(text.count("Source author"), 1)
            self.assertIn("doi.org/example", text)
            self.assertIn("Lens", text)
        self.assertEqual(src.read_bytes(), prior)
        panel["body_mm"][0] = 67
        with self.assertRaisesRegex(ValueError, "裁掉正文"):
            compose.compose(spec, self.directory / "result")

    @unittest.skipUnless(shutil.which("node"), "Node.js required for optical modules")
    def test_recipe_panel_is_generated_at_final_width(self):
        spec = {"width_mm": 93, "dpi": 100, "strict": True, "rows": [
            {"panels": [{"recipe": {"modules": ["trap", "raman", "read"]}}]}]}
        with patch("builtins.print"):
            out, _ = compose.compose(spec, self.directory / "combo")
        with pdf.open(out) as doc:
            text = doc[0].get_text()
            self.assertIn("Global Raman", text)
            self.assertIn("sCMOS", text)
            self.assertFalse(doc[0].get_images())

    def test_diagrams_doctor_reports_status(self):
        with patch("diagrams.has_metal", return_value=True), \
             patch("diagrams.find_blender", return_value="/mock/blender"), \
             patch("diagrams.subprocess.run") as mock_run, \
             patch("diagrams.use_scripts", return_value=Path("/mock/scripts")), \
             patch("builtins.print"):
            mock_run.return_value.stdout = "Blender 4.5.17 LTS\n"
            self.assertTrue(diagrams.doctor())


if __name__ == "__main__":
    unittest.main()
