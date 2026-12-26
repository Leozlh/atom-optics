/* Offline Zemax-style optical design engine for cold-atom quantum computing.
 * Runs identically in the browser and Node.js with zero external dependencies. */
"use strict";
const OpticsDesign = (() => {
  const { GLASS, CATALOG, PRESETS, SOURCES } =
    typeof module !== "undefined" ? require("./catalog.js") : OpticsCatalog;

  const {
    COATINGS, attachSurfaceGlasses, getSurfaceGlasses, withCustomGlasses,
    listGlasses, refractiveIndex, parseAgf, surfaceReflectance, computeTransmission,
  } = typeof module !== "undefined" ? require("./glass.js") : OpticsGlass;
  const ZmxMod = typeof module !== "undefined" ? require("./zmx.js") : OpticsZmx;
  const { ATOM_SPECIES, calcRb87Trap, calcDipoleTrap } =
    typeof module !== "undefined" ? require("./trap.js") : OpticsTrap;
  const TolMod = typeof module !== "undefined" ? require("./tolerance.js") : OpticsTolerance;

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function resolvePart(comp) {
    if (comp.part && !CATALOG[comp.part] && !comp.r1 && !comp.f && !comp.g && !comp.glass && !comp.surfaces?.length)
      throw Error("器件库没有型号 " + comp.part + "，请提供完整处方");
    const base = CATALOG[comp.part] || {};
    return { ...base, ...comp };
  }

  function surfaceSag(face, y) {
    const c = face.R ? 1/face.R : 0;
    const arg = 1-(1+(face.conic||0))*c*c*y*y;
    if (arg<0 && face.surfType==="EVENASPH") throw Error(face.id+" 通光口径超出圆锥面定义范围");
    return c*y*y/(1+Math.sqrt(Math.max(0,arg))) + (face.asphere||[]).reduce((v,a,j)=>v+a*y**(4+2*j),0);
  }

  // Expand component-level LDE into exact Zemax-style sequential optical surfaces.
  function expandSurfaces(design) {
    const surfs = [];
    let z = 0;
    const comps = design.components || [];
    for (let ci = 0; ci < comps.length; ci++) {
      const c = resolvePart(comps[ci]);
      const id = c.id || ("S" + ci);
      const label = c.label || id;
      const dAfter = Number(c.d || 0);
      const ca = Number(c.ca ?? 12.0);
      const kind = c.kind || "STOP";
      if(!["STOP","IMAGE","OBJECTIVE","REAL_OBJECTIVE","PARAXIAL","DOUBLET","SINGLET","WINDOW","PLATE","SURFACE"].includes(kind))
        throw Error("尚不支持元件类型 "+kind);
      const pertElem = {
        decenterX: Number(c.decenterX || 0), decenterY: Number(c.decenterY || 0),
        tiltXDeg: Number(c.tiltXDeg || 0), tiltYDeg: Number(c.tiltYDeg || 0),
        deltaN: Number(c.deltaN || 0),
      };
      const pertS1 = {
        ...pertElem,
        deltaR: Number(c.deltaR || 0),
        tirrWaves: Number(c.tirrWaves || 0),
        tirrAngle: Number(c.tirrAngle || 0),
        surfTiltX: Number(c.surfTiltX || 0), surfTiltY: Number(c.surfTiltY || 0),
      };

      if (kind === "STOP" || kind === "IMAGE") {
        surfs.push({
          ci, subIndex: 0, id, label, surfType: kind === "IMAGE" ? "IMAGE" : "STOP",
          R: 0, d: dAfter, glass: "AIR", ca, z, isStop: kind === "STOP" && c.isStop !== false, isImage: kind === "IMAGE",
          part: c.part || "", ...pertElem,
        });
        z += dAfter;
      } else if (kind === "DOUBLET") {
        const rev = Boolean(c.reversed);
        const r1 = rev ? -Number(c.r3 || 0) : Number(c.r1 || 0);
        const r2 = rev ? -Number(c.r2 || 0) : Number(c.r2 || 0);
        const r3 = rev ? -Number(c.r1 || 0) : Number(c.r3 || 0);
        const t1 = rev ? Number(c.t2 || 2.2) : Number(c.t1 || 5.0);
        const t2 = rev ? Number(c.t1 || 5.0) : Number(c.t2 || 2.2);
        const g1 = rev ? (c.g2 || "N-SF6HT") : (c.g1 || "N-BAF10");
        const g2 = rev ? (c.g1 || "N-BAF10") : (c.g2 || "N-SF6HT");
        const stopSub = c.isStop ? (c.stopSubIndex ?? 0) : -1;
        surfs.push({ ci, subIndex: 0, id, label: label + " (S1)", surfType: "STANDARD", R: r1, d: t1, glass: g1, ca, z, isStop: stopSub === 0, part: c.part || "", fNominal: c.f, ...pertS1 });
        z += t1;
        surfs.push({ ci, subIndex: 1, id, label: label + " (胶合)", surfType: "STANDARD", R: r2, d: t2, glass: g2, ca, z, isStop: stopSub === 1, part: c.part || "", ...pertElem });
        z += t2;
        surfs.push({ ci, subIndex: 2, id, label: label + " (S3)", surfType: "STANDARD", R: r3, d: dAfter, glass: "AIR", ca, z, isStop: stopSub === 2, part: c.part || "", ...pertElem });
        z += dAfter;
      } else if (kind === "SINGLET") {
        const rev = Boolean(c.reversed);
        const r1 = rev ? -Number(c.r2 || 0) : Number(c.r1 || 0);
        const r2 = rev ? -Number(c.r1 || 0) : Number(c.r2 || 0);
        const t1 = Number(c.t1 || c.t || 3.2);
        const g1 = c.g1 || c.g || "N-BK7";
        const stopSub = c.isStop ? (c.stopSubIndex ?? 0) : -1;
        surfs.push({ ci, subIndex: 0, id, label: label + " (S1)", surfType: "STANDARD", R: r1, d: t1, glass: g1, ca, z, isStop: stopSub === 0, part: c.part || "", fNominal: c.f, ...pertS1 });
        z += t1;
        surfs.push({ ci, subIndex: 1, id, label: label + " (S2)", surfType: "STANDARD", R: r2, d: dAfter, glass: "AIR", ca, z, isStop: stopSub === 1, part: c.part || "", ...pertElem });
        z += dAfter;
      } else if (kind === "WINDOW" || kind === "PLATE") {
        const t = Number(c.t ?? 4.0);
        const g = c.g || "F_SILICA";
        const stopSub = c.isStop ? (c.stopSubIndex ?? 0) : -1;
        surfs.push({ ci, subIndex: 0, id, label: label + " (前)", surfType: "STANDARD", R: 0, d: t, glass: g, ca, z, isStop: stopSub === 0, part: c.part || "", isWindow: kind === "WINDOW", ...pertS1 });
        z += t;
        surfs.push({ ci, subIndex: 1, id, label: label + " (后)", surfType: "STANDARD", R: 0, d: dAfter, glass: "AIR", ca, z, isStop: stopSub === 1, part: c.part || "", ...pertElem });
        z += dAfter;
      } else if (kind === "OBJECTIVE" || kind === "PARAXIAL") {
        const f = Number(c.f ?? 20.0);
        const na = Number(c.na || Math.min(0.85, ca / Math.max(1, f)));
        const compT = Number(c.compThickness ?? 0);
        const compG = c.compGlass || "F_SILICA";
        surfs.push({
          ci, subIndex: 0, id, label, surfType: kind === "OBJECTIVE" ? "OBJECTIVE" : "PARAXIAL",
          R: 0, d: dAfter, glass: "AIR", ca, z, f, na, compThickness: compT, compGlass: compG,
          isStop: Boolean(c.isStop), part: c.part || "", fNominal: f, ...pertElem,
        });
        z += dAfter;
      } else if (kind === "REAL_OBJECTIVE") {
        const faces = c.surfaces, rev = Boolean(c.reversed), sign = rev ? -1 : 1;
        if (!Array.isArray(faces) || !faces.length) throw Error("物镜 " + id + " 缺少 surfaces 处方列表");
        for (let j=0; j<faces.length; j++) {
          const k=rev ? faces.length-1-j : j, face=faces[k];
          const gap=rev ? faces[k-1] : face, last=j===faces.length-1;
          const d=last ? dAfter : Number(gap.d ?? 0);
          const asphere=(face.asphere ?? []).map(v=>sign*Number(v));
          surfs.push({ci, subIndex: j, rawSubIndex: k, id:id+"_"+(j+1), label:face.label || (label+" S"+(j+1)),
            surfType:face.surfType || (asphere.length?"EVENASPH":"STANDARD"),
            R:sign*Number(face.R ?? 0), d, glass:last?"AIR":gap.glass || "AIR",
            ca:Number(face.ca ?? ca), conic:Number(face.conic ?? 0), asphere, z,
            isStop: Boolean(face.isStop) || (Boolean(c.isStop) && j === Number(c.stopSubIndex ?? 0)),
            coating:face.coating, coatingR:face.coatingR,
            part:c.part || "", ...(j===0?pertS1:pertElem)});
          z += d;
        }
        const group=surfs.slice(-faces.length);
        for(let k=1;k<group.length;k++){
          const a=group[k-1], b=group[k];
          for(let r=0;r<=128;r++){
            const y=r*Math.min(a.ca,b.ca)/128;
            if(a.d+surfaceSag(b,y)-surfaceSag(a,y)<-1e-9)
              throw Error(a.id+" 与 "+b.id+" 在通光口径内相交，请核对半径和间距");
          }
        }
      } else if (kind === "SURFACE") {
        const asph = Array.isArray(c.asphere) ? c.asphere.map(Number) : [];
        const hasAsph = asph.some(v => Math.abs(v) > 0);
        surfs.push({
          ci, subIndex: 0, id, label,
          surfType: c.surfType === "EVENASPH" || hasAsph ? "EVENASPH" : (c.surfType || "STANDARD"),
          asphere: asph,
          R: Number(c.r || c.R || 0), d: dAfter, glass: c.glass || c.g || "AIR",
          ca, z, conic: Number(c.conic || 0), isStop: Boolean(c.isStop), part: c.part || "", ...pertS1,
        });
        z += dAfter;
      }
    }
    const stopCandidates = surfs.map((s, idx) => ({ s, idx })).filter(({ s }) => s.isStop && !s.isImage);
    if (!stopCandidates.length && surfs.length >= 2 && !surfs[0].isImage) {
      surfs[0].isStop = true;
    } else if (stopCandidates.length > 1) {
      const chosen = stopCandidates.find(({ s }) => s.surfType !== "STOP") || stopCandidates[0];
      surfs.forEach((s, idx) => { s.isStop = idx === chosen.idx; });
    }
    for(const s of surfs){
      if(!["STOP","IMAGE","OBJECTIVE","PARAXIAL","STANDARD","EVENASPH"].includes(s.surfType))
        throw Error("尚不支持表面类型 "+s.surfType);
      if (![s.R,s.ca,s.d,s.conic??0,...(s.asphere||[])].every(Number.isFinite) || s.ca<=0 || (s.f!==undefined && (!Number.isFinite(s.f)||s.f===0)))
        throw Error("请检查 "+s.id+" 的曲率、口径与间距");
    }
    attachSurfaceGlasses(surfs, design.customGlasses);
    return surfs;
  }

  // Complex-q reduced-angle ABCD Gaussian propagation.
  // Reduced q_tilde = q / n, so 1/q_tilde = n/R - i * M^2 * lambda0 / (pi * w^2).
  function traceGaussian(surfs, waveNm, w0Mm, z0Mm = 0, m2 = 1.0) {
    return withCustomGlasses(getSurfaceGlasses(surfs), () => _traceGaussian(surfs, waveNm, w0Mm, z0Mm, m2));
  }
  function _traceGaussian(surfs, waveNm, w0Mm, z0Mm = 0, m2 = 1.0) {
    const lamMm = waveNm * 1e-6;
    const zR0 = (Math.PI * w0Mm * w0Mm) / (m2 * lamMm);
    // Initial q_tilde at z = 0 (beam waist located at z0Mm relative to z=0).
    let qr = -z0Mm;
    let qi = zR0;
    let nCur = 1.0;

    const invQ = (re, im) => {
      const den = re * re + im * im;
      return [re / den, -im / den];
    };
    const beamRadius = (re, im) => {
      const [, invIm] = invQ(re, im);
      return Math.sqrt(Math.max(1e-12, -(m2 * lamMm) / (Math.PI * Math.min(-1e-18, invIm))));
    };

    const profile = []; // [{z, w}]
    const atSurface = [];
    const internalWaists = [];
    let zAcc = 0;

    for (let i = 0; i < surfs.length; i++) {
      const s = surfs[i];
      const wHere = beamRadius(qr, qi);
      atSurface.push({
        si: i, ci: s.ci, id: s.id, label: s.label, z: s.z, w: wHere, ca: s.ca,
        fillRatio: s.ca > 0 ? wHere / s.ca : 0,
        surfType: s.surfType, glass: s.glass, fNominal: s.fNominal,
      });

      // Apply refraction at surface i (update 1/q_tilde -> 1/q_tilde + C).
      const nNext = s.glass === "MIRROR" ? nCur : refractiveIndex(s.glass, waveNm);
      let C = 0;
      if (s.surfType === "OBJECTIVE" || s.surfType === "PARAXIAL") {
        C = -1.0 / s.f;
      } else if (["STANDARD","EVENASPH"].includes(s.surfType) && Math.abs(s.R) > 1e-9) {
        C = -(nNext - nCur) / s.R;
      }
      if (Math.abs(C) > 1e-15) {
        const [ir, ii] = invQ(qr, qi);
        const nr = ir + C, ni = ii;
        const den = nr * nr + ni * ni;
        qr = nr / den;
        qi = -ni / den;
      }
      nCur = nNext;

      // Sample propagation across thickness d in medium nCur.
      const d = s.d || 0;
      if (d > 0) {
        const zWaistLocal = -qr * nCur;
        const steps = Math.max(8, Math.min(48, Math.ceil(d / 6)));
        for (let k = 0; k <= steps; k++) {
          const dz = (d * k) / steps;
          const qtr = qr + dz / nCur;
          const wk = beamRadius(qtr, qi);
          if (k > 0 || profile.length === 0) profile.push({ z: zAcc + dz, w: wk });
        }
        // Record any waist inside this segment (and exact waist sample!).
        if (zWaistLocal > 0.01 && zWaistLocal < d - 0.01) {
          const wMin = beamRadius(0, qi);
          const zW = zAcc + zWaistLocal;
          profile.push({ z: zW, w: wMin });
          // An image plane (e.g. trapped atoms) is not a glass surface.
          const next = surfs[i+1];
          const distNext = next && !next.isImage ? d-zWaistLocal : Infinity;
          const nearest = distNext < zWaistLocal ? next : s;
          internalWaists.push({
            z: zW, w: wMin, inGlass: nCur > 1.05,
            nearOptic: Math.min(zWaistLocal,distNext)<3,
            nearestId:nearest.id, nearestCi:nearest.ci,
            afterId: s.id, afterCi: s.ci,
          });
        }
        qr += d / nCur;
        zAcc += d;
      } else if (profile.length === 0) {
        profile.push({ z: zAcc, w: wHere });
      }
    }

    profile.sort((a, b) => a.z - b.z);
    const wFinal = beamRadius(qr, qi);
    const zFocusOffset = -qr * nCur; // distance from image plane to true Gaussian waist
    const wMinFinal = beamRadius(0, qi);
    const zRFinal = (Math.PI * wMinFinal * wMinFinal) / (m2 * lamMm);
    return {
      waveNm, profile, atSurface, internalWaists,
      totalLength: zAcc,
      wAtImage: wFinal,
      wWaist: wMinFinal,
      zWaistOffset: zFocusOffset,
      zRayleigh: zRFinal,
    };
  }

  // Exact 3D skew real ray trace through sequential surfaces.
  // Includes exact Abbe-sine aplanatic objective + optional plane-parallel glass window compensation.
  function traceRay3D(surfs, waveNm, x0, y0, L0, M0, N0) {
    return withCustomGlasses(getSurfaceGlasses(surfs), () => _traceRay3D(surfs, waveNm, x0, y0, L0, M0, N0));
  }
  function _traceRay3D(surfs, waveNm, x0, y0, L0, M0, N0) {
    let x = x0, y = y0, zLocal = 0;
    let L = L0, M = M0, N = N0;
    let nCur = 1.0;
    let opl = x0 * L0 + y0 * M0;
    let clipped = false;
    // Keep propagating clipped reference rays for OPD, but report only the first failure.
    let failReason = "", failSurface = -1;
    function fail(index, reason) {
      if (clipped) return;
      clipped = true;
      failSurface = index;
      failReason = reason;
    }
    const pts = [{ x, y, z: 0 }];

    for (let i = 0; i < surfs.length; i++) {
      const s = surfs[i];
      let R = s.R || 0;
      if (Math.abs(R) > 1e-9 && s.deltaR) R += s.deltaR;
      const c = Math.abs(R) > 1e-9 ? 1.0 / R : 0;
      const kappa = s.conic || 0;
      const dxS = s.decenterX || 0, dyS = s.decenterY || 0;
      const txRad = (((s.tiltXDeg || 0)+(s.surfTiltX || 0)) * Math.PI) / 180;
      const tyRad = (((s.tiltYDeg || 0)+(s.surfTiltY || 0)) * Math.PI) / 180;

      // Local element decenter/tilt transform for real tolerance analysis.
      let xl = x - dxS, yl = y - dyS, zl = zLocal;
      let Ll = L, Ml = M, Nl = N;
      if (Math.abs(txRad) > 1e-12 || Math.abs(tyRad) > 1e-12) {
        const cx = Math.cos(txRad), sx = Math.sin(txRad);
        const cy = Math.cos(tyRad), sy = Math.sin(tyRad);
        const y1 = (y - dyS) * cx + zLocal * sx;
        const z1 = -(y - dyS) * sx + zLocal * cx;
        xl = (x - dxS) * cy - z1 * sy;
        yl = y1;
        zl = (x - dxS) * sy + z1 * cy;
        const M1 = M * cx + N * sx;
        const N1 = -M * sx + N * cx;
        Ll = L * cy - N1 * sy;
        Ml = M1;
        Nl = L * sy + N1 * cy;
      }

      // 1. Intersect ray with surface i at local vertex z = 0.
      let tHit = 0;
      if (Math.abs(c) < 1e-12) {
        if (Math.abs(Nl) < 1e-12) { fail(i, "平行于平面"); break; }
        tHit = -zl / Nl;
      } else {
        const A = c * (Ll * Ll + Ml * Ml + (1 + kappa) * Nl * Nl);
        const B = c * (xl * Ll + yl * Ml + (1 + kappa) * zl * Nl) - Nl;
        const C = c * (xl * xl + yl * yl + (1 + kappa) * zl * zl) - 2 * zl;
        const disc = B * B - A * C;
        if (disc < 0) { fail(i, "未命中球面"); break; }
        const sq = Math.sqrt(disc);
        tHit = Math.abs(B) < 1e-12 ? (-B - sq) / A : (B < 0 ? C / (-B + sq) : (-B - sq) / A);
      }

      // Refine the conic intersection with the even-asphere sag (A4, A6, ...).
      let grad;
      if (s.asphere?.length) {
        for (let step=0; step<7; step++) {
          const X=xl+tHit*Ll, Y=yl+tHit*Ml, r2=X*X+Y*Y;
          const root=Math.sqrt(Math.max(1e-12,1-(1+kappa)*c*c*r2));
          let sag=c*r2/(1+root);
          grad=c/root;
          for(let j=0;j<s.asphere.length;j++){
            sag+=s.asphere[j]*r2**(j+2);
            grad+=2*(j+2)*s.asphere[j]*r2**(j+1);
          }
          const err=sag-zl-tHit*Nl;
          if(Math.abs(err)<1e-12)break;
          const slope=grad*(X*Ll+Y*Ml)-Nl;
          if(step===6 || Math.abs(slope)<1e-12){fail(i, "非球面求交未收敛");break}
          tHit-=err/slope;
        }
      }
      xl += tHit * Ll;
      yl += tHit * Ml;
      const zSurfL = zl + tHit * Nl;
      opl += nCur * tHit;

      // Clear aperture check (skip image plane so we still record spot coordinates).
      const rHit = Math.hypot(xl, yl);
      if (!s.isImage && s.ca > 0 && rHit > s.ca + 1e-6) {
        fail(i, `超出 ${s.id} 通光口径`);
      }

      // 2. Refract / bend ray at surface i.
      if (s.surfType === "OBJECTIVE") {
        const f = s.f;
        const xf = f * (Ll / Math.max(1e-9, Nl));
        const yf = f * (Ml / Math.max(1e-9, Nl));
        const dx = xf - xl, dy = yf - yl;
        const rPupil = Math.hypot(dx, dy);
        const tComp = Math.max(0, s.compThickness || 0);
        const nW = tComp > 0 ? refractiveIndex(s.compGlass || "F_SILICA", waveNm) : 1.0;
        const zFocusNominal = f + tComp * (1.0 - 1.0 / nW);
        const zAir = Math.max(1e-3, zFocusNominal - tComp);

        let sinT = Math.min(0.95, rPupil / Math.hypot(rPupil, zFocusNominal));
        if (rPupil > 1e-12) {
          for (let it = 0; it < 6; it++) {
            const cosT = Math.sqrt(Math.max(1e-9, 1 - sinT * sinT));
            const denW = Math.sqrt(Math.max(1e-9, nW * nW - sinT * sinT));
            const val = zAir * (sinT / cosT) + tComp * (sinT / denW) - rPupil;
            const dVal = zAir / (cosT * cosT * cosT) + tComp * (nW * nW) / (denW * denW * denW);
            sinT = Math.max(0, Math.min(0.96, sinT - val / Math.max(1e-9, dVal)));
          }
        } else {
          sinT = 0;
        }
        const cosT = Math.sqrt(Math.max(1e-9, 1 - sinT * sinT));
        const uX = rPupil > 1e-12 ? (dx / rPupil) * sinT : 0;
        const uY = rPupil > 1e-12 ? (dy / rPupil) * sinT : 0;
        const uZ = cosT;

        const denW = Math.sqrt(Math.max(1e-9, nW * nW - sinT * sinT));
        const oplNominalProp = zAir / cosT + (tComp > 0 ? (tComp * nW * nW) / denW : 0);
        const oplAxialNominal = zAir + tComp * nW;
        opl += (oplAxialNominal - oplNominalProp) - (xl * Ll + yl * Ml);
        Ll = uX; Ml = uY; Nl = uZ;
      } else if (s.surfType === "PARAXIAL") {
        const f = s.f;
        const slopeX = Ll / Nl - xl / f;
        const slopeY = Ml / Nl - yl / f;
        const norm = Math.hypot(slopeX, slopeY, 1.0);
        Ll = slopeX / norm; Ml = slopeY / norm; Nl = 1.0 / norm;
        opl -= (xl * xl + yl * yl) / (2 * f);
      } else if (s.surfType === "STANDARD" || s.surfType === "EVENASPH") {
        let nNext = s.glass === "MIRROR" ? nCur : refractiveIndex(s.glass, waveNm);
        if (s.glass !== "AIR" && s.glass !== "MIRROR" && s.deltaN) nNext = Math.max(1.01, nNext + s.deltaN);
        if (Math.abs(nNext - nCur) > 1e-12 || s.glass === "MIRROR") {
          let nx = c * xl, ny = c * yl, nz = c * (1 + kappa) * zSurfL - 1.0;
          if(grad!==undefined){nx=grad*xl; ny=grad*yl; nz=-1;}
          // ISO 10110-5 TIRR surface irregularity (spherical + astigmatism PV in HeNe waves).
          if (s.tirrWaves && s.ca > 1e-6) {
            const ampMm = 0.5 * s.tirrWaves * 0.6328e-3;
            const phi = s.tirrAngle || 0, cp = Math.cos(phi), sp = Math.sin(phi);
            const xr = (xl * cp + yl * sp) / s.ca, yr = (-xl * sp + yl * cp) / s.ca;
            const r2 = xr * xr + yr * yr;
            const zIrr = ampMm * (r2 * r2 - r2 + 0.5 * (xr * xr - yr * yr));
            const dzXr = ampMm * (4 * r2 * xr - xr) / s.ca;
            const dzYr = ampMm * (4 * r2 * yr - 3 * yr) / s.ca;
            nx += dzXr * cp - dzYr * sp;
            ny += dzXr * sp + dzYr * cp;
            opl += (s.glass === "MIRROR" ? -2 * nCur : (nNext - nCur)) * zIrr;
          }
          const nLen = Math.hypot(nx, ny, nz) || 1.0;
          nx /= nLen; ny /= nLen; nz /= nLen;
          if (nx * Ll + ny * Ml + nz * Nl > 0) { nx = -nx; ny = -ny; nz = -nz; }
          const cosi = -(nx * Ll + ny * Ml + nz * Nl);
          if (s.glass === "MIRROR") {
            Ll += 2 * cosi * nx; Ml += 2 * cosi * ny; Nl += 2 * cosi * nz;
          } else {
            const mu = nCur / nNext;
            const sin2t = mu * mu * (1 - cosi * cosi);
            if (sin2t >= 1.0) { fail(i, "全反射 (TIR)"); break; }
            const cost = Math.sqrt(1 - sin2t);
            const fac = mu * cosi - cost;
            Ll = mu * Ll + fac * nx;
            Ml = mu * Ml + fac * ny;
            Nl = mu * Nl + fac * nz;
            const kLen = Math.hypot(Ll, Ml, Nl) || 1.0;
            Ll /= kLen; Ml /= kLen; Nl /= kLen;
            nCur = nNext;
          }
        }
      }

      // Transform back to global frame.
      let zSurf = zSurfL;
      if (Math.abs(txRad) > 1e-12 || Math.abs(tyRad) > 1e-12) {
        const cx = Math.cos(txRad), sx = Math.sin(txRad);
        const cy = Math.cos(tyRad), sy = Math.sin(tyRad);
        const x1 = xl * cy + zSurfL * sy;
        const z1 = -xl * sy + zSurfL * cy;
        x = x1 + dxS;
        y = yl * cx - z1 * sx + dyS;
        zSurf = yl * sx + z1 * cx;
        const L1 = Ll * cy + Nl * sy;
        const N1 = -Ll * sy + Nl * cy;
        L = L1; M = Ml * cx - N1 * sx; N = Ml * sx + N1 * cx;
      } else {
        x = xl + dxS; y = yl + dyS;
        L = Ll; M = Ml; N = Nl;
      }
      pts.push({ x, y, z: s.z + zSurf });

      if (i < surfs.length - 1) {
        zLocal = zSurf - (s.d || 0);
      }
    }

    const last = pts[pts.length - 1];
    return { x: last.x, y: last.y, z: last.z, L, M, N, opl, nImage: nCur, clipped, failReason, failSurface, pts };
  }

  // Dipole-trap physics (ATOM_SPECIES, calcRb87Trap, calcDipoleTrap) delegated to editor/trap.js.

  // Full Zemax-style analysis: Gaussian ABCD + Multi-Field 3D Real Ray Trace + Spot/OPD/Strehl + Rb-87 Trap + Warnings.
  // In-place unnormalised radix-2 FFT for a row (stride=1) or a column.
  // We need peak *intensity*, so translating the padded pupil changes no result.
  function fftLine(re,im,base,stride,n) {
    for(let i=1,j=0;i<n;i++){
      let bit=n>>1;
      for(;j&bit;bit>>=1)j^=bit;
      j^=bit;
      if(i>=j)continue;
      const a=base+i*stride,b=base+j*stride;
      const r=re[a],v=im[a];
      re[a]=re[b];im[a]=im[b];re[b]=r;im[b]=v;
    }
    for(let len=2;len<=n;len*=2) {
      const cos=Math.cos(-2*Math.PI/len),sin=Math.sin(-2*Math.PI/len);
      for(let k=0;k<n;k+=len){
        let wr=1,wi=0;
        for(let j=0;j<len/2;j++){
          const a=base+(k+j)*stride,b=a+len/2*stride;
          const tr=wr*re[b]-wi*im[b],ti=wr*im[b]+wi*re[b];
          re[b]=re[a]-tr;im[b]=im[a]-ti;re[a]+=tr;im[a]+=ti;
          const w=wr*cos-wi*sin;
          wi=wr*sin+wi*cos;wr=w;
        }
      }
    }
  }

  // Same nominal paraxial exit pupil and chief-centered sphere as Python.
  function pupilReference(surfs, waveNm, chief) {
    return withCustomGlasses(getSurfaceGlasses(surfs), () => _pupilReference(surfs, waveNm, chief));
  }
  function _pupilReference(surfs, waveNm, chief) {
    if (!surfs.at(-1).isImage || surfs.some(s => s.glass === "MIRROR" ||
        !["STOP","STANDARD","EVENASPH","IMAGE"].includes(s.surfType))) return null;
    let b = 0, d = 1, n = 1;
    for (const [i,s] of surfs.entries()) {
      if (s.isStop) { b = 0; d = 1; }
      if (["STANDARD","EVENASPH"].includes(s.surfType)) {
        const after = refractiveIndex(s.glass, waveNm);
        if (s.R) d -= b * (after - n) / s.R;
        n = after;
      }
      if (i + 1 < surfs.length) b += s.d * d / n;
    }
    const axial = d ? n*b/d : Infinity;
    return axial / chief.N;
  }

  function wavefrontMm(ray, chief, radius) {
    const x = ray.x-chief.x, y = ray.y-chief.y;
    if (radius === null) return ray.opl-chief.opl - (x*chief.L+y*chief.M);
    const p = x*ray.L + y*ray.M, q = Math.max(0,x*x+y*y-p*p);
    if (!ray.clipped && (!radius || q > radius*radius))
      throw Error("有效光线与参考球面无交点，请检查像面与出瞳");
    const root = Math.sqrt(Math.max(0,radius*radius-q));
    const sag = q / (radius + (radius < 0 ? -root : root));
    return ray.opl-chief.opl + ray.nImage*(sag-p);
  }

  function fieldDir(fxDeg, fyDeg) {
    const tx = Math.tan((fxDeg * Math.PI) / 180);
    const ty = Math.tan((fyDeg * Math.PI) / 180);
    const inv = 1 / Math.sqrt(1 + tx * tx + ty * ty);
    return [tx * inv, ty * inv, inv];
  }

  function formatFieldLabel(fxDeg, fyDeg) {
    const f = v => String(Number(Number(v).toFixed(4)));
    return Math.abs(fxDeg) <= 1e-9 ? f(fyDeg) + "°" : "(" + f(fxDeg) + "°, " + f(fyDeg) + "°)";
  }

  function paraxialEntrancePupil(surfs, waveNm) {
    return withCustomGlasses(getSurfaceGlasses(surfs), () => _paraxialEntrancePupil(surfs, waveNm));
  }
  function _paraxialEntrancePupil(surfs, waveNm) {
    const idx = surfs.findIndex(s => s.isStop && !s.isImage);
    const stopIndex = idx >= 0 ? idx : 0;
    if (stopIndex <= 0) return { stopIndex: 0, zEp: 0, epMag: 1 };
    let nCur = surfs[stopIndex - 1].glass === "MIRROR" ? 1.0 : refractiveIndex(surfs[stopIndex - 1].glass, waveNm);
    let y = 0.0, nu = 1.0;
    for (let i = stopIndex - 1; i >= 0; i--) {
      const s = surfs[i];
      y += Number(s.d || 0) * nu / nCur;
      const nPrev = i === 0 ? 1.0 : (surfs[i - 1].glass === "MIRROR" ? nCur : refractiveIndex(surfs[i - 1].glass, waveNm));
      if (s.surfType === "OBJECTIVE" || s.surfType === "PARAXIAL") {
        nu -= y / Math.max(1e-6, Number(s.f || 20));
      } else if (["STANDARD", "EVENASPH"].includes(s.surfType) && Math.abs(s.R || 0) > 1e-9) {
        nu -= y * (nPrev - nCur) / (-s.R);
      }
      nCur = nPrev;
    }
    const zEp = Math.abs(nu) > 1e-15 ? y / nu : 0;
    const epMag = Math.abs(nu) > 1e-15 ? 1.0 / nu : 1.0;
    return { stopIndex, zEp, epMag };
  }

  function resolveAperture(design, surfs, waveNm = null) {
    const wNm = waveNm ?? resolveWavelengths(design).primaryNm;
    const ep = paraxialEntrancePupil(surfs, wNm);
    const stopSurf = surfs[ep.stopIndex] || surfs[0] || { ca: 10 };
    const stopCa = Number(stopSurf.ca || 10);
    const stopEpCa = Math.abs(ep.epMag) * stopCa;
    const w0 = Number(design.w0 ?? 2.0);
    const z0 = Number(design.z0 || 0);
    const m2 = Number(design.m2 ?? 1.0);
    const apertureType = design.apertureType || "gaussian";
    const apodization = design.apodization || "gaussian";
    if (!["gaussian", "epd", "float_stop"].includes(apertureType)) throw Error("不支持的孔径类型：" + apertureType);
    if (!["gaussian", "uniform"].includes(apodization)) throw Error("不支持的切趾类型：" + apodization);
    if (![w0, z0, m2].every(Number.isFinite) || w0 <= 0 || m2 < 1) throw Error("请检查束腰 w₀、腰位 z₀ 与 M²");
    let rPupil;
    if (apertureType === "epd") {
      const epd = Number(design.epdMm);
      if (!Number.isFinite(epd) || epd <= 0) throw Error("入瞳直径 EPD 须为正数");
      rPupil = epd / 2;
    } else if (apertureType === "float_stop") {
      if (!(stopEpCa > 0)) throw Error("光阑半口径无效");
      rPupil = stopEpCa;
    } else {
      rPupil = Math.min(w0 * 1.25, stopEpCa * 0.95);
    }
    if (!Number.isFinite(rPupil) || rPupil <= 0) throw Error("入瞳半径无效");
    const fill = w0 / rPupil;
    const apodFactor = apodization === "uniform" ? 0 : (rPupil / w0) ** 2;
    const clipTransmission = apodization === "uniform" ? 1 : -Math.expm1(-2 * apodFactor);
    const polarization = design.polarization || "H";
    const species = design.species || "Rb87";
    return {
      apertureType, apodization, rPupil, epdMm: 2 * rPupil, w0, z0, m2,
      stopIndex: ep.stopIndex, zEp: ep.zEp, epMag: ep.epMag,
      fill, apodFactor, clipTransmission, polarization, species,
    };
  }

  function resolveWavelengths(design) {
    let list;
    if (Array.isArray(design.wavelengths) && design.wavelengths.length) {
      if (design.wavelengths.length > 12) throw Error("波长数量不能超过 12 个");
      list = design.wavelengths.map((w, i) => {
        const nm = Number(w?.nm);
        const weight = w?.weight == null ? 1 : Number(w.weight);
        if (!Number.isFinite(nm) || nm < 150 || nm > 20000) throw Error("第 " + (i + 1) + " 行波长超出范围 (150–20000 nm)");
        if (!Number.isFinite(weight) || weight < 0) throw Error("第 " + (i + 1) + " 行波长权重无效");
        return { nm, weight, primary: Boolean(w?.primary) };
      });
      if (!list.some(w => w.weight > 0)) throw Error("至少一个波长权重须大于 0");
      let pri = list.findIndex(w => w.primary);
      if (pri < 0) pri = 0;
      list.forEach((w, i) => { w.primary = i === pri; });
    } else {
      const wave = Number(design.wave ?? 813);
      const wave2 = Number(design.wave2 || 0);
      if (!Number.isFinite(wave) || wave <= 0 || !Number.isFinite(wave2) || wave2 < 0)
        throw Error("请检查波长、束腰、M² 与视场角");
      list = [{ nm: wave, weight: 1, primary: true }];
      if (wave2 > 0 && Math.abs(wave2 - wave) > 1e-9) list.push({ nm: wave2, weight: 0.5, primary: false });
    }
    const primaryIndex = list.findIndex(w => w.primary);
    const primaryNm = list[primaryIndex].nm;
    const secondary = list.find((w, i) => i !== primaryIndex && Math.abs(w.nm - primaryNm) > 1e-9);
    return { list, primaryIndex, primaryNm, secondaryNm: secondary ? secondary.nm : 0 };
  }

  function resolveFields(design) {
    let list;
    if (Array.isArray(design.fields) && design.fields.length) {
      if (design.fields.length > 12) throw Error("视场数量不能超过 12 个");
      list = design.fields.map((f, i) => {
        const x = Number(f?.x ?? 0), y = Number(f?.y ?? 0);
        const weight = f?.weight == null ? 1 : Number(f.weight);
        const vdx = Number(f?.vdx ?? 0), vdy = Number(f?.vdy ?? 0);
        const vcx = Number(f?.vcx ?? 0), vcy = Number(f?.vcy ?? 0);
        if (![x, y, weight, vdx, vdy, vcx, vcy].every(Number.isFinite) ||
            Math.hypot(x, y) > 75 || weight < 0 ||
            Math.abs(vdx) > 0.95 || Math.abs(vdy) > 0.95 ||
            vcx < -0.95 || vcx > 0.99 || vcy < -0.95 || vcy > 0.99)
          throw Error("第 " + (i + 1) + " 行视场或渐晕参数无效");
        return { x, y, weight, vdx, vdy, vcx, vcy };
      });
      if (!list.some(f => f.weight > 0)) throw Error("至少一个视场权重须大于 0");
    } else {
      const raw = (design.fieldsDeg && design.fieldsDeg.length ? design.fieldsDeg : [0, 0.5, 1.0]).map(Number);
      if (!raw.every(Number.isFinite)) throw Error("请检查波长、束腰、M² 与视场角");
      list = raw.map(y => ({ x: 0, y, weight: 1, vdx: 0, vdy: 0, vcx: 0, vcy: 0 }));
    }
    return list;
  }

  function computeVignetting(design) {
    const surfs = expandSurfaces(design);
    if (surfs.length < 2 || !surfs.at(-1).isImage) throw Error("设计须含光学元件并以 IMAGE 像面结束");
    const wInfo = resolveWavelengths(design);
    const wave = wInfo.primaryNm;
    const ap = resolveAperture(design, surfs, wave);
    const fList = resolveFields(design);
    const { rPupil, zEp } = ap;
    const cleanV = v => Math.abs(v) < 1e-4 ? 0 : Number(v.toFixed(4));
    return fList.map(f => {
      const [L0, M0, N0] = fieldDir(f.x, f.y);
      const tx = L0 / N0, ty = M0 / N0;
      const xcIn = -zEp * tx, ycIn = -zEp * ty;
      const ok = (px, py) => !traceRay3D(surfs, wave, px * rPupil + xcIn, py * rPupil + ycIn, L0, M0, N0).clipped;
      let cx = 0, cy = 0;
      if (!ok(0, 0)) {
        let found = false;
        for (const r of [0.15, 0.3, 0.5, 0.7, 0.85]) {
          for (const [dx, dy] of [[0, r], [0, -r], [r, 0], [-r, 0], [r, r], [-r, r], [r, -r], [-r, -r]]) {
            if (ok(dx, dy)) { cx = dx; cy = dy; found = true; break; }
          }
          if (found) break;
        }
        if (!found) return { ...f, vdx: 0, vdy: 0, vcx: 0, vcy: 0 };
      }
      const searchEdge = (dirX, dirY) => {
        let lo = 0, hi = 1;
        const maxT = dirX ? (dirX > 0 ? 1 - cx : 1 + cx) : (dirY > 0 ? 1 - cy : 1 + cy);
        hi = maxT;
        if (ok(cx + dirX * hi, cy + dirY * hi)) return hi;
        for (let it = 0; it < 22; it++) {
          const mid = 0.5 * (lo + hi);
          if (ok(cx + dirX * mid, cy + dirY * mid)) lo = mid; else hi = mid;
        }
        return lo;
      };
      const pxMax = cx + searchEdge(1, 0), pxMin = cx - searchEdge(-1, 0);
      const pyMax = cy + searchEdge(0, 1), pyMin = cy - searchEdge(0, -1);
      const vdx = Math.max(-0.95, Math.min(0.95, cleanV(0.5 * (pxMax + pxMin))));
      const vdy = Math.max(-0.95, Math.min(0.95, cleanV(0.5 * (pyMax + pyMin))));
      const vcx = Math.max(-0.95, Math.min(0.99, cleanV(1 - 0.5 * (pxMax - pxMin))));
      const vcy = Math.max(-0.95, Math.min(0.99, cleanV(1 - 0.5 * (pyMax - pyMin))));
      return { ...f, vdx, vdy, vcx, vcy };
    });
  }

  function expandComponentToSurfaces(design, ci) {
    const out = clone(design);
    const comps = out.components || [];
    if (!Number.isInteger(ci) || ci < 0 || ci >= comps.length) throw Error("元件索引无效");
    const c = comps[ci];
    if (["IMAGE", "PARAXIAL", "OBJECTIVE", "SURFACE"].includes(c.kind)) return out;
    const surfs = expandSurfaces(out).filter(s => s.ci === ci);
    if (!surfs.length) return out;
    const replacement = surfs.map((s, idx) => {
      const last = idx === surfs.length - 1;
      const item = {
        id: surfs.length === 1 ? (c.id || s.id) : `${c.id || "S" + ci}_${idx + 1}`,
        kind: "SURFACE",
        surfType: s.surfType === "EVENASPH" ? "EVENASPH" : "STANDARD",
        label: s.label,
        R: Number(s.R || 0),
        d: Number(s.d || 0),
        glass: s.glass || "AIR",
        ca: Number(s.ca || 12),
        conic: Number(s.conic || 0),
        asphere: Array.isArray(s.asphere) ? s.asphere.slice() : [],
        varD: last ? Boolean(c.varD) : false,
      };
      if (s.isStop) item.isStop = true;
      return item;
    });
    comps.splice(ci, 1, ...replacement);
    return out;
  }

  function setStopSurface(design, surfIdx) {
    let out = clone(design);
    let surfs = expandSurfaces(out);
    if (!Number.isInteger(surfIdx) || surfIdx < 0 || surfIdx >= surfs.length) throw Error("表面索引无效");
    if (surfs[surfIdx].isImage) throw Error("像面不能设为孔径光阑 (STO)");
    let target = surfs[surfIdx];
    const targetComp = out.components[target.ci];
    if (["DOUBLET", "SINGLET", "WINDOW", "PLATE"].includes(targetComp.kind) && target.subIndex > 0) {
      out = expandComponentToSurfaces(out, target.ci);
      surfs = expandSurfaces(out);
      target = surfs[surfIdx];
    }
    for (const comp of out.components) {
      if (comp.kind === "STOP") comp.isStop = false;
      else {
        delete comp.isStop;
        delete comp.stopSubIndex;
      }
      if (comp.kind === "REAL_OBJECTIVE" && Array.isArray(comp.surfaces)) {
        comp.surfaces.forEach(f => { delete f.isStop; });
      }
    }
    const chosen = out.components[target.ci];
    if (chosen.kind === "REAL_OBJECTIVE") {
      if (!Array.isArray(chosen.surfaces)) chosen.surfaces = clone(resolvePart(chosen).surfaces);
      const rawIdx = target.rawSubIndex ?? target.subIndex ?? 0;
      chosen.surfaces[rawIdx].isStop = true;
    } else if (chosen.kind === "STOP") {
      chosen.isStop = true;
    } else {
      chosen.isStop = true;
    }
    return out;
  }

  function paraxialEfl(surfs, waveNm) {
    return withCustomGlasses(getSurfaceGlasses(surfs), () => _paraxialEfl(surfs, waveNm));
  }
  function _paraxialEfl(surfs, waveNm) {
    let y = 1.0, nu = 0.0, n = 1.0;
    for (let i = 0; i < surfs.length; i++) {
      const s = surfs[i];
      if (s.surfType === "OBJECTIVE" || s.surfType === "PARAXIAL") {
        nu -= y / Math.max(1e-6, Number(s.f || 20));
      } else {
        const n2 = refractiveIndex(s.glass, waveNm);
        if (Math.abs(s.R || 0) > 1e-9) nu -= y * (n2 - n) / s.R;
        n = n2;
      }
      if (i + 1 < surfs.length) y += Number(s.d || 0) * nu / n;
    }
    return Math.abs(nu) > 1e-12 ? -n / nu : null;
  }

  function paraxialBfl(surfs, waveNm) {
    return withCustomGlasses(getSurfaceGlasses(surfs), () => _paraxialBfl(surfs, waveNm));
  }
  function _paraxialBfl(surfs, waveNm) {
    if (surfs.length < 2) return null;
    let y = 1.0, nu = 0.0, n = 1.0;
    for (let i = 0; i < surfs.length - 1; i++) {
      const s = surfs[i];
      if (s.surfType === "OBJECTIVE" || s.surfType === "PARAXIAL") {
        nu -= y / Math.max(1e-6, Number(s.f || 20));
      } else {
        const n2 = refractiveIndex(s.glass, waveNm);
        if (Math.abs(s.R || 0) > 1e-9) nu -= y * (n2 - n) / s.R;
        n = n2;
      }
      if (i < surfs.length - 2) y += Number(s.d || 0) * nu / n;
    }
    return Math.abs(nu) > 1e-12 ? (-n * y) / nu : null;
  }

  function geometryMetrics(surfs) {
    let minAirMm = Infinity, minGlassCenterMm = Infinity, minGlassEdgeMm = Infinity;
    let hasAir = false, hasGlass = false;
    const safeSag = (face, r) => {
      const c = face.R ? 1 / face.R : 0;
      const arg = 1 - (1 + (face.conic || 0)) * c * c * r * r;
      if (arg < 0) return NaN;
      return c * r * r / (1 + Math.sqrt(arg)) + (face.asphere || []).reduce((v, a, j) => v + a * r ** (4 + 2 * j), 0);
    };
    for (let i = 0; i < surfs.length - 1; i++) {
      const s = surfs[i];
      const d = Number(s.d || 0);
      if (!s.glass || s.glass === "AIR" || s.glass === "MIRROR") {
        hasAir = true;
        if (d < minAirMm) minAirMm = d;
      } else {
        hasGlass = true;
        if (d < minGlassCenterMm) minGlassCenterMm = d;
        const nxt = surfs[i + 1];
        const ca = Math.min(Number(s.ca || 0), Number(nxt.ca || 0));
        const sag1 = safeSag(s, ca), sag2 = safeSag(nxt, ca);
        const edge = Number.isFinite(sag1) && Number.isFinite(sag2) ? d + sag2 - sag1 : -Infinity;
        if (edge < minGlassEdgeMm) minGlassEdgeMm = edge;
      }
    }
    return {
      minAirMm: hasAir ? minAirMm : null,
      minGlassCenterMm: hasGlass ? minGlassCenterMm : null,
      minGlassEdgeMm: hasGlass && Number.isFinite(minGlassEdgeMm) ? minGlassEdgeMm : (hasGlass ? -999 : null),
    };
  }

  // Same scalar pupil, chief-ray reference and 1/e² crossing as compute_pop_psf.
  // This is an optional finite-pupil estimate, not a vector high-NA model.
  function computePSF(design, analysis=analyze(design)) {
    const {surfs,rPupil,fields,aperture}=analysis;
    const {chief,fieldXDeg=0,fieldYDeg,fieldDeg,waveNm,vignetting}=fields[0];
    const radius=pupilReference(surfs,waveNm,chief);
    const [L0,M0,N0]=fieldDir(fieldXDeg, fieldYDeg ?? fieldDeg);
    const zEp=aperture?.zEp || 0;
    const xcIn=-zEp*(L0/N0), ycIn=-zEp*(M0/N0);
    const {vdx=0,vdy=0,vcx=0,vcy=0}=vignetting||{};
    const w0=aperture ? aperture.w0 : Number(design.w0??2);
    const uniform=aperture?.apodization==="uniform";
    const grid=65,n=512,mid=n/2;
    const re=new Float64Array(n*n),im=new Float64Array(n*n);
    let sum=0,na=0,rho=0,energy=0,incident=0;
    for(let j=0;j<grid;j++)for(let i=0;i<grid;i++){
      const u=2*i/(grid-1)-1,v=2*j/(grid-1)-1;
      if(u*u+v*v>1)continue;
      const pxV=vdx+u*(1-vcx), pyV=vdy+v*(1-vcy);
      const x=pxV*rPupil,y=pyV*rPupil;
      const ray=traceRay3D(surfs,waveNm,x+xcIn,y+ycIn,L0,M0,N0);
      const amp=uniform ? 1 : Math.exp(-(x*x+y*y)/(w0*w0));
      incident+=amp*amp;
      if(ray.clipped)continue;
      energy+=amp*amp;
      rho=Math.max(rho,Math.hypot(u,v));
      na=Math.max(na,Math.hypot(ray.L-chief.L,ray.M-chief.M));
      const phase=2*Math.PI*wavefrontMm(ray,chief,radius)/(waveNm*1e-6);
      sum+=amp;
      re[j*n+i]=amp*Math.cos(phase);
      im[j*n+i]=amp*Math.sin(phase);
    }
    if(!(sum>0 && na>0))throw Error("没有有效聚焦孔径，无法估算焦斑");
    for(let i=0;i<grid;i++)fftLine(re,im,i*n,1,n);
    for(let i=0;i<n;i++)fftLine(re,im,i,n,n);
    function intensity(x,y){
      const k=((y+mid)%n)*n+(x+mid)%n;
      return re[k]*re[k]+im[k]*im[k];
    }
    let peak=0,cx=0,cy=0;
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const p=intensity(x,y);
      if(p>peak){peak=p;cx=x;cy=y}
    }
    const strehl=peak/(sum*sum),duUm=waveNm*1e-3*(grid-1)/(2*Math.max(1e-4,na/Math.max(rho,1e-9))*n);
    const target=Math.exp(-2);
    let prev=1;
    for(let i=1;cx+i<n;i++){
      const val=intensity(cx+i,cy)/peak;
      if(val<=target){
        const waistUm=(i-1+(prev-target)/(prev-val))*duUm;
        const apertureTransmission = energy/incident;
        const powerTransmittedMw = analysis.transmission.effectivePowerMw * aperture.clipTransmission * apertureTransmission;
        const peakIMwUm2 = powerTransmittedMw * peak / (n*n*energy*duUm*duUm);
        return {waistUm,strehl,duUm,apertureTransmission,powerTransmittedMw,peakIMwUm2,
          rb87:calcRb87Trap(waveNm,Number(design.powerMw??1.5),waistUm,strehl),
          atomTrap:calcDipoleTrap(design.species||"Rb87",waveNm,powerTransmittedMw,waistUm,waistUm,1,peakIMwUm2)};
      }
      prev=val;
    }
    throw Error("采样范围内未找到 1/e² 半径，请检查聚焦与采样范围");
  }

  // Integrate the same five annular zones as optics_design._ring_transmission.
  function ringTransmission(field, factor) {
    if (!field.clippedCount) return 1;
    const edges=[0,.15,.45,.71,.89,1];
    let total=0, kept=0, i=0;
    for(const [j,count] of [1,6,12,18,24].entries()){
      const a=edges[j]**2,b=edges[j+1]**2;
      const weight=factor ? Math.exp(-2*factor*a)-Math.exp(-2*factor*b) : b-a;
      total+=weight;
      for(let k=0;k<count;k++) if(!field.hits[i++].clipped) kept+=weight/count;
    }
    return kept/total;
  }

  function analyze(design) {
    return withCustomGlasses(design?.customGlasses, () => _analyze(design));
  }
  function _analyze(design, firstFieldOnly = false) {
    const surfs = expandSurfaces(design);
    if (surfs.length<2 || !surfs.at(-1).isImage) throw Error("设计须含光学元件并以 IMAGE 像面结束");
    const wavelengths = resolveWavelengths(design);
    const wave = wavelengths.primaryNm;
    const wave2 = wavelengths.secondaryNm;
    const aperture = resolveAperture(design, surfs, wave);
    const fieldDefs = resolveFields(design);
    const { w0, z0, m2, rPupil, zEp } = aperture;
    const eflMm = paraxialEfl(surfs, wave);
    const bflMm = paraxialBfl(surfs, wave);
    const gauss1 = traceGaussian(surfs, wave, w0, z0, m2);
    const gauss2 = wave2 > 0 && wave2 !== wave ? traceGaussian(surfs, wave2, w0, z0, m2) : null;

    const pupilPts = [[0, 0]];
    for (const [rho, nRing] of [[0.30, 6], [0.60, 12], [0.82, 18], [0.96, 24]]) {
      for (let k = 0; k < nRing; k++) {
        const ang = (2 * Math.PI * k) / nRing;
        pupilPts.push([rho * Math.cos(ang), rho * Math.sin(ang)]);
      }
    }

    const traceBundle = (wNm, fxDeg, fyDeg, weight = 1, vig = null) => {
      const [L0, M0, N0] = fieldDir(fxDeg, fyDeg);
      const tx = L0 / N0, ty = M0 / N0;
      const xcIn = -zEp * tx, ycIn = -zEp * ty;
      const vdx = vig?.vdx || 0, vdy = vig?.vdy || 0, vcx = vig?.vcx || 0, vcy = vig?.vcy || 0;
      const fieldDeg = Math.abs(fxDeg) <= 1e-9 ? fyDeg : Number(Math.hypot(fxDeg, fyDeg).toFixed(6));
      const fieldLabel = formatFieldLabel(fxDeg, fyDeg);
      let chief = traceRay3D(surfs, wNm, xcIn, ycIn, L0, M0, N0);
      if (chief.clipped && (Math.abs(vdx) > 1e-9 || Math.abs(vdy) > 1e-9)) {
        chief = traceRay3D(surfs, wNm, vdx * rPupil + xcIn, vdy * rPupil + ycIn, L0, M0, N0);
      }
      const radius = pupilReference(surfs, wNm, chief);
      const hits = [];
      let clippedCount = 0;
      const failures = new Map();
      let maxSinNA = 0;
      for (const [px, py] of pupilPts) {
        const pxV = vdx + px * (1 - vcx), pyV = vdy + py * (1 - vcy);
        const ray = traceRay3D(surfs, wNm, pxV * rPupil + xcIn, pyV * rPupil + ycIn, L0, M0, N0);
        if (ray.clipped) {
          clippedCount++;
          const key = ray.failSurface + "/" + ray.failReason;
          if (!failures.has(key)) {
            const s = surfs[ray.failSurface];
            failures.set(key, { ci:s.ci, surface:ray.failSurface, reason:ray.failReason,
              count:0, pts:ray.pts.slice(0, ray.failSurface + 2) });
          }
          failures.get(key).count++;
        }
        const dxUm = (ray.x - chief.x) * 1e3;
        const dyUm = (ray.y - chief.y) * 1e3;
        const sinNA = Math.hypot(ray.L - chief.L, ray.M - chief.M);
        if (!ray.clipped && sinNA > maxSinNA) maxSinNA = sinNA;
        const opdMm = wavefrontMm(ray, chief, radius);
        const opdWaves = opdMm / (wNm * 1e-6);
        hits.push({ px, py, dxUm, dyUm, opdWaves, clipped: ray.clipped });
      }
      const valid = hits.filter(h => !h.clipped);
      if (!valid.length) {
        const failure = [...failures.values()].sort((a,b)=>b.count-a.count)[0];
        throw Object.assign(Error(`${wNm} nm、${fieldLabel} 视场无有效光线。第 ${failure.surface+1} 面 ${failure.reason}`),
          {ci:failure.ci, surface:failure.surface});
      }
      const used = valid;
      const mx = used.reduce((a, h) => a + h.dxUm, 0) / used.length;
      const my = used.reduce((a, h) => a + h.dyUm, 0) / used.length;
      const rmsUm = Math.sqrt(used.reduce((a, h) => a + (h.dxUm - mx) ** 2 + (h.dyUm - my) ** 2, 0) / used.length);
      const geoUm = Math.max(...used.map(h => Math.hypot(h.dxUm - mx, h.dyUm - my)), 0);
      // Remove piston + X/Y tilt (best-fit centroid reference sphere, matching Zemax & FFT peak Strehl).
      const nU = used.length;
      let s01 = 0, s02 = 0, s11 = 0, s12 = 0, s22 = 0, b0 = 0, b1 = 0, b2 = 0;
      for (const h of used) {
        s01 += h.px; s02 += h.py;
        s11 += h.px * h.px; s12 += h.px * h.py; s22 += h.py * h.py;
        b0 += h.opdWaves; b1 += h.px * h.opdWaves; b2 += h.py * h.opdWaves;
      }
      const det = nU * (s11 * s22 - s12 * s12) - s01 * (s01 * s22 - s12 * s02) + s02 * (s01 * s12 - s11 * s02);
      let c0 = b0 / nU, c1 = 0, c2 = 0;
      if (nU >= 3 && Math.abs(det) > 1e-12) {
        c0 = (b0 * (s11 * s22 - s12 * s12) - s01 * (b1 * s22 - s12 * b2) + s02 * (b1 * s12 - s11 * b2)) / det;
        c1 = (nU * (b1 * s22 - s12 * b2) - b0 * (s01 * s22 - s12 * s02) + s02 * (s01 * b2 - b1 * s02)) / det;
        c2 = (nU * (s11 * b2 - b1 * s12) - s01 * (s01 * b2 - b1 * s02) + b0 * (s01 * s12 - s11 * s02)) / det;
      }
      const opdRes = used.map(h => h.opdWaves - (c0 + c1 * h.px + c2 * h.py));
      const opdRms = Math.sqrt(opdRes.reduce((a, v) => a + v * v, 0) / nU);
      const opdPv = Math.max(...opdRes) - Math.min(...opdRes);
      const strehl = Math.exp(-((2 * Math.PI * Math.min(opdRms, 1.5)) ** 2));
      const naEff = Math.max(1e-4, maxSinNA);
      const airyUm = (1.22 * (wNm * 1e-3)) / (2 * naEff);
      // 2D meridional fan rays for layout display.
      const fan = [-1, -0.5, 0, 0.5, 1].map(py => traceRay3D(surfs, wNm, vdx * rPupil + xcIn, (vdy + py * (1 - vcy)) * rPupil + ycIn, L0, M0, N0));
      return {
        waveNm: wNm, fieldXDeg: fxDeg, fieldYDeg: fyDeg, fieldDeg, fieldWeight: weight, fieldLabel,
        vignetting: { vdx, vdy, vcx, vcy },
        chiefXUm: chief.x * 1e3, chiefYUm: chief.y * 1e3, chief,
        hits, rmsUm, geoUm, airyUm, naEff, opdRms, opdPv, strehl, clippedCount, fan, failures:[...failures.values()],
      };
    };

    if (firstFieldOnly) {
      const f = fieldDefs[0];
      return { fields: [traceBundle(wave, f.x, f.y, f.weight, f)] };
    }
    const fields = fieldDefs.map(f => traceBundle(wave, f.x, f.y, f.weight, f));
    const onAxisPrimary = fields.find(f => Math.abs(f.fieldXDeg) <= 1e-9 && Math.abs(f.fieldYDeg) <= 1e-9);
    const waveAnalysis = wavelengths.list.map(w => {
      if (w.primary) {
        return { nm: w.nm, weight: w.weight, primary: true, gauss: gauss1, bflMm, field: onAxisPrimary || traceBundle(w.nm, 0, 0, 1), chromaticShiftUm: 0 };
      }
      const g = Math.abs(w.nm - wave2) <= 1e-9 && gauss2 ? gauss2 : traceGaussian(surfs, w.nm, w0, z0, m2);
      const wbfl = paraxialBfl(surfs, w.nm);
      return { nm: w.nm, weight: w.weight, primary: false, gauss: g, bflMm: wbfl, field: traceBundle(w.nm, 0, 0, 1), chromaticShiftUm: (g.zWaistOffset - gauss1.zWaistOffset) * 1e3 };
    });
    const fieldWave2 = waveAnalysis.find(w => !w.primary && Math.abs(w.nm - wave2) <= 1e-9)?.field ?? null;

    // Polychromatic + field-weighted RMS spot & OPD metrics honoring System Explorer weights.
    let polyWeightSum = 0, polyRmsSq = 0, polyOpdSq = 0;
    for (const wa of waveAnalysis) {
      const ww = Math.max(0, Number(wa.weight ?? 1));
      if (ww <= 0) continue;
      for (let fi = 0; fi < fieldDefs.length; fi++) {
        const fdef = fieldDefs[fi];
        const fw = Math.max(0, Number(fdef.weight ?? 1));
        if (fw <= 0) continue;
        let bundle;
        if (wa.primary) bundle = fields[fi];
        // The cached on-axis bundle has no pupil shift or compression.
        else if (Math.abs(fdef.x) <= 1e-9 && Math.abs(fdef.y) <= 1e-9 &&
                 !fdef.vdx && !fdef.vdy && !fdef.vcx && !fdef.vcy) bundle = wa.field;
        else bundle = traceBundle(wa.nm, fdef.x, fdef.y, fdef.weight, fdef);
        const wTot = ww * fw;
        polyWeightSum += wTot;
        polyRmsSq += wTot * bundle.rmsUm * bundle.rmsUm;
        polyOpdSq += wTot * bundle.opdRms * bundle.opdRms;
      }
    }
    const polyRmsUm = polyWeightSum > 0 ? Math.sqrt(polyRmsSq / polyWeightSum) : (fields[0]?.rmsUm ?? 0);
    const polyOpdRms = polyWeightSum > 0 ? Math.sqrt(polyOpdSq / polyWeightSum) : (fields[0]?.opdRms ?? 0);

    // Chromatic & telecentric & geometry metrics (Zemax AXCL / LACL / RAID / MNCG / MNEG / MNCA).
    let axclUm = 0, paraxialAxclUm = 0;
    if (waveAnalysis.length === 2) {
      const other = waveAnalysis.find(w => !w.primary);
      axclUm = other ? other.chromaticShiftUm : 0;
      paraxialAxclUm = (other && Number.isFinite(other.bflMm) && Number.isFinite(bflMm))
        ? (other.bflMm - bflMm) * 1e3 : axclUm;
    } else if (waveAnalysis.length > 2) {
      const zOffsets = waveAnalysis.map(w => w.gauss.zWaistOffset * 1e3);
      axclUm = Math.max(...zOffsets) - Math.min(...zOffsets);
      const bfls = waveAnalysis.map(w => w.bflMm).filter(Number.isFinite);
      paraxialAxclUm = bfls.length >= 2 ? (Math.max(...bfls) - Math.min(...bfls)) * 1e3 : axclUm;
    }

    let edgeFieldIdx = 0, edgeFieldMag = -1;
    fieldDefs.forEach((f, idx) => {
      const mag = Math.hypot(f.x, f.y);
      if (mag > edgeFieldMag) { edgeFieldMag = mag; edgeFieldIdx = idx; }
    });
    const edgeField = fields[edgeFieldIdx];
    const telecentricDeg = edgeField && edgeField.chief
      ? (Math.asin(Math.min(1, Math.hypot(edgeField.chief.L, edgeField.chief.M))) * 180) / Math.PI
      : 0;
    let laclUm = 0;
    if (edgeFieldMag > 1e-9 && waveAnalysis.length >= 2) {
      const fEdge = fieldDefs[edgeFieldIdx];
      const [L0, M0, N0] = fieldDir(fEdge.x, fEdge.y);
      const xcIn = -zEp * (L0 / N0), ycIn = -zEp * (M0 / N0);
      const cPri = edgeField.chief;
      const rPri = Math.hypot(cPri.x, cPri.y);
      if (waveAnalysis.length === 2) {
        const other = waveAnalysis.find(w => !w.primary);
        const cSec = traceRay3D(surfs, other.nm, xcIn, ycIn, L0, M0, N0);
        laclUm = Math.abs(fEdge.x) <= 1e-9
          ? (cSec.y - cPri.y) * 1e3
          : (Math.hypot(cSec.x, cSec.y) - rPri) * 1e3;
      } else {
        let maxShift = 0;
        for (const wa of waveAnalysis) {
          if (wa.primary) continue;
          const cW = traceRay3D(surfs, wa.nm, xcIn, ycIn, L0, M0, N0);
          maxShift = Math.max(maxShift, Math.hypot(cW.x - cPri.x, cW.y - cPri.y) * 1e3);
        }
        laclUm = maxShift;
      }
    }
    const geom = geometryMetrics(surfs);

    // Component-level summary for BOM & alignment sheet.
    const compStats = (design.components || []).map((raw, ci) => {
      const c = resolvePart(raw);
      const match = gauss1.atSurface.filter(s => s.ci === ci);
      const first = match[0] || { z: 0, w: w0, ca: c.ca || 12 };
      const wMax = Math.max(...match.map(s => s.w), first.w);
      const ca = c.ca || first.ca || 12;
      const clipRatio = wMax > 1e-6 ? ca / wMax : 99;
      return {
        ci, id: c.id, label: c.label || c.id, kind: c.kind, part: c.part || "",
        z: first.z, d: Number(c.d || 0), wMm: wMax, diam2wMm: 2 * wMax,
        ca, fillPct: (wMax / ca) * 100, clipRatio,
        hole25: Math.round(first.z / 25),
      };
    });

    // Effective final waist accounting for objective pupil truncation & Gaussian waist.
    const onAxis = fields[0];
    const objSurf = gauss1.atSurface.find(s => s.surfType === "OBJECTIVE" || design.components[s.ci]?.kind === "REAL_OBJECTIVE");
    const objFill = objSurf ? objSurf.w / objSurf.ca : null;
    const wGaussUm = gauss1.wAtImage * 1e3;
    const wAiryEquivUm = onAxis ? (0.42 * (wave * 1e-3)) / Math.max(1e-4, onAxis.naEff) : 0;
    let wEffUm = Math.max(wGaussUm, wAiryEquivUm);
    const apertureT = ringTransmission(onAxis, aperture.apodFactor);
    // For a real objective, defocus is already in Strehl. Use the coherent
    // pupil area <A>²/<A²> for the unaberrated peak-equivalent radius.
    const naGrid = rPupil / Math.abs(eflMm);
    if (design.components.some(c => c.kind === "REAL_OBJECTIVE") && naGrid > 0 && naGrid <= 1 && apertureT > 0) {
      const g = aperture.apodFactor;
      const q = (g ? 2*Math.tanh(g/2)/g : 1) * ringTransmission(onAxis, g/2)**2 / apertureT;
      wEffUm = Math.sqrt(2/q) * wave * 1e-3 / (Math.PI * naGrid);
    }
    const chromaticShiftUm = gauss2 ? (gauss2.zWaistOffset - gauss1.zWaistOffset) * 1e3 : 0;

    // Multi-species dipole trap metrics + coating transmission budget (keeping rb87 untouched).
    const rb87 = calcRb87Trap(wave, Number(design.powerMw ?? 1.5), wEffUm, onAxis ? onAxis.strehl : 1.0);
    const transmission = computeTransmission(design, surfs, wavelengths);
    transmission.apertureTransmission = apertureT;
    const power = transmission.effectivePowerMw * aperture.clipTransmission * transmission.apertureTransmission;
    transmission.powerTransmittedMw = power;
    const rb87Effective = calcRb87Trap(wave, power, wEffUm, onAxis.strehl);
    transmission.effectiveTrapUMk = rb87Effective.valid ? rb87Effective.uMk : 0;
    const atomTrap = calcDipoleTrap(design.species || "Rb87", wave, power, wEffUm, wEffUm, onAxis.strehl);
    transmission.effectiveAtomTrapUMk = atomTrap.valid && atomTrap.isRedDetuned ? atomTrap.uMk : 0;


    // Actionable engineering warnings.
    const issues = (design.importWarnings || []).map(message => ({message}));
    const warn = (message, ci, surface, plot) => issues.push({message, ci, surface, plot});
    for (const cs of compStats) {
      const band = CATALOG[cs.part]?.bandNm;
      if (band) {
        const outside = wavelengths.list.map(w=>w.nm).filter(w=>w>0 && (w<band[0] || w>band[1]));
        if (outside.length) warn(cs.id+" ("+cs.part+") 的 "+outside.join("/")+" nm 超出标称镀膜范围 "+band.join("–")+" nm，仅供几何参考", cs.ci);
      }
      if (cs.kind !== "IMAGE" && cs.clipRatio < 1.5) {
        warn(`${cs.id} 口径裁切风险：CA/w = ${cs.clipRatio.toFixed(2)} (< 1.50)，建议换 2" 镜片或缩束`, cs.ci);
      }
    }
    for (const iw of gauss1.internalWaists) {
      if (iw.inGlass && iw.w < 0.35) {
        warn(`损伤告警：光束在 ${iw.afterId} 玻璃内部聚焦（w=${(iw.w * 1e3).toFixed(0)} μm），高功率光镊易打伤镀膜/胶合层`, iw.afterCi);
      } else if (iw.nearOptic && iw.w < 0.25) {
        warn(`近镜聚焦告警：束腰距 ${iw.nearestId} 表面 <3 mm（w=${(iw.w * 1e3).toFixed(0)} μm）`, iw.nearestCi);
      }
    }
    if (onAxis && onAxis.strehl < 0.80) {
      warn(`波前未达衍射极限：首视场 Strehl = ${onAxis.strehl.toFixed(2)}（OPD RMS = ${onAxis.opdRms.toFixed(2)} λ），请检查真空窗厚度补偿或离焦`, null, null, "dZernikeSvg");
    }
    if (Math.abs(gauss1.zWaistOffset) > 0.08) {
      warn(`像面存在离焦：高斯束腰距原子面 ${(gauss1.zWaistOffset * 1e3).toFixed(1)} μm，可点击「自动对焦优化」`, compStats.length-2);
    }
    if (gauss2 && Math.abs(chromaticShiftUm) > 30) {
      warn(`双色色焦移较大：${wave2} nm 相对 ${wave} nm 焦移 ${chromaticShiftUm.toFixed(1)} μm`, null, null, "dBeamSvg");
    }
    if(fields.slice(1).some(f=>f.strehl<0.8))warn("部分离轴视场 Strehl 低于 0.80，请检查扫描边缘的成像质量", null, null, "dSpotSvg");
    for (const f of [...fields, ...waveAnalysis.filter(w=>!w.primary).map(w=>w.field)]) {
      for (const fault of f.failures) {
        warn(`${f.waveNm} nm · ${f.fieldLabel ?? (f.fieldDeg + "°")} · 第 ${fault.surface+1} 面 · ${fault.reason}（${fault.count}/${f.hits.length} 条）`,
          fault.ci, fault.surface);
      }
    }
    const warnings = issues.map(item=>item.message);
    return {
      surfs, gauss1, gauss2, fields, fieldWave2, compStats,
      rPupil, aperture, wavelengths, fieldDefs, waveAnalysis, eflMm, bflMm,
      axclUm, paraxialAxclUm, laclUm, telecentricDeg, polyRmsUm, polyOpdRms,
      minAirMm: geom.minAirMm, minGlassCenterMm: geom.minGlassCenterMm, minGlassEdgeMm: geom.minGlassEdgeMm,
      objFill, wGaussUm, wEffUm, chromaticShiftUm, rb87, rb87Effective, atomTrap, transmission, warnings, issues,
    };
  }

  // A locked prescription never acquires an implicit compensator in optimization.
  function variableGaps(design) {
    return design.components.slice(0,-1).flatMap((c,i)=>c.varD === true ? [i] : []);
  }

  // Evaluate isolated copies. Invalid samples are gaps in the plot, never zeroes.
  function scanGap(design, ci, step, radius=20) {
    if (!Number.isInteger(ci) || ci<0 || ci>=design.components.length-1 ||
        !Number.isFinite(step) || step<=0 || !Number.isInteger(radius) || radius<1 || radius>100)
      throw Error("请选择可调间距和有效扫描步长");
    const trial = clone(design);
    const center = Number(trial.components[ci].d ?? 0);
    if (!Number.isFinite(center) || center<0) throw Error("扫描需要非负间距");
    const rows = [];
    for (let i=-radius; i<=radius; i++) {
      const d = i===0 ? center : Number((center+i*step).toFixed(10));
      if (d<0) continue;
      trial.components[ci].d = d;
      try {
        const a = analyze(trial);
        rows.push({d, worst:Math.min(...a.fields.map(f=>f.strehl)), maxRms:Math.max(...a.fields.map(f=>f.rmsUm)),
          strehl:a.fields[0].strehl, waist:a.wEffUm, defocus:a.gauss1.zWaistOffset*1000,
          rms:a.fields[0].rmsUm, depth:a.rb87Effective.valid ? a.rb87Effective.uMk : null,
          clipped:a.fields.reduce((sum,f)=>sum+f.clippedCount,0)});
      } catch (error) {
        rows.push({d, error:error.message});
      }
    }
    return rows;
  }

  // Only through-focus analysis changes the last air space. The comparison
  // belongs to the original prescription, even after applying another sample.
  function focusKey(design) {
    const copy=snapshotDesign(design);
    delete copy.meritEditor;
    delete copy.components.at(-2).d;
    for (const c of copy.components) delete c.varD;
    return stableJson(copy);
  }

  function stableJson(value) {
    return JSON.stringify(value, (_,v)=>v && typeof v==="object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  }

  const formatFocusWave=w=>String(Number(Number(w).toFixed(4)));
  const focusWaveKey=w=>"s"+formatFocusWave(w).replace(".","_");

  function weakestSite(scores,sites,gridShape) {
    const low=Math.min(...scores);
    const group=sites.filter((_,i)=>scores[i]-low<=1e-8);
    const nx=Array.isArray(gridShape)?gridShape[0]:Math.max(...sites.map(s=>s.ix))+1;
    const ny=Array.isArray(gridShape)?gridShape[1]:Math.max(...sites.map(s=>s.iy))+1;
    if(nx>=2 && ny>=2 && group.length===4 &&
       group.every(s=>(s.ix===0||s.ix===nx-1) && (s.iy===0||s.iy===ny-1)))return "四角";
    if(nx%2===1 && ny%2===1 && group.length===1 &&
       group[0].ix===(nx-1)/2 && group[0].iy===(ny-1)/2)return "中心";
    if(group.length===1)return "第 "+(group[0].iy+1)+" 行第 "+(group[0].ix+1)+" 列";
    return group.length+" 个并列位点";
  }

  function vectorFocusRows(design,report) {
    const a=report?.array, scan=a?.focus_scan;
    if (!scan || !report.design || !Array.isArray(scan.source_design?.components) ||
        !Array.isArray(a.sites) || !a.sites.length || a.sites.length>2500 || a.n_sites!==a.sites.length)
      return null;
    const n=a.sites.length;
    const hasGrid=Array.isArray(a.grid_shape) && a.grid_shape.length===2;
    const [nx,ny]=hasGrid?a.grid_shape:[null,null];
    if (hasGrid && (!Number.isSafeInteger(nx) || !Number.isSafeInteger(ny) || nx<1 || ny<1 || nx>512 || ny>512 || n>nx*ny))
      return null;
    if (!a.sites.every(s=>Number.isSafeInteger(s?.ix) && s.ix>=0 && Number.isSafeInteger(s?.iy) && s.iy>=0 &&
        (!hasGrid || (s.ix<nx && s.iy<ny))) ||
        new Set(a.sites.map(s=>s.iy+":"+s.ix)).size!==n) return null;
    const psfMode=a.psf_mode==null?"vectorial":a.psf_mode;
    if (!["vectorial","scalar"].includes(psfMode)) return null;
    const expectedRef=psfMode==="scalar"?"same_amplitude_scalar":"zero_opd_vector";
    if (a.strehl_reference!==expectedRef || a.intensity_model!=="parseval" ||
        !["H","V","RCP","LCP","unpolarized"].includes(a.polarization) ||
        !["Rb87","Cs133","Sr88","Yb171"].includes(a.species) ||
        !Number.isFinite(a.wave_nm) || a.wave_nm<=0 || Math.abs(a.wave_nm-resolveWavelengths(design).primaryNm)>1e-6 ||
        !Number.isFinite(a.power_mw_per_trap) || Math.abs(a.power_mw_per_trap-Number(design.powerMw))>1e-12 ||
        !Array.isArray(scan.waves_nm) || !scan.waves_nm.length || scan.waves_nm.length>8 ||
        !scan.waves_nm.every(w=>Number.isFinite(w)&&w>=150&&w<=20000) ||
        Math.abs(scan.waves_nm[0]-a.wave_nm)>1e-6 ||
        !Array.isArray(scan.planes) || scan.planes.length<2 || scan.planes.length>201 ||
        scan.source_design.components.length!==design.components.length ||
        scan.source_design.components.at(-2)?.d!==report.design.components.at(-2)?.d ||
        focusKey(design)!==focusKey(report.design)) return null;
    const wavesNm=scan.waves_nm.map(Number);
    for (let i=0;i<wavesNm.length;i++)
      for (let j=i+1;j<wavesNm.length;j++)
        if (Math.abs(wavesNm[i]-wavesNm[j])<=1e-6 || focusWaveKey(wavesNm[i])===focusWaveKey(wavesNm[j]))
          return null;
    try {
      if(focusKey(scan.source_design)!==focusKey(report.design)) return null;
      if(a.source_design && (focusKey(a.source_design)!==focusKey(report.design) ||
         a.source_design.components.at(-2).d!==report.design.components.at(-2).d)) return null;
    } catch { return null; }
    const extraWaves=wavesNm.slice(1).map(w=>({waveNm:w,key:focusWaveKey(w),label:formatFocusWave(w)+" nm"}));
    const origin=report.design.components.at(-2).d, rows=[];
    const valid=(values,min)=>Array.isArray(values)&&values.length===n&&
      values.every(v=>Number.isFinite(v)&&v>=min);
    for (const p of scan.planes) {
      if (!Number.isFinite(p?.gap_mm) || p.gap_mm<0 || !Number.isFinite(p.dz_um) ||
          Math.abs(origin+p.dz_um/1000-p.gap_mm)>1e-10 ||
          (rows.length && p.gap_mm<=rows.at(-1).d) ||
          !Array.isArray(p.strehl) || p.strehl.length!==wavesNm.length ||
          !p.strehl.every(values=>valid(values,0)) || !valid(p.depths_mk,0)) return null;
      const primary=p.strehl[0];
      const first=p.depths_mk[0], mean=first+p.depths_mk.reduce((s,v)=>s+(v-first),0)/n;
      if (!(mean>0) || !Number.isFinite(mean)) return null;
      const uniformity=100*Math.sqrt(p.depths_mk.reduce((s,v)=>s+(v-mean)**2,0)/n)/mean;
      if(!Number.isFinite(uniformity))return null;
      const minima=p.strehl.map(values=>Math.min(...values)), common=Math.min(...minima);
      const limiting=wavesNm.filter((_,i)=>minima[i]-common<=1e-8).map(formatFocusWave).join("/");
      const row={d:p.gap_mm, common, limiting, weak:weakestSite(primary,a.sites,hasGrid?a.grid_shape:null),
        worst:minima[0], pass:primary.filter(s=>s>=.8).length, depth:Math.min(...p.depths_mk), uniformity};
      extraWaves.forEach((w,i)=>{ row[w.key]=minima[i+1]; });
      rows.push(row);
    }
    const base=scan.planes.find(p=>p.dz_um===0);
    if (!base || !a.sites.every((s,i)=>s?.converged && s.strehl===base.strehl[0][i] &&
        s.u_mk===base.depths_mk[i]) || !rows.some(p=>p.d===design.components.at(-2).d)) return null;
    return {
      rows,
      meta:{wavesNm, primaryNm:wavesNm[0], extraWaves, nSites:n,
        gridShape:hasGrid?[nx,ny]:null, species:a.species, polarization:a.polarization, psfMode}
    };
  }

  function focusScan(design,report=null,stepUm=.1) {
    const ci=design.components.length-2;
    if (ci<0 || design.components.at(-1).kind!=="IMAGE") throw Error("需要末端像面");
    const pre=vectorFocusRows(design,report);
    const rows=pre ? pre.rows : scanGap(design,ci,stepUm/1000,10);
    const current=rows.findIndex(p=>p.d===Number(design.components[ci].d??0));
    if (current<0 || rows[current].error) throw Error("当前像面无法计算");
    return {ci,rows,current,vector:!!pre,meta:pre?.meta??null};
  }

  // Ties keep the closest position. Lost rays must never win on spot size.
  function bestFocus(scan,key,goal) {
    const {rows,current}=scan;
    const score=p=>goal==="zero"?Math.abs(p[key]):goal==="max"?-p[key]:p[key];
    const distance=p=>Math.abs(p.d-rows[current].d);
    let best=-1;
    rows.forEach((p,i)=>{
      if (p.error || p.clipped || !Number.isFinite(p[key])) return;
      if (best<0 || score(p)<score(rows[best])-1e-12 ||
          (Math.abs(score(p)-score(rows[best]))<=1e-12 && distance(p)<distance(rows[best]))) best=i;
    });
    return best;
  }

  // The preview re-evaluates the same merit on both actual prescriptions,
  // including the final rounding of optimized gaps. Only compare within a mode.
  function optimizationMerit(design, res, mode) {
    const first=res.fields[0], edge=res.fields.at(-1);
    const defocusSq=(res.gauss1.zWaistOffset*1e3)**2;
    let cost, chiefHeight=null, tiltRss=null;
    if (mode==="sensitivity") {
      cost=first.rmsUm**2*3+(first.opdRms*22)**2+defocusSq*.15;
      // Separate +0.08 degree X tilt of each eligible component, with refocus.
      let sum=0;
      for (const [ci,c] of design.components.slice(0,-1).entries()) {
        if (!["DOUBLET","SINGLET","OBJECTIVE","REAL_OBJECTIVE","WINDOW"].includes(c.kind)) continue;
        const trial=clone(design);
        trial.components[ci].tiltXDeg=Number(c.tiltXDeg||0)+.08;
        const delta=Math.max(0,evalWithComp(trial).a.fields[0].opdRms-first.opdRms);
        sum+=delta**2;
        cost+=(delta*14)**2;
        tiltRss=Math.sqrt(sum);
      }
    } else {
      if (mode==="focus") {
        cost=first.rmsUm**2*5+(first.opdRms*22)**2+defocusSq*.2;
        if (edge!==first) cost+=edge.rmsUm**2*.02;
      } else if (mode==="4f") {
        cost=first.rmsUm**2*3+(first.opdRms*18)**2+defocusSq*.2;
        if (edge!==first) {
          const obj=res.surfs.findIndex(s=>s.surfType==="OBJECTIVE" || design.components[s.ci]?.kind==="REAL_OBJECTIVE");
          if (obj>0) chiefHeight=edge.chief.pts[obj+1]?.y??null;
          cost+=((chiefHeight??0)*100)**2+edge.rmsUm**2*.4;
        }
      } else throw Error("未知优化模式");
      if (res.gauss2) cost+=res.chromaticShiftUm**2*.002;
    }
    return {cost,chiefHeight,tiltRss};
  }

  // Fast in-browser Zemax-style merit-function optimizer on V-marked air spacings.
  function optimize(design, mode = "focus") {
    const out = clone(design);
    const varIndices = variableGaps(out);
    if (!varIndices.length) throw Error("未选择优化间距，请在镜头表勾选优化 V");
    const merit = (dList) => {
      varIndices.forEach((ci, k) => { out.components[ci].d = Math.max(0.5, dList[k]); });
      return optimizationMerit(out, analyze(out), mode).cost;
    };

    // Scaled coordinate pattern search (per-variable step so 6 mm gaps & 400 mm relays converge together).
    const cur = varIndices.map(ci => Math.max(0.5, Number(out.components[ci].d ?? 0)));
    const steps = cur.map(v => Math.max(0.05, Math.min(4.0, v * 0.015)));
    let bestCost = merit(cur), iterations=0;
    for (let iter = 0; iter < 26; iter++) {
      iterations++;
      for (let k = cur.length - 1; k >= 0; k--) {
        let moved = false;
        for (const dir of [-1, 1]) {
          const cand = cur.slice();
          cand[k] = Math.max(0.5, cand[k] + dir * steps[k]);
          const cVal = merit(cand);
          if (cVal < bestCost - 1e-9) {
            cur[k] = cand[k];
            bestCost = cVal;
            moved = true;
          }
        }
        if (!moved) steps[k] *= 0.45;
      }
      if (Math.max(...steps) < 1e-4) break;
    }
    varIndices.forEach((ci, k) => { out.components[ci].d = Number(cur[k].toFixed(6)); });
    return { design: out, analysis: analyze(out), iterations };
  }

  // Synthesize a Thorlabs 4f relay + high-NA objective + vacuum window from physical specs.
  function synthesizeTweezer4f({ wave = 813, wave2 = 780, wIn = 2.0, fillRatio = 0.72, objPart = "OBJ-NA055-F20", winThick = 4.0, powerMw = 1.5, twoInch = false } = {}) {
    const obj = CATALOG[objPart] || CATALOG["OBJ-NA055-F20"];
    const wTargetBfp = obj.ca * Math.max(0.35, Math.min(1.05, fillRatio));
    const magNeeded = wTargetBfp / Math.max(0.2, wIn);
    const pool = Object.entries(CATALOG)
      .filter(([k, v]) => v.kind === "DOUBLET" && (twoInch ? k.startsWith("AC508") : k.startsWith("AC254")));
    let best = null;
    for (const [k1, l1] of pool) {
      for (const [k2, l2] of pool) {
        const mag = l2.f / l1.f;
        const totalLen = l1.f + l2.f;
        // Penalize magnification mismatch and excessive length.
        const err = Math.abs(Math.log(mag / magNeeded)) * 10 + totalLen * 0.0008;
        if (!best || err < best.err) best = { err, k1, l1, k2, l2, mag };
      }
    }
    const nW = refractiveIndex("F_SILICA", wave);
    const dBeforeWin = Number(Math.max(4.0, obj.f * 0.48).toFixed(1));
    const dAfterWin = Math.max(1.5, obj.f - dBeforeWin - winThick / nW);
    const thickOffset = 0.72 * (best.l1.t1 + best.l1.t2 + best.l2.t1 + best.l2.t2);
    const d4fAir = Math.max(20.0, best.l1.f + best.l2.f - thickOffset);
    const base = {
      name: `自动综合 ${best.mag.toFixed(2)}× 光镊 4f (${best.k1} + ${best.k2})`,
      role: "trap",
      wave: Number(wave),
      wave2: Number(wave2),
      w0: Number(wIn),
      z0: 0,
      m2: 1.05,
      powerMw: Number(powerMw),
      fieldsDeg: [0, 0.35, 0.7],
      note: `目标入瞳填充 ${(fillRatio * 100).toFixed(0)}%，自动选型 ${best.k1} + ${best.k2}（标称倍率 ${best.mag.toFixed(2)}×）+ ${objPart} + ${winThick} mm 石英窗。`,
      components: [
        { id: "SLM",  kind: "STOP",      label: "SLM / 准直入瞳", ca: Math.max(8, wIn * 3), d: Number((best.l1.f * 0.92).toFixed(1)), varD: false },
        { id: "L1",   kind: "DOUBLET",   part: best.k1, label: `L1 f=${best.l1.f}`, reversed: false, d: Number(d4fAir.toFixed(1)), varD: true },
        { id: "L2",   kind: "DOUBLET",   part: best.k2, label: `L2 f=${best.l2.f}`, reversed: true,  d: Number(Math.min(220, best.l2.f * 0.65).toFixed(1)), varD: false },
        { id: "DM",   kind: "PLATE",     part: "DMLP805", label: "DM 805nm", d: 35.0, varD: false },
        { id: "OL",   kind: "OBJECTIVE", part: objPart, label: `OL NA${obj.na}`, compThickness: Number(winThick), d: Number(dBeforeWin.toFixed(1)), varD: false },
        { id: "WIN",  kind: "WINDOW",    part: "WIN-FS-4mm", label: `石英窗 ${winThick}mm`, t: Number(winThick), g: "F_SILICA", ca: 16.0, d: Number(dAfterWin.toFixed(3)), varD: true },
        { id: "Atoms",kind: "IMAGE",     label: "^{87}Rb 原子面", ca: 4.0, d: 0 },
      ],
    };
    return optimize(base, "focus");
  }

  const _zmxDeps = {
    expandSurfaces, resolveWavelengths, resolveAperture, resolveFields,
    paraxialEntrancePupil, resolvePart,
  };
  function snapshotDesign(design) { return ZmxMod.snapshotDesign(design, resolvePart); }
  function toZmx(design, includeProject = true) { return ZmxMod.toZmx(design, includeProject, _zmxDeps); }
  function fromZmx(text, fallbackName = "导入的 Zemax 光路", knownCustomGlasses = null) {
    return ZmxMod.fromZmx(text, fallbackName, knownCustomGlasses, _zmxDeps);
  }

  // Build a schematic from the actual entrance plane. Inter-component waists
  // are optical landmarks, not extra lenses. Drawing distances are relative.
  function toEditorDSL(design, analysis, {detail=false}={}) {
    const res = analysis || analyze(design);
    const wave = Number(design.wave || 813), role = design.role ?? "trap";
    const stats = res.compStats;
    const second = Number(design.wave2);
    const compare = Boolean(res.gauss2 && ["blue","ir"].includes(role));
    const split = compare && Math.abs(res.chromaticShiftUm) > 30;
    const used = new Set(), labels = [], paths = [];
    const clean = value=>String(value??"").replace(/[\r\n#]+/g," ").trim();
    const comments = [
      "# "+clean(design.name)+" · 示意间距 · 总长 "+res.gauss1.totalLength.toFixed(1)+" mm",
      "# 快速估计 w = "+res.wEffUm.toFixed(3)+" μm"+(res.rb87Effective.valid?" · U = "+res.rb87Effective.uMk.toFixed(3)+" mK":""),
    ];
    if (res.gauss2) comments.push("# "+second+" nm 对 "+wave+" nm 轴向焦移 "+res.chromaticShiftUm.toFixed(2)+" μm");
    if (split) comments.push("# 末端按计算焦移方向分开，间距不按比例；共用中继焦点为示意。");
    for(const warning of res.warnings)comments.push("# 提示 "+clean(warning));
    function unique(base){
      let id=base, k=2;
      while(used.has(id))id=base+(k++);
      used.add(id);return id;
    }
    function symbol(c){
      switch(c.kind){
        case "REAL_OBJECTIVE": case "OBJECTIVE": return "OL";
        case "IMAGE":
          if(/scmos|cam/i.test(c.id+c.label) || role==="read")return "sCMOS";
          return role ? "Atoms" : "Sample";
        case "STOP": return /slm/i.test(c.id)?"SLM":/aod/i.test(c.id)?"AOD":/fiber/i.test(c.id)?"Fiber":"Iris";
        case "PLATE": return /pbs/i.test(c.id+c.part)?"PBS":/dm/i.test(c.id+c.part)?"DM":"P";
        case "WINDOW": return "P";
        case "SURFACE": return c.R ? "L" : "P";
        default: return /tl/i.test(c.id)?"TL":/^L\d+$/.test(c.id)?c.id:"L";
      }
    }
    const nodes=stats.map((cs,i)=>{
      const c=resolvePart(design.components[i]);
      const id=unique(symbol({...c,id:cs.id,label:cs.label}));
      let tag=id;
      if(c.kind==="WINDOW")tag="Window";
      if(c.kind==="SURFACE")tag="S"+(i+1);
      if(id==="Iris" && /pupil/i.test(cs.id))tag="Pupil";
      if(id==="Atoms")tag=/atom|rb/i.test(cs.id+cs.label)?"Rb-87":"Image";
      if(id==="Sample")tag="Image";
      if(id==="TL")tag="Tube lens";
      let sub=c.vendorPart || c.part || "";
      if(["REAL_OBJECTIVE","OBJECTIVE"].includes(c.kind))sub=[c.na&&"NA "+c.na,c.f&&"f="+c.f+" mm"].filter(Boolean).join(", ");
      if(c.kind==="WINDOW")sub=c.t+" mm "+(c.g==="F_SILICA"?"fused silica":c.g);
      if(c.kind==="IMAGE")sub="w ~ "+res.wEffUm.toFixed(2)+" μm";
      if(c.f && !["REAL_OBJECTIVE","OBJECTIVE"].includes(c.kind))sub=(sub?sub+" · ":"")+"f="+c.f+" mm";
      if(!(split && c.kind==="IMAGE")){
        const suffix=detail && sub?" / "+clean(sub).slice(0,58):"";
        if(tag!==id||suffix)labels.push(id+" = "+tag+suffix);
      }
      comments.push("# "+clean(cs.id)+" · "+clean(sub||cs.label)+" · z="+cs.z.toFixed(2)+" mm");
      return id;
    });
    const relay=new Map();
    for(const waist of res.gauss1.internalWaists){
      const i=waist.afterCi;
      if(waist.inGlass || waist.nearOptic || !stats[i+1] || stats[i+1].kind==="IMAGE")continue;
      if(waist.z<=stats[i].z || waist.z>=stats[i+1].z || waist.w>.5*Math.min(stats[i].wMm,stats[i+1].wMm))continue;
      const id=unique("F");
      const ratio=(waist.z-stats[i].z)/(stats[i+1].z-stats[i].z);
      const before=Number(Math.min(3.8,Math.max(2.2,6*ratio)).toFixed(1));
      relay.set(i,{id,before,after:Number((6-before).toFixed(1))});
      labels.push(id+" = "+id);
    }
    const channels=[[wave,role,res.gauss1]];
    if(compare)channels.push([second,role==="blue"?"ir":"blue",res.gauss2]);
    let splitFoci=null;
    if(split){
      const nearWave=res.chromaticShiftUm>0?wave:second;
      const farWave=res.chromaticShiftUm>0?second:wave;
      const nearId=unique("F"), farId=unique("F");
      labels.push(nearId+" = "+nearWave, farId+" = "+farWave);
      splitFoci={nearWave,farWave,nearId,farId};
    }
    for(const [lambda,kind,gaussian] of channels){
      const widths=stats.map((_,i)=>Math.max(...gaussian.atSurface.filter(s=>s.ci===i).map(s=>s.w)));
      const maxW=Math.max(...widths,1e-6);
      const path=[];
      for(const [i,c] of stats.entries()){
        let id=nodes[i];
        const prev=stats[i-1], waist=relay.get(i-1);
        let step=prev && prev.d>=260?4:prev && prev.d<25?2.8:3;
        if(role==="read" && stats.length<=4)step=c.kind==="IMAGE"?6:4;
        if(waist){path.push(">"+waist.before,waist.id);step=waist.after}
        let radius=Math.max(.08,.34*widths[i]/maxW);
        if(c.kind==="IMAGE"){
          radius=id==="sCMOS" ? .06 : .045;
          if(splitFoci){
            if(lambda===splitFoci.farWave){
              // Pass through the nearer focus plane with intermediate beam radius so the arrow never overlaps the nearer focus dot.
              path.push(">2.5",splitFoci.nearId+"@0.058",">2.7",splitFoci.farId+"@0.035");
              continue;
            }
            step=2.5;
            id=splitFoci.nearId;radius=.035;
          }
        }
        if(i)path.push(step===3?">":">"+step);
        path.push(id+"@"+radius.toFixed(3));
      }
      paths.push(lambda+(kind?" "+kind:"")+": "+path.join(" "));
    }
    return [...comments,...paths,"",...labels].join("\n");
  }

  // A focus scan may vary the last gap. An array map belongs to exactly one plane.
  function checkReportDesign(report, design) {
    if (!design || !report) return;
    if (report.design && stableJson(snapshotDesign(report.design)) !== stableJson(snapshotDesign(design)))
      throw Error("报告与当前处方不匹配，请重新计算阵列");
    for (const source of [report.analysis?.source_design,report.array?.source_design,report.array?.focus_scan?.source_design]) {
      if (source && (focusKey(source)!==focusKey(design) || source.components.at(-2).d!==design.components.at(-2).d))
        throw Error("报告来源与当前处方不匹配，请重新计算阵列");
    }
    for (const wave of [report.analysis?.wave_nm, report.array?.wave_nm]) {
      if (wave !== undefined && (!Number.isFinite(wave) || Math.abs(wave - resolveWavelengths(design).primaryNm) > 1e-6))
        throw Error("报告波长与当前处方不匹配");
    }
  }

  // Optiland grid_shape is [columns, rows]. Missing sites are holes, not vacancies.
  function reportGrid(array) {
    let {sites, grid_shape: shape, n_sites: count} = array;
    if (!Array.isArray(sites) || !sites.length || (count !== undefined && count !== sites.length))
      throw Error("阵列位点数量无效");
    if (shape === undefined && sites.every(s => s?.ix === undefined && s?.iy === undefined)) {
      // Older coordinate-only files used descending y. Never merge nearby points by rounding.
      const x = s => s?.x_um ?? s?.xUm, y = s => s?.y_um ?? s?.yUm;
      if (!sites.every(s => Number.isFinite(x(s)) && Number.isFinite(y(s))))
        throw Error("阵列缺少网格索引或坐标");
      const xs = [...new Set(sites.map(x))].sort((a,b) => a-b);
      const ys = [...new Set(sites.map(y))].sort((a,b) => b-a);
      shape = [xs.length, ys.length];
      sites = sites.map(s => ({...s, ix:xs.indexOf(x(s)), iy:ys.indexOf(y(s))}));
    }
    if (!Array.isArray(shape) || shape.length !== 2 ||
        !shape.every(n => Number.isSafeInteger(n) && n > 0 && n <= 512))
      throw Error("阵列 grid_shape 无效");
    const [nx, ny] = shape, seen = new Set();
    for (const s of sites) {
      if (!Number.isSafeInteger(s?.ix) || s.ix < 0 || s.ix >= nx ||
          !Number.isSafeInteger(s.iy) || s.iy < 0 || s.iy >= ny)
        throw Error("阵列位点索引缺失或越界");
      const index = s.iy * nx + s.ix;
      if (seen.has(index)) throw Error("阵列位点索引重复");
      seen.add(index);
      if (!Number.isFinite(s.strehl ?? s.S)) throw Error("阵列位点缺少有效 Strehl");
    }
    return {nx, ny, sites};
  }

  function arrayReportToSites(report, analysis, design, mapName) {
    const sym = v => (v >= 0.80 ? "o" : v >= 0.65 ? "*" : ".");
    if (report?.array != null) {
      checkReportDesign(report, design);
      const {nx, ny, sites} = reportGrid(report.array);
      if (ny > 16 || nx > 24) throw Error("单幅位点图最多 16 行、24 列");
      const cells = Array.from({length:ny}, () => Array(nx).fill("-"));
      let min = Infinity, sum = 0;
      for (const s of sites) {
        if (s.converged === false) throw Error("阵列有未收敛位点，无法绘制 Strehl 分布");
        const value = s.strehl ?? s.S;
        cells[s.iy][s.ix] = sym(value);
        min = Math.min(min, value);
        sum += value;
      }
      const rows = cells.map(row => row.join(""));
      const title = mapName || `Array ${nx}x${ny}`;
      return {
        title, rows,
        line: `@sites ${title} | ${rows.join("/")} # Strehl`,
        summary: `阵列 ${nx}×${ny} · Strehl min ${min.toFixed(3)} / mean ${(sum/sites.length).toFixed(3)}`,
      };
    }
    // With no array, show only the radial field estimate from the current design.
    const res = analysis || (design ? analyze(design) : null);
    const fields = res?.fields || [];
    const s0 = fields[0]?.strehl ?? 0.9;
    const sMid = fields[Math.min(1, fields.length - 1)]?.strehl ?? s0;
    const sEdge = fields.at(-1)?.strehl ?? sMid;
    const c = sym(s0), m = sym(sMid), e = sym(sEdge);
    const rows = [e + m + e, m + c + m, e + m + e];
    return {
      title: "FieldMap",
      line: `@sites FieldMap | ${rows.join("/")} # Strehl`,
      rows,
      summary: `视场 Strehl 0°=${s0.toFixed(3)} · 边缘=${sEdge.toFixed(3)}`,
    };
  }

  // Standardized quantitative metric tokens for publication figure banners.
  function designSummaryMetrics(design, analysis) {
    const res = analysis || analyze(design);
    const items = [];
    const wave = res.wavelengths?.primaryNm || Number(design.wave || 813);
    items.push(`λ = ${Number(wave.toFixed(1))} nm`);
    const obj = (design.components || []).map(resolvePart).find(c => ["REAL_OBJECTIVE", "OBJECTIVE"].includes(c.kind));
    if (obj?.na) items.push(`NA = ${Number(obj.na).toFixed(2)}`);
    else if (res.eflMm && res.aperture?.epdMm) {
      const fnum = Math.abs(res.eflMm) / res.aperture.epdMm;
      items.push(`f/${fnum.toFixed(1)}`);
    }
    if (Number.isFinite(res.wEffUm)) items.push(`w₀ = ${res.wEffUm.toFixed(2)} μm`);
    const s0 = res.fields?.[0]?.strehl;
    if (Number.isFinite(s0)) items.push(`Strehl = ${s0.toFixed(3)}`);
    const trap = res.trap || res.atomTrap;
    if (trap?.valid) {
      const sp = trap.label || "87Rb";
      items.push(`${sp} U = ${trap.uMk.toFixed(2)} mK (f_r = ${trap.frKhz.toFixed(1)} kHz)`);
    }
    return items;
  }

  // Reverse bridge: convert a schematic DSL channel (from Paper Drawing) into an
  // analyzable quantitative optical prescription for the Design Workbench.
  function fromSchematicDSL(source, { channel = "", wave = null, name = "" } = {}) {
    const optics = typeof Optics !== "undefined" ? Optics : (typeof require === "function" ? require("./optics.js") : null);
    if (!optics || typeof optics.parse !== "function") throw Error("缺少 Optics DSL 解析器");
    const graph = optics.parse(String(source || ""));
    if (!graph.edges.length) throw Error("当前绘图中没有可导入的光束路径");

    // Group directed edges by channel key ("role-wave") and pick the requested or primary channel.
    const groups = new Map();
    for (const e of graph.edges) {
      const key = (e.role || "wave") + "-" + (e.wave ?? "default");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    const chosenKey = (channel && groups.has(channel)) ? channel : [...groups.keys()][0];
    const edges = groups.get(chosenKey) || graph.edges;
    const chWave = edges[0].wave || Number(wave) || 852;
    const chRole = edges[0].role || (chWave === 780 ? "read" : "trap");

    // Walk the ordered node chain along this channel.
    const chain = [edges[0].a];
    for (const e of edges) {
      if (chain.at(-1) !== e.a && !chain.includes(e.a)) chain.push(e.a);
      if (!chain.includes(e.b)) chain.push(e.b);
    }

    const doublets = Object.entries(CATALOG).filter(([, p]) => p.kind === "DOUBLET" && p.f > 0);
    const nearestDoublet = fTarget => {
      let best = "AC254-100-B", err = Infinity;
      for (const [id, p] of doublets) {
        const d = Math.abs(p.f - fTarget);
        if (d < err) { err = d; best = id; }
      }
      return best;
    };
    const parseFocal = texts => {
      const joined = (texts || []).join(" ");
      const m = /\bf\s*=\s*([0-9]+(?:\.[0-9]+)?)\s*(mm|cm)?/i.exec(joined);
      if (!m) return null;
      return m[2]?.toLowerCase() === "cm" ? Number(m[1]) * 10 : Number(m[1]);
    };
    const parseNa = texts => {
      const m = /\bNA\s*=?\s*([0-9]+(?:\.[0-9]+)?)/i.exec((texts || []).join(" "));
      return m ? Number(m[1]) : null;
    };

    const comps = [];
    const skipTypes = new Set(["LASER", "M", "F", "DUMP", "PC"]);
    let hasStop = false;
    let hasImage = false;
    for (const node of chain) {
      const t = node.type;
      if (skipTypes.has(t)) continue;
      const label = (node.text || [node.caption || node.id]).join(" / ");
      if (["SLM", "AODX", "AODY", "AOM", "EOM", "IRIS", "FA", "FIBER", "SHAPER", "DMD"].includes(t)) {
        if (!hasStop) {
          comps.push({ id: node.id, kind: "STOP", label, ca: 10, d: 100, varD: false });
          hasStop = true;
        }
        continue;
      }
      if (t === "L" || t === "TL" || t === "CL") {
        const f = parseFocal(node.text) || (t === "TL" ? 200 : 100);
        const part = nearestDoublet(f);
        const pf = CATALOG[part]?.f || f;
        comps.push({ id: node.id, kind: "DOUBLET", part, label, flip: false, d: Number(pf.toFixed(1)), varD: true });
        continue;
      }
      if (t === "OL") {
        const na = parseNa(node.text) || 0.55;
        const f = parseFocal(node.text) || 20;
        const part = Math.abs(na - 0.65) < 0.05 ? "OBJ-NA065-F18" : Math.abs(na - 0.70) < 0.05 ? "OBJ-NA070-F15" : Math.abs(na - 0.50) < 0.04 ? "OBJ-NA050-F26" : "OBJ-NA055-F20";
        comps.push({ id: node.id, kind: "OBJECTIVE", part, label, f, na, ca: Number((f * na * 1.15).toFixed(2)), d: Number((f * 0.8).toFixed(2)), varD: true });
        continue;
      }
      if (["DM", "PBS", "BS", "NPBS", "FILTER", "HWP", "QWP", "POL", "P"].includes(t)) {
        const isWin = /win|窗|vac/i.test(node.id + " " + label);
        if (isWin) {
          comps.push({ id: node.id, kind: "WINDOW", label, g: "F_SILICA", t: 4.0, ca: 12.7, d: 12.0, varD: true });
        } else {
          comps.push({ id: node.id, kind: "PLATE", part: t === "PBS" ? "PBS252" : "DMLP805", label, d: 25, varD: false });
        }
        continue;
      }
      if (["ATOMS", "SCMOS", "CCD", "CAM", "EMCCD", "CMOS", "PD", "APD", "SAMPLE", "CELL"].includes(t)) {
        comps.push({ id: node.id, kind: "IMAGE", label, d: 0, ca: 10 });
        hasImage = true;
        break;
      }
    }

    if (!comps.some(c => ["DOUBLET", "SINGLET", "OBJECTIVE", "REAL_OBJECTIVE"].includes(c.kind))) {
      comps.splice(hasStop ? 1 : 0, 0, { id: "L1", kind: "DOUBLET", part: "AC254-100-B", label: "聚焦透镜", flip: false, d: 95, varD: true });
    }
    if (!hasStop) {
      comps.unshift({ id: "PUPIL", kind: "STOP", label: "入瞳 / 准直输入", ca: 10, d: 50, varD: false });
    }
    if (!hasImage) {
      comps.push({ id: "IMG", kind: "IMAGE", label: chRole === "read" ? "sCMOS 像面" : "像面 / 原子平面", d: 0, ca: 10 });
    }
    // Adjust inter-lens spacing heuristically (f1 + f2 for adjacent lenses) and place final image near last BFL.
    for (let i = 0; i < comps.length - 1; i++) {
      const a = resolvePart(comps[i]), b = resolvePart(comps[i + 1]);
      if (a.f && b.f) comps[i].d = Number((a.f + b.f).toFixed(1));
      else if (a.f && b.kind === "IMAGE") {
        comps[i].d = Number((a.bfl || a.f * 0.92).toFixed(2));
        comps[i].varD = true;
      }
    }
    const cleanName = name || `来自论文图 · ${chosenKey}`;
    const design = {
      name: cleanName,
      note: `由论文出图通道「${chosenKey}」自动导入，可在镜头表中替换真实器件型号并运行自动对焦。`,
      role: chRole,
      species: "Rb87",
      wave: chWave,
      wave2: chRole === "trap" ? 780 : 0,
      w0: 4.0,
      M2: 1.0,
      powerMw: 5.0,
      fieldsDeg: [0, 0.3, 0.6],
      components: comps,
    };
    return { design, channelKey: chosenKey, importedCount: comps.length };
  }

  function toDrawing(design, options={}, res=analyze(design)) {
    const includeSites = Boolean(options.includeSites);
    let source = toEditorDSL(design, res, options);
    let sitesMeta = null;
    if (includeSites) {
      sitesMeta = arrayReportToSites(options.arrayReport || null, res, design);
      if (sitesMeta?.line) {
        // Ensure there is an Atoms node when @sites is attached.
        if (/\bAtoms\b/.test(source)) {
          source = source + "\n" + sitesMeta.line;
        }
      }
    }
    const cleanOpts = { ...options };
    delete cleanOpts.arrayReport;
    return {
      fileStem: String(design.name || "光路设计").replace(/[\\/:*?"<>|]/g,"-"),
      source,
      options:{top:true,width:89,dpi:600,maps:includeSites && /\bAtoms\b/.test(source),fan:false,labels:true,arrows:true,
        projection:false,channel:"",...cleanOpts,wave:Number(design.wave||813)},
      design:snapshotDesign(design),
      ...(sitesMeta ? { sitesSummary: sitesMeta.summary } : {}),
    };
  }

  // Lab Alignment & Procurement BOM table (CSV & Markdown).
  function toAlignmentBOM(design, analysis) {
    const res = analysis || analyze(design);
    const header = ["#", "ID", "元件说明", "型号/材料", "位置 z (mm)", "25mm孔位", "后间距 d (mm)", "半口径 CA (mm)", "预计光斑直径 2w (mm)", "口径余量 CA/w"];
    const rows = res.compStats.map((c, i) => [
      i + 1, c.id, c.label, CATALOG[c.part]?.vendorPart || c.part || c.kind,
      c.z.toFixed(6), c.hole25, c.d.toFixed(6),
      c.ca.toFixed(1), c.diam2wMm.toFixed(3), c.clipRatio.toFixed(2),
    ]);
    const csv = [header, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const md = [
      `# ${design.name} — 装调与 BOM 清单`,
      `- 主波长：${design.wave} nm` + (design.wave2 ? `，对比波长：${design.wave2} nm` : "") + `，轴向长度：${res.gauss1.totalLength.toFixed(2)} mm`,
      `- 像面等效束腰：${res.wEffUm.toFixed(2)} μm，轴上 Strehl：${res.fields[0].strehl.toFixed(3)}` +
        (res.rb87Effective.valid ? `，Rb-87 阱深：${res.rb87Effective.uMk.toFixed(2)} mK (${res.rb87Effective.frKhz.toFixed(1)} kHz)` : ""),
      "",
      "| " + header.join(" | ") + " |",
      "| " + header.map(() => "---").join(" | ") + " |",
      ...rows.map(r => "| " + r.join(" | ") + " |"),
    ].join("\n");
    return { csv, md, rows, header };
  }

  // ---- Pure Vector SVG Visualizations (Layout + Spot Diagram + Beam Profile) ----
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // The diagnostic palette is independent of wavelength colours on the paper canvas.
  // Red crosses and red dashed rays are reserved for actual tracing failures.
  const fieldInk=["#164bd3","#007841","#9224a3","#9b5100","#00707d","#433884"];
  const comparisonInk={current:"#154ca6",candidate:"#a64300"};
  const waveInk=["#164bd3","#ae5100","#007841","#9224a3","#00707d","#a21d30"];
  function layoutRays(res, mode="field") {
    if (mode==="wave") {
      // Plot on-axis bundles for every configured wavelength (primary first).
      const first=res.fields.find(f=>Math.abs(f.fieldXDeg??0)<=1e-9 && Math.abs(f.fieldYDeg??f.fieldDeg)<=1e-9);
      const list=res.waveAnalysis?.length ? res.waveAnalysis : null;
      if (first && list && list.length > 1) {
        const ordered=[...list.filter(w=>w.primary), ...list.filter(w=>!w.primary)];
        return ordered.map((w,i)=>({
          field:w.primary ? first : w.field,
          color:waveInk[i % waveInk.length],
          dash:i ? (i === 1 ? "8 3" : i === 2 ? "4 2" : "9 3 2 3") : "",
          label:w.nm+" nm · 0°"+(ordered.length > 2 && w.primary ? " (主)" : "")
        }));
      }
      if (first && res.fieldWave2) return [first,res.fieldWave2].map((field,i)=>({
        field, color:i?"#ae5100":"#164bd3", dash:i?"8 3":"",
        label:field.waveNm+" nm · 0°"
      }));
      return res.fields.map(field=>({field,color:fieldInk[0],dash:"",label:field.waveNm+" nm · "+(field.fieldLabel ?? (field.fieldDeg+"°"))}));
    }
    return res.fields.map((field,i)=>({
      field,
      color:mode==="mono"?"#192a41":fieldInk[i%fieldInk.length],
      dash:mode==="mono"?["","7 3","2 3","9 3 2 3"][i%4]:"",
      label:field.fieldLabel ?? (field.fieldDeg+"°")
    }));
  }

  // Paraxial double-bounce ghost focus analysis across all refracting interfaces (j > i).
  function analyzeGhosts(design, analysis) {
    const res = analysis || analyze(design);
    const surfs = res.surfs;
    const waveNm = res.wavelengths?.primaryNm ?? Number(design.wave || 813);
    const coating = design.coating || "auto";
    const r0 = Math.max(0.5, Number(res.aperture?.rPupil ?? res.rPupil ?? 4.0));
    // Collect refracting surface indices with non-trivial refractive index jump.
    const refIdx = [];
    let nPrev = 1.0;
    const nBefore = [], nAfter = [];
    for (let k = 0; k < surfs.length; k++) {
      const s = surfs[k];
      nBefore.push(nPrev);
      const nNext = (s.glass && s.glass !== "AIR" && s.glass !== "MIRROR") ? refractiveIndex(s.glass, waveNm) : 1.0;
      nAfter.push(nNext);
      if (["STANDARD", "EVENASPH"].includes(s.surfType) && Math.abs(nNext - nPrev) > 1e-4) {
        const refl = surfaceReflectance(nPrev, nNext, waveNm, coating, s.coating || null);
        refIdx.push({ idx: k, R: s.R || 0, z: s.z, id: s.id, nL: nPrev, nR: nNext, refl });
      }
      nPrev = nNext;
    }
    const zImg = surfs.at(-1)?.z ?? 0;
    const ghosts = [];
    // Forward marginal ray (y=r0, u=0) up to each surface k (entering surface k).
    const fwdState = [];
    {
      let y = r0, u = 0;
      for (let k = 0; k < surfs.length; k++) {
        fwdState.push({ y, u });
        const s = surfs[k], n1 = nBefore[k], n2 = nAfter[k];
        if (s.surfType === "PARAXIAL" || s.surfType === "OBJECTIVE") {
          if (Math.abs(s.f || 0) > 1e-9) u -= y / s.f;
        } else if (Math.abs(s.R || 0) > 1e-9 && Math.abs(n2 - n1) > 1e-9) {
          u = (n1 * u - y * (n2 - n1) / s.R) / n2;
        } else if (Math.abs(n2 - n1) > 1e-9) {
          u = (n1 * u) / n2;
        }
        if (k + 1 < surfs.length) y += u * Number(s.d || 0);
      }
    }
    const refract = (y, u, s, n1, n2, signDir) => {
      if (s.surfType === "PARAXIAL" || s.surfType === "OBJECTIVE") {
        return Math.abs(s.f || 0) > 1e-9 ? u - y / s.f : u;
      }
      const c = Math.abs(s.R || 0) > 1e-9 ? (signDir / s.R) : 0;
      return (n1 * u - y * (n2 - n1) * c) / n2;
    };
    const reflect = (y, u, s, signDir) => {
      const c = Math.abs(s.R || 0) > 1e-9 ? (signDir / s.R) : 0;
      return -u - 2 * y * c;
    };

    for (let b = 1; b < refIdx.length; b++) {
      for (let a = 0; a < b; a++) {
        const sj = refIdx[b], si = refIdx[a];
        // Start right before reflection at surface sj (moving +z, in medium nBefore[sj.idx]).
        let { y, u } = fwdState[sj.idx];
        // Reflect at sj -> now moving -z in medium nBefore[sj.idx] (let u_back be dy/d(-z) = -dy/dz).
        let uBack = -reflect(y, u, surfs[sj.idx], +1);
        let ok = Number.isFinite(uBack);
        // Propagate backwards from sj.idx - 1 down to si.idx + 1
        for (let k = sj.idx - 1; ok && k > si.idx; k--) {
          y += uBack * Number(surfs[k].d || 0);
          // Moving -z: enters from nAfter[k] into nBefore[k], curvature sign flips (-1).
          uBack = refract(y, uBack, surfs[k], nAfter[k], nBefore[k], -1);
          if (!Number.isFinite(y) || !Number.isFinite(uBack) || Math.abs(y) > 500) ok = false;
        }
        if (!ok) continue;
        // Propagate across gap right after si.idx to reach si.idx from right side
        y += uBack * Number(surfs[si.idx].d || 0);
        // Second reflection at si.idx -> now moving +z again in medium nAfter[si.idx].
        u = -reflect(y, uBack, surfs[si.idx], -1);
        // Propagate forward from si.idx to image plane, tracking any internal ghost focus.
        let zFocus = null, minSurfDist = Infinity, hitSurf = "";
        for (let k = si.idx; ok && k < surfs.length - 1; k++) {
          const d = Number(surfs[k].d || 0);
          const yNext = y + u * d;
          if (Math.abs(u) > 1e-9 && y * yNext <= 0) {
            const zc = surfs[k].z - y / u;
            if (zc >= surfs[k].z - 1e-6 && zc <= surfs[k].z + d + 1e-6) zFocus = zc;
          }
          y = yNext;
          const nxt = k + 1;
          if (nxt < surfs.length - 1) {
            u = refract(y, u, surfs[nxt], nBefore[nxt], nAfter[nxt], +1);
          }
          if (!Number.isFinite(y) || !Number.isFinite(u) || Math.abs(y) > 1e4) ok = false;
        }
        if (!ok) continue;
        if (zFocus == null && Math.abs(u) > 1e-9) {
          const zExt = zImg - y / u;
          if (zExt >= -50 && zExt <= zImg + 100) zFocus = zExt;
        }
        if (zFocus != null) {
          for (const s of surfs) {
            const dist = Math.abs(zFocus - s.z);
            if (dist < minSurfDist) { minSurfDist = dist; hitSurf = s.id; }
          }
        }
        const relPower = sj.refl * si.refl;
        const wImgMm = Math.abs(y);
        const nearImage = Math.abs((zFocus ?? Infinity) - zImg) < 5.0 || wImgMm < 0.35;
        const nearOptic = minSurfDist < 2.0 && hitSurf !== surfs.at(-1)?.id;
        const risk = (nearOptic && relPower > 1e-6) || (nearImage && relPower > 1e-5)
          ? "high"
          : (nearOptic || nearImage || wImgMm < 1.5 ? "medium" : "low");
        ghosts.push({
          s1: sj.idx + 1, s2: si.idx + 1,
          pair: `S${sj.idx + 1}(${sj.id})→S${si.idx + 1}(${si.id})`,
          zGhostMm: zFocus,
          wImgMm,
          relPower,
          relDb: 10 * Math.log10(Math.max(1e-12, relPower)),
          nearestSurfMm: minSurfDist,
          nearestSurfId: hitSurf,
          risk,
        });
      }
    }
    const rank = { high: 0, medium: 1, low: 2 };
    ghosts.sort((a, b) => (rank[a.risk] - rank[b.risk]) || (a.wImgMm - b.wImgMm) || (b.relPower - a.relPower));
    return {
      waveNm, coating, totalPairs: ghosts.length,
      highRiskCount: ghosts.filter(g => g.risk === "high").length,
      top: ghosts.slice(0, 8),
      all: ghosts,
    };
  }

  // SLM/AOD pre-distortion & per-site power equalization calibration table from an array report.
  function buildSlmAodCalibration(report) {
    const arr = report?.array || report;
    const sites = arr?.sites;
    if (!Array.isArray(sites) || !sites.length) throw Error("报告中缺少阵列位点数据，无法生成 SLM/AOD 标定表");
    const valid = sites.filter(s => s.converged !== false && Number.isFinite(s.u_mk) && s.u_mk > 0);
    if (!valid.length) throw Error("没有已收敛且阱深为正的位点");
    const minU = Math.min(...valid.map(s => s.u_mk));
    const maxU = Math.max(...valid.map(s => s.u_mk));
    const invSum = valid.reduce((acc, s) => acc + minU / s.u_mk, 0);
    // Normalized weights so that weighted_u_mk = targetU for every site, with mean(powerWeight) = 1.
    const normFactor = valid.length / invSum;
    const targetUMk = minU * normFactor;
    const rows = sites.map((s, idx) => {
      const ix = s.ix ?? idx, iy = s.iy ?? 0;
      const pair = values => {
        if (!Array.isArray(values) || values.length !== 2 || !values.every(Number.isFinite))
          throw Error(`位点 ${idx+1} 的理想或实际坐标无效，无法计算预补偿`);
        return values;
      };
      const [xIdeal, yIdeal] = pair("ideal_um" in s ? s.ideal_um : [s.x_ideal_um, s.y_ideal_um]);
      // Optiland reports real_um. Accept legacy actual_um, but never assume a perfect image.
      const [xAct, yAct] = pair("real_um" in s ? s.real_um :
        "actual_um" in s ? s.actual_um : [s.x_actual_um, s.y_actual_um]);
      const dx = xIdeal - xAct, dy = yIdeal - yAct;
      const u = Number(s.u_mk);
      const ok = s.converged !== false && Number.isFinite(u) && u > 0;
      const powerWeight = ok ? (targetUMk / u) : null;
      const aodAmpScale = powerWeight != null ? Math.sqrt(powerWeight) : null;
      return {
        index: idx + 1, ix, iy,
        fieldXDeg: Number(s.field_deg?.[0] ?? 0),
        fieldYDeg: Number(s.field_deg?.[1] ?? 0),
        xIdealUm: xIdeal, yIdealUm: yIdeal,
        xActualUm: xAct, yActualUm: yAct,
        dxPrecompUm: dx, dyPrecompUm: dy,
        distErrUm: Math.hypot(dx, dy),
        strehl: Number(s.strehl ?? NaN),
        uMk: u,
        powerWeight,
        aodAmpScale,
      };
    });
    const maxDistUm = Math.max(0, ...rows.map(r => r.distErrUm));
    const maxWeight = Math.max(...rows.filter(r => r.powerWeight != null).map(r => r.powerWeight));
    const minWeight = Math.min(...rows.filter(r => r.powerWeight != null).map(r => r.powerWeight));
    const totalPowerScale = valid.reduce((acc, s) => acc + maxU / s.u_mk, 0) / valid.length;
    return {
      species: arr.species || "Rb87",
      waveNm: Number(arr.wave_nm || 813),
      nSites: rows.length,
      targetUMk,
      minUMk: minU,
      maxUMk: maxU,
      maxDistUm,
      weightRange: [minWeight, maxWeight],
      equalizeToMaxOverheadPct: (totalPowerScale - 1) * 100,
      rows,
    };
  }

  function slmAodCalibrationCsv(cal) {
    const head = [
      "site_index", "ix", "iy", "field_x_deg", "field_y_deg",
      "x_ideal_um", "y_ideal_um", "x_actual_um", "y_actual_um",
      "slm_precomp_dx_um", "slm_precomp_dy_um", "distortion_err_um",
      "strehl", "raw_u_mk", "equalized_power_weight", "aod_rf_amp_scale",
    ];
    const body = cal.rows.map(r => [
      r.index, r.ix, r.iy, r.fieldXDeg.toFixed(6), r.fieldYDeg.toFixed(6),
      r.xIdealUm.toFixed(4), r.yIdealUm.toFixed(4), r.xActualUm.toFixed(4), r.yActualUm.toFixed(4),
      r.dxPrecompUm.toFixed(4), r.dyPrecompUm.toFixed(4), r.distErrUm.toFixed(4),
      Number.isFinite(r.strehl) ? r.strehl.toFixed(5) : "",
      Number.isFinite(r.uMk) ? r.uMk.toFixed(5) : "",
      r.powerWeight != null ? r.powerWeight.toFixed(6) : "",
      r.aodAmpScale != null ? r.aodAmpScale.toFixed(6) : "",
    ].join(","));
    return [head.join(","), ...body].join("\r\n") + "\r\n";
  }

  function renderLayoutSVG(design, analysis, reference=null, {mode="field",match=null,variant=null,showGhosts=false}={}) {
    const res = analysis || analyze(design);
    const W = 760, H = 310, padL = 44, padR = 40, padT = 42, padB = 46;
    const plots = [res, reference, match].filter(Boolean);
    const rays = layoutRays(res,mode);
    const color = comparisonInk[variant] || "#3b5c88";
    const zMax = Math.max(10, ...plots.map(a=>a.gauss1.totalLength));
    const maxY = Math.max(14, ...plots.flatMap(a=>a.surfs.map(s=>s.ca || 12)),
      ...plots.flatMap(a=>a.gauss1.profile.map(p=>p.w*1.35))) * 1.18;
    // In a wavelength comparison only show failures from the plotted bundles.
    // The default diagnostic layout also locates secondary-wavelength faults.
    const drawnFields = rays.map(r=>r.field);
    if(mode!=="wave" && res.fieldWave2) drawnFields.push(res.fieldWave2);
    const blocked = new Set(drawnFields.flatMap(f=>f.failures.map(fault=>fault.ci)));
    const sx = z => padL + (z / zMax) * (W - padL - padR);
    const sy = y => padT + (H - padT - padB) * 0.5 - (y / maxY) * ((H - padT - padB) * 0.45);
    const midY = sy(0);

    const out = [`<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="group" aria-label="2D 光路追迹与高斯包络">`];
    out.push(`<rect width="${W}" height="${H}" fill="#fff" stroke="#cfd6df"/>`);
    // 25 mm optical table grid ticks.
    const gridStep = zMax > 1200 ? 100 * Math.ceil(zMax/1200) : zMax > 600 ? 100 : (zMax > 250 ? 50 : 25);
    for (let z = 0; z <= zMax + 0.1; z += gridStep) {
      const gx = sx(z);
      out.push(`<line x1="${gx.toFixed(1)}" y1="${padT}" x2="${gx.toFixed(1)}" y2="${H - padB}" stroke="#edf2f5" stroke-width="1"/>`);
      if (gx < W - padR - 24) out.push(`<text x="${gx.toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="10" fill="#6b808c">${z}</text>`);
    }
    out.push(`<text x="${W - 8}" y="${H - 12}" text-anchor="end" font-size="10" fill="#526975">z (mm)</text>`);
    // Optical axis.
    out.push(`<line x1="${padL - 8}" y1="${midY.toFixed(1)}" x2="${W - padR + 8}" y2="${midY.toFixed(1)}" stroke="#b8c9d2" stroke-dasharray="5 4" stroke-width="1"/>`);

    // Gaussian 1/e^2 shaded envelope (primary wavelength).
    if (res.gauss1.profile.length > 1) {
      const topPts = res.gauss1.profile.map(p => `${sx(p.z).toFixed(1)},${sy(p.w).toFixed(1)}`);
      const botPts = res.gauss1.profile.slice().reverse().map(p => `${sx(p.z).toFixed(1)},${sy(-p.w).toFixed(1)}`);
      out.push(`<polygon points="${topPts.concat(botPts).join(" ")}" fill="${color}" fill-opacity="0.08" stroke="${color}" stroke-width="1.1" stroke-opacity="0.6"/>`);
    }

    // Same physical coordinates for A/B, even when length and magnification differ.
    if (reference) {
      out.push('<g data-reference="true" fill="none" stroke="#68408e" stroke-width="1.8" stroke-dasharray="6 4" opacity=".85" pointer-events="none">');
      for (const sign of [-1,1]) {
        const pts = reference.gauss1.profile.map(p=>sx(p.z).toFixed(2)+","+sy(sign*p.w).toFixed(2));
        out.push(`<polyline points="${pts.join(" ")}"/>`);
      }
      for (const c of reference.compStats) {
        out.push(`<line x1="${sx(c.z)}" y1="${sy(c.ca)}" x2="${sx(c.z)}" y2="${sy(-c.ca)}"/>`);
      }
      out.push("</g>");
    }

    // Draw real glass elements & lenses.
    for (let i = 0; i < res.surfs.length; i++) {
      const s = res.surfs[i];
      const next = res.surfs[i + 1];
      const stroke = blocked.has(s.ci) ? "#bc2535" : "#2c5d73";
      out.push(`<g data-ci="${s.ci}" data-surface="${i}" class="${blocked.has(s.ci)?"blocked":""}"><title>${esc(s.id)} · 第 ${i+1} 面</title>`);
      if (s.glass && s.glass !== "AIR" && next) {
        const ca = Math.min(s.ca, next.ca || s.ca);
        const edge = (face, sign) => Array.from({length:49}, (_,k)=>{
          const y = sign*ca*(k-24)/24;
          return sx(face.z+surfaceSag(face,y)).toFixed(1)+","+sy(y).toFixed(1);
        });
        const ptsL=edge(s,1), ptsR=edge(next,-1);
        const fill = s.glass === "F_SILICA" ? "#d7eef9" : (s.glass.includes("SF") ? "#c8dff1" : "#e1f3f0");
        out.push(`<polygon points="${ptsL.concat(ptsR).join(" ")}" fill="${fill}" fill-opacity="0.78" stroke="${stroke}" stroke-width="1.2"/>`);
      } else if (s.surfType === "OBJECTIVE" || s.surfType === "PARAXIAL") {
        const gx = sx(s.z), y1 = sy(s.ca), y2 = sy(-s.ca);
        out.push(`<rect x="${(gx - 5).toFixed(1)}" y="${y1.toFixed(1)}" width="10" height="${(y2 - y1).toFixed(1)}" rx="3" fill="#e6eff5" stroke="${stroke}" stroke-width="1.4"/>`);
        out.push(`<line x1="${gx.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${gx.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#24456b" stroke-width="1.4"/>`);
      } else if (s.isStop || s.isImage) {
        const gx = sx(s.z), y1 = sy(s.ca), y2 = sy(-s.ca);
        const col = s.isImage ? "#242c39" : "#4f6174";
        out.push(`<line x1="${gx.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${gx.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="${s.isImage ? 2 : 1.4}" stroke-dasharray="${s.isImage ? "" : "3 2"}"/>`);
      }
      out.push("</g>");
    }

    // A legend and the trace share the same series, including the actual field at each wavelength.
    rays.forEach(({field,color,dash},fi) => {
      const ink=comparisonInk[variant] || color;
      out.push(`<g data-series="${fi}" stroke="${ink}" fill="none" pointer-events="none">`);
      for (const ray of field.fan) {
        const pts=ray.clipped ? ray.pts.slice(0,ray.failSurface+2) : ray.pts;
        const points=pts.map(p=>sx(p.z).toFixed(2)+","+sy(p.y).toFixed(2)).join(" ");
        const dashes=ray.clipped?"5 3":variant==="current"?"7 3":dash;
        out.push(`<polyline points="${points}" stroke="${ray.clipped?"#b3182c":ink}" stroke-width="1.45" stroke-dasharray="${dashes||"none"}"/>`);
      }
      out.push("</g>");
    });

    // One representative path per failure group, including skew rays absent from the fan.
    for (const field of drawnFields) {
      for (const fault of field.failures) {
        const last = fault.pts.at(-1), x = sx(last.z), y = sy(last.y);
        const pts = fault.pts.map(p=>sx(p.z).toFixed(2)+","+sy(p.y).toFixed(2)).join(" ");
        out.push(`<g data-ci="${fault.ci}" data-failure="${fault.surface}" stroke="#bb1835" fill="none"><title>${esc(fault.reason)} · ${field.waveNm} nm · ${field.fieldDeg}° · ${fault.count} 条</title>
          <polyline points="${pts}" stroke="transparent" stroke-width="7"/>
          <polyline points="${pts}" stroke-dasharray="5 3" stroke-width="1.7"/>`);
        if (fault.pts.length===fault.surface+2)
          out.push(`<path d="M${x-4} ${y-4}l8 8m0 -8l-8 8" stroke-width="2.5"/>`);
        out.push("</g>");
      }
    }

    // Keep dense objective / window labels selectable near the right edge.
    const centers = res.compStats.map(c=>sx(c.z));
    const spacing=Math.min(48,(W-62)/Math.max(1,Math.ceil(centers.length/2)-1));
    for (let i=centers.length-1;i>=0;i--)
      centers[i] = Math.min(centers[i], (centers[i+2]??(W-26+spacing))-spacing);
    res.compStats.forEach((c, idx) => {
      const gx = sx(c.z), top = idx%2===0;
      const tx = centers[idx] = Math.max(centers[idx],(centers[idx-2]??(30-spacing))+spacing);
      const ty = top ? 32 : H-29;
      const warn = blocked.has(idx) || (c.kind!=="IMAGE" && c.clipRatio<1.5);
      const id = esc(c.id || "S"+idx);
      const text = esc(String(c.id||"S"+idx).slice(0,7));
      const x1 = Math.max(gx-9, ((idx?sx(res.compStats[idx-1].z):0)+gx)/2);
      const x2 = Math.min(gx+9, (gx+(idx+1<centers.length?sx(res.compStats[idx+1].z):W))/2);
      out.push(`<g data-ci="${idx}" role="button" class="${blocked.has(idx)?"blocked":""}" tabindex="0" aria-label="定位 ${id}"><title>${id} · ${esc(c.label)} · z = ${c.z.toFixed(3)} mm</title>
        <rect class="d-pick-band" x="${x1}" y="${padT}" width="${Math.max(1,x2-x1)}" height="${H-padB-padT}" fill="transparent"/>
        <line x1="${tx}" y1="${ty+(top?7:-12)}" x2="${gx}" y2="${sy((top?1:-1)*c.ca)}" stroke="${warn?"#bc2535":"#9fb3bc"}" stroke-width="1"/>
        <rect class="d-pick-tag" x="${tx-23}" y="${ty-13}" width="46" height="19" rx="4" fill="${warn?"#fce2e3":"#e7f0f3"}"/>
        <text x="${tx}" y="${ty+1}" text-anchor="middle" font-size="12" font-weight="600" fill="${warn?"#a21d30":"#224252"}">${text}</text></g>`);
    });

    if (showGhosts) {
      const gh = analyzeGhosts(design, res);
      const zEnd = res.gauss1.totalLength || 0;
      gh.top.filter(g => g.zGhostMm != null && g.zGhostMm >= -10 && g.zGhostMm <= zEnd + 15).slice(0, 3).forEach((g, idx) => {
        const gx = sx(g.zGhostMm), gy = sy(0);
        const col = g.risk === "high" ? "#c01868" : "#8b3a9c";
        const yLab = idx % 2 === 0 ? gy - 18 : gy + 24;
        out.push(`<g data-ghost="${idx}" aria-label="双反射鬼像 ${esc(g.pair)}">
          <polygon points="${gx.toFixed(1)},${(gy - 6).toFixed(1)} ${(gx + 6).toFixed(1)},${gy.toFixed(1)} ${gx.toFixed(1)},${(gy + 6).toFixed(1)} ${(gx - 6).toFixed(1)},${gy.toFixed(1)}" fill="${col}" fill-opacity="0.88" stroke="#fff" stroke-width="1"/>
          <text x="${gx.toFixed(1)}" y="${yLab.toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${col}">G${idx + 1} S${g.s1}→S${g.s2}</text>
        </g>`);
      });
    }

    const angles=rays.map(r=>r.field.fieldLabel ?? (r.field.fieldDeg+"°"));
    const labels=mode==="wave" ? rays.length+" 组光线" : angles.length<=5 ? angles.join(" / ") : angles.length+" 个视场";
    out.push(`<text x="${padL}" y="13" font-size="12" fill="#283c56">总长 ${res.gauss1.totalLength.toFixed(2)} mm · 高斯包络 1/e² · ${labels}</text>`);
    out.push("</svg>");
    return out.join("");
  }

  function renderSpotSVG(design, analysis) {
    const res = analysis || analyze(design);
    const n = res.fields.length;
    const cellW = 210, H = 205, W = cellW * n;
    const out = [`<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="多视场点列图与艾里斑">`];
    out.push(`<rect width="${W}" height="${H}" fill="#fff" stroke="#cfd6df"/>`);
    const fieldColors = fieldInk;
    const maxScale = Math.max(2.0, ...res.fields.map(f => Math.max(f.geoUm * 1.25, f.airyUm * 2.2)));

    res.fields.forEach((f, fi) => {
      const cx = fi * cellW + cellW / 2, cy = 104, Rpx = 62;
      if (fi > 0) out.push(`<line x1="${fi * cellW}" y1="10" x2="${fi * cellW}" y2="${H - 10}" stroke="#e5edf1"/>`);
      out.push(`<line x1="${cx - Rpx}" y1="${cy}" x2="${cx + Rpx}" y2="${cy}" stroke="#e1eaef"/>`);
      out.push(`<line x1="${cx}" y1="${cy - Rpx}" x2="${cx}" y2="${cy + Rpx}" stroke="#e1eaef"/>`);
      // Airy disk reference circle.
      const rAiryPx = Math.min(Rpx, (f.airyUm / maxScale) * Rpx);
      out.push(`<circle cx="${cx}" cy="${cy}" r="${rAiryPx.toFixed(1)}" fill="none" stroke="#1d3543" stroke-width="1.2" stroke-dasharray="3 2"/>`);
      // Spot hits
      const col = fieldColors[fi % fieldColors.length];
      for (const h of f.hits) {
        if (h.clipped) continue;
        const px = cx + (h.dxUm / maxScale) * Rpx;
        const py = cy - (h.dyUm / maxScale) * Rpx;
        if (Math.abs(px - cx) <= Rpx + 4 && Math.abs(py - cy) <= Rpx + 4) {
          out.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="2.1" fill="${col}" fill-opacity="0.82"/>`);
        }
      }
      const posTxt = Math.abs(f.fieldXDeg ?? 0) > 1e-9
        ? `(${(f.chiefXUm ?? 0).toFixed(1)}, ${f.chiefYUm.toFixed(1)}) μm`
        : `y=${f.chiefYUm.toFixed(1)} μm`;
      out.push(`<text x="${cx}" y="22" text-anchor="middle" font-size="11" font-weight="600" fill="#1c3c4c">视场 ${f.fieldLabel ?? (f.fieldDeg + "°")} (${posTxt})</text>`);
      out.push(`<text x="${cx}" y="${H - 22}" text-anchor="middle" font-size="10" fill="#3b5663">RMS ${f.rmsUm.toFixed(2)} μm · Airy ${f.airyUm.toFixed(2)} μm</text>`);
      out.push(`<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="10" fill="${f.strehl >= 0.8 ? "#0a7c72" : "#b91c1c"}">Strehl ${f.strehl.toFixed(3)} · OPD ${f.opdRms.toFixed(2)}λ</text>`);
    });
    out.push("</svg>");
    return out.join("");
  }

  function renderBeamSVG(design, analysis) {
    const res = analysis || analyze(design);
    const W = 760, H = 190, padL = 48, padR = 24, padT = 26, padB = 34;
    const zMax = Math.max(10, res.gauss1.totalLength);
    const wMax = Math.max(5, ...res.gauss1.profile.map(p => p.w), ...res.compStats.map(c => c.ca * 0.85)) * 1.12;
    const sx = z => padL + (z / zMax) * (W - padL - padR);
    const sy = w => H - padB - (w / wMax) * (H - padT - padB);

    const out = [`<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="高斯光束半径 w(z) 演化曲线">`];
    out.push(`<rect width="${W}" height="${H}" fill="#fff" stroke="#cfd6df"/>`);
    for (let k = 0; k <= 4; k++) {
      const val = (wMax * k) / 4, gy = sy(val);
      out.push(`<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}" stroke="#edf2f5"/>`);
      out.push(`<text x="${padL - 6}" y="${(gy + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#647a86">${val.toFixed(1)}</text>`);
    }
    // Draw component clear-aperture ceiling bars (0.67 * CA recommended Gaussian safety limit).
    for (const c of res.compStats) {
      if (c.kind === "IMAGE") continue;
      const gx = sx(c.z), yLim = sy(Math.min(wMax, c.ca / 1.5));
      const col = c.clipRatio < 1.5 ? "#dc2626" : "#64818e";
      out.push(`<line x1="${(gx - 6).toFixed(1)}" y1="${yLim.toFixed(1)}" x2="${(gx + 6).toFixed(1)}" y2="${yLim.toFixed(1)}" stroke="${col}" stroke-width="2"/>`);
      out.push(`<line x1="${gx.toFixed(1)}" y1="${yLim.toFixed(1)}" x2="${gx.toFixed(1)}" y2="${H - padB}" stroke="${col}" stroke-opacity="0.25" stroke-dasharray="2 2"/>`);
    }
    // Primary wavelength w(z).
    const pts1 = res.gauss1.profile.map(p => `${sx(p.z).toFixed(1)},${sy(p.w).toFixed(1)}`).join(" ");
    out.push(`<polyline points="${pts1}" fill="none" stroke="#164bd3" stroke-width="2"/>`);
    // Secondary wavelengths w(z).
    const extras = (res.waveAnalysis || []).filter(w => !w.primary);
    if (extras.length) {
      extras.forEach((w, idx) => {
        const pts = w.gauss.profile.map(p => `${sx(p.z).toFixed(1)},${sy(p.w).toFixed(1)}`).join(" ");
        const col = waveInk[(idx + 1) % waveInk.length];
        out.push(`<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.55" stroke-dasharray="5 3"/>`);
      });
    } else if (res.gauss2) {
      const pts2 = res.gauss2.profile.map(p => `${sx(p.z).toFixed(1)},${sy(p.w).toFixed(1)}`).join(" ");
      out.push(`<polyline points="${pts2}" fill="none" stroke="#ae5100" stroke-width="1.6" stroke-dasharray="5 3"/>`);
    }
    out.push(`<text x="${padL}" y="15" font-size="10.5" fill="#34515e">光束半径 w(z) (mm) · 实线 ${design.wave} nm` +
      (res.gauss2 ? ` · 虚线 ${design.wave2} nm` : "") + ` · 短横线为 CA/1.5 安全通光上限</text>`);
    out.push(`<text x="${W - padR}" y="${H - 10}" text-anchor="end" font-size="10" fill="#526975">z (mm)</text>`);
    out.push("</svg>");
    return out.join("");
  }

  // ---- Zernike Wavefront Decomposition (Noll Z1..Z11 + Z22) ----
  const ZERNIKE_META = [
    [1,  "Z1",  "平移"],
    [2,  "Z2",  "X倾斜"],
    [3,  "Z3",  "Y倾斜"],
    [4,  "Z4",  "离焦"],
    [5,  "Z5",  "45°像散"],
    [6,  "Z6",  "0°像散"],
    [7,  "Z7",  "Y彗差"],
    [8,  "Z8",  "X彗差"],
    [9,  "Z9",  "Y三叶草"],
    [10, "Z10", "X三叶草"],
    [11, "Z11", "初级球差"],
    [22, "Z22", "二级球差"],
  ];

  function evalZernikeRow(px, py) {
    const r2 = px * px + py * py, r = Math.sqrt(Math.max(0, r2)), th = Math.atan2(py, px);
    const r3 = r2 * r, r4 = r2 * r2, r6 = r4 * r2;
    return [
      1.0,
      2 * px,
      2 * py,
      Math.sqrt(3) * (2 * r2 - 1),
      Math.sqrt(6) * r2 * Math.sin(2 * th),
      Math.sqrt(6) * r2 * Math.cos(2 * th),
      Math.sqrt(8) * (3 * r3 - 2 * r) * Math.sin(th),
      Math.sqrt(8) * (3 * r3 - 2 * r) * Math.cos(th),
      Math.sqrt(8) * r3 * Math.sin(3 * th),
      Math.sqrt(8) * r3 * Math.cos(3 * th),
      Math.sqrt(5) * (6 * r4 - 6 * r2 + 1),
      Math.sqrt(7) * (20 * r6 - 30 * r4 + 12 * r2 - 1),
    ];
  }

  function solveLinear(A, b) {
    const n = b.length;
    const M = A.map((row, i) => row.slice().concat([b[i]]));
    for (let i = 0; i < n; i++) {
      let piv = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
      if (piv !== i) { const tmp = M[i]; M[i] = M[piv]; M[piv] = tmp; }
      const d = M[i][i] || 1e-12;
      for (let c = i; c <= n; c++) M[i][c] /= d;
      for (let r = 0; r < n; r++) {
        if (r === i) continue;
        const f = M[r][i];
        for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c];
      }
    }
    return M.map(row => row[n]);
  }

  function fitZernike(fieldObj) {
    const used = (fieldObj.hits || []).filter(h => !h.clipped);
    const pts = used.length >= 16 ? used : (fieldObj.hits || []);
    const m = ZERNIKE_META.length;
    const AtA = Array.from({ length: m }, () => new Array(m).fill(0));
    const Atb = new Array(m).fill(0);
    for (const h of pts) {
      const row = evalZernikeRow(h.px, h.py);
      for (let i = 0; i < m; i++) {
        Atb[i] += row[i] * h.opdWaves;
        for (let j = i; j < m; j++) AtA[i][j] += row[i] * row[j];
      }
    }
    for (let i = 0; i < m; i++) {
      AtA[i][i] += 1e-10;
      for (let j = 0; j < i; j++) AtA[i][j] = AtA[j][i];
    }
    const c = solveLinear(AtA, Atb);
    const terms = ZERNIKE_META.map(([noll, tag, zh], idx) => ({ noll, tag, zh, val: c[idx] })).filter(t => t.noll >= 4);
    const varTot = terms.reduce((s, t) => s + t.val * t.val, 0);
    const ranked = terms.slice().sort((a, b) => Math.abs(b.val) - Math.abs(a.val));
    const top = ranked[0] || { tag: "Z4", zh: "离焦", val: 0 };
    return {
      fieldDeg: fieldObj.fieldDeg,
      terms,
      dominant: { ...top, sharePct: varTot > 1e-12 ? (top.val * top.val / varTot) * 100 : 0 },
      rmsWaves: Math.sqrt(varTot),
    };
  }

  function renderZernikeSVG(analysis) {
    const z0 = fitZernike(analysis.fields[0]);
    const ze = analysis.fields.length > 1 ? fitZernike(analysis.fields[analysis.fields.length - 1]) : null;
    const W = 760, H = 200, padL = 48, padR = 20, padT = 30, padB = 38;
    const allVals = z0.terms.map(t => Math.abs(t.val)).concat(ze ? ze.terms.map(t => Math.abs(t.val)) : []);
    const yMax = Math.max(0.01, ...allVals) * 1.25;
    const midY = padT + (H - padT - padB) * 0.5;
    const scaleY = ((H - padT - padB) * 0.46) / yMax;
    const n = z0.terms.length;
    const stepX = (W - padL - padR) / n;

    const out = [`<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Zernike 像差拆解">`];
    out.push(`<rect width="${W}" height="${H}" fill="#fff" stroke="#cfd6df"/>`);
    out.push(`<line x1="${padL}" y1="${midY.toFixed(1)}" x2="${W - padR}" y2="${midY.toFixed(1)}" stroke="#9ab0bc"/>`);
    out.push(`<text x="${padL - 5}" y="${padT + 8}" text-anchor="end" font-size="9.5" fill="#607784">+${yMax.toFixed(3)}</text>`);
    out.push(`<text x="${padL - 5}" y="${(midY + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#607784">0</text>`);
    out.push(`<text x="${padL - 5}" y="${H - padB}" text-anchor="end" font-size="9.5" fill="#607784">-${yMax.toFixed(3)}</text>`);
    z0.terms.forEach((t, i) => {
      const cx = padL + stepX * (i + 0.5);
      const drawBar = (val, dx, col) => {
        const bh = Math.abs(val) * scaleY;
        const y = val >= 0 ? midY - bh : midY;
        out.push(`<rect x="${(cx + dx).toFixed(1)}" y="${y.toFixed(1)}" width="14" height="${Math.max(1, bh).toFixed(1)}" rx="2" fill="${col}" fill-opacity="0.86"/>`);
      };
      drawBar(t.val, ze ? -15 : -7, "#08766d");
      if (ze) drawBar(ze.terms[i].val, 1, "#d97706");
      out.push(`<text x="${cx.toFixed(1)}" y="${H - 20}" text-anchor="middle" font-size="10" font-weight="600" fill="#1e3f50">${t.tag}</text>`);
      out.push(`<text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="8.8" fill="#5e7682">${t.zh}</text>`);
    });
    out.push(`<text x="${padL}" y="17" font-size="10.5" fill="#234555">Noll Zernike 波前拆解 (waves λ) · 主项 ${z0.dominant.tag} ${z0.dominant.zh} (${z0.dominant.val >= 0 ? "+" : ""}${z0.dominant.val.toFixed(3)}λ) · 绿=轴上 / 橙=边缘视场</text>`);
    out.push("</svg>");
    return out.join("");
  }

  // ---- Zemax-style TDE Tolerance Engine (delegated to editor/tolerance.js) ----
  const _tolDeps = { resolvePart, analyze, variableGaps, optimizationMerit,
    firstField: d => withCustomGlasses(d.customGlasses, () => _analyze(d, true)) };
  function evalWithComp(trial, compensate = true) { return TolMod.evalWithComp(trial, compensate, _tolDeps); }
  function defaultTDE(design, grade = "standard") { return TolMod.defaultTDE(design, grade, _tolDeps); }
  function runSensitivity(design, gradeOrTde = "standard", opts = {}) { return TolMod.runSensitivity(design, gradeOrTde, opts, _tolDeps); }
  function runInverseSensitivity(design, gradeOrTde = "standard", maxDeltaOpd = 0.025, opts = {}) { return TolMod.runInverseSensitivity(design, gradeOrTde, maxDeltaOpd, opts, _tolDeps); }
  function runMonteCarlo(design, gradeOrTde = "standard", nTrials = 40, seed = 42, opts = {}) { return TolMod.runMonteCarlo(design, gradeOrTde, nTrials, seed, opts, _tolDeps); }
  function optimizeDesensitized(design) { return TolMod.optimizeDesensitized(design, _tolDeps); }
  const { renderMonteCarloHistSVG, toleranceCsv, renderSensitivitySVG } = TolMod;

  return {
    GLASS, COATINGS, CATALOG, PRESETS, SOURCES,
    refractiveIndex, listGlasses, parseAgf, surfaceReflectance, computeTransmission, withCustomGlasses,
    surfaceSag, expandSurfaces, paraxialEfl, paraxialBfl, paraxialEntrancePupil, resolveAperture, resolveWavelengths, resolveFields,
    computeVignetting, expandComponentToSurfaces, setStopSurface,
    traceGaussian, traceRay3D, fieldDir, pupilReference, wavefrontMm,
    ATOM_SPECIES, calcRb87Trap, calcDipoleTrap, analyze, computePSF, variableGaps, scanGap, focusScan, bestFocus, optimizationMerit, optimize, optimizeDesensitized, synthesizeTweezer4f,
    fitZernike, defaultTDE, runSensitivity, runInverseSensitivity, runMonteCarlo, toleranceCsv,
    analyzeGhosts, buildSlmAodCalibration, slmAodCalibrationCsv,
    snapshotDesign, toZmx, fromZmx, toEditorDSL, toDrawing, fromSchematicDSL, checkReportDesign, reportGrid, arrayReportToSites, designSummaryMetrics, toAlignmentBOM,
    layoutRays, comparisonInk, renderLayoutSVG, renderSpotSVG, renderBeamSVG, renderZernikeSVG, renderSensitivitySVG, renderMonteCarloHistSVG,
  };
})();
if (typeof module !== "undefined") module.exports = OpticsDesign;
