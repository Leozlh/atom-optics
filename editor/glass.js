/* Glass dispersion catalog, Zemax .AGF parser, and coating transmission budget.
 * Runs identically in the browser and Node.js with zero external dependencies. */
"use strict";
const OpticsGlass = (() => {
  const { GLASS, CATALOG } =
    typeof module !== "undefined" ? require("./catalog.js") : OpticsCatalog;

  const COATINGS = {
    auto: { name: "按型号自动推断", bandNm: null, rIn: 0.004 },
    "AR-B": { name: "AR-B (650–1050 nm)", bandNm: [650, 1050], rIn: 0.004 },
    "AR-A": { name: "AR-A (350–700 nm)", bandNm: [350, 700], rIn: 0.005 },
    "AR-C": { name: "AR-C (1050–1700 nm)", bandNm: [1050, 1700], rIn: 0.005 },
    "AR-UV": { name: "AR-UV (250–450 nm)", bandNm: [250, 450], rIn: 0.006 },
    "AR-COLD-ATOM": { name: "冷原子双/三色 AR (775–860 nm)", bandNm: [775, 860], rIn: 0.0025 },
    UNCOATED: { name: "无镀膜 (Fresnel)", bandNm: null, rIn: null },
  };

  let _activeCustomGlasses = null;
  const _surfGlassMap = new WeakMap();

  function attachSurfaceGlasses(surfs, customGlasses) {
    if (customGlasses && Object.keys(customGlasses).length) {
      _surfGlassMap.set(surfs, customGlasses);
    }
    return surfs;
  }

  function getSurfaceGlasses(surfs) {
    return surfs ? _surfGlassMap.get(surfs) || null : null;
  }

  function withCustomGlasses(custom, fn) {
    if (!custom || !Object.keys(custom).length) return fn();
    const prev = _activeCustomGlasses;
    _activeCustomGlasses = prev ? { ...prev, ...custom } : custom;
    try { return fn(); } finally { _activeCustomGlasses = prev; }
  }

  function lookupGlass(glass, customGlasses = null) {
    const key = String(glass || "AIR").trim().toUpperCase();
    const stripped = key.replace(/^SCHOTT[_-]/, "");
    const sources = [customGlasses, _activeCustomGlasses, GLASS];
    for (const src of sources) {
      if (!src) continue;
      const g = src[key] || src[stripped] || (key === "FUSED_SILICA" ? src.F_SILICA : null);
      if (g) return { key, g };
    }
    return { key, g: null };
  }

  function listGlasses(design = null) {
    const seen = new Set(Object.keys(GLASS));
    const out = [...Object.keys(GLASS)];
    const custom = design?.customGlasses || _activeCustomGlasses;
    if (custom) {
      for (const k of Object.keys(custom)) {
        const up = String(k).trim().toUpperCase();
        if (up && !seen.has(up)) { seen.add(up); out.push(up); }
      }
    }
    return out;
  }

  function evalGlassRecord(g, waveNm) {
    if (g.nFixed !== undefined) return Number(g.nFixed);
    const l = waveNm * 1e-3;
    const l2 = l * l;
    if (g.formula === "schott" && Array.isArray(g.A) && g.A.length >= 6) {
      const a = g.A;
      const inv2 = 1 / l2;
      const inv4 = inv2 * inv2;
      const inv6 = inv4 * inv2;
      const inv8 = inv4 * inv4;
      const n2 = a[0] + a[1] * l2 + a[2] * inv2 + a[3] * inv4 + a[4] * inv6 + a[5] * inv8;
      return Math.sqrt(Math.max(1.0, n2));
    }
    let n2 = 1.0;
    for (let i = 0; i < 3; i++) n2 += (g.B[i] * l2) / (l2 - g.C[i]);
    return Math.sqrt(Math.max(1.0, n2));
  }

  function refractiveIndex(glass, waveNm, customGlasses = null) {
    const { key, g } = lookupGlass(glass, customGlasses);
    if (!g) throw Error("未知玻璃材料 " + key + "，请提供色散数据或导入 .AGF 玻璃库");
    return evalGlassRecord(g, waveNm);
  }

  function parseAgf(text, sourceName = "AGF") {
    const clean = String(text || "").replace(/^\uFEFF/, "").replace(/\0/g, "");
    const lines = clean.split(/\r?\n/);
    const glasses = {};
    let cur = null, total = 0, skipped = 0;
    const flush = () => {
      if (!cur) return;
      total++;
      if (cur.dispform === 2 && cur.cd && cur.cd.length >= 6) {
        const B = [cur.cd[0], cur.cd[2], cur.cd[4]];
        const C = [cur.cd[1], cur.cd[3], cur.cd[5]];
        if (B.every(Number.isFinite) && C.every(Number.isFinite)) {
          glasses[cur.name] = {
            formula: "sellmeier1", B, C,
            ...(Number.isFinite(cur.nd) ? { nd: cur.nd } : {}),
            ...(Number.isFinite(cur.vd) ? { vd: cur.vd } : {}),
            source: sourceName,
          };
          cur = null;
          return;
        }
      } else if (cur.dispform === 1 && cur.cd && cur.cd.length >= 6) {
        const A = cur.cd.slice(0, 6);
        if (A.every(Number.isFinite)) {
          glasses[cur.name] = {
            formula: "schott", A,
            ...(Number.isFinite(cur.nd) ? { nd: cur.nd } : {}),
            ...(Number.isFinite(cur.vd) ? { vd: cur.vd } : {}),
            source: sourceName,
          };
          cur = null;
          return;
        }
      }
      skipped++;
      cur = null;
    };
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith("NM ")) {
        flush();
        const parts = line.split(/\s+/);
        const name = (parts[1] || "").trim().toUpperCase();
        const dispform = Number(parts[2]);
        const nd = Number(parts[4]);
        const vd = Number(parts[5]);
        if (name) cur = { name, dispform, nd, vd, cd: null };
      } else if (cur && line.startsWith("CD ")) {
        cur.cd = line.slice(3).trim().split(/\s+/).map(Number);
      }
    }
    flush();
    return { glasses, total, skipped, imported: Object.keys(glasses).length };
  }

  function surfaceReflectance(n1, n2, waveNm, coatingCode = "auto", compBand = null) {
    const rFresnel = ((n1 - n2) / (n1 + n2)) ** 2;
    if (n1 > 1.01 && n2 > 1.01) return rFresnel;
    const code = String(coatingCode || "auto");
    if (code === "UNCOATED") return rFresnel;
    const spec = COATINGS[code] || COATINGS.auto;
    const band = code === "auto" ? (compBand || COATINGS["AR-B"].bandNm) : spec.bandNm;
    const rIn = code === "auto" ? 0.004 : (spec.rIn ?? 0.004);
    if (!band || band.length < 2) return rFresnel;
    if (waveNm >= band[0] && waveNm <= band[1]) return Math.min(rFresnel, rIn);
    const delta = waveNm < band[0] ? (band[0] - waveNm) : (waveNm - band[1]);
    const shoulder = 1 - Math.exp(-((delta / 60) ** 2));
    return rIn + shoulder * Math.max(0, rFresnel - rIn);
  }

  function computeTransmission(design, surfs, wavelengths) {
    const globalCoat = design.coating || "auto";
    const comps = design.components || [];
    const custom = design.customGlasses || _surfGlassMap.get(surfs) || null;
    return withCustomGlasses(custom, () => {
      const byWave = wavelengths.list.map(w => {
        const waveNm = w.nm;
        let totalT = 1.0;
        let nCur = 1.0;
        let surfaceCount = 0;
        let worst = null;
        for (let i = 0; i < surfs.length; i++) {
          const s = surfs[i];
          if (s.surfType === "IMAGE" || s.surfType === "STOP") continue;
          if (s.surfType === "OBJECTIVE" || s.surfType === "PARAXIAL") {
            nCur = 1.0;
            continue;
          }
          const comp = comps[s.ci] || {};
          const partBand = CATALOG[s.part]?.bandNm || null;
          const coat = s.coating || comp.coating || globalCoat;
          const coatingR = s.coatingR ?? comp.coatingR;
          let rSurf = 0;
          if (s.glass === "MIRROR") {
            rSurf = Number.isFinite(coatingR) ? Math.max(0, Math.min(1, Number(coatingR))) : 0.005;
          } else {
            const nNext = refractiveIndex(s.glass, waveNm);
            if (Math.abs(nNext - nCur) > 1e-6) {
              rSurf = Number.isFinite(coatingR)
                ? Math.max(0, Math.min(1, Number(coatingR)))
                : surfaceReflectance(nCur, nNext, waveNm, coat, partBand);
            }
            nCur = nNext;
          }
          if (rSurf > 0) {
            surfaceCount++;
            totalT *= (1 - rSurf);
            if (!worst || rSurf > worst.reflectance) {
              worst = { surface: i, id: s.id, label: s.label, reflectance: rSurf, lossPct: rSurf * 100, coating: coat };
            }
          }
        }
        return {
          nm: waveNm,
          primary: Boolean(w.primary),
          totalT,
          totalLossPct: (1 - totalT) * 100,
          surfaceCount,
          worstSurface: worst,
        };
      });
      const primary = byWave.find(x => x.primary) || byWave[0];
      const powerMw = Number(design.powerMw ?? 1.5);
      return {
        coating: globalCoat,
        byWave,
        primaryT: primary ? primary.totalT : 1.0,
        primaryLossPct: primary ? primary.totalLossPct : 0.0,
        effectivePowerMw: powerMw * (primary ? primary.totalT : 1.0),
      };
    });
  }

  return {
    COATINGS,
    attachSurfaceGlasses,
    getSurfaceGlasses,
    withCustomGlasses,
    lookupGlass,
    listGlasses,
    evalGlassRecord,
    refractiveIndex,
    parseAgf,
    surfaceReflectance,
    computeTransmission,
  };
})();
if (typeof module !== "undefined") module.exports = OpticsGlass;
