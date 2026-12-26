/* Zemax OpticStudio sequential (.zmx) reader/writer with CRC-protected project notes.
 * Runs identically in the browser and Node.js with zero external dependencies. */
"use strict";
const OpticsZmx = (() => {
  const { GLASS } =
    typeof module !== "undefined" ? require("./catalog.js") : OpticsCatalog;
  const { refractiveIndex, withCustomGlasses } =
    typeof module !== "undefined" ? require("./glass.js") : OpticsGlass;

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  // A NOTE extension preserves project-only physics. External readers use the
  // sequential surfaces; CRC-32 detects stale notes after edits to that body.
  function snapshotDesign(design, resolvePart) {
    return clone({ ...design, components: design.components.map(resolvePart) });
  }

  function noteCheck(lines, payload) {
    const body = lines.map(s => s.trim()).filter(s => s && !/^NOTE\s/i.test(s)).join("\n");
    let crc = 0xffffffff;
    for (const byte of new TextEncoder().encode(body + "\n" + payload)) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
  }

  function projectNotes(design, lines, resolvePart) {
    const bytes = new TextEncoder().encode(JSON.stringify(snapshotDesign(design, resolvePart)));
    const payload = btoa(Array.from(bytes, b => String.fromCharCode(b)).join(""));
    const chunks = payload.match(/.{1,160}/g) || [];
    return [
      "NOTE 0 OpticsDraw: ideal objectives use PARAXIAL and omit tolerances. Use project JSON for the full model.",
      "NOTE 1 ODX1 " + noteCheck(lines, payload),
      ...chunks.map((s, i) => "NOTE " + (i + 2) + " ODX+ " + s),
    ];
  }

  function readProjectNotes(lines) {
    const records = lines.map(s => s.trim().match(/^NOTE\s+\d+\s+ODX([1+])\s+(\S+)$/)).filter(Boolean);
    if (!records.length) return null;
    const payload = records.slice(1).map(m => m[2]).join("");
    if (records[0][1] !== "1" || noteCheck(lines, payload) !== records[0][2]) return null;
    const bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
    const design = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(design.components)) throw Error("无效的光路设计附注");
    return design;
  }

  function toZmx(design, includeProject, deps) {
    return withCustomGlasses(design?.customGlasses, () => {
      const surfs = deps.expandSurfaces(design);
      const wInfo = deps.resolveWavelengths(design);
      const ap = deps.resolveAperture(design, surfs, wInfo.primaryNm);
      const fList = deps.resolveFields(design);
      const hasVig = fList.some(f => Math.abs(f.vdx) > 1e-9 || Math.abs(f.vdy) > 1e-9 || Math.abs(f.vcx) > 1e-9 || Math.abs(f.vcy) > 1e-9);
      const lines = [
        "VERS 240101 100 12345",
        "MODE SEQ",
        `NAME ${design.name || "ColdAtom_Optics"}`,
        "UNIT MM X W X CM MR CPMM",
        ap.apertureType === "float_stop" ? "FLOA" : `ENPD ${ap.epdMm.toFixed(4)}`,
        `APTP ${ap.apodization === "uniform" ? 0 : 1}`,
        `APOD ${ap.apodFactor.toFixed(6)}`,
        `FTYP 0 0 ${fList.length} ${wInfo.list.length} 0 0 0`,
        "XFLN " + fList.map(f => Number(f.x).toFixed(4)).join(" "),
        "YFLN " + fList.map(f => Number(f.y).toFixed(4)).join(" "),
        "FWGN " + fList.map(f => Number(f.weight).toFixed(4)).join(" "),
        ...(hasVig ? [
          "VDXN " + fList.map(f => Number(f.vdx).toFixed(6)).join(" "),
          "VDYN " + fList.map(f => Number(f.vdy).toFixed(6)).join(" "),
          "VCXN " + fList.map(f => Number(f.vcx).toFixed(6)).join(" "),
          "VCYN " + fList.map(f => Number(f.vcy).toFixed(6)).join(" "),
        ] : []),
      ];
      wInfo.list.forEach((w, i) => {
        lines.push(`WAVM ${i + 1} ${(w.nm * 1e-3).toFixed(6)} ${Number(w.weight).toFixed(4)}`);
      });
      lines.push(`PWAV ${wInfo.primaryIndex + 1}`, "GCAT SCHOTT MISC INFRARED");
      const noteIndex = lines.length;
      lines.push("SURF 0", "  TYPE STANDARD", "  CURV 0.0", "  DISZ INFINITY", "  DIAM 0.0");
      surfs.forEach((s, i) => {
        const idx = i + 1;
        lines.push(`SURF ${idx}`);
        if (s.isStop) lines.push("  STOP");
        const zType = (s.surfType === "OBJECTIVE" || s.surfType === "PARAXIAL") ? "PARAXIAL" : (s.surfType === "EVENASPH" ? "EVENASPH" : "STANDARD");
        lines.push(`  TYPE ${zType}`);
        lines.push(`  COMM ${s.id} ${s.part || s.label}`.trim());
        const curv = Math.abs(s.R || 0) > 1e-9 ? (1.0 / s.R).toExponential(12) : "0.0";
        lines.push(`  CURV ${curv}`);
        lines.push(`  DISZ ${Number(s.d || 0).toFixed(9)}`);
        if (s.glass && s.glass !== "AIR") {
          const nd = refractiveIndex(s.glass, 587.5618);
          const nf = refractiveIndex(s.glass, 486.1327);
          const nc = refractiveIndex(s.glass, 656.2725);
          const vd = (nd - 1) / Math.max(1e-6, nf - nc);
          lines.push(`  GLAS ${s.glass} 0 0 ${nd.toFixed(6)} ${vd.toFixed(3)} 0`);
        }
        if (zType === "PARAXIAL") lines.push(`  PARM 1 ${Number(s.f || 20).toFixed(4)}`);
        if (s.conic) lines.push(`  CONI ${Number(s.conic).toFixed(6)}`);
        if (zType === "EVENASPH") (s.asphere || []).forEach((a, k) => lines.push("  PARM " + (k + 2) + " " + a.toExponential(12)));
        lines.push(`  DIAM ${Number(s.ca || 12).toFixed(3)}`);
      });
      if (includeProject) lines.splice(noteIndex, 0, ...projectNotes(design, lines, deps.resolvePart));
      return lines.join("\n") + "\n";
    });
  }

  function fromZmx(text, fallbackName, knownCustomGlasses, deps) {
    return withCustomGlasses(knownCustomGlasses, () => {
      const clean = String(text || "").replace(/^\uFEFF/, "").replace(/\0/g, "");
      const lines = clean.split(/\r?\n/);
      const saved = readProjectNotes(lines);
      if (saved) return saved;
      const importWarnings = ["仅导入序列表面。物镜窗补、光束参数和公差可能缺失，请核对后再使用。"];
      if (lines.some(s => s.includes(" ODX1 "))) importWarnings.unshift("表面数据或附注有修改，未套用原设计快照");
      let name = fallbackName || "导入的 Zemax 光路";
      let enpd = null, isFloat = false, aptp = null, apodG = null;
      const waveMap = new Map();
      let pwav = 1;
      let xFields = [], yFields = [], fWeights = [];
      let vdxList = [], vdyList = [], vcxList = [], vcyList = [];
      const rawSurfs = [];
      let cur = null;

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const parts = line.split(/\s+/);
        const kw = parts[0].toUpperCase();
        if (kw === "UNIT" && parts[1]?.toUpperCase() !== "MM") throw Error("仅支持毫米 (MM) 处方");
        if (kw === "MODE" && parts[1]?.toUpperCase() !== "SEQ") throw Error("仅支持顺序光路 (SEQ)");
        if (kw === "FTYP" && Number(parts[1]) !== 0) throw Error("目前仅支持角度视场，请检查 FTYP");
        if (kw === "NAME") name = line.slice(4).trim() || name;
        else if (kw === "ENPD") { const v = Number(parts[1]); if (Number.isFinite(v) && v > 0) enpd = v; }
        else if (kw === "FLOA") isFloat = true;
        else if (kw === "APTP") aptp = Number(parts[1]);
        else if (kw === "APOD") apodG = Number(parts[1]);
        else if (kw === "PWAV") { const idx = Number(parts[1]); if (Number.isInteger(idx) && idx >= 1) pwav = idx; }
        else if (kw === "WAVM") {
          const slot = Number(parts[1]), wUm = Number(parts[2]), wgt = parts.length > 3 ? Number(parts[3]) : 1;
          if (Number.isInteger(slot) && slot >= 1 && wUm > 0.1 && wUm < 20)
            waveMap.set(slot, { nm: Number((wUm * 1000).toFixed(9)), weight: Number.isFinite(wgt) && wgt >= 0 ? wgt : 1 });
        } else if (kw === "XFLN") {
          xFields = parts.slice(1).map(Number).filter(Number.isFinite);
        } else if (kw === "YFLN") {
          yFields = parts.slice(1).map(Number).filter(Number.isFinite);
        } else if (kw === "FWGN") {
          fWeights = parts.slice(1).map(Number).filter(Number.isFinite);
        } else if (kw === "VDXN") {
          vdxList = parts.slice(1).map(Number).filter(Number.isFinite);
        } else if (kw === "VDYN") {
          vdyList = parts.slice(1).map(Number).filter(Number.isFinite);
        } else if (kw === "VCXN") {
          vcxList = parts.slice(1).map(Number).filter(Number.isFinite);
        } else if (kw === "VCYN") {
          vcyList = parts.slice(1).map(Number).filter(Number.isFinite);
        } else if (kw === "SURF") {
          cur = { idx: Number(parts[1]), type: "STANDARD", curv: 0, disz: 0, glass: "AIR", diam: 12.7, comm: "", conic: 0, stop: false, params: {} };
          rawSurfs.push(cur);
        } else if (cur) {
          if (kw === "TYPE") cur.type = parts[1].toUpperCase();
          else if (kw === "CURV") cur.curv = Number(parts[1]) || 0;
          else if (kw === "DISZ") cur.disz = /^INF/i.test(parts[1]) ? Infinity : (Number(parts[1]) || 0);
          else if (kw === "GLAS") cur.glass = parts[1].toUpperCase();
          else if (kw === "DIAM") cur.diam = Number(parts[1]) || cur.diam;
          else if (kw === "CONI") cur.conic = Number(parts[1]) || 0;
          else if (kw === "COMM") cur.comm = line.slice(4).trim();
          else if (kw === "STOP") cur.stop = true;
          else if (kw === "PARM") cur.params[Number(parts[1])] = Number(parts[2]);
        }
      }
      const usable = rawSurfs.filter((s, idx) => !(idx === 0 && !Number.isFinite(s.disz)));
      if (usable.length < 2) throw Error("未在 .zmx 中解析到有效序列光学表面");

      const waveSlots = [...waveMap.entries()].sort((a, b) => a[0] - b[0]);
      const wavelengths = waveSlots.length
        ? waveSlots.map(([slot, w]) => ({ nm: w.nm, weight: w.weight, primary: slot === pwav }))
        : [{ nm: 813, weight: 1, primary: true }];
      if (!wavelengths.some(w => w.primary)) wavelengths[0].primary = true;
      const priWave = wavelengths.find(w => w.primary).nm;
      const secWave = wavelengths.find(w => !w.primary && Math.abs(w.nm - priWave) > 1e-9)?.nm || 0;

      const components = usable.map((s, idx) => {
        if (!["STANDARD", "PARAXIAL", "EVENASPH"].includes(s.type)) throw Error("尚不支持表面类型 " + s.type);
        if (s.type === "EVENASPH" && Object.keys(s.params).some(k => (+k < 2 || +k > 9) && s.params[k]))
          throw Error("仅支持 A4 至 A18 偶次非球面系数");
        refractiveIndex(s.glass, priWave);
        const isLast = idx === usable.length - 1;
        const d = Number.isFinite(s.disz) ? s.disz : 0;
        const id = (s.comm.split(/\s+/)[0] || (isLast ? "IMG" : (s.stop ? "STOP" : "S" + (idx + 1)))).replace(/[^A-Za-z0-9_]/g, "") || ("S" + (idx + 1));
        if (isLast) return { id, kind: "IMAGE", label: s.comm || "像面", ca: s.diam || 10, d: 0 };
        if (s.type === "PARAXIAL") {
          return { id, kind: "PARAXIAL", label: s.comm || "近轴透镜", f: s.params[1] || 100, ca: s.diam || 12.7, d, varD: idx === usable.length - 2, ...(s.stop ? { isStop: true } : {}) };
        }
        if (s.stop && Math.abs(s.curv) < 1e-9 && s.glass === "AIR" && Math.abs(s.conic) < 1e-12 && s.type === "STANDARD") {
          return { id, kind: "STOP", label: s.comm || "孔径光阑", ca: s.diam || 10, d, varD: false, isStop: true };
        }
        return {
          id, kind: "SURFACE", surfType: s.type,
          asphere: s.type === "EVENASPH" ? Array.from({ length: Math.min(8, Math.max(0, ...Object.keys(s.params).map(k => +k - 1))) }, (_, i) => s.params[i + 2] || 0) : [],
          label: s.comm || `表面 ${idx + 1}`,
          R: Math.abs(s.curv) > 1e-12 ? 1 / s.curv : 0,
          d, glass: s.glass || "AIR", ca: s.diam || 12.7, conic: s.conic || 0,
          ...(s.stop ? { isStop: true } : {}),
          varD: idx === usable.length - 2,
        };
      });

      const nFields = Math.max(xFields.length, yFields.length);
      const fields = nFields
        ? Array.from({ length: nFields }, (_, i) => ({
            x: xFields[i] ?? 0,
            y: yFields[i] ?? 0,
            weight: Number.isFinite(fWeights[i]) && fWeights[i] >= 0 ? fWeights[i] : 1,
            vdx: Number.isFinite(vdxList[i]) ? vdxList[i] : 0,
            vdy: Number.isFinite(vdyList[i]) ? vdyList[i] : 0,
            vcx: Number.isFinite(vcxList[i]) ? vcxList[i] : 0,
            vcy: Number.isFinite(vcyList[i]) ? vcyList[i] : 0,
          }))
        : [{ x: 0, y: 0, weight: 1, vdx: 0, vdy: 0, vcx: 0, vcy: 0 }, { x: 0, y: 0.5, weight: 1, vdx: 0, vdy: 0, vcx: 0, vcy: 0 }, { x: 0, y: 1.0, weight: 1, vdx: 0, vdy: 0, vcx: 0, vcy: 0 }];
      const fieldsDeg = fields.map(f => Math.abs(f.x) <= 1e-9 ? f.y : Number(Math.hypot(f.x, f.y).toFixed(6)));
      const apertureType = isFloat ? "float_stop" : (enpd != null ? "epd" : "gaussian");
      const tmpSurfs = deps.expandSurfaces({ components });
      const tmpEp = deps.paraxialEntrancePupil(tmpSurfs, priWave);
      const stopCa = tmpSurfs[tmpEp.stopIndex]?.ca || 10;
      const rEff = isFloat ? (Math.abs(tmpEp.epMag) * stopCa) : ((enpd || 6.0) / 2);
      const apodization = aptp === 0 ? "uniform" : "gaussian";
      const w0Val = (apodization === "gaussian" && Number.isFinite(apodG) && apodG > 0)
        ? Number((rEff / Math.sqrt(apodG)).toFixed(6))
        : Number(Math.max(0.2, rEff / 1.25).toFixed(4));

      const usedCustom = {};
      if (knownCustomGlasses) {
        for (const s of usable) {
          const gKey = String(s.glass || "AIR").trim().toUpperCase();
          if (!GLASS[gKey] && knownCustomGlasses[gKey]) usedCustom[gKey] = clone(knownCustomGlasses[gKey]);
        }
      }
      const out = {
        name, importWarnings,
        role: "",
        wave: priWave,
        wave2: secWave,
        wavelengths,
        apertureType,
        apodization,
        w0: w0Val,
        z0: 0,
        m2: 1.0,
        powerMw: 1.5,
        fields,
        fieldsDeg,
        note: "从 Zemax .zmx 导入的序列光学系统。",
        ...(Object.keys(usedCustom).length ? { customGlasses: usedCustom } : {}),
        components,
      };
      if (enpd != null) out.epdMm = enpd;
      return out;
    });
  }

  return { snapshotDesign, toZmx, fromZmx };
})();
if (typeof module !== "undefined") module.exports = OpticsZmx;
