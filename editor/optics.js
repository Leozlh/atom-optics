/* The same layout and vector renderer runs offline in the editor and under Node. */
"use strict";
const Optics = (() => {
  const atoms = typeof module !== "undefined" ? require("./atoms.js") : AtomOptics;
  const examples = {
    ...atoms.examples,
    "双色显微与反馈": [532, `Laser1 > BS1 >3.6 M1 ^3.4,3.6 DMD >3.6 L1 >3.6 M2
M2 v3 CL v2 Cell@.06 v2 OL v3 DM <3.6 L2 <3.6 BS2 <3 CAM
BS1 v6.6 BS2
1064: Laser2 <3.6,1.4 SLM ^4 DM ^3 OL ^2 Cell
CAM ~ PC ~ SLM

M1 = M
M2 = M`, {top:true,width:120}],
    "分区偏振测量": [405, `[Photon source]
Laser > HWP > Crystal
[Channel A]
810: Crystal >4,2.8 M1 > HWP1 > PBS1 > APD1
810: PBS1 ^2.6 APD2
[Channel B]
810: Crystal >4,-2.8 M2 > HWP2 > PBS2 > APD3
810: PBS2 v2.6 APD4

Crystal = PPKTP`, {top:true}],
    "光镊与荧光收集": [1064, `Laser > AOD1 > AOD2 > L1 > F > L2 > DM > OL > Cell@.04
680: Cell < OL < DM v3,-3 Filter v3,-3 L3 v3,-3 EMCCD@.04

AOD1 = AOD X
AOD2 = AOD Y
Cell = Sample
F = Focus`],
    "落射荧光显微": [488, `Laser > Filter1 > DM v3 OL v2.6 Cell@.04
525: Cell ^2.6 OL ^3 DM ^3 Filter2 ^3 L ^3 CAM@.05

Filter1 = Excitation
Filter2 = Emission
L = Tube lens`, {top:true,width:89}],
    "马赫–曾德尔干涉仪": [532, `Laser > BS1 >6 M1 ^4 BS2 > L1 > PD1@.05
BS1 ^4 M2 >6 BS2 ^ L2 ^ PD2@.05

BS1 = BS1 / 50:50
BS2 = BS2 / 50:50`],
    "4f 空间滤波": [633, `Laser > HWP > L1 > Iris@.04 > L2 > CMOS

HWP = HWP / λ/2
Iris = Iris / Fourier plane`],
    "AOM 光开关": [532, `Laser >4 L1 >4 AOM@.04 >4 L2 >4 Dump
AOM >4,1.3 L2' >4 Iris >3 Fiber

AOM = AOM / RF on
Dump = Beam dump / 0th order
Fiber = Fiber / +1st order`],
    "迈克耳孙干涉仪": [633, `Laser >4 BS >5 M1
BS ^4 M2
M1 <5 BS v3 PD
M2 v4 BS

BS = BS / 50:50`],
    "双通道偏振分析": [780, `Laser > HWP > PBS > L1 > PD1@.05
PBS ^ M1 > L2 > PD2@.05

HWP = HWP / λ/2
PD1 = PD1 / H
PD2 = PD2 / V`],
  };
  const names = {...atoms.names,LASER:"Laser", BS:"BS", PBS:"PBS", NPBS:"NPBS", M:"M", L:"L",
    HWP:"HWP", QWP:"QWP", DM:"DM", IRIS:"Iris", FILTER:"Filter", AOM:"AOM",
    SLM:"SLM", DMD:"DMD", PD:"PD", CMOS:"CMOS", CAM:"Camera", CCD:"CCD",
    APD:"APD", OL:"OL", CL:"CL", CELL:"Cell", EMCCD:"EMCCD",
    AOD:"AOD", F:"Focus", CRYSTAL:"Crystal", DUMP:"Dump", FIBER:"Fiber", SAMPLE:"Sample", POL:"Pol", P:"P"};
  const add = (a,b) => a.map((x,i) => x+b[i]);
  const mul = (a,v) => a.map(x => x*v);
  const sub = (a,b) => add(a,mul(b,-1));
  const norm = a => Math.hypot(...a);
  const unit = a => mul(a,1/(norm(a)||1));
  const dot = (a,b) => a.reduce((v,x,i) => v+x*b[i],0);
  const turn = a => [-a[1],a[0]];
  const mix = (a,b,t) => add(mul(a,1-t),mul(b,t));
  const fmt = x => Number(x.toFixed(3));
  const esc = s => String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  function parse(src) {
    const nodes = new Map(), edges = [], labels = new Map(), warnings = [];
    const links=[], maps=[];
    let zone="";
    const directions = {">":[1,0],"<":[-1,0],"^":[0,1],v:[0,-1]};
    if(src.length>8000)throw Error("描述过长，请按独立光路拆图");
    const lines = src.split(/\r?\n/);
    for (let row=0;row<lines.length;row++) {
      const fail = text => { throw Error(`第 ${row+1} 行 · ${text}`); };
      let s = lines[row].split("#")[0].trim();
      if (!s) continue;
      if(/^@sites\b/i.test(s)){
        if(maps.length>=4)fail("单图最多四幅位点图");
        maps.push(atoms.parseMap(s,row,fail,/#\s*Strehl\s*$/i.test(lines[row])));
        continue;
      }
      if (/^\[[^\]]{0,40}\]$/.test(s)) {zone=s.slice(1,-1).trim();continue}
      if (s.includes("~") && !s.includes("=")) {
        const m = /^(\w+)\s*~\s*(\w+)\s*~\s*(\w+)$/.exec(s);
        if(!m)fail("反馈线写作 CAM ~ PC ~ SLM");
        links.push(m.slice(1));
        if(links.length>5)fail("单图最多 5 条反馈线");
        continue;
      }
      let wave=null,role=null;
      const prefix=/^(\d+(?:\.\d+)?)(?:\s+([A-Za-z]+))?\s*[:：]\s*/.exec(s);
      if(prefix){
        wave=Number(prefix[1]);
        role=prefix[2]?.toLowerCase()??null;
        if(role&&!Object.hasOwn(atoms.roles,role))fail("找不到通道 "+role+"，请查看冷原子通道表");
        if(wave<200||wave>3000)fail("波长应为 200 到 3000 nm");
        s=s.slice(prefix[0].length);
      }
      if (s.includes("=")) {
        const id = s.slice(0,s.indexOf("=")).trim();
        const text = s.slice(s.indexOf("=")+1).trim();
        if (!text || text.length>90) fail("每个标签应为 1 到 90 个字符");
        labels.set(id,text.split(/\s*\/\s+/));
        continue;
      }
      const tokens = s.replaceAll("→",">").replaceAll("←","<").replaceAll("↑","^").replaceAll("↓","v")
        .replace(/([<>^v](?:\d+(?:\.\d+)?)?(?:,-?\d+(?:\.\d+)?)?)/g," $1 ").trim().split(/\s+/);
      if (tokens.length<3 || tokens.length%2===0) fail("请输入完整光路，例如 Laser > L1 > PD");
      // A second input may start at a new laser and end at any known element.
      // Translate the prefix so that its first shared node lands on that anchor.
      function step(i) {
        const m = /^([<>^v])(\d+(?:\.\d+)?)?(?:,(-?\d+(?:\.\d+)?))?$/.exec(tokens[i]);
        if (!m) fail(`「${tokens[i]}」应为方向和间距，例如 >3 或 ^4`);
        const dist=Number(m[2]||3),off=Number(m[3]||0),d=directions[m[1]];
        if(dist<1||dist>60||Math.abs(off)>60)fail("间距应为 1 到 60，横向偏移的绝对值不得超过 60");
        return add(mul(d,dist),mul(turn(d),off));
      }
      const channel=(role||"wave")+"-"+(wave??"default");
      let prev, pos=[0,0];
      if(nodes.size){
        let target;
        for(let j=0;j<tokens.length;j+=2){
          target=nodes.get(tokens[j].split("@")[0]);
          if(target){pos=add(target.pos,pos);break}
          if(j+1<tokens.length)pos=sub(pos,step(j+1));
        }
        if(!target)fail("每条新增光路都须经过至少一个已有元件");
      }
      for(let i=0;i<tokens.length;i+=2) {
        const match = /^([A-Za-z]+)(\d*'?)(?:@(\d*\.?\d+))?$/.exec(tokens[i]);
        if (!match) fail(`无法识别元件「${tokens[i]}」`);
        const type = match[1].toUpperCase(), id=match[1]+match[2];
        if (!Object.hasOwn(names,type)) fail(`暂不支持「${id}」，可用 P1 作为自定义平面元件`);
        const r = match[3] === undefined ? null : Number(match[3]);
        if (r!==null && !(r>=.01 && r<=.6)) fail("光束半径应为 0.01 到 0.6");
        let node = nodes.get(id);
        if (i) {
          pos=add(prev.pos,step(i-1));
          if(node && norm(sub(node.pos,pos))>1e-5)
            fail(`${id} 已在 (${node.pos.map(fmt)})，本段到达 (${pos.map(fmt)})，请调整间距`);
        }
        if(!node) {
          for(const other of nodes.values()) {
            if (norm(sub(pos,other.pos))<.001) fail(`${other.id} 与 ${id} 同位，请复用已有名称`);
          }
          node={id,type,pos,zone,wave,role,radii:new Map(),r:r??(type==="F"?.022:type==="ATOMS"?.055:.175),caption:names[type]+match[2],ins:[],outs:[]};
          nodes.set(id,node);
          if(nodes.size>120) fail("单图最多绘制 120 个元件");
        }
        const radius=node.radii.get(channel);
        if(r!==null&&radius!==undefined&&r!==radius)fail(`${id} 的光束半径前后不一致`);
        if(radius===undefined){
          const fallback=type==="F"?.022:type==="ATOMS"?.055:.175;
          node.radii.set(channel,r??(role?fallback:node.r));
        }
        if (prev) {
          const d=unit(sub(node.pos,prev.pos));
          if (edges.some(e=>e.a===prev && e.b===node && e.wave===wave && e.role===role)) fail(`${prev.id} 到 ${id} 已有相同光段`);
          if(edges.length>=160)fail("单图最多绘制 160 个光段");
          edges.push({a:prev,b:node,d,wave,role,ra:prev.radii.get(channel),rb:node.radii.get(channel)});
          prev.outs.push(d);
          node.ins.push(d);
        }
        prev=node;
      }
    }
    if (!nodes.size) throw Error("请输入第一条光路");
    if(maps.length&&[...nodes.values()].filter(n=>n.type==="ATOMS").length!==1)
      throw Error("使用 @sites 时需要一个 Atoms 作为阵列位置");
    for (const n of nodes.values()) if(n.id.endsWith("'")){
      const lens=nodes.get(n.id.slice(0,-1));
      if(!lens || n.type!=="L" || !lens.ins.length)throw Error(n.id+" 需要同名主透镜");
      const delta=sub(n.pos,lens.pos);
      if(Math.abs(dot(delta,lens.ins[0]))>.001)throw Error(n.id+" 未通过主透镜平面");
      lens.mid=mix(n.pos,lens.pos,.5);
      lens.radius=.79+norm(delta)*.5;
    }
    for (const id of labels.keys()) if (!nodes.has(id)) throw Error(`标签找不到元件 ${id}`);
    for (const node of nodes.values()) {
      const {ins,outs,id,type}=node;
      node.axis=ins[0] || outs[0];
      node.text=labels.get(id)||[node.caption];
      if(["HWP","QWP","FILTER","POL"].includes(type)&&ins.length===1&&outs.length===1&&dot(ins[0],outs[0])<.9999)
        warnings.push(id+" 处光束发生折转，请核对是否需要反射镜");
      if (type==="M" && ins.length && outs.length && dot(ins[0],outs[0])>.9999)
        warnings.push(`${id} 的入射和出射方向相同，请检查折转方向`);
      if (type==="LASER" && ins.length) warnings.push(id+" 是激光器，请检查输入方向");
      if (["PD","CCD","CAM","EMCCD","SCMOS","APD","CMOS","DUMP"].includes(type) && outs.length)
        warnings.push(id+" 通常是光路终点，请检查输出方向");
      if (ins.length && outs.some(v=>dot(v,outs[0])<.9999) && !["ATOMS","AODX","AODY","TL","WDM","FA","NPBS","PBS","BS","DM","AOM","SLM","DMD","CRYSTAL","OL","CL","CELL","L"].includes(type))
        warnings.push(`${id} 有多路输出，请核对分光元件`);
    }
    for(const node of nodes.values())if(node.type==="ATOMS"){
      // Place the schematic focal plane perpendicular to the trapping axis,
      // independent of the order in which Rydberg and cooling paths are entered.
      const trap=edges.find(e=>e.role==="trap"&&e.b===node);
      if(trap)node.axis=trap.d;
    }
    // The sample can be behind a vacuum window. Traverse either direction
    // along the same straight axis, stopping at powered or folding optics.
    for(const lens of nodes.values())if(["OL","CL"].includes(lens.type)){
      const seen=new Set([lens]), queue=[lens];
      lens.pupil=lens.type==="CL"?1:-1;
      search: for(const node of queue){
        for(const e of edges){
          if(e.a!==node && e.b!==node)continue;
          const other=e.a===node?e.b:e.a;
          if(seen.has(other)||Math.abs(dot(e.d,lens.axis))<.9999)continue;
          seen.add(other);
          if(["CELL","SAMPLE","ATOMS"].includes(other.type)){
            lens.pupil=Math.sign(dot(sub(other.pos,lens.pos),lens.axis));
            break search;
          }
          if(["P","FILTER","HWP","QWP","F"].includes(other.type))queue.push(other);
        }
      }
    }
    const signals=links.map(([a,via,b])=>{
      if(!nodes.has(a)||!nodes.has(b)||a===b)throw Error("反馈线两端须为不同的光路元件");
      return {a:nodes.get(a),via,b:nodes.get(b)};
    });
    return {nodes:[...nodes.values()],edges,warnings,signals,maps};
  }

  // Draw an objective along the actual incoming direction. Its front pupil
  // faces the sample even if this channel was described in reverse.
  function detail(n,pt,block,top,poly,line){
    const k=n.type;
    if(k==="CRYSTAL"){
      block(-.63,.63,.38,.38,["#b0e4e7","#72acbe","#477491"]);
      for(let i=-.53;i<.63;i+=.21){
        line(pt(i,.38,.39),pt(i,-.38,.39),"#507caa",.079,.88);
        if(!top)line(pt(i,-.38,.39),pt(i,-.38,-.38),"#457199",.079);
      }
      return;
    }
    if(k==="CELL"){
      poly([pt(-.45,-.78),pt(-.45,.78),pt(.45,.78),pt(.45,-.78)],"#d0effc","#75a1bd",.018,.54);
      for(const t of [-.47,.47]){
        line(pt(t,-.87),pt(t,.87),"#769eb7",.088);
        line(pt(t,-.87),pt(t,.87),"#e9f9ff",.054);
      }
      for(const side of [-1,1]){
        const c=pt(side*.12,side*.105);
        for(let j=9;j>0;j--){
          const r=j*.018,shift=(1-j/9)*.077;
          const v=Math.round(245-151*(j/9)**2);
          poly(Array.from({length:32},(_,i)=>[c[0]+r*Math.cos(i*Math.PI/16)-shift,c[1]+r*Math.sin(i*Math.PI/16)-shift]),
            "rgb("+v+","+(v+4)+","+(v+10)+")");
        }
      }
      return;
    }
    const silver=["#637892","#cbdcea","#f1f8fc","#a1bad3","#5d7895"];
    const blue=["#2c496e","#5379a4","#acc7e9","#5f83b0","#395374"];
    const gold=["#946139","#e4b468","#fff3c4","#e1ac61","#a27038"];
    const sign=n.pupil;
    const at=(t,r)=>pt(sign*t,r);
    const axial=unit(sub(at(1,0),at(0,0))),v=turn(axial);
    const outline=(t,r)=>add(at(t,0),mul(v,r));
    const ring=(a,b,r,q,colors)=>{
      const steps=24;
      for(let i=0;i<steps;i++){
        const t=i/steps,u=Math.min(1,(i+1.08)/steps);
        const f=t*(colors.length-1),j=Math.floor(f);
        const fill="#"+[1,3,5].map(k=>{
          const channel=l=>parseInt(colors[l].slice(k,k+2),16);
          return Math.round(channel(j)*(j+1-f)+channel(j+1)*(f-j)).toString(16).padStart(2,"0");
        }).join("");
        poly([outline(a,(2*t-1)*r),outline(a,(2*u-1)*r),outline(b,(2*u-1)*q),outline(b,(2*t-1)*q)],fill);
      }
      poly([outline(a,-r),outline(a,r),outline(b,q),outline(b,-q)],"none","#405874",.015);
    };
    ring(-.93,-.73,.52,.52,silver);
    ring(-.73,.39,.62,.62,blue);
    ring(-.73,-.48,.68,.68,silver);
    ring(-.35,-.28,.63,.63,gold);
    ring(.29,.41,.63,.63,silver);
    ring(.41,.79,.62,.28,silver);
    ring(.79,.9,.26,.26,blue);
  }

  // Positions are fractions of the parent em, shared with the PDF writer.
  function labelRuns(value){
    const runs=[];
    let offset=0;
    for(const m of value.matchAll(/([_^])\{([^{}]+)\}/g)){
      if(m.index>offset)runs.push({text:value.slice(offset,m.index),scale:1,dy:0});
      runs.push({text:m[2],scale:.72,dy:m[1]==="^"?-.42:.24});
      offset=m.index+m[0].length;
    }
    if(offset<value.length)runs.push({text:value.slice(offset),scale:1,dy:0});
    return runs;
  }
  function svgLabel(t){
    if(!t.runs)return esc(t.text);
    let prev=0;
    return t.runs.map(run=>{
      const shift=fmt((run.dy-prev)*t.size);
      prev=run.dy;
      return '<tspan dy="'+shift+'" font-size="'+fmt(run.scale*t.size)+'">'+esc(run.text)+'</tspan>';
    }).join("");
  }

  function render(src, options={}, measureOnly=false) {
    const {nodes,edges,warnings,signals,maps}=parse(src);
    const wave=Number(options.wave??532), top=options.top, width=Number(options.width??180);
    if (!(wave>=200 && wave<=3000 && width>=50 && width<=400)) throw Error("请检查波长或画布宽度");
    const hue = wave => wave>=950?"#f4901b":wave<450?"#784ecb":wave<500?"#2682d9":wave<560?"#13b763":wave<603?"#e7a32c":wave<750?"#e13739":"#b73952";
    const channels=atoms.channels(edges,wave,hue);
    const showRoles=channels.some(c=>c.role);
    const selected=options.channel?channels.find(c=>c.id===options.channel):null;
    if(options.channel&&!selected)throw Error("没有对应光路，请切回全部通道");
    const shown=selected?edges.filter(e=>e.channel===selected.id):edges;
    const shownChannels=selected?[selected]:channels;
    const targeted=maps.find(m=>/^(Local|Addressed)$/i.test(m.title))||maps.find(m=>m.selected);
    for(const e of edges){
      if(e.a.type!=="OL"||e.b.type!=="ATOMS")continue;
      // The cross section has five representative slots. The full mask stays below.
      const number=e.role==="trap"?5:e.role==="move"?2:e.role==="address"?Math.min(5,targeted?.selected||1):1;
      e.spots=number===5?[-2,-1,0,1,2]:number===4?[-2,-1,1,2]:number===3?[-2,0,2]:number===2?(e.role==="move"?[-2,2]:[-1,1]):[0];
    }
    const hasFan=edges.some(e=>e.spots?.length>1);
    if(maps.length>1&&/^Loaded$/i.test(maps[0].title)&&/^Rearranged$/i.test(maps[1].title)&&maps[0].occupied!==maps[1].occupied)
      warnings.push("重排前后原子数不同（"+maps[0].occupied+" → "+maps[1].occupied+"），请确认是否有损失或补充");
    const project=([x,y],z=0)=>top?[x,-y]:[.94*x+.342*y,.222*x-.61*y-.76*z];
    const point=(p,ax,t=0,h=0,z=0)=>project(add(p,add(mul(ax,t),mul(turn(ax),h))),z);
    const commands=[],texts=[],obstacles=[];
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    const bound=([x,y])=>{x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1)};
    const xy=p=>p.map(fmt).join(",");
    function poly(points,fill,stroke="none",weight=.018,opacity=1,closed=true){
      points.forEach(bound);
      if(measureOnly)return;
      const kind=closed?"polygon":"polyline";
      commands.push(`<${kind} points="${points.map(xy).join(" ")}" fill="${fill}" stroke="${stroke}" stroke-width="${weight}" stroke-linejoin="round" stroke-linecap="round" opacity="${opacity}"/>`);
    }
    const line=(a,b,ink,wt=.018,opacity=1)=>poly([a,b],"none",ink,wt,opacity,false);
    const ink="#2c435a", rim="#52799b", glass="#b5dcf7";
    const transparent=["BS","NPBS","PBS","L","TL","HWP","QWP","FILTER","POL","P","DM","SAMPLE"];
    for(const n of nodes) {
      n.center=project(n.pos);
      n.box= ["LASER","CMOS","CAM","EMCCD","SCMOS","CCD","PD","APD","DUMP","FIBER"].includes(n.type);
      if(n.type==="LASER" && !labelsCustom(n)) n.text=[(n.wave??wave)+" nm laser"];
      const sign=n.type==="LASER"?-1:1;
      n.anchor=n.mid?project(n.mid):n.box?point(n.pos,n.axis,sign*(n.type==="LASER"?.86:.54)):n.center;
    }
    function labelsCustom(n){return n.text.length>1||n.text[0]!==n.caption}
    let font=Math.max(.31,(Math.max(...nodes.map(n=>n.anchor[0]))-Math.min(...nodes.map(n=>n.anchor[0]))+3)*.016);
    font*=Math.max(1,Math.min(1.98,165/width));
    if(showRoles||maps.length)font*=width<120?1.12:1.08;
    const zones=new Map();
    for(const n of nodes)if(n.zone){
      if(!zones.has(n.zone))zones.set(n.zone,[]);
      zones.get(n.zone).push(n);
    }
    const zoneBoxes=[];
    for(const [name,members] of zones){
      const [bg,fg]=[["#edf8f3","#24755e"],["#edf4fd","#3d6794"],["#fbf3e7","#865729"]][zoneBoxes.length%3];
      if(!top){
        // Isometric translucent floor baseplate (like Nat. Commun. 2024 Fig. 2a).
        const wx=members.map(m=>m.pos[0]), wy=members.map(m=>m.pos[1]);
        const xMin=Math.min(...wx)-1.65, xMax=Math.max(...wx)+1.65, yMin=Math.min(...wy)-1.65, yMax=Math.max(...wy)+1.65;
        const plate=(z)=>[project([xMin,yMin],z),project([xMax,yMin],z),project([xMax,yMax],z),project([xMin,yMax],z)];
        const sh=plate(-1.19), topP=plate(-1.05);
        const box=[xMin,yMin,xMax,yMax];
        if(zoneBoxes.some(other=>overlap(box,other)>.05))warnings.push(name+" 与其他分区重叠，请增大间距或切换俯视");
        zoneBoxes.push(box);
        poly(sh,"#1c3245","none",0,.07);
        poly([sh[0],sh[1],topP[1],topP[0]],fg,"none",0,.16);
        poly([sh[1],sh[2],topP[2],topP[1]],fg,"none",0,.22);
        poly(topP,bg,fg,.020,.88);
        if(options.labels!==false){
          const lx=(topP[3][0]+topP[2][0])/2, ly=Math.min(topP[3][1],topP[2][1])+font*.95;
          texts.push({text:name,x:lx,y:ly,size:font*.96,color:fg});
          obstacles.push([lx-font*name.length*.35,ly-font,lx+font*name.length*.35,ly+font*.3]);
        }
      }else{
        const anchors=members.map(m=>m.anchor);
        const xx=anchors.map(a=>a[0]), yy=anchors.map(a=>a[1]);
        const l=Math.min(...xx)-1.6,r=Math.max(...xx)+1.6,t=Math.min(...yy)-1.6-font*1.5,b=Math.max(...yy)+1.6;
        const box=[l,t,r,b];
        if(zoneBoxes.some(other=>overlap(box,other)>.05))warnings.push(name+" 与其他分区重叠，请增大间距或切换俯视");
        zoneBoxes.push(box);
        poly([[l,t],[r,t],[r,b],[l,b]],bg,fg,.012,.82);
        if(options.labels!==false){
          const size=Math.min(font,(r-l-.35)/name.length);
          texts.push({text:name,x:(l+r)/2,y:t+font*1.1,size,color:fg});
          obstacles.push([l,t,r,t+font*1.4]);
        }
      }
    }
    const sorted=nodes.filter(n=>!n.id.endsWith("'")).sort((a,b)=>a.center[1]-b.center[1]);
    // Soft ambient contact shadows on the optical table in oblique view (3D grounding).
    if(!top){
      for(const n of sorted){
        if(n.type==="F")continue;
        const active=!selected||shown.some(e=>e.a===n||e.b===n);
        if(!active&&options.dim===true)continue;
        const rx=n.type==="LASER"?1.02:n.type==="ATOMS"?.98:n.type==="OL"||n.type==="CL"?.96:n.box?.72:.64;
        const ry=n.type==="ATOMS"?1.10:.56;
        const baseP=n.mid||n.pos;
        for(const [sc,op] of [[1.18,.032],[.96,.048],[.72,.062]]){
          const ring=[];
          for(let i=0;i<24;i++){
            const a=i*Math.PI/12;
            ring.push(point(baseP,n.axis,Math.cos(a)*rx*sc,Math.sin(a)*ry*sc,-1.04));
          }
          poly(ring,"#162c3f","none",0,op);
        }
      }
    }
    if(options.projection && !top) for(const e of shown) {
      const a=project(e.a.pos,-1.08), b=project(e.b.pos,-1.08);
      const len=norm(sub(b,a));
      for(let i=0;i<len;i+=.17)line(mix(a,b,i/len),mix(a,b,Math.min(1,(i+.088)/len)),"#9eb2c4",.018);
    }
    // Pass 1: Back faces of 3D transparent optics (PBS/BS/NPBS & ATOMS chamber) so beams visibly pass INSIDE them.
    const frontOverlays=[];
    for(const n of sorted){
      const {type:k,axis:d,ins,outs}=n;
      const active=!selected||shown.some(e=>e.a===n||e.b===n);
      const isDim=!active&&options.dim===true;
      const p=n.mid||n.pos;
      const pt=(t,h,z)=>point(p,d,t,h,z);
      if(k==="ATOMS"){
        if(isDim)commands.push('<g opacity="0.28">');
        atoms.device(k,{pt,poly,line,d,top,front:false});
        if(isDim)commands.push("</g>");
      }else if(["BS","PBS","NPBS"].includes(k)&&!top){
        if(isDim)commands.push('<g opacity="0.28">');
        const h=.54, v=(x,y,z)=>project(add(p,[x*h,y*h]),z*h);
        let slope=1;
        const [a,b]=ins.flatMap(u=>outs.map(v=>[u,v])).find(([u,v])=>Math.abs(dot(u,v))<.001)||[];
        if(b)slope=(a[0]*b[1]+a[1]*b[0])>0?1:-1;
        n._slope=slope;
        poly([v(-1,-1,-1),v(-1,1,-1),v(1,1,-1),v(1,-1,-1)],glass,rim,.014,.38);
        poly([v(-1,1,-1),v(1,1,-1),v(1,1,1),v(-1,1,1)],"#a7d4f2",rim,.012,.22);
        poly([v(-1,-slope,1),v(1,slope,1),v(1,slope,-1),v(-1,-slope,-1)],"#78b2d8","#47769f",.017,.42);
        if(isDim)commands.push("</g>");
      }
    }
    // Pass 2: Volumetric beams with bright inner core, cone edge rays, and surface/focus glow spots.
    const painted=new Set(),arrows=[],glows=[];
    const glowDot=(pt2,r,col,alpha=.36)=>{
      const mk=(rad)=>Array.from({length:20},(_,i)=>[pt2[0]+Math.cos(i*Math.PI/10)*rad,pt2[1]+Math.sin(i*Math.PI/10)*rad]);
      poly(mk(r*1.75),col,"none",0,alpha*.32);
      poly(mk(r*1.05),col,"none",0,alpha*.65);
      poly(mk(r*.48),"#ffffff","none",0,Math.min(.88,alpha*1.65));
    };
    for(const e of shown) {
      const {a,b,color}=e, id=[a.id,b.id].sort().join("/")+"@"+e.channel;
      const layers=selected?1:e.layers,layer=selected?0:e.layer;
      const lanes=!selected&&e.roleLanes;
      const radius=layers===1?1:lanes?1.53/layers:1.44*Math.pow(.51,layer);
      const D=unit(sub(b.center,a.center)),N=turn(D),len=norm(sub(b.center,a.center));
      // Canonical normal keeps opposite travel directions on the same physical lane.
      const normal=D[0]<-.0001 || (Math.abs(D[0])<=.0001&&D[1]<0)?mul(N,-1):N;
      const shift=lanes?(layer-(layers-1)/2)*2*radius:0;
      const A=add(a.center,mul(normal,shift*e.ra)), B=add(b.center,mul(normal,shift*e.rb));
      const fan=options.fan!==false&&e.spots?.length>1;
      const endPoints=fan?e.spots.map(i=>project(add(b.pos,mul(turn(b.axis),i*.30)))):[e.crossesArray?add(B,mul(project(e.d),.85)):B];
      const pupil=fan?add(A,mul(project(e.d),.76)):A;
      const reversed=e.reversed;
      const blocked=b.type==="DUMP";
      if(!painted.has(id)){
        painted.add(id);
        for(const stop of endPoints){
          for(let j=12;j>=1;j--){
            const r=j/12, v=mul(N,r*radius), p=mul(v,e.ra), q=mul(v,e.rb);
            poly([add(pupil,p),add(stop,q),sub(stop,q),sub(pupil,p)],color,"none",0,(blocked?.040:fan?.132:lanes?.24:.162)*Math.sin(r*2.85));
          }
          // Luminous inner optical core (gives crisp 3D laser volume in both oblique and top views).
          if(!blocked){
            const vc=mul(N,.24*radius), pc=mul(vc,e.ra), qc=mul(vc,e.rb);
            poly([add(pupil,pc),add(stop,qc),sub(stop,qc),sub(pupil,pc)],"#ffffff","none",0,fan?.22:top?.20:.30);
            // Crisp cone boundary ray threads on converging/diverging spans (like Nat. Commun. Fig. 1a).
            if(Math.abs(e.ra-e.rb)>.06||fan){
              const ve=mul(N,.92*radius), pe=mul(ve,e.ra), qe=mul(ve,e.rb);
              line(add(pupil,pe),add(stop,qe),color,.016,fan?.28:.24);
              line(sub(pupil,pe),sub(stop,qe),color,.016,fan?.28:.24);
            }
          }
        }
        // Subtle luminous interaction spots on front-facing mirrors, modulators, beamsplitters, and virtual foci.
        if(!blocked){
          if(b.type==="F")glows.push(()=>glowDot(B,.13,color,.52));
          else if(["M","DM","SLM","DMD","BS","PBS","NPBS"].includes(b.type)&&!top)
            glows.push(()=>{
              if(b.type==="M"&&b._backFacing)return;
              glowDot(B,Math.min(.22,Math.max(.09,e.rb*radius*.95)),color,.38);
            });
        }
      }
      const endSpace=n=>["OL","CL"].includes(n.type)?.95:n.type==="ATOMS"?.89:n.type==="CELL"?.53:.29;
      if(options.arrows!==false && len>1.22 && len-endSpace(a)-endSpace(b)>(reversed?.94:.44)){
        arrows.push(()=>{
        // Stagger in a common coordinate frame even for a returning beam.
        const forward=dot(normal,N)>0;
        const fraction=layers===1?.5:.16+.68*layer/(layers-1);
        const t=reversed?.24:forward?fraction:1-fraction;
        const mark=fan?endPoints[Math.floor(endPoints.length/2)]:B;
        const mid=mix(pupil,mark,(endSpace(a)-(fan?.76*norm(project(e.d)):0)+t*(len-endSpace(a)-endSpace(b)))/(len-(fan?.76*norm(project(e.d)):0)));
        const size=Math.min(.26*len,layers>1?Math.min(.46,Math.max(.34,font*.4)):Math.min(.72,Math.max(.43,font*.64)));
        const tip=add(mid,mul(D,size*.50)),tail=sub(mid,mul(D,size*.50));
        const corner=sub(tip,mul(D,size*.43)), side=mul(N,size*.195);
        line(tail,corner,"#ffffff",Math.max(.066,size*.15));
        line(tail,corner,blocked?"#778792":layers>1?color:ink,Math.max(.027,size*.075));
        poly([tip,add(corner,side),sub(corner,side)],blocked?"#778792":layers>1?color:ink,"#ffffff",.019);
        });
      }
    }
    // Pass 3: Optical devices (with front translucent glass + specular highlights & interactive data-node groups).
    for(const n of sorted) {
      const {type:k,axis:d,ins,outs}=n;
      const active=!selected||shown.some(e=>e.a===n||e.b===n);
      n.dim=!active&&options.dim===true;
      commands.push(`<g class="optic-node" data-node="${esc(n.id)}">`);
      if(n.dim)commands.push('<g opacity="0.28">');
      const p=n.mid||n.pos, color=!active?"#81909d":n.role?atoms.roles[n.role][2]:hue(n.wave??wave);
      const pt=(t,h,z)=>point(p,d,t,h,z);
      function block(t1,t2,w,h,colors) {
        const [lid,side,end]=colors;
        const A=pt(t1,-w,h), B=pt(t2,-w,h), C=pt(t2,w,h), D=pt(t1,w,h);
        const front=project(turn(d))[1]>0?w:-w;
        const near=project(d)[1]>0?Math.max(t1,t2):Math.min(t1,t2);
        if(!top){
          poly([pt(t1,front,h),pt(t2,front,h),pt(t2,front,-h),pt(t1,front,-h)],side,ink,.014);
          poly([pt(near,-w,h),pt(near,w,h),pt(near,w,-h),pt(near,-w,-h)],end,ink,.014);
        }
        poly([A,B,C,D],lid,ink,.014);
        if(!top)line(D,C,"#ffffff",.020,.26);
      }
      function disk(axis,t,r,fill,stroke,wt=.021,alpha=1,depth=0){
        const ring=[];
        for(let i=0;i<56;i++){
          const a=i*Math.PI/28;
          const dr=Math.sin(a)*(top?Math.max(.055,depth):depth);
          ring.push(point(p,axis,t+dr,r*Math.cos(a),r*Math.sin(a)));
        }
        poly(ring,fill,stroke,wt,alpha);
      }
      if(k==="LASER"||["CAM","EMCCD","SCMOS","CCD","CMOS","PD","APD","DUMP","FIBER"].includes(k)){
        const laser=k==="LASER", sign=laser?-1:1, w=laser?.51:k==="FIBER"?.29:.46;
        const length=laser?1.66:k==="FIBER"?.8:1.06;
        block(sign*.25,sign*length,w,w,["#5e6e80","#354355","#1f2b38"]);
        if(laser||k==="DUMP"){
          for(let i=0;i<8;i++){
            const t=sign*(.37+i*(length-.51)/7);
            line(pt(t,-w*.83,w+.02),pt(t,w*.83,w+.02),"#233142",.052);
            line(pt(t-.023,-w*.83,w+.03),pt(t-.023,w*.83,w+.03),"#8b9aa8",.013);
          }
        }
        const toward=sign*project(d)[1]<=0;
        for (let j=0;j<=7;j++) {
          const t=(toward?7-j:j)*.035*sign;
          disk(d,t,w*.69,j===7?"#192534":j>3?"#8e9dab":"#536174",ink,.011);
        }
        if(toward || top) {
          disk(d,0,w*.5,"#132132","#a8b4c2",.025);
          if(laser)disk(d,0,.134,color,"#c1fce6",.016);
          if(["CCD","CAM","EMCCD","SCMOS","CMOS"].includes(k))disk(d,0,.15,"#3c7da0","#77b6ca",.016);
        }
        if(!top && !toward) block(sign*.25,sign*length,w,w,["#5e6e80","#354355","#1f2b38"]);
        if(laser)line(pt(-1.38,-w,.02),pt(-1.04,-w,.02),color,.054);
      } else if(["BS","PBS","NPBS"].includes(k)){
        const h=.54, v=(x,y,z)=>project(add(p,[x*h,y*h]),z*h);
        let slope=n._slope??1;
        if(top){
          const [a,b]=ins.flatMap(u=>outs.map(v=>[u,v])).find(([u,v])=>Math.abs(dot(u,v))<.001)||[];
          if(b)slope=(a[0]*b[1]+a[1]*b[0])>0?1:-1;
        }
        if(!top){
          // Front translucent glass walls + specular highlight streaks over the internal passing beam!
          poly([v(-1,-1,1),v(1,-1,1),v(1,-1,-1),v(-1,-1,-1)],"#7bbbe4",rim,.016,.24);
          poly([v(1,-1,1),v(1,1,1),v(1,1,-1),v(1,-1,-1)],"#8ec8ed",rim,.014,.18);
          for(const s of [-1,1])for(const t of [-1,1])line(v(s,t,-1),v(s,t,1),rim,.016,.78);
          poly([v(-1,-1,1),v(1,-1,1),v(1,1,1),v(-1,1,1)],glass,rim,.018,.32);
          poly([v(-.72,.68,1),v(-.22,.68,1),v(.48,-.68,1),v(-.02,-.68,1)],"#ffffff","none",0,.34);
          line(v(-1,-slope,1),v(1,slope,1),"#3d6894",.024,.85);
        }else{
          poly([v(-1,-1,1),v(-1,1,1),v(1,1,1),v(1,-1,1)],glass,rim,.018,.44);
          poly([v(-.65,.62,1),v(-.22,.62,1),v(.42,-.62,1),v(-.01,-.62,1)],"#ffffff","none",0,.30);
          line(v(-1,-slope,1),v(1,slope,1),"#446b94",.023);
        }
      } else if(k==="M"||k==="DM"||k==="SLM"||k==="DMD"){
        const turns=edges.filter(e=>e.b===n).flatMap(e=>
          edges.filter(f=>f.a===n&&e.channel===f.channel).map(f=>[e.d,f.d]));
        const bent=turns.find(([u,v])=>Math.abs(dot(u,v))<.9999);
        const diff=k==="DM"&&bent?sub(bent[1],bent[0]):outs.length&&ins.length?sub(outs[0],ins[0]):mul(d,-1);
        const normal=norm(diff)>.01?unit(diff):mul(d,-1);
        if(k==="SLM"||k==="DMD"){
          const plane=(a,b)=>point(p,normal,0,a,b);
          const palette=["#264a9b","#3180d2","#38c2c5","#f8e76f","#f3b611"];
          if(top){
            // A small face-on inset identifies the modulator; the rim follows its normal.
            const axis=unit(turn(normal)), right=axis[0]<0?mul(axis,-1):axis;
            const face=(u,v)=>add(n.center,add(mul(right,u),mul(turn(right),v)));
            const tile=(x,y,w,h,c)=>poly([face(x,y),face(x+w,y),face(x+w,y+h),face(x,y+h)],c);
            const w=k==="SLM"?.85:.78,h=k==="SLM"?.58:.21;
            tile(-w,-h,2*w,2*h,ink);
            tile(.06-w,.06-h,2*w-.12,2*h-.12,"#bdcddb");
            const nx=k==="SLM"?20:13,ny=k==="SLM"?13:2;
            const dw=(2*w-.24)/nx,dh=(2*h-.21)/ny;
            for(let i=0;i<nx;i++)for(let j=0;j<ny;j++){
              const a=2*(i+.5)/nx-1,b=2*(j+.5)/ny-1;
              const k0=Math.floor(14*Math.hypot(a,b)+3*Math.sin(4*a+.9*b)+2*b+20)%palette.length;
              tile(.12-w+i*dw,.105-h+j*dh,dw,dh,k==="SLM"?palette[k0]:(i+j)%2?"#55758b":"#30465b");
            }
          } else {
            // 3D tilted SLM/DMD body with back heatsink thickness + projected phase hologram face!
            const back=(a,b)=>point(p,normal,-.14,a,b);
            poly([back(-.78,-.66),back(-.78,.66),back(.78,.66),back(.78,-.66)],"#2c3c4d",ink,.02);
            poly([plane(-.78,-.66),plane(-.78,.66),plane(.78,.66),plane(.78,-.66)],"#304356",ink,.025);
            poly([plane(-.70,-.58),plane(-.70,.58),plane(.70,.58),plane(.70,-.58)],"#c9d8e5",ink,.015);
            const nx=k==="SLM"?12:10, ny=k==="SLM"?9:6;
            const dw=1.24/nx, dh=1.02/ny;
            for(let i=0;i<nx;i++)for(let j=0;j<ny;j++){
              const a=2*(i+.5)/nx-1, b=2*(j+.5)/ny-1;
              const k0=Math.floor(13*Math.hypot(a,b)+3*Math.sin(4*a+.9*b)+2*b+20)%palette.length;
              const u=-.62+i*dw, v=-.51+j*dh;
              poly([plane(u,v),plane(u+dw,v),plane(u+dw,v+dh),plane(u,v+dh)],
                k==="SLM"?palette[k0]:(i+j)%2?"#63849b":"#324b60","none",0,.94);
            }
            poly([plane(-.56,.46),plane(-.22,.46),plane(.18,-.46),plane(-.16,-.46)],"#ffffff","none",0,.22);
          }
        }else{
          const face=project(normal)[1]>=0||top;
          n._backFacing=!face;
          for(let j=0;j<=5;j++){
            const t=-(face?5-j:j)*.024;
            const front=t===0;
            disk(normal,t,.61,front?(k==="DM"?"#78d5cb":"#c8e5f6"):"#5f6f82",front?rim:ink,.018,k==="DM"?.36:1);
          }
          if(face){
            disk(normal,0,.54,"#b1d2ec",rim,.015,k==="DM"?.38:.58);
            if(!top)line(point(p,normal,0,-.24,.34),point(p,normal,0,.22,-.30),"#ffffff",.055,.46);
          }
        }
      } else if(k==="IRIS"||k==="AOM"||k==="AOD"){
        if(k==="AOM"||k==="AOD"){
          block(-.5,.5,.38,.34,k==="AOD"?["#cc544b","#a1322e","#802427"]:["#768699","#dba350","#f1c57a"]);
          line(pt(-.44,-.39,.25),pt(.44,-.39,.25),"#fff1ce",.034);
          line(pt(0,0,.36),pt(0,0,.59),"#ac743b",.104);
        }else{
          disk(d,.08,.52,"#454f5c",ink,.03);
          disk(d,0,.52,"#293444","#768699",.032);
          disk(d,-.01,.18,color,"#9eacb5",.035);
          line(pt(0,.1,.47),pt(0,.21,.7),"#bb8840",.055);
        }
      } else if(Object.hasOwn(atoms.names,k)&&k!=="TL"){
        atoms.device(k,{pt,poly,line,block,disk,d,top,front:k==="ATOMS"});
      } else if(k==="F"){
        // A virtual focus narrows the beam without introducing a physical optic.
      } else if(k==="OL"||k==="CL"||k==="CELL"||k==="CRYSTAL"){
        detail(n,pt,block,top,poly,line);
      } else if(transparent.includes(k)) {
        const lens=k==="L"||k==="TL", r=n.radius||(lens?.79:.54);
        const tint=k==="QWP"?"#f4c466":k==="HWP"?"#6ccedf":"#a9d7fa";
        const surface=(theta)=>point(p,d,Math.sin(theta)*.12,r*Math.cos(theta),r*Math.sin(theta));
        if(top && lens) {
          poly(Array.from({length:48},(_,i)=>surface(Math.PI*i/24)),tint,rim,.028,.76);
          line(point(p,d,-.03,-r*.62,0),point(p,d,-.03,r*.45,0),"#ffffff",.028,.45);
        }else {
          disk(d,.052,r,tint,rim,.025,.42);
          disk(d,-.04,r,tint,rim,.028,.38);
          disk(d,-.04,r*.91,"none","#f6fdff",.018,.88);
          // Specular glass highlight glint across curved lens / waveplate surface.
          if(!top)line(point(p,d,-.04,-r*.38,r*.54),point(p,d,-.04,r*.28,-r*.46),"#ffffff",.058,.48);
        }
      }
      if(n.dim)commands.push("</g>");
      commands.push("</g>");
      const half=k==="ATOMS"?1.34:k==="SLM"?1.04:k==="F"?.1:k==="OL"||k==="CL"?1:n.box?(k==="LASER"?1.05:.76):k==="AOM"?.61:.63;
      n.clearance=n.radius||(k==="ATOMS"?1.36:k==="SLM"?1.09:k==="F"?.4:k==="OL"||k==="CL"?1.03:k==="LASER"?1.02:n.box?.90:.83);
      const high=n.clearance-.05;
      obstacles.push([n.anchor[0]-half,n.anchor[1]-high,n.anchor[0]+half,n.anchor[1]+high]);
    }
    glows.forEach(draw=>draw());
    arrows.forEach(draw=>draw());
    // Data passes below the optical assembly. The lane follows the geometry.
    const bottom=y1;
    signals.forEach(({a,via,b},index)=>{
      const A=a.anchor,B=b.anchor,y=bottom+2.2+index*2.3;
      const x=(A[0]+B[0])/2, w=Math.max(.78,font*via.length*.36),h=Math.max(.43,font*.81);
      const ink="#344a60";
      if(Math.abs(A[0]-B[0])<2*w+1)warnings.push(via+" 的反馈线空间不足，请拉开端点");
      const trace=(from,to)=>{
        const start=[from[0],from[1]+.99],end=[to,y],bend=[start[0],y];
        let prev=start;
        for(let i=1;i<=30;i++){
          const u=i/30,p=mix(mix(start,bend,u),mix(bend,end,u),u);
          if(i%3!==0)line(prev,p,ink,.041);
          obstacles.push([p[0]-.08,p[1]-.08,p[0]+.08,p[1]+.08]);
          prev=p;
        }
      };
      const sign=Math.sign(B[0]-A[0])||1;
      trace(A,x-sign*w);trace(B,x+sign*w);
      poly([[x-w,y-h],[x+w,y-h],[x+w,y+h],[x-w,y+h]],ink,ink,.025);
      if(via.toUpperCase()==="PC"){
        line([x,y+h],[x,y+h+.26],ink,.15);
        line([x-.42,y+h+.27],[x+.42,y+h+.27],ink,.09);
        poly([[x-w+.065,y-h+.065],[x+w-.065,y-h+.065],[x+w-.065,y+h-.065],[x-w+.065,y+h-.065]],"#40738d");
      }
      poly([[x-sign*w,y],[x-sign*(w+.29),y-.15],[x-sign*(w+.29),y+.15]],ink);
      poly([[B[0],B[1]+.94],[B[0]-.15,B[1]+1.26],[B[0]+.15,B[1]+1.26]],ink);
      if(options.labels!==false)texts.push({text:via,x,y:y+font*.33,size:font,color:"#ffffff"});
      obstacles.push([x-w,y-h,x+w,y+h]);
    });
    // Choose a nearby label position using the projected devices, rays and earlier text.
    function overlap(a,b){
      if(a[2]<=b[0]||a[0]>=b[2]||a[3]<=b[1]||a[1]>=b[3])return 0;
      return (Math.min(a[2],b[2])-Math.max(a[0],b[0]))*(Math.min(a[3],b[3])-Math.max(a[1],b[1]));
    }
    const occupied=[...obstacles];
    let labelOverlap=0,labelOffset=0;
    for(const e of edges){
      const len=norm(sub(e.a.center,e.b.center)), steps=Math.ceil(len/.22);
      for(let i=1;i<steps;i++){
        const [x,y]=mix(e.a.center,e.b.center,i/steps);
        occupied.push([x-.14,y-.16,x+.14,y+.16]);
      }
    }
    if(options.projection && !top) for(const e of edges){
      const a=project(e.a.pos,-1.17),b=project(e.b.pos,-1.17),steps=Math.ceil(norm(sub(a,b))/.16);
      for(let i=0;i<=steps;i++){
        const [x,y]=mix(a,b,i/steps);occupied.push([x-.06,y-.06,x+.06,y+.06]);
      }
    }
    if(options.labels!==false) for(const n of sorted){
      const lines=options.detail?n.text.slice(0,1):n.text;
      const scripted=lines.some(s=>/[_^]\{[^{}]+\}/.test(s));
      const fs=font, fl=fs*(scripted?1.46:1.16);
      const w=Math.max(...lines.map(s=>[...s].reduce((a,c)=>a+(/[^\x00-\xff]/.test(c)?1:/[MW]/.test(c)?.91:/[A-Z]/.test(c)?.72:/[il .]/.test(c)?.31:.57),0)))*fs+Math.max(.18,.42*fs);
      const h=fl*lines.length;
      let best,score=Infinity;
      for(const gap of [.0,.36,.76,1.2,1.75,2.3,2.9])for(const [i,j] of [[0,-1],[0,1],[-1,0],[1,0],[.35,-1],[-.35,-1],[.35,1],[-.35,1],[.72,-1],[-.72,-1],[.72,1],[-.72,1]]){
        // Candidate costs are non-negative, so stop as soon as a position
        // cannot beat the current best. This also speeds up live module previews.
        const displacement=gap*1.3+Math.abs(i)*.28+(j===1?.1:0);
        if(displacement>=score)continue;
        const x=n.anchor[0]+i*(.75+gap+w/2),y=n.anchor[1]+j*(n.clearance+gap+h/2);
        const box=[x-w/2,y-h/2,x+w/2,y+h/2];
        let cost=displacement;
        for(const obstacle of occupied){
          cost+=overlap(box,obstacle)*140;
          if(cost>=score)break;
        }
        if(cost<score){score=cost;best={x,y,box,gap}}
      }
      const {x,y,box}=best;
      if(options.audit){
        labelOverlap+=occupied.reduce((sum,b)=>sum+overlap(box,b),0)/(font*font);
        labelOffset+=(best.gap/font)**2;
      }
      occupied.push(box);bound(box.slice(0,2));bound(box.slice(2));
      lines.forEach((text,i)=>texts.push({text,x,y:y-h/2+fs*(scripted?1.06:.86)+i*fl,size:fs*(i?.82:1),sub:i>0,color:n.dim?"#96a5b2":i?"#4d6277":"#162f47"}));
    }
    const waves=[...new Set(edges.map(e=>e.lambda))];
    if(showRoles||maps.length){
      atoms.footer({maps:options.maps===false?[]:maps,channels:shownChannels,
        showLabels:options.labels!==false,font,bounds:[x0,y1,x1],poly,line,texts,bound});
    }else if(waves.length>1&&options.labels!==false){
      const item=font*6.6,y=y1+font*1.85;
      const center=(x0+x1)/2;
      for(const [i,wl] of waves.entries()){
        const x=center+(i-(waves.length-1)/2)*item;
        line([x-2.74*font,y],[x-1.32*font,y],hue(wl),font*.3);
        texts.push({text:wl+" nm",x:x+.98*font,y:y+.32*font,size:font*.95,color:ink});
        bound([x+3*font,y+.51*font]);
      }
    }
    // Dense lens prescriptions belong in a key, outside the ray geometry.
    // Keep labels and specifications in the same editable DSL line.
    if(options.detail && options.labels!==false){
      const entries=nodes.filter(n=>n.text.length>1).map(n=>n.text.join("   "));
      if(entries.length){
        const fs=font*.96,span=x1-x0,base=y1+.78*font;
        const measure=t=>[...t].reduce((s,c)=>s+(/[^\x00-\xff]/.test(c)?1:/[MW]/.test(c)?.92:/[A-Z_]/.test(c)?.72:/[il .]/.test(c)?.31:.57),0)*fs;
        const maxEntry=Math.max(...entries.map(measure));
        const cols=entries.length>1 && maxEntry+.8*fs<span/2?2:1;
        const start=x0,column=span/cols;
        line([start,base],[x1,base],"#c8d7e1",.035*font);
        entries.forEach((text,i)=>{
          const x=start+(i%cols)*column,y=base+1.52*fs*(1+Math.floor(i/cols));
          texts.push({text,x,y,size:fs,left:true,color:"#38536a"});
          bound([x+measure(text),y+.35*fs]);
        });
      }
    }
    const margin=Math.max(.5,font*1.5);
    const W=x1-x0+2*margin,H=y1-y0+2*margin;
    for(const t of texts){
      if(!/[_^]\{[^{}]+\}/.test(t.text))continue;
      t.runs=labelRuns(t.text);
      t.text=t.runs.map(run=>run.text).join("");
    }
    if(texts.some(t=>t.size*width*72/(25.4*W)<6.2))warnings.push("存在小于 6.2 pt 的文字，建议增大成图宽度或缩短标签");
    const view=[x0-margin,y0-margin,W,H].map(fmt);
    const audit={overlap:labelOverlap,offset:labelOffset};
    if(measureOnly)return {width,height:width*H/W,warnings,view,texts,audit};
    const body=commands.join("\n");
    const lettering=texts.map(t=>`<text x="${fmt(t.x)}" y="${fmt(t.y)}" text-anchor="${t.left?"start":"middle"}" xml:space="preserve" font-family="Arial, Helvetica, sans-serif" font-size="${fmt(t.size)}" fill="${t.color}">${svgLabel(t)}</text>`).join("\n");
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${fmt(width*H/W)}mm" viewBox="${view.join(" ")}"><rect x="${view[0]}" y="${view[1]}" width="${view[2]}" height="${view[3]}" fill="white"/>\n${body}\n${lettering}\n</svg>`;
    return {...(options.audit?{audit}:{}),svg,width,height:width*H/W,count:sorted.filter(n=>n.type!=="F").length,segments:shown.length,warnings,view,texts,maps,channels,showRoles,hasFan};
  }
  function measure(source,options){return render(source,{...options,audit:true},true)}
  return {examples,parse,render,measure,atoms};
})();
if(typeof module!=="undefined")module.exports=Optics;
