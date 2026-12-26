"""Check legacy ZPL summaries and versioned matched-pupil OpticStudio exports."""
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


MATCHED_PROTOCOL = "atomoptics-pupil-v1"


def compare_samples(a, b):
    """Compare two fields × pupil points × (x_um, y_um, OPD_waves) arrays.

    A wholly NaN triple denotes a clipped ray. Never drop a mask mismatch from
    the acceptance test. Both input wavefronts are relative to their chief.
    """
    import numpy as np

    if a.shape != b.shape or a.ndim != 3 or a.shape[2] != 3:
        raise ValueError("Pupil samples must have identical field and ray counts")
    masks = []
    for data in (a, b):
        mask = np.isfinite(data).all(axis=-1)
        if not mask.any(axis=1).all() or not np.isnan(data[~mask]).all():
            raise ValueError("Invalid pupil samples or empty field")
        masks.append(mask)
    common = masks[0] & masks[1]
    if not common.any(axis=1).all():
        raise ValueError("No common transmitted rays")
    diff = a[common] - b[common]
    xy = float(np.max(np.hypot(diff[:, 0], diff[:, 1])))
    opd = float(np.max(np.abs(diff[:, 2])))
    mismatch = int(np.count_nonzero(masks[0] != masks[1]))
    return dict(status="pass" if not mismatch and xy <= .001 and opd <= .002 else "fail",
                clip_mismatches=mismatch, max_xy_um=xy, max_opd_waves=opd,
                rays_per_field=int(a.shape[1]), fields=int(a.shape[0]))


def matched_checks(ref, spec, local, traces):
    """Check versioned external data only against the exact requested sample grid."""
    import numpy as np

    if ref.get("protocol") != MATCHED_PROTOCOL or ref.get("sampling") != spec:
        raise ValueError("Mismatched OpticStudio reference protocol, lens or pupil sampling")
    checks = {"efl_mm": {"status": "unverified"}, "d_chr_um": {"status": "unverified"},
              "wavefront": {"status": "unverified"}}
    if not isinstance(ref.get("opticstudio_version"), str) or not ref["opticstudio_version"].strip():
        return checks
    for key in ("efl_mm", "d_chr_um"):
        if key not in ref:
            continue
        value = ref[key]
        if (type(value) not in (int, float) or not math.isfinite(value)
                or (key == "efl_mm" and value == 0)):
            raise ValueError(f"Invalid reference for {key}")
        limit = max(1e-6, abs(value)*1e-5) if key == "efl_mm" else .05
        errors = {name: abs(metrics[key]-value) for name, metrics in local.items()}
        checks[key] = dict(status="pass" if all(err <= limit for err in errors.values()) else "fail",
                           limit=limit, zemax=value, abs_error=errors)
    if "samples" not in ref:
        return checks

    samples = ref["samples"]
    shape = traces["builtin"].shape
    if not isinstance(samples, list) or len(samples) != shape[0]:
        raise ValueError("Missing or extra field in external samples")
    out = np.full(shape, np.nan)
    for fi, rows in enumerate(samples):
        if not isinstance(rows, list) or len(rows) != shape[1]:
            raise ValueError("Missing or extra ray in external samples")
        for ri, triple in enumerate(rows):
            if triple is None:
                continue  # Explicit clipping, never a missing sample.
            if (not isinstance(triple, list) or len(triple) != 3
                    or not all(type(x) in (float, int) and math.isfinite(x) for x in triple)):
                raise ValueError("Expected [x_um, y_um, opd_waves] or null for a clipped ray")
            out[fi, ri] = triple
    comparisons = {name: compare_samples(data, out) for name, data in traces.items()}
    checks["wavefront"] = dict(status=verification_status(comparisons.values()), comparisons=comparisons)
    return checks
