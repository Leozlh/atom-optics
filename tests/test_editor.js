"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {examples, parse, render} = require("../editor/optics.js");

test("all templates work in both views, with or without labels and arrows",()=>{
  for(const [title,[wave,src,defaults]] of Object.entries(examples)){
    const ready=render(src,{wave,...defaults});
    assert.deepEqual(ready.warnings,[],title);
    for(const top of [true,false]){
      const opts={top,wave,projection:true,width:89};
      const drawing=render(src,opts);
      assert.ok(drawing.count>0 && drawing.segments>0 && drawing.height>0);
      assert.doesNotMatch(drawing.svg,/NaN|Infinity|<image|undefined/);
      assert.match(drawing.svg,/width="89mm"/);
      const quiet=render(src,{...opts,labels:false,arrows:false});
      assert.doesNotMatch(quiet.svg,/<text/);
      assert.deepEqual(quiet.texts,[]);
      assert.equal(quiet.count,ready.count);
    }
  }
});
test("merge by ID and detect a path that misses the second splitter",()=>{
  const scene=render(examples["马赫–曾德尔干涉仪"][1]);
  assert.equal(scene.count,9);
  assert.equal(scene.segments,9);
  assert.throws(()=>parse("Laser > BS1 >6 M1 ^4 BS2\nBS1 ^3 M2 >6 BS2"),/第 2 行.*间距/);
  assert.throws(()=>parse("Laser > BS\nLaser > BS"),/相同光段/);
  assert.throws(()=>parse("Laser > BS\nBS < M"),/同位/);
  assert.throws(()=>parse("Laser > BS\nM > PD"),/已有元件/);
});
test("second source uses an existing junction regardless of its length and direction",()=>{
  for(const distance of [2,4.25,7]){
    const src="Laser1 → DM → OL → Cell@.03\n1064: Laser2 ^"+distance+" DM > OL > Cell";
    const g=parse(src);
    assert.deepEqual(g.nodes.find(n=>n.id==="Laser2").pos,[3,-distance]);
    const s=render(src);
    assert.equal(s.count,5);
    assert.ok(s.texts.some(t=>t.text==="1064 nm"));
    assert.match(s.svg,/#f4901b/);
  }
});
test("counter-propagating light, virtual focus, grouped layout and non-optical feedback",()=>{
  const src="[Illumination]\nLaser > L1 > F > L2 > DM > OL > Cell\n610: Cell < OL < DM v4 CAM\nCAM ~ PC ~ L1";
  const g=parse(src),s=render(src);
  assert.equal(g.signals.length,1);
  assert.equal(s.segments,9);
  assert.equal(s.count,7);
  assert.ok(s.texts.some(t=>t.text==="PC"));
  assert.ok(s.texts.some(t=>t.text==="Illumination"));
  assert.throws(()=>parse("Laser > BS\nBS ~ PC ~ M"),/反馈线/);
  assert.throws(()=>render("Laser > L\n532: Laser > L"),/同波长/);
});
test("off-axis paths share a lens only when the second point is on its plane",()=>{
  const src="AOM >4 L2 > Dump\nAOM >4,1.3 L2' > Iris";
  assert.equal(render(src).count,4);
  assert.throws(()=>parse(src.replace("4,1.3","5,1.3")),/透镜平面/);
});
test("bad input gives actionable errors and user text remains SVG text",()=>{
  assert.throws(()=>render("Laser > Unknown"),/暂不支持/);
  assert.throws(()=>render("Laser > L@0"),/半径/);
  assert.throws(()=>render("Laser > L",{wave:0}),/波长/);
  assert.throws(()=>parse("5000: Laser > L"),/波长/);
  assert.match(render("Laser > M > PD").warnings.join(" "),/折转/);
  assert.match(render("Laser > PD > L").warnings.join(" "),/终点/);
  const out=render("Laser > P1 > PD\nP1 = A & B <test> / λ/2");
  assert.match(out.svg,/A &amp; B &lt;test&gt;/);
  assert.doesNotMatch(out.svg,/<test>/);
});

test("neutral atom templates export each named channel without moving components",()=>{
  const {atoms}=require("../editor/optics.js");
  for(const [name,[wave,src,opts]] of Object.entries(atoms.examples)){
    const all=render(src,{wave,...opts});
    assert.ok(all.maps.length && all.hasFan,name);
    assert.equal(all.channels.length,3,name);
    let count=0;
    for(const channel of all.channels){
      const partial=render(src,{wave,...opts,channel:channel.id});
      assert.equal(partial.count,all.count);
      assert.ok(partial.svg.includes(channel.title));
      assert.doesNotMatch(partial.svg,/NaN|undefined|Infinity/);
      for(const other of all.channels){
        if(other.id!==channel.id)assert.ok(!partial.svg.includes(other.title));
      }
      count+=partial.segments;
    }
    assert.equal(count,all.segments);
    const simple=render(src,{wave,...opts,fan:false,maps:false});
    assert.ok(!simple.svg.includes(all.maps[0].title+"   "));
    assert.ok(simple.svg.length<all.svg.length);
  }
});
test("identical wavelengths still have distinct channels and radii on shared spans",()=>{
  const src="852 trap: Laser1 > PBS > OL > Atoms@.06\n852 move: Laser2 ^ PBS > OL > Atoms@.13";
  const scene=render(src);
  assert.deepEqual(scene.channels.map(c=>c.id),["trap-852","move-852"]);
  assert.notEqual(scene.channels[0].color,scene.channels[1].color);
  assert.deepEqual(parse(src).edges.filter(e=>e.b.id==="Atoms").map(e=>e.rb),[.06,.13]);
  assert.throws(()=>render(src,{channel:"read-780"}),/没有对应光路/);
  assert.throws(()=>parse(src.replace("move:","badrole:")),/找不到通道/);
});
test("tweezer rearrangement conserves occupancy and site edits preserve comments",()=>{
  const {atoms}=require("../editor/optics.js");
  const demo=examples["光镊阵列与原子重排"][1];
  assert.deepEqual(parse(demo).maps.map(m=>[m.occupied,m.sites]),[[12,28],[12,28]]);
  let src="Laser > Atoms\n@sites Test | .o/-* # keep";
  for(const kind of ["o","*","-","."]){
    src=atoms.cycleSite(src,parse(src).maps[0],0,0);
    assert.equal(parse(src).maps[0].rows[0][0],kind);
    assert.ok(src.endsWith("# keep"));
  }
  const m=parse(src).maps[0];
  assert.deepEqual([m.occupied,m.selected,m.sites],[2,1,3]);
  assert.throws(()=>parse(src.replace(".o/",".oo/")),/相同的列数/);
  assert.throws(()=>parse(src.replace("Atoms","Cell")),/Atoms/);
});
test("trap axis is independent of Rydberg beam declaration order",()=>{
  const src=examples["里德堡双光子激发"][1];
  const node=parse(src).nodes.find(n=>n.id==="Atoms");
  assert.deepEqual(node.axis,[0,1]);
  assert.notEqual(render(src,{fan:false}).svg,render(src).svg);
  const other=render(src,{channel:"blue-420"});
  assert.equal(other.svg,render(src,{channel:"blue-420",fan:false}).svg);
});

test("cold atom publication widths keep captions readable in both views",()=>{
  for(const [wave,src] of Object.values(require("../editor/atoms.js").examples)){
    for(const top of [true,false])for(const width of [89,120,180]){
      const r=render(src,{wave,top,width});
      assert.deepEqual(r.warnings,[]);
      assert.ok(r.texts.every(t=>t.size*width*72/25.4/r.view[2]>=6.2));
    }
  }
  const r=render(examples["里德堡双光子激发"][1],{width:89,top:true});
  const y=name=>r.texts.find(t=>t.text===name).y;
  assert.notEqual(y("AOD X"),y("AOD Y"));
  assert.match(r.svg,/AOD tweezers/);
});
test("transport and selected local sites keep separate foci in single-channel exports",()=>{
  for(const [title,channel] of [["光镊阵列与原子重排","move-852"],["光纤阵列寻址与读出","address-795"],["局域与全局拉曼寻址","address-795"]]){
    const src=examples[title][1];
    assert.notEqual(render(src,{channel}).svg,render(src,{channel,fan:false}).svg);
    assert.match(render(src,{channel,dim:true}).svg,/<g opacity="0.28">/);
  }
  const loaded=examples["光镊阵列与原子重排"][1].replace("o..o.oo","...o.oo");
  assert.match(render(loaded).warnings.join(""),/原子数不同/);
});
test("cooling plates preserve beam radii and fiber outputs reach a lens",()=>{
  const cool=parse(examples["对射冷却与荧光成像"][1]).edges.filter(e=>e.role==="cool");
  assert.ok(cool.length&&cool.every(e=>e.ra===.42&&e.rb===.42));
  const fiber=parse(examples["光纤阵列寻址与读出"][1]).edges.filter(e=>e.a.id==="FA");
  assert.equal(fiber.length,2);
  assert.ok(fiber.every(e=>e.b.id==="L1"&&e.ra<e.rb));
});
test("script runs stay escaped and restore the normal baseline",()=>{
  const r=render("Laser > Atoms\nAtoms = ^{87}Rb 5S_{1/2} <x>");
  assert.match(r.svg,/<tspan/);assert.match(r.svg,/&lt;x&gt;/);
  const t=r.texts.find(t=>t.runs);
  assert.equal(t.text,"87Rb 5S1/2 <x>");
  assert.deepEqual(t.runs.map(run=>run.dy),[-.42,0,.24,0]);
});

test("objective front faces the sample through one or more plates in both directions",()=>{
  for(const [src,sign] of [["Laser > OL > P > Atoms",1],["Atoms > P > Filter > OL > PD",-1],
    ["Laser > OL > P > M v Sample",-1],["Laser > OL > Atoms",1]]){
    assert.equal(parse(src).nodes.find(n=>n.type==="OL").pupil,sign,src);
  }
});

test("P15 experimental occupancy matrix import (CSV/analog/JSON) and rearrangement fidelity statistics",()=>{
  const A=require("../editor/atoms.js");
  // 1. Binary CSV with optional header
  const csv="c0,c1,c2,c3\n1,0,1,0\n0,1,1,0\n1,0,0,1";
  const rCsv=A.parseOccupancyMatrix(csv,{title:"Loaded"});
  assert.equal(rCsv.maps.length,1);
  assert.equal(rCsv.binarized,false);
  assert.equal(rCsv.maps[0].line,"@sites Loaded | o.o./.oo./o..o");
  assert.equal(rCsv.maps[0].occupied,6);
  assert.equal(rCsv.maps[0].sites,12);

  // 2. Camera fluorescence counts with automatic Otsu binarization & explicit threshold
  const cam="12,18,240,15\n210,14,255,19\n235,16,13,228";
  const rOtsu=A.parseOccupancyMatrix(cam,{title:"Loaded"});
  assert.equal(rOtsu.binarized,true);
  assert.ok(rOtsu.thresholdUsed>50 && rOtsu.thresholdUsed<200);
  assert.equal(rOtsu.maps[0].line,"@sites Loaded | ..o./o.o./o..o");
  const rThr=A.parseOccupancyMatrix(cam,{title:"Loaded",threshold:230});
  assert.equal(rThr.maps[0].line,"@sites Loaded | ..o./..o./o...");

  // 3. Two-frame JSON (loaded + rearranged + explicit target mask) -> fidelity & defect-free check
  const expJson=JSON.stringify({
    loaded:[[1,0,1,0],[0,1,1,0],[1,0,1,1]],
    rearranged:[[0,0,0,0],[1,1,1,0],[1,1,1,0]],
    target:[[0,0,0,0],[1,1,1,0],[1,1,1,0]],
  });
  const rJson=A.parseOccupancyMatrix(expJson);
  assert.equal(rJson.maps.length,2);
  const st=A.occupancyStats(rJson.maps,rJson.targetMask);
  assert.ok(Math.abs(st.loadingRate-7/12)<1e-12);
  assert.ok(Math.abs(st.survivalRate-6/7)<1e-12);
  assert.equal(st.rearrangementFidelity,1.0);
  assert.equal(st.defectFree,true);
  assert.match(st.summary,/装载率 58\.3%.*保留率 85\.7%.*重排填充 100\.0%.*无缺陷/);

  // 4. applyImportedMaps preserves optical path topology and replaces @sites cleanly
  const src=examples["光镊阵列与原子重排"][1];
  const updated=A.applyImportedMaps(src,rJson.maps);
  const rendered=render(updated);
  assert.equal(rendered.maps.length,2);
  assert.equal(rendered.maps[0].occupied,7);
  assert.equal(rendered.maps[1].occupied,6);
  assert.throws(()=>A.parseOccupancyMatrix("1,0\n1,0,1"),/矩形/);
});

test("P25 i18n dictionary and journal publication style presets",()=>{
  const I=require("../editor/i18n.js");
  assert.equal(I.getLang(),"zh");
  assert.ok(I.DICT.length>=35);
  assert.equal(I.JOURNAL_PRESETS["nature-1col"].width,89);
  assert.equal(I.JOURNAL_PRESETS["prl-2col"].width,178);
  assert.equal(I.JOURNAL_PRESETS["optica-1col"].width,84);
  for(const [sel,zh,en] of I.DICT){
    assert.ok(sel && zh && en);
  }
});

test("P28 bidirectional design-drawing workflow, design binding, and multi-panel figure composer",()=>{
  const D=require("../editor/design.js");
  const A=require("../editor/analysis.js");
  const AUI=require("../editor/analysis_ui.js");
  const M=require("../editor/modules.js");
  const FC=require("../editor/figure_composer.js");

  // 1. Design -> Drawing with embedded @sites and metrics banner
  const preset=structuredClone(D.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"]);
  const analysis=D.analyze(preset);
  const metrics=D.designSummaryMetrics(preset,analysis);
  assert.ok(metrics.some(s=>/λ =/.test(s)));
  assert.ok(metrics.some(s=>/Strehl =/.test(s)));
  const drawing=D.toDrawing(preset,{width:180,detail:true,includeSites:true},analysis);
  assert.match(drawing.source,/@sites\s+FieldMap\s*\|/);
  assert.equal(drawing.options.maps,true);
  const baseScene=render(drawing.source,drawing.options);

  // 2. Multi-panel pure-vector publication figure composer with scoped IDs
  const panels=FC.buildDesignPanels(preset,analysis,["layout","spot","wavefront","mtf"],{
    OpticsDesign:D,OpticsAnalysis:A,OpticsAnalysisUI:AUI,lang:"zh",
  });
  assert.equal(panels.length,4);
  const stacked=FC.compose({
    mainSvg:baseScene.svg,mainWidth:baseScene.width,mainHeight:baseScene.height,
    panels:panels.slice(0,2),layout:"stack",widthMm:180,metrics,mainTitle:preset.name,
  });
  assert.equal(stacked.composed,true);
  assert.equal(stacked.panelCount,3);
  assert.equal(stacked.width,180);
  assert.match(stacked.svg,/\(a\)/);
  assert.match(stacked.svg,/\(b\)/);
  assert.match(stacked.svg,/\(c\)/);
  assert.match(stacked.svg,/fc-metrics/);
  const side=FC.compose({
    mainSvg:baseScene.svg,mainWidth:baseScene.width,mainHeight:baseScene.height,
    panels:panels.slice(0,2),layout:"side",widthMm:183,metrics,
  });
  assert.equal(side.panelCount,3);
  assert.equal(side.width,183);

  // 3. Cold-atom module composer with bound design parameters
  const binding=M.extractDesignBinding(preset,analysis,null);
  assert.ok(binding.olSpec.includes("NA"));
  assert.ok(binding.wEffUm>0);
  const boundJob=M.generate({modules:["trap","move","read"],layout:"auto",trapNm:binding.trapNm},{
    width:120,designBinding:binding,
  });
  assert.match(boundJob.source,/绑定设计/);
  assert.match(boundJob.source,/OL = OL \/ NA/);
  const boundRendered=render(boundJob.source,boundJob.options);
  assert.ok(boundRendered.svg.includes("<svg"));

  // 4. Reverse bridge: Schematic DSL -> analyzable quantitative optical prescription
  const rev=D.fromSchematicDSL(examples["光镊阵列与原子重排"][1],{channel:"trap-852",wave:852,name:"反向测试"});
  assert.equal(rev.channelKey,"trap-852");
  assert.ok(rev.design.components.length>=4);
  const revAnalysis=D.analyze(rev.design);
  assert.ok(Number.isFinite(revAnalysis.wEffUm)&&revAnalysis.wEffUm>0);
});

test("P29 draws indexed Strehl maps in report order, independent of site list order",()=>{
  const D=require("../editor/design.js"), M=require("../editor/modules.js");
  const design=structuredClone(D.PRESETS["光镊 4f 中继 + 高 NA 物镜 + 真空窗"]);
  const analysis=D.analyze(design);
  const array={grid_shape:[4,2],n_sites:4,sites:[
    {ix:2,iy:1,strehl:.64}, {ix:1,iy:0,strehl:.8}, {ix:0,iy:1,strehl:.65}, {ix:2,iy:0,strehl:.93},
  ]};
  const report={design:structuredClone(design),array};
  const drawing=D.toDrawing(design,{includeSites:true,arrayReport:report},analysis);
  const scene=render(drawing.source,drawing.options);
  const map=scene.maps[0];
  assert.equal(map.title,"Array 4x2");
  assert.deepEqual(map.rows,["-oo-","*-.-"]);
  assert.equal(map.passed,2);
  assert.equal(map.sites,4);
  assert.equal(require("../editor/atoms.js").occupancyStats(scene.maps),null);
  assert.match(scene.svg,/2\/4 ≥0.80/);
  assert.doesNotMatch(scene.svg,/selected|Vacancy/i);
  const binding=M.extractDesignBinding(design,analysis,report);
  const job=M.generate({modules:["trap"],trapNm:binding.trapNm},{designBinding:binding});
  const carried=M.carrySites(job,"@sites Register | oo\n@sites SimArray | *");
  const mixed=parse(carried.job.source).maps;
  assert.equal(carried.kept,1);
  assert.deepEqual(mixed[0].rows,["oo"]);
  assert.equal(mixed[1].title,"SimArray");
  assert.deepEqual(mixed[1].rows,map.rows);
  assert.equal(require("../editor/atoms.js").occupancyStats(mixed).perMap.length,1);
  const edited=structuredClone(design);
  edited.components.at(-2).d+=.001;
  assert.throws(()=>D.toDrawing(edited,{includeSites:true,arrayReport:report}),/处方/);
  assert.throws(()=>M.extractDesignBinding(edited,analysis,report),/处方/);
  assert.throws(()=>D.arrayReportToSites({array:{...array,wave_nm:852}},analysis,design),/波长/);
});

test("P29 rejects corrupt grids instead of drawing synthetic fields or merging sites",()=>{
  const D=require("../editor/design.js");
  const site={ix:0,iy:0,strehl:.9};
  const convert=(sites,shape=[2,2])=>D.arrayReportToSites({array:{sites,grid_shape:shape}});
  assert.throws(()=>convert([site,site]),/重复/);
  assert.throws(()=>convert([{...site,ix:2}]),/越界/);
  assert.throws(()=>convert([{...site,iy:0.5}]),/越界/);
  assert.throws(()=>convert([{...site,strehl:null}]),/Strehl/);
  assert.throws(()=>convert([{...site,converged:false}]),/收敛/);
  assert.throws(()=>convert([site],[1,17]),/16 行/);
  assert.throws(()=>convert([]),/数量/);
  assert.throws(()=>D.arrayReportToSites({array:{sites:[{strehl:.9}]}}),/索引/);
  const old=D.arrayReportToSites({array:{sites:[
    {x_um:0,y_um:1,S:.9},{xUm:.001,yUm:1,S:.7},{x_um:0,y_um:0,S:.6},
  ]}});
  assert.deepEqual(old.rows,["o*",".-"]);
});
