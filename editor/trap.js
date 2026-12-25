/* Multilevel neutral-atom optical dipole trap physics engine (Rb87, Cs133, Sr88, Yb171).
 * Matches optics_trap.py and runs identically in the browser and Node.js with zero dependencies. */
"use strict";
const OpticsTrap = (() => {
  // Approximate Rb-87 5S1/2 optical dipole trap calculator (Grimm 2000 + Safronova core).
  function calcRb87Trap(waveNm, powerMw, waistUm, strehl = 1.0) {
    const c = 2.99792458e8;
    const hbar = 1.054571817e-34;
    const kB = 1.380649e-23;
    const eps0 = 8.8541878128e-12;
    const mRb = 86.90918 * 1.6605390666e-27;
    const a0 = 5.29177210903e-11;
    const Eh = 4.3597447222071e-18;
    const eQ = 1.602176634e-19;
    const auAlpha = (eQ * eQ * a0 * a0) / Eh;

    const w = (2 * Math.PI * c) / (waveNm * 1e-9);
    const w1 = (2 * Math.PI * c) / 794.979e-9;
    const w2 = (2 * Math.PI * c) / 780.241e-9;
    const G1 = 2 * Math.PI * 5.750e6;
    const G2 = 2 * Math.PI * 6.065e6;

    const redDetuned = waveNm > 796.0;
    const nearRes = Math.abs(waveNm - 780.24) < 2.0 || Math.abs(waveNm - 794.98) < 2.0;
    if (nearRes) {
      return { valid: false, note: "波长接近 Rb-87 共振线（用于荧光成像/冷却，非红失谐偶极阱）" };
    }
    const d1Term = (1.0 * G1 / (w1 ** 3)) * (1 / (w1 - w) + 1 / (w1 + w));
    const d2Term = (2.0 * G2 / (w2 ** 3)) * (1 / (w2 - w) + 1 / (w2 + w));
    const coeffValence = (Math.PI * c * c / 2) * (d1Term + d2Term);
    const coreSI = 9.0 * auAlpha;
    const coeff = coeffValence + coreSI / (2 * eps0 * c);
    const alphaAU = (2 * eps0 * c * coeff) / auAlpha;

    const P = Math.max(0, powerMw) * 1e-3;
    if (!(waistUm > 0)) throw Error("束腰须为正数");
    const w0 = waistUm * 1e-6;
    const zR = (Math.PI * w0 * w0) / (waveNm * 1e-9);
    const I0 = Math.max(0, Math.min(1, strehl)) * (2 * P) / (Math.PI * w0 * w0);
    const UJ = Math.abs(coeff * I0);
    const uMk = (UJ / kB) * 1e3;
    const uMhz = (UJ / (2 * Math.PI * hbar)) * 1e-6;
    const frKhz = Math.sqrt((4 * UJ) / (mRb * w0 * w0)) / (2 * Math.PI) * 1e-3;
    const fzKhz = Math.sqrt((2 * UJ) / (mRb * zR * zR)) / (2 * Math.PI) * 1e-3;
    // Photon scattering rate (s^-1)
    const sc1 = (1.0 * (G1 ** 2) / (w1 ** 3)) * ((w / w1) ** 3) * ((1 / (w1 - w) + 1 / (w1 + w)) ** 2);
    const sc2 = (2.0 * (G2 ** 2) / (w2 ** 3)) * ((w / w2) ** 3) * ((1 / (w2 - w) + 1 / (w2 + w)) ** 2);
    const gammaSc = (Math.PI * c * c * I0 / (2 * hbar)) * (sc1 + sc2);

    return {
      valid: redDetuned,
      redDetuned,
      alphaAU,
      waistUm,
      zRayleighUm: zR * 1e6,
      uMk,
      uMhz,
      frKhz,
      fzKhz,
      gammaSc,
      note: redDetuned ? "红失谐光镊（束缚态）" : "蓝失谐光势（排斥势/暗阱）",
    };
  }

  // Exact multilevel dipole-trap physics matching optics_trap.py for Rb87, Cs133, Sr88 and Yb171.
  const ATOM_SPECIES = {
    Rb87: {
      label: "⁸⁷Rb",
      massKg: 86.9091805 * 1.66053906660e-27,
      transitions: [
        [794.97885, 2 * Math.PI * 5.7500e6, 1.0],
        [780.24121, 2 * Math.PI * 6.0666e6, 2.0],
      ],
      coreAlphaAu: 14.2,
    },
    Cs133: {
      label: "¹³³Cs",
      massKg: 132.9054519 * 1.66053906660e-27,
      transitions: [
        [894.59296, 2 * Math.PI * 4.5612e6, 1.0],
        [852.34728, 2 * Math.PI * 5.2227e6, 2.0],
      ],
      coreAlphaAu: 22.0,
    },
    Sr88: {
      label: "⁸⁸Sr",
      massKg: 87.9056125 * 1.66053906660e-27,
      transitions: [
        [460.8620, 2 * Math.PI * 30.5e6, 3.0],
        [689.4488, 2 * Math.PI * 7.4e3, 3.0],
      ],
      coreAlphaAu: 8.0,
    },
    Yb171: {
      label: "¹⁷¹Yb",
      massKg: 170.9363315 * 1.66053906660e-27,
      transitions: [
        [398.9110, 2 * Math.PI * 29.1e6, 3.0],
        [555.8020, 2 * Math.PI * 182.4e3, 3.0],
      ],
      coreAlphaAu: 11.0,
    },
  };

  function calcDipoleTrap(species, waveNm, powerMw, waistXUm, waistYUm = null, strehl = 1.0) {
    const spKey = ATOM_SPECIES[species] ? species : "Rb87";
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
    const w = 2 * Math.PI * c / lamM;
    let coeffVal = 0, scSum = 0;
    for (const [lamINm, gamI, gW] of sp.transitions) {
      const wI = 2 * Math.PI * c / (lamINm * 1e-9);
      if (Math.abs(w - wI) / wI < 2e-4) {
        return { valid: false, species: spKey, label: sp.label, note: `波长 ${waveNm} nm 接近 ${sp.label} 共振线 ${lamINm} nm` };
      }
      const term = (gW * gamI / (wI ** 3)) * (1 / (wI - w) + 1 / (wI + w));
      coeffVal += (Math.PI * c * c / 2) * term;
      scSum += gW * ((gamI ** 2) / (wI ** 3)) * ((w / wI) ** 3) * ((1 / (wI - w) + 1 / (wI + w)) ** 2);
    }
    const coeffTotal = coeffVal + (sp.coreAlphaAu * auAlpha) / (2 * eps0 * c);
    const alphaAu = (2 * eps0 * c * coeffTotal) / auAlpha;
    const wxM = wxUm * 1e-6, wyM = wyUm * 1e-6;
    const I0 = 2 * Number(powerMw) * 1e-3 / (Math.PI * wxM * wyM) * Math.max(0, Math.min(1, Number(strehl)));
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
    const gammaSc = (Math.PI * c * c * I0 / (2 * hbar)) * scSum;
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
