// Neutral-atom schematics. Color encodes function, not wavelength or optical power.
"use strict";
const AtomOptics = (() => {
  const roles = {
    trap:    ["Static traps", "静态光镊", "#ce4154"],
    move:    ["Transport", "移动光镊", "#e88918"],
    read:    ["Fluorescence", "荧光读出", "#008d80"],
    cool:    ["Cooling", "冷却光", "#2876cd"],
    address: ["Local Raman", "局域拉曼", "#7c4bd5"],
    global:  ["Global Raman", "全局拉曼", "#137fb7"],
    blue:    ["Rydberg blue", "里德堡蓝光", "#355bde"],
    ir:      ["Rydberg IR", "里德堡红外", "#ca4b9e"],
    pump:    ["Optical pumping", "光抽运", "#ab6413"],
    repump:  ["Repump", "再抽运", "#779429"],
    shield:  ["Shielding", "屏蔽光", "#5748a5"],
  };
  const names = {ATOMS:"Atoms",AODX:"AOD X",AODY:"AOD Y",SCMOS:"sCMOS",TL:"Tube lens",
    WDM:"WDM",FA:"Fiber array",SHAPER:"Shaper",EOM:"EOM"};
  // Each entry is plain editor input. No pixel coordinates are stored in the presets.
  const examples = {
    "光镊阵列与原子重排": [852, `852 trap: Laser1 > HWP1 > SLM v2.5 L1 v2.5 F v2.5 L2 v2.5 PBS > DM > OL >4 Atoms
852 move: Laser2 > AODX > AODY > HWP2 > PBS > DM > OL >4 Atoms
780 read: Atoms <4 OL < DM v3.6 M < Filter < TL < sCMOS

Laser1 = Static
Laser2 = Moving
Atoms = Rb-87
@sites Loaded | o..o.oo/.oo.o../o..o.oo/..o....
@sites Rearranged | ......./.oooooo/.oooooo/.......`, {top:true}],
    "里德堡双光子激发": [420, `420 blue: Laser1 > AOM1 > Shaper1 > L1@.38 >4 Atoms@.31
1013 ir: Laser2 < AOM2 < Shaper2 < L2@.38 <4 Atoms@.31
852 trap: Laser3 > AODX > AODY > M ^3 OL ^4 Atoms@.05

Laser1 = 420 nm
Laser2 = 1013 nm
Laser3 = Tweezers
Atoms = Rb-87
Shaper1 = Flat top
Shaper2 = Flat top
@sites Storage | oooooooo/oooooooo
@sites Gate zone | **-**-**/**-**-**
@sites Readout | o.o.oo.o/oo.o.oo.`, {top:true}],
    "局域与全局拉曼寻址": [795, `795 address: Laser1 > EOM > BS > AODX > AODY > DM > OL >4 Atoms@.05
795 global: Laser1 > EOM > BS ^4 M1 >4 AOM >4 Shaper >4 L1@.38 >4 M2@.38 v4 Atoms@.38
852 trap: Laser3 > HWP > SLM ^2.5 L2 ^2.5 F ^2.5 L3 ^2.5 DM > OL >4 Atoms@.04

Laser1 = Raman pair
Laser3 = Tweezers
Atoms = Rb-87
@sites Global | ********/********/********
@sites Local | oooooooo/oo*ooo*o/oooooooo`, {top:true}],
    "光纤阵列寻址与读出": [830, `830 trap: Laser1 > AOM1 > WDM > FA@.055 > L1 > DM > OL >4 Atoms
795 address: Laser2 > AOM2 > M1 ^4 WDM > FA@.055 > L1 > DM > OL >4 Atoms
780 read: Atoms <4 OL < DM v4 M2 > Filter > TL > sCMOS

Laser1 = Trapping
Laser2 = Raman pair
Atoms = Rb-87
@sites Register | ooo-oo/oo-ooo
@sites Addressed | o*o-oo/oo-*oo`, {top:true}],
    "对射冷却与荧光成像": [780, `780 cool: Laser1@.42 > AOM1@.42 > QWP1@.42 >4 Atoms@.42
780 cool: Laser2@.42 < AOM2@.42 < QWP2@.42 <4 Atoms@.42
852 trap: Laser3 > AODX > AODY > DM ^3 OL ^4 Atoms@.04
780 read: Atoms v4 OL v3 DM v3 M > Filter > TL > sCMOS

Laser1 = Cooling
Laser2 = Cooling
Laser3 = Tweezers
Atoms = Rb-87
@sites Detection | oo.o.o.o/.ooo.o../oo.ooo.o`, {top:true}]
  };

  function parseMap(s,row,fail,strehl=false){
    const match=/^@sites\s+([^|]{1,30})\|\s*([o.*\/-]+)$/i.exec(s);
    if(!match||!match[1].trim())fail("阵列写作 @sites Title | oo./.o*，只用 o . * -");
    const rows=match[2].toLowerCase().split("/");
    if(rows.some(r=>!r.length||r.length!==rows[0].length))fail("阵列各行须有相同的列数");
    if(rows.length>16||rows[0].length>24)fail("单幅位点图最多 16 行、24 列");
    const cells=rows.join("");
    if(!/[o.*]/.test(cells))fail("位点图至少需要一个光阱，用 . 表示空位");
    const map={title:match[1].trim(),row,rows,sites:cells.replaceAll("-","").length};
    if(strehl)return {...map,strehl:true,passed:(cells.match(/o/g)||[]).length};
    const occupied=(cells.match(/[o*]/g)||[]).length,selected=(cells.match(/\*/g)||[]).length;
    return {...map,occupied,selected};
  }
  function cycleSite(source,map,r,c){
    const lines=source.split(/\r?\n/),seq=map.sites===1&&map.rows[r][c]==="*" ? ".o*" : ".o*-";
    const grid=map.rows.slice(),cells=[...grid[r]];
    cells[c]=seq[(seq.indexOf(cells[c])+1)%seq.length];
    grid[r]=cells.join("");
    lines[map.row]=lines[map.row].replace(/(\|\s*)[o.*\/-]+/i,(_,left)=>left+grid.join("/"));
    return lines.join("\n");
  }
  function otsuThreshold(values){
    const sorted=values.slice().sort((a,b)=>a-b);
    const n=sorted.length;
    if(n<2||sorted[0]===sorted[n-1])return sorted[0]??0;
    let bestT=(sorted[0]+sorted[n-1])/2, bestVar=-1;
    let sumAll=0;
    for(const v of sorted)sumAll+=v;
    let sumB=0;
    for(let i=0;i<n-1;i++){
      sumB+=sorted[i];
      if(sorted[i]===sorted[i+1])continue;
      const wB=i+1, wF=n-wB;
      const mB=sumB/wB, mF=(sumAll-sumB)/wF;
      const between=wB*wF*(mB-mF)*(mB-mF);
      if(between>bestVar){bestVar=between;bestT=(sorted[i]+sorted[i+1])/2;}
    }
    return bestT;
  }
  function matrixToMap(title,matrix,opts={}){
    if(!Array.isArray(matrix)||!matrix.length||!matrix.every(r=>Array.isArray(r)&&r.length===matrix[0].length&&r.length>0))
      throw Error("实验矩阵必须为非空矩形二维数组");
    if(matrix.length>16||matrix[0].length>24)throw Error("单幅实验矩阵最多 16 行、24 列");
    const nums=[];
    let hasAnalog=false;
    for(const row of matrix){
      for(const v of row){
        if(typeof v==="number"&&Number.isFinite(v)){
          if(v>=0)nums.push(v);
          if(v>1||(v>0&&v<1))hasAnalog=true;
        }
      }
    }
    const explicitT=opts.threshold!=null&&opts.threshold!==""&&Number.isFinite(Number(opts.threshold))?Number(opts.threshold):null;
    const thr=explicitT!=null?explicitT:(hasAnalog?otsuThreshold(nums):0.5);
    const binarized=explicitT!=null||hasAnalog;
    const rows=matrix.map(row=>row.map(v=>{
      if(v==null||v==="")return "-";
      if(typeof v==="string"){
        const s=v.trim().toLowerCase();
        if(["o",".","*","-"].includes(s))return s;
        if(["true","yes","atom"].includes(s))return "o";
        if(["false","no","empty"].includes(s))return ".";
        if(["nan","null","none","na"].includes(s))return "-";
        const num=Number(s);
        if(Number.isFinite(num))return num<0?"-":(num>=thr?"o":".");
        throw Error("无法识别的矩阵单元："+v);
      }
      if(typeof v==="boolean")return v?"o":".";
      if(typeof v==="number"){
        if(!Number.isFinite(v)||v<0)return "-";
        return v>=thr?"o":".";
      }
      throw Error("不支持的矩阵单元类型");
    }).join(""));
    const cleanTitle=String(title||"Loaded").replace(/\|/g," ").trim().slice(0,30)||"Loaded";
    const line="@sites "+cleanTitle+" | "+rows.join("/");
    const parsed=parseMap(line,0);
    return {...parsed,line,thresholdUsed:binarized?thr:null,binarized};
  }
  function parseOccupancyMatrix(text,opts={}){
    const raw=String(text||"").replace(/^\uFEFF/,"").trim();
    if(!raw)throw Error("导入内容为空");
    const fallbackTitle=opts.title||"Loaded";
    if(raw.startsWith("{")||raw.startsWith("[")){
      let data;
      try{data=JSON.parse(raw);}catch(e){throw Error("JSON 解析失败："+e.message);}
      const effOpts={...opts};
      if(data&&!Array.isArray(data)&&data.threshold!=null&&effOpts.threshold==null)effOpts.threshold=data.threshold;
      const out=[];
      let targetMask=null;
      if(Array.isArray(data)){
        if(Array.isArray(data[0])){
          out.push(matrixToMap(fallbackTitle,data,effOpts));
        }else if(data.every(item=>item&&Array.isArray(item.matrix))){
          for(const item of data.slice(0,4))out.push(matrixToMap(item.title||fallbackTitle,item.matrix,effOpts));
        }else throw Error("JSON 数组须为二维矩阵或 [{title, matrix}]");
      }else if(data&&typeof data==="object"){
        if(Array.isArray(data.target))targetMask=data.target;
        if(Array.isArray(data.maps)){
          for(const item of data.maps.slice(0,4))out.push(matrixToMap(item.title||fallbackTitle,item.matrix||item.grid,effOpts));
        }else{
          const known=[["loaded","Loaded"],["rearranged","Rearranged"],["local","Local"],["readout","Readout"],["matrix",fallbackTitle],["occupancy",fallbackTitle]];
          for(const [k,label] of known){
            if(Array.isArray(data[k])&&out.length<4)out.push(matrixToMap(label,data[k],effOpts));
          }
        }
        if(!out.length)throw Error("JSON 中未找到 loaded / rearranged / matrix / maps 字段");
      }
      return {maps:out,targetMask,thresholdUsed:out.find(m=>m.binarized)?.thresholdUsed??null,binarized:out.some(m=>m.binarized)};
    }
    const lines=raw.split(/\r?\n/).map(l=>l.split("#")[0].trim()).filter(Boolean);
    const parseRow=line=>{
      const parts=line.includes(",")?line.split(","):line.includes("\t")?line.split("\t"):line.split(/\s+/);
      return parts.map(tok=>{
        const t=tok.trim();
        if(!t)return "";
        const n=Number(t);
        return Number.isFinite(n)?n:t;
      });
    };
    let rows=lines.map(parseRow);
    // Drop optional CSV header row if all entries are non-numeric labels other than o/./*/-
    if(rows.length>1&&rows[0].every(v=>typeof v==="string"&&!/^[o.*-]$/i.test(v)))rows=rows.slice(1);
    const map=matrixToMap(fallbackTitle,rows,opts);
    return {maps:[map],targetMask:null,thresholdUsed:map.thresholdUsed,binarized:map.binarized};
  }
  function occupancyStats(maps,targetMask=null){
    if(!Array.isArray(maps))return null;
    maps=maps.filter(m=>!m.strehl);
    if(!maps.length)return null;
    const perMap=maps.map(m=>({
      title:m.title,
      rows:m.rows.length,
      cols:m.rows[0].length,
      occupied:m.occupied,
      selected:m.selected,
      sites:m.sites,
      loadingRate:m.sites>0?m.occupied/m.sites:0,
    }));
    const loaded=maps.find(m=>/loaded|init/i.test(m.title))||maps[0];
    const rearranged=maps.find(m=>/rearr|final|target/i.test(m.title))||(maps.length>=2?maps[1]:null);
    const out={
      perMap,
      loadingRate:loaded.sites>0?loaded.occupied/loaded.sites:0,
      loadedOccupied:loaded.occupied,
      loadedSites:loaded.sites,
      survivalRate:null,
      rearrangementFidelity:null,
      targetFilled:null,
      targetSites:null,
      defectFree:null,
      summary:"",
    };
    const parts=[`装载率 ${(out.loadingRate*100).toFixed(1)}% (${loaded.occupied}/${loaded.sites})`];
    if(rearranged&&rearranged!==loaded){
      if(loaded.occupied>0){
        out.survivalRate=rearranged.occupied/loaded.occupied;
        parts.push(`保留率 ${(out.survivalRate*100).toFixed(1)}% (${rearranged.occupied}/${loaded.occupied})`);
      }
      let tFilled=0, tSites=0;
      const R=rearranged.rows.length, C=rearranged.rows[0].length;
      if(Array.isArray(targetMask)&&targetMask.length===R&&targetMask.every(r=>Array.isArray(r)&&r.length===C)){
        for(let r=0;r<R;r++)for(let c=0;c<C;c++){
          const want=Boolean(targetMask[r][c]&&targetMask[r][c]!=="."&&targetMask[r][c]!=="-");
          if(want){tSites++;if(rearranged.rows[r][c]==="o"||rearranged.rows[r][c]==="*")tFilled++;}
        }
      }else{
        // Infer compact target bounding box from occupied sites in rearranged frame.
        let r0=R,r1=-1,c0=C,c1=-1;
        for(let r=0;r<R;r++)for(let c=0;c<C;c++){
          if(rearranged.rows[r][c]==="o"||rearranged.rows[r][c]==="*"){
            if(r<r0)r0=r;if(r>r1)r1=r;if(c<c0)c0=c;if(c>c1)c1=c;
          }
        }
        if(r1>=r0&&c1>=c0){
          for(let r=r0;r<=r1;r++)for(let c=c0;c<=c1;c++){
            if(rearranged.rows[r][c]!=="-"){
              tSites++;
              if(rearranged.rows[r][c]==="o"||rearranged.rows[r][c]==="*")tFilled++;
            }
          }
        }
      }
      if(tSites>0){
        out.targetFilled=tFilled;
        out.targetSites=tSites;
        out.rearrangementFidelity=tFilled/tSites;
        out.defectFree=tFilled===tSites;
        parts.push(`重排填充 ${(out.rearrangementFidelity*100).toFixed(1)}% (${tFilled}/${tSites}${out.defectFree?" · 无缺陷":""})`);
      }
    }
    out.summary=parts.join(" · ");
    return out;
  }
  function applyImportedMaps(source,importedMaps){
    if(!Array.isArray(importedMaps)||!importedMaps.length)return source;
    const lines=String(source||"").split(/\r?\n/);
    const existingIdx=[];
    lines.forEach((l,i)=>{if(/^\s*@sites\b/i.test(l))existingIdx.push(i);});
    if(importedMaps.length>1||!existingIdx.length){
      const kept=lines.filter(l=>!/^\s*@sites\b/i.test(l));
      while(kept.length&&!kept.at(-1).trim())kept.pop();
      return [...kept,...importedMaps.slice(0,4).map(m=>m.line)].join("\n");
    }
    const incoming=importedMaps[0];
    const matchIdx=existingIdx.find(i=>new RegExp("^\\s*@sites\\s+"+incoming.title.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\s*\\|","i").test(lines[i]));
    if(matchIdx!=null){
      lines[matchIdx]=incoming.line;
      return lines.join("\n");
    }
    if(existingIdx.length<4){
      lines.splice(existingIdx.at(-1)+1,0,incoming.line);
      return lines.join("\n");
    }
    lines[existingIdx[0]]=incoming.line;
    return lines.join("\n");
  }
  function channels(edges,wave,hue){
    const channels=new Map(),bySpan=new Map();
    const aodTraps=new Set(edges.filter(e=>e.role==="trap"&&[e.a,e.b].some(n=>n.type.startsWith("AOD"))).map(e=>e.wave??wave));
    for(const e of edges){
      e.lambda=e.wave??wave;
      e.channel=(e.role||"wave")+"-"+e.lambda;
      const role=e.role==="trap"&&aodTraps.has(e.lambda)
        ?["AOD tweezers","AOD 光镊",roles.trap[2]]:roles[e.role];
      e.color=role?role[2]:hue(e.lambda);
      if(!channels.has(e.channel)){
        channels.set(e.channel,{id:e.channel,wave:e.lambda,role:e.role,
          title:(role?role[0]+"  ":"")+e.lambda+" nm",zh:(role?role[1]+" ":"")+e.lambda+" nm",color:e.color});
      }
      const key=[e.a.id,e.b.id].sort().join("/");
      if(!bySpan.has(key))bySpan.set(key,[]);
      const group=bySpan.get(key);
      if(group.some(f=>e.a===f.a&&f.channel===e.channel))
        throw Error(e.a.id+" 到 "+e.b.id+" 的同波长光段重复");
      group.push(e);
    }
    for(const e of edges){
      // Broad counter-propagating beams illuminate the same region, even if
      // their center lines both end at the central atom in the path notation.
      e.crossesArray=e.b.type==="ATOMS"&&e.rb>.2&&edges.some(f=>
        f.b===e.b&&f.rb>.2&&f.d[0]*e.d[0]+f.d[1]*e.d[1]<-.9999);
    }
    for(const group of bySpan.values()){
      const order=Array.from(channels.keys()).filter(k=>group.some(e=>e.channel===k));
      for(const e of group){
        e.layer=order.indexOf(e.channel);
        e.layers=order.length;
        e.roleLanes=order.length>1&&group.some(f=>f.role);
        e.reversed=group.some(f=>f.a===e.b&&(!e.roleLanes||e.channel===f.channel));
      }
    }
    return [...channels.values()];
  }

  function device(k,{pt,poly,line,block,disk,d,center,top,front}){
    if(k==="ATOMS"){
      // Optical cross-section of a vacuum cell. The site map below is a separate plane.
      const corners=(t,h,z=0)=>[pt(-t,-h,z),pt(t,-h,z),pt(t,h,z),pt(-t,h,z)];
      if(front){
        if(!top){
          const base=corners(.83,1.02,-.61),lid=corners(.83,1.02,.61);
          // Front translucent walls + crisp specular diagonal glass sheen over internal beams.
          poly([base[1],base[2],lid[2],lid[1]],"#d5eefc","#6b96b8",.018,.18);
          poly([base[2],base[3],lid[3],lid[2]],"#b6dff5","#6b96b8",.018,.14);
          poly(lid,"#effbff","#709ab7",.024,.30);
          poly([pt(-.58,.72,.61),pt(-.22,.72,.61),pt(.32,-.72,.61),pt(-.04,-.72,.61)],"#ffffff","none",0,.34);
          poly(corners(.70,.88,.61),"none","#ffffff",.024,.78);
          for(let i=0;i<4;i++)line(base[i],lid[i],"#6087a5",.022,.62);
        }
        const ring=(p,r)=>Array.from({length:28},(_,i)=>[p[0]+Math.cos(i*Math.PI/14)*r,p[1]+Math.sin(i*Math.PI/14)*r]);
        for(const i of [-2,-1,0,1,2]){
          const p=pt(0,i*.30);
          poly(ring(p,.21),"#f4a82a","none",0,.12);
          poly(ring(p,.145),"#f0a42b","none",0,.28);
          poly(ring(p,.098),"#ffd269","#714b14",.021);
          poly(ring([p[0]-.028,p[1]-.025],.042),"#fffcde");
        }
        return;
      }
      if(!top){
        const base=corners(.83,1.02,-.61),lid=corners(.83,1.02,.61);
        poly(base,"#a5d5ed","#7196b6",.022,.42);
        poly([base[0],base[1],lid[1],lid[0]],"#96cce8","#6b96b8",.018,.26);
        poly([base[3],base[0],lid[0],lid[3]],"#c8e7f8","#6b96b8",.018,.22);
      }else{
        poly(corners(.83,1.02),"#e5f5fb","#709ab7",.025,.52);
        poly(corners(.68,.88),"none","#9dbfd3",.02);
        for(const side of [-1,1]){
          line(pt(side*.76,-.87),pt(side*.76,.87),"#5c92af",.065,.84);
          line(pt(side*.74,-.85),pt(side*.74,.85),"#eaffff",.026);
        }
      }
    }else if(k==="AODX"||k==="AODY"||k==="EOM"){
      const x=k==="AODX";
      block(-.58,.58,.44,.38,k==="EOM"?["#547382","#34586d","#183f52"]:["#b44d4a","#863133","#642328"]);
      const h=x?-.45:.45;
      for(let i=-3;i<=3;i++)line(pt(i*.11,-.30,.39),pt(i*.11,.30,.39),"#ffffff",.024,.44);
      line(pt(-.50,.38,.39),pt(.50,.38,.39),"#ffffff",.022,.28);
      line(pt(-.2,h,.3),pt(-.2,1.48*h,.3),"#98632a",.162);
      line(pt(-.21,h,.32),pt(-.21,1.45*h,.32),"#ffce76",.068);
    }else if(k==="WDM"){
      block(-.62,.62,.4,.3,["#486580","#2e435e","#223348"]);
      const point=(t,h)=>pt(t,h,.32);
      line(point(-.5,.02),point(.5,.02),"#e7f4ff",.052);
      line(point(-.15,-.38),point(.11,.02),"#e7f4ff",.052);
    }else if(k==="FA"){
      block(-.42,.42,.57,.42,["#e2ebf4","#7495af","#527595"]);
      for(let j=-2;j<=2;j++){
        line(pt(-.36,j*.2,.43),pt(.36,j*.2,.43),"#3a5e80",.12);
        line(pt(-.36,j*.2,.44),pt(.36,j*.2,.44),"#a6e0ee",.052);
      }
    }else if(k==="SHAPER"){
      for(const u of [-.18,0,.18])disk(d,u,.57,"#d7d4fa","#6076ab",.028,.79);
    }
  }

  function footer({maps,channels,showLabels,font,bounds,poly,line,texts,bound}){
    const [l,t,r]=bounds,mid=(l+r)/2;
    const span=Math.max(r-l,22*font);
    let y=t+font*1.15;
    const label=(text,x,y,size=font,color="#243c55")=>{
      if(!showLabels)return;
      texts.push({text,x,y,size,color});
      const w=[...text].reduce((a,c)=>a+(/[^\x00-\xff]/.test(c)?1:.58),0)*size;
      bound([x-w/2,y-size]);bound([x+w/2,y+size*.3]);
    };
    const circle=(x,y,r,color,s="none",w=0)=>poly(Array.from({length:22},(_,i)=>
      [x+r*Math.cos(i*Math.PI/11),y+r*Math.sin(i*Math.PI/11)]),color,s,w);
    function dot(x,y,kind,size){
      if(kind==="-")return;
      if(kind==="*")circle(x,y,.42*size,"#fff4da","#cc741d",size*.078);
      circle(x,y,(kind==="."?.22:.232)*size,kind==="."?"#ffffff":"#204966",
        kind==="."?"#8ba4b8":"#133c59",size*.055);
    }
    if(showLabels){
      const rows=[[]];
      let total=0;
      for(const ch of channels){
        const w=(ch.title.length*.53+4.2)*font;
        if(total+w>span&&total){rows.push([]);total=0}
        rows.at(-1).push({ch,w});total+=w;
      }
      for(const row of rows){
        let x=mid-row.reduce((s,item)=>s+item.w,0)/2;
        for(const {ch,w} of row){
          line([x+.65*font,y],[x+2.6*font,y],ch.color,.30*font);
          label(ch.title,x+w/2+1.35*font,y+.32*font,font*.95);
          x+=w;
        }
        y+=font*1.55;
      }
    }
    if(!maps.length)return;
    const width=span/maps.length;
    const pitch=Math.min(1.28*font,...maps.map(m=>(width-font*(maps.length>1?1.95:1.3))/m.rows[0].length));
    const height=Math.max(...maps.map(m=>m.rows.length))*pitch;
    const split=maps.some(m=>(m.title.length+13)*.56*font>width-font);
    const gridY=y+(showLabels?(split?3.64:2.5):.8)*font;
    const flow=/^(Loaded,Rearranged(?:,Local|,Gate)?|Storage,Gate zone,Readout)$/i.test(maps.map(m=>m.title).join(","));
    line([mid-span/2,y],[mid+span/2,y],"#c5d5df",.05*font);
    maps.forEach(({rows,title,occupied,selected,sites,strehl,passed},i)=>{
      const x=mid+width*(i-(maps.length-1)/2);
      const stat=strehl?passed+"/"+sites+" ≥0.80":selected?selected+" selected":occupied+"/"+sites;
      const caption=split?title:title+"   "+stat;
      const units=[...caption].reduce((a,c)=>a+(/[^\x00-\xff]/.test(c)?1:.55),0);
      label(caption,x,y+1.58*font,Math.min(font,(width-font*.6)/units));
      if(split)label(stat,x,y+2.74*font,font*.96,"#476277");
      for(let j=0;j<rows.length;j++)for(let k=0;k<rows[j].length;k++){
        dot(x+(k-(rows[j].length-1)/2)*pitch,gridY+height/2+(j-(rows.length-1)/2)*pitch,rows[j][k],pitch);
      }
      if(i&&flow){
        const a=x-width/2,b=gridY+height/2;
        line([a-.72*font,b],[a+.32*font,b],"#547793",.09*font);
        poly([[a+.73*font,b],[a+.19*font,b-.32*font],[a+.19*font,b+.32*font]],"#547793");
      }else if(i)line([x-width/2,y+.72*font],[x-width/2,gridY+height],"#d9e2e9",.05*font);
    });
    if(showLabels){
      const keys=[["o","Atom"],[".","Vacancy"],["*","Selected"]].filter(([k])=>maps.some(m=>!m.strehl&&m.rows.some(r=>r.includes(k))));
      const keyY=gridY+height+1.22*font;
      keys.forEach(([k,v],i)=>{
        const x=mid+(i-(keys.length-1)/2)*6.7*font;
        dot(x-2.25*font,keyY,k,font);
        label(v,x+.58*font,keyY+.31*font,.96*font,"#536a7d");
      });
      if(maps.some(m=>m.strehl)){
        const y=keyY+(keys.length?1.5*font:0);
        label("Strehl",mid-7.8*font,y+.31*font,.95*font);
        for(const [k,v,x] of [["o","≥0.80",-3.4],["*","0.65–0.80",2.1],[".","<0.65",7.6]]){
          dot(mid+(x-(k==="*"?2.75:2.05))*font,y,k,font);
          label(v,mid+x*font,y+.31*font,.92*font,"#536a7d");
        }
      }
    }
  }
  return {roles,names,examples,parseMap,cycleSite,parseOccupancyMatrix,occupancyStats,applyImportedMaps,channels,device,footer};
})();
if(typeof module!=="undefined")module.exports=AtomOptics;
