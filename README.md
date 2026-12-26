<div align="center">

# AtomOptics

**Browser-Native Zemax-Style Optical Design Workbench & Publication-Grade Schematic Toolchain for Neutral-Atom Quantum Optics**

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Launch%20in%20Browser-0a7c72?style=for-the-badge)](https://leozlh.github.io/atom-optics/?lang=en&mode=design)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/Leozlh/atom-optics/actions/workflows/ci.yml/badge.svg)](https://github.com/Leozlh/atom-optics/actions/workflows/ci.yml)
[![Zero-Dep Frontend](https://img.shields.io/badge/Frontend-Zero--Dependency%20Vanilla%20JS-0a7c72.svg)](editor/index.html)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B%20%7C%20Optiland-3776ab.svg)](pyproject.toml)

[🚀 Live Demo](https://leozlh.github.io/atom-optics/?lang=en&mode=design) · [English](README.md) · [简体中文](README_zh.md) · [Numerical Verification](docs/VERIFICATION.md) · [Contributing](CONTRIBUTING.md)

> **Zero-Install Offline Workbench:** Try the **[Live Demo in your browser](https://leozlh.github.io/atom-optics/?lang=en&mode=design)** (no install), or open [`editor/index.html`](editor/index.html) directly offline on macOS / Linux / Windows.

<img src="https://leozlh.github.io/atom-optics/assets/workbench-hero.png" alt="AtomOptics Optical Design Workbench" width="960" />

</div>

---

## Why AtomOptics?

Optical engineers and AMO / neutral-atom physicists typically juggle **three disconnected worlds**: Windows-only commercial ray tracers (OpticStudio / CODE V) for lens design, custom Python scripts for high-NA dipole-trap arrays, and Adobe Illustrator / Inkscape for journal-ready optical schematics.

**AtomOptics unifies all three** in a zero-dependency HTML/JS workbench paired with an optional local Python/[Optiland](https://github.com/HarrisonKramer/optiland) vectorial diffraction engine — all driven from the same `.optics.json` or Zemax `.zmx` prescription.

| Capability | Offline Browser Workbench (`editor/index.html`) | + Local Optiland Bridge (`make serve`) |
| :--- | :---: | :---: |
| **Zero-install macOS / Linux / Windows** | Instant (single HTML file) | `127.0.0.1` loopback service |
| **Sequential LDE (`STANDARD` / `EVENASPH` A4–A12)** | Full interactive editing & 80-step undo | Exact shared prescription |
| **Zemax `.zmx` & `.AGF` Glass Catalogs** | Sequential subset + Sellmeier/Schott `.AGF` | Catalog dispersion and estimated coating loss |
| **Diffraction / Geo MTF, Ray & OPD Fans, Field Curvature** | 64×64 scalar FFT MTF + baseline `Δ` comparison | Local regression tests |
| **2D Wavefront OPD, 2D FFT PSF, Noll & Fringe Zernike** | 128×128 Linear/Log10 PSF + Z1–Z16 | Local regression tests |
| **Multi-DOF Merit Optimizer (`d`, `R`, `k`, `A4`, `A6`)** | Hybrid DLS + BFGS & Hooke-Jeeves | Native TRF non-destructive preview |
| **TDE Tolerance Analysis & Monte Carlo Yield** | Editable TDE + Sensitivity + Inverse + MC SVG/CSV | Full Python tolerance suite |
| **Neutral-Atom Dipole Trap Physics (4 Species)** | $^{87}\mathrm{Rb}$, $^{133}\mathrm{Cs}$, $^{88}\mathrm{Sr}$, $^{171}\mathrm{Yb}$ (estimated depth, Rayleigh heating, Lamb-Dicke) | Vectorial Richards–Wolf 5×5 arrays |
| **Ghost Focus & SLM/AOD Pre-Distortion Export** | Double-bounce ghosts + equalization CSV | Simulated calibration CSV |
| **Journal-Grade Vector Schematics & Multi-Panel Figures** | Nature / Science / PRL / Optica SVG/PDF/600 DPI PNG | Automated CLI batch export |

---

## Visual Tour

### 1. High-NA Vectorial Tweezer Array & Multi-Wavelength Diagnostics

The [open four-element objective](examples/open_objective_na047.optics.json) has a nominal NA of 0.46, a 27.1 mm focal length and a 4 mm fused silica window. The example covers a 300 × 300 µm grid of 25 sites with horizontal polarization. All 25 simulated sites reach Strehl ≥ 0.80 at each of the three wavelengths. At the nominal plane, the minima are **0.913 at 813 nm**, **0.847 at 780 nm** and **0.864 at 795 nm**.

At 813 nm, 1.5 mW incident per site gives about 1.388 mW transmitted. The estimated Rb-87 depth is 1.216 mK on average and 1.146 mK at the weakest site. The other wavelengths are used for image quality only.

<p align="center">
  <img src="https://leozlh.github.io/atom-optics/assets/array-6panel.png" alt="5x5 Neutral-Atom Optical Tweezer Array 6-Panel Performance Report" width="900" />
</p>

### 2. Publication-Ready Cold-Atom Optical Schematics

Generate crisp, true-text vector schematics (SVG / PDF / 600 DPI PNG) at exact journal column widths (`84–183 mm`) directly from optical prescriptions or modular cold-atom recipes (static optical tweezers, AOD rearrangement, Raman addressing, Rydberg two-photon excitation, fluorescence imaging), complete with experimental occupancy matrix import (CSV/JSON + Otsu binarization + rearrangement fidelity stats).

<p align="center">
  <img src="https://leozlh.github.io/atom-optics/assets/schematic-gallery.png" alt="Publication-Grade Cold-Atom Optical Schematics" width="900" />
</p>

---

## Numerical verification

The [verification guide](docs/VERIFICATION.md) describes the JavaScript and Python contracts, power budget, atomic references and known approximations. The four local benchmarks use a common pupil grid to compare the built-in tracer with Optiland. Vectorial PSF and trap outputs have separate regression tests.

Full external OpticStudio verification remains **unverified** until matching reference data are supplied. The [benchmark protocol](benchmarks/zemax/README.md) explains how to export inputs, import results and require complete external checks.

---

## Quick Start

### Option A: Zero-Install Browser Workbench

```bash
git clone https://github.com/Leozlh/atom-optics.git
cd atom-optics
open editor/index.html          # macOS (or xdg-open on Linux / double-click on Windows)
```

Click the top-right **`EN / 中文`** toggle anytime (or append `?lang=en` when served over HTTP/GitHub Pages).

### Option B: Full Python + Optiland Vectorial Bridge & CLI

```bash
# 1. Create virtual environment with NumPy, SciPy, Matplotlib, PyMuPDF, Optiland
make setup-venv

# 2. Launch local 127.0.0.1 bridge (enables one-click Optiland 5x5 vectorial array & TRF preview in browser)
make serve

# 3. Build standalone single-file HTML workbench + 6-panel array report + offline release ZIP
make release

# 4. Run CLI evaluation & publication figure export on any .optics.json or .zmx
.venv/bin/python optics_design.py examples/open_objective_na047.optics.json \
  --engine optiland --vectorial --array 5x5 --span-um 300 --multiwave --report
.venv/bin/python draw.py examples/open_objective_na047.optics.json --width 89 --detail
```

---

## Testing & Architecture

```bash
make test-fast      # JS tests and fast Python checks
make test           # Full JS + Python suite (incl. Monte Carlo & multi-plane scans)
make benchmark      # Built-in vs. Optiland dual-kernel benchmark & .zmx export
make lint           # Ruff static analysis
make test-e2e       # After make release, with Chrome and Playwright installed
```

Key modules mirror each other cleanly across JavaScript and Python:

| Domain | Browser / Node (`editor/`) | Python (`./`) |
| :--- | :--- | :--- |
| Glass dispersion, `.AGF`, coatings | `editor/glass.js` | `optics_glass.py` |
| Zemax `.zmx` I/O | `editor/zmx.js` | `optics_zmx.py` |
| 4-species neutral-atom dipole traps | `editor/trap.js` | `optics_trap.py` |
| TDE tolerance & Monte Carlo | `editor/tolerance.js` | `optics_tolerance.py` |
| Ray trace, ABCD, layout & optimization | `editor/design.js`, `editor/merit.js` | `optics_design.py`, `optics_aberration.py` |
| MTF, 2D PSF/OPD, Zernike, fans | `editor/analysis.js` | `optics_optiland.py`, `optics_neutral_atom.py` |
| Schematic DSL, modules & PDF export | `editor/optics.js`, `editor/modules.js` | `draw.py`, `compose.py`, `cold_atoms.py` |

---

## Deploy Your Own Live Demo (GitHub Pages)

This repository includes [`.github/workflows/pages.yml`](.github/workflows/pages.yml). After pushing to GitHub:
1. Go to **Settings → Pages → Build and deployment → Source → GitHub Actions**.
2. Push to `main` (or trigger **Deploy Live Demo to GitHub Pages** manually) to publish the zero-install workbench automatically.

---

## Citation & License

If AtomOptics helps your experiment or manuscript, please cite it via GitHub's **"Cite this repository"** button ([`CITATION.cff`](CITATION.cff)).

Released under the [MIT License](LICENSE).
