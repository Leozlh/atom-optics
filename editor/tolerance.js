/* Zemax-style TDE tolerance analysis engine (Sensitivity, Worst Offenders,
 * Inverse Sensitivity, Monte Carlo, Desensitized Optimization & SVG/CSV export).
 * Runs identically in the browser and Node.js with zero external dependencies. */
"use strict";
const OpticsTolerance = (() => {
  const TOL_GRADES = {
    commercial: { air: 0.50, win: 0.15, tradPct: 0.5, tind: 0.001, tirr: 0.50, dec: 0.25, tilt: 0.20 },
    standard:   { air: 0.25, win: 0.08, tradPct: 0.2, tind: 0.0005, tirr: 0.25, dec: 0.12, tilt: 0.10 },
    precision:  { air: 0.10, win: 0.03, tradPct: 0.1, tind: 0.0002, tirr: 0.10, dec: 0.05, tilt: 0.04 },
  };

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
  function esc(s) {
    return String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  }

  function defaultTDE(design, grade = "standard", deps) {
    const g = TOL_GRADES[grade] || TOL_GRADES.standard;
    const tde = [];
    const comps = design.components || [];
    for (let ci = 0; ci < comps.length - 1; ci++) {
      const c = deps.resolvePart(comps[ci]);
      const id = c.id || ("C" + ci);
      if (c.kind === "DOUBLET" || c.kind === "SINGLET" || c.kind === "SURFACE") {
        tde.push({ op: "TTHI", ci, id, label: `${id} 后间距`, tol: g.air, unit: "mm", enabled: true });
        tde.push({ op: "TEDY", ci, id, label: `${id} 偏心`, tol: g.dec, unit: "mm", enabled: true });
        tde.push({ op: "TETX", ci, id, label: `${id} 倾斜`, tol: g.tilt, unit: "°", enabled: true });
        tde.push({ op: "TIRR", ci, id, label: `${id} 面形(TIRR)`, tol: g.tirr, unit: "λ", enabled: true });
        tde.push({ op: "TIND", ci, id, label: `${id} 折射率`, tol: g.tind, unit: "Δn", enabled: true });
        const radius = Math.abs(Number(c.r1 ?? c.R ?? 0));
        if (radius > 1e-3) tde.push({ op: "TRAD", ci, id, label: id + " 曲率半径", tol: Number((radius * g.tradPct / 100).toFixed(4)), unit: "mm", enabled: true });
      } else if (c.kind === "OBJECTIVE" || c.kind === "REAL_OBJECTIVE") {
        tde.push({ op: "TTHI", ci, id, label: id + " 物镜后间距", tol: g.air * 0.6, unit: "mm", enabled: true });
        tde.push({ op: "TEDY", ci, id, label: `${id} 物镜偏心`, tol: Number((g.dec * 0.6).toFixed(3)), unit: "mm", enabled: true });
        tde.push({ op: "TETX", ci, id, label: `${id} 物镜倾斜`, tol: Number((g.tilt * 0.6).toFixed(3)), unit: "°", enabled: true });
      } else if (c.kind === "WINDOW") {
        tde.push({ op: "TTHI_WIN", ci, id, label: `${id} 真空窗厚`, tol: g.win, unit: "mm", enabled: true });
        tde.push({ op: "TIRR", ci, id, label: `${id} 窗口面形(TIRR)`, tol: g.tirr, unit: "λ", enabled: true });
        tde.push({ op: "TETX", ci, id, label: `${id} 窗口倾斜`, tol: Number((g.tilt * 2.0).toFixed(3)), unit: "°", enabled: true });
        tde.push({ op: "TIND", ci, id, label: id + " 窗口折射率", tol: g.tind, unit: "Δn", enabled: true });
      } else if (c.kind === "PLATE") {
        tde.push({ op: "TIRR", ci, id, label: `${id} 基板面形`, tol: g.tirr, unit: "λ", enabled: true });
        tde.push({ op: "TETX", ci, id, label: `${id} 基板倾斜`, tol: Number((g.tilt * 1.5).toFixed(3)), unit: "°", enabled: true });
      }
    }
    return tde;
  }

  function resolveTdeList(design, gradeOrTde, deps) {
    const raw = Array.isArray(gradeOrTde) ? gradeOrTde : defaultTDE(design, gradeOrTde || "standard", deps);
    return raw.filter(it => it && it.enabled !== false && Number.isFinite(Number(it.tol)) && Number(it.tol) > 0)
      .map(it => ({ ...it, tol: Number(it.tol) }));
  }

  function applyPert(dObj, item, val, tirrAngle = 0, deps) {
    const c = dObj.components[item.ci];
    if (item.op === "TTHI") c.d = Math.max(0.2, Number(c.d || 0) + val);
    else if (item.op === "TTHI_WIN") c.t = Math.max(0.2, Number(deps.resolvePart(c).t ?? 4.0) + val);
    else if (item.op === "TRAD") c.deltaR = Number(c.deltaR || 0) + val;
    else if (item.op === "TIND") c.deltaN = Number(c.deltaN || 0) + val;
    else if (item.op === "TIRR") { c.tirrWaves = Number(c.tirrWaves || 0) + val; c.tirrAngle = tirrAngle; }
    else if (item.op === "TEDY") c.decenterY = Number(c.decenterY || 0) + val;
    else if (item.op === "TETX") c.tiltXDeg = Number(c.tiltXDeg || 0) + val;
  }

  function evalWithComp(trial, compensate = true, deps) {
    const trace = deps.firstField || deps.analyze;
    let a = trace(trial), travel = 0;
    const gap = trial.components.at(-2);
    if (!compensate || !gap) return {a, travel};
    // OPD variance is locally quadratic in axial defocus. Verify every candidate
    // by tracing it and keep the original position if no candidate improves it.
    const base = Number(gap.d ?? 0), lo = Math.max(-3, Math.min(0, 0.2 - base));
    const f0 = a.fields[0].opdRms ** 2;
    const probe = dz => {
      gap.d = base + dz;
      const b = trace(trial);
      if (b.fields[0].opdRms < a.fields[0].opdRms) {
        a = b;
        travel = dz;
      }
      return b.fields[0].opdRms ** 2;
    };
    const h = 0.001, x = lo <= -h ? -h : 2*h;
    const slopeX = (probe(x) - f0) / x, slopeH = (probe(h) - f0) / h;
    const curvature = (slopeH - slopeX) / (h - x);
    if (curvature > 0) probe(Math.max(lo, Math.min(3, (h - slopeH / curvature) / 2)));
    gap.d = base + travel;
    return { a, travel };
  }

  function runSensitivity(design, gradeOrTde = "standard", opts = {}, deps) {
    const compensate = opts.compensate !== false;
    const tde = resolveTdeList(design, gradeOrTde, deps);
    const nom = deps.analyze(design);
    const nomS = nom.fields[0].strehl, nomO = nom.fields[0].opdRms;
    const rows = tde.map(item => {
      const tM = clone(design), tP = clone(design);
      applyPert(tM, item, -item.tol, 0, deps);
      applyPert(tP, item, +item.tol, 0, deps);
      const rM = evalWithComp(tM, compensate, deps), rP = evalWithComp(tP, compensate, deps);
      const wS = Math.min(rM.a.fields[0].strehl, rP.a.fields[0].strehl);
      const wO = Math.max(rM.a.fields[0].opdRms, rP.a.fields[0].opdRms);
      return {
        ...item,
        worstStrehl: wS,
        deltaStrehl: Math.max(0, nomS - wS),
        deltaOpd: Math.max(0, wO - nomO),
        maxTravel: Math.max(Math.abs(rM.travel), Math.abs(rP.travel)),
      };
    });
    const rssOpd = Math.sqrt(rows.reduce((s, r) => s + r.deltaOpd * r.deltaOpd, 0));
    const estOpd = Math.sqrt(nomO * nomO + rssOpd * rssOpd);
    const estStrehl = Math.exp(-((2 * Math.PI * Math.min(estOpd, 1.5)) ** 2));
    const worstOffenders = rows.slice().sort((a, b) => (b.deltaOpd - a.deltaOpd) || (b.deltaStrehl - a.deltaStrehl));
    return { nominalStrehl: nomS, nominalOpd: nomO, rssOpd, estStrehl, compensate, rows, worstOffenders };
  }

  function runInverseSensitivity(design, gradeOrTde = "standard", maxDeltaOpd = 0.025, opts = {}, deps) {
    const compensate = opts.compensate !== false;
    const tde = resolveTdeList(design, gradeOrTde, deps);
    const nomO = deps.analyze(design).fields[0].opdRms;
    const targetO = nomO + maxDeltaOpd;
    const evalSigned = (item, v) => {
      const tr = clone(design);
      applyPert(tr, item, v, 0, deps);
      return evalWithComp(tr, compensate, deps).a.fields[0].opdRms;
    };
    const evalV = (item, v) => Math.max(evalSigned(item, v), evalSigned(item, -v));
    const out = tde.map(item => {
      const nt = Math.max(1e-5, item.tol);
      let lo = 0, hi = nt;
      for (let k = 0; k < 3; k++) {
        if (evalV(item, hi) >= targetO || hi >= nt * 10) break;
        lo = hi; hi = Math.min(nt * 10, hi * 2.5);
      }
      let allow = hi, capped = true;
      if (evalV(item, hi) >= targetO) {
        capped = false;
        for (let k = 0; k < 8; k++) {
          const mid = 0.5 * (lo + hi);
          if (evalV(item, mid) > targetO) hi = mid; else lo = mid;
        }
        allow = lo;
      }
      const ratio = allow / nt;
      return { ...item, allowable: allow, capped, ratio, status: ratio < 0.95 ? "需加严!" : (ratio > 1.5 ? "宽松" : "达标") };
    });
    out.sort((a, b) => a.ratio - b.ratio);
    return out;
  }

  function runMonteCarlo(design, gradeOrTde = "standard", nTrials = 40, seed = 42, opts = {}, deps) {
    const compensate = opts.compensate !== false;
    const tde = resolveTdeList(design, gradeOrTde, deps);
    const grade = typeof gradeOrTde === "string" ? gradeOrTde : "custom";
    let s = seed >>> 0;
    const rand = () => { s = (1664525 * s + 1013904223) >>> 0; return s / 4294967296; };
    const randNorm = () => {
      const u1 = Math.max(1e-7, rand()), u2 = rand();
      return Math.max(-1.25, Math.min(1.25, Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * 0.5));
    };
    const strehls = [], rmsList = [], travels = [];
    for (let t = 0; t < nTrials; t++) {
      const trial = clone(design);
      for (const item of tde) {
        const v = randNorm() * item.tol;
        applyPert(trial, item, v, item.op === "TIRR" ? rand() * Math.PI : 0, deps);
      }
      const { a, travel } = evalWithComp(trial, compensate && tde.length > 0, deps);
      strehls.push(a.fields[0].strehl);
      rmsList.push(a.fields[0].rmsUm);
      travels.push(Math.abs(travel));
    }
    const sSort = strehls.slice().sort((a, b) => a - b);
    const rSort = rmsList.slice().sort((a, b) => a - b);
    const tSort = travels.slice().sort((a, b) => a - b);
    const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor((arr.length - 1) * p)))];
    return {
      nTrials, grade, compensate, strehls, rmsList, travels,
      strehlMin: sSort[0] ?? 0,
      strehlMedian: pct(sSort, 0.5),
      strehlP10: pct(sSort, 0.10),
      strehlP05: pct(sSort, 0.05),
      rmsP95: pct(rSort, 0.95),
      travelP95: pct(tSort, 0.95),
      travelMax: tSort[tSort.length - 1] ?? 0,
      yieldS80: (strehls.filter(v => v >= 0.8).length / nTrials) * 100,
      yieldS85: (strehls.filter(v => v >= 0.85).length / nTrials) * 100,
    };
  }

  function renderMonteCarloHistSVG(mc) {
    const W = 760, H = 210, padT = 34, padB = 34, padL = 46, padR = 24;
    const bins = 16, lo = Math.min(0.4, Math.floor(Math.min(...mc.strehls, 0.75) * 10) / 10), hi = 1.0;
    const counts = new Array(bins).fill(0);
    const span = Math.max(0.05, hi - lo);
    for (const v of mc.strehls) {
      const idx = Math.min(bins - 1, Math.max(0, Math.floor(((v - lo) / span) * bins)));
      counts[idx]++;
    }
    const maxC = Math.max(1, ...counts);
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const barW = plotW / bins;
    const xOf = v => padL + Math.max(0, Math.min(1, (v - lo) / span)) * plotW;
    const out = [`<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="蒙特卡洛 Strehl 良率直方图">`];
    out.push(`<rect width="${W}" height="${H}" fill="#fff" stroke="#cfd6df"/>`);
    out.push(`<text x="14" y="20" font-size="10.5" fill="#1d3d4e" font-weight="600">蒙特卡洛 Strehl 分布 (N=${mc.nTrials} · ${mc.compensate ? "含调焦补偿" : "无补偿"}) · 良率(S≥0.80)=${mc.yieldS80.toFixed(1)}% · 中位=${mc.strehlMedian.toFixed(3)} · P05=${mc.strehlP05.toFixed(3)}</text>`);
    out.push(`<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#f9fbfd" stroke="#c8d4de"/>`);
    for (let i = 0; i < bins; i++) {
      const c = counts[i];
      if (!c) continue;
      const binMid = lo + ((i + 0.5) / bins) * span;
      const bh = (c / maxC) * (plotH - 6);
      const bx = padL + i * barW + 2, by = padT + plotH - bh;
      const col = binMid >= 0.8 ? "#0a7c72" : "#c83c2c";
      out.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${Math.max(2, barW - 4).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${col}" fill-opacity="0.82"/>`);
      out.push(`<text x="${(bx + (barW - 4) / 2).toFixed(1)}" y="${(by - 3).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="#3a5562">${c}</text>`);
    }
    if (0.8 >= lo && 0.8 <= hi) {
      const x80 = xOf(0.8);
      out.push(`<path d="M${x80.toFixed(1)} ${padT}V${padT + plotH}" stroke="#b91c1c" stroke-width="1.5" stroke-dasharray="4 3"/>`);
      out.push(`<text x="${(x80 + 4).toFixed(1)}" y="${padT + 12}" font-size="9.5" fill="#b91c1c" font-weight="600">S = 0.80 衍射极限</text>`);
    }
    const xMed = xOf(mc.strehlMedian);
    out.push(`<path d="M${xMed.toFixed(1)} ${padT}V${padT + plotH}" stroke="#124d99" stroke-width="1.3" stroke-dasharray="2 2"/>`);
    for (let k = 0; k <= 5; k++) {
      const v = lo + (span * k) / 5;
      const x = padL + (plotW * k) / 5;
      out.push(`<text x="${x.toFixed(1)}" y="${padT + plotH + 15}" text-anchor="middle" font-size="9.5" fill="#385263">${v.toFixed(2)}</text>`);
    }
    out.push(`<text x="${padL + plotW / 2}" y="${H - 5}" text-anchor="middle" font-size="10" fill="#2c4557">首视场 Strehl 比 · 调焦补偿行程 P95=${(mc.travelP95 * 1e3).toFixed(1)} µm (最大 ${(mc.travelMax * 1e3).toFixed(1)} µm)</text>`);
    out.push(`<text x="${padL - 8}" y="${padT + 8}" text-anchor="end" font-size="9" fill="#4f6778">${maxC}</text>`);
    out.push(`<text x="${padL - 8}" y="${padT + plotH}" text-anchor="end" font-size="9" fill="#4f6778">0</text>`);
    out.push("</svg>");
    return out.join("");
  }

  function toleranceCsv(sens, inv, mc) {
    const lines = [
      "SECTION,OP,COMPONENT,LABEL,TOL,UNIT,DELTA_OPD_WAVES,DELTA_STREHL,WORST_STREHL,ALLOWABLE,STATUS",
      ...sens.worstOffenders.map(r => {
        const iv = inv.find(x => x.op === r.op && x.ci === r.ci);
        return [
          "SENSITIVITY", r.op, r.id, `"${r.label}"`, r.tol, r.unit,
          r.deltaOpd.toFixed(6), r.deltaStrehl.toFixed(6), r.worstStrehl.toFixed(6),
          iv ? iv.allowable.toPrecision(5) : "", iv ? `"${iv.status}"` : "",
        ].join(",");
      }),
      "",
      "SECTION,TRIAL,STREHL,RMS_UM,COMP_TRAVEL_MM",
      ...mc.strehls.map((s, idx) => ["MONTE_CARLO", idx + 1, s.toFixed(6), mc.rmsList[idx].toFixed(4), (mc.travels?.[idx] ?? 0).toFixed(6)].join(",")),
    ];
    return lines.join("\r\n") + "\r\n";
  }

  // 2025 Tolerance-Aware Desensitized Optimization (minimizes Nominal + Alignment Sensitivity RSS).
  function optimizeDesensitized(design, deps) {
    const out = clone(design);
    const varIndices = deps.variableGaps(out);
    if (!varIndices.length) throw Error("未选择优化间距，请在镜头表勾选优化 V");
    const merit = (dList) => {
      varIndices.forEach((ci, k) => { out.components[ci].d = Math.max(0.5, dList[k]); });
      return deps.optimizationMerit(out, deps.analyze(out), "sensitivity").cost;
    };
    const cur = varIndices.map(ci => Math.max(0.5, Number(out.components[ci].d ?? 0)));
    const steps = cur.map(v => Math.max(0.05, Math.min(4.0, v * 0.015)));
    let bestCost = merit(cur);
    for (let iter = 0; iter < 18; iter++) {
      for (let k = cur.length - 1; k >= 0; k--) {
        let moved = false;
        for (const dir of [-1, 1]) {
          const cand = cur.slice();
          cand[k] = Math.max(0.5, cand[k] + dir * steps[k]);
          const cv = merit(cand);
          if (cv < bestCost - 1e-9) { cur[k] = cand[k]; bestCost = cv; moved = true; }
        }
        if (!moved) steps[k] *= 0.45;
      }
      if (Math.max(...steps) < 1e-4) break;
    }
    varIndices.forEach((ci, k) => { out.components[ci].d = Number(cur[k].toFixed(6)); });
    return { design: out, analysis: deps.analyze(out) };
  }

  function renderSensitivitySVG(sens) {
    const top = sens.worstOffenders.slice(0, 7);
    const W = 760, rowH = 26, padT = 32, padB = 26, padL = 185, padR = 68;
    const H = padT + top.length * rowH + padB;
    const maxV = Math.max(0.01, ...top.map(r => r.deltaOpd)) * 1.15;
    const out = [`<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Worst Offenders 公差灵敏度排行">`];
    out.push(`<rect width="${W}" height="${H}" fill="#fff" stroke="#cfd6df"/>`);
    out.push(`<text x="14" y="19" font-size="10.5" fill="#1d3d4e" font-weight="600">Worst Offenders 灵敏度排行 (Top-7) · 名义 Strehl=${sens.nominalStrehl.toFixed(3)} → RSS 预估=${sens.estStrehl.toFixed(3)}</text>`);
    top.forEach((r, i) => {
      const y = padT + i * rowH;
      const bw = Math.max(2, (r.deltaOpd / maxV) * (W - padL - padR));
      const col = r.deltaOpd > 0.04 ? "#c22525" : (r.deltaOpd > 0.015 ? "#d97706" : "#0a7c72");
      out.push(`<text x="${padL - 8}" y="${y + 15}" text-anchor="end" font-size="10" fill="#244252">${esc(r.label)} (±${r.tol}${esc(r.unit)})</text>`);
      out.push(`<rect x="${padL}" y="${y + 4}" width="${bw.toFixed(1)}" height="15" rx="3" fill="${col}" fill-opacity="0.86"/>`);
      out.push(`<text x="${(padL + bw + 6).toFixed(1)}" y="${y + 15}" font-size="9.5" fill="#3a5562">${r.deltaOpd.toFixed(3)}λ (ΔS=-${r.deltaStrehl.toFixed(3)})</text>`);
    });
    out.push("</svg>");
    return out.join("");
  }

  return {
    TOL_GRADES, defaultTDE, resolveTdeList, applyPert, evalWithComp,
    runSensitivity, runInverseSensitivity, runMonteCarlo,
    renderMonteCarloHistSVG, toleranceCsv, optimizeDesensitized, renderSensitivitySVG,
  };
})();
if (typeof module !== "undefined") module.exports = OpticsTolerance;
