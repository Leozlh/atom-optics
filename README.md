<div align="center">

# AtomOptics

**Browser-Native Zemax-Style Optical Design Workbench & Publication-Grade Schematic Toolchain for Neutral-Atom Quantum Optics**

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Launch%20in%20Browser-0a7c72?style=for-the-badge)](https://leozlh.github.io/atom-optics/?lang=en&mode=design)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/Leozlh/atom-optics/actions/workflows/ci.yml/badge.svg)](https://github.com/Leozlh/atom-optics/actions/workflows/ci.yml)
[![Zero-Dep Frontend](https://img.shields.io/badge/Frontend-Zero--Dependency%20Vanilla%20JS-0a7c72.svg)](editor/index.html)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B%20%7C%20Optiland-3776ab.svg)](pyproject.toml)
[![OpticStudio Parity](https://img.shields.io/badge/OpticStudio%2024.1%20Synthetic%20Parity-10%E2%81%BB%E2%81%B8-1552ae.svg)](docs/VERIFICATION.md)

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
| **Zemax `.zmx` & `.AGF` Glass Catalogs** | Bidirectional `.zmx` + Sellmeier/Schott `.AGF` | Exact material & coating parity |
| **Diffraction / Geo MTF, Ray & OPD Fans, Field Curvature** | 64×64 scalar FFT MTF + baseline `Δ` comparison | Cross-validated |
| **2D Wavefront OPD, 2D FFT PSF, Noll & Fringe Zernike** | 128×128 Linear/Log10 PSF + Z1–Z16 | Cross-validated |
| **Multi-DOF Merit Optimizer (`d`, `R`, `k`, `A4`, `A6`)** | Hybrid DLS + BFGS & Hooke-Jeeves | Native TRF non-destructive preview |
| **TDE Tolerance Analysis & Monte Carlo Yield** | Editable TDE + Sensitivity + Inverse + MC SVG/CSV | Full Python tolerance suite |
| **Neutral-Atom Dipole Trap Physics (4 Species)** | $^{87}\mathrm{Rb}$, $^{133}\mathrm{Cs}$, $^{88}\mathrm{Sr}$, $^{171}\mathrm{Yb}$ (depth, heating, Lamb-Dicke) | Vectorial Richards–Wolf 5×5 arrays |
| **Ghost Focus & SLM/AOD Pre-Distortion Export** | Double-bounce ghosts + equalization CSV | Byte-identical calibration CSV |
| **Journal-Grade Vector Schematics & Multi-Panel Figures** | Nature / Science / PRL / Optica SVG/PDF/600 DPI PNG | Automated CLI batch export |

---

## Visual Tour

### 1. High-NA Vectorial Tweezer Array & Multi-Wavelength Diagnostics

AtomOptics ships with an **original, MIT-licensed 4-element open-source high-NA objective** ([`examples/open_objective_na047.optics.json`](examples/open_objective_na047.optics.json), `N-BAF10 / N-SF11 / CAF2`, `f = 27.1 mm`, `NA = 0.46`, `WD = 10 mm` + 4 mm fused-silica vacuum window) achieving **25/25 diffraction-limited tweezers** (`Strehl ≥ 0.91`, mean `0.97`, trap depth `1.26 mK`) across a `300 × 300 µm` array at `813 / 780 / 795 nm`.

<p align="center">
  <img src="https://leozlh.github.io/atom-optics/assets/array-6panel.png" alt="5x5 Neutral-Atom Optical Tweezer Array 6-Panel Performance Report" width="900" />
</p>

### 2. Publication-Ready Cold-Atom Optical Schematics

Generate crisp, true-text vector schematics (SVG / PDF / 600 DPI PNG) at exact journal column widths (`84–183 mm`) directly from optical prescriptions or modular cold-atom recipes (static optical tweezers, AOD rearrangement, Raman addressing, Rydberg two-photon excitation, fluorescence imaging), complete with experimental occupancy matrix import (CSV/JSON + Otsu binarization + rearrangement fidelity stats).

<p align="center">
  <img src="https://leozlh.github.io/atom-optics/assets/schematic-gallery.png" alt="Publication-Grade Cold-Atom Optical Schematics" width="900" />
</p>

---

## Numerical Verification (Synthetic OpticStudio 24.1 Parity)

Every core solver is locked across JavaScript and Python by `tests/test_cross_lang_contract.py` and verified on independent synthetic refractive systems against commercial OpticStudio 24.1 exports. Full details: [`docs/VERIFICATION.md`](docs/VERIFICATION.md).

| Synthetic Benchmark | Max \|ΔEFL\| (mm) | Max \|ΔRay XY\| (µm) | Max \|ΔOPD\| (λ) | Max \|ΔMTF\| |
| :--- | ---: | ---: | ---: | ---: |
| `65×65` uniform pupil doublet (3,209 rays) | `7.11 × 10⁻¹⁵` | `2.25 × 10⁻¹²` | `4.81 × 10⁻¹¹` | — |
| High-NA `EVENASPH` (`k, A4–A8`) + 4 mm `F_SILICA` window | `7.11 × 10⁻¹⁵` | `7.30 × 10⁻⁸` | `1.29 × 10⁻⁸` | `1.13 × 10⁻⁷` |
| 3-wavelength `PWAV` + 2D diagonal fields | `1.07 × 10⁻¹⁴` | `6.41 × 10⁻⁸` | `1.01 × 10⁻⁸` | — |
| Internal stop (`z_EP` reverse aiming) + asphere | `7.11 × 10⁻¹⁵` | `5.91 × 10⁻⁸` | `8.89 × 10⁻⁹` | — |
| Custom `.AGF` (`N-LASF9`) + vignetted `65×65` MTF (19,254 rays) | `2.84 × 10⁻¹⁴` | `3.71 × 10⁻⁸` | `1.98 × 10⁻⁹` | `6.42 × 10⁻⁸` |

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
make test-fast      # 71 JS tests + fast Python contract & core tests (~1 min)
make test           # Full JS + Python suite (incl. Monte Carlo & multi-plane scans)
make benchmark      # Built-in vs. Optiland dual-kernel benchmark & .zmx export
make lint           # Ruff static analysis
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
