"use strict";
const el=id=>document.getElementById(id);
const fields=["wave","width","dpi","labels","arrows","projection","maps","fan","dim"];
const actions=["svg","png","pdf"];
const storageKey="optics-editor-v1";
let topView=false, current=null, changed=false, channel="", mapIndex=0, fileStem="", selectedNode="", snapDir=">";
let designSnapshot=null, boundDesign=null, designDetail=false, recipe=null, generatedSource=null, importedTargetMask=null;
let cachedAnalysisKey="", cachedAnalysisVal=null;
const undoStack=[];
function pushUndo(){
  const cur=el("source").value;
  if(undoStack.at(-1)!==cur){undoStack.push(cur);if(undoStack.length>40)undoStack.shift()}
  el("undoBtn").disabled=!undoStack.length;
}
function getComposerConfig(){
  const layout=el("compLayout")?.value||"single";
  const panels=Array.from(document.querySelectorAll(".comp-grid input[data-panel]:checked")).map(cb=>cb.dataset.panel);
  const metrics=Boolean(el("compMetrics")?.checked);
  return {layout,panels,metrics};
}
function setComposerConfig(cfg){
  if(!el("compLayout"))return;
  const c=cfg||{layout:"single",panels:[],metrics:false};
  el("compLayout").value=["single","stack","side"].includes(c.layout)?c.layout:"single";
  const set=new Set(c.panels||[]);
  document.querySelectorAll(".comp-grid input[data-panel]").forEach(cb=>{cb.checked=set.has(cb.dataset.panel)});
  if(el("compMetrics"))el("compMetrics").checked=Boolean(c.metrics);
  if(el("composerBox")&&(c.layout!=="single"||set.size||c.metrics))el("composerBox").open=true;
}
function getActiveDesignContext(){
  const ui=window.__opticsDesignUI;
  const live=ui?.getState?.()||null;
  const target=designSnapshot||boundDesign||live?.design||ui?.ensureDesignReady?.()?.design||null;
  if(!target?.components||typeof OpticsDesign==="undefined")return null;
  const key=JSON.stringify(OpticsDesign.snapshotDesign(target));
  if(live?.design&&live?.analysis&&JSON.stringify(OpticsDesign.snapshotDesign(live.design))===key){
    return {design:live.design,analysis:live.analysis,report:live.report||null,source:designSnapshot?"snapshot":boundDesign?"bound":"live"};
  }
  if(cachedAnalysisKey!==key){
    try{cachedAnalysisVal=OpticsDesign.analyze(target);cachedAnalysisKey=key}catch{return null}
  }
  return {design:target,analysis:cachedAnalysisVal,report:null,source:designSnapshot?"snapshot":boundDesign?"bound":"live"};
}
// Recomputing a different grid can change a linked drawing without changing its prescription.
function arrayMapChanged(live){
  const map=current?.maps.find(m=>m.strehl);
  if(!map&&!boundDesign)return false;
  if(!live.report?.array)return Boolean(map&&map.title!=="FieldMap");
  if(!map||map.title==="FieldMap")return true;
  try{
    const next=OpticsDesign.arrayReportToSites(live.report,live.analysis,live.design);
    return map.rows.join("/")!==next.rows.join("/");
  }catch{return true}
}
function updateLinkBar(){
  const bar=el("drawLinkBar"),badge=el("drawLinkBadge"),text=el("drawLinkText");
  const syncBtn=el("drawSyncDesign"),editBtn=el("drawEditInDesign"),toBtn=el("drawToDesign");
  if(!bar)return;
  const live=window.__opticsDesignUI?.getState?.();
  const linked=designSnapshot||boundDesign;
  const liveSnap=live?.design&&typeof OpticsDesign!=="undefined"?JSON.stringify(OpticsDesign.snapshotDesign(live.design)):null;
  const linkedSnap=linked&&typeof OpticsDesign!=="undefined"?JSON.stringify(OpticsDesign.snapshotDesign(linked)):null;
  const isStale=Boolean(linkedSnap&&liveSnap&&(linkedSnap!==liveSnap||arrayMapChanged(live)));
  bar.classList.toggle("stale",isStale);
  if(designSnapshot){
    badge.textContent=isStale?"设计已更新":"来自光路设计";
    const wave=designSnapshot.wave?` · ${designSnapshot.wave} nm`:"";
    text.textContent=isStale
      ?`「${designSnapshot.name||"未命名设计"}」的处方或阵列已更新，可一键同步刷新论文图`
      :`${designSnapshot.name||"未命名设计"}${wave} · 与设计台参数已同步`;
    syncBtn.hidden=!isStale;
    syncBtn.classList.toggle("sync-hot",isStale);
    editBtn.hidden=false;
    toBtn.hidden=true;
  }else if(boundDesign){
    badge.textContent=isStale?"绑定设计已更新":"已绑定光路设计";
    text.textContent=isStale
      ?`冷原子总图绑定的「${boundDesign.name||"设计"}」已有修改，点击同步即可更新标注和阵列`
      :`冷原子总图已注入「${boundDesign.name||"设计"}」的真实物镜与束腰参数`;
    syncBtn.hidden=!isStale;
    syncBtn.classList.toggle("sync-hot",isStale);
    editBtn.hidden=false;
    toBtn.hidden=false;
  }else{
    badge.textContent="独立光路";
    text.textContent=live?.design
      ?`可点击右侧将当前通道送入「光路设计」校核，或在左侧拼入「${live.design.name}」的仿真子图`
      :"可点击右侧按钮将当前通道送入「光路设计」做定量光线追迹";
    syncBtn.hidden=true;
    syncBtn.classList.remove("sync-hot");
    editBtn.hidden=true;
    toBtn.hidden=false;
  }
}
const settings=()=>{
  const comp=getComposerConfig();
  const hasComp=comp.layout!=="single"||comp.metrics||comp.panels.length>0;
  return {...(designSnapshot?{detail:designDetail}:{}),...(hasComp?{composer:comp}:{}),wave:+el("wave").value,width:+el("width").value,dpi:+el("dpi").value,
    labels:el("labels").checked,arrows:el("arrows").checked,projection:el("projection").checked,top:topView,maps:el("maps").checked,fan:el("fan").checked,dim:el("dim").checked,channel};
};
const project=()=>({...(recipe?{recipe}:{}),...(designSnapshot?{design:designSnapshot}:{}),...(boundDesign?{boundDesign}:{}),fileStem,source:el("source").value,preset:el("preset").value,options:settings()});
function notice(message,kind=""){el("status").textContent=message;el("status").className=kind}
function renderControls(){
  const {maps,channels,showRoles}=current;
  el("channels").replaceChildren();
  if(showRoles){
    for(const item of [{id:"",zh:"全部光路"},...channels]){
      const button=document.createElement("button");
      button.setAttribute("aria-pressed",String(channel===item.id));
      if(item.color){
        const dot=document.createElement("i");
        dot.style.backgroundColor=item.color;
        button.append(dot);
      }
      button.append(item.zh);
      button.onclick=()=>{channel=item.id;preview()};
      el("channels").append(button);
    }
  }
  el("mapToggle").hidden=!maps.length;
  el("fanToggle").hidden=!current.hasFan;
  el("dimToggle").hidden=!channel;
  el("foot").textContent=showRoles
    ?"颜色标记用途，共轴光束分色显示。腔内圆点示意阵列截面，位点图为独立排布示意。"
    :"间距和束宽使用相对单位。光束颜色、焦点和强度仅作示意，红外光使用伪色。";
  el("arrayEditor").hidden=!maps.length;
  if(!maps.length)return;
  if(mapIndex>=maps.length)mapIndex=0;
  el("mapPick").replaceChildren(...maps.map((m,i)=>new Option(m.title,String(i))));
  el("mapPick").value=String(mapIndex);
  renderMap();
}
function renderMap(){
  if(!current)return;
  const m=current.maps[mapIndex],grid=el("grid");
  if(!m)return;
  const names=m.strehl?{".":"Strehl < 0.65","o":"Strehl ≥ 0.80","*":"0.65 ≤ Strehl < 0.80","-":"无阱"}
    :{".":"空位","o":"原子","*":"选中","-":"无阱"};
  el("mapStats").textContent=m.rows.length+" 行 × "+m.rows[0].length+" 列    "+
    (m.strehl?"Strehl ≥ 0.80 达标 "+m.passed+"/"+m.sites:"占据 "+m.occupied+"/"+m.sites+"    选中 "+m.selected);
  el("mapHint").textContent=m.strehl?"模拟值只读。实心 S ≥ 0.80，橙圈 0.65 ≤ S < 0.80，空心 S < 0.65。":"点击位点，在空位、原子、选中和无阱之间切换。";
  if(el("mapFidelity")){
    const st=m.strehl?null:Optics.atoms.occupancyStats(current.maps,importedTargetMask);
    el("mapFidelity").textContent=st?st.summary:"";
  }
  grid.replaceChildren();
  grid.style.gridTemplateColumns="repeat("+m.rows[0].length+",23px)";
  m.rows.forEach((row,r)=>[...row].forEach((kind,c)=>{
    const cell=document.createElement("button");
    cell.dataset.kind=kind;
    cell.setAttribute("aria-label","第 "+(r+1)+" 行第 "+(c+1)+" 列，"+names[kind]);
    cell.disabled=Boolean(m.strehl);
    cell.onclick=()=>{
      const area=el("source"),scroll=area.scrollTop;
      area.value=Optics.atoms.cycleSite(area.value,m,r,c);
      area.scrollTop=scroll;
      changed=true;preview();
      grid.children[r*row.length+c]?.focus({preventScroll:true});
    };
    grid.append(cell);
  }));
}
el("mapPick").onchange=()=>{mapIndex=Number(el("mapPick").value);renderMap()};
if(el("importSites")&&el("sitesFile")){
  el("importSites").onclick=()=>el("sitesFile").click();
  el("sitesFile").onchange=async()=>{
    const f=el("sitesFile").files[0];
    el("sitesFile").value="";
    if(!f)return;
    try{
      const txt=await f.text();
      const thrRaw=el("siteThreshold")?.value?.trim();
      const selected=current?.maps?.[mapIndex];
      const title=(!selected?.strehl&&selected?.title)||f.name.replace(/\.[^.]+$/,"")||"Loaded";
      const parsed=Optics.atoms.parseOccupancyMatrix(txt,{title,threshold:thrRaw!==""&&thrRaw!=null?Number(thrRaw):null});
      pushUndo();
      importedTargetMask=parsed.targetMask||null;
      el("source").value=Optics.atoms.applyImportedMaps(el("source").value,parsed.maps);
      mapIndex=0;
      changed=true;
      preview();
      const st=current?.maps?.length?Optics.atoms.occupancyStats(current.maps,importedTargetMask):null;
      const binHint=parsed.binarized&&parsed.thresholdUsed!=null?`（二值化阈值 ${Number(parsed.thresholdUsed.toPrecision(5))}）`:"";
      notice(`已导入 ${parsed.maps.length} 幅实验位点矩阵${binHint}${st?" · "+st.summary:""}`);
    }catch(err){
      notice("导入实验矩阵失败："+err.message,"error");
    }
  };
}
function preview(){
  el("top").classList.toggle("active",topView);
  el("oblique").classList.toggle("active",!topView);
  el("projection").disabled=topView;
  try{
    const opts=settings();
    if(!opts.wave)throw Error("请输入波长");
    const baseScene=Optics.render(el("source").value,opts);
    let finalScene=baseScene;
    const comp=getComposerConfig();
    const wantPanels=comp.layout!=="single"&&comp.panels.length>0;
    const wantCompose=(wantPanels||comp.metrics)&&typeof FigureComposer!=="undefined";
    if(wantCompose){
      const ctx=getActiveDesignContext();
      if(ctx){
        const panels=wantPanels?FigureComposer.buildDesignPanels(ctx.design,ctx.analysis,comp.panels):[];
        const metrics=comp.metrics&&typeof OpticsDesign?.designSummaryMetrics==="function"
          ?OpticsDesign.designSummaryMetrics(ctx.design,ctx.analysis):[];
        const composed=FigureComposer.compose({
          mainSvg:baseScene.svg,
          mainWidth:baseScene.width,
          mainHeight:baseScene.height,
          panels,
          layout:wantPanels?comp.layout:"single",
          widthMm:opts.width,
          metrics,
          mainTitle:designSnapshot?.name||fileStem||el("preset").value||"Optical schematic",
        });
        finalScene={...baseScene,svg:composed.svg,width:composed.width,height:composed.height,panelCount:composed.panelCount};
        if(el("compNote")){
          el("compNote").textContent=`已合成 ${composed.panelCount} 面板 · 来源「${ctx.design.name}」· ${composed.width.toFixed(0)} × ${composed.height.toFixed(1)} mm`;
        }
      }else if(el("compNote")){
        el("compNote").textContent="请先进入「光路设计」载入处方，即可实时拼入仿真子图。";
      }
    }else if(el("compNote")){
      el("compNote").textContent="勾选子图即可把「光路设计」中的实时仿真性能图拼入当前论文画布，按期刊栏宽无损导出 SVG / PNG / PDF。";
    }
    current=finalScene;
    const {svg,count,segments,width,height,warnings}=current;
    el("sheet").innerHTML=svg;
    syncBuilder();
    renderControls();
    updateLinkBar();
    el("sheet").classList.remove("stale");
    const panelBadge=current.panelCount>1?`  ·  ${current.panelCount} 面板`:"";
    el("stats").textContent=count+" 个元件  ·  "+segments+" 段光束"+panelBadge+"  ·  "+width+" × "+height.toFixed(1)+" mm";
    el("pageSize").textContent="@page { size: "+width+"mm "+height+"mm; margin: 0; }";
    actions.forEach(id=>el(id).disabled=false);
    const [w,h]=[width,height].map(v=>Math.round(v*opts.dpi/25.4));
    notice(warnings.length?warnings.join(" · "):"光路已连接  ·  PNG "+w+" × "+h+" px",warnings.length?"warn":"");
    try{localStorage.setItem(storageKey,JSON.stringify(project()))}catch{}
  }catch(error){
    current=null;
    el("arrayEditor").hidden=true;
    el("channels").replaceChildren();
    if(channel){channel="";preview();return}
    actions.forEach(id=>el(id).disabled=true);
    el("stats").textContent="修正后将自动更新";
    el("sheet").classList.add("stale");
    notice(error.message,"error");
  }
}
function apply(state){
  if(!state||typeof state.source!=="string") throw Error("文件中没有光路描述");
  const opts={...state.options};
  for(const [key,min,max] of [["width",50,400],["dpi",72,1200]]){
    if(!Object.hasOwn(opts,key))continue;
    const value=Number(opts[key]);
    if(!(value>=min&&value<=max)||(key==="dpi"&&!Number.isInteger(value)))
      throw Error(key==="width"?"纸宽须在 50 至 400 mm 之间":"DPI 须为 72 至 1200 之间的整数");
    opts[key]=value;
  }
  const nextRecipe=state.recipe?AtomModules.normalize(state.recipe):null;
  if(nextRecipe&&state.design)throw Error("绘图来源冲突，请只保留一种来源");
  undoStack.length=0;
  generatedSource=null;
  recipe=nextRecipe;
  designSnapshot=state.design?.components ? state.design : null;
  boundDesign=state.boundDesign?.components ? state.boundDesign : null;
  designDetail=opts.detail===true;
  setComposerConfig(opts.composer||null);
  customDrawing.textContent=recipe?"组合 · "+(state.fileStem||"自定义光路"):designSnapshot?"设计图 · "+(state.fileStem || "自定义光路"):"自定义光路";
  el("reset").textContent=recipe?"恢复组合":designSnapshot?"从设计恢复":"恢复模板";
  fileStem=typeof state.fileStem==="string"?state.fileStem:"";
  if(!recipe && !designSnapshot && Object.hasOwn(Optics.examples,state.preset))el("preset").value=state.preset;
  else if(designSnapshot||recipe)el("preset").value="";
  else if(!el("preset").value)el("preset").value=Object.keys(Optics.examples)[0];
  el("source").value=state.source;
  for(const name of fields){
    if(!Object.hasOwn(opts,name))continue;
    const field=el(name);
    if(field.type==="checkbox")field.checked=Boolean(opts[name]);
    else{
      const value=String(opts[name]);
      if(field.options&&!Array.from(field.options).some(o=>o.value===value))
        field.add(new Option(value+(name==="width"?" mm":""),value));
      field.value=value;
    }
  }
  topView=Boolean(opts.top);
  channel=String(opts.channel||"");mapIndex=0;
  el("dim").checked=opts.dim===true;
  el("maps").checked=opts.maps!==false;
  el("fan").checked=opts.fan!==false;
  selectedNode="";
  changed=state.source!==Optics.examples[el("preset").value]?.[1];
  preview();
}
function parsedNodes(){
  try{return Optics.parse(el("source").value).nodes}catch{return []}
}
function syncBuilder(){
  const nodes=parsedNodes(), ids=nodes.map(n=>n.id);
  if(!selectedNode||!ids.includes(selectedNode))selectedNode=ids.at(-1)||"";
  el("snapAnchor").textContent=selectedNode?"起点："+selectedNode:"起点：—";
  el("undoBtn").disabled=!undoStack.length;
  el("sheet").querySelectorAll(".optic-node").forEach(g=>{
    g.classList.toggle("selected-node",g.dataset.node===selectedNode);
  });
  const active=nodes.find(n=>n.id===selectedNode);
  el("nodeBar").hidden=!active;
  if(active){
    const custom=el("source").value.split(/\r?\n/).find(l=>new RegExp("^\\s*"+selectedNode.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\s*=").test(l));
    el("nodeLabel").value=custom?custom.slice(custom.indexOf("=")+1).trim():active.text.join(" / ");
  }
}
function nextNodeId(type,used){
  const bare=["Atoms","AODX","AODY","SLM","OL","DM","PBS","BS","sCMOS","TL","WDM","FA","Filter","EOM","Dump"];
  if(bare.includes(type)&&!used.has(type))return type;
  let n=bare.includes(type)?2:1;
  while(used.has(type+n))n++;
  return type+n;
}
function snapChain(types){
  const src=el("source").value;
  let graph;
  try{graph=Optics.parse(src)}catch{notice("请先修正当前光路语法再拼接","error");return}
  const used=new Set(graph.nodes.map(n=>n.id));
  const anchor=used.has(selectedNode)?selectedNode:graph.nodes.at(-1)?.id;
  if(!anchor)return;
  const dist=Number(el("snapDist").value)||3;
  const chan=el("snapChan").value;
  const newIds=[];
  for(const t of types){
    const id=nextNodeId(t,used);
    used.add(id);
    newIds.push(id);
  }
  const lines=src.split(/\r?\n/);
  const isPath=l=>{const s=l.split("#")[0].trim();return s&&!/^(@sites|\[)/i.test(s)&&!s.includes("=")&&!s.includes("~")};
  let lastPath=-1, tailMatch=-1;
  lines.forEach((l,idx)=>{
    if(!isPath(l))return;
    lastPath=idx;
    const body=l.split("#")[0].trim();
    const endTok=body.split(/\s+/).at(-1)?.split("@")[0];
    if(endTok===anchor){
      if(chan==="auto"){tailMatch=idx}
      else{
        const m=/^(\d+(?:\.\d+)?(?:\s+[A-Za-z]+)?)\s*[:：]/.exec(body);
        if(m&&m[1].toLowerCase().replace(/\s+/g," ")===chan.toLowerCase())tailMatch=idx;
      }
    }
  });
  const tryBuild=step=>{
    const hop=snapDir+(step===3?"":String(step));
    const seg=newIds.map(id=>hop+" "+id).join(" ");
    const next=lines.slice();
    if(tailMatch>=0){
      const raw=next[tailMatch], cut=raw.indexOf("#");
      next[tailMatch]=cut>=0?raw.slice(0,cut).trimEnd()+" "+seg+" "+raw.slice(cut):raw.trimEnd()+" "+seg;
    }else{
      const prefix=chan==="auto"?"":chan+": ";
      next.splice(lastPath+1,0,prefix+anchor+" "+seg);
    }
    return next.join("\n");
  };
  let result=null, err=null;
  for(const step of [dist,dist+1,dist+2]){
    const candidate=tryBuild(step);
    try{Optics.parse(candidate);result=candidate;break}catch(e){err=e}
  }
  if(!result){notice("拼接位置冲突 · "+(err?.message||"请换个方向或增大间距"),"warn");return}
  pushUndo();
  el("source").value=result;
  selectedNode=newIds.at(-1);
  changed=true;
  preview();
}
el("sheet").onclick=event=>{
  const node=event.target.closest?.(".optic-node");
  if(!node)return;
  selectedNode=node.dataset.node;
  syncBuilder();
};
document.querySelectorAll(".dirs button").forEach(btn=>{
  btn.onclick=()=>{
    snapDir=btn.dataset.dir;
    document.querySelectorAll(".dirs button").forEach(b=>b.classList.toggle("active",b===btn));
  };
});
document.querySelectorAll("#palette button").forEach(btn=>{
  btn.onclick=()=>snapChain([btn.dataset.add]);
});
const macroDefs={
  "4f":["L","F","L"],
  "aod":["AODX","AODY"],
  "readout":["Filter","TL","sCMOS"],
  "slm4f":["HWP","SLM","L","F","L"],
  "pol":["HWP","PBS","L","PD"],
};
document.querySelectorAll("#macros button").forEach(btn=>{
  btn.onclick=()=>snapChain(macroDefs[btn.dataset.macro]);
});
el("undoBtn").onclick=()=>{
  if(!undoStack.length)return;
  el("source").value=undoStack.pop();
  changed=true;
  preview();
};
el("blankBtn").onclick=()=>{
  pushUndo();
  el("source").value="852 trap: Laser1 > HWP1";
  if(designSnapshot||recipe||boundDesign){
    recipe=null;generatedSource=null;designSnapshot=null;boundDesign=null;
    setComposerConfig(null);
    el("reset").textContent="恢复模板";
    active=el("preset").value=Object.keys(Optics.examples)[0];
  }
  fileStem="";channel="";selectedNode="HWP1";changed=true;
  preview();
};
function applyNodeLabel(){
  if(!selectedNode)return;
  const val=el("nodeLabel").value.trim();
  if(!val)return;
  pushUndo();
  const lines=el("source").value.split(/\r?\n/);
  const re=new RegExp("^\\s*"+selectedNode.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\s*=");
  const idx=lines.findIndex(l=>re.test(l));
  if(idx>=0)lines[idx]=selectedNode+" = "+val;
  else{
    const siteIdx=lines.findIndex(l=>/^\s*@sites\b/i.test(l));
    const entry=selectedNode+" = "+val;
    if(siteIdx>=0)lines.splice(siteIdx,0,entry);
    else lines.push(entry);
  }
  el("source").value=lines.join("\n");
  changed=true;preview();
}
el("applyLabel").onclick=applyNodeLabel;
el("nodeLabel").onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();applyNodeLabel()}};
document.querySelectorAll("#nodeBar [data-rad]").forEach(btn=>{
  btn.onclick=()=>{
    if(!selectedNode)return;
    pushUndo();
    const rad=btn.dataset.rad;
    const escId=selectedNode.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    const re=new RegExp("(^|\\s)("+escId+")(?:@\\d*\\.?\\d+)?(?=\\s|$)","g");
    const lines=el("source").value.split(/\r?\n/).map(l=>{
      const s=l.split("#")[0].trim();
      if(!s||/^(@sites|\[)/i.test(s)||s.includes("=")||s.includes("~"))return l;
      const cut=l.indexOf("#"), head=cut>=0?l.slice(0,cut):l, tail=cut>=0?l.slice(cut):"";
      return head.replace(re,(_,sp,id)=>sp+id+(rad?"@"+rad:""))+tail;
    });
    el("source").value=lines.join("\n");
    changed=true;preview();
  };
});
let active;
const customDrawing=new Option("自定义光路","");
customDrawing.disabled=true;
el("preset").append(customDrawing);
window.loadDesignDrawing=job=>{
  Optics.render(job.source,job.options);
  if(changed&&!confirm("生成新图将替换尚未保存的绘图。继续吗？"))return false;
  apply(job);
  active=el("preset").value;
  return true;
};
function preset(){
  const name=el("preset").value;
  if(!name && recipe){
    if(changed&&!confirm("恢复组合将重置手工编辑和位点图。继续吗？"))return;
    const next=AtomModules.generate(recipe,settings());
    apply(next);
    generatedSource=next.source;
    return;
  }
  if(!name && designSnapshot){
    window.loadDesignDrawing(OpticsDesign.toDrawing(designSnapshot,{...settings(),channel:""}));
    return;
  }
  if(changed&&!confirm("载入模板将替换当前光路。继续吗？")){el("preset").value=active;return}
  active=name;
  const [wave,source,defaults={}]=Optics.examples[name];
  apply({preset:name,source,options:{wave,top:false,width:180,...defaults}});
}
for(const [title,cold] of [["冷原子量子计算",true],["通用光路",false]]){
  const group=document.createElement("optgroup");
  group.label=title;
  for(const name of Object.keys(Optics.examples)){
    if(Object.hasOwn(Optics.atoms.examples,name)===cold)group.append(new Option(name,name));
  }
  el("preset").append(group);
}
el("preset").value=Object.keys(Optics.examples)[0];
el("preset").onchange=preset;
el("reset").onclick=preset;
el("source").oninput=()=>{channel="";changed=true;preview()};
for(const name of fields)el(name).oninput=preview;
el("top").onclick=()=>{topView=true;preview()};
el("oblique").onclick=()=>{topView=false;preview()};
function download(blob,suffix){
  const a=document.createElement("a");
  const url=URL.createObjectURL(blob);
  a.href=url;a.download=(fileStem||el("preset").value||"光路")+(channel&&suffix!=="json"?"-"+channel:"")+"."+suffix;
  document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
el("save").onclick=()=>{
  download(new Blob([JSON.stringify(project(),null,2)],{type:"application/json"}),"json");
  changed=false;
};
el("open").onclick=()=>el("file").click();
el("file").onchange=async event=>{
  const file=event.target.files[0];if(!file)return;
  event.target.value="";
  if(changed&&!confirm("打开文件将替换当前光路。继续吗？"))return;
  try{
    if(file.size>1048576)throw Error("绘图文件请控制在 1 MB 以内");
    const src=await file.text();
    let state=file.name.toLowerCase().endsWith(".json")?JSON.parse(src):{source:src};
    if(!state.source && state.analysis && state.design?.components)state=state.design;
    if(!state.source && state.components)state=OpticsDesign.toDrawing(state);
    if(!state.source && state.recipe)state=AtomModules.generate(state.recipe,state.options);
    apply({...state,fileStem:file.name.replace(/(?:\.optics)?\.[^.]+$/i,"")});
    active=el("preset").value;
  }catch(e){notice("无法载入文件 · "+e.message,"error")}
};
el("svg").onclick=()=>download(new Blob([current.svg],{type:"image/svg+xml;charset=utf-8"}),"svg");
el("pdf").onclick=()=>window.print();

// Canvas defaults to 96 dpi. Override its PNG density without recompressing the image.
function setDensity(buffer,dpi){
  const data=new Uint8Array(buffer),view=new DataView(buffer),chunk=new Uint8Array(21),v=new DataView(chunk.buffer);
  v.setUint32(0,9);v.setUint32(4,0x70485973);
  v.setUint32(8,Math.round(dpi/.0254));v.setUint32(12,Math.round(dpi/.0254));chunk[16]=1;
  let crc=0xffffffff;
  for(const byte of chunk.subarray(4,17)){
    crc^=byte;
    for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  v.setUint32(17,crc^0xffffffff);
  for(let pos=8;pos+12<=data.length;){
    const tag=view.getUint32(pos+4),next=pos+view.getUint32(pos)+12;
    if(tag===0x70485973||tag===0x49444154)
      return new Blob([data.subarray(0,pos),chunk,data.subarray(tag===0x70485973?next:pos)],{type:"image/png"});
    pos=next;
  }
  throw Error("PNG 编码异常");
}
el("png").onclick=async()=>{
  const {svg,width,height}=current,dpi=settings().dpi;
  const w=Math.round(width*dpi/25.4),h=Math.round(height*dpi/25.4);
  if(w*h>40000000||Math.max(w,h)>16000){notice("画布过大，请降低分辨率或选择较窄纸幅","warn");return}
  const img=new Image(),url=URL.createObjectURL(new Blob([svg],{type:"image/svg+xml;charset=utf-8"}));
  el("png").disabled=true;
  try{
    img.src=url;await img.decode();
    const canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,w,h);ctx.drawImage(img,0,0,w,h);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    if(!blob)throw Error("请降低分辨率后重试");
    download(setDensity(await blob.arrayBuffer(),dpi),"png");
  }catch(error){notice("PNG 导出失败 · "+error.message,"error")}
  finally{URL.revokeObjectURL(url);el("png").disabled=!current}
};
// Draft the complete job outside the editor until Apply. A preview or Cancel
// must never change the current drawing, the undo stack or local storage.
(()=>{
  const ids=Object.keys(AtomModules.names);
  const dialog=el("moduleDialog");
  const checked=id=>el("mix-"+id).checked;
  let pending=null;
  function currentDesignBinding(){
    if(!el("mixBindDesign")?.checked)return null;
    const st=window.__opticsDesignUI?.ensureDesignReady?.()||window.__opticsDesignUI?.getState?.();
    if(!st?.design)return null;
    return {binding:AtomModules.extractDesignBinding(st.design,st.analysis,st.report),design:st.design};
  }
  function update(){
    const selected=ids.filter(checked);
    el("mixAll").textContent=selected.length===ids.length?"清空":"全选";
    el("mixWave").disabled=!checked("trap")&&!checked("move");
    const info=el("mixInfo"),preview=el("mixPreview");
    try{
      const bound=currentDesignBinding();
      let job=AtomModules.generate({modules:selected,layout:el("mixLayout").value,trapNm:+el("mixWave").value},
        {width:+el("mixWidth").value,top:!el("mixTilt").checked,maps:el("mixMaps").checked,dpi:+el("dpi").value,
         ...(bound?{designBinding:bound.binding}:{})});
      if(bound&&typeof OpticsDesign!=="undefined"){
        job.boundDesign=OpticsDesign.snapshotDesign(bound.design);
      }
      const messages=[];
      if(bound)messages.push(`已绑定设计「${bound.binding.name}」`);
      if(el("mixKeep").checked){
        const carried=AtomModules.carrySites(job,el("source").value);
        job=carried.job;
        if(bound&&typeof OpticsDesign!=="undefined")job.boundDesign=OpticsDesign.snapshotDesign(bound.design);
        if(carried.kept)messages.push("沿用 "+carried.kept+" 幅位点图");
        if(carried.removed.length)messages.push("新图将移除 "+carried.removed.join("、"));
      }
      const scene=Optics.render(job.source,job.options);
      const pt=Math.min(...scene.texts.map(t=>t.size*scene.width*72/25.4/scene.view[2]));
      el("mixStats").textContent=[scene.channels.length+" 通道",scene.count+" 个元件",
        scene.width+" × "+scene.height.toFixed(1)+" mm","最小字号 "+pt.toFixed(2)+" pt"].join("   ·   ");
      preview.innerHTML=scene.svg;
      if(checked("read")&&selected.some(k=>["trap","move","raman"].includes(k)))messages.push("DM1 分出荧光");
      if(checked("raman")&&(checked("trap")||checked("move")))messages.push("DM2 合入局域拉曼");
      if(checked("raman")&&checked("rydberg"))messages.push("DM3 合入全局拉曼与红外光");
      info.className="mix-muted"+(scene.warnings.length?" warn":"");
      info.textContent=[...messages,...scene.warnings].join(" · ")||"光束按用途分色，传播方向由箭头标示。";
      pending=job;
    }catch(error){
      pending=null;
      preview.replaceChildren();
      el("mixStats").textContent="等待选择";
      info.textContent=error.message;
      info.className="mix-muted warn";
    }
    el("mixApply").disabled=!pending;
  }
  el("mixOpen").onclick=()=>{
    const initial=recipe||{modules:ids,layout:"auto",trapNm:852};
    for(const k of ids)el("mix-"+k).checked=initial.modules.includes(k);
    el("mixLayout").value=initial.layout;
    el("mixWave").value=String(initial.trapNm);
    const width=recipe?el("width").value:"89";
    if(!Array.from(el("mixWidth").options).some(o=>o.value===width))el("mixWidth").add(new Option(width+" mm",width));
    el("mixWidth").value=width;
    el("mixTilt").checked=recipe?!topView:false;
    el("mixMaps").checked=recipe?el("maps").checked:true;
    el("mixKeepLabel").hidden=!(recipe&&current?.maps.length);
    el("mixKeep").checked=!el("mixKeepLabel").hidden;
    if(el("mixBindDesign")){
      const st=window.__opticsDesignUI?.ensureDesignReady?.()||window.__opticsDesignUI?.getState?.();
      const b=st?.design?AtomModules.extractDesignBinding(st.design,st.analysis):null;
      el("mixBindDesign").checked=Boolean(boundDesign&&recipe);
      if(el("mixBindMeta")){
        el("mixBindMeta").textContent=b
          ?`${b.name}${b.olSpec?" · "+b.olSpec:""}${b.wEffUm?" · w₀="+b.wEffUm+" μm":""}`
          :"自动注入物镜 NA/f、原子腰斑与 4f 焦距";
      }
    }
    update();
    dialog.showModal();
  };
  if(el("mixBindDesign")){
    el("mixBindDesign").onchange=()=>{
      if(el("mixBindDesign").checked){
        const st=window.__opticsDesignUI?.ensureDesignReady?.()||window.__opticsDesignUI?.getState?.();
        const b=st?.design?AtomModules.extractDesignBinding(st.design,st.analysis):null;
        if(b&&el("mixWave")&&!el("mixWave").disabled)el("mixWave").value=String(b.trapNm);
      }
      update();
    };
  }
  for(const id of [...ids.map(k=>"mix-"+k),"mixLayout","mixWave","mixWidth","mixTilt","mixMaps","mixKeep"])
    el(id).onchange=update;
  el("mixAll").onclick=()=>{
    const on=!ids.every(checked);
    for(const k of ids)el("mix-"+k).checked=on;
    update();
  };
  el("mixClose").onclick=el("mixCancel").onclick=()=>dialog.close();
  el("mixApply").onclick=()=>{
    if(!pending)return;
    if(changed&&el("source").value!==generatedSource&&!confirm("当前绘图有未保存的改动。应用组合将替换光路和手工标注，继续吗？"))return;
    apply(pending);
    generatedSource=pending.source;
    active=el("preset").value;
    dialog.close();
  };
})();

if(el("drawExplorerToggle")) {
  el("drawExplorerToggle").onclick = () => {
    const mode = el("drawMode");
    const open = mode.classList.toggle("no-explorer");
    el("drawExplorerToggle").setAttribute("aria-pressed", String(!open));
  };
}
if(el("compLayout")){
  el("compLayout").onchange=preview;
  document.querySelectorAll(".comp-grid input[data-panel]").forEach(cb=>{
    cb.onchange=()=>{
      if(cb.checked&&el("compLayout").value==="single")el("compLayout").value="stack";
      preview();
    };
  });
  if(el("compMetrics"))el("compMetrics").onchange=preview;
  if(el("compPresetFig1"))el("compPresetFig1").onclick=()=>{
    if(Number(el("width").value)<120)el("width").value="180";
    setComposerConfig({layout:"stack",panels:["spot","wavefront"],metrics:true});
    preview();
  };
  if(el("compClear"))el("compClear").onclick=()=>{
    setComposerConfig(null);
    preview();
  };
}
if(el("drawEditInDesign")){
  el("drawEditInDesign").onclick=()=>{
    const target=designSnapshot||boundDesign;
    const ui=window.__opticsDesignUI;
    if(!ui)return;
    if(target&&ui.loadDesignObject)ui.loadDesignObject(target,"已从论文出图载入关联处方，修改后可切回论文出图一键同步。");
    ui.setMode("design");
  };
}
if(el("drawSyncDesign")){
  function syncDesign(){
    const st=window.__opticsDesignUI?.getState?.();
    if(!st?.design||typeof OpticsDesign==="undefined")return;
    if(designSnapshot){
      const curComp=getComposerConfig();
      const job=OpticsDesign.toDrawing(st.design,{
        ...settings(),
        channel:"",
        includeSites:Boolean(el("maps")?.checked&&current?.maps?.length),
        arrayReport:st.report||null,
      },st.analysis);
      if(curComp.layout!=="single"||curComp.metrics||curComp.panels.length)job.options.composer=curComp;
      apply(job);
      notice(`已同步最新设计「${st.design.name}」`);
    }else if(boundDesign&&recipe){
      const binding=AtomModules.extractDesignBinding(st.design,st.analysis,st.report);
      const nextRecipe={...recipe,trapNm:binding.trapNm};
      let job=AtomModules.generate(nextRecipe,{...settings(),designBinding:binding});
      const carried=AtomModules.carrySites(job,el("source").value);
      job={...carried.job,boundDesign:OpticsDesign.snapshotDesign(st.design)};
      const curComp=getComposerConfig();
      if(curComp.layout!=="single"||curComp.metrics||curComp.panels.length)job.options.composer=curComp;
      apply(job);
      notice(`已同步冷原子总图绑定的设计参数「${st.design.name}」`);
    }
  }
  el("drawSyncDesign").onclick=()=>{
    try{syncDesign()}
    catch(err){notice("同步失败。"+err.message,"error")}
  };
}
if(el("drawToDesign")){
  el("drawToDesign").onclick=()=>{
    if(typeof OpticsDesign?.fromSchematicDSL!=="function"||!window.__opticsDesignUI)return;
    try{
      const res=OpticsDesign.fromSchematicDSL(el("source").value,{
        channel,
        wave:+el("wave").value||852,
        name:fileStem||el("preset").value||"论文图导入",
      });
      window.__opticsDesignUI.loadDesignObject(
        res.design,
        `已从论文出图通道「${res.channelKey}」导入 ${res.importedCount} 个器件，可在镜头表替换型号并运行自动对焦。`
      );
      window.__opticsDesignUI.setMode("design");
    }catch(err){
      notice("无法导入到光路设计："+err.message,"error");
    }
  };
}
window.__opticsDrawUI={updateLinkBar};
if(el("journalPreset")) {
  el("journalPreset").onchange = () => {
    const key = el("journalPreset").value;
    const spec = typeof OpticsI18n !== "undefined" ? OpticsI18n.JOURNAL_PRESETS[key] : null;
    if (!spec) return;
    el("width").value = String(spec.width);
    el("dpi").value = String(spec.dpi);
    el("labels").checked = Boolean(spec.labels);
    el("arrows").checked = Boolean(spec.arrows);
    preview();
  };
}

try{
  const last=JSON.parse(localStorage.getItem(storageKey));
  if(last){apply(last);active=el("preset").value}else preset();
}catch{preset()}
