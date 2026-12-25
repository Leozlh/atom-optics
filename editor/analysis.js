/* On-demand, monochromatic image analysis. All lengths inside the tracer are mm.
 * The MTF sampling convention is shared with zemax_fft.py. No reference
 * measurements, fitted curves, or network services are required at runtime.
 */
const OpticsAnalysis = (() => {
  "use strict";
  const D = typeof module !== "undefined" ? require("./design.js") : OpticsDesign;
  const size = 64, center = size / 2, radius = center - 1;
  const range = (n, fn) => Array.from({length:n}, (_, i) => fn(i));
  const dot = (x, y, axis) => x * axis[0] + y * axis[1];

  function basis(f) {
    const [l,m] = D.fieldDir(f.x, f.y), r = Math.hypot(l,m);
    const T = r ? [l/r,m/r] : [0,1];
    return {T, S:[T[1],-T[0]]};
  }

  // Rotate normalized pupil coordinates into system X/Y before applying the
  // system's vignetting factors. Aim the physical chief at the nominal stop.
  function pencil(a, nm, f, axes, warnings) {
    const {zEp,rPupil,apodFactor} = a.aperture;
    const [l,m,n] = D.fieldDir(f.x,f.y);
    const {T,S} = axes;
    function trace(x,y) {
      const r = D.traceRay3D(a.surfs,nm,x*rPupil-zEp*l/n,y*rPupil-zEp*m/n,l,m,n);
      if (r.clipped) {
        warnings.add("有光线被截断，首个失效面 " + (r.failSurface+1));
        return null;
      }
      return r;
    }
    let chief = trace(0,0);
    if (!chief && (f.vdx || f.vdy)) {
      chief = trace(f.vdx,f.vdy);
      warnings.add("主光线被挡，改用渐晕瞳中心作参考");
    }
    const ref = chief && D.pupilReference(a.surfs,nm,chief);
    function ray(s,t,phase=false) {
      const x = f.vdx + (s*S[0]+t*T[0])*(1-f.vcx);
      const y = f.vdy + (s*S[1]+t*T[1])*(1-f.vcy);
      const r = trace(x,y);
      if (!r || !chief) return null;
      const dx = r.x-chief.x, dy = r.y-chief.y;
      const amp = Math.exp(-apodFactor*(x*x+y*y));
      // CurrentAndChief convention: chief path minus ray path, in waves.
      if (phase && ref === null) warnings.add("理想薄透镜或折叠系统使用平面波前近似");
      const opd = phase ? -D.wavefrontMm(r,chief,ref)/(nm*1e-6) : null;
      return {r,amp,opd,T:dot(dx,dy,T),S:dot(dx,dy,S)};
    }
    return {chief,ray};
  }

  function fans(p) {
    const rows = range(65, i => {
      const u = (i-32)/32;
      const t = p.ray(0,u,true), s = p.ray(u,0,true);
      return [u,t ? t.T*1000 : null,s ? s.S*1000 : null,t?.opd ?? null,s?.opd ?? null];
    });
    return {keys:["pupil","T_um","S_um","T_waves","S_waves"],rows};
  }

  // Differential focus relative to the current image, projected along T/S.
  // Richardson-extrapolate the two symmetric slopes near the pupil centre.
  function focus(p, axes, key) {
    const deriv = h => {
      const pair = u => key === "T" ? p.ray(0,u) : p.ray(u,0);
      const hi = pair(h), lo = pair(-h);
      if (!hi || !lo) return null;
      const slope = ({r}) => dot(r.L,r.M,axes[key])/r.N;
      return [(hi[key]-lo[key])/(2*h),(slope(hi)-slope(lo))/(2*h)];
    };
    const a = deriv(1/32), b = deriv(1/16);
    if (!a || !b) return null;
    const slope = 4*a[1]-b[1];
    if (!Number.isFinite(slope) || Math.abs(slope)<1e-12) return null;
    return -1000*(4*a[0]-b[0])/slope;
  }

  function curvature(a,nm,f,axes,warnings) {
    const efl = D.paraxialEfl(a.surfs,nm);
    if (!efl) throw Error("无有限有效焦距，无法计算场曲与畸变");
    const [l,m,n] = D.fieldDir(f.x,f.y);
    const angle = Math.atan2(Math.hypot(l,m),n);
    if (!angle) throw Error("请选择离轴视场，或在系统浏览器中添加非零视场");
    if (f.vcx || f.vcy || f.vdx || f.vdy) warnings.add("扫描沿用所选视场的渐晕参数");
    const rows = range(33, i => {
      const theta = angle*i/32;
      const xy = axes.T.map(v => Math.atan(v*Math.tan(theta))*180/Math.PI);
      const p = pencil(a,nm,{...f,x:xy[0],y:xy[1]},axes,warnings);
      const deg = theta*180/Math.PI;
      if (!p.chief) return [deg,null,null,null,null];
      const ideal = efl*Math.tan(theta);
      const dist = dot(p.chief.x,p.chief.y,axes.T)-ideal;
      const ft = focus(p,axes,"T"), fs = focus(p,axes,"S");
      if (ft===null || fs===null) warnings.add("部分视场无有限差分焦点");
      return [deg,ft,fs,1e3*dist,ideal ? 100*dist/ideal : null];
    });
    return {keys:["field_deg","T_focus_um","S_focus_um","distortion_um","distortion_pct"],rows};
  }

  // Cubic interpolation on a uniform grid. Solve for h² S'' via the Thomas
  // algorithm. Only the final display step uses S''(1) = 3 S'(1).
  function spline(y,output=false) {
    const n = y.length-1, h = 1/n;
    const m = new Float64Array(n+1), c = new Float64Array(n+1);
    for (let i=1;i<n;i++) {
      c[i] = 1/(4-c[i-1]);
      m[i] = (6*(y[i+1]-2*y[i]+y[i-1])-m[i-1])*c[i];
    }
    if (output) m[n] = (3*h*(y[n]-y[n-1])+h*m[n-1]/2)/(1-h+h*c[n-1]/2);
    for (let i=n-1;i>0;i--) m[i] -= c[i]*m[i+1];
    return x => {
      const u = Math.min(1,Math.max(0,x))*n, i = Math.min(n-1,Math.floor(u));
      const b = u-i, a = 1-b;
      return a*y[i]+b*y[i+1]+((a*a*a-a)*m[i]+(b*b*b-b)*m[i+1])/6;
    };
  }

  // Evaluate the two axes of the zero-padded pupil autocorrelation directly.
  // Pairs never wrap at a row/column edge. No 2D FFT dependency in the editor.
  function transfer(grid,energy,key,cutoff,band) {
    const real = new Float64Array(size), imag = new Float64Array(size);
    const ideal = new Float64Array(size);
    const step = key === "T" ? size : 1;
    grid.forEach((p,i) => {
      const end = size-(key === "T" ? Math.floor(i/size) : i%size);
      for (let k=0;k<end;k++) {
        const q = grid[i+k*step];
        if (!q) continue;
        real[k] += (p.re*q.re+p.im*q.im)/energy;
        imag[k] += (p.re*q.im-p.im*q.re)/energy;
        ideal[k] += p.amp*q.amp/energy;
      }
    });
    function resample(re,im) {
      const x = spline(re), y = spline(im);
      const nodes = range(size, i => {
        const u = i/(size-1)*band/cutoff;
        return u>1 ? 0 : Math.hypot(x(u),y(u));
      });
      const interp = spline(nodes,true);
      // The common nodes above impose the cutoff before the final spline.
      return freq => Math.min(1,Math.max(0,interp(freq/band)));
    }
    return [resample(real,imag),resample(ideal,new Float64Array(size))];
  }

  function geometric(grid,energy,key) {
    return freq => {
      let re = 0, im = 0;
      grid.forEach(p => {
        const a = 2*Math.PI*freq*p[key];
        re += p.amp*p.amp*Math.cos(a);
        im += p.amp*p.amp*Math.sin(a);
      });
      return Math.hypot(re,im)/energy;
    };
  }

  function mtf(p,nm,geo,requested,warnings) {
    // Geometric MTF uses the same 65-point diameters as the ray fans.
    const width = geo ? 65 : size, half = Math.floor(width/2), rGrid = geo ? half : radius;
    const grid = new Array(width*width);
    let energy = 0, valid = 0, total = 0;
    for (let y=-rGrid;y<=rGrid;y++) for (let x=-rGrid;x<=rGrid;x++) {
      if (x*x+y*y>rGrid*rGrid) continue;
      total++;
      const q = p.ray(x/rGrid,y/rGrid,!geo);
      if (!q) continue;
      grid[(y+half)*width+x+half] = q;
      energy += q.amp*q.amp;
      valid++;
    }
    if (!(energy>0) || valid<5) throw Error("有效瞳点不足，请检查孔径与视场");
    const c = p.chief;
    function scale(key) {
      // When an edge is blocked, estimate the scale per unit pupil coordinate
      // at the last valid sample. The missing support is already in the mask.
      function edge(sign) {
        for (let k=rGrid;k>=1;k--) {
          const pos = half*(width+1)+sign*k*(key==="T" ? width : 1);
          const r = grid[pos]?.r;
          if (!r) continue;
          if (k!==rGrid) warnings.add("边缘截光，频率刻度由有效边缘光线估算");
          return Math.hypot(r.L*c.M-r.M*c.L,r.M*c.N-r.N*c.M,r.N*c.L-r.L*c.N)*rGrid/k;
        }
        return NaN;
      }
      return c.nImage*(edge(1)+edge(-1))*(key==="T" ? Math.abs(c.N) : 1)/(nm*1e-6);
    }
    const cut = [scale("T"),scale("S")];
    const band = requested || Math.max(...cut);
    if (!(band>0 && Number.isFinite(band)) || (!geo && !cut.every(v=>v>0 && Number.isFinite(v))))
      throw Error(geo ? "请指定几何 MTF 的频率上限" : "无法确定衍射频率刻度，请检查孔径和焦距");
    let series;
    if (geo) series = ["T","S"].map(key=>geometric(grid,energy,key));
    else {
      // Interlace unwrapped OPD without overwriting the original neighbours.
      let maxStep = 0;
      grid.forEach((q,i) => {
        const near = [i-1,i+1,i-size,i+size].map(j=>grid[j]);
        for (const v of near) if (v) maxStep = Math.max(maxStep,Math.abs(v.opd-q.opd));
        const average = (i%size+Math.floor(i/size))%2===0 && i!==center*(size+1) && near.every(Boolean);
        const phase = 2*Math.PI*(average ? near.reduce((s,v)=>s+v.opd,0)/4 : q.opd);
        q.re = q.amp*Math.cos(phase);
        q.im = q.amp*Math.sin(phase);
      });
      if (maxStep>0.5) warnings.add("相邻瞳点相位差超过 ½ λ，可能欠采样，请先对焦");
      const [t,it] = transfer(grid,energy,"T",cut[0],band);
      const [s,is] = transfer(grid,energy,"S",cut[1],band);
      series = [t,s,it,is];
    }
    const rows = range(300,i => {
      const freq = i/299*band;
      return [freq,...series.map(fn=>fn(freq))];
    });
    const keys = ["cycles_per_mm","T","S"];
    if (!geo) keys.push("ideal_T","ideal_S");
    return {keys,rows,band,valid,total,cut:geo ? null : cut};
  }

  function compute(a,kind,fieldIndex=0,waveIndex=a.wavelengths.primaryIndex,band=0) {
    const f = a.fieldDefs[fieldIndex], nm = a.wavelengths.list[waveIndex]?.nm;
    if (!f || !nm) throw Error("请选择系统中有效的波长和视场");
    if (!Number.isFinite(band) || band<0) throw Error("频率上限须为正数，留空或 0 自动选择");
    const axes = basis(f), warnings = new Set();
    let data;
    if (kind==="field") data = curvature(a,nm,f,axes,warnings);
    else {
      const p = pencil(a,nm,f,axes,warnings);
      if (!p.chief) throw Error("主光线被挡，请检查视场与通光孔径");
      if (kind==="fan") data = fans(p);
      else if (kind==="mtf" || kind==="geo") data = mtf(p,nm,kind==="geo",band,warnings);
      else throw Error("不支持的分析模式");
    }
    if (data.rows.some(row=>row.some(v=>v!==null && !Number.isFinite(v))))
      throw Error("出现无效射线数据，请检查处方");
    return {...data,kind,nm,field:f,epd:a.aperture.epdMm,w0:a.aperture.w0,apodization:a.aperture.apodization,
      warnings:Array.from(warnings)};
  }

  // Conditions are matched by value. Weights and the order of fields/waves
  // do not change a monochromatic curve. The lens itself may have changed.
  const close = (x,y) => Math.abs(x-y) <= 1e-12*Math.max(1,Math.abs(x),Math.abs(y));
  const pupilKeys = ["vdx","vdy","vcx","vcy"];
  function matchReference(a,ref,fi,wi) {
    const f = a.fieldDefs[fi], nm = a.wavelengths.list[wi].nm;
    const wave = ref.wavelengths.list.findIndex(w=>close(w.nm,nm));
    if (wave<0) return {issue:"基准中没有 "+nm+" nm 波长"};
    const sameAngle = g=>close(g.x,f.x) && close(g.y,f.y);
    const field = ref.fieldDefs.findIndex(g=>sameAngle(g) && pupilKeys.every(key=>close(g[key],f[key])));
    if (field<0) return {issue:ref.fieldDefs.some(sameAngle)
      ? "该视场的渐晕参数与基准不同" : "基准中没有该二维视场"};
    const p = a.aperture, q = ref.aperture;
    if (!close(p.epdMm,q.epdMm)) return {issue:"入瞳直径与基准不同"};
    if (p.apodization!==q.apodization) return {issue:"瞳面切趾与基准不同"};
    if (p.apodization==="gaussian" && !close(p.w0,q.w0)) return {issue:"高斯束腰与基准不同"};
    return {field,wave};
  }

  // Baselines are immutable analyses of design snapshots. Retain only a few
  // recent samples per window to avoid retracing the baseline while dragging.
  function createComparator() {
    const cache = new WeakMap();
    function baseline(ref,kind,field,wave,band) {
      if (!cache.has(ref)) cache.set(ref,new Map());
      const entries = cache.get(ref);
      const key = [kind,field,wave,band].join("/");
      if (!entries.has(key)) {
        const data = compute(ref,kind,field,wave,band);
        if (entries.size>=10) entries.delete(entries.keys().next().value);
        entries.set(key,data);
      }
      return entries.get(key);
    }
    return function compare(a,ref,kind,fi=0,wi=a.wavelengths.primaryIndex,band=0) {
      if (!ref) return compute(a,kind,fi,wi,band);
      const match = matchReference(a,ref,fi,wi);
      const alone = issue=>({...compute(a,kind,fi,wi,band),issue});
      if (match.issue) return alone(match.issue);
      let base;
      try { base = baseline(ref,kind,match.field,match.wave,band); }
      catch (err) { return alone("基准计算失败，"+err.message); }
      // Automatic MTF limits follow the saved design. Compute on exactly the
      // same grid before taking differences, never align curves by row alone.
      const now = compute(a,kind,fi,wi,base.band ?? band);
      if (now.rows.length!==base.rows.length || now.rows.some((r,i)=>!close(r[0],base.rows[i][0])))
        return {...now,issue:"横坐标采样不一致"};
      const deltaRows = now.rows.map((r,i)=>r.map((v,j)=>{
        if (!j) return v;
        const b = base.rows[i][j];
        return v==null || b==null ? null : v-b;
      }));
      return {...now,base,deltaRows,baseField:match.field,baseWave:match.wave,
        warnings:[...now.warnings.map(s=>"当前 · "+s),...base.warnings.map(s=>"基准 · "+s)]};
    };
  }

  // Non-comparison exports keep the original column order and names.
  function csv(d) {
    const header = ["mode","nm","field_x_deg","field_y_deg","epd_mm","apodization","w0_mm","vdx","vdy","vcx","vcy",...d.keys];
    const f = d.field;
    const meta = [d.kind,d.nm,f.x,f.y,d.epd,d.apodization,d.w0,f.vdx,f.vdy,f.vcx,f.vcy];
    if (d.base) {
      const keys = d.keys.slice(1);
      header.push(...keys.map(k=>"base_"+k),...keys.map(k=>"delta_"+(k==="distortion_pct" ? "distortion_pp" : k)));
    }
    return [header,...d.rows.map((row,i)=>d.base
      ? [...meta,...row,...d.base.rows[i].slice(1),...d.deltaRows[i].slice(1)]
      : [...meta,...row])].map(row=>row.join(",")).join("\r\n")+"\r\n";
  }

  // Every cell uses the frequency band selected in the original window,
  // including other wavelengths whose own automatic cutoff would differ.
  function mtfCase(compare,a,ref,kind,fi,wi,band) {
    const item = {fi,wi,kind,band,nm:a.wavelengths.list[wi].nm,field:a.fieldDefs[fi]};
    const match = matchReference(a,ref,fi,wi);
    if (match.issue) return {...item,issue:match.issue};
    try {
      const d = compare(a,ref,kind,fi,wi,band);
      if (d.issue) return {...item,issue:d.issue};
      return {...item,data:d};
    } catch (err) { return {...item,issue:err.message}; }
  }

  function mtfRow(item,i) {
    const d = item.data;
    if (!d) return Array(6).fill(null);
    return [1,2].flatMap(j=>[d.base.rows[i][j],d.rows[i][j],d.deltaRows[i][j]]);
  }

  function mtfSummary(items,i,dropThreshold=-1e-4) {
    const degradedIndices = [];
    let comparable = 0, improved = 0, unchanged = 0, worst = null, minCur = null;
    items.forEach((it,index)=>{
      if (!it.data) return;
      comparable++;
      const [baseT,curT,dT,baseS,curS,dS] = mtfRow(it,i);
      const pairs = [
        ["T",baseT,curT,dT],
        ["S",baseS,curS,dS],
      ];
      let rowDegraded = false, rowImproved = false;
      for (const [axis,baseVal,curVal,delta] of pairs) {
        if (curVal!=null && (!minCur || curVal<minCur.value))
          minCur = {index,fi:it.fi,wi:it.wi,nm:it.nm,field:it.field,axis,value:curVal};
        if (delta==null) continue;
        if (delta<dropThreshold) {
          rowDegraded = true;
          if (!worst || delta<worst.delta)
            worst = {index,fi:it.fi,wi:it.wi,nm:it.nm,field:it.field,axis,delta,baseVal,curVal};
        } else if (delta>-dropThreshold) {
          rowImproved = true;
        }
      }
      if (rowDegraded) degradedIndices.push(index);
      else if (rowImproved) improved++;
      else unchanged++;
    });
    return {
      total:items.length,
      comparable,
      degraded:degradedIndices.length,
      improved,
      unchanged,
      degradedIndices,
      worst,
      minCur,
    };
  }

  function mtfTableCsv(items,i,labels=null) {
    const basePrefix = labels?.base ? labels.base+"_" : "base_";
    const curPrefix = labels?.cur ? labels.cur+"_" : "";
    const head = ["mode","field_number","field_x_deg","field_y_deg","nm","max_cycles_per_mm","cycles_per_mm",
      basePrefix+"T",curPrefix+"T","delta_T",basePrefix+"S",curPrefix+"S","delta_S","status"];
    const freq = items.find(it=>it.data)?.data.rows[i][0];
    if (freq==null) throw Error("没有可比较的取样点");
    const rows = items.map(it=>{
      const msg = it.issue || it.data.warnings.join(" · ") || "ok";
      return [it.kind,it.fi+1,it.field.x,it.field.y,it.nm,it.band,freq,...mtfRow(it,i),'"'+msg.replaceAll('"','""')+'"'];
    });
    return [head,...rows].map(row=>row.join(",")).join("\r\n")+"\r\n";
  }

  // In-place radix-2 Cooley-Tukey 1D FFT (sign = -1 forward, +1 inverse).
  function fft1d(re, im, sign = -1) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const ang = (sign * 2 * Math.PI) / len;
      const wRe0 = Math.cos(ang), wIm0 = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let wRe = 1, wIm = 0;
        for (let k = 0; k < half; k++) {
          const uRe = re[i + k], uIm = im[i + k];
          const vRe = re[i + k + half] * wRe - im[i + k + half] * wIm;
          const vIm = re[i + k + half] * wIm + im[i + k + half] * wRe;
          re[i + k] = uRe + vRe; im[i + k] = uIm + vIm;
          re[i + k + half] = uRe - vRe; im[i + k + half] = uIm - vIm;
          const nwRe = wRe * wRe0 - wIm * wIm0;
          wIm = wRe * wIm0 + wIm * wRe0;
          wRe = nwRe;
        }
      }
    }
  }

  function fft2d(re, im, n) {
    const rowRe = new Float64Array(n), rowIm = new Float64Array(n);
    for (let y = 0; y < n; y++) {
      const off = y * n;
      for (let x = 0; x < n; x++) { rowRe[x] = re[off + x]; rowIm[x] = im[off + x]; }
      fft1d(rowRe, rowIm, -1);
      for (let x = 0; x < n; x++) { re[off + x] = rowRe[x]; im[off + x] = rowIm[x]; }
    }
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) { rowRe[y] = re[y * n + x]; rowIm[y] = im[y * n + x]; }
      fft1d(rowRe, rowIm, -1);
      for (let y = 0; y < n; y++) { re[y * n + x] = rowRe[y]; im[y * n + x] = rowIm[y]; }
    }
  }

  const NOLL_SPEC = [
    [1, "Piston", () => 1],
    [2, "Tilt X", (r, t) => 2 * r * Math.cos(t)],
    [3, "Tilt Y", (r, t) => 2 * r * Math.sin(t)],
    [4, "Defocus", (r) => Math.sqrt(3) * (2 * r * r - 1)],
    [5, "Astig 45°", (r, t) => Math.sqrt(6) * r * r * Math.sin(2 * t)],
    [6, "Astig 0°", (r, t) => Math.sqrt(6) * r * r * Math.cos(2 * t)],
    [7, "Coma Y", (r, t) => Math.sqrt(8) * (3 * r * r * r - 2 * r) * Math.sin(t)],
    [8, "Coma X", (r, t) => Math.sqrt(8) * (3 * r * r * r - 2 * r) * Math.cos(t)],
    [9, "Trefoil Y", (r, t) => Math.sqrt(8) * r * r * r * Math.sin(3 * t)],
    [10, "Trefoil X", (r, t) => Math.sqrt(8) * r * r * r * Math.cos(3 * t)],
    [11, "Spherical", (r) => Math.sqrt(5) * (6 * r ** 4 - 6 * r * r + 1)],
    [12, "Sec Astig 0°", (r, t) => Math.sqrt(10) * (4 * r ** 4 - 3 * r * r) * Math.cos(2 * t)],
    [13, "Sec Astig 45°", (r, t) => Math.sqrt(10) * (4 * r ** 4 - 3 * r * r) * Math.sin(2 * t)],
    [14, "Quadrafoil 0°", (r, t) => Math.sqrt(10) * r ** 4 * Math.cos(4 * t)],
    [15, "Quadrafoil 45°", (r, t) => Math.sqrt(10) * r ** 4 * Math.sin(4 * t)],
  ];

  const FRINGE_SPEC = [
    [1, "Piston", () => 1],
    [2, "Tilt X", (r, t) => r * Math.cos(t)],
    [3, "Tilt Y", (r, t) => r * Math.sin(t)],
    [4, "Defocus", (r) => 2 * r * r - 1],
    [5, "Astig 0°", (r, t) => r * r * Math.cos(2 * t)],
    [6, "Astig 45°", (r, t) => r * r * Math.sin(2 * t)],
    [7, "Coma X", (r, t) => (3 * r * r * r - 2 * r) * Math.cos(t)],
    [8, "Coma Y", (r, t) => (3 * r * r * r - 2 * r) * Math.sin(t)],
    [9, "Spherical", (r) => 6 * r ** 4 - 6 * r * r + 1],
    [10, "Trefoil X", (r, t) => r * r * r * Math.cos(3 * t)],
    [11, "Trefoil Y", (r, t) => r * r * r * Math.sin(3 * t)],
    [12, "Sec Astig 0°", (r, t) => (4 * r ** 4 - 3 * r * r) * Math.cos(2 * t)],
    [13, "Sec Astig 45°", (r, t) => (4 * r ** 4 - 3 * r * r) * Math.sin(2 * t)],
    [14, "Sec Coma X", (r, t) => (10 * r ** 5 - 12 * r ** 3 + 3 * r) * Math.cos(t)],
    [15, "Sec Coma Y", (r, t) => (10 * r ** 5 - 12 * r ** 3 + 3 * r) * Math.sin(t)],
    [16, "Sec Spherical", (r) => 20 * r ** 6 - 30 * r ** 4 + 12 * r * r - 1],
  ];

  function solveLinear(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      if (Math.abs(M[piv][col]) < 1e-14) return new Array(n).fill(0);
      if (piv !== col) { const t = M[col]; M[col] = M[piv]; M[piv] = t; }
      const d = M[col][col];
      for (let j = col; j <= n; j++) M[col][j] /= d;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = M[r][col];
        if (!f) continue;
        for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j];
      }
    }
    return M.map(row => row[n]);
  }

  function fitZernikeSamples(samples, spec) {
    const m = spec.length;
    const ata = Array.from({ length: m }, () => new Array(m).fill(0));
    const aty = new Array(m).fill(0);
    for (const { r, th, opd } of samples) {
      const phi = spec.map(([, , fn]) => fn(r, th));
      for (let i = 0; i < m; i++) {
        aty[i] += phi[i] * opd;
        for (let j = i; j < m; j++) ata[i][j] += phi[i] * phi[j];
      }
    }
    for (let i = 0; i < m; i++) {
      ata[i][i] += 1e-12;
      for (let j = 0; j < i; j++) ata[i][j] = ata[j][i];
    }
    const coeffs = solveLinear(ata, aty);
    return spec.map(([j, name], k) => ({ j, name, value: coeffs[k] }));
  }

  function halfWidthAt(arr, centerIdx, stepUm, frac) {
    const peak = arr[centerIdx];
    if (!(peak > 0)) return null;
    const target = peak * frac;
    function scan(dir) {
      for (let k = 1; centerIdx + dir * k >= 0 && centerIdx + dir * k < arr.length; k++) {
        const i1 = centerIdx + dir * k, i0 = i1 - dir;
        if (arr[i1] <= target) {
          const denom = arr[i0] - arr[i1];
          const t = Math.abs(denom) > 1e-15 ? (arr[i0] - target) / denom : 0;
          return (k - 1 + Math.max(0, Math.min(1, t))) * stepUm;
        }
      }
      return null;
    }
    const rPos = scan(1), rNeg = scan(-1);
    if (rPos == null || rNeg == null) return null;
    return 0.5 * (rPos + rNeg);
  }

  // Unified 2D wavefront map + Noll/Fringe Zernike decomposition + 2D scalar FFT PSF.
  function wavefrontPsf(a, fieldIndex = 0, waveIndex = a.wavelengths.primaryIndex, opts = {}) {
    const f = a.fieldDefs[fieldIndex], nm = a.wavelengths.list[waveIndex]?.nm;
    if (!f || !nm) throw Error("请选择系统中有效的波长和视场");
    const axes = basis(f), warnings = new Set();
    const p = pencil(a, nm, f, axes, warnings);
    if (!p.chief) throw Error("主光线被挡，请检查视场与通光孔径");

    // 1. 2D Wavefront OPD map on a 41x41 circular pupil grid (s = S/X, t = T/Y).
    const wfSize = Number(opts.wfSize) || 41;
    const wfHalf = Math.floor(wfSize / 2);
    const rawGrid = new Array(wfSize * wfSize).fill(null);
    const samples = [];
    let wSum = 0, meanOpd = 0, validWf = 0, totalWf = 0;
    for (let iy = -wfHalf; iy <= wfHalf; iy++) {
      for (let ix = -wfHalf; ix <= wfHalf; ix++) {
        const s = ix / wfHalf, t = iy / wfHalf;
        const r2 = s * s + t * t;
        if (r2 > 1 + 1e-9) continue;
        totalWf++;
        const q = p.ray(s, t, true);
        if (!q || !Number.isFinite(q.opd)) continue;
        const idx = (wfHalf - iy) * wfSize + (ix + wfHalf);
        rawGrid[idx] = { opd: q.opd, amp2: q.amp * q.amp };
        const w = q.amp * q.amp;
        wSum += w;
        meanOpd += w * q.opd;
        samples.push({ r: Math.sqrt(Math.min(1, r2)), th: Math.atan2(t, s), opd: q.opd, amp: q.amp });
        validWf++;
      }
    }
    if (validWf < 20 || !(wSum > 0)) throw Error("波前有效瞳点不足，请检查孔径与视场");
    meanOpd /= wSum;
    let opdMin = Infinity, opdMax = -Infinity, varW = 0, varUnw = 0, meanUnw = 0;
    for (const smp of samples) meanUnw += smp.opd;
    meanUnw /= samples.length;
    const wfGrid = rawGrid.map(cell => {
      if (!cell) return null;
      const v = cell.opd - meanOpd;
      if (v < opdMin) opdMin = v;
      if (v > opdMax) opdMax = v;
      varW += cell.amp2 * v * v;
      return v;
    });
    for (const smp of samples) varUnw += (smp.opd - meanUnw) ** 2;
    const rmsWeighted = Math.sqrt(varW / wSum);
    const rms = Math.sqrt(varUnw / samples.length);
    const pv = opdMax - opdMin;
    const strehlMarechal = Math.exp(-Math.pow(2 * Math.PI * rmsWeighted, 2));
    const noll = fitZernikeSamples(samples, NOLL_SPEC);
    const fringe = fitZernikeSamples(samples, FRINGE_SPEC);
    const highNoll = noll.slice(3);
    const dominant = highNoll.reduce((best, cur) => (Math.abs(cur.value) > Math.abs(best.value) ? cur : best), highNoll[0]);

    // 2. 2D Scalar FFT PSF aligned with OpticStudio 24.1 64x64 sample mode
    //    (effective pupil radius r = 31 / sqrt(2) with meridional NA ellipticity,
    //     interlaced interior OPD, exp(-2*pi*i*OPD) phase, zero-padded to 128x128).
    const nFft = 2 * size;
    const c = p.chief;
    function naEdgeAxis(key) {
      for (const frac of [1, 0.9, 0.75, 0.5]) {
        const qPos = key === "T" ? p.ray(0, frac, false) : p.ray(frac, 0, false);
        const qNeg = key === "T" ? p.ray(0, -frac, false) : p.ray(-frac, 0, false);
        const sinOf = q => q?.r
          ? Math.hypot(q.r.L * c.M - q.r.M * c.L, q.r.M * c.N - q.r.N * c.M, q.r.N * c.L - q.r.L * c.N) / frac
          : NaN;
        const a1 = sinOf(qPos), a2 = sinOf(qNeg);
        if (Number.isFinite(a1) && Number.isFinite(a2)) return 0.5 * c.nImage * (a1 + a2);
        if (Number.isFinite(a1)) return c.nImage * a1;
        if (Number.isFinite(a2)) return c.nImage * a2;
      }
      return NaN;
    }
    const naS = naEdgeAxis("S"), naT = naEdgeAxis("T");
    const naMax = Math.max(Number.isFinite(naS) ? naS : 0, Number.isFinite(naT) ? naT : 0);
    const rFft = radius / Math.sqrt(size / 32);
    const scaleFft = naMax > 1e-9 ? rFft / naMax : rFft / 0.05;
    const rxFft = Number.isFinite(naS) && naS > 1e-9 ? scaleFft * naS : rFft;
    const ryFft = Number.isFinite(naT) && naT > 1e-9 ? scaleFft * naT : rFft;

    const pupGrid = new Array(size * size);
    const pupMask = new Uint8Array(size * size);
    let maxStep = 0, psfValid = 0;
    for (let gy = 0; gy < size; gy++) {
      const py = (gy - center) / ryFft;
      for (let gx = 0; gx < size; gx++) {
        const px = (gx - center) / rxFft;
        if (px * px + py * py > 1 + 1e-12) continue;
        const q = p.ray(px, py, true);
        if (!q || !Number.isFinite(q.opd)) continue;
        const idx = gy * size + gx;
        pupGrid[idx] = q;
        pupMask[idx] = 1;
        psfValid++;
      }
    }
    if (psfValid < 12) throw Error("PSF 有效瞳点不足，请检查孔径与视场");

    const pupRe = new Float64Array(nFft * nFft), pupIm = new Float64Array(nFft * nFft);
    const idRe = new Float64Array(nFft * nFft), idIm = new Float64Array(nFft * nFft);
    for (let gy = 0; gy < size; gy++) {
      for (let gx = 0; gx < size; gx++) {
        const idx = gy * size + gx;
        const q = pupGrid[idx];
        if (!q) continue;
        const hasN = gx > 0 && gx < size - 1 && gy > 0 && gy < size - 1
          && pupMask[idx - 1] && pupMask[idx + 1] && pupMask[idx - size] && pupMask[idx + size];
        const near = [];
        if (gx > 0 && pupGrid[idx - 1]) near.push(pupGrid[idx - 1]);
        if (gx < size - 1 && pupGrid[idx + 1]) near.push(pupGrid[idx + 1]);
        if (gy > 0 && pupGrid[idx - size]) near.push(pupGrid[idx - size]);
        if (gy < size - 1 && pupGrid[idx + size]) near.push(pupGrid[idx + size]);
        for (const v of near) maxStep = Math.max(maxStep, Math.abs(v.opd - q.opd));
        const average = ((gx - center + gy - center) & 1) === 0 && (gx !== center || gy !== center) && hasN;
        const opdUse = average
          ? 0.25 * (pupGrid[idx - 1].opd + pupGrid[idx + 1].opd + pupGrid[idx - size].opd + pupGrid[idx + size].opd)
          : q.opd;
        const phase = -2 * Math.PI * opdUse;
        const dst = gy * nFft + gx;
        pupRe[dst] = q.amp * Math.cos(phase);
        pupIm[dst] = q.amp * Math.sin(phase);
        idRe[dst] = q.amp;
      }
    }
    if (maxStep > 0.5) warnings.add("相邻瞳点相位差超过 ½ λ，2D PSF 可能欠采样，请先对焦");
    fft2d(pupRe, pupIm, nFft);
    fft2d(idRe, idIm, nFft);

    // Roll origin to (size-1, size-1) matching OpticStudio 128x128 PSF indexing.
    const origin = size - 1;
    let peakVal = 0, peakIx = origin, peakIy = origin, idealPeak = 0;
    const fullI = new Float64Array(nFft * nFft);
    for (let sy = 0; sy < nFft; sy++) {
      const fy = (sy - origin + nFft) % nFft;
      for (let sx = 0; sx < nFft; sx++) {
        const fx = (sx - origin + nFft) % nFft;
        const k = fy * nFft + fx;
        const val = pupRe[k] * pupRe[k] + pupIm[k] * pupIm[k];
        const idVal = idRe[k] * idRe[k] + idIm[k] * idIm[k];
        fullI[sy * nFft + sx] = val;
        if (val > peakVal) { peakVal = val; peakIx = sx; peakIy = sy; }
        if (idVal > idealPeak) idealPeak = idVal;
      }
    }
    const strehlFft = idealPeak > 0 ? peakVal / idealPeak : 0;
    // Physical image-plane pitch in um: dx = dy = lambda_um * scaleFft / (2 * SIZE).
    const lamUm = nm * 1e-3;
    const dxUm = lamUm * scaleFft / nFft;
    const dyUm = dxUm;
    const cropHalf = 20, cropSize = cropHalf * 2 + 1;
    const psfGrid = new Array(cropSize * cropSize);
    const psfLogGrid = new Array(cropSize * cropSize);
    for (let cy = -cropHalf; cy <= cropHalf; cy++) {
      const sy = Math.max(0, Math.min(nFft - 1, origin + cy));
      for (let cx = -cropHalf; cx <= cropHalf; cx++) {
        const sx = Math.max(0, Math.min(nFft - 1, origin + cx));
        const norm = peakVal > 0 ? fullI[sy * nFft + sx] / peakVal : 0;
        const outIdx = (cropHalf - cy) * cropSize + (cx + cropHalf);
        psfGrid[outIdx] = norm;
        psfLogGrid[outIdx] = Math.max(-4, Math.log10(Math.max(1e-4, norm)));
      }
    }
    const sliceX = range(nFft, sx => (peakVal > 0 ? fullI[peakIy * nFft + sx] / peakVal : 0));
    const sliceY = range(nFft, sy => (peakVal > 0 ? fullI[sy * nFft + peakIx] / peakVal : 0));
    const hwHalfX = halfWidthAt(sliceX, peakIx, dxUm, 0.5);
    const hwHalfY = halfWidthAt(sliceY, peakIy, dyUm, 0.5);
    const wE2X = halfWidthAt(sliceX, peakIx, dxUm, Math.exp(-2));
    const wE2Y = halfWidthAt(sliceY, peakIy, dyUm, Math.exp(-2));
    return {
      kind: "wavefront",
      nm,
      field: f,
      epd: a.aperture.epdMm,
      w0: a.aperture.w0,
      apodization: a.aperture.apodization,
      wfSize,
      wfGrid,
      validWf,
      totalWf,
      opdMin,
      opdMax,
      pv,
      rms,
      rmsWeighted,
      strehlMarechal,
      noll,
      fringe,
      dominant,
      psf: {
        size: cropSize,
        grid: psfGrid,
        logGrid: psfLogGrid,
        dxUm,
        dyUm,
        spanXUm: cropHalf * dxUm,
        spanYUm: cropHalf * dyUm,
        strehl: strehlFft,
        peakShiftXUm: (peakIx - origin) * dxUm,
        peakShiftYUm: (peakIy - origin) * dyUm,
        fwhmXUm: hwHalfX != null ? 2 * hwHalfX : null,
        fwhmYUm: hwHalfY != null ? 2 * hwHalfY : null,
        wE2XUm: wE2X,
        wE2YUm: wE2Y,
        naS: Number.isFinite(naS) ? naS : naEff,
        naT: Number.isFinite(naT) ? naT : naEff,
      },
      warnings: Array.from(warnings),
    };
  }

  function compareWavefront(a, ref, fieldIndex = 0, waveIndex = a.wavelengths.primaryIndex, opts = {}) {
    const cur = wavefrontPsf(a, fieldIndex, waveIndex, opts);
    if (!ref) return cur;
    const match = matchReference(a, ref, fieldIndex, waveIndex);
    if (match.issue) return { ...cur, issue: match.issue };
    let base;
    try { base = wavefrontPsf(ref, match.field, match.wave, opts); }
    catch (err) { return { ...cur, issue: "基准计算失败，" + err.message }; }
    let dMin = Infinity, dMax = -Infinity, dVar = 0, dCnt = 0;
    const deltaGrid = cur.wfGrid.map((v, i) => {
      const b = base.wfGrid[i];
      if (v == null || b == null) return null;
      const d = v - b;
      if (d < dMin) dMin = d;
      if (d > dMax) dMax = d;
      dVar += d * d;
      dCnt++;
      return d;
    });
    const deltaNoll = cur.noll.map((z, i) => ({ ...z, base: base.noll[i].value, delta: z.value - base.noll[i].value }));
    const deltaFringe = cur.fringe.map((z, i) => ({ ...z, base: base.fringe[i].value, delta: z.value - base.fringe[i].value }));
    return {
      ...cur,
      base,
      deltaGrid,
      deltaMin: dCnt ? dMin : 0,
      deltaMax: dCnt ? dMax : 0,
      deltaRms: dCnt ? Math.sqrt(dVar / dCnt) : 0,
      deltaNoll,
      deltaFringe,
      warnings: [...cur.warnings.map(s => "当前 · " + s), ...base.warnings.map(s => "基准 · " + s)],
    };
  }

  function wavefrontCsv(wf, basisMode = "noll") {
    const list = basisMode === "fringe" ? (wf.deltaFringe || wf.fringe) : (wf.deltaNoll || wf.noll);
    const lines = [
      ["section", "index", "name", "value_waves", ...(wf.base ? ["base_waves", "delta_waves"] : [])].join(","),
      ...list.map(z => [
        basisMode.toUpperCase(),
        "Z" + z.j,
        z.name,
        z.value.toFixed(8),
        ...(wf.base ? [z.base.toFixed(8), z.delta.toFixed(8)] : []),
      ].join(",")),
      "",
      ["summary", "nm", "field_x_deg", "field_y_deg", "pv_waves", "rms_waves", "rms_weighted_waves", "strehl_fft", "fwhm_x_um", "fwhm_y_um"].join(","),
      ["METRICS", wf.nm, wf.field.x, wf.field.y, wf.pv.toFixed(6), wf.rms.toFixed(6), wf.rmsWeighted.toFixed(6),
        wf.psf.strehl.toFixed(6), wf.psf.fwhmXUm?.toFixed(4) ?? "", wf.psf.fwhmYUm?.toFixed(4) ?? ""].join(","),
      "",
      "WAVEFRONT_OPD_GRID_WAVES (rows top-to-bottom T=+1..-1, cols left-to-right S=-1..+1)",
    ];
    const grid = wf.deltaGrid || wf.wfGrid;
    for (let r = 0; r < wf.wfSize; r++) {
      const row = [];
      for (let c = 0; c < wf.wfSize; c++) {
        const v = grid[r * wf.wfSize + c];
        row.push(v == null ? "" : v.toFixed(6));
      }
      lines.push(row.join(","));
    }
    return lines.join("\r\n") + "\r\n";
  }

  return {
    compute, csv, createComparator, mtfCase, mtfRow, mtfSummary, mtfTableCsv,
    wavefrontPsf, compareWavefront, wavefrontCsv,
  };
})();
if (typeof module !== "undefined") module.exports = OpticsAnalysis;
