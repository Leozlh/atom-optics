# Numerical verification

## What a passing test means

- The JavaScript and Python contract tests compare glass dispersion, pupil geometry, spot metrics, merit operands, trap calculations and exports. The two implementations share inputs and assumptions.
- The [four benchmark cases](../benchmarks/zemax/README.md) compare independent local ray tracers on the same rays. External OpticStudio 24.1 matched-pupil results are not bundled in this repository; local verification with all four cases (`38,508` primary-wavelength rays, zero clip mismatches) passes `run_benchmark.py --ref build/zemax-results.json --require-zemax` (exit code 0), and exported `.zmx` files declare `GCAT SCHOTT MISC INFRARED` so `CAF2` resolves in OpticStudio.
- The Optiland vector tests cover polarization, zero-OPD normalization, sampling convergence, power scaling and refocus. The simulator estimates trap properties. Physical power, wavefront, SLM/AOD response and trap frequencies require experimental calibration.

## Pupil and field conventions

The local benchmark launches a Cartesian 65 × 65 grid at each primary-wavelength field. The unit disk contains 3,209 equally weighted rays. The spot radius is the RMS distance from the surviving rays' centroid. Both engines use the chief ray as the OPD reference on the exit-pupil sphere. The comparison converts the Optiland sign to ray minus chief. OPD RMS removes piston only. The scalar Strehl comparison uses a uniform pupil and a 512 × 512 FFT. Axial color is the secondary minus primary paraxial back focus in µm.

The checks below are software regression thresholds. They express neither measurement uncertainty nor optical fabrication tolerances.

| Quantity | Maximum difference |
| --- | ---: |
| Effective focal length | 10⁻⁵ relative |
| Paraxial axial color | 0.05 µm |
| Clipped-ray masks | 0 mismatches |
| Ray intercept distance, every field | 0.001 µm |
| OPD, every field | 0.002 waves |
| Centroid RMS radius on axis and at the last field | 0.001 µm |
| On-axis scalar Strehl | 0.002 |

The workbench preview uses a cheaper 61-ray model with piston and linear tilt removed. It estimates power loss from the surviving fractions of five annular zones. The scalar FFT uses its own pupil mask. These estimates can differ from the uniform-pupil benchmark and the vector array analysis.

## Power, trap depth and focus

The per-site power budget is

`P_out = P_in × T_pupil × T_aperture(site) × T_coating`.

- For a Gaussian beam, `T_pupil = 1 − exp(−2 R²/w₀²)`. Uniform illumination is specified inside the pupil.
- `T_aperture` integrates the incident intensity over surviving pupil samples, divided by the incident intensity over the whole sampled disk. It includes the clear apertures of ungrouped faces and the internal objective surfaces.
- `T_coating` uses catalog bands, explicit reflectance or a normal-incidence Fresnel estimate. It omits angle-dependent multilayer and polarization-dependent coating efficiency.
- The vector reference removes OPD while preserving signed exit fields. Orthogonal polarization states add in intensity. Parseval normalization gives peak intensity per unit **transmitted** power. Multiplying by `P_out` yields the peak used for depth, with no further Strehl multiplier. Frequencies use a Gaussian-width approximation.

The array JSON keeps `power_mw_per_trap_pupil` for power just inside the pupil. Each site adds `aperture_transmission`, `power_transmitted_mw` and `peak_i_mw_um2`. In the built-in API, `rb87` preserves the legacy incident-power estimate and `transmission.effective_power_mw` is coating-only. Use `rb87_effective` (JavaScript `rb87Effective`) or the selected species in the editor for loss-adjusted results.

For the [open lens](../examples/open_objective_na047.optics.json) with Optiland 0.7.1, horizontal polarization, 5 × 5 sites, 300 µm span and 1.5 mW per site, the nominal 813 nm mean depth is 1.216 mK. The minimum is 1.146 mK. The following are minima over sites at fixed launch angles. The second row is one tested plane, not a general adjustment prescription.

| Image gap change | 813 nm | 780 nm | 795 nm |
| --- | ---: | ---: | ---: |
| 0 µm | 0.913 | 0.847 | 0.864 |
| −0.6 µm | 0.929 | 0.925 | 0.935 |

Recompute old arrays before scanning focus. The scan checks the frozen prescription, model settings, material indices, site coordinates and nominal values. It rejects mismatches before reusing the zero-offset plane. Each wavelength uses the same physical phase-sheet OPD. The black-box importer supports Fringe 1–16 and Noll 1–17 and 22. It rejects unsupported nonzero terms. A phase sheet cannot recover the original objective's chromatic and field dependence.

The tolerance editor ranks compensator positions by retraced first-field OPD variance and includes zero travel as a candidate. A trial with no enabled uncertainties preserves the nominal design. The inverse sensitivity limit covers both signs. Real objective defaults perturb the whole group's spacing, alignment and tilt. They do not constitute a model of every element's manufacturing errors.

## Atomic data and scope

The shared [catalog](../editor/catalog.json) stores masses, dominant transition wavelengths, linewidths in Hz, weights and one published ground-state scalar polarizability per species.

| Species | Reference wavelength | Polarizability (a.u.) | Source |
| --- | ---: | ---: | --- |
| ⁸⁷Rb | 1064 nm | 687 | [Rb and Cs, note 60](https://arxiv.org/pdf/2307.13382#page=13) |
| ¹³³Cs | 1064 nm | 1162 | [Rb and Cs, note 60](https://arxiv.org/pdf/2307.13382#page=13) |
| ⁸⁸Sr | 813.4 nm | 286 | [Sr ground state](https://arxiv.org/pdf/1210.7272#page=6) |
| ¹⁷¹Yb | 759.37 nm | 186 | [Yb, Table IV](https://arxiv.org/pdf/0908.2278#page=9) and [¹⁷¹Yb application](https://arxiv.org/pdf/2305.02926#page=16) |

The estimate adds the change in two-line dispersion to the reference value, `α(λ) = α_ref + α₂(λ) − α₂(λ_ref)`. This treats omitted states as a constant background. Agreement at the reference wavelength is by construction. Accuracy away from it is unquantified. Avoid near-resonance, tune-out, magic-wavelength searches and state-dependent precision calculations with this model.

The elastic scalar Rayleigh estimate uses `Γ = I k⁴ |α_SI|² / (6π ε₀² ℏω)`. The independent test evaluates the same cross section using the atomic polarizability volume and photon flux. This estimate omits Raman and other inelastic channels. Recoil heating inherits these limitations.

## Reproduce locally

Use Python 3.10 or later and Node 20 or later. The browser checks require Chrome and Playwright. Only the local bridge tests open a loopback listener.

```sh
make setup-venv
OPTICS_FULL_MATRIX=1 make test-js
make test-py
make benchmark
make lint
make release
.venv/bin/python -m zipfile -t build/冷原子绘图包.zip
node examples/compare_focus.cjs
npm install --prefix build/browser --no-save --ignore-scripts playwright@1.56.1
NODE_PATH="$PWD/build/browser/node_modules" make test-e2e
```

### Real-objective quick estimate

For a real objective the quick trap estimate derives an unaberrated peak-equivalent radius from the coherent pupil area ⟨A⟩²/⟨A²⟩ and entrance radius divided by absolute EFL. Strehl accounts for defocus once. The five-zone pupil estimate is approximate, especially with clipping. Use the sampled PSF for final spot sizes and power densities.
