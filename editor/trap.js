/* Scalar dipole trap estimates. Reference values and linewidths are shared with optics_trap.py. */
"use strict";
const OpticsTrap = (() => {
  const catalog = typeof module !== "undefined" ? require("./catalog.js") : OpticsCatalog;
  const ATOM_SPECIES = Object.fromEntries(Object.entries(catalog.ATOM_SPECIES).map(([name, data]) => [
    name, { label: data.label, massKg: data.massU * 1.66053906660e-27, reference: data.reference,
      transitions: data.linesNmHzWeight.map(([nm,hz,weight]) => [nm, 2*Math.PI*hz, weight]) }
  ]));

  function calcRb87Trap(waveNm, powerMw, waistUm, strehl = 1.0, peakIMwUm2 = null) {
    if (Math.abs(waveNm - 780.24) < 2 || Math.abs(waveNm - 794.98) < 2)
      return { valid: false, note: "波长接近 Rb-87 共振线（用于荧光成像/冷却，非红失谐偶极阱）" };
    if (!(waistUm > 0)) throw Error("束腰须为正数");
    const trap = calcDipoleTrap("Rb87", waveNm, powerMw, waistUm, waistUm, strehl, peakIMwUm2);
    if (!trap.valid) return trap;
    const redDetuned = waveNm > 796 && trap.isRedDetuned;
    return { ...trap, valid: redDetuned, redDetuned, alphaAU: trap.alphaAu, waistUm, zRayleighUm: trap.zRUm };
  }

  function calcDipoleTrap(species, waveNm, powerMw, waistXUm, waistYUm = null, strehl = 1.0, peakIMwUm2 = null) {
    if (!Object.hasOwn(ATOM_SPECIES, species)) throw Error("未知原子种类 " + species);
    const spKey = species;
    const sp = ATOM_SPECIES[spKey];
    const wxUm = Number(waistXUm);
    const wyUm = Number(waistYUm ?? waistXUm);
    if (!Number.isFinite(wxUm) || wxUm <= 0 || !Number.isFinite(wyUm) || wyUm <= 0 || !Number.isFinite(Number(powerMw)) || Number(powerMw) <= 0) {
      return { valid: false, species: spKey, label: sp.label, note: "光功率或束腰无效" };
    }
    const c = 299792458.0, hbar = 1.054571817e-34, kB = 1.380649e-23, eps0 = 8.8541878128e-12;
    const a0 = 5.29177210903e-11, eQ = 1.602176634e-19, Eh = 4.3597447222071e-18;
    const auAlpha = (eQ * eQ * a0 * a0) / Eh;
    const lamM = Number(waveNm) * 1e-9;
    if (!Number.isFinite(lamM) || lamM <= 0 || !Number.isFinite(Number(strehl)))
      return { valid: false, species: spKey, label: sp.label, note: "波长或 Strehl 无效" };
    const w = 2 * Math.PI * c / lamM;
    const wRef = 2 * Math.PI * c / (sp.reference.waveNm * 1e-9);
    let alphaAu = sp.reference.alphaAu;
    for (const [lamINm, gamI, gW] of sp.transitions) {
      const wI = 2 * Math.PI * c / (lamINm * 1e-9);
      if (Math.abs(w - wI) / wI < 2e-4) {
        return { valid: false, species: spKey, label: sp.label, note: `波长 ${waveNm} nm 接近 ${sp.label} 共振线 ${lamINm} nm` };
      }
      const scale = Math.PI * eps0 * c**3 * gW * gamI / (auAlpha * wI**3);
      const disp = 1/(wI-w) + 1/(wI+w);
      const anchor = 1/(wI-wRef) + 1/(wI+wRef);
      alphaAu += scale * (disp - anchor);
    }
    const alphaSI = alphaAu * auAlpha;
    const coeffTotal = alphaSI / (2 * eps0 * c);
    const wxM = wxUm * 1e-6, wyM = wyUm * 1e-6;
    if (peakIMwUm2 !== null && !(Number.isFinite(peakIMwUm2) && peakIMwUm2 > 0))
      throw Error("PSF 峰值光强必须为有限正数");
    const I0 = peakIMwUm2 !== null ? peakIMwUm2 * 1e9 : 2 * Number(powerMw) * 1e-3 / (Math.PI * wxM * wyM) * Math.max(0, Math.min(1, Number(strehl)));
    const uJ = coeffTotal * I0;
    const isRed = uJ > 0;
    const uMk = (uJ / kB) * 1e3;
    const uMhz = (uJ / (2 * Math.PI * hbar)) * 1e-6;
    const mAtom = sp.massKg;
    const zRx = Math.PI * wxM * wxM / lamM, zRy = Math.PI * wyM * wyM / lamM;
    const zReff = Math.sqrt(zRx * zRy);
    let fxKhz = 0, fyKhz = 0, frKhz = 0, fzKhz = 0;
    if (isRed) {
      fxKhz = Math.sqrt(4 * uJ / (mAtom * wxM * wxM)) / (2 * Math.PI) * 1e-3;
      fyKhz = Math.sqrt(4 * uJ / (mAtom * wyM * wyM)) / (2 * Math.PI) * 1e-3;
      frKhz = Math.sqrt(fxKhz * fyKhz);
      fzKhz = Math.sqrt(2 * uJ / (mAtom * zReff * zReff)) / (2 * Math.PI) * 1e-3;
    }
    const gammaSc = I0 * w**3 * alphaSI**2 / (6 * Math.PI * hbar * eps0**2 * c**4);
    const kWave = 2 * Math.PI / lamM;
    const eRec = ((hbar * kWave) ** 2) / (2 * mAtom);
    const tRecoilUk = (2 * eRec / kB) * 1e6;
    const heatingUkS = (tRecoilUk / 3) * gammaSc;
    const etaR = frKhz > 0 ? kWave * Math.sqrt(hbar / (2 * mAtom * (2 * Math.PI * frKhz * 1e3))) : 0;
    const etaZ = fzKhz > 0 ? kWave * Math.sqrt(hbar / (2 * mAtom * (2 * Math.PI * fzKhz * 1e3))) : 0;
    return {
      valid: true,
      species: spKey,
      label: sp.label,
      isRedDetuned: isRed,
      alphaAu,
      alphaReference: { ...sp.reference },
      alphaModel: "reference_plus_two_line_dispersion",
      scatteringModel: "scalar_elastic_rayleigh",
      waistXUm: wxUm,
      waistYUm: wyUm,
      peakIMwUm2: I0 * 1e-9,
      uMk,
      uMhz,
      fxKhz,
      fyKhz,
      frKhz,
      fzKhz,
      gammaSc,
      tRecoilUk,
      heatingUkS,
      etaR,
      etaZ,
      zRUm: zReff * 1e6,
      note: isRed ? `${sp.label} 红失谐光镊（束缚态）` : `${sp.label} 蓝失谐光势（排斥势/暗阱）`,
    };
  }

  return { ATOM_SPECIES, calcRb87Trap, calcDipoleTrap };
})();
if (typeof module !== "undefined") module.exports = OpticsTrap;
