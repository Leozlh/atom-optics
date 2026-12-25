# Contributing to AtomOptics

Thank you for your interest in contributing! Whether you are adding a catalog lens, fixing a ray-tracing edge case, improving English/Chinese translations, or adding a new cold-atom schematic template, pull requests are welcome.

## Development Setup

```bash
make setup-venv
```

The standalone browser editor runs directly from `editor/index.html` or by building the single-file bundle:

```bash
make bundle      # builds build/光路绘图.html
make serve       # optional local 127.0.0.1 Python/Optiland bridge on port 8765
```

## Running Tests & Linting

Before opening a pull request, make sure formatting, linting, and tests pass:

```bash
make lint        # ruff check on Python modules
make test-fast   # all JS tests + fast Python suite (~1 min)
make test        # full JS + Python suite including Monte Carlo & multi-plane scans
```

If you edit `editor/catalog.json`, regenerate `editor/catalog.js` via:

```bash
make sync-catalog
```

## Guidelines

- **Zero external frontend dependencies**: keep `editor/*.js` pure vanilla JavaScript so the offline single-file HTML bundle works everywhere with zero network requests.
- **Cross-language parity**: any change to ray tracing, Sellmeier dispersion, dipole-trap physics, or merit evaluation in `editor/*.js` must stay numerically aligned with the matching Python module (`optics_*.py`) and pass `tests/test_cross_lang_contract.py`.
- **Open-source prescriptions only**: never commit proprietary vendor black-box prescriptions or non-public laboratory lens tables.
