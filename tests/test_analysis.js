"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../editor/design");
const A = require("../editor/analysis");
const UI = require("../editor/analysis_ui");
const source = require("../examples/open_objective_na047.optics.json");
const analyze = (patch={})=>D.analyze({...source,apodization:"uniform",...patch});
function near(x,y,tol=1e-8) {
  assert.ok(Number.isFinite(x) && Math.abs(x-y)<tol,x+" vs "+y);
}

test("orthogonal meridians rotate with the field, including diagonal X/Y fields",()=>{
  const r = Math.atan(Math.tan(0.4*Math.PI/180)/Math.SQRT2)*180/Math.PI;
  const a = analyze({fields:[{y:.4},{x:.4},{x:r,y:r},{y:-.4}]});
  const ref = A.compute(a,"fan",0);
  assert.equal(ref.rows.length,65);
  for(const j of [1,2,3]){
    const fan = A.compute(a,"fan",j);
    fan.rows.forEach((row,i)=>row.forEach((v,k)=>near(v,ref.rows[i][k])));
  }
  ref.rows[32].forEach(v=>near(v,0));
  const ray = D.traceRay3D(a.surfs,813,0,a.rPupil,...D.fieldDir(0,.4));
  const chief = a.fields[0].chief;
  near(ref.rows[64][1],1e3*(ray.y-chief.y));
  near(ref.rows[64][3],-D.wavefrontMm(ray,chief,D.pupilReference(a.surfs,813,chief))/.000813);
});

test("scalar MTF shares the 64 × 64 numerical convention, with independent ideal curves",()=>{
  const a = analyze({fields:[{y:.45},{y:0}]});
  const p = A.compute(a,"mtf",0,0,1200);
  assert.equal(p.valid,3001);
  assert.equal(p.rows.length,300);
  assert.equal(p.rows.at(-1)[0],1200);
  for(const row of p.rows) for(const y of row.slice(1)) assert.ok(y>=0 && y<=1);
  p.rows[0].slice(1).forEach(y=>near(y,1));
  // Actual MTF stays below or equal to ideal diffraction-limited MTF on the same grid.
  assert.ok(p.rows[150][1]>0 && p.rows[150][1]<=p.rows[150][3]+1e-6);
  assert.ok(p.rows[150][2]>0 && p.rows[150][2]<=p.rows[150][4]+1e-6);
  const axial = A.compute(a,"mtf",1);
  for(const row of axial.rows) {
    near(row[1],row[2]);
    near(row[3],row[4]);
  }
  const u = .5, circle = 2/Math.PI*(Math.acos(u)-u*Math.sqrt(1-u*u));
  near(axial.rows[150][3],circle,.025);
});

test("geometric MTF includes Gaussian weighting and responds to wavelength and pupil settings",()=>{
  const a = analyze(), before = JSON.stringify(a.fieldDefs);
  const p = A.compute(a,"geo",2,0,500);
  assert.equal(p.valid,3209);
  assert.equal(p.rows[0].length,3);
  near(p.rows[0][1],1);
  near(p.rows[0][2],1);
  for(const other of [A.compute(a,"geo",2,1,500),
    A.compute(analyze({apodization:"gaussian"}),"geo",2,0,500),
    A.compute(analyze({fields:[{y:.4,vcx:.15,vdy:.025}]}),"geo",0,0,500)]) {
    assert.ok(Math.abs(p.rows[150][2]-other.rows[150][2])>1e-3);
  }
  assert.equal(JSON.stringify(a.fieldDefs),before);
});

test("field focus follows the image plane and radial distortion uses f tan θ",()=>{
  const a = analyze();
  const data = A.compute(a,"field",2);
  assert.equal(data.rows.length,33);
  assert.equal(data.rows[0][4],null);
  near(data.rows[0][1],data.rows[0][2]);
  const last = data.rows.at(-1);
  const edgeDeg = source.fieldsDeg[2];
  near(last[0],edgeDeg);
  const ideal = D.paraxialEfl(a.surfs,813)*Math.tan(edgeDeg*Math.PI/180);
  near(last[3],1000*(a.fields[2].chief.y-ideal));
  near(last[4],last[3]/(10*ideal));
  const lens = structuredClone(source);
  lens.components.at(-2).d += .003;
  const shifted = A.compute(D.analyze(lens),"field",2).rows.at(-1);
  for(const k of [1,2]) near(shifted[k],last[k]-3,1e-6);
  assert.throws(()=>A.compute(a,"field",0),/离轴/);
  assert.throws(()=>A.compute(a,"mtf",1,0,-1),/上限/);
  assert.throws(()=>A.compute(a,"fan",9),/视场/);
});

