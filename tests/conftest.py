"""Pytest hooks: mark heavy Monte Carlo and multi-plane scan tests as `slow`
without importing pytest inside pure unittest test modules.
"""
from __future__ import annotations

import pytest

SLOW_TESTS = frozenset({
    "test_tde_tirr_sensitivity_inverse_mc_and_report",
    "test_cli_focus_scan_custom_prescription_csv_and_js_merit_roundtrip",
    "test_parallel_focus_preserves_plane_order_nominal_values_and_mask",
})


def pytest_collection_modifyitems(items):
    slow = pytest.mark.slow
    for item in items:
        if item.name in SLOW_TESTS:
            item.add_marker(slow)
