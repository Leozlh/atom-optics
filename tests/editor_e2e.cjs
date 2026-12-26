"use strict";
// Run after python3 cold_atoms.py, with playwright and a local Chrome installation.
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
async function main(){
  const browser=await chromium.launch({channel:process.env.OPTICS_BROWSER||"chrome",headless:true});
  try{
    const context=await browser.newContext({acceptDownloads:true,offline:true});
    const page=await context.newPage(), errors=[];
    page.setDefaultTimeout(6000);
    page.on("pageerror",e=>errors.push(e.message));
    page.on("dialog",d=>d.accept());
    await page.setContent(fs.readFileSync(path.join(__dirname,"../build/光路绘图.html"),"utf8"));
    const download=async(id,name)=>{
      const [file]=await Promise.all([page.waitForEvent("download"),page.click("#"+id)]);
      assert.equal(file.suggestedFilename(),name);
      return fs.readFileSync(await file.path());
    };
    const load=async(name,buffer)=>{
      await page.setInputFiles("#file",{name,mimeType:"application/json",buffer});
    };
    await page.selectOption("#preset","里德堡双光子激发");
    await page.selectOption("#width","89");
    const [x,y]=await Promise.all(["AOD X","AOD Y"].map(t=>page.locator("#sheet").getByText(t,{exact:true}).boundingBox()));
    assert.ok(x.y+x.height<=y.y||y.y+y.height<=x.y||x.x+x.width+2<=y.x);
    const title="光镊阵列与原子重排";
    await page.selectOption("#preset",title);
    // P15: Experimental occupancy matrix import -> @sites + loading/rearrangement fidelity stats + undo
    const origSource=await page.inputValue("#source");
    const expMatrix=Buffer.from(JSON.stringify({
      loaded:[[1,0,1,0],[0,1,1,0],[1,0,1,1]],
      rearranged:[[0,0,0,0],[1,1,1,0],[1,1,1,0]],
      target:[[0,0,0,0],[1,1,1,0],[1,1,1,0]],
    }));
    await page.setInputFiles("#sitesFile",{name:"exp_array.json",mimeType:"application/json",buffer:expMatrix});
    await page.waitForFunction(()=>/装载率 58\.3%/.test(document.getElementById("mapFidelity")?.textContent||""));
    assert.match(await page.innerText("#mapFidelity"),/装载率 58\.3%.*保留率 85\.7%.*重排填充 100\.0%.*无缺陷/);
    assert.match(await page.inputValue("#source"),/@sites Rearranged \| \.\.\.\.\/ooo\.\/ooo\./);
    await page.click("#undoBtn");
    assert.equal(await page.inputValue("#source"),origSource);
    await page.locator("#channels").getByRole("button",{name:"移动光镊"}).click();
    await page.check("#dim");
    assert.equal(await page.locator("#sheet").getByText(/Fluorescence/).count(),0);
    const cell=page.locator("#grid button").first();
    await cell.click();await cell.click();
    assert.match(await page.innerText("#status"),/原子数不同/);
    const job=JSON.parse(await download("save",title+".json"));
    assert.equal(job.options.channel,"move-852");
    assert.equal(job.options.dim,true);
    job.options.width=115.5;job.options.dpi=600;
    job.source=job.source.replace("Rb-87","^{87}Rb");
    await load("fig.2.json",Buffer.from(JSON.stringify(job)));
    await page.waitForSelector("#sheet tspan");
    const saved=await download("save","fig.2.json");
    assert.equal(JSON.parse(saved).options.width,115.5);
    await page.selectOption("#preset","光纤阵列寻址与读出");
    await load("fig.2.json",saved);
    await page.waitForSelector("#sheet tspan");
    assert.equal(await page.inputValue("#source"),job.source);
    const svg=await download("svg","fig.2-move-852.svg");
    assert.match(svg.toString(),/<tspan/);
    const png=await download("png","fig.2-move-852.png");
    assert.equal(png.readUInt32BE(16),Math.round(115.5*600/25.4));
    const phys=png.indexOf("pHYs");assert.ok(phys>0);
    assert.equal(png.readUInt32BE(phys+4),Math.round(600/.0254));
    await page.emulateMedia({media:"print"});
    for(const el of ["header","aside","#channels","#status"])assert.ok(await page.isHidden(el));
    assert.ok(await page.isVisible("#sheet svg"));
    const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true});
    assert.equal(pdf.subarray(0,4).toString(),"%PDF");
    await page.emulateMedia({media:"screen"});
    await load("test.v3.txt",Buffer.from("Laser > L1 > PD"));
    await page.waitForFunction(()=>document.querySelector("#source").value==="Laser > L1 > PD");
    await download("svg","test.v3.svg");
    await page.click("#tabDesign");
    await page.waitForSelector("#dPreview svg");
    const trap="光镊 4f 中继 + 高 NA 物镜 + 真空窗";
    await page.selectOption("#dPreset",trap);
    const gap=id=>page.getByLabel(id+" 后间距 (mm)",{exact:true});
    const win=gap("WIN"), l1=gap("L1");
    const oldGap=await win.inputValue(), oldL1=await l1.inputValue();
    const lensBox=await page.locator("#dLens").boundingBox();
    const plotBox=await page.locator("#dLayout").boundingBox();
    assert.ok(lensBox.y+lensBox.height<=plotBox.y && Math.abs(lensBox.x-plotBox.x)<5);
    const explorer=await page.locator("#dExplorer").boundingBox();
    assert.ok(explorer.x+explorer.width<=lensBox.x);
    await page.selectOption("#dRayMode","wave");
    assert.equal(await page.locator("#dLayoutSvg [data-series]").count(),2);
    assert.match(await page.innerText("#dRayLegend"),/813 nm.*780 nm/s);
    await page.selectOption("#dRayMode","mono");
    assert.equal(await page.locator('#dRayLegend [stroke-dasharray="2 3"]').count(),1);
    await page.selectOption("#dRayMode","field");
    await page.click('[data-group="analysis"]');
    await page.click('[data-open="spot"]');
    assert.equal(await page.locator("#dSpotNumbers tr").count(),3);
    await page.click('[data-view="summary"]');
    await page.click('[data-group="optimize"]');
    await page.emulateMedia({colorScheme:"dark"});
    for(const id of ["dOptFocus","dOpt4f","dOptDesens"]){
      await page.click("#"+id);
      const prop=page.locator("#dProposal");
      assert.equal(await prop.evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(255, 255, 255)");
      for (const [variant,col,dashes] of [["current",2,"7 3"],["candidate",3,"none"]]){
        const line=prop.locator('[data-variant="'+variant+'"] [data-series] polyline').first();
        assert.equal(await line.getAttribute("stroke-dasharray"),dashes);
        const cell=prop.locator("#dPropMetrics tbody td:nth-child("+col+")").first();
        assert.equal(await line.evaluate(el=>getComputedStyle(el).stroke),await cell.evaluate(el=>getComputedStyle(el).color));
      }
      assert.ok(await prop.locator("#dPropMetrics td[data-change]").count()>=5);
      assert.match(await prop.locator("#dPropMetrics").innerText(),/评价函数/);
      if(id==="dOptDesens"){
        assert.match(await prop.locator("#dPropMetrics").innerText(),/倾斜 ΔOPD RSS/);
        assert.ok(await prop.locator('[data-change="worse"]').count()>0);
      }
      if(id==="dOpt4f"){
        await page.setViewportSize({width:390,height:844});
        assert.ok(await prop.locator(".d-tbl-wrap").evaluateAll(nodes=>nodes.every(t=>t.scrollWidth<=t.clientWidth)));
        await page.setViewportSize({width:1280,height:720});
      }
      await page.keyboard.press("Escape");
      await prop.waitFor({state:"hidden"});
      assert.equal(await win.inputValue(),oldGap);
    }
    await page.emulateMedia({colorScheme:"light"});
    await page.click("#dStoreRef");
    await page.click("#dLayoutSvg [aria-label='定位 L2'] text");
    assert.match(await page.innerText("#dPicked"),/L2/);
    await page.getByRole("button",{name:"WIN",exact:true}).click();
    assert.ok(await page.isVisible("#dLayoutSvg .selected[aria-label='定位 WIN']"));
    await page.click("#dLock");
    for(const id of ["dOptFocus","dOpt4f","dOptDesens"])assert.ok(await page.isDisabled("#"+id));
    await page.click("#dOnly");
    await page.selectOption("#dStep","0.1");
    await page.click("#dPlus");
    assert.equal(await win.inputValue(),"7.36254");
    assert.match(await page.innerText("#dKpis"),/-99.78/);
    assert.match(await page.innerText("#dCompareInfo"),/WIN \+0\.1 mm/);
    await page.click("#dOptFocus");
    assert.equal(await win.inputValue(),"7.36254");
    assert.doesNotMatch(await page.innerText("#dPropChanges"),/L1/);
    await page.click("#dDiscard");
    assert.equal(await win.inputValue(),"7.36254");
    await page.click("#dOptFocus");
    await page.click("#dApply");
    assert.equal(await l1.inputValue(),oldL1);
    const focused=await win.inputValue();
    assert.ok(Math.abs(Number(focused)-Number(oldGap))<.0001);
    await page.click("#dUndo");
    assert.equal(await win.inputValue(),"7.36254");
    await page.click("#dRedo");
    assert.equal(await win.inputValue(),focused);
    await page.selectOption("#dStep","0.001");
    await page.click("#dScan");
    assert.equal(await page.locator("#dCurve [data-sample]").count(),41);
    await page.selectOption("#dMetric","depth");
    await page.click("#dCurve [data-sample='21']");
    assert.equal(await win.inputValue(),focused);
    assert.match(await page.innerText("#dSampleInfo"),/阱深/);
    await page.click("#dApplySample");
    assert.ok(Math.abs(Number(await win.inputValue())-Number(focused)-.001)<1e-8);
    await page.click("#dRestoreRef");
    assert.equal(await win.inputValue(),oldGap);
    await page.locator("#dSlider").press("ArrowRight");
    assert.equal(await win.inputValue(),"7.26354");
    await page.keyboard.press("Control+z");
    assert.equal(await win.inputValue(),oldGap);
    await page.fill("#dFieldMax","2.5");
    await page.locator("#dFieldMax").blur();
    assert.ok(await page.isVisible("#dLayoutSvg [data-failure='6']"));
    await page.selectOption("#dRayMode","wave");
    assert.equal(await page.locator("#dLayoutSvg [data-failure]").count(),0);
    await page.click("#dWarnings [data-failure='6']");
    assert.equal(await page.inputValue("#dRayMode"),"field");
    assert.match(await page.inputValue('#surfBody tr.selected input[data-sfield="comment"]'),/L2/);
    await page.click("#dToggleSurf");
    await page.click("#dRestoreRef");
    await page.uncheck("#dCompare");
    assert.equal(await page.locator("#dLayoutSvg [data-reference]").count(),0);
    await page.click("#dCheckPsf");
    assert.match(await page.innerText("#dPsfResult"),/1\.238 μm/);
    const design=JSON.parse(await download("dExportJson",trap+".optics.json"));
    assert.equal(design.components[1].r1,66.68);
    const zmx=await download("dExportZmx",trap+".zmx");
    await page.selectOption("#dPreset","780 nm 荧光读出筒镜成像");
    assert.ok(await page.isHidden("#dPsfResult"));
    await page.setInputFiles("#dZmxFile",{name:"exchange.zmx",mimeType:"text/plain",
      buffer:Buffer.from("\uFEFF"+zmx.toString(),"utf16le")});
    await page.waitForFunction(name=>document.querySelector("#dPreset").value===name,trap);
    await page.check("#dDetail");
    await page.selectOption("#dPaperWidth","89");
    await page.click("#dSendToDraw");
    assert.equal(await page.inputValue("#width"),"89");
    assert.match(await page.innerText("#stats"),/89/);
    const transferred=JSON.parse(await download("save",trap+".json"));
    assert.deepEqual(transferred.design,design);
    assert.equal(transferred.options.detail,true);
    assert.equal(transferred.options.channel,"");
    assert.doesNotMatch(transferred.source,/Laser/);
    const oldSource=await page.inputValue("#source");
    await page.click("#mixOpen");
    await page.waitForSelector("#mixPreview svg");
    await page.click("#mixAll");
    assert.ok(await page.isDisabled("#mixApply"));
    await page.click("#mixCancel");
    assert.equal(await page.inputValue("#source"),oldSource);
    await page.click("#mixOpen");
    await page.selectOption("#mixWave","813");
    await page.click("#mixApply");
    assert.equal(await page.locator("#channels button").count(),8);
    const full=JSON.parse(await download("save","冷原子五模块联图.json"));
    assert.equal(full.recipe.trapNm,813);
    await page.click("#mixOpen");
    await page.uncheck("#mix-rydberg");
    await page.click("#mixApply");
    assert.doesNotMatch(await page.inputValue("#source"),/420 blue/);
    await load("mixed.json",Buffer.from(JSON.stringify(full)));
    await page.waitForFunction(()=>document.querySelector("#source").value.includes("420 blue"));
    await page.click("#mixOpen");
    assert.equal(await page.inputValue("#mixWave"),"813");
    assert.ok(await page.isChecked("#mix-rydberg"));
    await page.click("#mixCancel");
    const objective=require("../examples/open_objective_na047.optics.json");
    const nominalGap = objective.components.at(-2).d;
    const shiftedGap = Number((nominalGap + .003).toFixed(12));
    await page.click("#tabDesign");
    await page.selectOption("#dPreset",objective.name);
    await page.click('[data-group="analysis"]');
    await page.click('[data-curve="mtf"]');
    await page.waitForSelector("#dIQChart svg");
    assert.match(await page.innerText("#dIQNote"),/3001.*64×64/);
    const curveCsv=await download("dIQCSV","mtf-813nm-F3.csv");
    assert.equal(curveCsv.toString().trim().split("\n").length,301);
    const curveSvg=await download("dIQSVG","mtf-813nm-F3.svg");
    assert.match(curveSvg.toString(),/标量衍射 MTF/);
    assert.doesNotMatch(curveSvg.toString(),/crosshair|NaN/);
    await page.selectOption("#dIQMode","geo");
    await page.fill("#dIQBand","400");
    await page.waitForSelector("#dIQChart svg");
    await page.press("#dIQSample","End");
    assert.match(await page.innerText("#dIQValue"),/400 lp/);
    await page.click('[data-curve="fan"]');
    await page.selectOption("#dIQWave","1");
    await page.waitForSelector("#dIQChart svg");
    assert.equal(await page.locator("#dIQChart .curve-track").count(),2);
    assert.match(await page.textContent("#dIQChart"),/780 nm/);
    await page.click('[data-curve="field"]');
    await page.selectOption("#dIQField","0");
    await page.waitForSelector("#dIQWarn:not(:empty)");
    assert.match(await page.innerText("#dIQWarn"),/请选择离轴/);
    assert.ok(await page.isDisabled("#dIQCSV"));
    assert.equal(await page.locator("#dIQChart svg").count(),0);
    await page.selectOption("#dIQField","2");
    await page.waitForSelector("#dIQChart svg");
    assert.match(await page.innerText("#dIQValue"),/畸变/);
    const beforeIQ=await page.innerText("#dIQValue");
    await win.fill(String(shiftedGap));
    await win.press("Tab");
    await page.waitForSelector("#dIQChart svg");
    const afterIQ=await page.innerText("#dIQValue");
    assert.notEqual(beforeIQ,afterIQ);
    for(const [action,value] of [["dUndo",beforeIQ],["dRedo",afterIQ],["dUndo",beforeIQ]]){
      await page.click("#"+action);
      await page.waitForSelector("#dIQChart svg");
      assert.equal(await page.innerText("#dIQValue"),value);
      assert.equal(await page.getAttribute("#dEnlarge","aria-pressed"),"true");
    }
    await page.click("#dStoreRef");
    await page.waitForSelector('#dIQChart [data-series="base"]',{state:"attached"});
    await win.fill(String(shiftedGap));
    await win.press("Tab");
    await page.waitForSelector('#dIQChart [data-series="base"]',{state:"attached"});
    assert.match(await page.innerText("#dIQValue"),/Δ T -3\s+S -3/);
    await page.check("#dIQDelta");
    const deltaSvg=await download("dIQSVG","field-780nm-F3-delta.svg");
    assert.match(deltaSvg.toString(),/data-series="delta"/);
    assert.doesNotMatch(deltaSvg.toString(),/data-series="base"|crosshair/);
    const waveTwo=page.getByRole("spinbutton",{name:"波长 2 (nm)",exact:true});
    await waveTwo.fill("795");
    await waveTwo.press("Tab");
    await page.waitForSelector("#dIQWarn:not(:empty)");
    assert.equal(await page.inputValue("#dIQWave"),"1");
    assert.match(await page.innerText("#dIQWarn"),/基准中没有 795/);
    assert.equal(await page.locator('#dIQChart [data-series="base"]').count(),0);
    await waveTwo.fill("780");
    await waveTwo.press("Tab");
    await page.waitForSelector('#dIQChart [data-series="delta"]',{state:"attached"});
    const deltaCsv=await download("dIQCSV","field-780nm-F3-vs-base.csv");
    assert.match(deltaCsv.toString(),/base_T_focus_um.*delta_distortion_pp/);
    await page.uncheck("#dIQDelta");
    await page.click('[data-curve="mtf"]');
    await page.waitForSelector('#dIQChart [data-series="base"]',{state:"attached"});
    await page.click("#dIQGrid");
    await page.waitForSelector("#dIQTableCSV:enabled");
    assert.equal(await page.locator("#dIQRows button").count(),6);
    await page.fill("#dIQTarget","199.9");
    assert.match(await page.innerText("#dIQFreqLabel"),/199.331 lp/);
    await page.press("#dIQFrequency","End");
    const gridCsv=await download("dIQTableCSV","mtf-all-400lpmm.csv");
    assert.equal(gridCsv.toString().trim().split("\n").length,7);
    await page.locator("#dIQRows button").first().click();
    await page.waitForSelector('#dIQChart [data-series="base"]',{state:"attached"});
    assert.match(await page.innerText("#dIQValue"),/400 lp/);
    assert.equal(await page.inputValue("#dIQWave"),"0");
    assert.equal(await page.inputValue("#dIQField"),"0");
    await page.click("#dRestoreRef");
    await page.waitForSelector('#dIQChart [data-series="base"]',{state:"attached"});
    assert.match(await page.innerText("#dIQValue"),/Δ T 0\s+S 0/);
    // P13: Proposal pre-apply all-field MTF comparison preserves manual baseline
    await win.fill(String(shiftedGap));
    await win.press("Tab");
    await page.click('[data-group="optimize"]');
    await page.click("#dOptFocus");
    await page.waitForSelector("#dPropMtf:enabled");
    await page.click("#dPropMtf");
    await page.waitForSelector("#dIQTableCSV:enabled");
    assert.equal(await page.innerText("#dIQColBaseT"),"当前 T");
    assert.equal(await page.innerText("#dIQColCurT"),"候选 T");
    assert.match(await page.innerText("#dIQGridStatus"),/未应用处方且不覆盖手工基准/);
    assert.equal(await page.locator("#dIQRows button").count(),6);
    await page.locator("#dIQRows button").first().click();
    await page.waitForSelector("#dIQGridPreview:not([hidden])");
    assert.match(await page.innerText("#dIQGridPreviewRead"),/候选 T .*当前 T /);
    await page.check("#dIQGridPreviewDelta");
    await page.waitForSelector('#dIQGridPreviewChart [data-series="delta"]',{state:"attached"});
    const candCsv=await download("dIQTableCSV",await page.evaluate(()=>{
      const label=document.querySelector("#dIQFreqLabel").textContent.replace(/\s*lp\/mm$/,"").trim();
      return "candidate-vs-current-mtf-all-"+label+"lpmm.csv";
    }));
    assert.match(candCsv.toString(),/current_T,candidate_T,delta_T,current_S,candidate_S,delta_S/);
    await page.click("#dIQClose");
    await page.click("#dDiscard");
    assert.equal(await win.inputValue(),String(shiftedGap));
    // Manual baseline at the nominal spacing must remain intact!
    await page.click("#dRestoreRef");
    assert.equal(await win.inputValue(),String(nominalGap));
    await page.uncheck("#dCompare");
    await page.waitForSelector('#dIQChart [data-series="ideal"]',{state:"attached"});
    assert.ok(await page.isHidden("#dIQGrid"));
    await page.click('[data-group="analysis"]');
    await page.click('[data-open="summary"]');
    await page.click('[data-group="optimize"]');
    await page.click("#dToggleSurf");
    assert.equal(await page.locator("#surfBody tr").count(),11);
    assert.equal(await page.locator('#surfBody select[data-sfield="type"]').evaluateAll(els=>els.filter(e=>e.value==="EVENASPH").length),2);
    await page.click("#dSendToDraw");
    assert.match(await page.inputValue("#source"),/813 trap: Iris@.*OL@.*P@.*Atoms@/);
    const reportPath=path.join(__dirname,"../build/冷原子阵列性能六联图.json");
    if (process.env.OPTICS_REQUIRE_REPORT) assert.ok(fs.existsSync(reportPath), "Run make release first");
    if(fs.existsSync(reportPath)){
      const array = JSON.parse(fs.readFileSync(reportPath, "utf8")).array;
      await page.click("#tabDesign");
      if(await page.isVisible("#dLoadArray")){
        await page.click("#dLoadArray");
        assert.match(await page.innerText("#dReportSummary"),/25\/25/);
        await page.click('[data-group="optimize"]');
        await page.click("#dMerit");
        const editor=page.locator("#mDialog");
        assert.equal(await page.inputValue("#mMode"),"vector");
        await page.click("#mRun");
        await page.waitForSelector("#mMtf:enabled");
        await page.click("#mMtf");
        await page.waitForSelector("#dIQTableCSV:enabled");
        assert.match(await page.innerText("#dIQGridTitle"),/评价函数 · 候选 vs 当前/);
        assert.match(await page.innerText("#dIQGridStatus"),/可比 6\/6 组/);
        await page.click("#dIQClose");
        assert.equal(await win.inputValue(),String(nominalGap));
        const target=editor.getByLabel("第 2 行目标",{exact:true});
        await target.fill("0.999");
        assert.ok(await page.isDisabled("#mApply"));
        await editor.getByLabel("第 2 行必须满足").check();
        await page.click("#mRun");
        await page.waitForSelector("#mNote:not([hidden])");
        await page.getByText(/未找到满足全部硬约束/).waitFor();
        assert.ok(await page.isDisabled("#mApply"));
        await target.fill("0.85");
        await page.click("#mSave");
        assert.equal(await win.inputValue(),String(nominalGap));
        await page.click("#dMerit");
        assert.equal(await target.inputValue(),"0.85");
        await page.click("#mCancel");
        await page.click("#dLoadArray");
        await page.click("#dReportFocus");
        assert.equal(await win.inputValue(),String(nominalGap));
        const csv=await download("dFocusExport","焦面扫描.csv");
        assert.ok(csv.toString().trim().split("\n").length >= 10);
        await page.click("#dDiscard");
        await page.click('[data-group="optimize"]');
        await page.click("#dLock");
        await page.click("#dThroughFocus");
        assert.ok(await page.isDisabled("#dApply"));
        await page.click("#dDiscard");
        await page.click("#dUndo");
      }
      await page.setInputFiles("#dZmxFile", reportPath);
      await page.waitForSelector("#dReport:not([hidden])");
      assert.equal(await page.locator("#dSiteMap button").count(),25);
      await page.locator("#dSiteMap button").nth(12).click();
      assert.match(await page.innerText("#dSiteReadout"),/第 3 行第 3 列/);
      assert.match(await page.innerText("#dReportModel"),/零光程差.*1\.434 mW/);
      assert.match(await page.innerText("#dReportModel"), /镀膜透射.*最小功率/);
      assert.equal(await page.locator("#dSiteMap [data-low]").count(),
        array.sites.filter(s => s.converged && s.strehl < .80).length);
      await page.selectOption("#dMapMetric","peak_i_mw_um2");
      assert.match(await page.innerText("#dSiteReadout"),/第 3 行第 3 列.*峰值光强/);
      assert.equal(await page.locator("#dSiteMap [data-low]").count(),0);
      await page.selectOption("#dMapMetric","u_mk");
      await page.fill("#dPower","2");
      await page.locator("#dPower").blur();
      assert.ok(await page.isHidden("#dReport"));
      // Import a custom 2-colour 3x3 Cs133 focus-scan report (935 nm magic tweezer + 852 nm imaging)
      const customDesign=structuredClone(objective);
      customDesign.name="Cs133_2Color_Test";
      customDesign.wave=935; customDesign.wave2=852; customDesign.powerMw=2.0;
      const baseGap=customDesign.components.at(-2).d;
      const sites9=Array.from({length:9},(_,i)=>({ix:i%3,iy:Math.floor(i/3),converged:true,strehl:.74,u_mk:1.3,peak_i_mw_um2:.42}));
      const customReport={
        design:customDesign,
        analysis:{engine:"optiland",wave_nm:935,psf:{mode:"vectorial",strehl:.95,converged:true,strehl_reference:"zero_opd_vector"}},
        array:{species:"Cs133",wave_nm:935,power_mw_per_trap:2.0,power_mw_per_trap_pupil:1.912,
          pupil:{clip_transmission:.956},intensity_model:"parseval",strehl_reference:"zero_opd_vector",
          psf_mode:"vectorial",polarization:"V",grid_shape:[3,3],n_sites:9,sites:sites9,
          focus_scan:{source_design:customDesign,waves_nm:[935,852],planes:[
            {dz_um:-.5,gap_mm:Number((baseGap-.0005).toFixed(12)),strehl:[Array(9).fill(.89),Array(9).fill(.86)],depths_mk:Array(9).fill(1.7)},
            {dz_um:0,gap_mm:baseGap,strehl:[Array(9).fill(.74),Array(9).fill(.81)],depths_mk:Array(9).fill(1.3)}
          ]}}
      };
      await page.setInputFiles("#dZmxFile",{name:"custom_cs_report.json",mimeType:"application/json",
        buffer:Buffer.from(JSON.stringify(customReport))});
      await page.waitForSelector("#dReport:not([hidden])");
      assert.equal(await page.innerText("#dReportFocus"),"比较双色焦面");
      await page.click("#dReportFocus");
      assert.match(await page.innerText("#dFocusSource"),/935 \/ 852 nm.*V 偏振.*Cs133.*每色 9 位点/);
      await page.click("#dDiscard");
      await page.click('[data-group="optimize"]');
      await page.click("#dMerit");
      assert.equal(await page.locator("#mMode option").first().innerText(),"双色矢量 · 3×3 阵列");
      await page.click("#mRun");
      await page.waitForSelector("#mApply:enabled");
      await page.click("#mApply");
      assert.equal(await win.inputValue(),String(Number((baseGap-.0005).toFixed(12))));
      // P8 Zemax-aligned System Explorer checks (Aperture EPD/Apodization, 3-wave table, 2D diagonal fields)
      await page.selectOption("#dApType","epd");
      await page.fill("#dEpd","24");
      await page.locator("#dEpd").blur();
      await page.selectOption("#dApod","uniform");
      assert.match(await page.innerText("#dApSummary"),/均匀入瞳.*24\.00 mm/);
      await page.selectOption("#dWavePreset","rb87_3");
      assert.equal(await page.locator("#dWaveBody tr").count(),3);
      await page.selectOption("#dRayMode","wave");
      assert.equal(await page.locator("#dLayoutSvg [data-series]").count(),3);
      await page.selectOption("#dFieldPreset","2d_diag");
      assert.equal(await page.locator("#dFieldBody tr").count(),4);
      assert.match(await page.innerText("#dFieldSummary"),/含 2D/);
      // P9 Editable Surface LDE + STO switch + Vignetting UI
      if(await page.isHidden("#surfWrap")) await page.click("#dToggleSurf");
      await page.waitForSelector("#surfWrap:not([hidden])");
      await page.click('#surfBody button[data-sact="sto"][data-si="1"]');
      assert.match(await page.innerText("#dApSummary"),/STO S2/);
      await page.click("#dUndo");
      await page.click("#dToggleVig");
      await page.waitForSelector("#dVigWrap:not([hidden])");
      await page.click("#dSetVig");
      // P10 Expand a lens into SURFACE rows, toggle varR in LDE, open Merit Editor achromat preset & verify surface vars table
      await page.click("#dSurfExpand");
      await page.waitForSelector('#surfBody input[data-sfield="varR"]');
      await page.locator('#surfBody input[data-sfield="varR"]').first().click();
      await page.click("#dMerit");
      await page.selectOption("#mMode","quick");
      await page.selectOption("#mPreset","achromat");
      await page.waitForSelector("#mSurfVarsWrap:not([hidden])");
      assert.ok(await page.locator("#mSurfVars tr").count()>=2);
      await page.click("#mCancel");
      // P14 Custom glass (.AGF + manual Sellmeier) & coating transmission UI
      await page.locator("#dGlassCoat summary").click();
      await page.click("#dGlassSample");
      await page.click("#dGlassAdd");
      await page.waitForSelector("#dGlassTbl:not([hidden])");
      assert.match(await page.innerText("#dGlassBody"),/N-LASF9/);
      assert.ok(await page.locator('#surfBody select[data-sfield="glass"]').first().locator('option[value="N-LASF9"]').count()===1);
      const agfBuf=Buffer.from("NM MY_FLINT 1 600400 1.600 40.0 0 0 1 1\nCD 2.48 -0.01 0.015 0.0003 0 0\n");
      await page.setInputFiles("#dAgfFile",{name:"test_catalog.agf",mimeType:"text/plain",buffer:agfBuf});
      assert.match(await page.innerText("#dGlassBody"),/MY_FLINT/);
      const beforeTrans=await page.innerText("#dTransSummary");
      await page.selectOption("#dCoating","UNCOATED");
      const bareTrans=await page.innerText("#dTransSummary");
      assert.notEqual(beforeTrans,bareTrans);
      assert.match(await page.innerText("#dKpis"),/主波长透过率/);
      await page.selectOption("#dCoating","auto");
      await page.getByRole("button",{name:"删除自定义玻璃 MY_FLINT"}).click();
      assert.doesNotMatch(await page.innerText("#dGlassBody"),/MY_FLINT/);

      // P19 2D Wavefront OPD Map + 2D FFT PSF + Noll/Fringe Zernike UI
      await page.click('#dResults [data-view="zernike"]');
      await page.waitForFunction(()=>/FFT Strehl/.test(document.getElementById("dWFNote")?.textContent||""));
      assert.match(await page.innerText("#dWFNote"),/FFT Strehl/);
      await page.selectOption("#dWFBasis","fringe");
      await page.check("#dWFLog");
      await page.selectOption("#dWFView","psf");
      await page.waitForSelector("#dZernikeSvg svg");
      await page.selectOption("#dWFView","suite");

      // P20 Merit Editor DLS solver selector
      await page.click("#dMerit");
      await page.selectOption("#mMode","quick");
      assert.equal(await page.inputValue("#mSolver"),"dls");
      await page.click("#mCancel");

      // P21 Editable TDE table & Monte Carlo histogram SVG
      await page.click('#dResults [data-view="tol"]');
      await page.locator("#dTdeDetails summary").click();
      assert.ok(await page.locator("#dTdeBody tr").count()>=4);
      await page.click("#dRunTol");
      await page.waitForSelector("#dMcHistSvg svg");
      assert.equal(await page.isDisabled("#dTolCSV"),false);

      // P23 Double-bounce ghost focus overlay in 2D Layout
      await page.check("#dShowGhosts");
      await page.waitForSelector("#dLayoutSvg [data-ghost]");
      assert.match(await page.innerText("#dPickHint"),/鬼像/);
      await page.uncheck("#dShowGhosts");

      // P25 ZH/EN i18n toggle & journal publication style preset
      await page.click("#langToggle");
      assert.equal(await page.innerText("header h1"),"Optics Workbench");
      await page.click("#langToggle");
      assert.equal(await page.innerText("header h1"),"光路工作台");
      await page.click("#tabDraw");
      await page.selectOption("#journalPreset","prl-1col");
      assert.equal(await page.inputValue("#width"),"86");
      // P27 Unified workbench header parity & drawing explorer toggle
      const drawHeaderH=(await page.locator("header").boundingBox()).height;
      await page.click("#drawExplorerToggle");
      assert.equal(await page.locator("#drawMode aside").isVisible(),false);
      await page.click("#drawExplorerToggle");
      assert.equal(await page.locator("#drawMode aside").isVisible(),true);
      await page.click("#tabDesign");
      const designHeaderH=(await page.locator("header").boundingBox()).height;
      assert.ok(Math.abs(drawHeaderH-designHeaderH)<=1,`Header height mismatch: ${drawHeaderH} vs ${designHeaderH}`);

      // P28 Full bidirectional Design <-> Publication Figure workflow
      await page.selectOption("#dPreset","光镊 4f 中继 + 高 NA 物镜 + 真空窗");
      await page.selectOption("#dPaperWidth","180");
      await page.check("#dIncludeSites");
      await page.check("#dIncludeMetrics");
      await page.selectOption("#dPaperPanels","spot+wf");
      await page.click("#dSendToDraw");
      await page.waitForSelector("#sheet svg .fc-metrics");
      assert.equal(await page.locator("#sheet svg .fc-panel").count(),3);
      assert.equal(await page.innerText("#drawLinkBadge"),"来自光路设计");
      assert.ok(await page.isHidden("#drawSyncDesign"));
      assert.ok(await page.isVisible("#drawEditInDesign"));

      // Edit back in design, mutate spacing, verify live stale detection & 1-click sync
      await page.click("#drawEditInDesign");
      await page.waitForSelector("#designMode:not([hidden])");
      if(await page.isHidden("#dLensScroll")) await page.click("#dToggleSurf");
      const winGap=page.getByLabel("WIN 后间距 (mm)",{exact:true});
      const prevWinVal=Number(await winGap.inputValue());
      await winGap.fill(String((prevWinVal+0.15).toFixed(3)));
      await winGap.press("Enter");
      await page.click("#tabDraw");
      await page.waitForSelector("#drawLinkBar.stale");
      assert.equal(await page.innerText("#drawLinkBadge"),"设计已更新");
      assert.ok(await page.isVisible("#drawSyncDesign"));
      await page.click("#drawSyncDesign");
      await page.waitForFunction(()=>!document.getElementById("drawLinkBar")?.classList.contains("stale"));
      assert.equal(await page.innerText("#drawLinkBadge"),"来自光路设计");
      assert.equal(await page.locator("#sheet svg .fc-panel").count(),3);

      // Bind live design parameters into cold-atom module composer
      await page.click("#mixOpen");
      await page.waitForSelector("#mixPreview svg");
      await page.check("#mixBindDesign");
      await page.waitForFunction(()=>/已绑定设计/.test(document.getElementById("mixInfo")?.textContent||""));
      await page.click("#mixApply");
      assert.equal(await page.innerText("#drawLinkBadge"),"已绑定光路设计");
      assert.match(await page.inputValue("#source"),/绑定设计/);

      // Reverse bridge: send schematic channel to Optical Design for ray-tracing
      await page.click("#drawToDesign");
      await page.waitForSelector("#designMode:not([hidden])");
      await page.waitForSelector("#dLayoutSvg svg");
      assert.match(await page.innerText("#dMessage"),/已从论文出图通道/);
    }
    assert.deepEqual(errors,[]);
    console.log("Offline bundle passed the browser checks");
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