test("blocked samples are gaps in charts and CSV, not false zeros",()=>{
  const a = analyze({apertureType:"epd",epdMm:31});
  const fan = A.compute(a,"fan",0);
  assert.deepEqual(fan.rows[0],[-1,null,null,null,null]);
  assert.match(fan.warnings.join(" "),/失效面/);
  const csv = A.csv(fan).trim().split("\r\n");
  assert.equal(csv.length,66);
  assert.match(csv[0],/pupil,T_um,S_um,T_waves,S_waves/);
  assert.match(csv[1],/,-1,,,,$/);
  assert.match(UI.readout(fan,0),/—/);
  const p = A.compute(a,"mtf",0);
  assert.ok(p.valid<p.total);
  assert.match(p.warnings.join(" "),/估算/);
});

test("every built-in design renders independent SVG and numerical CSV offline",()=>{
  for(const src of Object.values(D.PRESETS)) {
    const a = D.analyze(src);
    for(const k of ["mtf","fan","field","geo"]){
      const d = A.compute(a,k,a.fields.length-1);
      const svg = UI.plot(d,k==="fan" ? 390 : 900);
      assert.match(svg,/<svg xmlns=/);
      assert.match(svg,/子午 T/);
      assert.match(svg,/弧矢 S/);
      assert.doesNotMatch(svg,/NaN|undefined|Infinity|<script|crosshair/);
      assert.match(A.csv(d),/^mode,nm,field_x_deg/);
    }
  }
});

test("comparison matches the physical field and wavelength after reordering and rejects false matches",()=>{
  const compare = A.createComparator();
  const ref = analyze({fields:[{x:.2},{y:.4,vcy:.1},{y:.4}]});
  const now = analyze({fields:[{y:.4,weight:2},{x:.2}],wavelengths:[{nm:780},{nm:813,primary:true}]});
  const d = compare(now,ref,"fan",0,1);
  assert.equal(d.baseField,2);
  assert.equal(d.baseWave,0);
  assert.ok(d.deltaRows.every(row=>row.slice(1).every(y=>y===0)));
  assert.equal(compare(now,ref,"fan",0,1).base,d.base);
  assert.notEqual(compare(now,analyze(),"fan",0,1).base,d.base);
  const gaussian = D.analyze(source);
  for (const [a,b,reason] of [
    [analyze({wave:795}),ref,/795 nm/],
    [analyze({fields:[{x:.4}]}),ref,/二维视场/],
    [analyze({fields:[{x:.2,vcy:.1}]}),ref,/渐晕/],
    [analyze({apertureType:"epd",epdMm:22}),analyze(),/入瞳/],
    [gaussian,analyze(),/切趾/],
    [D.analyze({...source,apertureType:"epd",epdMm:25,w0:9}),gaussian,/高斯束腰/]
  ]) {
    const only = compare(a,b,"fan",0,0);
    assert.match(only.issue,reason);
    assert.ok(!only.base && !only.deltaRows);
    assert.equal(A.csv(only),A.csv(A.compute(a,"fan",0,0)));
    assert.doesNotMatch(UI.plot(only,720,true),/data-series="base"|data-series="delta"/);
  }
});

test("automatic MTF band follows baseline, fixed bands use identical 300-point grids",()=>{
  const compare = A.createComparator();
  const ref = analyze();
  const lens = structuredClone(source);
  lens.components[1].d+=.05;
  const other = analyze(lens);
  for(const kind of ["geo","mtf"]) {
    const auto = compare(other,ref,kind,2,0);
    const manual = compare(other,ref,kind,2,0,400);
    assert.equal(auto.band,A.compute(ref,kind,2,0).band);
    assert.equal(manual.band,400);
    for (const p of [auto,manual]) {
      assert.equal(p.base.band,p.band);
      const direct = A.compute(other,kind,2,0,p.band);
      assert.deepEqual(p.rows,direct.rows);
      p.rows.forEach((r,i)=>{
        assert.equal(r[0],p.base.rows[i][0]);
        for(const j of [1,2]) near(p.deltaRows[i][j],r[j]-p.base.rows[i][j],1e-13);
      });
      assert.match(UI.readout(p,48),/当前.*基准.*Δ/);
      const svg = UI.plot(p);
      assert.equal((svg.match(/data-series="base"/g)||[]).length,2);
      assert.equal((svg.match(/data-series="current"/g)||[]).length,2);
      assert.doesNotMatch(svg,/理想 T|crosshair/);
      assert.match(UI.plot(p,390,true),/data-series="delta"/);
    }
  }
});

