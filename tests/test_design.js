"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../editor/design.js");
const O = require("../editor/optics.js");

test("Sellmeier glass indices match Schott/Corning reference values", () => {
  assert.ok(Math.abs(D.refractiveIndex("F_SILICA", 587.56) - 1.45846) < 2e-4);
  assert.ok(Math.abs(D.refractiveIndex("F_SILICA", 813) - 1.45310) < 2e-4);
  assert.ok(Math.abs(D.refractiveIndex("N-BK7", 587.56) - 1.51680) < 2e-4);
  assert.ok(Math.abs(D.refractiveIndex("N-BAF10", 587.56) - 1.67003) < 2e-4);
  assert.ok(Math.abs(D.refractiveIndex("N-SF6HT", 587.56) - 1.80518) < 2e-4);
  assert.equal(D.refractiveIndex("AIR", 813), 1.0);
});

test("Rb-87 optical dipole trap matches published polarizability & trap frequencies", () => {
  const t1064 = D.calcRb87Trap(1064, 1.0, 0.85, 1.0);
  assert.ok(t1064.valid);
  assert.ok(Math.abs(t1064.alphaAU - 686.2) < 5.0);
  const t813 = D.calcRb87Trap(813, 1.0, 0.85, 1.0);
  assert.ok(t813.uMk > 0.9 && t813.uMk < 1.1);
  assert.ok(t813.frKhz > 100 && t813.frKhz < 130);
  const res780 = D.calcRb87Trap(780.24, 1.0, 1.0, 1.0);
  assert.equal(res780.valid, false);
});

test("all cold-atom presets analyze cleanly, optimize, export ZMX & render in vector editor", () => {
  for (const [name, preset] of Object.entries(D.PRESETS)) {
    const res = D.analyze(preset);
    if (preset.components.some(c=>c.kind==="REAL_OBJECTIVE")) {
      assert.ok(Math.abs(res.gauss1.totalLength-50.08399)<.01, name);
    } else assert.ok(res.gauss1.totalLength > 100, name);
    assert.ok(res.fields.length >= 2, name);
    for (const svg of [D.renderLayoutSVG(preset, res), D.renderSpotSVG(preset, res), D.renderBeamSVG(preset, res)]) {
      assert.match(svg, /^<svg\b/);
      assert.doesNotMatch(svg, /NaN|Infinity|undefined/);
    }
    const opt = D.optimize(preset, "focus");
    assert.ok(opt.analysis.fields[0].strehl >= 0.95, `${name} post-opt Strehl`);
    // ZMX bidirectional check
    const zmx = D.toZmx(opt.design);
    assert.match(zmx, /MODE SEQ/);
    assert.match(zmx, /WAVM 1/);
    const back = D.fromZmx(zmx);
    assert.equal(back.wave, preset.wave);
    assert.ok(back.components.length >= 4);
    // Downstream bridge to publication vector editor
    const dsl = D.toEditorDSL(opt.design, opt.analysis);
    const scene = O.render(dsl, { wave: preset.wave, width: 180 });
    assert.deepEqual(scene.warnings, [], `${name} DSL warnings`);
    assert.ok(scene.count >= 4);
    // Alignment BOM
    const bom = D.toAlignmentBOM(opt.design, opt.analysis);
    assert.ok(bom.rows.length === opt.design.components.length);
    assert.match(bom.csv, /25mm孔位/);
  }
});

