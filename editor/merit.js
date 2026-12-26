/* Editable merit functions for the offline sequential workbench. */
"use strict";
const OpticsMerit = (() => {
  const D=typeof module!=="undefined"?require("./design.js"):OpticsDesign;
  const clone=x=>JSON.parse(JSON.stringify(x));
  const op=(name,target,weight,relation="eq",field=false)=>({name,target,weight,relation,field});
  const formatWave=w=>String(Number(Number(w).toFixed(4)));
  const colorLabel=n=>n===1?"单色":n===2?"双色":n===3?"三色":n+" 色";
  function vectorCatalog(scan) {
    const m=scan.meta, w0=formatWave(m.primaryNm), nWaves=m.wavesNm.length;
    const out={};
    if(nWaves>1)out.common=op(colorLabel(nWaves)+"最低 Strehl",1,100);
    out.worst=op(w0+" nm 最低 Strehl",.8,100,"ge");
    for(const w of m.extraWaves)out[w.key]=op(w.label+" 最低 Strehl",.8,100,"ge");
    out.depth=op(w0+" nm 最低阱深 (mK)",1.5,1,"ge");
    out.uniformity=op("阱深 RMS (%)",4,.01,"le");
    out.pass=op(w0+" nm 达标数",m.nSites,1,"ge");
    return out;
  }
  const quick={
    strehl:op("Strehl",1,100,"eq",true),
    rmsUm:op("点列 RMS (μm)",0,1,"eq",true),
    opdRms:op("波前 RMS (λ)",0,400,"eq",true),
    polyRms:op("多色加权 RMS (μm)",0,2,"eq",false),
    polyOpd:op("多色加权 OPD (λ)",0,400,"eq",false),
    defocus:op("高斯离焦 (μm)",0,.2),
    effl:op("EFFL 有效焦距 (mm)",100,1,"eq",false),
    axcl:op("AXCL 轴向色差 (μm)",0,.02,"eq",false),
    lacl:op("LACL 横向色差 (μm)",0,1,"eq",false),
    tele:op("TELE 像方远心角 (°)",1,10,"le",false),
    mncg:op("MNCG 玻璃中心厚 (mm)",1.5,50,"ge",false),
    mneg:op("MNEG 玻璃边缘厚 (mm)",1,50,"ge",false),
    mnca:op("MNCA 空气最小距 (mm)",.5,50,"ge",false),
    waist:op("有效半径 (μm)",1,1,"le"),
    depth:op("⁸⁷Rb 阱深 (mK)",1,1,"ge"),
    fill:op("物镜填充率",.8,10),
    chromatic:op("双色焦移 (μm)",0,.002),
    secondary:op("次波长轴上 Strehl",.8,100,"ge")
  };

  const fieldKey=f=>Math.abs(f.fieldXDeg??0)<=1e-9?f.fieldDeg:(f.fieldLabel??(f.fieldDeg+"°"));
  function context(design,analysis,report) {
    const sweep=report?.array?.focus_scan?D.focusScan(design,report):null;
    const scan=sweep?.vector?sweep:null;
    const fields=analysis.fields.map(fieldKey);
    const fieldLabels=analysis.fields.map(f=>f.fieldLabel??(f.fieldDeg+"°"));
    const available={...quick};
    const multiWave=(analysis.wavelengths?.list?.length||1)>1;
    const hasOffAxis=(analysis.fieldDefs||[]).some(f=>Math.hypot(f.x||0,f.y||0)>1e-9);
    if(!analysis.gauss2){delete available.chromatic;delete available.secondary;}
    if(!multiWave){delete available.axcl;delete available.lacl;}
    else if(!hasOffAxis){delete available.lacl;}
    if(!hasOffAxis)delete available.tele;
    if(!Number.isFinite(analysis.eflMm))delete available.effl;
    if(!Number.isFinite(analysis.minGlassCenterMm))delete available.mncg;
    if(!Number.isFinite(analysis.minGlassEdgeMm))delete available.mneg;
    if(!Number.isFinite(analysis.minAirMm))delete available.mnca;
    if(!analysis.rb87Effective.valid)delete available.depth;
    if(!Number.isFinite(analysis.objFill))delete available.fill;
    return {design,analysis,scan,vectorTypes:scan?vectorCatalog(scan):null,fields,fieldLabels,available};
  }
  const catalog=(ctx,mode)=>mode==="vector"?(ctx.vectorTypes||{}):ctx.available;
  function operand(ctx,mode,key) {
    const {target,weight,relation,field}=catalog(ctx,mode)[key];
    let t=target;
    if(mode==="quick" && key==="effl" && Number.isFinite(ctx.analysis.eflMm)) {
      t=Number(ctx.analysis.eflMm.toFixed(4));
    }
    return {key,target:t,weight,relation,field:field?"worst":null,hard:false};
  }
  function defaultSurfVars(design) {
    const out=[];
    (design.components||[]).slice(0,-1).forEach((c,ci)=>{
      if(c.kind!=="SURFACE")return;
      const R0=Number(c.R||0);
      const c0=Math.abs(R0)>1e-9?1/R0:0;
      const cSpan=Math.max(0.015,Math.abs(c0)*0.45);
      const cMin=Number(Math.max(-0.1,c0-cSpan).toFixed(6));
      const cMax=Number(Math.min(0.1,c0+cSpan).toFixed(6));
      out.push({ci,id:c.id||("S"+(ci+1)),attr:"curv",enabled:c.varR===true,min:cMin,max:cMax});
      const k0=Number(c.conic||0);
      const kMin=Number(Math.max(-4,k0-1.5).toFixed(4));
      const kMax=Number(Math.min(4,k0+1.5).toFixed(4));
      out.push({ci,id:c.id||("S"+(ci+1)),attr:"conic",enabled:c.varConic===true,min:kMin,max:kMax});
      if(c.surfType==="EVENASPH" || c.varAsphere || c.varA4 || c.varA6 || c.asphere?.some(x=>Number(x)!==0)) {
        const a4=Number(c.asphere?.[0]||0), a6=Number(c.asphere?.[1]||0);
        const s4=Math.max(1e-4,Math.abs(a4)*2);
        const s6=Math.max(2e-7,Math.abs(a6)*2);
        out.push({ci,id:c.id||("S"+(ci+1)),attr:"a4",enabled:c.varA4===true||c.varAsphere===true,min:Number((a4-s4).toExponential(4)),max:Number((a4+s4).toExponential(4))});
        out.push({ci,id:c.id||("S"+(ci+1)),attr:"a6",enabled:c.varA6===true||c.varAsphere===true,min:Number((a6-s6).toExponential(4)),max:Number((a6+s6).toExponential(4))});
      }
    });
    return out;
  }
  function defaults(ctx,mode=ctx.scan?"vector":"quick") {
    if(mode==="vector" && !ctx.scan)throw Error("无匹配的阵列焦面扫描数据");
    const keys=mode==="vector"?(ctx.scan.meta.wavesNm.length>1?["common","worst","depth","uniformity"]:["worst","depth","uniformity"]):["strehl","rmsUm","defocus"];
    const rows=keys.map(k=>operand(ctx,mode,k));
    const gaps=ctx.design.components.slice(0,-1).map((c,i)=>{
      const d=Number(c.d??0), active=mode==="quick"||i===ctx.scan.ci;
      const range=i===ctx.design.components.length-2 ? .05 : Math.max(1,d*.03);
      const bounds=mode==="vector" && active ?
        [ctx.scan.rows[0].d,ctx.scan.rows.at(-1).d] :
        [Math.max(0,Number((d-range).toFixed(10))),Number((d+range).toFixed(10))];
      return {id:c.id,enabled:active && c.varD===true,min:bounds[0],max:bounds[1]};
    });
    const out={mode,rows,gaps};
    if(mode==="quick") {
      out.solver="dls";
      const vars=defaultSurfVars(ctx.design);
      if(vars.length)out.vars=vars;
    }
    return out;
  }

  function preset(ctx,name="default") {
    const cfg=defaults(ctx,"quick");
    const types=catalog(ctx,"quick");
    const pick=(keys)=>{
      const valid=keys.filter(k=>Object.hasOwn(types,k));
      return (valid.length?valid:["strehl","rmsUm","defocus"]).map(k=>operand(ctx,"quick",k));
    };
    if(name==="achromat") {
      cfg.rows=pick(["polyOpd","polyRms","effl","axcl","lacl","mncg","mneg","mnca"]);
      for(const r of cfg.rows) {
        if(["mncg","mneg","mnca"].includes(r.key))r.hard=true;
      }
    } else if(name==="geometry") {
      cfg.rows=pick(["opdRms","rmsUm","effl","tele","mncg","mneg","mnca"]);
      for(const r of cfg.rows) {
        if(["mncg","mneg","mnca"].includes(r.key))r.hard=true;
      }
    }
    return cfg;
  }

  function validate(ctx,cfg) {
    if(!cfg || !["quick","vector"].includes(cfg.mode) || (cfg.mode==="vector"&&!ctx.scan))
      throw Error("无匹配的计算模式");
    const types=catalog(ctx,cfg.mode);
    if(!Array.isArray(cfg.rows)||!cfg.rows.length)throw Error("请添加评价项");
    cfg.rows.forEach((r,i)=>{
      const line="第 "+(i+1)+" 行";
      if(!r || typeof r.key!=="string" || !Object.hasOwn(types,r.key))throw Error(line+"指标不可用");
      if(types[r.key].field && r.field!=="worst" && !ctx.fields.includes(r.field))
        throw Error(line+"视场已变化，请重选");
      if(!["eq","ge","le"].includes(r.relation) || typeof r.hard!=="boolean" || (r.hard && r.relation==="eq"))
        throw Error(line+"的硬约束需要上限或下限");
      if(!Number.isFinite(r.target)||!Number.isFinite(r.weight)||r.weight<0)
        throw Error(line+"需要有效目标和非负权重");
    });
    if(!cfg.rows.some(r=>r.weight>0))throw Error("至少一项权重需要大于 0");
    if(!Array.isArray(cfg.gaps)||cfg.gaps.length!==ctx.design.components.length-1)
      throw Error("间距数量已变化");
    cfg.gaps.forEach((g,i)=>{
      if(!g || g.id!==ctx.design.components[i].id || typeof g.enabled!=="boolean")
        throw Error("元件顺序已变化");
      if(g.enabled && cfg.mode==="vector" && i!==ctx.scan.ci)
        throw Error("矢量扫描只允许调节像面前间距");
      if(!Number.isFinite(g.min)||!Number.isFinite(g.max)||g.min<0||g.min>=g.max)
        throw Error(g.id+" 需要 0 ≤ 下限 < 上限");
    });
    if(cfg.solver!=null && !["dls","pattern"].includes(cfg.solver))
      throw Error("不支持的优化算法");
    if(cfg.vars!=null) {
      if(!Array.isArray(cfg.vars))throw Error("面形变量配置无效");
      for(const v of cfg.vars) {
        if(!v || !Number.isInteger(v.ci) || v.ci<0 || v.ci>=ctx.design.components.length-1)
          throw Error("面形变量对应元件已变化");
        const comp=ctx.design.components[v.ci];
        if(comp.kind!=="SURFACE" || (v.id && v.id!==comp.id))
          throw Error("面形变量元件顺序已变化");
        if(!["curv","conic","a4","a6"].includes(v.attr) || typeof v.enabled!=="boolean")
          throw Error(v.id+" 面形变量类型无效");
        if(v.enabled && cfg.mode==="vector")
          throw Error("矢量扫描不支持调节表面曲率或非球面系数");
        if(!Number.isFinite(v.min)||!Number.isFinite(v.max)||v.min>=v.max)
          throw Error(v.id+" "+v.attr+" 需要 下限 < 上限");
      }
    }
  }

  function readValue(row,analysis,point) {
    const k=row.key;
    if(point)return point[k];
    if(quick[k].field) {
      if(row.field!=="worst")return analysis.fields.find(f=>fieldKey(f)===row.field)?.[k];
      const values=analysis.fields.map(f=>f[k]);
      return k==="strehl"?Math.min(...values):Math.max(...values);
    }
    return {
      polyRms:analysis.polyRmsUm,
      polyOpd:analysis.polyOpdRms,
      defocus:analysis.gauss1.zWaistOffset*1000,
      effl:analysis.eflMm,
      axcl:analysis.paraxialAxclUm ?? analysis.axclUm,
      lacl:analysis.laclUm,
      tele:analysis.telecentricDeg,
      mncg:analysis.minGlassCenterMm,
      mneg:analysis.minGlassEdgeMm,
      mnca:analysis.minAirMm,
      waist:analysis.wEffUm,
      depth:analysis.rb87Effective.valid?analysis.rb87Effective.uMk:null,
      fill:analysis.objFill,
      chromatic:analysis.gauss2?analysis.chromaticShiftUm:null,
      secondary:analysis.fieldWave2?.strehl
    }[k];
  }

  function evaluate(rows,analysis,point=null) {
    let cost=0, weights=0, violation=0;
    const items=rows.map((r,i)=>{
      const value=readValue(r,analysis,point);
      if(!Number.isFinite(value))throw Error("第 "+(i+1)+" 行无有效结果");
      const delta=value-r.target;
      const error=r.relation==="ge"?Math.min(delta,0):r.relation==="le"?Math.max(delta,0):delta;
      const term=r.weight*error**2;
      cost+=term;
      weights+=r.weight;
      const failed=r.hard && error!==0;
      if(failed)violation+=error**2;
      return {value,error,term,failed};
    });
    if(!Number.isFinite(cost+weights+violation)||weights<=0)throw Error("请检查权重和目标的数值范围");
    for(const item of items)item.percent=cost?100*item.term/cost:0;
    return {score:Math.sqrt(cost/weights),items,violation,feasible:!items.some(x=>x.failed)};
  }

  function current(ctx,cfg) {
    validate(ctx,cfg);
    return evaluate(cfg.rows,ctx.analysis,cfg.mode==="vector"?ctx.scan.rows[ctx.scan.current]:null);
  }

  function configure(design,cfg) {
    const copy=clone(design);
    copy.meritEditor=clone(cfg);
    cfg.gaps.forEach((g,i)=>{
      if(cfg.mode==="quick"||i===cfg.gaps.length-1)copy.components[i].varD=g.enabled;
    });
    if(Array.isArray(cfg.vars) && cfg.mode==="quick") {
      for(const v of cfg.vars) {
        const comp=copy.components[v.ci];
        if(!comp || comp.kind!=="SURFACE")continue;
        if(v.attr==="curv")comp.varR=v.enabled;
        else if(v.attr==="conic")comp.varConic=v.enabled;
        else if(v.attr==="a4" || v.attr==="a6") {
          delete comp.varAsphere;
          comp[v.attr==="a4"?"varA4":"varA6"]=v.enabled;
        }
      }
    }
    return copy;
  }

  function restore(ctx) {
    const saved=ctx.design.meritEditor;
    if(!saved)return defaults(ctx);
    const cfg=clone(saved);
    validate(ctx,cfg);
    cfg.gaps.forEach((g,i)=>{
      g.enabled=(cfg.mode==="quick"||i===ctx.scan.ci) && ctx.design.components[i].varD===true;
    });
    if(cfg.mode==="quick") {
      if(!cfg.solver)cfg.solver="dls";
      const fresh=defaultSurfVars(ctx.design);
      if(fresh.length) {
        const savedVars=cfg.vars||[];
        cfg.vars=fresh.map(v=>{
          const old=savedVars.find(o=>o.ci===v.ci&&o.attr===v.attr);
          return old ? {...v,min:old.min,max:old.max} : v;
        });
      }
    }
    return cfg;
  }

  function better(a,b) {
    if(!b)return true;
    if(a.feasible!==b.feasible)return a.feasible;
    if(a.violation!==b.violation)return a.violation<b.violation;
    return a.score<b.score;
  }
  const blocked=a=>a.fields.some(f=>f.clippedCount>0)||a.fieldWave2?.clippedCount>0;

  function localVariables(design) {
    const vars=[];
    design.components.slice(0,-1).forEach((c,ci)=>{
      const id=c.id||"S"+(ci+1);
      const add=(key,label,digits=8)=>vars.push({ci,id,key,label,digits});
      if(c.varD)add("d","后间距 (mm)");
      if(c.kind==="SINGLET" && c.varR)add("r1","R1 (mm)");
      if(c.kind!=="SURFACE")return;
      if(c.varR)add("R","R (mm)");
      if(c.varConic)add("conic","k");
      if(c.varAsphere || c.varA4)add("a4","A4 (mm⁻³)","exp");
      if(c.varAsphere || c.varA6)add("a6","A6 (mm⁻⁵)","exp");
    });
    return vars;
  }

  // Build the preview from the draft, copying only unlocked numbers from the solver.
  function localPreview(ctx,data) {
    const vars=localVariables(ctx.design), trial=clone(ctx.design), comps=data.design?.components;
    if(!Array.isArray(comps)||comps.length!==trial.components.length||data.n_vars!==vars.length||!vars.length)
      throw Error("本机返回的变量与当前处方不匹配");
    if(!Number.isFinite(data.merit_before)||!Number.isFinite(data.merit_after))
      throw Error("本机评价函数没有有限结果");
    const cfg=trial.meritEditor ? restore(ctx) : null;
    if(cfg && (cfg.mode!=="quick"||data.objective!=="editor"))
      throw Error("本机返回的评价目标与当前设置不匹配");
    const changes=vars.map(({ci,id,key,label,digits})=>{
      const dest=trial.components[ci], source=comps[ci];
      if(!source||source.id!==dest.id||source.kind!==dest.kind)throw Error("本机返回的元件顺序不匹配");
      const idx=key==="a4"?0:key==="a6"?1:null;
      const after=idx==null ? source[key] : source.asphere?.[idx];
      const before=idx==null ? Number(dest[key]??(key==="R"?dest.r:D.CATALOG[dest.part]?.[key])??0) :
        Number(dest.asphere?.[idx]??0);
      if(!Number.isFinite(before)||!Number.isFinite(after)||(key==="d"&&after<0))
        throw Error(id+" "+label+" 无效");
      if(idx==null) dest[key]=after;
      else {
        dest.asphere??=[];
        while(dest.asphere.length<=idx)dest.asphere.push(0);
        dest.asphere[idx]=after;
        dest.surfType="EVENASPH";
      }
      return [id+" "+label,before,after,digits];
    });
    const analysis=D.analyze(trial), issues=[];
    if(data.success!==true)issues.push("求解未收敛");
    if(data.merit_after>data.merit_before)issues.push("本机目标值上升");
    if(blocked(analysis))issues.push("候选存在被遮挡的光线");
    const before=cfg ? current(ctx,cfg) : null;
    const after=cfg ? current(context(trial,analysis),cfg) : null;
    if(data.feasible===false || after?.feasible===false)issues.push("候选未满足硬约束");
    if(before?.feasible && after.score>before.score)issues.push("快速评价值上升");
    return {design:trial,analysis,changes,issues,before,after};
  }

  function readSurfVar(comp,attr) {
    if(attr==="curv") {
      const R=Number(comp.R||0);
      return Math.abs(R)>1e-9?1/R:0;
    }
    if(attr==="a4")return Number(comp.asphere?.[0]||0);
    if(attr==="a6")return Number(comp.asphere?.[1]||0);
    return Number(comp.conic||0);
  }
  function writeSurfVar(comp,attr,val) {
    if(attr==="curv") {
      comp.R=Math.abs(val)>1e-8?Number((1/val).toFixed(8)):0;
      delete comp.r;
    } else if(attr==="a4" || attr==="a6") {
      const idx=attr==="a4"?0:1;
      const arr=Array.isArray(comp.asphere)?comp.asphere.slice():[];
      while(arr.length<=idx)arr.push(0);
      arr[idx]=Number(val.toPrecision(10));
      comp.asphere=arr;
      comp.surfType="EVENASPH";
    } else {
      comp.conic=Number(val.toFixed(8));
    }
  }

  function solveLinear(A,b) {
    const n=b.length;
    const M=A.map((row,i)=>[...row,b[i]]);
    for(let col=0;col<n;col++) {
      let piv=col;
      for(let r=col+1;r<n;r++)if(Math.abs(M[r][col])>Math.abs(M[piv][col]))piv=r;
      if(Math.abs(M[piv][col])<1e-18)return null;
      if(piv!==col){const t=M[col];M[col]=M[piv];M[piv]=t;}
      const d=M[col][col];
      for(let j=col;j<=n;j++)M[col][j]/=d;
      for(let r=0;r<n;r++) {
        if(r===col)continue;
        const f=M[r][col];
        if(!f)continue;
        for(let j=col;j<=n;j++)M[r][j]-=f*M[col][j];
      }
    }
    return M.map(row=>row[n]);
  }

  // Yield regularly so a lengthy multi-DOF search can be cancelled from the dialog.
  function* search(ctx,cfg) {
    const before=current(ctx,cfg);
    const gapVars=cfg.gaps.flatMap((g,i)=>g.enabled?[i]:[]);
    const surfList=Array.isArray(cfg.vars)?cfg.vars:[];
    const surfVars=cfg.mode==="quick"?surfList.flatMap((v,i)=>v.enabled?[i]:[]):[];
    if(!gapVars.length && !surfVars.length)throw Error("请至少勾选一个优化变量");
    const out=configure(ctx.design,cfg);
    const startD=cfg.gaps.map((_,i)=>Number(out.components[i].d??0));
    const startV=surfList.map(v=>readSurfVar(out.components[v.ci],v.attr));
    const inside=(d,i)=>d>=cfg.gaps[i].min && d<=cfg.gaps[i].max;
    let count=0,rejected=0,best=null;

    const trial=(ds,vs,point=null)=>{
      count++;
      for(const i of gapVars)out.components[i].d=ds[i];
      for(const j of surfVars)writeSurfVar(out.components[surfList[j].ci],surfList[j].attr,vs[j]);
      try {
        const a=D.analyze(out);
        if(blocked(a)){rejected++;return null;}
        return {...evaluate(cfg.rows,a,point),ds,vs,point};
      } catch {rejected++;return null;}
    };

    if(cfg.mode==="vector") {
      const i=ctx.scan.ci;
      const distance=p=>Math.abs(p.d-startD[i]);
      for(const p of [...ctx.scan.rows].sort((a,b)=>distance(a)-distance(b))) {
        if(!inside(p.d,i))continue;
        const ds=startD.slice(); ds[i]=p.d;
        const candidate=trial(ds,startV,p);
        if(candidate && better(candidate,best))best=candidate;
      }
      if(!count)throw Error("范围内没有已计算的焦面，请放宽间距上下限");
    } else {
      // Unified active-DOF list: air/glass gaps + surface curvatures, conics & A4/A6.
      const active=[
        ...gapVars.slice().reverse().map(i=>({kind:"gap",idx:i,min:cfg.gaps[i].min,max:cfg.gaps[i].max,tol:1e-6})),
        ...surfVars.map(j=>({kind:"surf",idx:j,min:surfList[j].min,max:surfList[j].max,
          tol:surfList[j].attr==="a6"?1e-12:surfList[j].attr==="a4"?1e-9:surfList[j].attr==="curv"?1e-8:1e-6}))
      ];
      const clampVal=(x,min,max)=>Math.min(max,Math.max(min,x));
      let ds=startD.map((d,i)=>cfg.gaps[i].enabled?clampVal(d,cfg.gaps[i].min,cfg.gaps[i].max):d);
      let vs=startV.map((v,j)=>surfList[j].enabled?clampVal(v,surfList[j].min,surfList[j].max):v);
      best=trial(ds.slice(),vs.slice());
      const getVal=(a,dArr,vArr)=>a.kind==="gap"?dArr[a.idx]:vArr[a.idx];
      const setVal=(a,dArr,vArr,val)=>{if(a.kind==="gap")dArr[a.idx]=val;else vArr[a.idx]=val;};
      const solver=cfg.solver==="pattern"?"pattern":"dls";

      if(solver==="dls" && best) {
        // Hybrid Bounded DLS (Levenberg-Marquardt + BFGS quasi-Newton curvature) in normalized [0, 1]^p space.
        // Combining J^T J with BFGS Hessian handles both overdetermined signed residuals and coupled scalar-RMS valleys.
        const p=active.length;
        const spans=active.map(a=>Math.max(1e-18,a.max-a.min));
        const resVec=ev=>ev.items.map((it,i)=>{
          const r=cfg.rows[i];
          const w=Math.sqrt(Math.max(0,r.weight))+(r.hard&&it.failed?1e3:0);
          return w*it.error;
        });
        const objVal=rv=>0.5*rv.reduce((s,v)=>s+v*v,0);
        let u=active.map((a,k)=>(getVal(a,ds,vs)-a.min)/spans[k]);
        let r0=resVec(best);
        let f0=objVal(r0);
        let lambda=1e-2;
        // Maintain inverse Hessian approximation H (initialized to identity) for BFGS steps.
        let H=Array.from({length:p},(_,i)=>Array.from({length:p},(__,j)=>i===j?1:0));
        let prevGrad=null;

        const evalU=uVec=>{
          const nD=ds.slice(), nV=vs.slice();
          for(let k=0;k<p;k++) {
            const raw=active[k].min+clampVal(uVec[k],0,1)*spans[k];
            const val=active[k].kind==="gap"?Number(raw.toFixed(9)):Number(raw.toPrecision(10));
            setVal(active[k],nD,nV,clampVal(val,active[k].min,active[k].max));
          }
          return {cand:trial(nD,nV),nD,nV};
        };

        for(let iter=0;iter<45;iter++) {
          const m=r0.length;
          const J=Array.from({length:m},()=>new Float64Array(p));
          const grad=new Float64Array(p);
          let validJac=false;
          for(let k=0;k<p;k++) {
            const du=Math.max(2e-5,Math.min(2e-3,active[k].tol/spans[k]*40));
            const uPlus=u.slice(), uMinus=u.slice();
            uPlus[k]=clampVal(u[k]+du,0,1);
            uMinus[k]=clampVal(u[k]-du,0,1);
            const h=uPlus[k]-uMinus[k];
            if(Math.abs(h)<1e-12)continue;
            const eP=uPlus[k]!==u[k]?evalU(uPlus).cand:best;
            const eM=uMinus[k]!==u[k]?evalU(uMinus).cand:best;
            if(count%12===0)yield count;
            if(eP && eM) {
              const rP=resVec(eP), rM=resVec(eM);
              for(let i=0;i<m;i++)J[i][k]=(rP[i]-rM[i])/h;
              grad[k]=(objVal(rP)-objVal(rM))/h;
              validJac=true;
            } else if(eP && uPlus[k]!==u[k]) {
              const rP=resVec(eP);
              for(let i=0;i<m;i++)J[i][k]=(rP[i]-r0[i])/(uPlus[k]-u[k]);
              grad[k]=(objVal(rP)-f0)/(uPlus[k]-u[k]);
              validJac=true;
            } else if(eM && uMinus[k]!==u[k]) {
              const rM=resVec(eM);
              for(let i=0;i<m;i++)J[i][k]=(r0[i]-rM[i])/(u[k]-uMinus[k]);
              grad[k]=(f0-objVal(rM))/(u[k]-uMinus[k]);
              validJac=true;
            }
          }
          if(!validJac)break;
          // Standard BFGS inverse Hessian update from previous accepted step.
          if(prevGrad) {
            const sVec=u.map((uk,k)=>uk-prevGrad.uOld[k]);
            const yVec=Array.from(grad,(gk,k)=>gk-prevGrad.grad[k]);
            let sy=0;
            for(let k=0;k<p;k++)sy+=sVec[k]*yVec[k];
            if(sy>1e-14) {
              const rho=1/sy;
              const Hy=new Array(p).fill(0);
              for(let i=0;i<p;i++)for(let j=0;j<p;j++)Hy[i]+=H[i][j]*yVec[j];
              let yHy=0;
              for(let i=0;i<p;i++)yHy+=yVec[i]*Hy[i];
              const coef=rho*(1+rho*yHy);
              for(let i=0;i<p;i++) {
                for(let j=0;j<p;j++) {
                  H[i][j]+=coef*sVec[i]*sVec[j]-rho*(Hy[i]*sVec[j]+sVec[i]*Hy[j]);
                }
              }
            }
          }
          // Projected gradient norm check
          let gNorm=0;
          for(let k=0;k<p;k++) {
            if((u[k]<=0 && grad[k]>0) || (u[k]>=1 && grad[k]<0))continue;
            gNorm+=grad[k]*grad[k];
          }
          if(Math.sqrt(gNorm)<1e-12)break;

          // Build candidate directions: 1) BFGS quasi-Newton direction, 2) LM damped Gauss-Newton direction.
          const dirs=[];
          const dBfgs=new Array(p).fill(0);
          let dirDot=0;
          for(let i=0;i<p;i++) {
            let s=0;
            for(let j=0;j<p;j++)s-=H[i][j]*grad[j];
            dBfgs[i]=s;
            dirDot+=s*grad[i];
          }
          if(dirDot<0) {
            const maxStep=Math.max(...dBfgs.map(Math.abs));
            const cap=maxStep>0.5?0.5/maxStep:1;
            dirs.push(dBfgs.map(v=>v*cap));
          }
          const jtj=Array.from({length:p},()=>new Array(p).fill(0));
          const jtr=new Array(p).fill(0);
          for(let k=0;k<p;k++) {
            jtr[k]=-grad[k];
            for(let l=k;l<p;l++) {
              let s=0;
              for(let i=0;i<m;i++)s+=J[i][k]*J[i][l];
              jtj[k][l]=jtj[l][k]=s;
            }
          }
          const lmA=jtj.map((row,k)=>row.map((v,l)=>k===l?v+lambda*(v+1e-4):v));
          const dLm=solveLinear(lmA,jtr);
          if(dLm) {
            const maxStep=Math.max(...dLm.map(Math.abs));
            const cap=maxStep>0.5?0.5/maxStep:1;
            dirs.push(dLm.map(v=>v*cap));
          }
          // Steepest descent fallback scaled to unit cube
          const gn=Math.sqrt(gNorm);
          if(gn>0)dirs.push(Array.from(grad,g=>-0.08*g/gn));

          let accepted=false;
          const uOld=u.slice();
          for(const dir of dirs) {
            for(const alpha of [1, 0.5, 0.25, 0.1, 0.03, 0.008]) {
              const uTry=u.map((uk,k)=>clampVal(uk+alpha*dir[k],0,1));
              const maxMove=Math.max(...uTry.map((uk,k)=>Math.abs(uk-u[k])*spans[k]/Math.max(active[k].tol,1e-15)));
              if(maxMove<0.25)continue;
              const {cand,nD,nV}=evalU(uTry);
              if(count%12===0)yield count;
              if(cand && better(cand,best)) {
                best=cand; ds=nD; vs=nV;
                u=active.map((a,k)=>(getVal(a,ds,vs)-a.min)/spans[k]);
                r0=resVec(best);
                f0=objVal(r0);
                lambda=Math.max(1e-7,lambda/2.5);
                accepted=true;
                break;
              }
            }
            if(accepted)break;
          }
          if(!accepted) {
            lambda=Math.min(1e8,lambda*5);
            if(lambda>=1e7)break;
            continue;
          }
          prevGrad={uOld,grad:Array.from(grad)};
        }
      }

      // Pattern search (primary when solver==="pattern", or brief local polish after DLS).
      const steps=active.map(a=>(a.max-a.min)/(solver==="dls"?32:4));
      const maxRounds=solver==="dls"?10:42;
      for(let round=0;round<maxRounds;round++) {
        const baseD=ds.slice(), baseV=vs.slice();
        let movedAny=false;
        for(let k=0;k<active.length;k++) {
          const a=active[k];
          const center=getVal(a,ds,vs);
          let moved=false;
          for(const dir of [-1,1]) {
            const raw=center+dir*steps[k];
            const val=clampVal(a.kind==="gap"?Number(raw.toFixed(9)):Number(raw.toPrecision(10)),a.min,a.max);
            if(val===center)continue;
            const nD=ds.slice(), nV=vs.slice();
            setVal(a,nD,nV,val);
            const candidate=trial(nD,nV);
            if(candidate && better(candidate,best)){best=candidate;ds=nD;vs=nV;moved=true;movedAny=true;}
            if(count%16===0)yield count;
          }
          if(!moved)steps[k]*=.5;
        }
        // Hooke-Jeeves pattern move accelerates coupled (R, d, k) valleys.
        if(movedAny && active.length>1) {
          const pD=ds.slice(), pV=vs.slice();
          let diff=false;
          for(const a of active) {
            const cur=getVal(a,ds,vs), prev=getVal(a,baseD,baseV);
            const raw=cur+(cur-prev);
            const proj=clampVal(a.kind==="gap"?Number(raw.toFixed(9)):Number(raw.toPrecision(10)),a.min,a.max);
            if(proj!==cur)diff=true;
            setVal(a,pD,pV,proj);
          }
          if(diff) {
            const candidate=trial(pD,pV);
            if(candidate && better(candidate,best)){best=candidate;ds=pD;vs=pV;}
            if(count%16===0)yield count;
          }
        }
        if(active.every((a,k)=>steps[k]<a.tol))break;
      }
    }
    if(!best)throw Error("没有可用候选，检查遮挡、视场和变量范围");
    for(const i of gapVars)out.components[i].d=best.ds[i];
    for(const j of surfVars)writeSurfVar(out.components[surfList[j].ci],surfList[j].attr,best.vs[j]);
    const changed=gapVars.some(i=>best.ds[i]!==startD[i]) || surfVars.some(j=>best.vs[j]!==startV[j]);
    const atLimit=gapVars.filter(i=>best.ds[i]===cfg.gaps[i].min||best.ds[i]===cfg.gaps[i].max);
    const atVarLimit=surfVars.filter(j=>best.vs[j]===surfList[j].min||best.vs[j]===surfList[j].max);
    return {design:out,analysis:D.analyze(out),before,after:best,changed,count,rejected,
      applicable:changed && best.feasible,atLimit,atVarLimit};
  }
  return {context,catalog,operand,defaults,preset,validate,current,configure,restore,search,localVariables,localPreview};
})();
if(typeof module!=="undefined")module.exports=OpticsMerit;
