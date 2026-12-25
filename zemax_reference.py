"""Shared, offline interpretation of the legacy primary-wave ZPL export."""
import math


def verification_status(checks):
    """Failure takes precedence. Missing measurements never count as passes."""
    states = [check["status"] for check in checks]
    if "fail" in states:
        return "fail"
    return "pass" if states and all(s == "pass" for s in states) else "unverified"


def reference_checks(ref, local):
    """Legacy ZPL reports only the primary wavelength. Never infer absent metrics."""
    if not isinstance(ref, dict):
        raise ValueError("Expected a reference object for each case")
    checks = {}
    for key in ("efl_mm", "rms_axis_um"):
        if key not in ref:
            checks[key] = dict(status="unverified")
            continue
        z = ref[key]
        if (type(z) not in (int, float) or not math.isfinite(z)
                or (z == 0 if key == "efl_mm" else z < 0)):
            raise ValueError(f"Invalid reference for {key}")
        limit = 1e-3*abs(z) if key == "efl_mm" else max(0.2, 0.05*max(1., z))
        errors = {name: abs(values[key] - z) for name, values in local.items()}
        checks[key] = dict(status="pass" if all(e < limit for e in errors.values()) else "fail",
                           zemax=z, abs_error=errors, limit=limit)
    # No common wavefront sampling/normalization metadata in the legacy file.
    checks["wavefront"] = dict(status="unverified")
    return checks
