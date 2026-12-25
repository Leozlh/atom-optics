# Numerical Verification & Accuracy Benchmarks

AtomOptics is validated across three layers:

1. **Cross-Language Numerical Contract (`tests/test_cross_lang_contract.py`)**: Locks the browser JavaScript engine (`editor/design.js`, `editor/glass.js`, `editor/trap.js`, `editor/analysis.js`, `editor/merit.js`) against the Python/Optiland kernels (`optics_design.py`, `optics_glass.py`, `optics_trap.py`, `optics_optiland.py`) on every CI run.
2. **Built-in vs. Optiland Dual-Kernel Benchmarks (`make benchmark`)**: Exports clean sequential `.zmx` prescriptions and checks paraxial focal length, on-axis/off-axis RMS spot size, chromatic shift, and vectorial Strehl across four reference systems (`benchmarks/zemax/zmx/`).
3. **Synthetic OpticStudio 24.1 Parity Suite**: Independent synthetic refractive systems (standard glasses, even aspheres `conic / A4 / A6 / A8`, internal aperture stops, 2D diagonal fields, multi-wavelength `PWAV`, custom `.AGF` Sellmeier/Schott glass, and vignetted 65×65 pupil grids) cross-checked against commercial OpticStudio 24.1 exports.

---

## Synthetic OpticStudio 24.1 Parity Summary

All systems below are **pure synthetic, open-glass test cases** (zero proprietary prescriptions):

| Synthetic Test Case | Features Verified | Max \|ΔEFL\| (mm) | Max \|ΔRay XY\| (µm) | Max \|ΔOPD\| (λ) | Max \|ΔMTF\| |
| :--- | :--- | ---: | ---: | ---: | ---: |
| Multi-field doublet (`65×65` uniform pupil) | 3,209 rays/OPD, exit-pupil reference sphere | `7.11 × 10⁻¹⁵` | `2.25 × 10⁻¹²` | `4.81 × 10⁻¹¹` | — |
| High-NA even-asphere + 4 mm `F_SILICA` window (`NA ≈ 0.30`) | `EVENASPH` (`k, A4, A6, A8`), sag err `1.11 × 10⁻¹⁶ mm` | `7.11 × 10⁻¹⁵` | `7.30 × 10⁻⁸` | `1.29 × 10⁻⁸` | `1.13 × 10⁻⁷` |
| Multi-wavelength 2D field (`852/813/780 nm`, `PWAV=2`) | 4×2D fields including 45° diagonal, explicit `EPD` | `1.07 × 10⁻¹⁴` | `6.41 × 10⁻⁸` | `1.01 × 10⁻⁸` | — |
| Internal stop + asphere (`stop_index=2`, `z_EP=+10.61 mm`) | Reverse paraxial entrance-pupil aiming + `EVENASPH` | `7.11 × 10⁻¹⁵` | `5.91 × 10⁻⁸` | `8.89 × 10⁻⁹` | — |
| Multi-DOF optimized achromat (`N-BK7 + N-SF6HT + F_SILICA`) | `AXCL` (`2.0 × 10⁻¹¹ mm`), `LACL` (`2.1 × 10⁻¹⁰ µm`) | `7.11 × 10⁻¹⁵` | `3.29 × 10⁻⁸` | `2.82 × 10⁻⁹` | — |
| Custom `.AGF` (`N-LASF9`) + vignetted `65×65` MTF | 19,254 rays (214 clipped), 2,400 MTF samples, `0` clip mismatches | `2.84 × 10⁻¹⁴` | `3.71 × 10⁻⁸` | `1.98 × 10⁻⁹` | `6.42 × 10⁻⁸` |

> Notes on numerical conventions:
> - Refractive index differences of `~1.3 × 10⁻¹⁰` on `F_SILICA` stem from Malitson (1965) last-digit rounding vs. `MISC.AGF`; with matched index, pure geometric ray error is `7.55 × 10⁻¹² µm`.
> - Scalar diffraction MTF / 2D FFT PSF and high-NA vectorial dipole-trap Strehl (Richards-Wolf / Optiland) are explicitly separated in both the UI and exports.

---

## Reproducing Local Verification

```bash
# Fast regression (all JS tests + fast Python contract & core tests, ~1 min)
make test-fast

# Full regression suite (includes Monte Carlo & multi-plane scans)
OPTICS_FULL_MATRIX=1 make test-js
make test-py

# Dual-kernel Built-in vs. Optiland benchmark & clean .zmx export
make benchmark

# Code quality & offline bundle integrity
make lint
make release
python3 -m zipfile -t build/冷原子绘图包.zip
```
