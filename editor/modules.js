// Assemble a connected optical graph at the shared pupil, then serialize it to
// the same editable path language as a hand-drawn figure. Units are schematic.
"use strict";
const AtomModules=(()=>{
  const optics=typeof module!=="undefined"?require("./optics.js"):Optics;
  const names={trap:"静态光镊",move:"原子重排",raman:"拉曼寻址",rydberg:"里德堡激发",read:"荧光成像"};
  const ids=Object.keys(names);
  const examples={
    "光镊重排与成像":["trap","move","read"],
    "拉曼寻址与成像":["trap","raman","read"],
    "里德堡激发与成像":["trap","rydberg","read"],
    "冷原子五模块联图":ids
  };
  function normalize(input){
    const {modules,layout="auto",trapNm=852}=input||{};
    if(!Array.isArray(modules)||!modules.length)throw Error("请至少选择一个实验模块");
    for(const m of modules)if(!ids.includes(m))throw Error("未知实验模块 "+m);
    if(new Set(modules).size!==modules.length)throw Error("实验模块不能重复");
    if(!["auto","folded","linear"].includes(layout))throw Error("布局应为 auto、folded 或 linear");
    if(![813,830,852,1064].includes(trapNm))throw Error("光镊波长可选 813、830、852、1064 nm");
    return {modules:ids.filter(k=>modules.includes(k)),layout,trapNm};
  }

  function siteMaps(has){
    const filled="....../oooooo/oooooo/......";
    const maps=[];
    if(has.move)maps.push(["Loaded","o...oo/.oo.o./oo.o../.oo..o"],["Rearranged",filled]);
    if(has.raman)maps.push(["Local","....../o*oo*o/oooooo/......"]);
    else if(has.rydberg)maps.push(["Gate","....../oo**oo/oooooo/......"]);
    if(!maps.length)maps.push([has.read?"Detection":"Register",filled]);
    return maps.map(([name,cells])=>"@sites "+name+" | "+cells);
  }

  function extractDesignBinding(design, analysis, report = null) {
    if (!design?.components) return null;
    const engine = typeof module !== "undefined" ? require("./design.js") : OpticsDesign;
    const cat = engine.CATALOG;
    const resolve = c => (c?.part && cat[c.part]) ? { ...cat[c.part], ...c } : (c || {});
    const comps = (design.components || []).map(resolve);
    const obj = comps.find(c => ["REAL_OBJECTIVE", "OBJECTIVE"].includes(c.kind));
    const lenses = comps.filter(c => ["DOUBLET", "SINGLET"].includes(c.kind)).slice(0, 2);
    const spMap = { Rb87: "^{87}Rb", Cs133: "^{133}Cs", Sr88: "^{88}Sr", Yb171: "^{171}Yb" };
    const wave = Number(design.wave || 852);
    const supportedWaves = [813, 830, 852, 1064];
    const nearestWave = supportedWaves.reduce((a, b) => Math.abs(b - wave) < Math.abs(a - wave) ? b : a, 852);
    const olParts = [];
    if (obj) {
      let na = obj.na, f = obj.f;
      if (!na && obj.part) {
        const m = /NA0?(\d{2})/i.exec(obj.part);
        if (m) na = Number("0." + m[1]);
      }
      if (!f && obj.part) {
        const m = /F(\d+(?:\.\d+)?)/i.exec(obj.part);
        if (m) f = Number(m[1]);
      }
      if (na) olParts.push("NA " + Number(na).toFixed(2));
      if (f) olParts.push("f=" + Number(f) + " mm");
    }
    const sitesLine = report?.array == null ? null
      : engine.arrayReportToSites(report, analysis, design, "SimArray").line;
    return {
      name: String(design.name || "光路设计"),
      wave,
      trapNm: nearestWave,
      speciesLabel: spMap[design.species] || "^{87}Rb",
      olSpec: olParts.join(", "),
      wEffUm: Number.isFinite(analysis?.wEffUm) ? Number(analysis.wEffUm.toFixed(2)) : null,
      strehl: Number.isFinite(analysis?.fields?.[0]?.strehl) ? Number(analysis.fields[0].strehl.toFixed(3)) : null,
      lenses: lenses.map(l => ({ id: l.id, part: l.part || "", f: l.f || null })),
      sitesLine,
    };
  }

  function build(recipe,folded,gap,binding=null){
    const has=Object.fromEntries(recipe.modules.map(id=>[id,true]));
    const traps=has.trap||has.move;
    const drive=traps||has.raman,collect=has.read;
    const captions=new Map(),paths=[];
    const step=(id,base,dx,dy,caption)=>{
      if(caption)captions.set(id,caption);
      return {id,x:base.x+dx,y:base.y+dy};
    };
    const left=(base,id,d=gap,label)=>step(id,base,-d,0,label);
    const up=(base,id,d=gap,label)=>step(id,base,0,d,label);
    const down=(base,id,d=gap,label)=>step(id,base,0,-d,label);
    const right=(base,id,d=gap,label)=>step(id,base,d,0,label);
    // List a feeder starting at the junction, working back towards its source.
    function feeder(join,dir,specs,d=gap){
      const chain=[join];
      for(const [id,caption] of specs)chain.push(dir(chain.at(-1),id,d,caption));
      return chain.reverse().slice(0,-1);
    }
    function path(wave,role,nodes,radii={}){
      const tokens=[];
      nodes.forEach((n,i)=>{
        if(i){
          const dx=n.x-nodes[i-1].x,dy=n.y-nodes[i-1].y;
          if((Math.abs(dx)>.001)===(Math.abs(dy)>.001))throw Error("无法连接 "+nodes[i-1].id+" 与 "+n.id);
          const distance=Number(Math.hypot(dx,dy).toFixed(7));
          tokens.push((dx>.001?">":dx<-.001?"<":dy>0?"^":"v")+(distance===3?"":distance));
        }
        tokens.push(n.id+(radii[n.id]?"@"+radii[n.id]:""));
      });
      paths.push(wave+" "+role+": "+tokens.join(" "));
    }
    const atoms={id:"Atoms",x:0,y:0};
    captions.set("Atoms", binding
      ? (binding.wEffUm ? `${binding.speciesLabel} / w=${binding.wEffUm} μm` : binding.speciesLabel)
      : "Rb-87");
    const common=[atoms];
    const axis=()=>common[0];
    const spacing=gap+.65;
    if(drive||collect)common.unshift(left(atoms,"OL",4.6,binding?.olSpec ? `OL / ${binding.olSpec}` : null));
    // The fluorescence pick-off is closest to the pupil. Raman is combined
    // upstream, so returning 780 nm never passes through the addressing AODs.
    const pick=collect&&drive?left(axis(),"DM1",spacing):null;
    if(pick)common.unshift(pick);
    const injection=has.raman&&traps?left(axis(),"DM2",spacing):null;
    const tweezerTail=injection?[injection,...common]:[...common];
    const pbs=has.trap&&has.move?left(tweezerTail[0],"PBS",spacing):null;
    if(pbs)tweezerTail.unshift(pbs);
    const port=tweezerTail[0];

    if(has.trap){
      const feed=folded;
      const fold=feed&&!pbs?left(port,"M1",spacing):null;
      const l1Cap=binding?.lenses?.[0]?.f ? `L1 / f=${binding.lenses[0].f} mm` : binding?.lenses?.[0]?.part ? `L1 / ${binding.lenses[0].part}` : null;
      const l2Cap=binding?.lenses?.[1]?.f ? `L2 / f=${binding.lenses[1].f} mm` : binding?.lenses?.[1]?.part ? `L2 / ${binding.lenses[1].part}` : null;
      const relay=feeder(fold||port,feed?up:left,[["L2",l2Cap],["F","F"],["L1",l1Cap],["SLM"]],gap*.94);
      const input=feeder(relay[0],feed?left:up,[["HWP1"],["Laser1","Static"]]);
      path(recipe.trapNm,"trap",[...input,...relay,...(fold?[fold]:[]),...tweezerTail],{Atoms:.045});
    }
    if(has.move){
      const input=feeder(port,pbs&&!folded?up:left,[["HWP2"],["AODY","AOD Y"],["AODX","AOD X"],["Laser2","Moving"]]);
      path(recipe.trapNm,"move",[...input,...tweezerTail],{Atoms:.045});
    }

    // A single modulated source supplies the two Raman paths. Only the
    // frequency controls before BS are shared. The second path starts at BS.
    const arm=gap*3.3,side=gap*1.65;
    let infraredTurn=null;
    if(has.raman){
      const local=feeder(injection||axis(),injection?down:left,
        [["AODY2","AOD Y"],["AODX2","AOD X"],["BS"]],arm/3);
      const bs=local[0];
      const source=feeder(bs,left,[["EOM"],["Laser3","Raman"]]);
      path(795,"address",[...source,...local,...(injection?[injection]:[]),...common],{Atoms:.05});
      const start=injection?bs:down(bs,"M2",has.rydberg?arm:gap*1.86);
      const flat=[start];
      const stride=-start.x/4;
      for(const [id,tag] of [["AOM3","AOM"],["Shaper3","Shaper"],["L3"]])
        flat.push(right(flat.at(-1),id,stride,tag));
      const collinear=has.rydberg&&!folded;
      const turn=right(flat.at(-1),collinear?"DM3":"M3",stride);
      flat.push(turn);
      if(has.rydberg){
        infraredTurn=collinear?turn:down(atoms,"DM3",side);
        if(!collinear)flat.push(infraredTurn);
      }
      const wide=flat.slice(flat.findIndex(n=>n.id==="L3")).concat(atoms);
      path(795,"global",[...source,bs,...flat.slice(injection?1:0),atoms],
        Object.fromEntries(wide.map(n=>[n.id,.34])));
    }

    if(has.rydberg){
      // Opposite directions at the atoms. DM3 combines the global Raman arm
      // with only the IR direction when both modules occupy the lower port.
      for(const [role,wave,idx,along] of [["blue",420,4,up],["ir",1013,5,down]]){
        const combine=idx===5&&infraredTurn;
        const only=!drive&&!collect;
        const joint=combine||(!only&&folded?along(atoms,"M"+idx,side):atoms);
        const dir=only?(idx===4?left:right):folded?right:along;
        const input=feeder(joint,dir,[["L"+idx],["Shaper"+idx,"Shaper"],["AOM"+idx,"AOM"],["Laser"+idx,wave+" nm"]]);
        const route=joint===atoms?[...input,atoms]:[...input,joint,atoms];
        path(wave,role,route,{["L"+idx]:.38,[joint.id]:.33,Atoms:.29});
      }
    }

    if(collect){
      const output=[...common].reverse();
      const dir=pick?up:left;
      for(const [id,tag] of [["Filter"],["TL","TL"],["sCMOS"]])
        output.push(dir(output.at(-1),id,gap,tag));
      path(780,"read",output,{Atoms:.045,sCMOS:.055});
    }
    const siteLines=siteMaps(has);
    if(binding?.sitesLine && siteLines.length < 4) siteLines.push(binding.sitesLine);
    const header=[
      "# 模块组合 · "+recipe.modules.map(k=>names[k]).join(" / "),
      ...(binding ? [`# 绑定设计 · ${binding.name}${binding.olSpec ? " · "+binding.olSpec : ""}${binding.wEffUm ? " · w0="+binding.wEffUm+" μm" : ""}${binding.strehl ? " · Strehl="+binding.strehl : ""}`] : []),
      "# 间距、束宽与位点为示意。分色光段表示共轴，通道可分时使用。",
    ];
    return [...header,...paths,"",...[...captions].map(([id,label])=>id+" = "+label),...siteLines].join("\n");
  }

  // Preserve user-edited matrices by stage name. New stages use demonstration
  // data, removed stages are explicitly listed before the user applies a job.
  function carrySites(job,source){
    const stages=new Map();
    for(const line of source.split(/\r?\n/)){
      const match=line.match(/^\s*@sites\s+([^|]+)\|/i);
      // SimArray is computed from the current report, never carried across designs.
      if(match && match[1].trim() !== "SimArray")stages.set(match[1].trim(),line);
    }
    let kept=0;
    const updated=job.source.split("\n").map(line=>{
      const name=line.match(/^@sites (.+) \|/)?.[1];
      if(!stages.has(name))return line;
      const prev=stages.get(name);
      stages.delete(name);
      kept++;
      return prev;
    }).join("\n");
    return {job:{...job,source:updated},kept,removed:[...stages.keys()]};
  }

  function generate(input,options={}){
    const recipe=normalize(input);
    const binding=options.designBinding||null;
    const cleanOpts={...options};
    delete cleanOpts.designBinding;
    const opts={width:89,dpi:600,top:true,labels:true,arrows:true,projection:false,
      fan:true,maps:true,dim:false,...cleanOpts,channel:"",wave:recipe.trapNm};
    const layouts=recipe.layout==="auto"?["folded","linear"]:[recipe.layout];
    const candidates=[];
    for(const layout of layouts)for(const gap of [2.9,3.6,4.2]){
      const source=build(recipe,layout==="folded",gap,binding);
      if(candidates.some(c=>c.source===source))continue;
      const scene=optics.measure(source,opts);
      const minPt=scene.texts.length?Math.min(...scene.texts.map(t=>t.size*scene.width*72/25.4/scene.view[2])):null;
      const ratio=scene.height/scene.width;
      const score=scene.warnings.length*200+scene.audit.overlap*80+scene.audit.offset*.45+
        Math.abs(Math.log(ratio/(opts.width<120?1.03:.72)))*3+Math.max(0,6.5-(minPt??7))*10;
      candidates.push({layout,source,score});
    }
    const best=candidates.sort((a,b)=>a.score-b.score)[0];
    const title=Object.keys(examples).find(key=>examples[key].join()===recipe.modules.join());
    return {fileStem:title||recipe.modules.map(k=>names[k]).join("与"),source:best.source,
      recipe,options:opts,layoutUsed:best.layout,...(binding?{designBinding:binding}:{})};
  }
  return {names,examples,generate,normalize,carrySites,extractDesignBinding};
})();
if(typeof module!=="undefined")module.exports=AtomModules;