test("field focus shift, CSV and signed difference plot agree after a 3 µm defocus",()=>{
  const compare = A.createComparator(), ref = D.analyze(source);
  const lens = structuredClone(source);
  lens.components.at(-2).d+=.003;
  const now = D.analyze(lens);
  const d = compare(now,ref,"field",2,0);
  const lines = A.csv(d).trim().split("\r\n").map(s=>s.split(","));
  assert.equal(lines.length,34);
  assert.equal(d.deltaRows[0][4],null);
  assert.equal(lines[1][lines[0].indexOf("delta_distortion_pp")],"");
  assert.ok(lines.every(line=>line.length===lines[0].length));
  for (const [i,row] of d.deltaRows.entries()) {
    for(const j of [1,2]) near(row[j],-3,1e-6);
    near(Number(lines[i+1][lines[0].indexOf("delta_T_focus_um")]),-3,1e-6);
  }
  assert.match(UI.readout(d,32),/Δ T -3\s+S -3/);
  const svg = UI.plot(d,850,true);
  assert.match(svg,/当前 − 基准/);
  assert.equal((svg.match(/data-series="delta"/g)||[]).length,3);
  assert.doesNotMatch(svg,/NaN|Infinity|crosshair|data-series="base"/);
  const restored = compare(ref,ref,"field",2,0);
  assert.doesNotMatch(UI.plot(restored,390,true),/NaN|Infinity/);
  assert.match(UI.readout(restored,32),/Δ T 0\s+S 0/);
});

test("a ray missing on only one side is blank in the delta and preserved on the other side",()=>{
  const lens = structuredClone(source);
  lens.components[0].ca=11;
  const other = analyze({...lens,apertureType:"epd",epdMm:25});
  const compare = A.createComparator(), ref = analyze();
  for (const [a,b] of [[ref,other],[other,ref]]) {
    const fan = compare(a,b,"fan");
    assert.ok(fan.base);
    assert.equal(fan.deltaRows[0][1],null);
    assert.equal(fan.deltaRows[32][1],0);
    assert.ok([fan.rows[0][1],fan.base.rows[0][1]].some(Number.isFinite));
    assert.match(fan.warnings.join(" "),/失效面/);
    assert.match(A.csv(fan).split("\r\n")[1],/,,,,$/);
    assert.doesNotMatch(UI.plot(fan,380,true),/NaN|Infinity/);
  }
});

test("all-field MTF table keeps one physical frequency and includes unavailable pairs explicitly",()=>{
  const compare = A.createComparator(), ref = analyze();
  const now = analyze({fields:[{y:0},{x:.2},{y:source.fieldsDeg[2]}],wavelengths:[{nm:780},{nm:813},{nm:795}]});
  const entries = now.fieldDefs.flatMap((_,fi)=>now.wavelengths.list.map((_,wi)=>
    A.mtfCase(compare,now,ref,"mtf",fi,wi,600)));
  assert.equal(entries.filter(it=>it.data).length,4);
  for(const entry of entries){
    if(entry.data){
      assert.equal(entry.data.rows[120][0],120/299*600);
      const row = A.mtfRow(entry,120);
      near(row[2],0);
      near(row[5],0);
    } else assert.deepEqual(A.mtfRow(entry,120),Array(6).fill(null));
  }
  const lines = A.mtfTableCsv(entries,120).trim().split("\r\n");
  assert.equal(lines.length,10);
  assert.match(lines[0],/base_T,T,delta_T,base_S,S,delta_S/);
  assert.match(lines[3],/795 nm/);
  assert.ok(lines.slice(1).every(line=>Number(line.split(",")[6])===120/299*600));
});

test("frequency lookup always uses an exported sample, with explicit bounds",()=>{
  const d = A.compute(analyze(),"mtf",2,0,1196);
  assert.match(UI.plot(d),/>1196<\/text>/);
  for (const [freq,index] of [[0,0],[123,31],[124,31],[399.9,100],[1196,299]]) {
    assert.equal(UI.nearestSample(d,freq),index);
    assert.equal(d.rows[index][0],index*4);
  }
  for(const outside of [-1,1197,NaN,Infinity]) assert.equal(UI.nearestSample(d,outside),null);
  assert.equal(UI.nearestSample(A.compute(analyze(),"fan"),0),null);
});

