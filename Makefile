PYTHON ?= $(shell if [ -x .venv/bin/python ]; then echo .venv/bin/python; else echo python3; fi)
FOCUS_WORKERS ?= 0

.PHONY: help setup-venv sync-catalog bundle serve test test-fast test-py test-js test-e2e test-array-e2e test-optiland benchmark figures release lint

help:
	@echo "Targets:"
	@echo "  make setup-venv     Create .venv and install core + Optiland + dev tools"
	@echo "  make sync-catalog   Regenerate editor/catalog.js from editor/catalog.json"
	@echo "  make bundle         Build standalone build/光路绘图.html"
	@echo "  make serve          Start local 127.0.0.1 Optiland bridge server on port 8765"
	@echo "  make test           Run all JS and Python tests"
	@echo "  make test-fast      Run all JS tests and fast Python tests (-m 'not slow')"
	@echo "  make test-e2e       Check the editor, report downloads and bridge in Chrome after make release"
	@echo "  make test-array-e2e Rebuild real reports and check Chrome SVG/CSV downloads and the local bridge"
	@echo "  make test-optiland  Run Optiland kernel, neutral-atom & Zemax benchmark tests"
	@echo "  make benchmark      Export Zemax reference .zmx pack & run Optiland vs Builtin check"
	@echo "  make figures        Rebuild cold-atom figure books and design drawings"
	@echo "  make release        Rebuild with the 5x5 array report (FOCUS_WORKERS=0 auto, 1 serial)"
	@echo "  make lint           Run ruff syntax/lint checks on Python modules"

setup-venv:
	python3 -m venv .venv
	.venv/bin/pip install -r requirements.txt optiland pytest ruff

sync-catalog:
	$(PYTHON) -c 'import json; from pathlib import Path; raw = Path("editor/catalog.json").read_text(encoding="utf-8").strip(); Path("editor/catalog.js").write_text("// Auto-generated from editor/catalog.json — do not edit directly.\nconst OpticsCatalog = " + raw + ";\nif (typeof module !== \"undefined\") module.exports = OpticsCatalog;\n", encoding="utf-8")'

bundle: sync-catalog
	$(PYTHON) draw.py --bundle

serve: sync-catalog
	$(PYTHON) workbench_server.py --port 8765

test-js:
	node --test tests/test_editor.js tests/test_design.js tests/test_analysis.js tests/test_modules.js

test-e2e:
	OPTICS_REQUIRE_REPORT=1 node tests/editor_e2e.cjs
	OPTICS_PYTHON="$(PYTHON)" node tests/array_report_e2e.cjs

test-array-e2e: release
	OPTICS_PYTHON="$(PYTHON)" node tests/array_report_e2e.cjs

test-py:
	$(PYTHON) -m pytest tests

test-fast: test-js
	$(PYTHON) -m pytest -m "not slow" tests

test-optiland:
	$(PYTHON) -m pytest tests/test_optiland.py tests/test_neutral_atom.py tests/test_benchmark_zemax.py tests/test_report.py

test: test-js test-py

benchmark:
	$(PYTHON) benchmarks/zemax/run_benchmark.py --export-zmx

figures: sync-catalog
	$(PYTHON) cold_atoms.py

release: sync-catalog
	$(PYTHON) cold_atoms.py --with-report --focus-workers $(FOCUS_WORKERS)

lint:
	$(PYTHON) -m ruff check workbench_server.py optics_glass.py optics_zmx.py optics_trap.py optics_design.py optics_optiland.py optics_report.py zemax_reference.py optics_neutral_atom.py optics_aberration.py optics_tolerance.py draw.py compose.py cold_atoms.py diagrams.py benchmarks/zemax/run_benchmark.py
