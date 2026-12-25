/* Pure-vector multi-panel publication figure composer (Nature / Science / PRL / Optica).
 * Combines a schematic SVG with quantitative simulation sub-panels (Ray Layout, Spot,
 * Wavefront/PSF, MTF, Beam Profile) and an optional metrics footer banner into a single
 * print-grade SVG matching the requested physical column width in millimetres.
 */
"use strict";
const FigureComposer = (() => {
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
  }[c]));

  const PANEL_META = {
    layout:    { labelZh: "光线追迹",     labelEn: "Ray layout" },
    spot:      { labelZh: "点列图",       labelEn: "Spot diagram" },
    wavefront: { labelZh: "波前与 2D PSF", labelEn: "Wavefront & PSF" },
    mtf:       { labelZh: "衍射 MTF",     labelEn: "Diffraction MTF" },
    beam:      { labelZh: "高斯束宽",     labelEn: "Beam envelope" },
  };

  function parseSvgBox(svgStr) {
    const raw = String(svgStr || "").trim();
    const openMatch = raw.match(/<svg\b([^>]*)>/i);
    if (!openMatch) return null;
    const attrs = openMatch[1];
    const vbMatch = attrs.match(/viewBox\s*=\s*["']\s*([^"']+)\s*["']/i);
    let vx = 0, vy = 0, vw = 0, vh = 0;
    if (vbMatch) {
      const nums = vbMatch[1].trim().split(/[\s,]+/).map(Number);
      if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
        [vx, vy, vw, vh] = nums;
      }
    }
    if (!(vw > 0 && vh > 0)) {
      const wM = attrs.match(/\bwidth\s*=\s*["']\s*([0-9.]+)/i);
      const hM = attrs.match(/\bheight\s*=\s*["']\s*([0-9.]+)/i);
      vw = wM ? Number(wM[1]) : 600;
      vh = hM ? Number(hM[1]) : 300;
    }
    const innerStart = openMatch.index + openMatch[0].length;
    const innerEnd = raw.lastIndexOf("</svg>");
    if (innerEnd < innerStart) return null;
    return { vx, vy, vw, vh, inner: raw.slice(innerStart, innerEnd) };
  }

  // Namespace every SVG id/url/href inside an embedded sub-panel so defs/clips never collide.
  function scopeSvgIds(inner, prefix) {
    const ids = new Set();
    const idRe = /\bid\s*=\s*["']([^"']+)["']/g;
    let m;
    while ((m = idRe.exec(inner))) ids.add(m[1]);
    if (!ids.size) return inner;
    let out = inner.replace(/\bid\s*=\s*["']([^"']+)["']/g, (_, id) => `id="${prefix}${id}"`);
    for (const id of ids) {
      const safe = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out
        .replace(new RegExp(`url\\(\\s*#${safe}\\s*\\)`, "g"), `url(#${prefix}${id})`)
        .replace(new RegExp(`(href\\s*=\\s*["'])#${safe}(["'])`, "g"), `$1#${prefix}${id}$2`);
    }
    return out;
  }

  function renderEmbeddedPanel(box, x, y, w, h, prefix, tag, caption) {
    const padTop = tag ? 17 : 0;
    const pad = 4;
    const innerX = x + pad, innerY = y + padTop + 2;
    const innerW = Math.max(10, w - 2 * pad), innerH = Math.max(10, h - padTop - pad - 2);
    const scale = Math.min(innerW / box.vw, innerH / box.vh);
    const drawW = box.vw * scale, drawH = box.vh * scale;
    const ox = innerX + (innerW - drawW) / 2;
    const oy = innerY + (innerH - drawH) / 2;
    const scoped = scopeSvgIds(box.inner, prefix);
    const parts = [
      `<g class="fc-panel" data-panel="${esc(prefix)}">`,
      `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" fill="#ffffff" stroke="#d5dde8" stroke-width="0.9" rx="2"/>`,
    ];
    if (tag) {
      parts.push(
        `<text x="${(x + 7).toFixed(2)}" y="${(y + 13).toFixed(2)}" font-family="Helvetica,Arial,'PingFang SC','Microsoft YaHei',sans-serif" font-size="11.5" font-weight="700" fill="#102542">${esc(tag)}</text>`,
      );
      if (caption) {
        parts.push(
          `<text x="${(x + 28).toFixed(2)}" y="${(y + 13).toFixed(2)}" font-family="Helvetica,Arial,'PingFang SC','Microsoft YaHei',sans-serif" font-size="9.5" font-weight="500" fill="#465c78">${esc(caption)}</text>`,
        );
      }
    }
    parts.push(
      `<svg x="${ox.toFixed(2)}" y="${oy.toFixed(2)}" width="${drawW.toFixed(2)}" height="${drawH.toFixed(2)}" viewBox="${box.vx} ${box.vy} ${box.vw} ${box.vh}" preserveAspectRatio="xMidYMid meet">${scoped}</svg>`,
      "</g>",
    );
    return parts.join("");
  }

  /**
   * Compose a publication figure SVG at exact physical widthMm.
   * @param {object} cfg
   * @param {string} cfg.mainSvg - Primary schematic SVG from Optics.render()
   * @param {number} cfg.mainWidth - Physical width of mainSvg (mm)
   * @param {number} cfg.mainHeight - Physical height of mainSvg (mm)
   * @param {Array<{id:string,title:string,svg:string}>} [cfg.panels]
   * @param {"single"|"stack"|"side"} [cfg.layout]
   * @param {number} [cfg.widthMm]
   * @param {string[]} [cfg.metrics] - Optional quantitative footer tokens
   * @param {string} [cfg.mainTitle]
   */
  function compose(cfg) {
    const mainBox = parseSvgBox(cfg.mainSvg);
    if (!mainBox) throw Error("主光路 SVG 解析失败");
    const widthMm = Number(cfg.widthMm || cfg.mainWidth || 180);
    const panels = (cfg.panels || [])
      .map(p => ({ ...p, box: parseSvgBox(p.svg) }))
      .filter(p => p.box);
    const metrics = (cfg.metrics || []).filter(Boolean);
    const layout = panels.length ? (cfg.layout === "side" ? "side" : "stack") : "single";

    // When no extra panels and no metrics banner are requested, return original SVG untouched.
    if (!panels.length && !metrics.length) {
      return {
        svg: cfg.mainSvg,
        width: widthMm,
        height: widthMm * (mainBox.vh / mainBox.vw),
        panelCount: 1,
        composed: false,
      };
    }

    // Use a crisp 720-unit coordinate width for single-column or 1080-unit for wider layouts.
    const W = widthMm >= 140 ? 1080 : 760;
    const pad = 10, gap = 10;
    const footerH = metrics.length ? 26 : 0;
    const body = [];
    let H = 0;

    const tagOf = idx => `(${String.fromCharCode(97 + idx)})`;

    if (layout === "single") {
      const innerW = W - 2 * pad;
      const mainH = Math.max(90, innerW * (mainBox.vh / mainBox.vw));
      const scoped = scopeSvgIds(mainBox.inner, "fc_m_");
      body.push(`<svg x="${pad}" y="${pad}" width="${innerW.toFixed(2)}" height="${mainH.toFixed(2)}" viewBox="${mainBox.vx} ${mainBox.vy} ${mainBox.vw} ${mainBox.vh}" preserveAspectRatio="xMidYMid meet">${scoped}</svg>`);
      H = pad + mainH + (footerH ? gap + footerH : 0) + pad;
    } else if (layout === "stack") {
      const innerW = W - 2 * pad;
      const mainAspect = mainBox.vh / mainBox.vw;
      const mainH = Math.min(innerW * 0.62, Math.max(170, innerW * mainAspect + 22));
      body.push(renderEmbeddedPanel(mainBox, pad, pad, innerW, mainH, "fc_p0_", tagOf(0), cfg.mainTitle || "Optical schematic"));

      const cols = panels.length <= 3 ? panels.length : 2;
      const rows = Math.ceil(panels.length / cols);
      const cellW = (innerW - gap * (cols - 1)) / cols;
      let curY = pad + mainH + gap;
      for (let r = 0; r < rows; r++) {
        const rowItems = panels.slice(r * cols, (r + 1) * cols);
        const targetH = Math.min(
          310,
          Math.max(
            185,
            ...rowItems.map(p => Math.min(280, cellW * (p.box.vh / p.box.vw) + 24)),
          ),
        );
        const effCellW = (innerW - gap * (rowItems.length - 1)) / rowItems.length;
        rowItems.forEach((p, c) => {
          const idx = r * cols + c + 1;
          const cx = pad + c * (effCellW + gap);
          body.push(renderEmbeddedPanel(p.box, cx, curY, effCellW, targetH, `fc_p${idx}_`, tagOf(idx), p.title));
        });
        curY += targetH + gap;
      }
      H = curY + (footerH ? footerH : -gap) + pad;
    } else {
      // Side-by-side: schematic left (~58%), simulation stack right (~42%)
      const innerW = W - 2 * pad;
      const leftW = Math.round(innerW * 0.57);
      const rightW = innerW - leftW - gap;
      const rightItemH = panels.length === 1
        ? Math.min(340, Math.max(210, rightW * (panels[0].box.vh / panels[0].box.vw) + 24))
        : Math.min(220, Math.max(150, rightW * 0.56));
      const rightTotalH = panels.length * rightItemH + (panels.length - 1) * gap;
      const mainH = Math.max(rightTotalH, Math.min(480, leftW * (mainBox.vh / mainBox.vw) + 24));

      body.push(renderEmbeddedPanel(mainBox, pad, pad, leftW, mainH, "fc_p0_", tagOf(0), cfg.mainTitle || "Optical schematic"));
      const itemH = (mainH - gap * (panels.length - 1)) / panels.length;
      panels.forEach((p, i) => {
        const cy = pad + i * (itemH + gap);
        body.push(renderEmbeddedPanel(p.box, pad + leftW + gap, cy, rightW, itemH, `fc_p${i + 1}_`, tagOf(i + 1), p.title));
      });
      H = pad + mainH + (footerH ? gap + footerH : 0) + pad;
    }

    if (metrics.length) {
      const fy = H - pad - footerH;
      const barW = W - 2 * pad;
      const joined = metrics.join("   ·   ");
      body.push(
        `<g class="fc-metrics">`,
        `<rect x="${pad}" y="${fy.toFixed(2)}" width="${barW.toFixed(2)}" height="${footerH}" fill="#f4f7fb" stroke="#cbd6e4" stroke-width="0.8" rx="2"/>`,
        `<text x="${(pad + 10).toFixed(2)}" y="${(fy + 16.5).toFixed(2)}" font-family="Helvetica,Arial,'PingFang SC','Microsoft YaHei',sans-serif" font-size="10.2" font-weight="500" fill="#183153">${esc(joined)}</text>`,
        `</g>`,
      );
    }

    const heightMm = widthMm * (H / W);
    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm.toFixed(2)}mm" height="${heightMm.toFixed(2)}mm" viewBox="0 0 ${W} ${H.toFixed(2)}" role="img" aria-label="多面板论文光路图">`,
      `<rect width="${W}" height="${H.toFixed(2)}" fill="#ffffff"/>`,
      ...body,
      `</svg>`,
    ].join("");
    return { svg, width: widthMm, height: heightMm, panelCount: 1 + panels.length, composed: true };
  }

  /**
   * Build quantitative simulation sub-panel SVGs from a live design + analysis.
   * Works both in browser globals and Node tests (passing optional deps).
   */
  function buildDesignPanels(design, analysis, keys, deps = {}) {
    const D = deps.OpticsDesign || (typeof OpticsDesign !== "undefined" ? OpticsDesign : null);
    const A = deps.OpticsAnalysis || (typeof OpticsAnalysis !== "undefined" ? OpticsAnalysis : null);
    const AUI = deps.OpticsAnalysisUI || (typeof OpticsAnalysisUI !== "undefined" ? OpticsAnalysisUI : null);
    const lang = deps.lang || (typeof OpticsI18n !== "undefined" ? OpticsI18n.getLang() : "zh");
    if (!D || !design) return [];
    const res = analysis || D.analyze(design);
    const out = [];
    for (const key of (keys || [])) {
      const meta = PANEL_META[key];
      if (!meta) continue;
      const title = lang === "en" ? meta.labelEn : meta.labelZh;
      try {
        if (key === "layout") {
          out.push({ id: key, title, svg: D.renderLayoutSVG(design, res) });
        } else if (key === "spot") {
          out.push({ id: key, title, svg: D.renderSpotSVG(design, res) });
        } else if (key === "beam") {
          out.push({ id: key, title, svg: D.renderBeamSVG(design, res) });
        } else if (key === "wavefront" && A && AUI && typeof A.wavefrontPsf === "function" && typeof AUI.plotWavefrontSuite === "function") {
          const wf = A.wavefrontPsf(res, 0, res.wavelengths?.primaryIndex ?? 0, { wfSize: 31, fftN: 64 });
          if (wf && !wf.error) {
            out.push({ id: key, title, svg: AUI.plotWavefrontSuite(wf, { mode: "suite", basis: "noll", logScale: false }) });
          }
        } else if (key === "mtf" && A && AUI && typeof A.compute === "function" && typeof AUI.plot === "function") {
          const cur = A.compute(res, "mtf", 0, res.wavelengths?.primaryIndex ?? 0);
          if (cur && !cur.error) {
            out.push({ id: key, title, svg: AUI.plot(cur, 560) });
          }
        }
      } catch {
        /* Skip individual panel on numerical failure without blocking remaining panels. */
      }
    }
    return out;
  }

  return { PANEL_META, parseSvgBox, scopeSvgIds, compose, buildDesignPanels };
})();
if (typeof module !== "undefined") module.exports = FigureComposer;