test("candidate-vs-current MTF summary flags degraded fields, formats custom labels and CSV headers",()=>{
  const compare = A.createComparator(), current = analyze();
  const defocus = structuredClone(source);
  defocus.components[defocus.components.length-2].d = Number((defocus.components[defocus.components.length-2].d+0.003).toFixed(6));
  const candidate = analyze(defocus);
  const items = candidate.fieldDefs.flatMap((_,fi)=>candidate.wavelengths.list.map((_,wi)=>
    A.mtfCase(compare,candidate,current,"mtf",fi,wi,1196)));
  const s = A.mtfSummary(items,100);
  assert.equal(s.total,6);
  assert.equal(s.comparable,6);
  assert.ok(s.degraded>=1 && s.worst && s.worst.delta<-0.1);
  assert.ok(s.minCur && Number.isFinite(s.minCur.value));
  const labels = {cur:"候选",base:"当前"};
  const d = items[0].data;
  const overlaySvg = UI.plot(d,800,false,labels);
  const deltaSvg = UI.plot(d,800,true,labels);
  assert.match(overlaySvg,/候选 vs 当前/);
  assert.match(overlaySvg,/候选 T/);
  assert.match(overlaySvg,/当前 T/);
  assert.match(deltaSvg,/Δ 候选 − 当前/);
  assert.match(UI.readout(d,100,labels),/候选 T .*当前 T /);
  const csv = A.mtfTableCsv(items,100,{base:"current",cur:"candidate"});
  assert.match(csv.split("\r\n")[0],/current_T,candidate_T,delta_T,current_S,candidate_S,delta_S/);
  // Reversing current/candidate (recovering focus from +3 µm) must show improvement with zero degraded fields at 400 lp/mm.
  const recovered = current.fieldDefs.flatMap((_,fi)=>current.wavelengths.list.map((_,wi)=>
    A.mtfCase(compare,current,candidate,"mtf",fi,wi,1196)));
  const sGood = A.mtfSummary(recovered,100);
  assert.equal(sGood.degraded,0);
  assert.equal(sGood.improved,6);
  assert.equal(sGood.worst,null);
});

test("P19 2D wavefront map, 2D FFT PSF, Noll/Fringe Zernike decomposition & baseline delta", ()=>{
  const d0 = structuredClone(source);
  const a0 = D.analyze(d0);
  const wf0 = A.wavefrontPsf(a0,0,0);
  assert.equal(wf0.wfSize,41);
  assert.ok(wf0.validWf>1000 && wf0.validWf<=wf0.totalWf);
  assert.ok(wf0.psf.strehl>0.95 && wf0.psf.strehl<=1.0001,`Expected high on-axis Strehl, got ${wf0.psf.strehl}`);
  assert.ok(Math.abs(wf0.psf.strehl-wf0.strehlMarechal)<0.03);
  assert.ok(wf0.psf.fwhmXUm>0.4 && wf0.psf.fwhmXUm<1.6);
  assert.equal(wf0.noll.length,15);
  assert.equal(wf0.fringe.length,16);

  // Defocus by +3 µm: Z4 (Defocus) should jump strongly and FFT Strehl must drop.
  const dDef = structuredClone(d0);
  dDef.components.find(c=>c.id==="WIN").d += 0.003;
  const aDef = D.analyze(dDef);
  const cmp = A.compareWavefront(aDef,a0,0,0);
  assert.ok(cmp.base && Array.isArray(cmp.deltaGrid));
  assert.ok(cmp.psf.strehl < wf0.psf.strehl - 0.15,"+3 µm defocus must noticeably reduce 2D FFT Strehl");
  assert.ok(Math.abs(cmp.deltaNoll[3].delta)>0.1,"Noll Z4 Defocus delta should reflect 3 µm defocus");
  assert.ok(Math.abs(cmp.deltaFringe[3].delta)>0.15,"Fringe Z4 Defocus delta should reflect 3 µm defocus");
  // Ratio of Fringe Z4 (2r^2-1) to Noll Z4 (sqrt(3)*(2r^2-1)) should be ~sqrt(3).
  assert.ok(Math.abs(cmp.deltaFringe[3].delta/cmp.deltaNoll[3].delta - Math.sqrt(3)) < 0.05);

  for (const view of ["suite","opd","psf","zernike"]) {
    const svg = UI.plotWavefrontSuite(cmp,{view,basis:"fringe",logPsf:true,delta:true,width:900});
    assert.match(svg,/^<svg\b/);
    assert.match(svg,/<\/svg>$/);
  }
  const csvN = A.wavefrontCsv(cmp,"noll");
  assert.match(csvN,/NOLL,Z4,Defocus,/);
  assert.match(csvN,/base_waves,delta_waves/);
  assert.match(csvN,/WAVEFRONT_OPD_GRID_WAVES/);

  // Off-axis 64x64 FFT PSF check on the open-source objective (780 nm, 0.35°).
  const d780 = {
    ...structuredClone(source),
    fields:[{x:0,y:0},{x:0,y:0.35}],
    wavelengths:[{nm:780,primary:true}],
    apertureType:"epd",epdMm:25,apodization:"uniform",
  };
  const wfOff = A.wavefrontPsf(D.analyze(d780),1,0);
  assert.ok(wfOff.psf.strehl > 0.85 && wfOff.psf.strehl <= 1.0001,`Off-axis FFT Strehl out of range: ${wfOff.psf.strehl}`);
  assert.ok(wfOff.psf.dxUm > 0.2 && wfOff.psf.dxUm < 0.4,`FFT PSF pitch out of range: ${wfOff.psf.dxUm}`);
  assert.ok(Number.isFinite(wfOff.psf.peakShiftYUm));
});
