/* Interactive Zemax-style Cold-Atom Optical Design UI Controller */
"use strict";
(() => {
  if (typeof OpticsDesign === "undefined") return;
  const D = OpticsDesign;
  const $ = id => document.getElementById(id);
  const designKey = "optics-design-v1";

  let curDesign = null;
  let curAnalysis = null;
  let curReport = null, designRevision = 0;
  let bridgeReady = "", bridgeBusy = false, bridgeHasOptiland = false;
  let lastGood = null;
  let showSurfaces = false;
  let showVig = false;
  let openAsphSurf = null;
  let selected = 0, selectedSurface = null;
  const undo = [], redo = [];
  const refKey = "optics-design-ref-v1";
  let baseline = null, proposal = null, scan = null;
  let wheelAt = 0;
  const mm = value => Number(Number(value).toFixed(8)).toString();
  const step = () => Number($("dStep").value);
  const selectedGap = () => Number(curDesign.components[selected]?.d ?? 0);

  function message(text="", ok=false) {
    const box=$("dMessage");
    box.hidden=!text;
    box.textContent=text;
    box.toggleAttribute("data-ok",ok);
  }

  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const formattedLabel=value=>esc(value).replace(/([_^])\{([^{}]+)\}/g,(_,mark,text)=>
    mark==="^"?"<sup>"+text+"</sup>":"<sub>"+text+"</sub>");

  // Changes in the workspace (colours, panes, ribbon) never modify the prescription.
  const ribbon=$("dRibbon");
  const drawings={
    panes:"M2 3h20v18H2z M2 8h20M8 8v13M4 12h2m-2 4h2",
    aperture:"M12 2a10 10 0 1 1-.01 0M12 2l6 12m-1-10L8 18m14-6H9M5 5l1 13m-1-2h13",
    wave:"M2 12Q7 -6 12 12T22 12M2 19h20",
    fields:"M12 2v20M2 12h20M12 5a7 7 0 1 0 .1 0M12 9a3 3 0 1 0 .1 0",
    lens:"M8 2Q2 12 8 22Q14 12 8 2M16 2Q11 12 16 22Q21 12 16 2M1 12h22",
    paper:"M5 2h10l5 5v15H5z M15 2v6h5M8 14l3-3 3 4 3-2M8 18h9",
    focus:"M2 4h5l14 8L7 20H2M7 2Q2 12 7 22Q12 12 7 2M2 12h20M21 6v12",
    relay:"M5 2v20M19 2v20M1 6h4l14 12h4M1 18h4L19 6h4",
    rays:"M2 3Q12 20 22 12M2 21Q12 4 22 12M1 12h22",
    bars:"M2 2v19h20M6 17v-5h2v5zM12 17V4h2v13zM18 17V8h2v9z",
    variable:"M2 3h20v18H2zM2 8h20M8 8v13M11 12l3 6 5-7",
    lock:"M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3M12 14v3"
  };
  for(const btn of ribbon.querySelectorAll("[data-icon]")){
    btn.insertAdjacentHTML("afterbegin",'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="'+drawings[btn.dataset.icon]+'"/></svg>');
  }
  function explorer(open) {
    $("designMode").classList.toggle("no-explorer",!open);
    $("dExplorerToggle").setAttribute("aria-pressed",String(open));
  }
  $("dExplorerToggle").onclick=()=>explorer($("designMode").classList.contains("no-explorer"));
  if(window.matchMedia("(max-width: 760px)").matches) explorer(false);
  function enlarge(on) {
    $("dResults").parentElement.classList.toggle("enlarged",on);
    $("dEnlarge").setAttribute("aria-pressed",String(on));
    $("dEnlarge").textContent=on?"还原":"放大";
    $("dEnlarge").title=on?"还原分析窗口":"放大分析窗口";
  }
  $("dEnlarge").onclick=()=>enlarge($("dEnlarge").getAttribute("aria-pressed")!=="true");
  const imageQuality=OpticsAnalysisUI.mount(dlFile);
  const wavefrontSuite=OpticsAnalysisUI.mountWavefront(dlFile);
  function setView(name) {
    for(const node of $("dView").querySelectorAll("[data-pane]")) node.hidden=node.dataset.pane!==name;
    for(const btn of $("dResults").querySelectorAll("[data-view]"))
      btn.setAttribute("aria-pressed",String(btn.dataset.view===name));
    $("dView").scrollTop=0;
    const refA = $("dCompare").checked && baseline ? baseline.analysis : null;
    imageQuality.refresh(curAnalysis,refA);
    wavefrontSuite.refresh(curAnalysis,refA);
  }
  function optionalView(name,visible) {
    const btn=$("dResults").querySelector('[data-view="'+name+'"]');
    btn.hidden=!visible;
    if(visible) setView(name);
    else if(btn.getAttribute("aria-pressed")==="true") setView("summary");
  }
  $("dResults").querySelectorAll("[data-view]").forEach(btn=>btn.onclick=()=>setView(btn.dataset.view));
  ribbon.querySelectorAll("[data-group]").forEach(btn=>btn.onclick=()=>{
    ribbon.querySelectorAll("[data-group]").forEach(tab=>tab.setAttribute("aria-pressed",String(btn===tab)));
    ribbon.querySelectorAll("[data-tools]").forEach(strip=>strip.hidden=strip.dataset.tools!==btn.dataset.group);
    if(btn.dataset.group==="setup") explorer(true);
    if(btn.dataset.group==="tolerance") setView("tol");
  });
  ribbon.querySelectorAll("[data-system]").forEach(btn=>btn.onclick=()=>{
    explorer(true);
    const field=$(btn.dataset.system);
    field.open=true;
    field.scrollIntoView({block:"nearest"});
    field.querySelector("input,select")?.focus({preventScroll:true});
  });
  ribbon.querySelectorAll("[data-curve]").forEach(btn=>btn.onclick=()=>{
    $("dIQMode").value=btn.dataset.curve;
    enlarge(true);
    setView("curves");
    $("dResults").scrollIntoView({block:"nearest"});
  });
  ribbon.querySelectorAll("[data-open]").forEach(btn=>btn.onclick=()=>{
    if(btn.dataset.open==="summary") enlarge(false);
    setView(btn.dataset.open);
    $("dResults").scrollIntoView({block:"nearest"});
  });
  $("dPsfShortcut").onclick=()=>{setView("summary");$("dCheckPsf").click();};
  $("dTolShortcut").onclick=()=>{setView("tol");$("dRunTol").click();};
  $("dRayMode").onchange=()=>renderAnalysis(curDesign,curAnalysis);
  if ($("dShowGhosts")) $("dShowGhosts").onchange=()=>renderAnalysis(curDesign,curAnalysis);
  if ($("dExportCalib")) $("dExportCalib").onclick=()=>{
    if (!curReport?.array) return;
    try {
      D.checkReportDesign(curReport, curDesign);
      const cal = D.buildSlmAodCalibration(curReport);
      dlFile("\ufeff" + D.slmAodCalibrationCsv(cal), "slm-aod-calibration.csv", "text/csv;charset=utf-8");
    } catch (err) { message(err.message); }
  };

  function ensureDesignReady() {
    if (!curDesign) {
      try {
        const ref=JSON.parse(localStorage.getItem(refKey));
        if (ref?.components) baseline={design:ref, analysis:D.analyze(ref)};
      } catch { /* A damaged baseline must not block the working design. */ }
      try {
        const stored=JSON.parse(localStorage.getItem(designKey));
        if(stored?.components)install(stored);
      } catch { /* A stale draft must not prevent loading the built-in designs. */ }
      if(!curDesign)loadDesignPreset(Object.keys(D.PRESETS)[0]);
    }
    return { design: curDesign, analysis: curAnalysis, report: curReport };
  }

  function loadDesignObject(designObj, bannerText="") {
    if (!designObj?.components) return false;
    ensureDesignReady();
    const curSnap = curDesign ? JSON.stringify(D.snapshotDesign(curDesign)) : null;
    const nextSnap = JSON.stringify(D.snapshotDesign(designObj));
    if (curSnap !== nextSnap) {
      install(JSON.parse(JSON.stringify(designObj)), true);
    }
    if (bannerText) message(bannerText, true);
    return true;
  }

  function setMode(mode) {
    const isDesign = mode === "design";
    $("drawMode").hidden = isDesign;
    $("designMode").hidden = !isDesign;
    $("drawActions").hidden = isDesign;
    $("designActions").hidden = !isDesign;
    $("tabDesign").setAttribute("aria-selected",String(isDesign));
    $("tabDraw").setAttribute("aria-selected",String(!isDesign));
    $("tabDraw").classList.toggle("active", !isDesign);
    $("tabDesign").classList.toggle("active", isDesign);
    if (isDesign && !curDesign) ensureDesignReady();
    if (!isDesign) window.__opticsDrawUI?.updateLinkBar?.();
  }

  function install(design, record=true, index=null, preserveCurve=false) {
    const analysis=D.analyze(design);
    curDesign=design;
    const previous=selected;
    selected = index ?? D.variableGaps(design).at(-1) ?? Math.max(0, design.components.length-2);
    selected = Math.min(selected, design.components.length-1);
    if (record && !preserveCurve) imageQuality.resetSelection();
    recalc(analysis,{record,previous});
    // History restores the prescription. Keep the active curve and cursor
    // available so a lens edit can be compared by undoing and redoing.
    if ((record && !preserveCurve) || $("dIQPane").hidden) {
      setView("summary");
      enlarge(false);
      $("dLensScroll").scrollTop=0;
    }
  }

  function loadDesignPreset(name) {
    const p = D.PRESETS[name];
    if (!p) return;
    install(JSON.parse(JSON.stringify(p)));
  }

  function syncWaveFieldsOnDesign(list) {
    curDesign.wavelengths = list.map(w => ({ nm: w.nm, weight: w.weight, primary: Boolean(w.primary) }));
    const pri = curDesign.wavelengths.find(w => w.primary) || curDesign.wavelengths[0];
    pri.primary = true;
    const sec = curDesign.wavelengths.find(w => !w.primary && Math.abs(w.nm - pri.nm) > 1e-9);
    curDesign.wave = pri.nm;
    curDesign.wave2 = sec ? sec.nm : 0;
  }

  function syncFieldListOnDesign(list) {
    curDesign.fields = list.map(f => ({
      x: Number(f.x) || 0,
      y: Number(f.y) || 0,
      weight: Number(f.weight ?? 1),
      vdx: Number(f.vdx) || 0,
      vdy: Number(f.vdy) || 0,
      vcx: Number(f.vcx) || 0,
      vcy: Number(f.vcy) || 0,
    }));
    curDesign.fieldsDeg = curDesign.fields.map(f =>
      Math.abs(f.x) <= 1e-9 ? f.y : Number(Math.hypot(f.x, f.y).toFixed(6))
    );
  }

  function syncInputsFromDesign() {
    if (!curDesign) return;
    const named=Object.hasOwn(D.PRESETS,curDesign.name);
    custom.textContent=named?"外部设计":(curDesign.name||"外部设计");
    $("dPreset").value=named?curDesign.name:"";
    const ap = curAnalysis.aperture;
    const wInfo = curAnalysis.wavelengths;
    const fDefs = curAnalysis.fieldDefs;

    $("dApType").value = ap.apertureType;
    $("dEpd").value = Number(ap.epdMm.toFixed(4));
    $("dEpd").disabled = ap.apertureType !== "epd";
    $("dApod").value = ap.apodization;
    $("dApodG").value = ap.apodization === "uniform" ? "0" : Number(ap.apodFactor.toFixed(4));
    $("dApodG").disabled = ap.apodization === "uniform";
    const stopMeta = ap.stopIndex > 0 ? ` · STO S${ap.stopIndex + 1} (z_EP ${ap.zEp >= 0 ? "+" : ""}${ap.zEp.toFixed(2)} mm)` : "";
    $("dApSummary").textContent = (ap.apodization === "uniform"
      ? `均匀入瞳 · EPD ${ap.epdMm.toFixed(2)} mm · 过瞳 100%`
      : `填充 f = ${ap.fill.toFixed(3)} · 过瞳 T = ${(ap.clipTransmission * 100).toFixed(2)}%`) + stopMeta;
    $("dW0").value = curDesign.w0 ?? 2.0;
    $("dZ0").value = curDesign.z0 ?? 0;
    $("dM2").value = curDesign.m2 ?? 1;
    $("dPower").value = curDesign.powerMw ?? 1.5;
    $("dPol").value = ap.polarization;
    $("dSpecies").value = ap.species;

    const wBody = $("dWaveBody");
    wBody.replaceChildren();
    wInfo.list.forEach((w, i) => {
      const tr = wBody.insertRow();
      const tdPri = tr.insertCell();
      const rad = document.createElement("input");
      rad.type = "radio"; rad.name = "dPrimaryWave"; rad.checked = w.primary;
      rad.setAttribute("aria-label", `设第 ${i + 1} 行 ${w.nm} nm 为主波长`);
      rad.onchange = () => {
        const next = wInfo.list.map((item, j) => ({ ...item, primary: j === i }));
        syncWaveFieldsOnDesign(next);
        recalc();
      };
      tdPri.append(rad);

      const tdNm = tr.insertCell();
      const inpNm = document.createElement("input");
      inpNm.type = "number"; inpNm.step = "any"; inpNm.min = "150"; inpNm.max = "20000";
      inpNm.value = w.nm;
      inpNm.setAttribute("aria-label", `波长 ${i + 1} (nm)`);
      inpNm.onchange = () => {
        const val = Math.max(150, Math.min(20000, Number(inpNm.value) || w.nm));
        const next = wInfo.list.map((item, j) => j === i ? { ...item, nm: val } : { ...item });
        syncWaveFieldsOnDesign(next);
        recalc();
      };
      tdNm.append(inpNm);

      const tdWgt = tr.insertCell();
      const inpW = document.createElement("input");
      inpW.type = "number"; inpW.step = "0.1"; inpW.min = "0"; inpW.value = w.weight;
      inpW.setAttribute("aria-label", `波长 ${i + 1} 权重`);
      inpW.onchange = () => {
        const val = Math.max(0, Number(inpW.value));
        const next = wInfo.list.map((item, j) => j === i ? { ...item, weight: Number.isFinite(val) ? val : 1 } : { ...item });
        syncWaveFieldsOnDesign(next);
        recalc();
      };
      tdWgt.append(inpW);

      const tdDel = tr.insertCell();
      const del = document.createElement("button");
      del.type = "button"; del.textContent = "×"; del.disabled = wInfo.list.length <= 1;
      del.setAttribute("aria-label", `删除第 ${i + 1} 行波长`);
      del.onclick = () => {
        const next = wInfo.list.filter((_, j) => j !== i).map(item => ({ ...item }));
        if (!next.some(item => item.primary)) next[0].primary = true;
        syncWaveFieldsOnDesign(next);
        recalc();
      };
      tdDel.append(del);
    });
    const extraWaves = (curAnalysis.waveAnalysis || []).filter(w => !w.primary);
    $("dWaveSummary").textContent = extraWaves.length
      ? "相对主波长焦移：" + extraWaves.map(w => `${w.nm}nm ${w.chromaticShiftUm >= 0 ? "+" : ""}${w.chromaticShiftUm.toFixed(1)}μm`).join(" · ")
      : `单波长 ${wInfo.primaryNm} nm`;

    const fMax = fDefs.length ? Math.max(...fDefs.map(f => Math.hypot(f.x, f.y))) : 0;
    $("dFieldMax").value = Number(fMax.toFixed(4));
    const fBody = $("dFieldBody");
    fBody.replaceChildren();
    const rays = D.layoutRays(curAnalysis);
    const efl = curAnalysis.eflMm;
    fDefs.forEach((f, i) => {
      const tr = fBody.insertRow();
      const col = rays[i]?.color || "#164bd3";
      if (Number.isFinite(efl)) {
        const hxUm = Math.abs(efl) * Math.tan(f.x * Math.PI / 180) * 1e3;
        const hyUm = Math.abs(efl) * Math.tan(f.y * Math.PI / 180) * 1e3;
        tr.title = `近轴像高 (${hxUm.toFixed(1)}, ${hyUm.toFixed(1)}) μm`;
      }
      const tdIdx = tr.insertCell();
      tdIdx.innerHTML = `<i class="d-sys-dot" style="background:${col}"></i>${i + 1}`;

      const makeNum = (val, key, label, stepVal, minVal) => {
        const td = tr.insertCell();
        const inp = document.createElement("input");
        inp.type = "number"; inp.step = stepVal; inp.value = val;
        if (minVal != null) inp.min = minVal;
        inp.setAttribute("aria-label", label);
        inp.onchange = () => {
          const num = Number(inp.value);
          const next = fDefs.map((item, j) => j === i ? { ...item, [key]: Number.isFinite(num) ? num : item[key] } : { ...item });
          syncFieldListOnDesign(next);
          recalc();
        };
        td.append(inp);
      };
      makeNum(f.x, "x", `视场 ${i + 1} X (°)`, "0.05", null);
      makeNum(f.y, "y", `视场 ${i + 1} Y (°)`, "0.05", null);
      makeNum(f.weight, "weight", `视场 ${i + 1} 权重`, "0.1", "0");

      const tdDel = tr.insertCell();
      const del = document.createElement("button");
      del.type = "button"; del.textContent = "×"; del.disabled = fDefs.length <= 1;
      del.setAttribute("aria-label", `删除第 ${i + 1} 行视场`);
      del.onclick = () => {
        syncFieldListOnDesign(fDefs.filter((_, j) => j !== i));
        recalc();
      };
      tdDel.append(del);
    });
    const vBody = $("dVigBody");
    vBody.replaceChildren();
    fDefs.forEach((f, i) => {
      const tr = vBody.insertRow();
      tr.insertCell().textContent = String(i + 1);
      for (const [key, minV, maxV] of [["vdx", -0.95, 0.95], ["vdy", -0.95, 0.95], ["vcx", -0.95, 0.99], ["vcy", -0.95, 0.99]]) {
        const td = tr.insertCell();
        const inp = document.createElement("input");
        inp.type = "number"; inp.step = "0.01"; inp.min = String(minV); inp.max = String(maxV);
        inp.value = Number((f[key] || 0).toFixed(4));
        inp.setAttribute("aria-label", `视场 ${i + 1} ${key.toUpperCase()}`);
        inp.onchange = () => {
          const num = Number(inp.value);
          const next = fDefs.map((item, j) => j === i
            ? { ...item, [key]: Number.isFinite(num) ? Math.max(minV, Math.min(maxV, num)) : item[key] }
            : { ...item });
          syncFieldListOnDesign(next);
          recalc();
        };
        td.append(inp);
      }
    });
    const maxVig = Math.max(0, ...fDefs.map(f => Math.max(Math.abs(f.vdx), Math.abs(f.vdy), Math.abs(f.vcx), Math.abs(f.vcy))));
    $("dVigWrap").hidden = !showVig;
    $("dToggleVig").setAttribute("aria-pressed", String(showVig));
    $("dClearVig").disabled = maxVig <= 1e-9;

    const maxImgUm = Number.isFinite(efl) ? Math.abs(efl) * Math.tan(fMax * Math.PI / 180) * 1e3 : null;
    $("dFieldSummary").textContent = (Number.isFinite(efl) ? `EFL ${efl.toFixed(2)} mm · 最大像高 ${maxImgUm.toFixed(1)} μm` : `${fDefs.length} 个角视场`) +
      (fDefs.some(f => Math.abs(f.x) > 1e-9) ? " · 含 2D" : "") +
      (maxVig > 1e-9 ? ` · 渐晕最大 ${(maxVig * 100).toFixed(1)}%` : "");
    renderGlassCoating();
    $("dNote").textContent = curDesign.note || "";
    $("dPreset").title=curDesign.name||"外部设计";
  }

  function renderGlassCoating() {
    if (!$("dCoating")) return;
    $("dCoating").value = curDesign.coating || "auto";
    const tr = curAnalysis?.transmission;
    if (tr?.byWave?.length) {
      const waveTxt = tr.byWave.map(w => `${w.nm}nm ${(w.totalT * 100).toFixed(1)}%`).join(" · ");
      const worst = tr.byWave.map(w => w.worstSurface).filter(Boolean).sort((a, b) => b.reflectance - a.reflectance)[0];
      $("dTransSummary").textContent = `透过率 ${waveTxt}` +
        (worst && worst.lossPct >= 1.0 ? `（最大单面损耗 ${worst.id} ${worst.lossPct.toFixed(2)}%）` : "");
    } else {
      $("dTransSummary").textContent = "";
    }
    const custom = curDesign.customGlasses || {};
    const names = Object.keys(custom);
    const tbl = $("dGlassTbl"), body = $("dGlassBody");
    tbl.hidden = !names.length;
    body.replaceChildren();
    const priNm = curAnalysis?.wavelengths?.primaryNm || Number(curDesign.wave || 813);
    for (const gName of names) {
      const rec = custom[gName];
      const row = body.insertRow();
      row.insertCell().textContent = gName;
      let nTxt = "—";
      try { nTxt = D.refractiveIndex(gName, priNm, custom).toFixed(5); } catch {}
      row.insertCell().textContent = nTxt;
      row.insertCell().textContent = rec.source || (rec.formula === "schott" ? "Schott" : "Sellmeier");
      const tdDel = row.insertCell();
      const del = document.createElement("button");
      del.type = "button"; del.textContent = "×";
      del.setAttribute("aria-label", `删除自定义玻璃 ${gName}`);
      del.onclick = () => {
        const used = (curAnalysis?.surfs || []).some(s => String(s.glass || "").toUpperCase() === gName);
        if (used) return message(`玻璃 ${gName} 正被当前光路使用，请先在逐面 LDE 更换材料后再删除。`);
        const next = { ...curDesign.customGlasses };
        delete next[gName];
        if (Object.keys(next).length) curDesign.customGlasses = next;
        else delete curDesign.customGlasses;
        recalc();
        message(`已移除自定义玻璃 ${gName}。`, true);
      };
      tdDel.append(del);
    }
    $("dGlassSummary").textContent = `内置 ${Object.keys(D.GLASS).length} 种` +
      (names.length ? ` · 已加载自定义 ${names.length} 种（随设计 JSON 保存）` : " · 可导入 .AGF 或手动添加 Sellmeier");
  }

  function readInputsIntoDesign(id) {
    if (!curDesign) return;
    if (id === "dApType") {
      const next = $("dApType").value;
      curDesign.apertureType = next;
      if (next === "epd" && !(Number(curDesign.epdMm) > 0)) {
        curDesign.epdMm = Number(curAnalysis.aperture.epdMm.toFixed(4));
      }
    }
    if (id === "dEpd") {
      const val = Math.max(0.1, Math.min(200, Number($("dEpd").value) || curAnalysis.aperture.epdMm));
      curDesign.apertureType = "epd";
      curDesign.epdMm = val;
    }
    if (id === "dApod") curDesign.apodization = $("dApod").value;
    if (id === "dApodG") {
      const gVal = Math.max(0.01, Math.min(50, Number($("dApodG").value) || 1.5625));
      curDesign.apodization = "gaussian";
      curDesign.w0 = Number((curAnalysis.aperture.rPupil / Math.sqrt(gVal)).toFixed(6));
    }
    if (id === "dW0") curDesign.w0 = Math.max(0.1, Math.min(50, Number($("dW0").value) || 2.0));
    if (id === "dZ0") curDesign.z0 = Number($("dZ0").value) || 0;
    if (id === "dM2") curDesign.m2 = Math.max(1.0, Math.min(5.0, Number($("dM2").value) || 1.0));
    if (id === "dPower") curDesign.powerMw = Math.max(0.01, Number($("dPower").value) || 1.5);
    if (id === "dPol") curDesign.polarization = $("dPol").value;
    if (id === "dSpecies") curDesign.species = $("dSpecies").value;
    if (id === "dFieldMax") {
      const fm = Math.max(0, Math.min(45, Number($("dFieldMax").value) || 0));
      const next = fm > 0
        ? [{ x: 0, y: 0, weight: 1 }, { x: 0, y: Number((fm * 0.5).toFixed(3)), weight: 1 }, { x: 0, y: Number(fm.toFixed(3)), weight: 1 }]
        : [{ x: 0, y: 0, weight: 1 }];
      syncFieldListOnDesign(next);
    }
  }

  function catalogOptions(kind, currentPart) {
    const groups = {
      DOUBLET: ["AC254", "AC508"],
      SINGLET: ["LA1"],
      WINDOW: ["WIN-"],
      PLATE: ["PBS", "DMLP"],
      OBJECTIVE: ["OBJ-"], REAL_OBJECTIVE: ["OBJ-"],
    };
    const allKeys = Object.keys(D.CATALOG);
    const relevant = groups[kind]
      ? allKeys.filter(k => groups[kind].some(pre => k.startsWith(pre)))
      : allKeys;
    const opts = [`<option value="">自定义参数</option>`];
    const keys = kind === "DOUBLET" || kind === "SINGLET"
      ? allKeys.filter(k => D.CATALOG[k].kind === "DOUBLET" || D.CATALOG[k].kind === "SINGLET")
      : relevant;
    for (const k of keys) {
      const sel = k === currentPart ? " selected" : "";
      opts.push(`<option value="${esc(k)}"${sel}>${esc(k)} (${esc(D.CATALOG[k].desc)})</option>`);
    }
    return opts.join("");
  }

  function renderLDE(force=false) {
    const tbody = $("ldeBody");
    const comps = curDesign.components || [];
    const stats = curAnalysis.compStats || [];
    // Keep inputs in the DOM across numeric changes so focus, Tab and scroll survive a recalculation.
    const stopCi = curAnalysis.surfs[curAnalysis.aperture.stopIndex]?.ci ?? 0;
    const structure=JSON.stringify(comps.map((c, idx)=>[c.kind,c.id,c.label,c.part,c.glass,c.surfaces?.length,c.surfType,c.conic,idx===stopCi]));
    if (force || tbody.dataset.structure!==structure) {
      tbody.dataset.structure=structure;
      tbody.innerHTML = comps.map((c, idx) => {
        const isEnd = c.kind === "IMAGE";
        const isLens = c.kind === "DOUBLET" || c.kind === "SINGLET";
        const isWin = c.kind === "WINDOW" || c.kind === "PLATE";
        const isObj = c.kind === "OBJECTIVE";
        const canPart = isLens || isWin || isObj || c.kind === "REAL_OBJECTIVE";
        let paramCell = `<span class="d-muted">—</span>`;
        if (isLens) {
          paramCell = `<label class="d-inline"><input type="checkbox" data-idx="${idx}" data-field="reversed"${c.reversed ? " checked" : ""}>翻转</label>`;
        } else if (isWin) {
          const tVal = c.t ?? (D.CATALOG[c.part]?.t ?? 4.0);
          paramCell = `<input class="d-num" type="number" step="any" min="0" max="40" value="${Number(tVal)}" data-idx="${idx}" data-field="t" title="玻璃厚度 (mm)"> mm`;
        } else if (c.kind === "REAL_OBJECTIVE") {
          paramCell = (c.surfaces ?? D.CATALOG[c.part]?.surfaces ?? []).length+" 面 · 实际处方";
        } else if (isObj) {
          const ct = c.compThickness ?? (D.CATALOG[c.part]?.compThickness ?? 4.0);
          paramCell = `窗补 <input class="d-num" type="number" step="any" min="0" max="12" value="${Number(ct)}" data-idx="${idx}" data-field="compThickness" title="物镜设计匹配的真空窗厚度 (mm)">`;
        } else if (c.kind === "PARAXIAL") {
          paramCell = `f=<input class="d-num" type="number" step="5" value="${Number(c.f||100)}" data-idx="${idx}" data-field="f">`;
        } else if (c.kind === "SURFACE") {
          const tag = c.surfType === "EVENASPH" || (c.asphere || []).some(v => Math.abs(v) > 0) ? " ASPH" : (c.conic ? ` k=${Number(c.conic).toFixed(2)}` : "");
          paramCell = `R=<input class="d-num" type="number" step="any" value="${Number(c.R||0)}" data-idx="${idx}" data-field="R"> ${esc(c.glass || "AIR")}${esc(tag)}`;
        }

        const partCell = canPart
          ? `<select class="d-sel" data-idx="${idx}" data-field="part">${catalogOptions(c.kind, c.part)}</select>`
          : `<span class="d-tag">${esc(c.kind)}</span>`;

        const dCell = isEnd
          ? `<span class="d-muted">像面</span>`
          : `<input class="d-num d-dval" type="number" step="any" min="0" aria-label="${esc(c.id)} 后间距 (mm)" data-idx="${idx}" data-field="d">`;

        const varCell = isEnd
          ? ""
          : `<input type="checkbox" data-idx="${idx}" data-field="varD" aria-label="${esc(c.id)} 优化 V"${c.varD ? " checked" : ""} title="勾选后参与自动优化 (Zemax Variable V)">`;

        const actCell = (idx === 0 || isEnd)
          ? ""
          : `<button type="button" class="d-mini" data-act="del" data-idx="${idx}" title="删除该元件">✕</button>`;

        const first=curAnalysis.surfs.findIndex(s=>s.ci===idx)+1;
        const last=first+curAnalysis.surfs.filter(s=>s.ci===idx).length-1;
        const stoTag = idx === stopCi ? '<span class="d-sto-pill" title="孔径光阑 (STO)">STO</span>' : "";
        return `<tr data-ci="${idx}" title="${esc(c.label||c.id)}">
          <td>${first===last?first:first+"–"+last}</td>
          <td><button type="button" class="link d-id">${esc(c.id||"S"+idx)}</button>${stoTag}</td>
          <td class="d-extra d-comment">${formattedLabel(c.label)}</td>
          <td class="d-gap">${dCell}</td><td class="d-tc">${varCell}<span class="d-vmark" aria-hidden="true"></span></td><td>${partCell}</td>
          <td>${paramCell}</td><td class="d-extra d-tr" data-z></td><td class="d-extra d-tr" data-diameter></td>
          <td class="d-tc"><span data-ratio></span></td>
          <td class="d-tc">${actCell}</td></tr>`;
      }).join("");
    }
    const parts=D.snapshotDesign(curDesign).components;
    tbody.querySelectorAll("input,select").forEach(inp=>{
      const c=parts[inp.dataset.idx], key=inp.dataset.field;
      const val=key==="part" ? c.part||"" : key==="R" ? c.r??c.R??0 : c[key]??(key==="t"?4:0);
      if (inp.type==="checkbox") inp.checked=c[key]===true;
      else if (inp.value!==String(val)) inp.value=val;
      if (key==="part") inp.title=inp.selectedOptions[0]?.textContent||c.part||"";
    });
    const blocked=new Set(curAnalysis.issues.filter(item=>item.surface!=null).map(item=>item.ci));
    Array.from(tbody.rows).forEach((tr,i)=>{
      const ratio=stats[i].clipRatio, cell=tr.querySelector("[data-ratio]");
      tr.classList.toggle("blocked",blocked.has(i));
      tr.querySelector("[data-z]").textContent=stats[i].z.toFixed(3);
      tr.querySelector("[data-diameter]").textContent=stats[i].diam2wMm.toFixed(3);
      tr.querySelector(".d-vmark").textContent=comps[i].varD===true?"V":"";
      tr.querySelector(".d-dval")?.classList.toggle("variable",comps[i].varD===true);
      cell.textContent=ratio>50?"∞":ratio.toFixed(2);
      cell.className=ratio<1.5 && comps[i].kind!=="IMAGE" ? "d-bad" : ratio<1.8 ? "d-warn" : "d-ok";
    });
    tbody.onchange = e => {
      const inp=e.target;
      const idx = Number(inp.dataset.idx);
      const field = inp.dataset.field;
      const c = curDesign.components[idx];
      if (!c || !field) return;
      selected=idx;
      if (field === "part") {
        // A saved design contains the old lens prescription. Keep placement
        // and perturbations, but do not let old radii override the new part.
        if(inp.value) {
          for(const key of new Set([...Object.keys(D.CATALOG[c.part]||{}),...Object.keys(D.CATALOG[inp.value])]))delete c[key];
          c.part=inp.value;
          c.kind=D.CATALOG[c.part].kind;
        } else {
          Object.assign(c,{...D.CATALOG[c.part],...c,part:""});
        }
      } else if (inp.type === "checkbox") {
        c[field] = inp.checked;
      } else {
        if (!inp.value.trim() || !Number.isFinite(inp.valueAsNumber) ||
            inp.validity.rangeUnderflow || inp.validity.rangeOverflow) {
          renderLDE();
          message("数值为空或超出允许范围，已保留上一次的参数。");
          return;
        }
        c[field] = inp.valueAsNumber;
        if (field==="R") delete c.r;
      }
      recalc();
    };
    tbody.onclick = e => {
      const row=e.target.closest("[data-ci]");
      if (!row) return;
      const idx=Number(row.dataset.ci);
      if (e.target.closest("[data-act=del]")) {
        curDesign.components.splice(idx, 1);
        selected=Math.min(idx,curDesign.components.length-2);
        recalc();
      } else selectComponent(idx);
    };
    tbody.onfocusin=e=>{
      const row=e.target.closest("[data-ci]");
      if(row) selectComponent(Number(row.dataset.ci));
    };

    // Editable surface-level Zemax Lens Data Editor (LDE) view.
    const surfBox = $("surfWrap");
    surfBox.hidden = !showSurfaces;
    $("dLensScroll").hidden=showSurfaces;
    $("dToggleSurf").textContent=showSurfaces?"元件视图":"逐面 LDE";
    $("dToggleSurf").setAttribute("aria-pressed",String(showSurfaces));
    if (showSurfaces) {
      renderSurfaceLDE();
    }
    markSelection();
  }

  function glassOptions(currentGlass) {
    const cur = String(currentGlass || "AIR").toUpperCase();
    const keys = D.listGlasses(curDesign);
    if (cur && !keys.includes(cur)) keys.push(cur);
    return keys.map(g => `<option value="${esc(g)}"${g === cur ? " selected" : ""}>${esc(g)}</option>`).join("");
  }

  function applySurfaceEdit(surfIdx, field, rawValue) {
    const surfs = curAnalysis.surfs;
    const s = surfs[surfIdx];
    if (!s) return;
    let ci = s.ci;
    let comp = curDesign.components[ci];
    if (!comp) return;
    const compSurfs = surfs.filter(item => item.ci === ci);
    const isLastSub = s.subIndex === compSurfs.length - 1;
    let expandedNotice = "";

    // Trailing air gap or V flag on any component can be updated directly without expanding.
    if (isLastSub && (field === "d" || field === "varD")) {
      if (field === "varD") comp.varD = Boolean(rawValue);
      else {
        const val = Number(rawValue);
        if (!Number.isFinite(val) || val < 0) { renderSurfaceLDE(); message("厚度须为非负数。"); return; }
        comp.d = val;
      }
      selected = ci; selectedSurface = surfIdx;
      recalc();
      return;
    }
    if ((field === "varR" || field === "varConic") && comp.kind === "SURFACE") {
      comp[field] = Boolean(rawValue);
      selected = ci; selectedSurface = surfIdx;
      recalc();
      return;
    }

    // Compound catalog component edits (R/t/glass/ca/conic/asphere/type) auto-expand that single component into SURFACE rows.
    if (["DOUBLET", "SINGLET", "WINDOW", "PLATE"].includes(comp.kind)) {
      const oldId = comp.id;
      curDesign = D.expandComponentToSurfaces(curDesign, ci);
      const nextSurfs = D.expandSurfaces(curDesign);
      ci = nextSurfs[surfIdx].ci;
      comp = curDesign.components[ci];
      expandedNotice = `已将 ${oldId} 展开为独立表面以应用逐面编辑（可撤销）。`;
    } else if (comp.kind === "STOP" && !["comment", "ca", "d", "varD"].includes(field)) {
      const keepStop = comp.isStop !== false;
      Object.assign(comp, { kind: "SURFACE", surfType: "STANDARD", R: 0, glass: "AIR", conic: 0, asphere: [], isStop: keepStop });
    }

    const parseRadius = txt => {
      const t = String(txt ?? "").trim();
      if (!t || /^(inf|infinity|∞|0(\.0*)?)$/i.test(t)) return 0;
      const num = Number(t);
      return Number.isFinite(num) ? num : NaN;
    };

    if (comp.kind === "REAL_OBJECTIVE") {
      if (!Array.isArray(comp.surfaces)) {
        comp.surfaces = JSON.parse(JSON.stringify(D.snapshotDesign({ components: [comp] }).components[0].surfaces));
      }
      delete comp.part;
      const rev = Boolean(comp.reversed), sign = rev ? -1 : 1;
      const rawIdx = s.rawSubIndex ?? s.subIndex;
      const face = comp.surfaces[rawIdx];
      const gapFace = rev ? comp.surfaces[rawIdx - 1] : face;
      if (field === "comment") face.label = String(rawValue || "").trim() || face.label;
      else if (field === "type") {
        face.surfType = rawValue === "EVENASPH" ? "EVENASPH" : "STANDARD";
        if (face.surfType === "EVENASPH" && (!Array.isArray(face.asphere) || !face.asphere.length)) face.asphere = [0, 0, 0];
        if (face.surfType === "STANDARD") face.asphere = [];
      } else if (field === "R") {
        const val = parseRadius(rawValue);
        if (!Number.isFinite(val)) { renderSurfaceLDE(); message("半径格式无效，请输入数字或 ∞。"); return; }
        face.R = sign * val;
      } else if (field === "d") {
        const val = Number(rawValue);
        if (!Number.isFinite(val) || val < 0) { renderSurfaceLDE(); message("厚度须为非负数。"); return; }
        if (gapFace) gapFace.d = val;
      } else if (field === "glass") {
        if (gapFace) gapFace.glass = String(rawValue || "AIR").toUpperCase();
      } else if (field === "ca") {
        const val = Number(rawValue);
        if (!Number.isFinite(val) || val <= 0) { renderSurfaceLDE(); message("半口径须为正数。"); return; }
        face.ca = val;
      } else if (field === "conic") {
        const val = Number(rawValue);
        if (!Number.isFinite(val)) { renderSurfaceLDE(); message("圆锥系数须为有效数值。"); return; }
        face.conic = val;
      } else if (field.startsWith("asph:")) {
        const k = Number(field.split(":")[1]);
        const val = Number(String(rawValue).trim() || "0");
        if (!Number.isFinite(val)) { renderSurfaceLDE(); message("非球面系数格式无效（支持科学计数法如 -1e-7）。"); return; }
        if (!Array.isArray(face.asphere)) face.asphere = [];
        while (face.asphere.length <= k) face.asphere.push(0);
        face.asphere[k] = sign * val;
        if (face.asphere.some(v => Math.abs(v) > 0)) face.surfType = "EVENASPH";
      }
    } else {
      if (field === "comment") comp.label = String(rawValue || "").trim() || comp.id;
      else if (field === "type") {
        if (comp.kind === "SURFACE") {
          comp.surfType = rawValue === "EVENASPH" ? "EVENASPH" : "STANDARD";
          if (comp.surfType === "EVENASPH" && (!Array.isArray(comp.asphere) || !comp.asphere.length)) comp.asphere = [0, 0, 0];
          if (comp.surfType === "STANDARD") comp.asphere = [];
        }
      } else if (field === "R") {
        const val = parseRadius(rawValue);
        if (!Number.isFinite(val)) { renderSurfaceLDE(); message("半径格式无效，请输入数字或 ∞。"); return; }
        comp.R = val; delete comp.r;
      } else if (field === "d") {
        const val = Number(rawValue);
        if (!Number.isFinite(val) || val < 0) { renderSurfaceLDE(); message("厚度须为非负数。"); return; }
        comp.d = val;
      } else if (field === "glass") {
        comp.glass = String(rawValue || "AIR").toUpperCase();
        delete comp.g;
      } else if (field === "ca") {
        const val = Number(rawValue);
        if (!Number.isFinite(val) || val <= 0) { renderSurfaceLDE(); message("半口径须为正数。"); return; }
        comp.ca = val;
      } else if (field === "conic") {
        const val = Number(rawValue);
        if (!Number.isFinite(val)) { renderSurfaceLDE(); message("圆锥系数须为有效数值。"); return; }
        comp.conic = val;
      } else if (field.startsWith("asph:")) {
        const k = Number(field.split(":")[1]);
        const val = Number(String(rawValue).trim() || "0");
        if (!Number.isFinite(val)) { renderSurfaceLDE(); message("非球面系数格式无效（支持科学计数法如 -1e-7）。"); return; }
        if (!Array.isArray(comp.asphere)) comp.asphere = [];
        while (comp.asphere.length <= k) comp.asphere.push(0);
        comp.asphere[k] = val;
        if (comp.asphere.some(v => Math.abs(v) > 0)) comp.surfType = "EVENASPH";
      }
    }
    selected = ci;
    selectedSurface = surfIdx;
    recalc();
    if (expandedNotice) message(expandedNotice, true);
  }

  function renderSurfaceLDE() {
    const surfs = curAnalysis.surfs;
    const comps = curDesign.components;
    if (openAsphSurf != null && openAsphSurf >= surfs.length) openAsphSurf = null;
    const selComp = comps[selected];
    const expandable = selComp && ["DOUBLET", "SINGLET", "WINDOW", "PLATE", "REAL_OBJECTIVE"].includes(selComp.kind);
    $("dSurfExpand").disabled = !expandable;
    $("dSurfExpand").textContent = expandable ? `展开 ${selComp.id}` : "展开当前元件";

    const rows = [];
    surfs.forEach((s, i) => {
      const comp = comps[s.ci];
      const wHere = curAnalysis.gauss1.atSurface[i]?.w ?? 0;
      const blockedSurface = curAnalysis.issues.some(item => item.surface === i);
      const compSurfs = surfs.filter(item => item.ci === s.ci);
      const isLastSub = s.subIndex === compSurfs.length - 1;
      const isImg = Boolean(s.isImage);
      const isThin = s.surfType === "OBJECTIVE" || s.surfType === "PARAXIAL";
      const canEditGeom = !isImg && !isThin;
      const canDel = comp?.kind === "SURFACE" && comps.length > 2;

      const surfBadge = isImg
        ? '<span class="d-ima-tag">IMA</span>'
        : `<button type="button" class="d-sto-btn${s.isStop ? " active" : ""}" data-sact="sto" data-si="${i}" title="${s.isStop ? "当前孔径光阑 (STO)" : "设第 " + (i + 1) + " 面为孔径光阑 (STO)"}">STO</button>`;

      const typeCell = canEditGeom
        ? `<select class="d-s-type" data-si="${i}" data-sfield="type" aria-label="第 ${i + 1} 面类型">
            <option value="STANDARD"${s.surfType !== "EVENASPH" ? " selected" : ""}>STANDARD</option>
            <option value="EVENASPH"${s.surfType === "EVENASPH" ? " selected" : ""}>EVENASPH</option>
          </select>`
        : `<span class="d-tag">${esc(s.surfType)}</span>`;

      const commCell = `<input class="d-s-comm" type="text" value="${esc(s.label)}" data-si="${i}" data-sfield="comment" aria-label="第 ${i + 1} 面注释">`;
      const isSurfComp = comp?.kind === "SURFACE";
      const radVal = Math.abs(s.R || 0) > 1e-6 ? Number(Number(s.R).toFixed(6)) : "∞";
      const varRBox = (canEditGeom && isSurfComp)
        ? `<input type="checkbox" data-si="${i}" data-sfield="varR"${comp.varR ? " checked" : ""} title="曲率优化变量 V" aria-label="第 ${i + 1} 面曲率优化 V"><span class="d-vmark">${comp.varR ? "V" : ""}</span>`
        : "";
      const radCell = canEditGeom
        ? `<span class="d-s-dwrap"><input class="d-s-num${isSurfComp && comp.varR ? " variable" : ""}" type="text" value="${radVal}" data-si="${i}" data-sfield="R" aria-label="第 ${i + 1} 面曲率半径 (mm)">${varRBox}</span>`
        : `<span class="d-muted">∞</span>`;

      const varBox = (!isImg && isLastSub)
        ? `<input type="checkbox" data-si="${i}" data-sfield="varD"${comp.varD ? " checked" : ""} title="优化变量 V" aria-label="第 ${i + 1} 面厚度优化 V"><span class="d-vmark">${comp.varD ? "V" : ""}</span>`
        : "";
      const dCell = isImg
        ? `<span class="d-muted">—</span>`
        : `<span class="d-s-dwrap"><input class="d-s-num${isLastSub && comp.varD ? " variable" : ""}" type="number" step="any" min="0" value="${Number(Number(s.d || 0).toFixed(6))}" data-si="${i}" data-sfield="d" aria-label="第 ${i + 1} 面厚度 (mm)">${varBox}</span>`;

      const glassCell = canEditGeom
        ? `<select class="d-s-glass" data-si="${i}" data-sfield="glass" aria-label="第 ${i + 1} 面材料">${glassOptions(s.glass)}</select>`
        : `<span class="d-muted">${esc(s.glass || "AIR")}</span>`;

      const caCell = `<input class="d-s-num" type="number" step="0.1" min="0.1" value="${Number(Number(s.ca || 0).toFixed(3))}" data-si="${i}" data-sfield="ca" aria-label="第 ${i + 1} 面半口径 (mm)">`;
      const varKBox = (canEditGeom && isSurfComp)
        ? `<input type="checkbox" data-si="${i}" data-sfield="varConic"${comp.varConic ? " checked" : ""} title="圆锥系数优化变量 V" aria-label="第 ${i + 1} 面圆锥系数优化 V"><span class="d-vmark">${comp.varConic ? "V" : ""}</span>`
        : "";
      const conicCell = canEditGeom
        ? `<span class="d-s-dwrap"><input class="d-s-conic${isSurfComp && comp.varConic ? " variable" : ""}" type="number" step="0.05" value="${Number(Number(s.conic || 0).toFixed(6))}" data-si="${i}" data-sfield="conic" aria-label="第 ${i + 1} 面圆锥系数 k">${varKBox}</span>`
        : `<span class="d-muted">—</span>`;

      const nzAsph = (s.asphere || []).filter(v => Math.abs(v) > 0).length;
      const asphCell = canEditGeom
        ? `<button type="button" class="d-asph-btn${nzAsph || s.surfType === "EVENASPH" ? " has-terms" : ""}" data-sact="asph" data-si="${i}" title="展开编辑偶次非球面系数 A4–A12">${nzAsph ? `A4…(${nzAsph})` : (s.surfType === "EVENASPH" ? "A4…" : "+A4")}</button>`
        : `<span class="d-muted">—</span>`;

      const delCell = canDel
        ? `<button type="button" class="d-mini" data-sact="del" data-si="${i}" title="删除该表面">✕</button>`
        : "";

      rows.push(`<tr data-ci="${s.ci}" data-surface="${i}" class="${blockedSurface ? "blocked" : ""}">
        <td class="d-tc">${i + 1}${surfBadge}</td>
        <td>${typeCell}</td>
        <td>${commCell}</td>
        <td class="d-tr">${radCell}</td>
        <td class="d-tr">${dCell}</td>
        <td>${glassCell}</td>
        <td class="d-tr">${caCell}</td>
        <td class="d-tr">${conicCell}</td>
        <td class="d-tc">${asphCell}</td>
        <td class="d-tr">${s.z.toFixed(2)}</td>
        <td class="d-tr">${(2 * wHere).toFixed(3)}</td>
        <td class="d-tc">${delCell}</td>
      </tr>`);

      if (openAsphSurf === i && canEditGeom) {
        const coeffs = [0, 1, 2, 3, 4].map(k => {
          const val = (s.asphere || [])[k] || 0;
          const txt = val === 0 ? "0" : (Math.abs(val) < 1e-3 || Math.abs(val) >= 1e4 ? val.toExponential(6) : String(val));
          return `<label>A${4 + 2 * k}<input type="text" value="${txt}" data-si="${i}" data-sfield="asph:${k}" aria-label="第 ${i + 1} 面 A${4 + 2 * k}"></label>`;
        }).join("");
        rows.push(`<tr class="d-asph-row" data-ci="${s.ci}" data-surface="${i}"><td colspan="12"><div class="d-asph-grid"><strong>第 ${i + 1} 面偶次非球面 (EVENASPH)</strong>${coeffs}</div></td></tr>`);
      }
    });
    const sb = $("surfBody");
    sb.innerHTML = rows.join("");
    sb.onchange = e => {
      const inp = e.target;
      if (inp.dataset.sfield == null) return;
      const si = Number(inp.dataset.si);
      const val = inp.type === "checkbox" ? inp.checked : inp.value;
      applySurfaceEdit(si, inp.dataset.sfield, val);
    };
  }

  function clearReport() {
    designRevision++;
    curReport=null;
    if(bridgeReady)$("dBridgeStatus").textContent=bridgeReady;
    $("dReport").hidden=true;
    $("dReportSummary").textContent="";
    $("dReportFocus").hidden=true;
    $("dExportCalib").hidden=true;
    $("dMapMetric").hidden=true;
    optionalView("report",false);
    $("dSiteMap").replaceChildren();
    $("dSiteReadout").textContent="";
    $("dSiteRange").textContent="";
    $("dReportModel").textContent="";
    $("dMapMetric").onchange=null;
  }

  function showReport(report) {
    const psf=report.analysis?.psf, arr=report.array;
    D.checkReportDesign(report,curDesign);
    if(!Number.isFinite(psf?.strehl) || !Number.isFinite(report.analysis.wave_nm))
      throw Error("报告缺少有效的轴上 Strehl 或波长");
    const metric=$("dMapMetric"), grid=$("dSiteMap"), info=$("dSiteReadout");
    const summary=[report.analysis.engine, psf.mode, report.analysis.wave_nm+" nm",
      "轴上 Strehl "+psf.strehl.toFixed(3)+(psf.converged?"":"（待复核）")];
    const {nx,ny,sites}=arr==null?{sites:[]}:D.reportGrid(arr);
    if(!sites.every(s=>Number.isFinite(s.strehl)&&Number.isFinite(s.u_mk)))
      throw Error("阵列报告缺少有效的 Strehl 或阱深");
    metric.hidden=!sites.length;
    const model=$("dReportModel");
    const modern=psf.strehl_reference==="zero_opd_vector" || psf.strehl_reference==="same_amplitude_scalar";
    model.classList.toggle("d-legacy",!modern);
    model.textContent=modern ? (psf.strehl_reference==="zero_opd_vector"?"零光程差矢量参考":"同振幅标量参考")
      : "旧版报告，归一化方式未标明。请重新计算后再与新版对比。";
    if(!metric.hidden){
      const hasPeak=arr.intensity_model==="parseval" && sites.every(s=>Number.isFinite(s.peak_i_mw_um2));
      metric.querySelector('[value="peak_i_mw_um2"]').hidden=!hasPeak;
      if(hasPeak && [arr.power_mw_per_trap,arr.power_mw_per_trap_pupil,arr.pupil?.clip_transmission].every(Number.isFinite)){
        model.textContent+=" · Parseval 峰值 · 每阱入射 "+arr.power_mw_per_trap.toFixed(3)+
          " mW，过瞳 "+arr.power_mw_per_trap_pupil.toFixed(3)+" mW（"+(100*arr.pupil.clip_transmission).toFixed(2)+"%）";
        if (Number.isFinite(arr.coating_transmission) && Number.isFinite(arr.summary?.power_transmitted_min_mw)) {
          model.textContent+=" · 镀膜透射 "+(100*arr.coating_transmission).toFixed(2)+
            "%，计入各面遮挡后最小功率 "+arr.summary.power_transmitted_min_mw.toFixed(3)+" mW";
        } else {
          model.textContent+=" · 旧版功率预算未记录镀膜和通光口径损耗，请重算阱深";
        }
      }
      const ready=sites.every(s=>s.converged);
      summary.push(nx+" × "+ny+" 阵列",ready?sites.filter(s=>s.strehl>=.80).length+"/"+sites.length+" 个光阱达到 0.80":"有位点未收敛");
      grid.style.gridTemplateColumns="repeat("+nx+",44px)";
      grid.style.gridTemplateRows="repeat("+ny+",30px)";
      let selected=sites.reduce((a,b)=>a.strehl<=b.strehl?a:b);
      metric.value="strehl";
      const draw=()=>{
        grid.replaceChildren();
        const key=metric.value;
        // Scale each map over converged sites. Use discrete steps for text contrast.
        const palette=["#e6f1ff","#bad7f6","#8bb7e7","#3369a7","#194e8c","#123769"];
        const validSites=sites.filter(s=>s.converged);
        const low=validSites.reduce((a,s)=>Math.min(a,s[key]),Infinity);
        const high=validSites.reduce((a,s)=>Math.max(a,s[key]),-Infinity);
        const unit=key==="u_mk"?" mK":key==="peak_i_mw_um2"?" mW/μm²":"";
        $("dSiteRange").textContent=validSites.length ? low.toFixed(3)+" – "+high.toFixed(3)+unit+
          (key==="strehl"?" · 红线标出低于 0.80 的位点":"") : "无已收敛位点";
        for(const s of sites){
          const b=document.createElement("button");
          b.type="button";
          b.style.gridArea=(s.iy+1)+" / "+(s.ix+1);
          const title="第 "+(s.iy+1)+" 行第 "+(s.ix+1)+" 列";
          b.textContent=s.converged?s[key].toFixed(2):"?";
          const below=s.converged && key==="strehl" && s.strehl<.8;
          b.toggleAttribute("data-low",below);
          b.title=title+" · "+metric.selectedOptions[0].textContent+" "+
            (s.converged?s[key].toFixed(5):"未收敛")+(below?" · 低于 0.80":"");
          b.setAttribute("aria-label",b.title);
          const bin=high>low?Math.round(5*(s[key]-low)/(high-low)):2;
          b.style.background=s.converged?palette[bin]:"#f9eacc";
          b.style.color=s.converged&&bin>=3?"white":"#10243e";
          const select=()=>{
            selected=s;
            for(const other of grid.children)other.setAttribute("aria-pressed",String(other===b));
            info.textContent=title+" · Strehl "+s.strehl.toFixed(3)+" · 阱深 "+s.u_mk.toFixed(3)+" mK"+
              (hasPeak?" · 峰值光强 "+s.peak_i_mw_um2.toFixed(3)+" mW/μm²":"")+(s.converged?"":" · 结果待复核");
          };
          b.setAttribute("aria-pressed","false");
          b.onclick=select;
          grid.append(b);
          if(s===selected)select();
        }
      };
      metric.onchange=draw;
      draw();
    }
    $("dReportSummary").textContent=summary.join("  ·  ");
    const preScan=arr?.focus_scan?D.focusScan(curDesign,report):null;
    $("dReportFocus").hidden=!preScan?.vector;
    $("dExportCalib").hidden=!sites.length;
    if(sites.length){
      try { D.buildSlmAodCalibration(report); }
      catch(err){
        $("dExportCalib").hidden=true;
        model.textContent+=" · 无法导出标定表。"+err.message;
      }
    }
    if(preScan?.vector){
      const nW=preScan.meta.wavesNm.length;
      $("dReportFocus").textContent="比较"+(nW===1?"单色":nW===2?"双色":nW===3?"三色":nW+" 色")+"焦面";
    }
    curReport=report;
    $("dReport").hidden=false;
    optionalView("report",true);
    refreshDrawing();
    window.__opticsDrawUI?.updateLinkBar?.();
  }

  function markSelection() {
    for (const root of ["ldeBody","dLayoutSvg","surfBody"]) {
      $(root).querySelectorAll("[data-ci]").forEach(node=>{
        const active=Number(node.dataset.ci)===selected && (root!=="surfBody" ||
          selectedSurface==null || Number(node.dataset.surface)===selectedSurface);
        node.classList.toggle("selected",active);
        if (node.getAttribute("role")==="button") node.setAttribute("aria-pressed",String(active));
      });
    }
  }

  function selectComponent(index, locate=false, surface=null) {
    if (!curDesign?.components[index]) return;
    if (selected!==index) { closeScan(); wheelAt=0; }
    selected=index;
    selectedSurface=surface;
    if (surface!=null && locate && !showSurfaces) {
      showSurfaces=true;
      renderLDE();
    }
    markSelection();
    updateControls();
    if (locate) {
      const target=showSurfaces ? (surface!=null ? $("surfBody").querySelector('tr[data-surface="'+surface+'"]') : $("surfBody").querySelector("tr.selected"))
        : $("ldeBody").rows[index];
      enlarge(false);
      target?.scrollIntoView({block:"nearest",inline:"nearest"});
    }
    if (showSurfaces) {
      const selComp = curDesign.components[selected];
      const expandable = selComp && ["DOUBLET", "SINGLET", "WINDOW", "PLATE", "REAL_OBJECTIVE"].includes(selComp.kind);
      $("dSurfExpand").disabled = !expandable;
      $("dSurfExpand").textContent = expandable ? `展开 ${selComp.id}` : "展开当前元件";
    }
  }

  function locateFromEvent(e) {
    const target=e.target.closest("[data-ci]");
    if (!target) return;
    const surface=target.dataset.failure;
    selectComponent(Number(target.dataset.ci),true,surface==null?null:Number(surface));
  }
  $("dLayoutSvg").onclick=locateFromEvent;
  $("dLayoutSvg").onkeydown=e=>{
    if (e.key==="Enter" || e.key===" ") { e.preventDefault(); locateFromEvent(e); }
  };
  $("dWarnings").onclick=e=>{
    const plot=e.target.closest("[data-plot]")?.dataset.plot;
    if (plot) setView({dSpotSvg:"spot",dBeamSvg:"beam",dZernikeSvg:"zernike"}[plot]);
    else {
      if (e.target.closest("[data-failure]") && $("dRayMode").value==="wave") {
        $("dRayMode").value="field";
        renderAnalysis(curDesign,curAnalysis);
      window.__opticsDrawUI?.updateLinkBar?.();
      }
      locateFromEvent(e);
    }
  };
  $("surfBody").onclick=e=>{
    const actBtn = e.target.closest("[data-sact]");
    if (actBtn) {
      const si = Number(actBtn.dataset.si);
      const act = actBtn.dataset.sact;
      if (act === "sto") {
        try {
          const next = D.setStopSurface(curDesign, si);
          curDesign = next;
          selected = D.expandSurfaces(curDesign)[si]?.ci ?? selected;
          selectedSurface = si;
          recalc();
          message(`已将第 ${si + 1} 面设为孔径光阑 (STO)。`, true);
        } catch (err) {
          message("无法切换光阑。" + err.message);
        }
      } else if (act === "asph") {
        openAsphSurf = openAsphSurf === si ? null : si;
        renderSurfaceLDE();
        markSelection();
      } else if (act === "del") {
        const s = curAnalysis.surfs[si];
        if (s && curDesign.components[s.ci]?.kind === "SURFACE" && curDesign.components.length > 2) {
          curDesign.components.splice(s.ci, 1);
          selected = Math.min(s.ci, curDesign.components.length - 2);
          openAsphSurf = null;
          recalc();
        }
      }
      return;
    }
    const row=e.target.closest("[data-ci]");
    if (row) selectComponent(Number(row.dataset.ci),false,Number(row.dataset.surface));
  };

  function updateControls() {
    const c=curDesign.components[selected], stats=curAnalysis.compStats[selected];
    const editable=selected<curDesign.components.length-1;
    const v=D.variableGaps(curDesign);
    $("dPicked").textContent=c.id+(editable?" 后间距  "+mm(selectedGap())+" mm":" · 像面");
    $("dPosition").textContent=(c.part?c.part+" · ":"")+"z "+stats.z.toFixed(3)+" mm   ·   2w "+stats.diam2wMm.toFixed(3)+" mm";
    $("dTuneInfo").textContent=editable
      ? "拖动或聚焦滑块后滚轮微调。扫描当前值两侧各 20 步，范围 ±"+mm(20*step())+" mm。"
      : "像面没有后间距。请选择前一个元件调整焦面位置。";
    $("dSlider").title=$("dTuneInfo").textContent;
    $("dScan").title=$("dTuneInfo").textContent;
    $("dSlider").min=String(-Math.max(0,Math.min(20,Math.floor(selectedGap()/step()+1e-9))));
    $("dSlider").value=0;
    $("dSlider").setAttribute("aria-valuetext",mm(selectedGap())+" mm");
    for (const id of ["dSlider","dMinus","dPlus","dOnly","dScan"]) $(id).disabled=!editable;
    $("dMinus").disabled=!editable || selectedGap()+1e-10<step();
    const surfVarNames=OpticsMerit.localVariables(curDesign).filter(v=>v.key!=="d")
      .map(v=>v.id+"("+v.label.split(" ")[0]+")");
    for (const id of ["dOptFocus","dOpt4f","dOptDesens"]) $(id).disabled=!v.length;
    $("dLock").disabled=!(v.length || surfVarNames.length);
    updateBridgeControls();
    const varDesc=[
      ...(v.length?["间距 "+v.map(i=>curDesign.components[i].id).join("、")]:[]),
      ...(surfVarNames.length?["面形 "+surfVarNames.join("、")]:[]),
    ];
    $("dVars").textContent=varDesc.length
      ? "优化变量："+varDesc.join("；")+"。先预览，再应用。"
      : "全部已锁定。勾选「优化 V」或点击「只优化选中行」。";
    $("dUndo").disabled=!undo.length;
    $("dRedo").disabled=!redo.length;
    $("dCompare").disabled=$("dRestoreRef").disabled=!baseline;
    $("dRestoreRef").title=baseline?.design.name||"请先设为基准";
  }

  function moveHistory(from,to) {
    if (!from.length) return;
    const item=from.pop();
    to.push({data:lastGood,selected});
    install(JSON.parse(item.data),false,item.selected);
  }
  $("dUndo").onclick=()=>moveHistory(undo,redo);
  $("dRedo").onclick=()=>moveHistory(redo,undo);
  document.addEventListener("keydown", e=>{
    if ($("designMode").hidden || $("dProposal").open || $("mDialog").open || $("dIQMatrix").open || e.isComposing) return;
    if (!(e.metaKey||e.ctrlKey) || e.altKey) return;
    const k=e.key.toLowerCase();
    if (k!=="z" && k!=="y") return;
    // Preserve native text undo until the edited value has been committed.
    if (e.target.matches('input[type="number"]') && e.target.value!==e.target.dataset.committed) return;
    e.preventDefault();
    $(k==="y"||e.shiftKey?"dRedo":"dUndo").click();
  });

  $("dStoreRef").onclick=()=>{
    const design=D.snapshotDesign(curDesign);
    baseline={design,analysis:D.analyze(design)};
    $("dCompare").checked=true;
    try {
      localStorage.setItem(refKey,JSON.stringify(design));
      message("已保存基准。可在「分析 → MTF」查看调整前后的变化。",true);
    } catch { message("当前浏览器无法保存基准，关闭本页后基准将丢失。"); }
    updateControls();
    renderAnalysis(curDesign,curAnalysis);
  };
  $("dCompare").onchange=()=>renderAnalysis(curDesign,curAnalysis);
  $("dRestoreRef").onclick=()=>{
    if (baseline) install(JSON.parse(JSON.stringify(baseline.design)),true,null,true);
  };

  function setVariables(index) {
    curDesign.components.slice(0,-1).forEach((c,i)=>{
      c.varD=i===index;
      if (i!==index) {
        for (const flag of ["varR","varConic","varAsphere","varA4","varA6"])delete c[flag];
      }
    });
    recalc();
  }
  $("dOnly").onclick=()=>setVariables(selected);
  $("dLock").onclick=()=>setVariables(-1);

  function applyGap(value,wheel=false) {
    if (selected>=curDesign.components.length-1 || value<0 || !Number.isFinite(value)) return;
    curDesign.components[selected].d=Number(value.toFixed(10));
    recalc(null,{wheel});
  }
  $("dStep").onchange=()=>{ closeScan(); updateControls(); };
  $("dMinus").onclick=()=>applyGap(Math.max(0,selectedGap()-step()));
  $("dPlus").onclick=()=>applyGap(selectedGap()+step());
  const slider=$("dSlider");
  const previewGap=()=>Math.max(0,Number((selectedGap()+Number(slider.value)*step()).toFixed(10)));
  slider.oninput=()=>{
    // Display the trial only; the draft, exports and history stay unchanged until release.
    const trial=JSON.parse(lastGood), d=previewGap();
    trial.components[selected].d=d;
    $("dPicked").textContent=trial.components[selected].id+" 预览  "+mm(d)+" mm";
    slider.setAttribute("aria-valuetext",mm(d)+" mm");
    try {
      const analysis=D.analyze(trial);
      renderAnalysis(trial,analysis);
      message();
    } catch (error) {
      message("该点无法估算，显示最近一次有效设计。"+error.message);
      renderAnalysis(curDesign,curAnalysis);
      window.__opticsDrawUI?.updateLinkBar?.();
    }
  };
  slider.onchange=()=>applyGap(previewGap());
  slider.onpointercancel=()=>{ updateControls(); renderAnalysis(curDesign,curAnalysis); };
  slider.addEventListener("wheel",e=>{
    if (document.activeElement!==slider || slider.disabled || !e.deltaY || e.ctrlKey) return;
    e.preventDefault();
    applyGap(selectedGap()-Math.sign(e.deltaY)*step(),true);
  },{passive:false});

  function renderAnalysis(design,a) {
    const ref=$("dCompare").checked ? baseline : null;
    const mode=$("dRayMode").value;
    const showGhosts = Boolean($("dShowGhosts")?.checked);
    $("dLayoutSvg").innerHTML=D.renderLayoutSVG(design,a,ref?.analysis,{mode,showGhosts});
    let ghostHint = "";
    if (showGhosts) {
      const gh = D.analyzeGhosts(design, a);
      const top = gh.top[0];
      ghostHint = top
        ? ` · 鬼像 ${gh.totalPairs} 对（高风险 ${gh.highRiskCount}），最显著 ${top.pair} @ z=${top.zGhostMm != null ? top.zGhostMm.toFixed(1) + "mm" : "∞"} (${top.relDb.toFixed(0)} dB)`
        : " · 未检测到双反射鬼像对";
    }
    const series=D.layoutRays(a,mode);
    const seen=new Set();
    const key=(color,label,dash)=>'<span style="color:'+color+'"><svg aria-hidden="true" viewBox="0 0 28 6">'+
      '<path d="M0 3H28" stroke="currentColor" stroke-width="2" stroke-dasharray="'+(dash||"none")+'"/></svg>'+esc(label)+'</span>';
    $("dRayLegend").innerHTML=series.map(({label,color,dash})=>{
      if(seen.has(label)) return "";
      seen.add(label);
      return key(color,label,dash);
    }).join("")+(ref?key("#68408e","基准","6 4"):"");
    $("dSummary").textContent=a.surfs.length+" 面　"+a.fields.length+" 个视场　"+a.gauss1.waveNm+" nm　总长 "+a.gauss1.totalLength.toFixed(3)+" mm";
    $("dPickHint").textContent=($("dLayoutSvg").querySelector("[data-failure]")
      ? "红虚线标出受阻光线，点击定位表面"
      : mode==="wave" ? (series.some(r=>r.field===a.fieldWave2)
        ? "仅比较 0° 轴上光线 · 高斯包络为主波长"
        : "仅显示主波长 · 双色比较需要 0° 视场和对比波长")
      : "点选元件或名称定位镜头表") + ghostHint;
    $("dCompareInfo").hidden=!ref;
    if (ref) {
      $("dCompareInfo").textContent="紫色虚线为基准包络与元件位置 · "+(ref.design.name||"外部设计")+
        " · "+ref.analysis.gauss1.waveNm+" nm · 总长 "+ref.analysis.gauss1.totalLength.toFixed(3)+" mm";
      const old=ref.design.components, now=design.components;
      const same=old.length===now.length && old.every((c,i)=>c.id===now[i].id && c.kind===now[i].kind);
      if (same) {
        const diff=now.slice(0,-1).flatMap((c,i)=>{
          const delta=Number(c.d??0)-Number(old[i].d??0);
          return Math.abs(delta)<1e-10 ? [] : [c.id+" "+(delta>0?"+":"")+mm(delta)+" mm"];
        });
        if (diff.length) $("dCompareInfo").textContent+=" · 后间距变化 "+diff.join("，");
      }
    }
    renderMetrics(a,ref?.analysis);
    $("dSpotSvg").innerHTML = D.renderSpotSVG(design,a);
    $("dSpotNumbers").innerHTML=D.layoutRays(a).map(({field:f,color})=>
      '<tr><td style="color:'+color+'">'+esc(f.fieldLabel ?? (f.fieldDeg+"°"))+'</td><td>'+f.rmsUm.toFixed(4)+'</td><td>'+
      f.airyUm.toFixed(3)+'</td><td>'+f.opdRms.toFixed(4)+'</td><td>'+f.strehl.toFixed(5)+'</td></tr>').join("");
    $("dBeamSvg").innerHTML = D.renderBeamSVG(design,a);
    $("dZernikeSvg").innerHTML = D.renderZernikeSVG(a);
    imageQuality.refresh(a,ref?.analysis ?? null);
    wavefrontSuite.refresh(a,ref?.analysis ?? null);
    markSelection();
  }

  function renderMetrics(a,ref) {
    const f=a.fields[0], edge=a.fields.at(-1), at=a.atomTrap;
    const limited=f.strehl>=0.8;
    const fixed=(n,digits=3)=>Number.isFinite(n)?n.toFixed(digits):"—";
    const trapTitle = at ? `${at.label} 阱深 (mK)` : "⁸⁷Rb 阱深 (mK)";
    const trapVal = at?.valid ? fixed(at.uMk) : "—";
    const trapSub = at?.valid
      ? (at.isRedDetuned
          ? `fr/fz ${fixed(at.frKhz,1)}/${fixed(at.fzKhz,1)} kHz · 瑞利散射估算 ${fixed(at.gammaSc,1)}/s · 加热 ${fixed(at.heatingUkS,2)} μK/s · ηr ${fixed(at.etaR,2)}`
          : `${at.note} · 瑞利散射估算 ${fixed(at.gammaSc,1)}/s · α ${fixed(at.alphaAu,0)} a.u.`)
      : at?.note;
    const trapRef = ref?.atomTrap?.valid ? fixed(ref.atomTrap.uMk) : "—";
    const items=[
      ["首视场 Strehl",fixed(f.strehl,4),"OPD RMS "+fixed(f.opdRms)+" λ · PV "+fixed(f.opdPv,2)+" λ",fixed(ref?.fields[0].strehl,4),limited?"kpi-ok":"kpi-bad"],
      ["离焦 (μm)",fixed(a.gauss1.zWaistOffset*1e3,2),a.gauss2?"双色焦移 "+fixed(a.chromaticShiftUm,1)+" μm":"单波长",fixed(ref?.gauss1.zWaistOffset*1e3,2)],
      ["估算参考半径 (μm)",fixed(a.wEffUm),"瑞利长度 "+fixed(a.gauss1.zRayleigh*1e3,1)+" μm"+(a.objFill==null?"":" · 瞳填充 "+fixed(a.objFill*100,1)+"%"),fixed(ref?.wEffUm)],
      ["点列 RMS (μm)",fixed(f.rmsUm),"艾里半径 "+fixed(f.airyUm)+" μm",fixed(ref?.fields[0].rmsUm)],
      ["末视场 Strehl · "+edge.fieldDeg+"°",fixed(edge.strehl,4),"RMS "+fixed(edge.rmsUm)+" μm",ref?fixed(ref.fields.at(-1).strehl,4)+" · "+ref.fields.at(-1).fieldDeg+"°":"",edge.strehl<0.8?"kpi-bad":""],
      [trapTitle,trapVal,trapSub,trapRef]
    ];
    if (a.transmission) {
      const tr = a.transmission;
      const minT = Math.min(...tr.byWave.map(w => w.totalT));
      const tCls = minT < 0.85 ? "kpi-bad" : (tr.primaryT >= 0.94 ? "kpi-ok" : "");
      const tNote = `计入入瞳和口径后 ${fixed(tr.powerTransmittedMw,3)} mW` +
        (tr.effectiveAtomTrapUMk > 0 ? ` · 含膜阱深 ${fixed(tr.effectiveAtomTrapUMk,3)} mK` : "") +
        (tr.byWave.length > 1 ? " · " + tr.byWave.filter(w => !w.primary).map(w => `${w.nm}nm ${(w.totalT * 100).toFixed(1)}%`).join("/") : "");
      items.push(["主波长透过率 · 镀膜", fixed(tr.primaryT * 100, 2) + "%", tNote, ref?.transmission ? fixed(ref.transmission.primaryT * 100, 2) + "%" : "", tCls]);
    }
    $("dKpis").innerHTML=items.map(([label,val,note,old,cls])=>
      '<div class="kpi '+(cls||'')+'"><span>'+esc(label)+'</span><strong>'+esc(val)+'</strong>'+
      (ref?'<span class="ref">基准 '+esc(old)+'</span>':'')+'<small>'+esc(note)+'</small></div>').join("");
    const plots={dZernikeSvg:"查看波前",dBeamSvg:"查看束宽",dSpotSvg:"查看点列图"};
    const box=$("dWarnings");
    box.hidden=false;
    box.classList.toggle("clean",!a.issues.length);
    box.innerHTML=a.issues.length ? a.issues.map(m=>{
      if (m.plot) return '<button type="button" class="link" data-plot="'+m.plot+'">⚠ '+esc(m.message)+'　'+plots[m.plot]+' ↗</button>';
      if (m.ci==null) return "<div>⚠ "+esc(m.message)+"</div>";
      const fault=m.surface==null?"":' data-failure="'+m.surface+'"';
      return '<button type="button" class="link" data-ci="'+m.ci+'"'+fault+'>⚠ '+esc(m.message)+'　定位 '+esc(designId(m.ci))+' ↗</button>';
    }).join("") : '<div class="d-pass">当前采样未触发警告。装调前请核对器件处方和工作波段。</div>';
    function designId(i) { return a.compStats[i]?.id||String(i+1); }
  }

  let drawing=null;
  function paperComposerFromUI(){
    const mode=$("dPaperPanels")?.value||"none";
    const metrics=Boolean($("dIncludeMetrics")?.checked);
    const panelMap={
      none:[],
      "spot+wf":["spot","wavefront"],
      "layout+spot+mtf":["layout","spot","mtf"],
      "layout+spot+wf":["layout","spot","wavefront"],
    };
    const panels=panelMap[mode]||[];
    if(!panels.length&&!metrics)return null;
    return {layout:panels.length?"stack":"single",panels,metrics};
  }
  function refreshDrawing(){
    const box=$("dPreview"),info=$("dPreviewInfo");
    try{
      const includeSites=Boolean($("dIncludeSites")?.checked);
      const comp=paperComposerFromUI();
      const options={
        width:Number($("dPaperWidth").value),
        detail:$("dDetail").checked,
        ...(includeSites?{includeSites:true,arrayReport:curReport||null}:{}),
        ...(comp?{composer:comp}:{}),
      };
      drawing=D.toDrawing(curDesign,options,curAnalysis);
      const scene=Optics.render(drawing.source,drawing.options);
      box.innerHTML=scene.svg;
      const minPt=Math.min(...scene.texts.map(t=>t.size*scene.width*72/25.4/scene.view[2]));
      const extras=[];
      if(includeSites&&drawing.sitesSummary)extras.push(drawing.sitesSummary);
      if(comp?.panels?.length)extras.push(`+${comp.panels.length} 仿真面板`);
      if(comp?.metrics)extras.push("含铭牌");
      info.textContent=[scene.width+" mm · 最小标签 "+minPt.toFixed(2)+" pt", ...extras, ...scene.warnings].join(" · ");
      info.className=scene.warnings.length?"warn":"";
    }catch(error){
      drawing=null;
      box.replaceChildren();
      info.textContent=error.message;
      info.className="warn";
    }
    $("dSendToDraw").disabled=!drawing;
  }
  $("dPaperWidth").onchange=refreshDrawing;
  $("dDetail").onchange=refreshDrawing;
  if($("dIncludeSites"))$("dIncludeSites").onchange=refreshDrawing;
  if($("dIncludeMetrics"))$("dIncludeMetrics").onchange=refreshDrawing;
  if($("dPaperPanels"))$("dPaperPanels").onchange=refreshDrawing;

  let customTde = null, lastTolResult = null;
  function renderTdeTable() {
    if (!curDesign || !$("dTdeBody")) return;
    if (!customTde) customTde = D.defaultTDE(curDesign, $("dTolGrade").value || "standard");
    $("dTdeBody").innerHTML = customTde.map((r, i) => `<tr>
      <td><input type="checkbox" data-tde-en="${i}" ${r.enabled !== false ? "checked" : ""}></td>
      <td><strong>${esc(r.op)}</strong></td>
      <td>${esc(r.label)}</td>
      <td><input type="number" step="any" min="0" value="${r.tol}" data-tde-val="${i}" style="width:76px;padding:2px 5px;font-size:12px"></td>
      <td>${esc(r.unit)}</td>
    </tr>`).join("");
  }
  if ($("dTdeBody")) {
    $("dTdeBody").oninput = $("dTdeBody").onchange = e => {
      if (!customTde) return;
      const en = e.target.dataset.tdeEn, val = e.target.dataset.tdeVal;
      if (en != null) customTde[Number(en)].enabled = e.target.checked;
      if (val != null && Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber >= 0) {
        customTde[Number(val)].tol = e.target.valueAsNumber;
      }
    };
  }
  function resetTolerance(){
    customTde = curDesign ? D.defaultTDE(curDesign, $("dTolGrade")?.value || "standard") : null;
    lastTolResult = null;
    renderTdeTable();
    $("dSensSvg").replaceChildren();
    if ($("dMcHistSvg")) $("dMcHistSvg").replaceChildren();
    $("dInvWrap").hidden=true;
    if ($("dTolCSV")) $("dTolCSV").disabled = true;
    if ($("dTolSVG")) $("dTolSVG").disabled = true;
    $("dMcSummary").textContent="运行灵敏度分析可查看公差预算、良率直方图与调焦补偿行程分布。";
  }

  function recalc(analysis,{record=true,wheel=false,previous=selected}={}) {
    if (!curDesign) return;
    try {
      curAnalysis = analysis || D.analyze(curDesign);
    } catch(error) {
      if(!lastGood)throw error;
      curDesign=JSON.parse(lastGood);
      selected=Math.min(selected,curDesign.components.length-1);
      syncInputsFromDesign();
      renderLDE(true);
      renderAnalysis(curDesign,curAnalysis);
      window.__opticsDrawUI?.updateLinkBar?.();
      updateControls();
      if (error.ci!=null) selectComponent(error.ci,true,error.surface);
      message("改动未应用。"+error.message);
      return;
    }
    const next=JSON.stringify(curDesign);
    const now=Date.now();
    if (record && lastGood && next!==lastGood) {
      if (!wheel || now-wheelAt>350) {
        undo.push({data:lastGood,selected:previous});
        if (undo.length>80) undo.shift();
      }
      redo.length=0;
    }
    wheelAt=wheel?now:0;
    lastGood=next;
    selectedSurface=null;
    message();
    closeScan();
    syncInputsFromDesign();
    clearReport();
    resetTolerance();
    $("dPsfResult").hidden=true;
    $("dModels").innerHTML=D.snapshotDesign(curDesign).components.map(c=>{
      const url=D.SOURCES[c.source];
      const source=typeof url==="string" && url.startsWith("https://")?
        '<a target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">目录</a> '+esc(c.bandNm?.join("–")||"")+" nm":esc(c.model||"自定义参数");
      return c.part?'<div>'+esc(c.id)+' · '+esc(c.part)+' · '+source+'</div>':"";
    }).join("");
    refreshDrawing();
    renderLDE();
    renderAnalysis(curDesign,curAnalysis);
    window.__opticsDrawUI?.updateLinkBar?.();
    updateControls();
    $("designMode").querySelectorAll('input[type="number"]').forEach(inp=>{inp.dataset.committed=inp.value;});
    try { localStorage.setItem(designKey, JSON.stringify(D.snapshotDesign(curDesign))); }
    catch { message("浏览器无法保存草稿，请用「保存设计」导出 JSON。"); }
  }

  function dlFile(content, filename, mime = "text/plain;charset=utf-8") {
    const a = document.createElement("a");
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 20000);
  }

  // Initialize controls.
  const presetSel = $("dPreset");
  const custom=new Option("外部设计","");
  custom.id="dCustom";
  custom.disabled=true;
  presetSel.append(custom);
  for (const name of Object.keys(D.PRESETS)) {
    presetSel.append(new Option(name, name));
  }
  presetSel.onchange = () => loadDesignPreset(presetSel.value);

  ["dApType", "dEpd", "dApod", "dApodG", "dW0", "dZ0", "dM2", "dPower", "dPol", "dSpecies", "dFieldMax"].forEach(id => {
    $(id).onchange = () => { readInputsIntoDesign(id); syncInputsFromDesign(); recalc(); };
  });

  const wavePresets = {
    rb87_3: [{ nm: 813, weight: 1, primary: true }, { nm: 780, weight: 1, primary: false }, { nm: 795, weight: 1, primary: false }],
    rb87_2: [{ nm: 852, weight: 1, primary: true }, { nm: 780, weight: 1, primary: false }],
    cs133_2: [{ nm: 935, weight: 1, primary: true }, { nm: 852, weight: 1, primary: false }],
    rb87_ryd: [{ nm: 852, weight: 1, primary: true }, { nm: 420, weight: 0.5, primary: false }, { nm: 1013, weight: 0.5, primary: false }],
    fdc: [{ nm: 587.5618, weight: 1, primary: true }, { nm: 486.1327, weight: 1, primary: false }, { nm: 656.2725, weight: 1, primary: false }],
  };
  $("dWavePreset").onchange = () => {
    const key = $("dWavePreset").value;
    $("dWavePreset").value = "";
    if (!wavePresets[key]) return;
    syncWaveFieldsOnDesign(wavePresets[key]);
    if (key === "cs133_2") curDesign.species = "Cs133";
    else if (key.startsWith("rb87")) curDesign.species = "Rb87";
    recalc();
  };
  $("dWaveAdd").onclick = () => {
    const list = curAnalysis.wavelengths.list.map(w => ({ ...w }));
    if (list.length >= 12) { message("最多支持 12 个波长。"); return; }
    const candidates = [780, 795, 813, 852, 935, 1064, 420, 1013, 532];
    const nextNm = candidates.find(nm => !list.some(w => Math.abs(w.nm - nm) < 0.5)) ?? Math.min(2000, Math.round(list.at(-1).nm + 20));
    list.push({ nm: nextNm, weight: 1, primary: false });
    syncWaveFieldsOnDesign(list);
    recalc();
  };

  $("dFieldPreset").onchange = () => {
    const key = $("dFieldPreset").value;
    $("dFieldPreset").value = "";
    if (!key) return;
    const fm = Math.max(0.2, Number($("dFieldMax").value) || 0.7);
    const r = v => Number(v.toFixed(4));
    const d45 = r(fm / Math.SQRT2);
    const presets = {
      equal_angle: [{ x: 0, y: 0, weight: 1 }, { x: 0, y: r(fm * 0.5), weight: 1 }, { x: 0, y: r(fm), weight: 1 }],
      equal_area: [{ x: 0, y: 0, weight: 1 }, { x: 0, y: d45, weight: 1 }, { x: 0, y: r(fm), weight: 1 }],
      "2d_diag": [{ x: 0, y: 0, weight: 1 }, { x: 0, y: r(fm), weight: 1 }, { x: r(fm), y: 0, weight: 1 }, { x: d45, y: d45, weight: 1 }],
      array5x5: [
        { x: 0, y: 0, weight: 1 }, { x: 0, y: r(d45 * 0.5), weight: 1 }, { x: r(d45 * 0.5), y: r(d45 * 0.5), weight: 1 },
        { x: 0, y: d45, weight: 1 }, { x: d45, y: r(d45 * 0.5), weight: 1 }, { x: d45, y: d45, weight: 1 },
      ],
    };
    if (!presets[key]) return;
    syncFieldListOnDesign(presets[key]);
    recalc();
  };
  $("dFieldAdd").onclick = () => {
    const list = curAnalysis.fieldDefs.map(f => ({ ...f }));
    if (list.length >= 12) { message("最多支持 12 个视场。"); return; }
    const maxY = Math.max(0, ...list.map(f => Math.abs(f.y)));
    list.push({ x: 0, y: Number((maxY + 0.25).toFixed(4)), weight: 1, vdx: 0, vdy: 0, vcx: 0, vcy: 0 });
    syncFieldListOnDesign(list);
    recalc();
  };
  $("dToggleVig").onclick = () => {
    showVig = !showVig;
    $("dVigWrap").hidden = !showVig;
    $("dToggleVig").setAttribute("aria-pressed", String(showVig));
  };
  $("dSetVig").onclick = () => {
    try {
      const next = D.computeVignetting(curDesign);
      const anyNz = next.some(f => Math.abs(f.vdx) > 1e-9 || Math.abs(f.vdy) > 1e-9 || Math.abs(f.vcx) > 1e-9 || Math.abs(f.vcy) > 1e-9);
      syncFieldListOnDesign(next);
      if (anyNz) showVig = true;
      recalc();
      message(anyNz ? "已按真实光线追迹自动计算 Zemax 渐晕因子 (VDX/VDY/VCX/VCY)。" : "当前各视场均无口径裁切，渐晕因子均为 0。", true);
    } catch (err) {
      message("自动渐晕计算失败：" + err.message);
    }
  };
  $("dClearVig").onclick = () => {
    const next = curAnalysis.fieldDefs.map(f => ({ ...f, vdx: 0, vdy: 0, vcx: 0, vcy: 0 }));
    syncFieldListOnDesign(next);
    recalc();
    message("已清除全部视场渐晕因子。", true);
  };

  $("tabDraw").onclick = () => setMode("draw");
  $("tabDesign").onclick = () => setMode("design");

  const scanMetrics={
    strehl:["首视场 Strehl",""], waist:["有效半径","μm"], depth:["⁸⁷Rb 阱深","mK"],
    defocus:["离焦","μm"], rms:["点列 RMS","μm"]
  };
  function closeScan() {
    scan=null;
    $("dScanPanel").hidden=true;
    optionalView("scan",false);
  }

  function plotScan() {
    if (!scan) return;
    const metric=$("dMetric").value, [label,unit]=scanMetrics[metric];
    const values=scan.filter(p=>Number.isFinite(p[metric])).map(p=>p[metric]);
    const n=Number($("dSample").value), point=scan[n];
    const fmt=v=>Number(v.toPrecision(5)).toString();
    const x=i=>88+i/(scan.length-1)*578;
    const min=values.length?Math.min(...values):0, max=values.length?Math.max(...values):1;
    const y=v=>max===min?99:169-(v-min)/(max-min)*136;
    const dx=(x(1)-x(0))/2;
    const out=['<svg viewBox="0 0 720 209" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="'+esc(label)+'随间距变化">'];
    for (const f of max===min?[0.5]:[0,0.5,1]) {
      const v=min+(max-min)*f, h=y(v);
      out.push('<path d="M88 '+h+'H666" stroke="#d7e5e9"/><text x="79" y="'+(h+4)+'" text-anchor="end" font-size="12" fill="#496371">'+fmt(v)+'</text>');
    }
    const center=scan.findIndex(p=>p.d===selectedGap());
    out.push('<path d="M'+x(center)+' 18V173" stroke="#8995a0" stroke-dasharray="3 3"/>');
    for (const i of new Set([0,Math.floor((scan.length-1)/2),scan.length-1])) {
      out.push('<text x="'+x(i)+'" y="195" text-anchor="middle" font-size="13" fill="#425f6d">'+mm(scan[i].d)+' mm</text>');
    }
    let path="", start=true;
    for (const [i,s] of scan.entries()) {
      if (!Number.isFinite(s[metric])) { start=true; continue; }
      path+=(start?"M":"L")+x(i)+" "+y(s[metric]);
      start=false;
      out.push('<circle cx="'+x(i)+'" cy="'+y(s[metric])+'" r="2.4" fill="#097b70"/>');
    }
    out.push('<path d="'+path+'" stroke="#08766d" stroke-width="2.2" fill="none"/>');
    out.push('<path d="M'+x(n)+' 18V173" stroke="#b15c0d"/>');
    if (Number.isFinite(point[metric])) out.push('<circle cx="'+x(n)+'" cy="'+y(point[metric])+'" r="5" fill="#b15c0d" stroke="white" stroke-width="1.5"/>');
    for (const [i,s] of scan.entries()) {
      const note=Number.isFinite(s[metric]) ? fmt(s[metric])+" "+unit : s.error||"无数据";
      out.push('<rect data-sample="'+i+'" x="'+(x(i)-dx)+'" y="13" width="'+2*dx+'" height="165" fill="transparent"><title>'+mm(s.d)+' mm · '+esc(note)+'</title></rect>');
    }
    $("dCurve").innerHTML=out.join("")+"</svg>";
    const value=Number.isFinite(point[metric]) ? label+" "+fmt(point[metric])+" "+unit : point.error||"当前波长不适用此指标";
    $("dSampleInfo").textContent=mm(point.d)+" mm  ·  "+value+(point.clipped?"  ·  "+point.clipped+" 条光线受阻":"");
    $("dApplySample").disabled=!!point.error || point.d===selectedGap() || !Number.isFinite(point[metric]);
  }
  $("dScan").onclick=()=>{
    try {
      scan=D.scanGap(curDesign,selected,step());
      $("dScanTitle").textContent=curDesign.components[selected].id+" 后间距 · "+scan.length+" 点";
      $("dSample").max=scan.length-1;
      $("dSample").value=scan.findIndex(p=>p.d===selectedGap());
      $("dMetric").querySelector('[value="depth"]').disabled=!curAnalysis.rb87Effective.valid;
      if ($("dMetric").value==="depth" && !curAnalysis.rb87Effective.valid) $("dMetric").value="strehl";
      $("dScanPanel").hidden=false;
      optionalView("scan",true);
      plotScan();
      $("dResults").scrollIntoView({block:"nearest"});
    } catch(error) {
      closeScan();
      message("无法扫描。"+error.message);
    }
  };
  $("dMetric").onchange=plotScan;
  $("dSample").oninput=plotScan;
  $("dCurve").onclick=e=>{
    const hit=e.target.closest("[data-sample]");
    if (hit) { $("dSample").value=hit.dataset.sample; plotScan(); }
  };
  $("dCloseScan").onclick=closeScan;
  $("dApplySample").onclick=()=>{
    if (scan && !$("dApplySample").disabled) applyGap(scan[Number($("dSample").value)].d);
  };

  // Direction is defined per metric. A shorter gap or a deeper trap is not
  // intrinsically an improvement. Compare absolute distance from focus.
  function comparisonTable(rows) {
    const line=([name,p,q,d,goal])=>{
      // Compute the verdict at the precision the reader can verify in the table.
      const format=v=>d==="exp" ? (v===0?"0":v.toExponential(5)) : v.toFixed(d);
      p=Number(format(p));
      q=Number(format(q));
      const diff=Number(format(q-p));
      let outcome="neutral", label=diff?"调整":"持平";
      if (goal) {
        let gain=goal==="zero" ? Math.abs(p)-Math.abs(q) : (q-p)*(goal==="max"?1:-1);
        gain=Number(format(gain));
        outcome=gain>0?"better":gain<0?"worse":"neutral";
        label=gain===0?"持平":goal==="max"?(gain>0?"↑ 提高":"↓ 下降"):(gain>0?"改善":"变差");
      }
      return '<tr><td>'+esc(name)+'</td><td>'+format(p)+'</td><td><b>'+format(q)+'</b></td><td>'+
        (diff>0?"+":"")+format(diff)+'</td><td data-change="'+outcome+'">'+label+'</td></tr>';
    };
    return '<div class="d-tbl-wrap"><table class="d-tbl"><thead><tr><th>项目</th><th>当前</th><th>候选</th><th>变化量</th><th>判断</th></tr></thead><tbody>'+
      rows.map(line).join("")+'</tbody></table></div>';
  }

  function comparisonPlot(variant,design,a,match) {
    const before=variant==="current";
    const title=before?"当前 · 虚线":"候选 · 实线";
    // Two independent figures, with exactly the same axes. No trace hides the other.
    const svg=D.renderLayoutSVG(design,a,null,{variant,match}).replaceAll('tabindex="0"','tabindex="-1"')
      .replaceAll('role="button"','role="presentation"');
    return '<figure data-variant="'+variant+'"><figcaption><span class="d-chart-key"><i></i>'+title+
      '</span><span>离焦 '+(a.gauss1.zWaistOffset*1000).toFixed(3)+' μm</span></figcaption>'+svg+'</figure>';
  }

  // Share the modal, comparison table and transactional Apply with the optimizers.
  const focusWaveText=w=>String(Number(Number(w).toFixed(4)));
  const focusColorLabel=n=>n===1?"单色":n===2?"双色":n===3?"三色":n+" 色";
  const focusPolLabel=p=>p==="unpolarized"?"非偏振":p+" 偏振";
  function vectorGoalsFor(meta) {
    const w0=focusWaveText(meta.primaryNm), nW=meta.wavesNm.length;
    const out={};
    if(nW>1)out.common=[focusColorLabel(nW)+"最低 Strehl",5,"max"];
    out.worst=[w0+" nm 最低 Strehl",5,"max"];
    for(const w of meta.extraWaves)out[w.key]=[w.label+" 最低 Strehl",5,"max"];
    out.depth=[w0+" nm 最低阱深 (mK)",4,"max"];
    out.uniformity=["阱深 RMS (%)",3,"min"];
    out.pass=[w0+" nm 达标数 / "+meta.nSites,0,"max"];
    return out;
  }
  const quickGoals={
    worst:["全视场最低 Strehl",5,"max"], maxRms:["最大点列 RMS (μm)",5,"min"],
    defocus:["高斯离焦 (μm)",4,"zero"], strehl:["首视场 Strehl",5,"max"]
  };
  let focus=null, focusReport=null;
  const offset=(point,base)=>Number(((point.d-base.d)*1000).toFixed(6));
  const signed=d=>(d>0?"+":"")+d.toFixed(3);

  function focusChart(rows,key,base,pick,precision) {
    const values=rows.map(p=>p[key]).filter(Number.isFinite);
    const lo=Math.min(...values), hi=Math.max(...values);
    const x=p=>70+514*(p.d-rows[0].d)/(rows.at(-1).d-rows[0].d);
    const y=p=>hi===lo?75:134-116*(p[key]-lo)/(hi-lo);
    const items=['<svg viewBox="0 0 610 178" role="img" aria-label="评价目标随像面偏移的变化">'];
    for(const p of hi===lo?[base]:[{[key]:lo},{[key]:(lo+hi)/2},{[key]:hi}]){
      items.push('<path stroke="#d1dcea" d="M70 '+y(p)+'H584"/><text text-anchor="end" x="63" y="'+(y(p)+4)+'">'+p[key].toFixed(precision)+'</text>');
    }
    const tick=[rows[0],base,rows.at(-1)];
    for(const p of new Set(tick)){
      if(p!==base && Math.abs(x(p)-x(base))<55)continue;
      items.push('<text x="'+x(p)+'" y="152" text-anchor="middle">'+signed(offset(p,base))+'</text>');
    }
    items.push('<text x="326" y="173" text-anchor="middle">Δz (μm)</text>');
    let last=null;
    for (const p of rows){
      if (!Number.isFinite(p[key])) { last=null; continue; }
      if(last)items.push('<path stroke="#486689" fill="none" stroke-width="1.7" d="M'+x(last)+' '+y(last)+'L'+x(p)+' '+y(p)+'"/>');
      last=p;
    }
    for(const [p,c,dash] of [[base,"#154ca6","4 3"],[pick,"#a64300","none"]]){
      items.push('<path d="M'+x(p)+' 7V139" stroke="'+c+'" stroke-dasharray="'+dash+'"/>');
    }
    rows.forEach(p=>{
      if(!Number.isFinite(p[key]))return;
      const color=p.clipped?"#9c2431":p===pick?"#a64300":p===base?"#154ca6":"#466381";
      items.push('<g>'+
        '<circle cx="'+x(p)+'" cy="'+y(p)+'" r="'+(p===pick||p===base?5:3.5)+'" stroke="white" fill="'+color+'"/></g>');
    });
    // Bound the hit areas halfway between neighbouring samples on the nonuniform grid.
    rows.forEach((p,i)=>{
      const left=i?(x(rows[i-1])+x(p))/2:61, right=i===rows.length-1?593:(x(rows[i+1])+x(p))/2;
      if(Number.isFinite(p[key]))items.push('<rect data-plane="'+i+'" x="'+left+'" width="'+(right-left)+'" y="5" height="135" fill="transparent"><title>Δz '+signed(offset(p,base))+' μm · '+p[key].toFixed(precision)+'</title></rect>');
    });
    $("dFocusChart").innerHTML=items.join("")+"</svg>";
  }

  function selectFocus(i) {
    const {rows,current,ci,goals,best,original,vector}=focus;
    const base=rows[current], p=rows[i], key=$("dFocusGoal").value;
    if(!p || p.error || !Number.isFinite(p[key]))return;
    $("dFocusPoint").selectedIndex=i;
    const [title,precision,direction]=goals[key];
    focusChart(rows,key,base,p,precision);
    const metrics=[key,...Object.keys(goals).filter(k=>k!==key)];
    $("dPropChanges").innerHTML=comparisonTable([[curDesign.components[ci].id+" 后间距 (mm)",base.d,p.d,6]]);
    $("dPropMetrics").innerHTML=comparisonTable(metrics.map(k=>[goals[k][0],base[k],p[k],...goals[k].slice(1)]));
    $("dPropGoal").textContent=title+" · "+({max:"越大越好",min:"越小越好",zero:"越接近零越好"})[direction]+
      "。蓝色虚线为当前，橙色实线为候选。负偏移表示缩短像距。";
    if(vector){
      const m=focus.meta;
      $("dPropGoal").textContent+="  "+focusWaveText(m.primaryNm)+" nm 最弱位点："+base.weak+" → "+p.weak+
        (m.wavesNm.length>1?"。候选受限于 "+p.limiting+" nm。":"。");
    }
    const locked=!D.variableGaps(curDesign).includes(ci);
    const notes=[];
    if(locked)notes.push("末段间距已锁定。如需应用，请先在镜头表勾选 "+curDesign.components[ci].id+" 行的「优化 V」。");
    if(p.clipped)notes.push("有光线被遮挡，不能应用此点。");
    if(i===best && (i===0 || i===rows.length-1))notes.push("最优点位于扫描边界，范围外可能有更优解。");
    if(vector && p.common<.8)notes.push(focus.meta.wavesNm.length>1?"至少一个波长存在 Strehl 低于 0.80 的位点。":"存在 Strehl 低于 0.80 的位点。");
    proposal=null;
    let compareCandidate=null;
    if(!p.clipped && i!==current){
      const design=JSON.parse(original);
      design.components[ci].d=p.d;
      try {
        const analysis=D.analyze(design);
        compareCandidate={design,analysis,original,focusIndex:ci};
        if(!locked) proposal=compareCandidate;
      } catch(err) { notes.push(err.message); }
    }
    focus.compareCandidate=compareCandidate;
    imageQuality.closeGrid();
    $("dPropMtf").disabled=!compareCandidate;
    $("dApply").disabled=!proposal;
    $("dPropNotes").textContent=notes.join(" ");
    $("dPropStatus").textContent="Δz "+signed(offset(p,base))+" μm · "+
      (best<0?"没有可用最优点":i===best?"扫描内最优":i===current?"当前像面":"手动选点")+
      (locked?" · 只读":"");
    $("dPropStatus").classList.toggle("d-review",notes.length>0);
  }

  function rankFocus() {
    const {rows,current,goals}=focus, key=$("dFocusGoal").value;
    const [,precision,goal]=goals[key];
    const best=focus.best=D.bestFocus(focus,key,goal);
    $("dFocusBest").disabled=best<0;
    $("dFocusPoint").replaceChildren(...rows.map((p,i)=>{
      const valid=Number.isFinite(p[key])&&!p.error;
      const label=i===current?"当前":i===best?"最优":p.clipped?"遮挡":"";
      const opt=new Option(signed(offset(p,rows[current])).padStart(9)+"   "+
        (valid?p[key].toFixed(precision):"—").padStart(9)+"  "+label,String(i));
      opt.disabled=!valid;
      return opt;
    }));
    selectFocus(best<0?current:best);
  }

  function openFocus() {
    try {
      const scan=D.focusScan(curDesign,focusReport,Number($("dFocusStep").value));
      const goals=scan.vector?vectorGoalsFor(scan.meta):quickGoals;
      const existing=$("dFocusGoal").value;
      focus={...scan,original:lastGood,goals};
      $("dFocusGoal").replaceChildren(...Object.entries(goals).map(([k,[label]])=>new Option(label,k)));
      if($("dProposal").open && Object.hasOwn(goals,existing)) $("dFocusGoal").value=existing;
      $("dFocusSpacing").hidden=scan.vector;
      $("dFocusSource").textContent=(scan.vector ?
        "Optiland "+(scan.meta.psfMode==="scalar"?"标量":"矢量")+"预计算 · "+
        scan.meta.wavesNm.map(focusWaveText).join(" / ")+" nm · "+focusPolLabel(scan.meta.polarization)+" · "+
        scan.meta.species+" · 每色 "+scan.meta.nSites+" 位点 · 仅比较已计算的焦面" :
        "浏览器快速估算 · "+curDesign.wave+" nm · "+curAnalysis.fields.length+" 个视场 · 无匹配的阵列焦面扫描，遮挡点不参与择优")+
        " · "+scan.rows.length+" 点";
      $("dPropTitle").textContent="焦面扫描 · "+curDesign.components[scan.ci].id+" → 像面";
      $("dFocusPanel").hidden=false;
      $("dPropPlots").hidden=true;
      $("dApply").textContent="应用焦面";
      rankFocus();
      if(!$("dProposal").open)$("dProposal").showModal();
      $("dPropBody").scrollTop=0;
    } catch(err){
      if($("dProposal").open)$("dProposal").close();
      message("焦面扫描失败。"+err.message);
    }
  }
  $("dThroughFocus").onclick=$("dReportFocus").onclick=openFocus;
  $("dFocusStep").onchange=openFocus;
  $("dFocusGoal").onchange=rankFocus;
  $("dFocusPoint").onchange=()=>selectFocus($("dFocusPoint").selectedIndex);
  $("dFocusChart").onclick=e=>{
    const hit=e.target.closest("[data-plane]");
    if(hit)selectFocus(Number(hit.dataset.plane));
  };
  $("dFocusBest").onclick=()=>selectFocus(focus.best);
  $("dFocusExport").onclick=()=>{
    const {rows,current,goals,vector,meta}=focus;
    const model=vector?(meta?.psfMode||"vectorial"):"quick";
    const weakCol=vector?"weakest_"+focusWaveText(meta.primaryNm):"";
    const out=[["model","delta_z_um","gap_mm",...Object.values(goals).map(g=>g[0]),
      ...(vector?[weakCol,"limiting_nm"]:[]),"status"]];
    for(const p of rows)out.push([model,offset(p,rows[current]),p.d,
      ...Object.keys(goals).map(k=>p[k]??""),...(vector?[p.weak,p.limiting]:[]),p.error?"invalid":p.clipped?"clipped":"ok"]);
    dlFile("\ufeff"+out.map(r=>r.join(",")).join("\r\n"),"焦面扫描.csv","text/csv;charset=utf-8");
  };

  $("dMerit").onclick=()=>{
    const original=lastGood;
    try {
      openMeritEditor(curDesign,curAnalysis,focusReport,(design,applied)=>{
        if(lastGood!==original)throw Error("处方已变更，请重新打开评价函数。");
        const analysis=D.analyze(design);
        curDesign=design;
        recalc(analysis);
        if ($("dIQPane").hidden) setView("summary");
        message(applied?"已应用间距与评价设置。可撤销，性能页显示快速估算。":
          "已保存评价设置和变量，间距未改动。可用「保存设计」导出。",true);
      },{
        onCompareMtf:(candAnalysis,hint)=>imageQuality.comparePair(candAnalysis,curAnalysis,hint),
        onCloseMtf:()=>imageQuality.closeGrid(),
      });
    } catch(error){message("无法打开评价函数。"+error.message);}
  };

  function previewOptimization(mode,title,local=null) {
    if (!local && !D.variableGaps(curDesign).length) return;
    try {
      const result=local ? OpticsMerit.localPreview(OpticsMerit.context(curDesign,curAnalysis),local) :
        mode==="sensitivity"?D.optimizeDesensitized(curDesign):D.optimize(curDesign,mode);
      const list=result.changes??D.variableGaps(curDesign).map(i=>{
        const before=curDesign.components[i], after=result.design.components[i];
        return [before.id+" 后间距 (mm)",Number(before.d??0),after.d,6];
      });
      const a=curAnalysis, b=result.analysis;
      $("dPropTitle").textContent=title+" · 优化预览";
      $("dPropChanges").innerHTML=comparisonTable(list);
      $("dPropPlots").innerHTML=comparisonPlot("current",curDesign,a,b)+comparisonPlot("candidate",result.design,b,a);
      const start=local?{cost:local.merit_before}:D.optimizationMerit(curDesign,a,mode);
      const end=local?{cost:local.merit_after}:D.optimizationMerit(result.design,b,mode);
      const hasChief=start.chiefHeight!=null && end.chiefHeight!=null;
      const hasTilt=start.tiltRss!=null && end.tiltRss!=null;
      const localGoal=local?.objective==="editor" ? "已保存的快速评价项，求解时对硬约束加罚" :
        local?.engine==="optiland" ? "多视场加权点列 RMS 平方和" : "内置波前、点列与几何约束的综合残差";
      const goal=local ? localGoal+"。下方成像指标为网页快速估算" :
        mode==="focus" ? "综合点列、波前、离焦和可用的双色焦移" :
        mode==="4f" ? (hasChief ? "计入末视场主光线在物镜处的偏移量，目标为 0" :
          "缺少物镜或独立末视场，未计入主光线高度约束") :
        hasTilt ? "逐件绕 X 轴倾斜 +0.08°，补焦后统计首视场 OPD 增量的平方和开方" :
          "无可测试的倾斜元件，仅评价标称成像";
      $("dPropGoal").textContent="评价函数越小越好，仅比较本次方案。"+goal+"。";
      const precision=Math.max(0,6-Math.floor(Math.log10(Math.max(1,start.cost,end.cost))));
      const metrics=[
        [local?"本机目标值":"评价函数",start.cost,end.cost,local?"exp":precision,"min"],
        ...(result.before?.score!=null?[["网页评价值",result.before.score,result.after.score,"exp","min"]]:[]),
        ...(hasChief?[["主光线高度 (mm)",start.chiefHeight,end.chiefHeight,6,"zero"]]:[]),
        ...(hasTilt?[["倾斜 ΔOPD RSS (λ)",start.tiltRss,end.tiltRss,6,"min"]]:[]),
        ["首视场 Strehl",a.fields[0].strehl,b.fields[0].strehl,5,"max"],
        ...(a.fields.length>1?[["末视场 Strehl",a.fields.at(-1).strehl,b.fields.at(-1).strehl,5,"max"]]:[]),
        ["离焦 (μm)",a.gauss1.zWaistOffset*1000,b.gauss1.zWaistOffset*1000,3,"zero"],
        ["估算参考半径 (μm)",a.wEffUm,b.wEffUm,4],
        ["点列 RMS (μm)",a.fields[0].rmsUm,b.fields[0].rmsUm,4,"min"]
      ];
      if (a.rb87Effective.valid && b.rb87Effective.valid) metrics.push(["阱深 (mK)",a.rb87Effective.uMk,b.rb87Effective.uMk,4]);
      const changed=list.some(([,p,q])=>p!==q);
      $("dPropMetrics").innerHTML=comparisonTable(metrics);
      const worse=$("dPropMetrics").querySelectorAll('[data-change="worse"]').length;
      const issues=result.issues||[];
      const detail=local?list.length+" 个变量 · "+local.nfev+" 次求值":list.length+" 个可变间距";
      $("dPropStatus").textContent=issues.length?"仅可对比 · "+issues.join(" · "):changed ?
        detail+" · "+(worse?worse+" 项指标变差，请核对":"其余参数已锁定") : "处方没有变化";
      $("dPropStatus").classList.toggle("d-review",worse>0||issues.length>0);
      const notes=changed ? [...b.warnings] : ["本次搜索未改变处方。"];
      if (hasTilt && end.tiltRss>start.tiltRss+5e-7)
        notes.unshift("倾斜敏感度上升，应用前请核对装调要求。");
      if (!local && end.cost>start.cost+1e-9)
        notes.unshift("候选评价函数更高，请检查可变间距的 0.5 mm 下限。");
      $("dPropNotes").textContent=notes.join(" · ");
      $("dPropMtf").disabled=!changed;
      $("dApply").disabled=!changed||issues.length>0;
      proposal={...result,original:lastGood,title,local:!!local};
      $("dProposal").showModal();
      $("dPropBody").scrollTop=0;
    } catch (error) {
      proposal=null;
      if(local)throw error;
      message("优化未应用。"+error.message);
    }
  }
  $("dOptFocus").onclick=()=>previewOptimization("focus","自动对焦");
  $("dOpt4f").onclick=()=>previewOptimization("4f","4f 远心优化");
  $("dOptDesens").onclick=()=>previewOptimization("sensitivity","降低装调敏感度");
  $("dPropMtf").onclick=()=>{
    const cand=proposal || focus?.compareCandidate;
    if(!cand?.analysis)return;
    try {
      const hint=proposal?.title || (focus?"焦面扫描":"优化预览");
      imageQuality.comparePair(cand.analysis,curAnalysis,hint);
    } catch(err){
      $("dPropNotes").textContent="全场 MTF 对比不可用："+err.message;
    }
  };
  $("dDiscard").onclick=()=>$("dProposal").close();
  $("dProposal").onclose=()=>{
    imageQuality.closeGrid();
    if(proposal?.local)$("dBridgeStatus").textContent=bridgeReady;
    proposal=focus=null;
    $("dFocusPanel").hidden=true;
    $("dPropPlots").hidden=false;
    $("dPropMtf").disabled=true;
    $("dApply").textContent="应用优化";
  };
  $("dApply").onclick=()=>{
    if ($("dApply").disabled) return;
    const pending=proposal;
    $("dProposal").close();
    if (!pending || pending.original!==lastGood) return message("处方已变更，请重新预览。");
    const previous=selected;
    if(pending.focusIndex!=null)selected=pending.focusIndex;
    curDesign=pending.design;
    recalc(pending.analysis,{previous});
    if ($("dIQPane").hidden) setView("summary");
    message(pending.focusIndex==null?"已应用优化。可用撤销恢复之前的处方。":
      "已应用候选焦面。可撤销或重新打开焦面扫描比较。性能页显示快速估算。",true);
  };

  function runToleranceUI() {
    if (!curDesign) return;
    const grade = $("dTolGrade").value || "standard";
    const nTrials = Math.max(10, Math.min(500, Number($("dTolTrials")?.value || 40)));
    const compensate = $("dTolComp") ? $("dTolComp").checked : true;
    if (!customTde) renderTdeTable();
    const tdeSource = customTde && customTde.length ? customTde : grade;
    const sens = D.runSensitivity(curDesign, tdeSource, { compensate });
    const inv = D.runInverseSensitivity(curDesign, tdeSource, 0.025, { compensate });
    const mc = D.runMonteCarlo(curDesign, tdeSource, nTrials, 42, { compensate });
    lastTolResult = { sens, inv, mc, grade };
    $("dSensSvg").innerHTML = D.renderSensitivitySVG(sens);
    if ($("dMcHistSvg")) $("dMcHistSvg").innerHTML = D.renderMonteCarloHistSVG(mc);
    if ($("dTolCSV")) $("dTolCSV").disabled = false;
    if ($("dTolSVG")) $("dTolSVG").disabled = false;
    $("dMcSummary").innerHTML =
      `<strong>蒙特卡洛 (N=${mc.nTrials}, ${grade}${compensate ? " · 自动调焦补偿" : " · 无补偿"})</strong>：` +
      `中位 Strehl <strong>${mc.strehlMedian.toFixed(3)}</strong> · ` +
      `P10 / P05 <strong>${mc.strehlP10.toFixed(3)} / ${mc.strehlP05.toFixed(3)}</strong> · ` +
      `良率(S≥0.80) <strong class="${mc.yieldS80 >= 80 ? "d-ok" : "d-bad"}">${mc.yieldS80.toFixed(1)}%</strong> · ` +
      `P95 RMS <strong>${mc.rmsP95.toFixed(2)} μm</strong> · ` +
      `P95 调焦行程 <strong>${(mc.travelP95 * 1e3).toFixed(1)} μm</strong>`;
    $("dInvWrap").hidden = false;
    $("dInvBody").innerHTML = inv.slice(0, 10).map(r => {
      const cls = r.status.includes("加严") ? "d-bad" : (r.status === "达标" ? "d-ok" : "d-muted");
      const cap = r.capped ? ">" : "±";
      return `<tr>
        <td><strong>${esc(r.op)}</strong> · ${esc(r.label)}</td>
        <td>±${r.tol} ${esc(r.unit)}</td>
        <td>${cap}${r.allowable.toPrecision(3)} ${esc(r.unit)}</td>
        <td><span class="${cls}">${esc(r.status)}</span></td>
      </tr>`;
    }).join("");
  }
  $("dTolGrade").onchange=resetTolerance;
  $("dRunTol").onclick = runToleranceUI;
  if ($("dTolCSV")) $("dTolCSV").onclick = () => {
    if (!lastTolResult) return;
    dlFile("\ufeff" + D.toleranceCsv(lastTolResult.sens, lastTolResult.inv, lastTolResult.mc), "tolerance-report.csv", "text/csv;charset=utf-8");
  };
  if ($("dTolSVG")) $("dTolSVG").onclick = () => {
    if (!lastTolResult) return;
    dlFile(D.renderMonteCarloHistSVG(lastTolResult.mc), "tolerance-mc-hist.svg", "image/svg+xml;charset=utf-8");
  };
  $("dCheckPsf").onclick=()=>{
    const box=$("dPsfResult");
    box.hidden=false;
    try {
      const psf=D.computePSF(curDesign,curAnalysis);
      const pupilLabel=curAnalysis.aperture.apodization==="uniform"?"均匀入瞳":"高斯加权瞳面";
      box.textContent="首视场 · 65 × 65 "+pupilLabel+"，512 × 512 FFT · 水平 1/e² 半径 "+psf.waistUm.toFixed(3)+" μm · 峰值 Strehl "+psf.strehl.toFixed(4)+
        (psf.atomTrap.valid?" · 估算阱深 "+psf.atomTrap.uMk.toFixed(3)+" mK":"")+"。标量近似，未计入偏振和矢量聚焦。";
    }catch(error){box.textContent=error.message}
    box.scrollIntoView({block:"nearest"});
  };

  function updateBridgeControls() {
    if (!bridgeReady) return;
    $("dBridgeGrid").disabled=$("dBridgeArray").disabled=bridgeBusy||!bridgeHasOptiland;
    $("dBridgeOpt").disabled=bridgeBusy||!curDesign||!OpticsMerit.localVariables(curDesign).length;
  }

  // Optional loopback service. A response belongs to the exact draft that sent it.
  (function initLocalBridge() {
    const bar=$("dBridgeBar"), status=$("dBridgeStatus");
    if (!bar || !/^https?:$/.test(location.protocol) || !["127.0.0.1","localhost"].includes(location.hostname)) return;
    fetch("/api/health").then(r=>r.ok?r.json():null).then(info=>{
      if(!info?.ok)return;
      bridgeHasOptiland=!!info.optiland;
      bridgeReady=bridgeHasOptiland
        ? "本机 Python / Optiland 在线 · 已保存的快速评价项使用内置 MFE"
        : "本机 Python 在线 · 可用内置 MFE 优化，矢量阵列需要 Optiland";
      status.textContent=bridgeReady;
      updateBridgeControls();
      bar.hidden=false;
    }).catch(()=>{});

    async function request(kind) {
      if(!curDesign||bridgeBusy)return;
      const revision=designRevision, array=kind==="array";
      const n=Number($("dBridgeGrid").value);
      const payload=array ? {design:curDesign,grid:[n,n],span_um:300,vectorial:true,
        pol:curDesign.polarization||"H",species:curDesign.species||"Rb87"} : {design:curDesign};
      bridgeBusy=true;
      updateBridgeControls();
      status.textContent=array?"正在计算 "+n+"×"+n+" 矢量光镊阵列…":"正在求解本机 TRF 候选…";
      try {
        const resp=await fetch("/api/optiland/"+kind,{
          method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)
        });
        const data=await resp.json();
        if(revision!==designRevision)return;
        if(!resp.ok||!data.ok)throw Error(data.error||"未收到有效结果");
        if(array) {
          showReport(data);
          status.textContent="已完成 "+n+"×"+n+" 矢量阵列计算 · 轴上 Strehl "+data.analysis.psf.strehl.toFixed(4);
        } else if($("designMode").hidden||document.querySelector("dialog[open]")) {
          status.textContent="工作窗口已切换，本次候选已丢弃，处方未改动。";
        } else {
          const title=data.engine==="optiland"?"本机 Optiland TRF":"本机内置 MFE / TRF";
          previewOptimization("local",title,data);
          status.textContent="候选已生成 · 当前处方未改动";
        }
      } catch(error) {
        if(revision===designRevision)status.textContent=(array?"本机计算失败。":"本机优化未应用。")+error.message;
      } finally {
        bridgeBusy=false;
        updateBridgeControls();
      }
    }
    $("dBridgeArray").onclick=()=>request("array");
    $("dBridgeOpt").onclick=()=>request("optimize");
  })();
  $("dToggleSurf").onclick = () => {
    showSurfaces = !showSurfaces;
    if (!showSurfaces) openAsphSurf = null;
    renderLDE();
  };
  $("dSurfAdd").onclick = () => {
    const comps = curDesign.components;
    const insertAt = Math.min(Math.max(1, selected + 1), comps.length - 1);
    let idx = comps.length;
    let id = "S" + idx;
    while (comps.some(c => c.id === id)) id = "S" + (++idx);
    comps.splice(insertAt, 0, {
      id, kind: "SURFACE", surfType: "STANDARD", label: "自定义表面",
      R: 0, d: 10, glass: "AIR", ca: 12.7, conic: 0, asphere: [], varD: false,
    });
    selected = insertAt;
    recalc();
  };
  $("dSurfExpand").onclick = () => {
    const c = curDesign.components[selected];
    if (!c || !["DOUBLET", "SINGLET", "WINDOW", "PLATE", "REAL_OBJECTIVE"].includes(c.kind)) return;
    const oldId = c.id;
    curDesign = D.expandComponentToSurfaces(curDesign, selected);
    recalc();
    message(`已将 ${oldId} 展开为独立表面，可逐面编辑曲率/厚度/材料/非球面。`, true);
  };

  $("dAddComp").onclick = () => {
    const kind = $("dAddKind").value;
    const comps = curDesign.components;
    const insertAt = Math.max(1, comps.length - 1);
    const id = kind === "DOUBLET" ? "L" + comps.length : (kind === "WINDOW" ? "WIN" + comps.length : (kind === "SURFACE" ? "S" + comps.length : kind.slice(0, 3) + comps.length));
    const defaults = {
      DOUBLET:   { id, kind: "DOUBLET",   part: "AC254-150-B", label: "新增消色差透镜", reversed: false, d: 140, varD: true },
      SINGLET:   { id, kind: "SINGLET",   part: "LA1433-B",    label: "新增平凸透镜",   reversed: false, d: 140, varD: true },
      SURFACE:   { id, kind: "SURFACE",   surfType: "STANDARD", label: "自定义表面", R: 50, d: 5, glass: "N-BK7", ca: 12.7, conic: 0, asphere: [], varD: false },
      PLATE:     { id, kind: "PLATE",     part: "DMLP805",     label: "新增二向色/PBS", d: 40, varD: false },
      WINDOW:    { id, kind: "WINDOW",    part: "WIN-FS-4mm",  label: "新增石英窗",     t: 4.0, g: "F_SILICA", ca: 16, d: 10, varD: true },
      REAL_OBJECTIVE: { id, kind, part: "OBJ-OPEN-NA047-F26", label: "NA 0.46 开源多片物镜", d: 10, varD: false },
      OBJECTIVE: { id: "OL", kind: "OBJECTIVE", part: "OBJ-NA055-F20", label: "新增高NA物镜", compThickness: 4.0, d: 10, varD: false },
    };
    const fresh=defaults[kind] || defaults.DOUBLET;
    const baseId=fresh.id;
    for (let n=2;comps.some(c=>c.id===fresh.id);n++) fresh.id=baseId+"_"+n;
    comps.splice(insertAt, 0, fresh);
    selected=insertAt;
    recalc();
  };

  $("dSynthBtn").onclick = () => {
    const res = D.synthesizeTweezer4f({
      wave: curAnalysis.wavelengths.primaryNm || 813,
      wave2: curAnalysis.wavelengths.secondaryNm || 0,
      wIn: Number($("dW0").value) || 2.0,
      fillRatio: (Number($("sFill").value) || 72) / 100,
      objPart: $("sObj").value,
      winThick: Number($("sWin").value) || 4.0,
      powerMw: Number($("dPower").value) || 1.5,
      twoInch: $("sTwoInch").checked,
    });
    install(res.design);
  };

  const exportName=()=>String(curDesign.name||"cold_atom_optics").replace(/[\\/:*?"<>|]/g,"-");
  $("dExportZmx").onclick = () => {
    dlFile(D.toZmx(curDesign), exportName() + ".zmx");
  };
  $("dExportBom").onclick = () => {
    const bom = D.toAlignmentBOM(curDesign, curAnalysis);
    dlFile("\uFEFF" + bom.csv, exportName() + "-装调BOM.csv", "text/csv;charset=utf-8");
  };
  $("dExportJson").onclick = () => {
    dlFile(JSON.stringify(D.snapshotDesign(curDesign), null, 2), exportName() + ".optics.json", "application/json");
  };

  function openDesign(loaded) {
    install(JSON.parse(JSON.stringify(loaded.design||loaded)));
    // Plain design files contain the editor settings but no numerical array.
    // Reuse only the exact prescription matches checked by vectorFocusRows.
    let keepFocus=false;
    try { keepFocus=!!(focusReport && D.focusScan(curDesign,focusReport).vector); } catch {}
    if(loaded.design && loaded.analysis) {
      showReport(loaded);
      $("dReport").scrollIntoView({block:"nearest"});
    }
    focusReport=loaded.array?.focus_scan?loaded:(keepFocus?focusReport:(builtInReport??focusReport));
  }
  const example=$("dArrayExample");
  const builtInReport=example?JSON.parse(example.textContent):null;
  if(example){
    // The example is available for matched focus scans, not the active design's result.
    focusReport=builtInReport;
    $("dLoadArray").hidden=false;
    $("dLoadArray").onclick=()=>{
      try { openDesign(builtInReport); }
      catch(err) { message("无法载入阵列示例。"+err.message); }
    };
  }
  $("dImportZmx").onclick = () => $("dZmxFile").click();
  $("dZmxFile").onchange = async () => {
    const f = $("dZmxFile").files[0];
    $("dZmxFile").value = "";
    if (!f) return;
    try {
      const bytes=new Uint8Array(await f.arrayBuffer());
      const enc=bytes[0]===255&&bytes[1]===254?"utf-16le":bytes[0]===254&&bytes[1]===255?"utf-16be":"utf-8";
      const txt=new TextDecoder(enc,{fatal:true}).decode(bytes);
      const loaded=/\.json$/i.test(f.name)?JSON.parse(txt):D.fromZmx(txt,f.name.replace(/\.[^.]+$/,""),curDesign?.customGlasses||null);
      openDesign(loaded);
    } catch (err) {
      alert("导入失败：" + err.message);
    }
  };

  if ($("dCoating")) {
    $("dCoating").onchange = () => {
      const v = $("dCoating").value || "auto";
      if (v === "auto") delete curDesign.coating;
      else curDesign.coating = v;
      recalc();
    };
  }
  if ($("dImportAgf") && $("dAgfFile")) {
    $("dImportAgf").onclick = () => $("dAgfFile").click();
    $("dAgfFile").onchange = async () => {
      const f = $("dAgfFile").files[0];
      $("dAgfFile").value = "";
      if (!f) return;
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const enc = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
        const txt = new TextDecoder(enc).decode(bytes);
        const parsed = D.parseAgf(txt, f.name);
        if (!parsed.imported) throw Error("未在文件中解析到支持的 Sellmeier 1 / Schott 玻璃数据");
        curDesign.customGlasses = { ...(curDesign.customGlasses || {}), ...parsed.glasses };
        recalc();
        if (showSurfaces) renderSurfaceLDE();
        message(`已从 ${f.name} 导入 ${parsed.imported} 种玻璃` + (parsed.skipped ? `（跳过 ${parsed.skipped} 种暂不支持的公式）` : "") + "，可在逐面 LDE 材料下拉框中选用。", true);
      } catch (err) {
        message("导入 .AGF 失败：" + err.message);
      }
    };
  }
  if ($("dGlassSample")) {
    $("dGlassSample").onclick = () => {
      $("dGlassName").value = "N-LASF9";
      $("dGlassB").value = "2.00029547, 0.298926886, 1.80691843";
      $("dGlassC").value = "0.0121426017, 0.0538736236, 156.530829";
    };
  }
  if ($("dGlassAdd")) {
    $("dGlassAdd").onclick = () => {
      const name = String($("dGlassName").value || "").trim().toUpperCase();
      if (!name || !/^[A-Z0-9._-]+$/.test(name)) return message("请输入有效玻璃名（仅限字母、数字、点、短横线或下划线）。");
      const parseVec = s => String(s || "").trim().split(/[\s,;，]+/).filter(Boolean).map(Number);
      const B = parseVec($("dGlassB").value), C = parseVec($("dGlassC").value);
      if (B.length !== 3 || C.length !== 3 || !B.every(Number.isFinite) || !C.every(Number.isFinite))
        return message("请输入 3 项 Sellmeier 系数 B1,B2,B3 与 C1,C2,C3 (μm²)。");
      const rec = { formula: "sellmeier1", B, C, source: "手动录入" };
      const testN = D.refractiveIndex(name, Number(curDesign.wave || 813), { [name]: rec });
      if (!Number.isFinite(testN) || testN < 1.0) return message("输入的 Sellmeier 系数在主波长处未给出有效折射率。");
      curDesign.customGlasses = { ...(curDesign.customGlasses || {}), [name]: rec };
      $("dGlassName").value = ""; $("dGlassB").value = ""; $("dGlassC").value = "";
      recalc();
      if (showSurfaces) renderSurfaceLDE();
      message(`已添加自定义玻璃 ${name}（n=${testN.toFixed(5)}），可在逐面 LDE 中选用。`, true);
    };
  }

  // One-click bridge to the existing Vector Publication Drawing Tab!
  $("dSendToDraw").onclick = () => {
    try {
      refreshDrawing();
      if(drawing && window.loadDesignDrawing(drawing))setMode("draw");
    }catch(error){alert("无法出图。"+error.message)}
  };

  // Expose bridge hooks for bidirectional workflow and tests.
  window.__opticsDesignUI = {
    setMode,
    loadDesignPreset,
    loadDesignObject,
    ensureDesignReady,
    getState: () => ({ design: curDesign, analysis: curAnalysis, report: curReport }),
  };

  try {
    const qMode = new URLSearchParams(window.location.search).get("mode");
    if (qMode === "design" || qMode === "draw") setMode(qMode);
  } catch {}
})();
