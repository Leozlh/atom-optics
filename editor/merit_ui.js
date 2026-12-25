"use strict";

// All edits are private to this dialog until Save Settings or Apply.
function openMeritEditor(design,analysis,report,commit,hooks=null) {
  const M=OpticsMerit, ctx=M.context(design,analysis,report);
  const $=id=>document.getElementById(id), dialog=$("mDialog");
  const text=(id,s)=>{$(id).textContent=s;};
  const fmt=v=>Number.isFinite(v)?Number(v.toPrecision(7)).toString():"—";
  const note=s=>{text("mNote",s);$("mNote").hidden=!s;};
  let cfg,pending=null,candidateAnalysis=null,job=null,warning="";
  try {cfg=M.restore(ctx);}
  catch(e) {cfg=M.defaults(ctx);warning="原设置不再适用，已载入默认值。"+e.message;}
  const drafts=new Map();
  const table=$("mRows"), gaps=$("mGaps"), surfVarsEl=$("mSurfVars");
  const mode=$("mMode"), presetSel=$("mPreset"), solverSel=$("mSolver");
  const colorWord=n=>n===1?"单色":n===2?"双色":n===3?"三色":n+" 色";
  const waveText=w=>String(Number(Number(w).toFixed(4)));
  const polText=p=>p==="unpolarized"?"非偏振":p+" 偏振";
  const gridText=m=>m.gridShape && m.gridShape[0]*m.gridShape[1]===m.nSites ?
    m.gridShape[0]+"×"+m.gridShape[1]+" 阵列" : m.nSites+" 位点";
  mode.options[0].disabled=!ctx.scan;
  mode.options[0].textContent=ctx.scan ?
    colorWord(ctx.scan.meta.wavesNm.length)+(ctx.scan.meta.psfMode==="scalar"?"标量":"矢量")+" · "+gridText(ctx.scan.meta) :
    "Optiland 阵列扫描 · 需先导入报告";
  mode.value=cfg.mode;

  function cell(tr,label="",css="") {
    const td=tr.insertCell();
    td.className=css;
    td.textContent=label;
    return td;
  }
  function editor(tr,label,tag) {
    const el=document.createElement(tag);
    el.setAttribute("aria-label",label);
    cell(tr).append(el);
    return el;
  }
  function choice(tr,label,items,value,change) {
    const el=editor(tr,label,"select");
    for(const [k,v] of items)el.add(new Option(v,k));
    el.value=value;
    el.onchange=()=>change(el.value);
    return el;
  }
  function number(tr,label,record,key,allowNeg=false) {
    const el=editor(tr,label,"input");
    el.type="number";el.step="any";
    if(key!=="target" && !allowNeg)el.min=0;
    if(Number.isFinite(record[key]))el.value=record[key];
    el.oninput=()=>{record[key]=el.valueAsNumber;update();};
    return el;
  }
  function check(tr,label,checked,change) {
    const el=editor(tr,label,"input");
    el.type="checkbox";el.checked=checked;
    el.onchange=()=>change(el.checked);
    return el;
  }
  function curSurfVal(v) {
    const comp=design.components[v.ci];
    if(v.attr==="curv") {
      const R=Number(comp?.R||0);
      return Math.abs(R)>1e-9?1/R:0;
    }
    if(v.attr==="a4")return Number(comp?.asphere?.[0]||0);
    if(v.attr==="a6")return Number(comp?.asphere?.[1]||0);
    return Number(comp?.conic||0);
  }
  function fmtSurfVal(v,val) {
    if(!Number.isFinite(val))return "—";
    if(v.attr==="curv") {
      const rTxt=Math.abs(val)>1e-8?Number((1/val).toFixed(3))+" mm":"∞";
      return Number(val.toFixed(6))+" (R="+rTxt+")";
    }
    if(v.attr==="a4" || v.attr==="a6")return val===0?"0":val.toExponential(3);
    return Number(val.toFixed(5)).toString();
  }
  function surfAttrLabel(attr) {
    return attr==="curv"?" 曲率 c=1/R":attr==="conic"?" 圆锥 k":attr==="a4"?" 非球面 A4":" 非球面 A6";
  }
  function draw() {
    const vector=cfg.mode==="vector";
    const types=M.catalog(ctx,cfg.mode);
    const meta=ctx.scan?.meta;
    const wList=analysis.wavelengths?.list||[{nm:design.wave}];
    const apTxt=analysis.aperture?`EPD ${analysis.aperture.epdMm.toFixed(2)} mm`:"";
    if($("mPresetWrap"))$("mPresetWrap").hidden=vector;
    if($("mSolverWrap"))$("mSolverWrap").hidden=vector;
    if(solverSel)solverSel.value=cfg.solver==="pattern"?"pattern":"dls";
    if(presetSel)presetSel.value="";
    text("mModel",vector?ctx.scan.rows.length+" 个候选焦面 · "+meta.wavesNm.map(waveText).join(" / ")+" nm · "+polText(meta.polarization)+" · "+meta.species:
      wList.map(w=>waveText(w.nm)).join("/")+" nm · "+ctx.fields.length+" 视场"+(apTxt?" · "+apTxt:""));
    text("mVariableInfo",vector?"仅搜索已计算的像距，锁定其余元件。":"勾选可变后间距；下限与上限为绝对距离 (mm)。");
    table.replaceChildren();
    cfg.rows.forEach((r,i)=>{
      const tr=table.insertRow(), name="第 "+(i+1)+" 行";
      cell(tr,i+1);
      choice(tr,name+"评价项",Object.entries(types).map(([k,v])=>[k,v.name]),r.key,k=>{
        cfg.rows[i]=M.operand(ctx,cfg.mode,k);
        draw();
      });
      if(types[r.key].field){
        const labels=ctx.fieldLabels||ctx.fields.map(f=>f+"°");
        choice(tr,name+"视场",[["worst","最差"],...ctx.fields.map((f,j)=>[String(f),(j+1)+" · "+labels[j]])],
          String(r.field),v=>{
            const idx=ctx.fields.findIndex(f=>String(f)===v);
            r.field=v==="worst"?v:(idx>=0?ctx.fields[idx]:Number(v));
            update();
          });
      } else cell(tr,vector?"全阵列":"—");
      choice(tr,name+"条件",[["eq","＝"],["ge","≥"],["le","≤"]],r.relation,v=>{
        r.relation=v;if(v==="eq")r.hard=false;draw();
      });
      number(tr,name+"目标",r,"target");
      number(tr,name+"权重",r,"weight");
      check(tr,name+"必须满足",r.hard,v=>{r.hard=v;update();}).disabled=r.relation==="eq";
      cell(tr,"—","m-before");cell(tr,"—","m-after");cell(tr,"—","m-num");
      const del=editor(tr,"删除"+name,"button");
      del.textContent="×";del.disabled=cfg.rows.length===1;
      del.onclick=()=>{cfg.rows.splice(i,1);draw();};
    });
    gaps.replaceChildren();
    cfg.gaps.forEach((g,i)=>{
      if(vector && i!==ctx.scan.ci)return;
      const tr=gaps.insertRow(), name=g.id+" 后间距";
      tr.dataset.index=i;
      check(tr,name+"可变",g.enabled,v=>{
        if(!v && (!Number.isFinite(g.min)||!Number.isFinite(g.max)||g.min<0||g.min>=g.max))
          Object.assign(g,M.defaults(ctx,cfg.mode).gaps[i]);
        g.enabled=v;
        draw();
      });
      cell(tr,g.id);cell(tr,Number(design.components[i].d??0),"m-before");
      number(tr,name+"下限 (mm)",g,"min").disabled=!g.enabled;
      number(tr,name+"上限 (mm)",g,"max").disabled=!g.enabled;
      cell(tr,"—","m-after");cell(tr,"—","m-num");
    });

    const wrap=$("mSurfVarsWrap");
    if(wrap && surfVarsEl) {
      const hasSurf=!vector && Array.isArray(cfg.vars) && cfg.vars.length>0;
      wrap.hidden=!hasSurf;
      surfVarsEl.replaceChildren();
      if(hasSurf) {
        text("mSurfVarInfo","曲率在 c=1/R (mm⁻¹) 空间连续搜索，支持圆锥 k 及偶次非球面 A4/A6 联合优化。");
        cfg.vars.forEach((v,j)=>{
          const tr=surfVarsEl.insertRow();
          const label=v.id+surfAttrLabel(v.attr);
          tr.dataset.vindex=j;
          check(tr,label+"可变",v.enabled,val=>{
            if(!val && (!Number.isFinite(v.min)||!Number.isFinite(v.max)||v.min>=v.max)) {
              const defV=M.defaults(ctx,"quick").vars?.[j];
              if(defV)Object.assign(v,defV);
            }
            v.enabled=val;
            draw();
          });
          cell(tr,label);
          cell(tr,fmtSurfVal(v,curSurfVal(v)),"m-before");
          number(tr,label+"下限",v,"min",true).disabled=!v.enabled;
          number(tr,label+"上限",v,"max",true).disabled=!v.enabled;
          cell(tr,"—","m-after");
          cell(tr,"—","m-num");
        });
      }
    }
    update();
  }

  function display(before,after) {
    text("mBefore",fmt(before?.score));text("mAfter",fmt(after?.score));
    text("mShare",after?"候选贡献 %":"当前贡献 %");
    Array.from(table.rows).forEach((tr,i)=>{
      const a=before?.items[i], b=after?.items[i], c=tr.cells;
      c[7].textContent=fmt(a?.value);c[8].textContent=fmt(b?.value);
      c[7].className="m-before"+(a?.failed?" m-fail":"");
      c[8].className="m-after"+(b?.failed?" m-fail":"");
      const change=b?Math.abs(b.error)-Math.abs(a.error):0;
      if(b && change!==0)c[8].textContent+=(change<0?" ✓":" !");
      if(b && !b.failed && change!==0)c[8].classList.add(change<0?"m-better":"m-worse");
      if(a?.failed)c[7].textContent+=" !";
      if(b?.failed && change<=0)c[8].textContent=fmt(b.value)+" !";
      c[9].textContent=a?(b||a).percent.toFixed(2):"—";
    });
    for(const tr of gaps.rows){
      const i=Number(tr.dataset.index), d=Number(design.components[i].d??0);
      tr.cells[5].textContent=after?after.ds[i]:"—";
      tr.cells[6].textContent=after?Number(((after.ds[i]-d)*1000).toFixed(6)):"—";
    }
    if(surfVarsEl && Array.isArray(cfg.vars)) {
      for(const tr of surfVarsEl.rows) {
        const j=Number(tr.dataset.vindex), v=cfg.vars[j];
        const cur=curSurfVal(v);
        const next=after?.vs?.[j];
        tr.cells[5].textContent=after?fmtSurfVal(v,next):"—";
        if(after && Number.isFinite(next)) {
          if(v.attr==="curv") {
            const rNew=Math.abs(next)>1e-8?Number((1/next).toFixed(4))+" mm":"∞";
            tr.cells[6].textContent=rNew;
          } else if(v.attr==="a4" || v.attr==="a6") {
            const d=next-cur;
            tr.cells[6].textContent=(d>=0?"+":"")+(d===0?"0":d.toExponential(2));
          } else {
            tr.cells[6].textContent=(next-cur>=0?"+":"")+Number((next-cur).toFixed(5));
          }
        } else tr.cells[6].textContent="—";
      }
    }
  }
  function stop() {
    job=null;pending=null;candidateAnalysis=null;
    hooks?.onCloseMtf?.();
    if($("mMtf"))$("mMtf").disabled=true;
    $("mApply").disabled=true;
    $("mApply").classList.remove("main");
    $("mRun").classList.add("main");
    text("mRun","运行预览");
  }
  function update() {
    stop();note("");
    text("mInfo","加权均方根越小越好 · 贡献按误差平方计");
    const gCount=cfg.gaps.filter(g=>g.enabled).length;
    const vCount=cfg.mode==="quick" && Array.isArray(cfg.vars)?cfg.vars.filter(v=>v.enabled).length:0;
    const count=gCount+vCount;
    try {
      const before=M.current(ctx,cfg);
      display(before,null);
      $("mRun").disabled=!count;
      $("mSave").disabled=false;
      const detail=vCount?` (${gCount} 间距 · ${vCount} 面形)`:"";
      text("mStatus",count?count+" 个可变参数"+detail+" · 尚未运行":"请勾选要优化的后间距或面形参数");
      if(!before.feasible)note("当前存在未满足的硬约束，已用 ! 标出。");
    } catch(e) {
      display(null,null);
      $("mRun").disabled=$("mSave").disabled=true;
      text("mStatus","设置无效");note(e.message);
    }
  }

  function finish(result) {
    const {before,after,count,atLimit,atVarLimit=[],rejected}=result;
    stop();
    display(before,after);
    const warnings=[];
    if(!after.feasible)warnings.push("未找到满足全部硬约束的候选。检查标有 ! 的行或扩大变量范围。");
    const limNames=[
      ...atLimit.map(i=>cfg.gaps[i].id),
      ...atVarLimit.map(j=>cfg.vars[j].id+"("+{curv:"R",conic:"k",a4:"A4",a6:"A6"}[cfg.vars[j].attr]+")")
    ];
    if(limNames.length)warnings.push(limNames.join("、")+" 已到变量边界。");
    if(rejected)warnings.push("已排除 "+rejected+" 个遮挡或计算无效的方案。");
    if(after.score>before.score)warnings.push("候选的总评价值升高，请核对取舍。");
    if(after.point) {
      const m=ctx.scan.meta;
      warnings.push(waveText(m.primaryNm)+" nm 最弱位点为"+after.point.weak+
        (m.wavesNm.length>1?"，"+colorWord(m.wavesNm.length)+"表现受限于 "+after.point.limiting+" nm。":"。"));
    }
    if(after.feasible)warnings.push(...result.analysis.warnings.filter(s=>!analysis.warnings.includes(s)));
    note(warnings.join(" "));
    const delta=before.score?100*(before.score-after.score)/before.score:0;
    text("mInfo",(before.score?"评价值"+(delta>=0?"下降 ":"上升 ")+Math.abs(delta).toFixed(2)+"% · ":"")+"✓ 更接近目标　! 请复核");
    text("mStatus",count+" 次评估 · "+(!after.feasible?"未满足约束":!result.changed?"参数未变化":"候选可应用"));
    if(result.analysis && result.changed) {
      candidateAnalysis=result.analysis;
      if($("mMtf"))$("mMtf").disabled=!hooks?.onCompareMtf;
    }
    if(result.applicable) {
      pending=result.design;
      $("mApply").disabled=false;
      $("mApply").classList.add("main");
      $("mRun").classList.remove("main");
    }
  }
  $("mRun").onclick=()=>{
    if(job){update();text("mStatus","已停止，处方未变");return;}
    update();
    if($("mRun").disabled)return;
    const task=job=M.search(ctx,cfg);
    text("mRun","停止");
    function advance(){
      if(job!==task||!dialog.open)return;
      try {
        const state=task.next();
        if(state.done)finish(state.value);
        else {
          text("mStatus","正在计算 · "+state.value+" 次评估");
          requestAnimationFrame(advance);
        }
      } catch(e){update();note(e.message);}
    }
    requestAnimationFrame(advance);
  };
  mode.onchange=()=>{
    drafts.set(cfg.mode,cfg);
    cfg=drafts.get(mode.value)??M.defaults(ctx,mode.value);
    draw();
  };
  if(solverSel) {
    solverSel.onchange=()=>{
      cfg.solver=solverSel.value==="pattern"?"pattern":"dls";
      update();
    };
  }
  if(presetSel) {
    presetSel.onchange=()=>{
      if(!presetSel.value)return;
      const next=M.preset(ctx,presetSel.value);
      // Preserve currently enabled gap/surface variables & custom bounds when switching operands template.
      next.gaps=cfg.gaps;
      if(cfg.vars)next.vars=cfg.vars;
      cfg=next;
      draw();
    };
  }
  $("mReset").onclick=()=>{cfg=M.defaults(ctx,mode.value);draw();};
  $("mAdd").onclick=()=>{
    const keys=Object.keys(M.catalog(ctx,cfg.mode));
    cfg.rows.push(M.operand(ctx,cfg.mode,keys.find(k=>!cfg.rows.some(r=>r.key===k))||keys[0]));
    draw();
    table.rows[table.rows.length-1].querySelector("select").focus();
  };
  function save(applied) {
    try {
      if(applied&&!pending)return;
      M.validate(ctx,cfg);
      commit(applied?pending:M.configure(design,cfg),applied);
      dialog.close();
    } catch(e){note(e.message);}
  }
  if($("mMtf"))$("mMtf").onclick=()=>{
    if(!candidateAnalysis || !hooks?.onCompareMtf)return;
    try { hooks.onCompareMtf(candidateAnalysis,"评价函数"); }
    catch(e){ note("全场 MTF 对比不可用："+e.message); }
  };
  $("mApply").onclick=()=>save(true);
  $("mSave").onclick=()=>save(false);
  $("mCancel").onclick=()=>dialog.close();
  dialog.onclose=stop;
  draw();
  if(warning)note(warning);
  dialog.showModal();
  dialog.querySelector(".m-body").scrollTop=0;
}