test("vacuum cell window mismatch triggers spherical aberration & Strehl drop", () => {
  const matched = JSON.parse(JSON.stringify(D.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"]));
  const res4 = D.optimize(matched, "focus").analysis;
  assert.ok(res4.fields[0].strehl > 0.98);
  const mismatched = JSON.parse(JSON.stringify(matched));
  mismatched.components.find(c => c.id === "WIN").t = 6.0;
  const res6 = D.optimize(mismatched, "focus").analysis;
  assert.ok(res6.fields[0].strehl < 0.25);
  assert.ok(res6.fields[0].opdRms > 0.5);
  assert.ok(res6.warnings.some(w => w.includes("衍射极限")));
});

test("4f tweezer auto-synthesizer selects diffraction-limited Thorlabs pair", () => {
  const synth = D.synthesizeTweezer4f({
    wave: 813, wave2: 780, wIn: 1.8, fillRatio: 0.72,
    objPart: "OBJ-NA065-F18", winThick: 4.0, twoInch: true,
  });
  assert.ok(synth.analysis.fields[0].strehl > 0.95);
  assert.ok(synth.analysis.rb87.valid);
  assert.ok(synth.design.components.some(c => /^AC508-/.test(c.part || "")));
});

test("Zernike decomposition, TDE sensitivity, TIRR irregularity, inverse sensitivity & desensitized opt", () => {
  const p = JSON.parse(JSON.stringify(D.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"]));
  const opt = D.optimize(p, "focus");
  const z0 = D.fitZernike(opt.analysis.fields[0]);
  assert.equal(z0.terms.length, 9); // Z4..Z11 + Z22
  assert.ok(z0.rmsWaves < 0.05);
  assert.match(D.renderZernikeSVG(opt.analysis), /^<svg\b/);

  // Single-surface TIRR irregularity must measurably degrade OPD/Strehl on both L2 and WIN!
  const withTirrL2 = JSON.parse(JSON.stringify(opt.design));
  withTirrL2.components.find(c => c.id === "L2").tirrWaves = 1.0;
  const resTirrL2 = D.analyze(withTirrL2);
  assert.ok(resTirrL2.fields[0].opdRms > opt.analysis.fields[0].opdRms + 0.05);
  assert.ok(resTirrL2.fields[0].strehl < 0.85);
  const withTirrWin = JSON.parse(JSON.stringify(opt.design));
  withTirrWin.components.find(c => c.id === "WIN").tirrWaves = 1.0;
  assert.ok(D.analyze(withTirrWin).fields[0].opdRms > opt.analysis.fields[0].opdRms + 0.005);

  const sens = D.runSensitivity(opt.design, "standard");
  assert.ok(sens.worstOffenders.length >= 6);
  assert.ok(sens.worstOffenders[0].deltaOpd > 0.01);
  assert.match(D.renderSensitivitySVG(sens), /^<svg\b/);

  const inv = D.runInverseSensitivity(opt.design, "standard", 0.025);
  assert.ok(inv.length >= 6);
  assert.ok(inv[0].allowable > 0);

  const mc = D.runMonteCarlo(opt.design, "standard", 24, 7);
  assert.equal(mc.nTrials, 24);
  assert.ok(mc.strehlMedian > 0.6 && mc.strehlP05 <= mc.strehlMedian);

  const des = D.optimizeDesensitized(opt.design);
  assert.ok(des.analysis.fields[0].strehl > 0.95);
});

test("shared catalog locks prescription, coating range, and fails on unknown materials", () => {
  const lens=D.CATALOG["AC254-100-B"];
  assert.deepEqual([lens.r1,lens.r2,lens.r3,lens.t1,lens.t2,lens.g1,lens.g2],
    [66.68,-53.7,-259.41,4,1.5,"N-LAK22","N-SF6HT"]);
  assert.equal(D.CATALOG["LA1433-B"].t1,3.1);
  for(const c of Object.values(D.CATALOG))assert.ok(D.SOURCES[c.source]||c.model);
  assert.throws(()=>D.refractiveIndex("UNKNOWN",813),/未知玻璃/);
  const [trap,,,blue]=Object.values(D.PRESETS);
  assert.ok(D.analyze(blue).warnings.some(w=>/480.*镀膜/.test(w)));
  // With centroid-referenced piston+tilt removed, the 0.7° edge of the 813 nm preset is diffraction-limited.
  assert.ok(D.analyze(trap).fields.at(-1).strehl > 0.90);
  // Larger off-axis field must still trigger the off-axis Strehl warning.
  assert.ok(D.analyze({...trap,fieldsDeg:[0,2.5]}).warnings.some(w=>w.includes("离轴")));
  assert.throws(()=>D.analyze({...trap,w0:0}),/束腰/);
});

test("ZMX keeps tolerances and source fields but never reapplies a stale snapshot",()=>{
  const p=structuredClone(Object.values(D.PRESETS)[0]);
  p.wave=812.75;p.fieldsDeg=[0,.1,.2,.3];
  Object.assign(p.components[1],{tirrWaves:.12,deltaN:.0001,decenterX:.021,tiltXDeg:.03});
  const z=D.toZmx(p);
  const d=D.fromZmx(z.replace(/\n/g,"\r\n"));
  assert.deepEqual(d,D.snapshotDesign(p));
  assert.equal(D.analyze(d).fields[0].strehl,D.analyze(p).fields[0].strehl);
  const changed=D.fromZmx(z.replace("DISZ 94.000000000","DISZ 95.000000000"));
  assert.equal(changed.components[0].d,95);
  assert.match(changed.importWarnings.join(" "),/修改/);
  const flat=D.toZmx(p,false);
  assert.doesNotMatch(flat,/ODX1/);
  assert.equal(D.fromZmx(flat).wave,812.75);
  assert.deepEqual(D.fromZmx(flat).fieldsDeg,p.fieldsDeg);
  assert.throws(()=>D.fromZmx(flat.replace("N-LAK22","UNKNOWN")),/未知玻璃/);
  assert.throws(()=>D.fromZmx(flat.replace("UNIT MM","UNIT IN")),/毫米/);
  const diagZmx = D.fromZmx(flat.replace("XFLN 0.0000", "XFLN 0.2500"));
  assert.equal(diagZmx.fields[0].x, 0.25);
  assert.equal(D.fromZmx(flat).role,"");
});

test("design bridge preserves actual pupils, relay foci, dual colours and legibility in all 160 layouts",()=>{
  for(const p of Object.values(D.PRESETS)){
    const job=D.toDrawing(p);
    assert.equal(job.options.width,89);
    assert.equal(job.options.top,true);
    assert.doesNotMatch(job.source,/Laser/);
    if(p.role==="read")assert.match(job.source,/780 read: Iris@.*DM@.*TL@.*sCMOS@/);
    else if (p.components.some(c=>c.kind==="REAL_OBJECTIVE")) assert.match(job.source,/813 trap: Iris@.*OL@.*P@.*Atoms@/);
    else assert.match(job.source,/L1@.* F .*L2@/);
    if(p.role==="blue"){
      assert.match(job.source,/480 blue: .* >2\.5 F2@0\.035/);
      assert.match(job.source,/1013 ir: .* >2\.5 F2@0\.058 >2\.7 F3@0\.035/);
      assert.doesNotMatch(D.toDrawing({...p,wave2:0}).source,/^1013 ir:/m);
    }
    for(const variant of [job,D.toDrawing(p,{detail:true})])
    for(const top of [true,false])for(const width of [84,86,89,120,173,178,180,183]){
      const scene=O.render(variant.source,{...variant.options,top,width});
      if(variant.options.detail)assert.ok(scene.texts.some(t=>t.left));
      assert.deepEqual(scene.warnings,[]);
      assert.ok(Math.min(...scene.texts.map(t=>t.size*width*72/25.4/scene.view[2]))>=6.2);
    }
  }
});

test("scalar PSF has finite pupil broadening and responds to a mismatched window",()=>{
  const p=structuredClone(Object.values(D.PRESETS)[0]);
  const a=D.computePSF(p);
  assert.ok(a.waistUm>D.analyze(p).wEffUm && a.waistUm<1.4);
  assert.ok(a.strehl>.99 && a.strehl<=1.0000001);
  assert.ok(a.rb87.valid);
  p.components.find(c=>c.id==="WIN").t=6;
  assert.ok(D.computePSF(p).strehl<.25);
});

test("physical objective keeps seven surfaces and one symbol through saved JSON and ZMX",()=>{
  const design=require("../examples/open_objective_na047.optics.json");
  assert.deepEqual(design,D.PRESETS[design.name]);
  const quick=D.analyze(design);
  assert.ok(Math.abs(quick.atomTrap.uMk/D.computePSF(design,quick).atomTrap.uMk-1)<.02);
  const snapshot=D.snapshotDesign(design);
  const faces=D.expandSurfaces(design).filter(s=>s.ci===1);
  assert.equal(faces.length,7);
  assert.equal(faces.filter(s=>s.surfType==="EVENASPH").length,2);
  assert.equal(D.fromZmx(D.toZmx(design,false)).components.filter(c=>c.surfType==="EVENASPH").length,2);
  assert.deepEqual(D.fromZmx(D.toZmx(snapshot)),snapshot);
  const job=D.toDrawing(snapshot);
  assert.equal(job.source.match(/OL@/g).length,1);
  snapshot.components[1].reversed=true;
  const rev=D.expandSurfaces(snapshot).filter(s=>s.ci===1);
  assert.equal(rev[0].glass,faces[5].glass);
  assert.equal(rev[0].d,faces[5].d);
  assert.equal(rev[1].asphere[0],-faces[5].asphere[0]);
  snapshot.components[1].reversed=false;
  for (const f of snapshot.components[1].surfaces.slice(0,3))f.ca=22;
  assert.throws(()=>D.analyze(snapshot),/相交/);
  assert.equal(D.expandSurfaces(design)[1].ca,14);
});

test("all gap optimizers respect V, including a fully locked prescription", () => {
  const d=structuredClone(Object.values(D.PRESETS)[0]);
  d.components.forEach(c=>{c.varD=false;});
  d.components.at(-1).varD=true; // the image plane has no following gap
  d.components.at(-2).d+=.1;
  const original=structuredClone(d);
  assert.deepEqual(D.variableGaps(d),[]);
  for (const fn of [D.optimize,p=>D.optimize(p,"4f"),D.optimizeDesensitized])
    assert.throws(()=>fn(d),/未选择优化间距/);
  assert.deepEqual(d,original);
  const ci=d.components.length-2;
  d.components[ci].varD=true;
  assert.deepEqual(D.variableGaps(d),[ci]);
  const before=D.analyze(d);
  assert.ok(Math.abs(before.gauss1.zWaistOffset*1000+99.78)<.01);
  assert.ok(!before.warnings.some(w=>w.includes("近镜聚焦")), "image plane is not the WIN surface");
  const out=D.optimize(d);
  assert.ok(out.analysis.fields[0].strehl>.9999);
  assert.ok(Math.abs(out.analysis.gauss1.zWaistOffset*1000)<.2);
  assert.deepEqual(out.design.components.slice(0,ci),original.components.slice(0,ci));
  assert.equal(d.components[ci].d,original.components[ci].d);
});

test("scan samples match independent estimates, omit invalid gaps and preserve null trap depth", () => {
  const [trap,,read]=Object.values(D.PRESETS);
  const before=structuredClone(trap);
  const ci=trap.components.length-2;
  const samples=D.scanGap(trap,ci,.001);
  assert.equal(samples.length,41);
  assert.equal(samples[20].d,trap.components[ci].d);
  assert.ok(samples[20].strehl>samples[0].strehl && samples[20].strehl>samples[40].strehl);
  for(const row of [samples[0],samples[21],samples[40]]) {
    const probe=structuredClone(trap);
    probe.components[ci].d=row.d;
    const a=D.analyze(probe);
    assert.deepEqual([row.strehl,row.waist,row.depth,row.defocus,row.rms],
      [a.fields[0].strehl,a.wEffUm,a.rb87Effective.uMk,a.gauss1.zWaistOffset*1000,a.fields[0].rmsUm]);
  }
  assert.deepEqual(trap,before);
  assert.equal(D.scanGap(trap,ci,1).length,28);
  assert.ok(D.scanGap({...read,wave:780.24},1,.1,1).every(row=>row.depth===null));
  assert.throws(()=>D.scanGap(trap,ci+1,.001),/步长/);
  assert.throws(()=>D.scanGap(trap,ci,0),/步长/);
  const test={...trap,fieldsDeg:[0,2.5]};
  const invalid=D.scanGap(test,0,500,1);
  assert.ok(invalid[0].strehl>0);
  assert.match(invalid.at(-1).error,/无有效光线/);
  assert.equal(invalid.at(-1).strehl,undefined);
});

test("blocked rays report the first offending surface and selectable diagnostic in layout", () => {
  const [trap]=Object.values(D.PRESETS);
  const d={...trap,fieldsDeg:[0,2.5]};
  const a=D.analyze(d), f=a.fields.at(-1);
  assert.equal(f.clippedCount,1);
  assert.equal(f.failures[0].surface,6);
  assert.equal(f.failures[0].ci,2);
  assert.equal(f.failures[0].pts.length,8);
  assert.match(a.issues.find(x=>x.surface===6).message,/第 7 面.*L2.*1\/61/);
  const xml=D.renderLayoutSVG(d,a,D.analyze(trap));
  assert.match(xml,/data-ci="2" data-failure="6"/);
  assert.match(xml,/data-reference="true"/);
  assert.equal((xml.match(/role="button"/g)||[]).length,d.components.length);
  assert.doesNotMatch(xml,/NaN|Infinity|undefined/);
  const stops=[1,2].map(i=>({ci:i,id:"S"+i,ca:.5,surfType:"STOP",glass:"AIR",z:i,d:1}));
  const ray=D.traceRay3D(stops,813,0,2,0,0,1);
  assert.equal(ray.failSurface,0);
  assert.match(ray.failReason,/S1/);
});

test("layout keys, actual traced wavelengths, clipping and monochrome dashes agree", () => {
  for (const preset of Object.values(D.PRESETS)) {
    const res=D.analyze(preset);
    const fields=D.layoutRays(res), waves=D.layoutRays(res,"wave"), mono=D.layoutRays(res,"mono");
    assert.equal(new Set(fields.map(r=>r.color)).size,res.fields.length);
    assert.deepEqual(waves.map(r=>r.field),[res.fields.find(f=>!f.fieldDeg),res.fieldWave2]);
    assert.equal(new Set(mono.map(r=>r.color)).size,1);
    assert.equal(new Set(mono.map(r=>r.dash)).size,mono.length);
    for (const [mode,series] of [["field",fields],["wave",waves],["mono",mono]]) {
      const svg=D.renderLayoutSVG(preset,res,null,{mode});
      assert.equal((svg.match(/data-series=/g)||[]).length,series.length);
      series.forEach(({color,dash},i)=>{
        assert.ok(svg.includes('data-series="'+i+'" stroke="'+color+'"'));
        assert.ok(svg.includes('stroke-dasharray="'+(dash||"none")+'"'));
      });
    }
    const spot=D.renderSpotSVG(preset,res);
    for(const {color} of fields) assert.ok(spot.includes('fill="'+color+'"'));
  }
  const [trap]=Object.values(D.PRESETS);
  const edge=D.analyze({...trap,fieldsDeg:[0,2.5]});
  assert.match(D.renderLayoutSVG(trap,edge),/data-failure="6"/);
  assert.doesNotMatch(D.renderLayoutSVG(trap,edge,null,{mode:"wave"}),/data-failure=/);
  const single=D.analyze({...trap,wave2:0});
  assert.deepEqual(D.layoutRays(single,"wave").map(r=>r.field),single.fields);
});

test("optimization pairs share a physical scale and use distinct, legible line styles", () => {
  const [trap]=Object.values(D.PRESETS);
  const other=structuredClone(trap);
  other.components[1].d+=10;
  const a=D.analyze(trap), b=D.analyze(other);
  const plot=(p,analysis,match,variant)=>D.renderLayoutSVG(p,analysis,null,{match,variant});
  const before=plot(trap,a,b,"current"), after=plot(other,b,a,"candidate");
  const ticks=svg=>svg.match(/<line [^>]*stroke="#edf2f5"[^>]*>/g);
  assert.ok(ticks(before).length>=2);
  assert.deepEqual(ticks(before),ticks(after));
  assert.notEqual(D.comparisonInk.current,D.comparisonInk.candidate);
  const lightness=hex=>hex.slice(1).match(/../g).map(x=>parseInt(x,16)/255)
    .map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
    .reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0);
  for(const [svg,ink,dash,bg] of [[before,D.comparisonInk.current,"7 3","#e9f1ff"],
                                 [after,D.comparisonInk.candidate,"none","#fff0df"]]) {
    assert.ok(svg.includes('stroke="'+ink+'" stroke-width="1.45" stroke-dasharray="'+dash+'"'));
    assert.ok((lightness(bg)+.05)/(lightness(ink)+.05)>=4.5);
  }
});

test("all optimizer previews score actual rounded prescriptions and expose trade-offs", () => {
  for (const [i,p] of Object.values(D.PRESETS).entries()) {
    const original=structuredClone(p);
    const base=D.analyze(p);
    for (const mode of ["focus","4f","sensitivity"]) {
      const start=D.optimizationMerit(p,base,mode);
      const result=mode==="sensitivity"?D.optimizeDesensitized(p):D.optimize(p,mode);
      const end=D.optimizationMerit(result.design,D.analyze(result.design),mode);
      assert.ok(Number.isFinite(start.cost) && start.cost>=0);
      assert.ok(end.cost<=start.cost+1e-9, p.name+" "+mode);
      if(mode==="sensitivity" && i===0){
        assert.ok(Math.abs(start.tiltRss-.016395526)<1e-8);
        assert.ok(end.tiltRss<start.tiltRss);
        assert.ok(result.analysis.fields[0].rmsUm>base.fields[0].rmsUm);
      }
      if(mode==="4f" && i===0)assert.ok(Math.abs(start.chiefHeight-.232200776)<1e-8);
      if(mode==="4f" && i===2)assert.equal(start.chiefHeight,null);
      assert.deepEqual(p,original);
    }
  }
});

test("Through-focus scans only the image gap and ignores clipped or invalid minima",()=>{
  for(const design of Object.values(D.PRESETS)){
    const original=JSON.stringify(design);
    const s=D.focusScan(design);
    assert.equal(s.vector,false);
    assert.equal(s.ci,design.components.length-2);
    assert.equal(s.rows.length,21);
    assert.equal(s.rows[s.current].d,design.components.at(-2).d);
    const f=D.analyze(design).fields;
    assert.equal(s.rows[s.current].worst,Math.min(...f.map(v=>v.strehl)));
    assert.equal(s.rows[s.current].maxRms,Math.max(...f.map(v=>v.rmsUm)));
    assert.equal(JSON.stringify(design),original);
  }
  const scan={current:1,rows:[{d:1,r:-2},{d:2,r:2},{d:3,r:.01,clipped:1},{d:4,error:"invalid"}]};
  assert.equal(D.bestFocus(scan,"r","zero"),1);
  assert.equal(D.bestFocus(scan,"r","min"),0);
  assert.equal(D.bestFocus(scan,"r","max"),1);
  assert.equal(D.bestFocus(scan,"missing","max"),-1);
});

test("Three-colour focus keeps signed shifts, requires matching report and rejects stale planes",()=>{
  const d=D.snapshotDesign(Object.values(D.PRESETS).find(p=>p.components.some(c=>c.kind==="REAL_OBJECTIVE")));
  const filled=x=>Array(25).fill(x);
  const plane=(dz,s,t,u)=>({dz_um:dz,gap_mm:Number((d.components.at(-2).d+dz/1000).toFixed(12)),
    strehl:[filled(s),filled(t),filled(.96)],depths_mk:filled(u)});
  const report={design:structuredClone(d),array:{strehl_reference:"zero_opd_vector",intensity_model:"parseval",
    polarization:"H",species:"Rb87",wave_nm:813,n_sites:25,power_mw_per_trap:d.powerMw,
    sites:Array.from({length:25},(_,i)=>({ix:i%5,iy:Math.floor(i/5),converged:true,strehl:.7,u_mk:1})),
    focus_scan:{source_design:structuredClone(d),waves_nm:[813,780,795],
      planes:[plane(-.8,.85,.84,2),plane(-.6,.91,.78,1.7),plane(0,.7,.8,1)]}}};
  const s=D.focusScan(d,report);
  assert.ok(s.vector);
  assert.equal(s.current,2);
  assert.equal(D.bestFocus(s,"common","max"),0);
  assert.equal(D.bestFocus(s,"worst","max"),1);
  assert.equal(s.rows[0].pass,25);
  assert.equal(s.rows[2].pass,0);
  assert.equal(s.rows[1].uniformity,0);
  assert.equal(s.rows[0].limiting,"780");
  const arrays=report.array.focus_scan.planes;
  arrays[0].strehl[0][12]=.8;
  for(const k of [0,4,20,24])arrays[1].strehl[0][k]=.8;
  const points=D.focusScan(d,report);
  assert.equal(points.rows[0].weak,"中心");
  assert.equal(points.rows[1].weak,"四角");
  const trial=structuredClone(d);
  trial.components.at(-2).varD=false;
  trial.components.at(-2).d=s.rows[0].d;
  assert.equal(D.focusScan(trial,report).current,0);
  trial.components.at(-2).d+=.00001;
  assert.equal(D.focusScan(trial,report).vector,false);
  assert.equal(D.focusScan({...d,powerMw:2},report).vector,false);
  const edited=structuredClone(report);
  edited.design.w0+=.1;
  assert.equal(D.focusScan(edited.design,edited).vector,false);
  report.array.focus_scan.planes[0].strehl[1].pop();
  assert.equal(D.focusScan(d,report).vector,false);
});

const M=require("../editor/merit.js");
function solveMerit(ctx,cfg) {
  const it=M.search(ctx,cfg);
  let state;
  do {state=it.next();}while(!state.done);
  return state.value;
}
function meritFixture(){
  const design=structuredClone(Object.values(D.PRESETS)[0]);
  return M.context(design,D.analyze(design));
}

test("Local TRF drafts copy only unlocked numbers and verify solver status and hard limits",()=>{
  const ctx=meritFixture(), d=ctx.design;
  const last=d.components.length-2;
  d.components.forEach((c,i)=>c.varD=i===last);
  const original=structuredClone(d);
  const data={design:structuredClone(d),n_vars:1,success:true,feasible:true,merit_before:1e-7,merit_after:5e-8};
  data.design.components[last].d+=0.001;
  data.design.components[0].d=1;
  data.design.wave=999;
  const result=M.localPreview(ctx,data);
  assert.deepEqual(result.issues,[]);
  assert.equal(result.design.wave,d.wave);
  assert.equal(result.design.components[last].d,data.design.components[last].d);
  assert.deepEqual(result.design.components.slice(0,last),d.components.slice(0,last));
  assert.deepEqual(d,original);
  for(const bad of [{success:false},{feasible:false},{merit_after:1e-6}])
    assert.ok(M.localPreview(ctx,{...data,...bad}).issues.length);
  assert.throws(()=>M.localPreview(ctx,{...data,n_vars:2}),/不匹配/);
  assert.throws(()=>M.localPreview(ctx,{...data,merit_after:null}),/有限/);
  const cfg=M.defaults(ctx,"quick");
  cfg.rows.push({key:"strehl",target:1.1,relation:"ge",field:"worst",hard:true,weight:0});
  d.meritEditor=cfg;
  assert.throws(()=>M.localPreview(ctx,data),/目标/);
  assert.match(M.localPreview(ctx,{...data,objective:"editor"}).issues.join(),/硬约束/);
});

test("Merit rows use explicit fields, one-sided limits and weighted RMS contributions",()=>{
  const ctx=meritFixture(), cfg=M.defaults(ctx);
  const [a,b,c]=cfg.rows;
  Object.assign(a,{field:0,target:ctx.analysis.fields[0].strehl-.1,weight:2});
  Object.assign(b,{relation:"le",target:1000,weight:1,hard:true});
  Object.assign(c,{target:ctx.analysis.gauss1.zWaistOffset*1000+.2,weight:1});
  const val=M.current(ctx,cfg);
  assert.ok(Math.abs(val.score-Math.sqrt(.06/4))<1e-10);
  assert.equal(val.items[1].term,0);
  assert.ok(Math.abs(val.items[0].percent-100/3)<1e-9);
  assert.ok(val.feasible);
  assert.equal(val.items[1].value,Math.max(...ctx.analysis.fields.map(f=>f.rmsUm)));
  a.relation="ge";
  assert.equal(M.current(ctx,cfg).items[0].term,0);
  b.weight=0; b.target=0;
  assert.equal(M.current(ctx,cfg).feasible,false);
  assert.equal(M.current(ctx,cfg).items[1].percent,0);
});

test("Merit search respects bounds, leaves locked gaps and drafts intact, survives JSON",()=>{
  const ctx=meritFixture(), cfg=M.defaults(ctx), original=JSON.stringify(ctx.design);
  const last=cfg.gaps.length-1, start=ctx.design.components[last].d;
  cfg.gaps.forEach((g,i)=>g.enabled=i===last);
  cfg.gaps[last].min=start-.00005;
  cfg.gaps[last].max=start+.00005;
  cfg.rows=[M.operand(ctx,"quick","defocus")];
  const result=solveMerit(ctx,cfg);
  assert.ok(result.applicable && result.after.score<result.before.score);
  assert.equal(result.design.components[last].d,cfg.gaps[last].max);
  assert.deepEqual(result.atLimit,[last]);
  ctx.design.components.forEach((c,i)=>{if(i!==last)assert.equal(result.design.components[i].d,c.d);});
  assert.equal(JSON.stringify(ctx.design),original);
  const saved=JSON.parse(JSON.stringify(D.snapshotDesign(result.design)));
  assert.deepEqual(M.restore(M.context(saved,D.analyze(saved))),cfg);
  // The narrow search can finish within one frame. Cancel a full multi-gap run.
  const task=M.search(ctx,M.defaults(ctx));
  assert.equal(task.next().done,false);
  task.return();
  assert.equal(JSON.stringify(ctx.design),original);
});

test("Merit editor rejects invalid settings and cannot apply impossible constraints",()=>{
  const ctx=meritFixture(), cfg=M.defaults(ctx);
  for(const mutate of [x=>x.rows.forEach(r=>r.weight=0),x=>x.rows[0].weight=-1,
    x=>x.rows[0].field=100,x=>x.rows[0].target=NaN,x=>x.rows[1].key="__proto__",
    x=>x.gaps[0].min=x.gaps[0].max,x=>x.gaps.forEach(g=>g.enabled=false)]) {
    const bad=structuredClone(cfg); mutate(bad);
    assert.throws(()=>solveMerit(ctx,bad));
  }
  cfg.gaps.forEach((g,i)=>g.enabled=i===cfg.gaps.length-1);
  Object.assign(cfg.rows[0],{relation:"ge",target:1.1,hard:true});
  const result=solveMerit(ctx,cfg);
  assert.equal(result.after.items[0].failed,true);
  assert.equal(result.applicable,false);
});

test("Vector merit ranks only calculated planes, rejects stale vectors and obeys hard limits",()=>{
  const design=D.snapshotDesign(Object.values(D.PRESETS).find(p=>p.components.some(c=>c.kind==="REAL_OBJECTIVE")));
  const base=design.components.at(-2).d;
  const full=x=>Array(25).fill(x);
  const plane=(dz,s,t)=>({dz_um:dz,gap_mm:Number((base+dz/1000).toFixed(12)),
    strehl:[full(s),full(t),full(.95)],depths_mk:full(1.5)});
  const report={design:structuredClone(design),array:{strehl_reference:"zero_opd_vector",intensity_model:"parseval",
    polarization:"H",species:"Rb87",wave_nm:813,n_sites:25,power_mw_per_trap:design.powerMw,
    sites:Array.from({length:25},(_,i)=>({ix:i%5,iy:Math.floor(i/5),converged:true,strehl:.7,u_mk:1.5})),
    focus_scan:{source_design:structuredClone(design),waves_nm:[813,780,795],
      planes:[plane(-.8,.85,.84),plane(-.6,.91,.78),plane(0,.7,.8)]}}};
  const ctx=M.context(design,D.analyze(design),report),cfg=M.defaults(ctx);
  assert.equal(cfg.mode,"vector");
  const initial=solveMerit(ctx,cfg);
  assert.ok(initial.applicable);
  assert.equal(initial.after.point.worst,.85);
  Object.assign(cfg.rows[1],{relation:"ge",target:.9,hard:true,weight:0});
  const limited=solveMerit(ctx,cfg);
  assert.equal(limited.after.point.worst,.91);
  assert.ok(limited.applicable);
  const saved=JSON.parse(JSON.stringify(D.snapshotDesign(limited.design)));
  assert.deepEqual(M.restore(M.context(saved,D.analyze(saved),report)),cfg);
  saved.powerMw+=1;
  assert.throws(()=>M.restore(M.context(saved,D.analyze(saved),report)),/模式/);
  cfg.rows[1].target=.99;
  assert.equal(solveMerit(ctx,cfg).applicable,false);
  cfg.gaps.at(-1).min=base+.01;
  cfg.gaps.at(-1).max=base+.02;
  assert.throws(()=>solveMerit(ctx,cfg),/没有已计算/);
});

test("Arbitrary user array focus scans (1/2/4-colour, scalar, custom grid/species/pol) integrate with merit editor",()=>{
  const template=D.snapshotDesign(Object.values(D.PRESETS).find(p=>p.components.some(c=>c.kind==="REAL_OBJECTIVE")));
  // 1) 2-colour 3x3 Cs133 V-pol vectorial scan (935 nm magic tweezer + 852 nm imaging)
  const d2=structuredClone(template);
  d2.wave=935; d2.wave2=852; d2.powerMw=2.0;
  const base2=d2.components.at(-2).d;
  const f9=x=>Array(9).fill(x);
  const p2=(dz,a,b,u)=>({dz_um:dz,gap_mm:Number((base2+dz/1000).toFixed(12)),strehl:[f9(a),f9(b)],depths_mk:f9(u)});
  const sites9=Array.from({length:9},(_,i)=>({ix:i%3,iy:Math.floor(i/3),converged:true,strehl:.72,u_mk:1.4}));
  const rep2={design:structuredClone(d2),array:{strehl_reference:"zero_opd_vector",psf_mode:"vectorial",
    intensity_model:"parseval",polarization:"V",species:"Cs133",wave_nm:935,n_sites:9,grid_shape:[3,3],
    power_mw_per_trap:2.0,sites:sites9,
    focus_scan:{source_design:structuredClone(d2),waves_nm:[935,852],
      planes:[p2(-.8,.88,.86,1.9),p2(-.4,.93,.79,2.1),p2(0,.72,.82,1.4)]}}};
  rep2.array.focus_scan.planes[0].strehl[0][4]=.83; // center of 3x3
  for(const k of [0,2,6,8])rep2.array.focus_scan.planes[1].strehl[0][k]=.82; // corners of 3x3
  const scan2=D.focusScan(d2,rep2);
  assert.ok(scan2.vector);
  assert.equal(scan2.meta.species,"Cs133");
  assert.equal(scan2.meta.polarization,"V");
  assert.equal(scan2.meta.nSites,9);
  assert.deepEqual(scan2.meta.wavesNm,[935,852]);
  assert.equal(scan2.rows[0].weak,"中心");
  assert.equal(scan2.rows[1].weak,"四角");
  assert.equal(scan2.rows[0].s852,.86);
  const ctx2=M.context(d2,D.analyze(d2),rep2), cfg2=M.defaults(ctx2);
  assert.equal(cfg2.mode,"vector");
  assert.equal(M.catalog(ctx2,"vector").common.name,"双色最低 Strehl");
  assert.equal(M.catalog(ctx2,"vector").pass.target,9);
  assert.ok(Object.hasOwn(M.catalog(ctx2,"vector"),"s852"));
  assert.ok(!Object.hasOwn(M.catalog(ctx2,"vector"),"s795"));
  const res2=solveMerit(ctx2,cfg2);
  assert.ok(res2.applicable);
  assert.equal(res2.after.point.d,scan2.rows[0].d);

  // 2) 1-colour scalar sparse @sites (5 sites in 3x3)
  const d1=structuredClone(template);
  const base1=d1.components.at(-2).d;
  const sparse=[[0,0],[2,0],[1,1],[0,2],[2,2]].map(([ix,iy])=>({ix,iy,converged:true,strehl:.75,u_mk:1.2}));
  const p1=(dz,s,u)=>({dz_um:dz,gap_mm:Number((base1+dz/1000).toFixed(12)),strehl:[Array(5).fill(s)],depths_mk:Array(5).fill(u)});
  const rep1={design:structuredClone(d1),array:{strehl_reference:"same_amplitude_scalar",psf_mode:"scalar",
    intensity_model:"parseval",polarization:"unpolarized",species:"Rb87",wave_nm:813,n_sites:5,grid_shape:[3,3],
    power_mw_per_trap:d1.powerMw,sites:sparse,
    focus_scan:{source_design:structuredClone(d1),waves_nm:[813],planes:[p1(-.5,.91,1.6),p1(0,.75,1.2)]}}};
  const scan1=D.focusScan(d1,rep1);
  assert.ok(scan1.vector);
  assert.equal(scan1.meta.psfMode,"scalar");
  const ctx1=M.context(d1,D.analyze(d1),rep1), cfg1=M.defaults(ctx1);
  assert.ok(!Object.hasOwn(M.catalog(ctx1,"vector"),"common"));
  assert.deepEqual(cfg1.rows.map(r=>r.key),["worst","depth","uniformity"]);
  assert.equal(solveMerit(ctx1,cfg1).after.point.d,scan1.rows[0].d);

  // 3) 4-colour scan
  const rep4=structuredClone(rep1);
  rep4.array.psf_mode="vectorial"; rep4.array.strehl_reference="zero_opd_vector"; rep4.array.polarization="RCP";
  rep4.array.focus_scan.waves_nm=[813,780,420,1013];
  rep4.array.focus_scan.planes=[
    {dz_um:-.5,gap_mm:Number((base1-.0005).toFixed(12)),strehl:[Array(5).fill(.9),Array(5).fill(.88),Array(5).fill(.81),Array(5).fill(.92)],depths_mk:Array(5).fill(1.6)},
    {dz_um:0,gap_mm:base1,strehl:[Array(5).fill(.75),Array(5).fill(.8),Array(5).fill(.82),Array(5).fill(.85)],depths_mk:Array(5).fill(1.2)}
  ];
  const scan4=D.focusScan(d1,rep4);
  assert.ok(scan4.vector);
  assert.equal(scan4.rows[0].s420,.81);
  assert.equal(scan4.rows[0].s1013,.92);
  assert.equal(scan4.rows[0].limiting,"420");

  // 4) Strict rejection of mismatched reference, duplicate waves, out-of-bounds site
  const badRef=structuredClone(rep1); badRef.array.strehl_reference="zero_opd_vector";
  assert.equal(D.focusScan(d1,badRef).vector,false);
  const badWave=structuredClone(rep2); badWave.array.focus_scan.waves_nm=[935,935];
  assert.equal(D.focusScan(d2,badWave).vector,false);
  const badSite=structuredClone(rep1); badSite.array.sites[0].ix=3;
  assert.equal(D.focusScan(d1,badSite).vector,false);
});

test("Zemax-aligned aperture, apodization G, multi-wavelength PWAV and 2D fields survive analysis and ZMX",()=>{
  const base=structuredClone(Object.values(D.PRESETS).find(p=>p.components.some(c=>c.kind==="REAL_OBJECTIVE")));
  base.apertureType="epd";
  base.epdMm=24.0;
  base.apodization="gaussian";
  base.w0=10.0;
  base.z0=15.0;
  base.polarization="V";
  base.species="Cs133";
  base.wavelengths=[
    {nm:852,weight:0.8,primary:false},
    {nm:813,weight:1.0,primary:true},
    {nm:780,weight:0.6,primary:false}
  ];
  base.wave=813; base.wave2=852;
  base.fields=[
    {x:0,y:0,weight:1.0},
    {x:0,y:0.35,weight:1.0},
    {x:0.35,y:0,weight:1.0},
    {x:0.25,y:0.25,weight:0.5}
  ];
  base.fieldsDeg=[0,0.35,0.35,Number(Math.hypot(0.25,0.25).toFixed(6))];

  const res=D.analyze(base);
  assert.equal(res.aperture.epdMm,24.0);
  assert.equal(res.rPupil,12.0);
  assert.ok(Math.abs(res.aperture.apodFactor-(12/10)**2)<1e-12);
  assert.equal(res.wavelengths.primaryIndex,1);
  assert.equal(res.wavelengths.primaryNm,813);
  assert.equal(res.waveAnalysis.length,3);
  assert.equal(D.layoutRays(res,"wave").length,3);
  // Symmetric system: (0, 0.35) and (0.35, 0) must yield identical RMS, OPD RMS and radial chief height
  assert.ok(Math.abs(res.fields[1].rmsUm-res.fields[2].rmsUm)<1e-10);
  assert.ok(Math.abs(res.fields[1].opdRms-res.fields[2].opdRms)<1e-10);
  assert.ok(Math.abs(Math.abs(res.fields[1].chiefYUm)-Math.abs(res.fields[2].chiefXUm))<1e-9);
  assert.equal(res.fields[3].fieldLabel,"(0.25°, 0.25°)");
  assert.ok(Number.isFinite(res.eflMm) && Math.abs(res.eflMm-27.125)<0.2);

  // Uniform vs Gaussian apodization must change scalar FFT waist & clip transmission
  const psfGauss=D.computePSF(base,res);
  const uni=structuredClone(base); uni.apodization="uniform";
  const resUni=D.analyze(uni);
  assert.equal(resUni.aperture.apodFactor,0);
  assert.equal(resUni.aperture.clipTransmission,1);
  const psfUni=D.computePSF(uni,resUni);
  assert.ok(psfUni.waistUm < psfGauss.waistUm);

  // Plain ZMX export/import (without ODX project notes) must preserve ENPD, APTP/APOD, 3 wavelengths, PWAV 2, XFLN/YFLN/FWGN
  const zmx=D.toZmx(base,false);
  assert.match(zmx,/ENPD 24\.0000/);
  assert.match(zmx,/APTP 1/);
  assert.match(zmx,/APOD 1\.440000/);
  assert.match(zmx,/PWAV 2/);
  assert.match(zmx,/WAVM 3 0\.780000 0\.6000/);
  assert.match(zmx,/XFLN 0\.0000 0\.0000 0\.3500 0\.2500/);
  assert.match(zmx,/FWGN 1\.0000 1\.0000 1\.0000 0\.5000/);
  const back=D.fromZmx(zmx,"plain");
  assert.equal(back.apertureType,"epd");
  assert.equal(back.epdMm,24);
  assert.equal(back.apodization,"gaussian");
  assert.ok(Math.abs(back.w0-10)<1e-4);
  assert.equal(back.wavelengths.length,3);
  assert.equal(back.wavelengths[1].primary,true);
  assert.equal(back.wave,813);
  assert.equal(back.fields.length,4);
  assert.equal(back.fields[2].x,0.35);
  assert.equal(back.fields[3].weight,0.5);

  // Float-by-stop ZMX round-trip + uniform apodization
  const fl=structuredClone(uni); fl.apertureType="float_stop";
  const flZmx=D.toZmx(fl,false);
  assert.match(flZmx,/^FLOA$/m);
  assert.match(flZmx,/APTP 0/);
  const flBack=D.fromZmx(flZmx,"floa");
  assert.equal(flBack.apertureType,"float_stop");
  assert.equal(flBack.apodization,"uniform");

  // Merit editor distinguishes 2D fields that share the same radial angle
  const ctx=M.context(base,res);
  assert.ok(ctx.fields.includes("(0.35°, 0°)"));
  assert.ok(ctx.fields.includes(0.35));
  const cfg=M.defaults(ctx,"quick");
  cfg.rows[0].field="(0.35°, 0°)";
  const ev=M.current(ctx,cfg);
  assert.ok(Math.abs(ev.items[0].value-res.fields[2].strehl)<1e-12);
});

test("internal Stop aiming, surface LDE helpers, per-field vignetting & ZMX round-trip",()=>{
  // Internal stop at surface index 2 (matches zemax_v2 p9_internal_stop_asph)
  const internal={
    name:"P9_Internal_Stop",
    apertureType:"epd", epdMm:14, apodization:"uniform", w0:7, z0:0, m2:1, powerMw:1.5,
    wavelengths:[{nm:852,weight:1,primary:false},{nm:813,weight:1,primary:true},{nm:780,weight:1,primary:false}],
    wave:813, wave2:852,
    fields:[
      {x:0,y:0,weight:1,vdx:0,vdy:0,vcx:0,vcy:0},
      {x:0,y:0.5,weight:1,vdx:0,vdy:0,vcx:0,vcy:0},
      {x:0.5,y:0,weight:1,vdx:0,vdy:0,vcx:0,vcy:0},
      {x:0.35,y:0.35,weight:1,vdx:0,vdy:0,vcx:0,vcy:0}
    ],
    components:[
      {id:"S1",kind:"SURFACE",surfType:"STANDARD",R:45,d:5,glass:"N-BK7",ca:12,conic:0,asphere:[]},
      {id:"S2",kind:"SURFACE",surfType:"STANDARD",R:-120,d:6,glass:"AIR",ca:12,conic:0,asphere:[]},
      {id:"STO",kind:"STOP",d:4,ca:8,isStop:true},
      {id:"S4",kind:"SURFACE",surfType:"EVENASPH",R:26,d:7,glass:"N-BK7",ca:12,conic:-0.65,asphere:[-1.2e-6,3.5e-9,-2e-12]},
      {id:"S5",kind:"SURFACE",surfType:"STANDARD",R:-85,d:8,glass:"AIR",ca:12,conic:0,asphere:[]},
      {id:"W1",kind:"SURFACE",surfType:"STANDARD",R:0,d:4,glass:"F_SILICA",ca:10,conic:0,asphere:[]},
      {id:"W2",kind:"SURFACE",surfType:"STANDARD",R:0,d:8.0348,glass:"AIR",ca:10,conic:0,asphere:[],varD:true},
      {id:"IMG",kind:"IMAGE",ca:10,d:0}
    ]
  };
  const res=D.analyze(internal);
  assert.equal(res.aperture.stopIndex,2);
  assert.ok(Math.abs(res.aperture.zEp-10.606479)<1e-4);
  assert.ok(Math.abs(res.aperture.epMag-1.149677)<1e-4);
  assert.ok(Math.abs(res.eflMm-28.338301)<1e-4);
  assert.ok(Math.abs(res.fields[1].rmsUm-res.fields[2].rmsUm)<1e-10);
  assert.ok(Math.abs(res.fields[1].opdRms-res.fields[2].opdRms)<1e-10);
  assert.ok(Math.abs(Math.abs(res.fields[1].chiefYUm)-Math.abs(res.fields[2].chiefXUm))<1e-9);
  assert.ok(res.fields.every(f=>f.clippedCount===0));

  // Float-by-stop uses epMag * stopCa for internal stop
  const fl=structuredClone(internal); fl.apertureType="float_stop";
  const flRes=D.analyze(fl);
  assert.ok(Math.abs(flRes.rPupil-8*res.aperture.epMag)<1e-6);

  // Move STO to curved glass surface S4 (index 3) and round-trip plain ZMX
  const moved=D.setStopSurface(internal,3);
  const movedRes=D.analyze(moved);
  assert.equal(movedRes.aperture.stopIndex,3);
  assert.throws(()=>D.setStopSurface(internal,7),/像面/);
  const zmxMoved=D.toZmx(moved,false);
  const backMoved=D.fromZmx(zmxMoved,"moved");
  assert.equal(D.analyze(backMoved).aperture.stopIndex,3);

  // Expand compound DOUBLET component into SURFACE rows with identical optical performance
  const trap=structuredClone(Object.values(D.PRESETS)[0]);
  const beforeExp=D.analyze(trap);
  const expanded=D.expandComponentToSurfaces(trap,1);
  assert.equal(expanded.components.length,trap.components.length+2);
  const afterExp=D.analyze(expanded);
  assert.ok(Math.abs(beforeExp.fields[0].rmsUm-afterExp.fields[0].rmsUm)<1e-12);
  assert.ok(Math.abs(beforeExp.fields[0].opdRms-afterExp.fields[0].opdRms)<1e-12);
  assert.ok(Math.abs(beforeExp.eflMm-afterExp.eflMm)<1e-12);

  // Auto Set Vignetting eliminates ray clipping on strongly clipped off-axis field and round-trips via ZMX
  const clipped={...structuredClone(trap),fields:[{x:0,y:0,weight:1},{x:0,y:2.5,weight:1}],fieldsDeg:[0,2.5]};
  const beforeVig=D.analyze(clipped);
  assert.ok(beforeVig.fields[1].clippedCount>0);
  const vigFields=D.computeVignetting(clipped);
  assert.equal(vigFields[0].vcy,0);
  assert.ok(vigFields[1].vcy>0 || Math.abs(vigFields[1].vdy)>0);
  clipped.fields=vigFields;
  const afterVig=D.analyze(clipped);
  assert.equal(afterVig.fields[1].clippedCount,0);
  const zmxVig=D.toZmx(clipped,false);
  assert.match(zmxVig,/VDYN /);
  assert.match(zmxVig,/VCYN /);
  const backVig=D.fromZmx(zmxVig,"vig");
  assert.ok(Math.abs(backVig.fields[1].vcy-vigFields[1].vcy)<1e-5);
  assert.ok(Math.abs(backVig.fields[1].vdy-vigFields[1].vdy)<1e-5);
});

test("P10 Zemax merit operands (EFFL/AXCL/LACL/MNCG/MNEG/polyRMS) and multi-DOF R/k/d optimization",()=>{
  const achromat={
    name:"P10 Detuned Achromat",
    apertureType:"epd", epdMm:14, apodization:"uniform", w0:5,
    wavelengths:[
      {nm:852, weight:1, primary:false},
      {nm:813, weight:2, primary:true},
      {nm:780, weight:1, primary:false},
    ],
    fields:[
      {x:0, y:0, weight:2},
      {x:0, y:0.5, weight:1},
      {x:0.5, y:0, weight:1},
      {x:0.35, y:0.35, weight:1},
    ],
    components:[
      {id:"S1", kind:"SURFACE", surfType:"STANDARD", R:31, d:6, glass:"N-BK7", ca:9, varR:true},
      {id:"S2", kind:"SURFACE", surfType:"STANDARD", R:-25, d:3, glass:"N-SF6HT", ca:9, varR:true},
      {id:"S3", kind:"SURFACE", surfType:"EVENASPH", R:-72, d:4, glass:"AIR", ca:9, conic:0.5, asphere:[0,0,0], varConic:true},
      {id:"STO", kind:"STOP", d:20, ca:8, isStop:true},
      {id:"W1", kind:"SURFACE", surfType:"STANDARD", R:0, d:4, glass:"F_SILICA", ca:8},
      {id:"W2", kind:"SURFACE", surfType:"STANDARD", R:0, d:20.5, glass:"AIR", ca:8, varD:true},
      {id:"IMA", kind:"IMAGE", d:0, ca:5},
    ],
  };
  const a0=D.analyze(achromat);
  assert.ok(Number.isFinite(a0.eflMm) && Number.isFinite(a0.bflMm));
  assert.ok(Number.isFinite(a0.paraxialAxclUm) && a0.paraxialAxclUm>0);
  assert.ok(Number.isFinite(a0.laclUm) && a0.laclUm>=0);
  assert.ok(Number.isFinite(a0.telecentricDeg) && a0.telecentricDeg>0);
  assert.ok(Math.abs(a0.minGlassCenterMm-3)<1e-9);
  assert.ok(a0.minGlassEdgeMm>1.5 && a0.minAirMm===4);
  assert.ok(a0.polyRmsUm>0 && a0.polyOpdRms>0);

  const ctx=M.context(achromat, a0);
  const cat=M.catalog(ctx, "quick");
  for(const k of ["polyRms","polyOpd","effl","axcl","lacl","tele","mncg","mneg","mnca"]) {
    assert.ok(Object.hasOwn(cat, k), "missing operand "+k);
  }
  const cfg=M.preset(ctx, "achromat");
  assert.equal(cfg.vars.length,12);
  // Both polynomial orders are selectable on an EVENASPH face that still has zero coefficients.
  assert.deepEqual(cfg.vars.filter(v=>v.ci===2&&!v.enabled).map(v=>v.attr),["curv","a4","a6"]);
  assert.equal(cfg.vars.filter(v=>v.enabled).length, 3); // S1 R, S2 R, S3 conic
  const efflRow=cfg.rows.find(r=>r.key==="effl");
  assert.ok(efflRow);
  efflRow.target=50.0; efflRow.weight=25;
  cfg.gaps[5].min=12; cfg.gaps[5].max=28;

  const original=JSON.stringify(achromat);
  const res=solveMerit(ctx, cfg);
  assert.ok(res.applicable && res.after.feasible);
  assert.ok(res.after.score < res.before.score * 0.45);
  assert.ok(Math.abs(res.analysis.eflMm - 50.0) < Math.abs(a0.eflMm - 50.0));
  assert.ok(res.analysis.minGlassEdgeMm >= 1.0);
  assert.equal(JSON.stringify(achromat), original);

  // Restore round-trip preserves vars and varR/varConic flags
  const saved=JSON.parse(JSON.stringify(D.snapshotDesign(res.design)));
  const restored=M.restore(M.context(saved, D.analyze(saved)));
  assert.deepEqual(restored, cfg);
});

test("P14 AGF parsing (Sellmeier 1 + Schott), custom glass MTF/ZMX round-trip, and coating transmission", () => {
  const A = require("../editor/analysis.js");
  const sampleAgf = [
    "CC Synthetic Zemax AGF test catalog",
    "NM N-LASF9 2 850322 1.850250 32.170000 0.0 0 1 1",
    "CD 2.00029547 0.0121426017 0.298926886 0.0538736236 1.80691843 156.530829",
    "NM SCHOTT_K7 1 511604 1.511120 60.410000 0.0 0 1 1",
    "CD 2.2564148 -0.0091889964 0.0098878379 0.00018159506 0.0000046284593 0.0000001763596",
    "NM UNSUPPORTED_X 5 500500 1.500 50.0 0.0 0 1 1",
    "CD 1 2 3 4 5 6",
  ].join("\n");
  const parsed = D.parseAgf(sampleAgf, "SYNTH.AGF");
  assert.equal(parsed.total, 3);
  assert.equal(parsed.imported, 2);
  assert.equal(parsed.skipped, 1);
  assert.ok(Math.abs(D.refractiveIndex("N-LASF9", 587.5618, parsed.glasses) - 1.85025) < 1e-4);
  assert.ok(Math.abs(D.refractiveIndex("SCHOTT_K7", 587.5618, parsed.glasses) - 1.51112) < 5e-4);

  // Use both custom glasses in a sequential doublet + verify analysis, MTF and ZMX round-trip.
  const customDesign = {
    name: "CustomGlass_P14",
    wave: 813, wave2: 480,
    wavelengths: [{ nm: 813, weight: 1, primary: true }, { nm: 480, weight: 1, primary: false }],
    apertureType: "epd", epdMm: 12, apodization: "uniform", w0: 5, powerMw: 2.0,
    fields: [{ x: 0, y: 0, weight: 1 }, { x: 0, y: 0.4, weight: 1 }],
    customGlasses: parsed.glasses,
    coating: "AR-B",
    components: [
      { id: "S1", kind: "SURFACE", surfType: "STANDARD", R: 32, d: 5, glass: "SCHOTT_K7", ca: 8, isStop: true },
      { id: "S2", kind: "SURFACE", surfType: "STANDARD", R: -28, d: 3, glass: "N-LASF9", ca: 8 },
      { id: "S3", kind: "SURFACE", surfType: "STANDARD", R: -90, d: 40, glass: "AIR", ca: 8, varD: true },
      { id: "IMA", kind: "IMAGE", d: 0, ca: 5 },
    ],
  };
  const aArB = D.analyze(customDesign);
  assert.ok(Number.isFinite(aArB.eflMm) && aArB.eflMm > 20);
  // Analysis module (MTF) transparently resolves custom glasses via WeakMap(surfs -> customGlasses)
  const mtf = A.compute(aArB, "mtf", 0, 0, 200);
  assert.equal(mtf.rows.length, 300);
  assert.ok(mtf.rows[0][1] === 1 && mtf.rows[50][1] > 0);
  // Pure ZMX round-trip without project note, supplying known custom glasses
  const pureZmx = D.toZmx(customDesign, false);
  const reimp = D.fromZmx(pureZmx, "Reimp", parsed.glasses);
  assert.ok(reimp.customGlasses["N-LASF9"] && reimp.customGlasses["SCHOTT_K7"]);
  assert.ok(Math.abs(D.analyze(reimp).eflMm - aArB.eflMm) < 1e-6);

  // Coating transmission budget: AR-B passes 813 nm efficiently (>98%) while 480 nm degrades sharply toward Fresnel.
  const t813 = aArB.transmission.byWave.find(w => w.nm === 813);
  const t480 = aArB.transmission.byWave.find(w => w.nm === 480);
  assert.ok(t813.totalT > 0.98 && t480.totalT < 0.92);
  assert.ok(Math.abs(aArB.transmission.effectivePowerMw - 2.0 * t813.totalT) < 1e-12);
  // UNCOATED must drop 813 nm transmission sharply while leaving ideal rb87.uMk unchanged for backward compatibility.
  const aBare = D.analyze({ ...customDesign, coating: "UNCOATED" });
  const aCold = D.analyze({ ...customDesign, coating: "AR-COLD-ATOM" });
  assert.ok(aBare.transmission.primaryT < 0.90);
  assert.ok(aCold.transmission.primaryT > aArB.transmission.primaryT);
  assert.equal(aBare.rb87.uMk, aArB.rb87.uMk);
  assert.ok(aBare.transmission.effectiveTrapUMk < aArB.transmission.effectiveTrapUMk);
});

test("P20 DLS damped least squares optimizer & EVENASPH A4/A6 spherical aberration correction", () => {
  // Fast f/2.5 N-BK7 plano-convex singlet has strong spherical aberration on axis.
  const singlet = {
    name: "Fast Singlet Asphere Test",
    wave: 813,
    apertureType: "epd",
    epdMm: 16,
    apodization: "uniform",
    w0: 6.4,
    fields: [{ x: 0, y: 0, weight: 1 }],
    components: [
      { id: "S1", kind: "SURFACE", surfType: "EVENASPH", R: 20.5, d: 5.0, glass: "N-BK7", ca: 10, conic: 0, asphere: [0, 0], isStop: true, varA4: true, varA6: true },
      { id: "S2", kind: "SURFACE", surfType: "STANDARD", R: 0, d: 36.8, glass: "AIR", ca: 10, varD: true },
      { id: "IMA", kind: "IMAGE", d: 0, ca: 5 },
    ],
  };
  const a0 = D.analyze(singlet);
  assert.ok(a0.fields[0].strehl < 0.6, `Expected strong spherical aberration initially, got Strehl=${a0.fields[0].strehl}`);
  const ctx = M.context(singlet, a0, null);
  const cfg = M.defaults(ctx, "quick");
  assert.equal(cfg.solver, "dls");
  assert.ok(cfg.vars.some(v => v.attr === "a4" && v.enabled) && cfg.vars.some(v => v.attr === "a6" && v.enabled));
  const legacy=structuredClone(singlet);
  legacy.meritEditor={...cfg,vars:cfg.vars.filter(v=>!v.attr.startsWith("a"))};
  Object.assign(legacy.components[0],{varA4:false,varA6:false,varAsphere:true});
  const migrated=M.restore(M.context(legacy,a0));
  assert.deepEqual(migrated.vars.filter(v=>v.enabled).map(v=>v.attr),["a4","a6"]);
  migrated.vars.find(v=>v.attr==="a6").enabled=false;
  const configured=M.configure(legacy,migrated);
  assert.deepEqual(M.localVariables(configured).map(v=>v.key),["a4","d"]);
  assert.equal(configured.components[0].varAsphere,undefined);
  cfg.rows = [
    { key: "opdRms", target: 0, weight: 1000, relation: "eq", field: "worst", hard: false },
    { key: "rmsUm", target: 0, weight: 2, relation: "eq", field: "worst", hard: false },
  ];
  cfg.gaps[1].min = 34; cfg.gaps[1].max = 40;

  // Run DLS solver
  const genDls = M.search(ctx, cfg);
  let resDls = genDls.next();
  while (!resDls.done) resDls = genDls.next();
  const outDls = resDls.value;
  assert.ok(outDls.applicable);
  assert.ok(outDls.analysis.fields[0].strehl > 0.99, `DLS + A4/A6 should reach diffraction limit (>0.99), got ${outDls.analysis.fields[0].strehl}`);
  assert.ok(Math.abs(outDls.design.components[0].asphere[0]) > 1e-7);

  // Verify pattern solver option still works and JSON round-trip preserves solver & varA4/varA6.
  const cfgPat = { ...structuredClone(cfg), solver: "pattern" };
  const saved = M.configure(singlet, cfgPat);
  assert.equal(saved.meritEditor.solver, "pattern");
  assert.equal(saved.components[0].varA4, true);
  assert.equal(saved.components[0].varA6, true);
  const restored = M.restore(M.context(saved, D.analyze(saved), null));
  assert.equal(restored.solver, "pattern");
});

test("P21 editable TDE tolerance table, Monte Carlo histogram SVG & tolerance CSV export", () => {
  const base = structuredClone(D.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"]);
  const tde = D.defaultTDE(base, "precision");
  assert.ok(tde.length >= 6 && tde.every(r => r.enabled === true));
  // Disable half the tolerances and tighten one item
  tde[0].enabled = false;
  tde[1].tol = 0.02;
  const sens = D.runSensitivity(base, tde, { compensate: true });
  assert.equal(sens.rows.length, tde.length - 1);
  const inv = D.runInverseSensitivity(base, tde, 0.025, { compensate: true });
  const mcComp = D.runMonteCarlo(base, tde, 30, 7, { compensate: true });
  const mcNoComp = D.runMonteCarlo(base, tde, 30, 7, { compensate: false });
  assert.equal(mcComp.nTrials, 30);
  assert.equal(mcComp.travels.length, 30);
  assert.ok(mcComp.strehlMedian >= mcNoComp.strehlMedian - 0.02);
  assert.equal(mcNoComp.travelMax, 0);
  const svg = D.renderMonteCarloHistSVG(mcComp);
  assert.match(svg, /^<svg\b/);
  assert.match(svg, /S = 0\.80/);
  const csv = D.toleranceCsv(sens, inv, mcComp);
  assert.match(csv, /^SECTION,OP,COMPONENT,/);
  assert.match(csv, /MONTE_CARLO,30,/);
});

test("P23 double-bounce ghost focus overlay & SLM/AOD pre-distortion + power equalization calibration", () => {
  const obj = structuredClone(require("../examples/open_objective_na047.optics.json"));
  const a = D.analyze(obj);
  const gh = D.analyzeGhosts(obj, a);
  assert.ok(gh.totalPairs >= 10, `Expected >=10 ghost surface pairs on multi-element objective, got ${gh.totalPairs}`);
  assert.ok(gh.top.length > 0 && gh.top[0].relPower > 0);
  const svgWithGhosts = D.renderLayoutSVG(obj, a, null, { showGhosts: true });
  assert.match(svgWithGhosts, /data-ghost="0"/);
  const svgClean = D.renderLayoutSVG(obj, a, null, { showGhosts: false });
  assert.doesNotMatch(svgClean, /data-ghost=/);

  // SLM/AOD pre-distortion & equalization weights
  const mockArray = {
    species: "Rb87", wave_nm: 813,
    sites: [
      { ix: 0, iy: 0, field_deg: [0, 0], ideal_um: [0, 0], actual_um: [0.02, -0.01], strehl: 0.98, u_mk: 1.80, converged: true },
      { ix: 1, iy: 0, field_deg: [0.3, 0], ideal_um: [150, 0], actual_um: [150.45, 0.05], strehl: 0.86, u_mk: 1.44, converged: true },
      { ix: 0, iy: 1, field_deg: [0, 0.3], ideal_um: [0, 150], actual_um: [-0.03, 150.40], strehl: 0.87, u_mk: 1.50, converged: true },
    ],
  };
  const cal = D.buildSlmAodCalibration(mockArray);
  assert.equal(cal.nSites, 3);
  assert.ok(Math.abs(cal.rows[1].dxPrecompUm + 0.45) < 1e-9);
  // Equalized trap depths across all sites must be identical, and average power weight == 1.
  const eqDepths = cal.rows.map(r => r.uMk * r.powerWeight);
  assert.ok(Math.abs(eqDepths[0] - eqDepths[1]) < 1e-12 && Math.abs(eqDepths[1] - eqDepths[2]) < 1e-12);
  const meanW = cal.rows.reduce((s, r) => s + r.powerWeight, 0) / cal.rows.length;
  assert.ok(Math.abs(meanW - 1.0) < 1e-12);
  const csv = D.slmAodCalibrationCsv(cal);
  assert.match(csv, /slm_precomp_dx_um,slm_precomp_dy_um,distortion_err_um,strehl,raw_u_mk,equalized_power_weight,aod_rf_amp_scale/);
});

test("P29 Optiland real_um takes priority and missing coordinates never yield fake zero offsets",()=>{
  const site={ideal_um:[-1,2],real_um:[-.75,1.5],actual_um:[-1,2],u_mk:1,converged:true};
  const row=s=>D.buildSlmAodCalibration({array:{sites:[s]}}).rows[0];
  const first=row(site);
  assert.deepEqual([first.dxPrecompUm,first.dyPrecompUm],[-.25,.5]);
  assert.equal(first.distErrUm,Math.hypot(.25,.5));
  assert.equal(row({x_ideal_um:2,y_ideal_um:3,x_actual_um:2.5,y_actual_um:3,u_mk:1}).dxPrecompUm,-.5);
  for(const real_um of [null,[0],[1,null],[1,NaN],[1,true]]){
    assert.throws(()=>row({...site,real_um}),/坐标/);
  }
  assert.throws(()=>row({ideal_um:[1,2],u_mk:1}),/坐标/);
  assert.throws(()=>row({real_um:[1,2],u_mk:1}),/坐标/);
});

test("refocus keeps the nominal state with no errors and never degrades the same trials", () => {
  const d = require("../examples/open_objective_na047.optics.json");
  const rows = D.defaultTDE(d);
  assert.deepEqual(rows.filter(r=>r.id==="OL").map(r=>r.op), ["TTHI","TEDY","TETX"]);
  assert.ok(rows.some(r => r.id==="WIN" && r.op==="TIND"));
  const zero = D.runMonteCarlo(d, rows.map(r=>({...r,enabled:false})), 40, 42);
  assert.equal(zero.travelMax,0);
  assert.equal(zero.yieldS80,100);
  assert.ok(zero.strehls.every(v => v===D.analyze(d).fields[0].strehl));
  const raw = D.runMonteCarlo(d, rows, 40, 42, {compensate:false});
  const focused = D.runMonteCarlo(d, rows, 40, 42);
  assert.ok(focused.travelMax > 0 && focused.travelMax <= 3);
  assert.ok(focused.strehls.every((s,i)=>s>=raw.strehls[i]));
});

test("species reference anchors, legacy Rb alias and invalid inputs", () => {
  for(const [sp, nm, alpha] of [["Rb87",1064,687],["Cs133",1064,1162],["Sr88",813.4,286],["Yb171",759.37,186]]){
    const t=D.calcDipoleTrap(sp,nm,1,.85);
    assert.equal(t.alphaAu,alpha);
    assert.equal(t.scatteringModel,"scalar_elastic_rayleigh");
    assert.equal(D.calcDipoleTrap(sp,0,1,.85).valid,false);
  }
  assert.equal(D.calcRb87Trap(813,1,.85).gammaSc,D.calcDipoleTrap("Rb87",813,1,.85).gammaSc);
  assert.throws(()=>D.calcDipoleTrap("unknown",813,1,.85),/未知原子/);
});

test("array maps reject a stale source gap even if the outer design was replaced", () => {
  const d = structuredClone(require("../examples/open_objective_na047.optics.json"));
  d.wavelengths = [{nm:780}, {nm:852,primary:true}];
  const report = {design:structuredClone(d),array:{wave_nm:852,source_design:D.snapshotDesign(d)}};
  D.checkReportDesign(report,d);
  report.array.source_design.components.at(-2).d += .004;
  assert.throws(()=>D.checkReportDesign(report,d),/不匹配/);
});
