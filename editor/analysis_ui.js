/* Docked analysis window. Keep plotting separate from the optical calculation. */
const OpticsAnalysisUI = (() => {
  "use strict";
  const A = typeof module !== "undefined" ? require("./analysis.js") : OpticsAnalysis;
  const titles = {mtf:"标量衍射 MTF",geo:"几何 MTF",fan:"光线扇与 OPD 扇",field:"场曲与畸变"};
  const format = (v,n=4) => v==null ? "—" : !v ? "0" : Number(v.toPrecision(n)).toString();
  const blue = "#124d99", amber = "#ab4500", gray = "#607288", purple = "#693c92";
  const current = [[blue,""],[amber,"9 4"]];
  const reference = [[purple,"3 3"],["#006e70","9 3 2 3"]];
  const ideal = [[gray,"3 3"],[purple,"9 3 2 3"]];
  const signed = v=>v==null ? "—" : (v>0 ? "+" : "")+format(v,4);
  function specs(d) {
    if (d.kind==="fan") return [["横向光线像差 (µm)","归一化瞳坐标",[1,2]],["光程差 (λ)","归一化瞳坐标",[3,4]]];
    if (d.kind==="field") return [["差分焦移 (µm)","径向视场 (°)",[1,2]],["径向畸变 (µm)","径向视场 (°)",[3]]];
    return [["调制度","空间频率 (lp/mm)",d.kind==="mtf" && !d.base ? [1,2,3,4] : [1,2]]];
  }

  function plot(d,width=850,difference=false,labels=null) {
    const curName = labels?.cur || "当前", baseName = labels?.base || "基准";
    const delta = Boolean(difference && d.base), overlay = d.base && !delta;
    const panels = specs(d), stack = width<680, narrow = width<590;
    const w = Math.max(390,Math.min(1040,width));
    const pw = panels.length===2 && !stack ? w/2 : w;
    const ph = 198, header = narrow ? 63 : 43;
    const h = header + ph*(stack ? panels.length : 1);
    const f = d.field;
    const suffix = delta ? " · Δ "+curName+" − "+baseName : overlay ? " · "+(labels ? curName+" vs "+baseName : "基准对比") : "";
    const title = titles[d.kind]+"   ·   "+d.nm+" nm   ·   ("+format(f.x)+"°, "+format(f.y)+"°)"+suffix;
    const pupil = "EPD "+format(d.epd)+" mm   ·   "+(d.apodization==="uniform" ? "均匀瞳" : "高斯瞳");
    const out = ['<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="'+title+'" font-family="Arial, Microsoft YaHei, sans-serif" font-size="12" fill="#233852">',
      '<desc>'+d.warnings.join(" · ")+'</desc>',
      '<rect width="100%" height="100%" fill="#fff"/><text x="10" y="16" font-size="13" font-weight="600">'+title+'</text>',
      '<text x="'+(narrow?10:w-10)+'" y="'+(narrow?36:16)+'" text-anchor="'+(narrow?"start":"end")+'">'+pupil+'</text>'];
    const legend = overlay ? [curName+" T",curName+" S",baseName+" T",baseName+" S"] : delta ? ["Δ 子午 T","Δ 弧矢 S"] : ["子午 T","弧矢 S"];
    if (!d.base && d.kind==="mtf") legend.push("理想 T","理想 S");
    if (!d.base && d.kind==="field") legend.push("实际 − f tan θ");
    const styles = [...current,...(overlay ? reference : ideal)];
    function stroke(i) {
      const [ink,dash] = styles[i];
      return ' stroke="'+ink+'" stroke-width="'+(i>=2 ? 1.65 : 1.95)+'"'+(dash?' stroke-dasharray="'+dash+'"':'');
    }
    legend.forEach((label,i)=>{
      const x = 11+94*i, y = header-10;
      out.push('<path d="M'+x+' '+y+'h26"'+stroke(i)+'/><text x="'+(x+31)+'" y="'+(y+4)+'">'+label+'</text>');
    });
    panels.forEach(([ylabel,xlabel,cols],panel)=>{
      const x0 = 66, x1 = pw-23, y0 = 28, y1 = ph-40;
      const series = cols.map((col,j)=>({rows:delta ? d.deltaRows : d.rows,col,style:cols.length===1&&!d.base ? 2 : j}));
      if (overlay) cols.forEach((col,j)=>series.push({rows:d.base.rows,col,style:j+2}));
      if (cols.length===4) series.unshift(...series.splice(2)); // ideals behind the measured signal
      const vs = series.flatMap(s=>s.rows.map(r=>r[s.col])).filter(v=>v!=null);
      const min = Math.min(0,...vs), max = Math.max(0,...vs);
      const pad = (max-min || 1)*0.06;
      const limit = (Math.max(-min,max) || 1)*1.05;
      const lo = delta ? -limit : d.band ? 0 : min-pad, hi = delta ? limit : d.band ? 1 : max+pad;
      const px = i=>x0+(x1-x0)*i/(d.rows.length-1);
      const py = y=>y1-(y-lo)/(hi-lo)*(y1-y0);
      const tick = (x,y,txt,anchor="middle")=>'<text x="'+x+'" y="'+y+'" text-anchor="'+anchor+'">'+txt+'</text>';
      out.push('<g transform="translate('+(stack?0:panel*pw)+' '+(header+(stack?panel*ph:0))+')">',
        tick(x0,15,(delta?"Δ ":"")+ylabel,"start"),tick((x0+x1)/2,ph-4,xlabel));
      if (overlay && cols.length===1) out.push(tick(x1,15,"蓝实线 "+curName+" · 紫虚线 "+baseName,"end"));
      const nx = pw>=650 ? 8 : 4;
      for(let i=0;i<=nx;i++) {
        const x = px((d.rows.length-1)*i/nx);
        const v = d.rows[0][0]+(d.rows.at(-1)[0]-d.rows[0][0])*i/nx;
        out.push('<path d="M'+x+' '+y0+'V'+y1+'" stroke="#d7dfe9"/>',tick(x,y1+16,format(v,d.band ? 6 : 4)));
      }
      for(let i=0;i<=4;i++){
        const v = lo+(hi-lo)*i/4, y = py(v);
        out.push('<path d="M'+x0+' '+y+'H'+x1+'" stroke="#d7dfe9"/>',tick(x0-6,y+4,format(v,3),"end"));
      }
      out.push('<rect x="'+x0+'" y="'+y0+'" width="'+(x1-x0)+'" height="'+(y1-y0)+'" fill="none" stroke="#899ab1"/>');
      if(lo<0 && hi>0) out.push('<path d="M'+x0+' '+py(0)+'H'+x1+'" stroke="'+(delta?"#5a6b82":"#97a9c0")+'"/>');
      if(d.kind==="fan") out.push('<path d="M'+px(32)+' '+y0+'V'+y1+'" stroke="#97a9c0"/>');
      // A missing point must split the trace in both overlay and difference views.
      for(const {rows,col,style} of series) {
        let line = "", pen = false;
        rows.forEach((row,i)=>{
          const v = row[col];
          if(v==null) { pen=false; return; }
          line += (pen?"L":"M")+px(i).toFixed(2)+" "+py(v).toFixed(2);
          pen = true;
        });
        const role = delta ? "delta" : rows===d.base?.rows ? "base" : style>=2 && cols.length===4 ? "ideal" : "current";
        if(line) out.push('<path data-series="'+role+'" fill="none" d="'+line+'"'+stroke(style)+'/>');
      }
      out.push('<rect class="curve-track" fill="transparent" x="'+x0+'" y="'+y0+'" width="'+(x1-x0)+'" height="'+(y1-y0)+'"/>','</g>');
    });
    return out.join("")+"</svg>";
  }

  function readout(d,i,labels=null) {
    const curName = labels?.cur || "当前", baseName = labels?.base || "基准";
    const x = d.rows[i][0];
    const at = d.kind==="fan" ? "瞳 "+format(x) : d.kind==="field" ? format(x)+"°" : format(x,6)+" lp/mm";
    function sample(row,change=false) {
      const [,t,s,u,v] = row;
      const num = change ? signed : v=>format(v,5);
      const pair = (a,b)=>"T "+num(a)+"  S "+num(b);
      if (d.kind==="field") return pair(t,s)+" µm · 畸变 "+num(u)+" µm"+(v==null ? "" : " ("+num(v)+(change ? " pp" : "%")+")");
      if (d.kind==="fan") return pair(t,s)+" µm · "+pair(u,v)+" λ";
      return pair(t,s)+(d.kind==="mtf" && !d.base ? " · 理想 "+pair(u,v) : "");
    }
    if (!d.base) return at+"   ·   "+sample(d.rows[i]);
    return at+"   "+curName+" "+sample(d.rows[i])+"   "+baseName+" "+sample(d.base.rows[i])+
      (d.band ? "   " : "\n")+"Δ "+sample(d.deltaRows[i],true);
  }

  // Snap to an actual exported frequency. Never interpolate a value for
  // display that cannot be retrieved at the same row in the CSV.
  function nearestSample(d,freq) {
    if (!d?.band || !Number.isFinite(freq) || freq<0 || freq>d.band) return null;
    return Math.round(freq/d.band*(d.rows.length-1));
  }

  function bindSeek(input,getData,pick) {
    input.oninput = ()=>{
      const index = nearestSample(getData(),input.valueAsNumber);
      if (index!=null) pick(index);
    };
    input.onkeydown = e=>{
      if (e.key==="Enter") {
        e.preventDefault();
        if (input.reportValidity()) input.blur();
      }
    };
  }

  function mountGrid($,compare,download,onPick) {
    const dialog = $("Matrix"), body = $("Rows"), sample = $("Frequency"), save = $("TableCSV");
    const preview = $("GridPreview"), previewTitle = $("GridPreviewTitle"), previewDelta = $("GridPreviewDelta");
    const previewChart = $("GridPreviewChart"), previewRead = $("GridPreviewRead");
    let items = [], curve = null, timer = 0, options = null, previewItem = null;
    const defaultOpts = () => ({
      baseLabel:"基准",
      curLabel:"当前",
      titlePrefix:"",
      hint:"点「查看」沿用此频段",
      inlineCurve:false,
      csvLabels:null,
      filePrefix:"",
      preserveNote:"",
    });
    function statusText(done,total) {
      if (!done) return "正在计算 "+items.length+" / "+total;
      const s = A.mtfSummary(items,Number(sample.value));
      const baseName = options.baseLabel, curName = options.curLabel;
      const parts = ["可比 "+s.comparable+"/"+s.total+" 组"];
      if (s.degraded>0 && s.worst) {
        parts.push("受损 "+s.degraded+" 组（最差 F"+(s.worst.fi+1)+" "+s.worst.nm+" nm Δ"+s.worst.axis+" "+signed(s.worst.delta)+"）");
      } else if (s.comparable>0) {
        parts.push("无受损视场");
      }
      parts.push("Δ = "+curName+" − "+baseName+"，仅代表此频率");
      if (options.preserveNote) parts.push(options.preserveNote);
      return parts.join(" · ");
    }
    function renderInlinePreview() {
      if (!preview) return;
      if (!previewItem?.data || !options?.inlineCurve) {
        preview.hidden = true;
        previewChart.replaceChildren();
        return;
      }
      const d = previewItem.data, i = Number(sample.value);
      const labels = {cur:options.curLabel,base:options.baseLabel};
      const f = previewItem.field;
      const angle = f.x ? "("+format(f.x)+"°, "+format(f.y)+"°)" : format(f.y)+"°";
      preview.hidden = false;
      previewTitle.textContent = "F"+(previewItem.fi+1)+" · "+angle+" · "+previewItem.nm+" nm";
      previewChart.innerHTML = plot(d,Math.max(390,Math.min(840,preview.clientWidth-16||800)),previewDelta.checked,labels);
      previewRead.textContent = readout(d,i,labels);
      const rect = previewChart.querySelector(".curve-track");
      if (rect) {
        const line = document.createElementNS("http://www.w3.org/2000/svg","path");
        line.setAttribute("class","crosshair");
        const b = rect.getBBox(), x = b.x+b.width*i/(d.rows.length-1);
        line.setAttribute("d","M"+x+" "+b.y+"v"+b.height);
        rect.parentNode.insertBefore(line,rect);
      }
    }
    function updateRows(first=0) {
      const i = Number(sample.value);
      $("FreqLabel").textContent = format(curve.rows[i][0],6)+" lp/mm";
      const summary = A.mtfSummary(items,i);
      const degradedSet = new Set(summary.degradedIndices);
      const fragment = document.createDocumentFragment();
      for(let index=first;index<items.length;index++) {
        const item = items[index];
        const tr = document.createElement("tr");
        if (degradedSet.has(index)) tr.dataset.degraded = "true";
        if (previewItem===item) tr.classList.add("selected");
        const cell = (text,span=1)=>{
          const td = document.createElement("td");
          td.textContent = text;
          td.colSpan = span;
          tr.append(td);
          return td;
        };
        const f = item.field;
        const angle = f.x ? "("+format(f.x)+"°, "+format(f.y)+"°)" : format(f.y)+"°";
        cell((item.fi+1)+" · "+angle);
        cell(item.nm);
        if (item.issue) {
          cell(item.issue,7).className = "d-warn";
        } else {
          A.mtfRow(item,i).forEach((v,k)=>{
            const change = k%3===2, td = cell(change ? signed(v) : format(v,5));
            if (change) td.dataset.sign = v>0 ? "plus" : v<0 ? "minus" : "zero";
          });
          const jump = document.createElement("button");
          jump.textContent = "查看";
          jump.dataset.item = index;
          jump.setAttribute("aria-label","查看第 "+(item.fi+1)+" 视场 "+item.nm+" nm 曲线");
          cell("").append(jump);
        }
        fragment.append(tr);
        if (item.data?.warnings.length) {
          const warning = document.createElement("tr");
          const td = document.createElement("td");
          td.className = "d-warn";
          td.colSpan = 9;
          td.textContent = item.data.warnings.join(" · ");
          warning.append(td);
          fragment.append(warning);
        }
      }
      if (first) body.append(fragment);
      else body.replaceChildren(fragment);
      if (save && !save.disabled && options) $("GridStatus").textContent = statusText(true,items.length);
      renderInlinePreview();
    }
    function reset() {
      clearTimeout(timer);
      curve = null;
      items = [];
      options = null;
      previewItem = null;
      body.replaceChildren();
      if (preview) {
        preview.hidden = true;
        previewChart.replaceChildren();
        if (previewDelta) previewDelta.checked = false;
      }
    }
    dialog.addEventListener("close",()=>{ if (!dialog.open) reset(); });
    $("Close").onclick = ()=>dialog.close();
    if ($("GridPreviewClose")) $("GridPreviewClose").onclick = ()=>{ previewItem = null; updateRows(); };
    if (previewDelta) previewDelta.onchange = ()=>renderInlinePreview();
    if ($("GridPreviewSVG")) $("GridPreviewSVG").onclick = ()=>{
      if (!previewItem?.data || !options) return;
      const d = previewItem.data, labels = {cur:options.curLabel,base:options.baseLabel};
      const suf = previewDelta.checked ? "-delta" : "-vs-"+(options.csvLabels?.base || "base");
      const name = (options.filePrefix ? options.filePrefix+"-" : "")+d.kind+"-"+d.nm+"nm-F"+(previewItem.fi+1)+suf+".svg";
      download(plot(d,850,previewDelta.checked,labels),name,"image/svg+xml;charset=utf-8");
    };
    sample.oninput = ()=>{ $("Target").value = ""; updateRows(); };
    bindSeek($("Target"),()=>curve,i=>{ sample.value=i; updateRows(); });
    body.onclick = e=>{
      const btn = e.target.closest("button[data-item]");
      if (!btn) return;
      const it = items[Number(btn.dataset.item)];
      if (options?.inlineCurve) {
        previewItem = previewItem===it ? null : it;
        updateRows();
        return;
      }
      dialog.close();
      onPick(it.fi,it.wi,it.band,Number(sample.value));
    };
    save.onclick = ()=>{
      const prefix = options?.filePrefix ? options.filePrefix+"-" : "";
      download("\ufeff"+A.mtfTableCsv(items,Number(sample.value),options?.csvLabels),
        prefix+curve.kind+"-all-"+format(curve.rows[Number(sample.value)][0],6)+"lpmm.csv","text/csv;charset=utf-8");
    };

    function open(a,ref,d,i,fi,wi,opts=null) {
      reset();
      options = {...defaultOpts(),...(opts || {})};
      curve = d;
      if ($("ColBaseT")) $("ColBaseT").textContent = options.baseLabel+" T";
      if ($("ColCurT")) $("ColCurT").textContent = options.curLabel+" T";
      if ($("ColBaseS")) $("ColBaseS").textContent = options.baseLabel+" S";
      if ($("ColCurS")) $("ColCurS").textContent = options.curLabel+" S";
      if ($("GridHint")) $("GridHint").textContent = options.hint;
      $("Target").value = "";
      $("Target").max = d.band;
      sample.max = d.rows.length-1;
      sample.value = i;
      save.disabled = true;
      $("GridTitle").textContent = options.titlePrefix+titles[d.kind]+" · 全场对比";
      $("GridBand").textContent = "统一上限 "+format(d.band,6)+" lp/mm";
      const jobs = a.fieldDefs.flatMap((_,f)=>a.wavelengths.list.map((_,w)=>[f,w]));
      dialog.showModal();
      $("TableScroll").scrollTop = 0;
      updateRows();
      const runner = options.compare || compare;
      // One optical calculation per task. A new design, close or Escape cancels
      // remaining pairs without touching the prescription or any saved data.
      function advance() {
        if (!dialog.open || curve!==d) return;
        const n = items.length, total = jobs.length;
        const ok = items.filter(it=>it.data).length;
        $("GridStatus").textContent = statusText(n===total,total);
        if (n===total) {
          save.disabled = !ok;
          return;
        }
        timer = setTimeout(()=>{
          if (!dialog.open || curve!==d) return;
          const [f,w] = jobs[n];
          items.push(f===fi && w===wi
            ? {fi,wi,kind:d.kind,band:d.band,nm:d.nm,field:d.field,data:d}
            : A.mtfCase(runner,a,ref,d.kind,f,w,d.band));
          updateRows(n);
          advance();
        },0);
      }
      advance();
    }

    function openPair(candidate,current,titleHint="") {
      if (!candidate || !current) throw Error("缺少可对比的候选或当前分析结果");
      const pairCompare = A.createComparator();
      const wi = candidate.wavelengths?.primaryIndex ?? 0;
      const radii = candidate.fieldDefs.map(f=>Math.hypot(f.x,f.y));
      const maxFi = radii.length ? radii.indexOf(Math.max(...radii)) : 0;
      const order = Array.from(new Set([maxFi,0,...candidate.fieldDefs.map((_,k)=>k)]));
      let seed = null, fi = maxFi, lastErr = "";
      for (const idx of order) {
        try {
          const d = pairCompare(candidate,current,"mtf",idx,wi,0);
          if (d.base && d.band) { seed = d; fi = idx; break; }
          lastErr = d.issue || lastErr;
        } catch (err) { lastErr = err.message; }
      }
      if (!seed) throw Error(lastErr || "当前与候选的物理孔径或视场条件不兼容，无法按同网格对比 MTF");
      const initialIndex = Math.round((seed.rows.length-1)/3);
      open(candidate,current,seed,initialIndex,fi,wi,{
        baseLabel:"当前",
        curLabel:"候选",
        titlePrefix:(titleHint ? titleHint+" · " : "")+"候选 vs 当前 · ",
        hint:"应用前预览 · 点「查看」在下方展开单场曲线",
        inlineCurve:true,
        csvLabels:{base:"current",cur:"candidate"},
        filePrefix:"candidate-vs-current",
        preserveNote:"未应用处方且不覆盖手工基准",
        compare:pairCompare,
      });
    }
    return {open,openPair,close:()=>{if(dialog.open) dialog.close();reset();}};
  }

  function mount(download) {
    const $ = id=>document.getElementById("dIQ"+id);
    const mode = $("Mode"), field = $("Field"), wave = $("Wave"), band = $("Band");
    const chart = $("Chart"), slider = $("Sample"), pane = $("Pane");
    const compare = A.createComparator();
    let last, lastRef, data, timer, prevWidth, keys = "";
    const grid = mountGrid($,compare,download,(fi,wi,max,i)=>{
      field.selectedIndex = fi;
      wave.selectedIndex = wi;
      // Lock the matrix band when navigating to a different wave or field.
      band.value = String(max);
      slider.value = i;
      refresh();
    });
    $("Grid").onclick = ()=>{
      if(data?.base && data.band)
        grid.open(last,lastRef,data,Number(slider.value),field.selectedIndex,wave.selectedIndex);
    };
    $("Delta").onchange = ()=>render();
    const difference = ()=>Boolean(data?.base && $("Delta").checked);
    function cursor(index) {
      slider.value = index;
      $("Value").textContent = readout(data,index);
      for (const rect of chart.querySelectorAll(".curve-track")) {
        let line = rect.parentNode.querySelector(".crosshair");
        if(!line) {
          line = document.createElementNS("http://www.w3.org/2000/svg","path");
          line.setAttribute("class","crosshair");
          rect.parentNode.insertBefore(line,rect);
        }
        const b = rect.getBBox(), x = b.x+b.width*index/(data.rows.length-1);
        line.setAttribute("d","M"+x+" "+b.y+"v"+b.height);
      }
    }
    function render() {
      if(!data || pane.hidden) return;
      prevWidth = chart.clientWidth;
      chart.innerHTML = plot(data,prevWidth,difference());
      cursor(Number(slider.value));
    }
    new ResizeObserver(()=>{
      if (chart.clientWidth!==prevWidth && chart.clientWidth>0) render();
    }).observe(chart);
    bindSeek($("Seek"),()=>data,cursor);
    slider.oninput = ()=>{ $("Seek").value = ""; cursor(Number(slider.value)); };
    chart.onpointermove = chart.onclick = e=>{
      if (!e.target.classList.contains("curve-track") || !data) return;
      if(e.type==="pointermove" && e.pointerType==="touch") return;
      const box = e.target.getBoundingClientRect();
      const pos = Math.max(0,Math.min(1,(e.clientX-box.left)/box.width));
      $("Seek").value = "";
      cursor(Math.round(pos*(data.rows.length-1)));
    };
    function populate(el,options,index) {
      el.replaceChildren(...options.map((v,i)=>new Option(v,String(i))));
      el.selectedIndex = index;
    }
    function refresh(a=last,ref=lastRef) {
      clearTimeout(timer);
      grid.close();
      last = a;
      lastRef = ref;
      data = null;
      $("CSV").disabled = $("SVG").disabled = true;
      $("Diff").hidden = $("Grid").hidden = true;
      if (!ref) $("Delta").checked = false;
      if (pane.hidden || !a) return;
      const token = JSON.stringify([a.fieldDefs,a.wavelengths]);
      if (token!==keys) {
        const radii = a.fieldDefs.map(f=>Math.hypot(f.x,f.y));
        const old = keys ? JSON.parse(keys) : null;
        // Preserve the physical selection after a reorder. If that value
        // was edited in place, keep watching its row instead of the primary.
        function selection(rows,before,index,props,fallback) {
          if (!before?.[index]) return fallback;
          const same = row=>props.every(k=>row[k]===before[index][k]);
          if (rows[index] && same(rows[index])) return index;
          const match = rows.findIndex(same);
          if (match>=0) return match;
          return rows.length===before.length ? index : fallback;
        }
        populate(field,a.fields.map((f,i)=>(i+1)+" · "+f.fieldLabel),
          selection(a.fieldDefs,old?.[0],field.selectedIndex,["x","y","vdx","vdy","vcx","vcy"],
            radii.indexOf(Math.max(...radii))));
        populate(wave,a.wavelengths.list.map(w=>w.nm+" nm"+(w.primary?" ★":"")),
          selection(a.wavelengths.list,old?.[1].list,wave.selectedIndex,["nm"],a.wavelengths.primaryIndex));
        keys = token;
      }
      const isMtf = ["mtf","geo"].includes(mode.value);
      $("Limit").hidden = !isMtf;
      $("Find").hidden = true;
      $("Seek").value = "";
      band.classList.toggle("long-limit",band.value.length>8);
      $("Read").hidden = true;
      chart.replaceChildren();
      $("Warn").textContent = "";
      $("Note").textContent = "正在计算…";
      timer = setTimeout(()=>{
        try {
          if (isMtf && !band.validity.valid) throw Error("请填写非负的频率上限，或留空自动设置");
          data = compare(a,ref,mode.value,field.selectedIndex,wave.selectedIndex,isMtf ? Number(band.value) : 0);
          $("Diff").hidden = !data.base;
          $("Grid").hidden = !data.base || !isMtf;
          $("Find").hidden = !isMtf;
          if (isMtf) $("Seek").max = data.band;
          const count = data.rows.length;
          if (Number(slider.max)!==count-1) {
            slider.max = count-1;
            slider.value = mode.value==="field" ? count-1 : Math.floor(count/2);
          }
          $("Read").hidden = false;
          render();
          let note;
          if (isMtf) {
            note = data.valid+"/"+data.total+" 瞳点 · "+(data.cut
              ? "标量 64×64 · 同瞳零像差参考 · 截止 T / S "+data.cut.map(v=>format(v,5)).join(" / ")+" lp/mm"
              : "几何 65×65 · 像面光线强度加权，不含衍射");
          } else note = mode.value==="fan" ? "每轴 65 点 · 相对主光线 · OPD 为主光线光程减各光线光程"
            : "沿所选方向扫至边缘 · 近主光线差分焦移，相对当前像面，向后为正 · 轴上不计算百分比";
          if (data.base) {
            const bandHint = isMtf ? " · "+(Number(band.value) ? "固定上限 " : "基准上限 ")+format(data.band,6)+" lp/mm" : "";
            const counts = isMtf ? " · 瞳点 "+data.valid+" / "+data.base.valid+"（当前 / 基准）" : "";
            note = "Δ = 当前 − 基准"+bandHint+counts+
              (data.kind==="field" ? " · 焦移以各自像面为零，pp 为百分点" : "")+
              (data.kind==="fan" ? " · 光线和 OPD 均相对各自主光线" : "");
          } else if (!ref) note += " · 设为基准后可对比";
          $("Note").textContent = note;
          $("Warn").textContent = [data.issue ? data.issue+"，仅显示和导出当前曲线" : "",...data.warnings].filter(Boolean).join(" · ");
          $("CSV").disabled = $("SVG").disabled = false;
        } catch(e) {
          data = null;
          chart.replaceChildren();
          $("Read").hidden = $("Diff").hidden = $("Grid").hidden = $("Find").hidden = true;
          $("Note").textContent = "";
          $("Warn").textContent = e.message;
        }
      },50);
    }
    for(const el of [mode,field,wave]) el.onchange = ()=>refresh();
    band.oninput = ()=>refresh();
    function save(ext) {
      if (!data) return;
      const suffix = !data.base ? "" : difference() && ext==="svg" ? "-delta" : "-vs-base";
      const name = data.kind+"-"+data.nm+"nm-F"+(field.selectedIndex+1)+suffix+"."+ext;
      if (ext==="csv") download(A.csv(data),name,"text/csv;charset=utf-8");
      else download(plot(data,850,difference()),name,"image/svg+xml;charset=utf-8");
    }
    $("CSV").onclick = ()=>save("csv");
    $("SVG").onclick = ()=>save("svg");
    return {refresh,resetSelection:()=>{ keys=""; },comparePair:grid.openPair,closeGrid:grid.close};
  }
  function lerpColor(stops, t) {
    const u = Math.max(0, Math.min(1, t));
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, c0] = stops[i], [t1, c1] = stops[i + 1];
      if (u <= t1 || i === stops.length - 2) {
        const f = t1 > t0 ? (u - t0) / (t1 - t0) : 0;
        const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
        const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
        const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
        return `rgb(${r},${g},${b})`;
      }
    }
    return "#fff";
  }
  const RDBU_STOPS = [
    [0.0, [24, 62, 138]],
    [0.25, [79, 148, 205]],
    [0.5, [246, 248, 250]],
    [0.75, [224, 118, 72]],
    [1.0, [162, 22, 34]],
  ];
  const INFERNO_STOPS = [
    [0.0, [8, 6, 24]],
    [0.22, [78, 16, 108]],
    [0.48, [169, 46, 94]],
    [0.74, [238, 121, 34]],
    [0.92, [250, 206, 84]],
    [1.0, [252, 254, 186]],
  ];

  function plotWavefrontSuite(wf, opts = {}) {
    const view = opts.view || "suite"; // "suite" | "opd" | "psf" | "zernike"
    const basisMode = opts.basis || "noll"; // "noll" | "fringe"
    const logPsf = Boolean(opts.logPsf);
    const delta = Boolean(opts.delta && wf.base);
    const width = Math.max(460, Math.min(1060, Number(opts.width) || 880));
    const single = view !== "suite";
    const h = single ? 320 : 300;
    const f = wf.field;
    const fieldTxt = f.x ? `(${format(f.x)}°, ${format(f.y)}°)` : `${format(f.y)}°`;
    const title = `2D 波前与衍射 PSF · ${wf.nm} nm · ${fieldTxt}` + (delta ? " · Δ (当前 − 基准)" : "");
    const out = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}" role="img" aria-label="${title}" font-family="Arial, Microsoft YaHei, sans-serif" font-size="11" fill="#1e3649">`,
      `<rect width="100%" height="100%" fill="#fff"/>`,
      `<text x="12" y="18" font-size="12.5" font-weight="600">${title}</text>`,
      `<text x="${width - 12}" y="18" text-anchor="end" fill="#4f6879">PV ${format(wf.pv, 3)}λ · RMS ${format(wf.rmsWeighted, 3)}λ · FFT Strehl ${wf.psf.strehl.toFixed(4)} · 主导 ${wf.dominant.name} (${signed(wf.dominant.value)}λ)</text>`,
    ];

    function drawHeatmap(x0, y0, box, grid, n, lo, hi, stops, heading, unit, drawCircle, spanInfo) {
      out.push(`<g transform="translate(${x0} ${y0})">`);
      out.push(`<text x="${box / 2}" y="-7" text-anchor="middle" font-size="11.5" font-weight="600">${heading}</text>`);
      out.push(`<rect x="0" y="0" width="${box}" height="${box}" fill="${drawCircle ? "#eef3f6" : "#080618"}" stroke="#95a8b8"/>`);
      const cell = box / n;
      const span = Math.max(1e-9, hi - lo);
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          const v = grid[r * n + c];
          if (v == null) continue;
          const col = lerpColor(stops, (v - lo) / span);
          out.push(`<rect x="${(c * cell).toFixed(2)}" y="${(r * cell).toFixed(2)}" width="${(cell + 0.35).toFixed(2)}" height="${(cell + 0.35).toFixed(2)}" fill="${col}"/>`);
        }
      }
      if (drawCircle) {
        out.push(`<circle cx="${box / 2}" cy="${box / 2}" r="${(box / 2 - 0.8).toFixed(1)}" fill="none" stroke="#314b5e" stroke-width="1"/>`);
        out.push(`<path d="M0 ${box / 2}H${box}M${box / 2} 0V${box}" stroke="#314b5e" stroke-opacity="0.28" stroke-dasharray="3 3"/>`);
        out.push(`<text x="${box - 3}" y="${box / 2 - 4}" text-anchor="end" font-size="9.5" fill="#2c495d">+S</text>`);
        out.push(`<text x="${box / 2 + 4}" y="11" font-size="9.5" fill="#2c495d">+T</text>`);
      } else if (spanInfo) {
        out.push(`<path d="M0 ${box / 2}H${box}M${box / 2} 0V${box}" stroke="#fff" stroke-opacity="0.22" stroke-dasharray="3 3"/>`);
        out.push(`<text x="${box / 2}" y="${box + 14}" text-anchor="middle" font-size="10" fill="#466071">±${format(spanInfo.spanXUm, 3)} µm · FWHM ${spanInfo.fwhmXUm ? format(spanInfo.fwhmXUm, 3) : "—"}×${spanInfo.fwhmYUm ? format(spanInfo.fwhmYUm, 3) : "—"} µm</text>`);
      }
      // Colorbar
      const cbX = box + 8, cbW = 10, cbSteps = 20;
      for (let k = 0; k < cbSteps; k++) {
        const frac = 1 - k / (cbSteps - 1);
        const y = (k / cbSteps) * box;
        out.push(`<rect x="${cbX}" y="${y.toFixed(1)}" width="${cbW}" height="${(box / cbSteps + 0.6).toFixed(1)}" fill="${lerpColor(stops, frac)}"/>`);
      }
      out.push(`<rect x="${cbX}" y="0" width="${cbW}" height="${box}" fill="none" stroke="#95a8b8"/>`);
      out.push(`<text x="${cbX + cbW + 4}" y="9" font-size="9.5">${format(hi, 3)}${unit}</text>`);
      out.push(`<text x="${cbX + cbW + 4}" y="${(box / 2 + 3).toFixed(1)}" font-size="9.5">${format((lo + hi) / 2, 3)}</text>`);
      out.push(`<text x="${cbX + cbW + 4}" y="${box}" font-size="9.5">${format(lo, 3)}</text>`);
      out.push("</g>");
    }

    function drawZernikeBars(x0, y0, bw, bh) {
      const list = (basisMode === "fringe" ? (delta ? wf.deltaFringe : wf.fringe) : (delta ? wf.deltaNoll : wf.noll)).slice(3);
      const vals = list.map(z => (delta ? z.delta : z.value));
      const maxAbs = Math.max(0.02, ...vals.map(Math.abs)) * 1.15;
      const rowH = Math.min(18, Math.floor((bh - 22) / list.length));
      const padL = 94, padR = 54, plotW = Math.max(60, bw - padL - padR), zeroX = padL + plotW / 2;
      out.push(`<g transform="translate(${x0} ${y0})">`);
      out.push(`<text x="${bw / 2}" y="-7" text-anchor="middle" font-size="11.5" font-weight="600">${basisMode === "fringe" ? "Fringe" : "Noll"} Zernike ${delta ? "Δ (λ)" : "(λ)"}</text>`);
      out.push(`<rect x="${padL}" y="0" width="${plotW}" height="${list.length * rowH + 4}" fill="#f9fbfc" stroke="#cfd8e0"/>`);
      out.push(`<path d="M${zeroX.toFixed(1)} 0V${list.length * rowH + 4}" stroke="#7f95a6"/>`);
      list.forEach((z, idx) => {
        const v = delta ? z.delta : z.value;
        const y = 3 + idx * rowH;
        const wBar = (Math.abs(v) / maxAbs) * (plotW / 2 - 2);
        const bx = v >= 0 ? zeroX : zeroX - wBar;
        const col = Math.abs(v) > 0.05 ? "#c23b22" : (v >= 0 ? "#125b9a" : "#0b7c72");
        out.push(`<text x="${padL - 5}" y="${(y + rowH * 0.72).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#2c4557">Z${z.j} ${z.name}</text>`);
        out.push(`<rect x="${bx.toFixed(1)}" y="${(y + 2).toFixed(1)}" width="${Math.max(1.2, wBar).toFixed(1)}" height="${Math.max(6, rowH - 5).toFixed(1)}" rx="2" fill="${col}" fill-opacity="0.88"/>`);
        out.push(`<text x="${padL + plotW + 5}" y="${(y + rowH * 0.72).toFixed(1)}" font-size="9.5" fill="#3a5364">${signed(v)}</text>`);
      });
      out.push("</g>");
    }

    const wfGrid = delta ? wf.deltaGrid : wf.wfGrid;
    const wfMaxAbs = Math.max(0.02, ...wfGrid.filter(v => v != null).map(Math.abs));
    const psfData = logPsf ? wf.psf.logGrid : wf.psf.grid;
    const psfLo = logPsf ? -4 : 0, psfHi = logPsf ? 0 : 1;
    const psfHead = `2D 衍射 PSF (${logPsf ? "log₁₀" : "Linear"})`;

    if (view === "opd") {
      const box = Math.min(230, width - 140);
      drawHeatmap((width - box - 60) / 2, 46, box, wfGrid, wf.wfSize, -wfMaxAbs, wfMaxAbs, RDBU_STOPS, delta ? "Δ 2D 波前相位差 (λ)" : "2D 波前相位图 OPD (λ)", "λ", true);
    } else if (view === "psf") {
      const box = Math.min(230, width - 140);
      drawHeatmap((width - box - 60) / 2, 46, box, psfData, wf.psf.size, psfLo, psfHi, INFERNO_STOPS, psfHead, logPsf ? "" : "", false, wf.psf);
    } else if (view === "zernike") {
      drawZernikeBars(24, 46, width - 48, h - 62);
    } else {
      const box = Math.max(135, Math.min(198, Math.floor((width - 310) / 2)));
      drawHeatmap(18, 48, box, wfGrid, wf.wfSize, -wfMaxAbs, wfMaxAbs, RDBU_STOPS, delta ? "Δ 2D 波前差 (λ)" : "2D 波前图 OPD (λ)", "λ", true);
      const psfX = 18 + box + 66;
      drawHeatmap(psfX, 48, box, psfData, wf.psf.size, psfLo, psfHi, INFERNO_STOPS, psfHead, "", false, wf.psf);
      const zX = psfX + box + 58;
      if (width - zX >= 180) drawZernikeBars(zX, 48, width - zX - 12, box + 22);
    }
    out.push("</svg>");
    return out.join("");
  }

  function mountWavefront(download) {
    const $ = id => document.getElementById("dWF" + id);
    const pane = document.querySelector('[data-pane="zernike"]');
    const host = document.getElementById("dZernikeSvg");
    const viewSel = $("View"), fieldSel = $("Field"), waveSel = $("Wave"), basisSel = $("Basis");
    const logChk = $("Log"), deltaChk = $("Delta"), deltaLbl = $("Diff"), warnEl = $("Warn"), noteEl = $("Note");
    const csvBtn = $("CSV"), svgBtn = $("SVG");
    let last, lastRef, wfData = null, keys = "", timer = 0;

    function renderNow() {
      if (!wfData || !host) return;
      const w = Math.max(460, Math.min(1040, host.clientWidth || 880));
      host.innerHTML = plotWavefrontSuite(wfData, {
        view: viewSel?.value || "suite",
        basis: basisSel?.value || "noll",
        logPsf: Boolean(logChk?.checked),
        delta: Boolean(deltaChk?.checked && wfData.base),
        width: w,
      });
    }
    function refresh(a = last, ref = lastRef) {
      clearTimeout(timer);
      last = a; lastRef = ref;
      if (!a || !host) return;
      if (deltaLbl) deltaLbl.hidden = !ref;
      if (!ref && deltaChk) deltaChk.checked = false;
      const token = JSON.stringify([a.fieldDefs, a.wavelengths]);
      if (token !== keys && fieldSel && waveSel) {
        fieldSel.replaceChildren(...a.fields.map((f, i) => new Option((i + 1) + " · " + f.fieldLabel, String(i))));
        fieldSel.selectedIndex = 0;
        waveSel.replaceChildren(...a.wavelengths.list.map((w, i) => new Option(w.nm + " nm" + (w.primary ? " ★" : ""), String(i))));
        waveSel.selectedIndex = a.wavelengths.primaryIndex;
        keys = token;
      }
      if (pane?.hidden) return;
      if (csvBtn) csvBtn.disabled = true;
      if (svgBtn) svgBtn.disabled = true;
      if (warnEl) warnEl.textContent = "";
      if (noteEl) noteEl.textContent = "正在计算 2D 波前与 FFT PSF…";
      timer = setTimeout(() => {
        try {
          const fi = fieldSel ? fieldSel.selectedIndex : 0;
          const wi = waveSel ? waveSel.selectedIndex : a.wavelengths.primaryIndex;
          wfData = A.compareWavefront(a, ref, fi, wi);
          if (deltaLbl) deltaLbl.hidden = !wfData.base;
          renderNow();
          if (noteEl) {
            const p = wfData.psf;
            noteEl.textContent = `有效瞳点 ${wfData.validWf}/${wfData.totalWf} · PV ${format(wfData.pv, 4)} λ · 加权 RMS ${format(wfData.rmsWeighted, 4)} λ · FFT Strehl ${p.strehl.toFixed(4)} (Maréchal ${wfData.strehlMarechal.toFixed(4)}) · 1/e² 半径 ${p.wE2XUm ? format(p.wE2XUm, 3) : "—"}×${p.wE2YUm ? format(p.wE2YUm, 3) : "—"} µm`;
          }
          if (warnEl) warnEl.textContent = [wfData.issue ? wfData.issue + "，仅显示当前波前" : "", ...wfData.warnings].filter(Boolean).join(" · ");
          if (csvBtn) csvBtn.disabled = false;
          if (svgBtn) svgBtn.disabled = false;
        } catch (err) {
          wfData = null;
          if (warnEl) warnEl.textContent = err.message;
          if (noteEl) noteEl.textContent = "";
        }
      }, 20);
    }
    for (const el of [fieldSel, waveSel]) if (el) el.onchange = () => refresh();
    for (const el of [viewSel, basisSel, logChk, deltaChk]) if (el) el.onchange = () => renderNow();
    if (csvBtn) csvBtn.onclick = () => {
      if (!wfData) return;
      const b = basisSel?.value || "noll";
      download("\ufeff" + A.wavefrontCsv(wfData, b), `wavefront-${b}-${wfData.nm}nm-F${(fieldSel?.selectedIndex ?? 0) + 1}.csv`, "text/csv;charset=utf-8");
    };
    if (svgBtn) svgBtn.onclick = () => {
      if (!wfData) return;
      const v = viewSel?.value || "suite";
      download(plotWavefrontSuite(wfData, {
        view: v, basis: basisSel?.value || "noll",
        logPsf: Boolean(logChk?.checked), delta: Boolean(deltaChk?.checked && wfData.base), width: 920,
      }), `wavefront-${v}-${wfData.nm}nm-F${(fieldSel?.selectedIndex ?? 0) + 1}.svg`, "image/svg+xml;charset=utf-8");
    };
    return { refresh, resetSelection: () => { keys = ""; } };
  }

  return {plot,readout,nearestSample,mount,plotWavefrontSuite,mountWavefront};
})();
if (typeof module!=="undefined") module.exports = OpticsAnalysisUI;
