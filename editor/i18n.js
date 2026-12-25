/* Lightweight zero-dependency ZH/EN i18n & journal style presets for the offline workbench. */
"use strict";
const OpticsI18n = (() => {
  const JOURNAL_PRESETS = {
    "nature-1col":  { labelZh: "Nature / Science 单栏 (89 mm)", labelEn: "Nature / Science 1-col (89 mm)", width: 89, dpi: 600, labels: true, arrows: true },
    "nature-2col":  { labelZh: "Nature / Science 双栏 (183 mm)", labelEn: "Nature / Science 2-col (183 mm)", width: 183, dpi: 600, labels: true, arrows: true },
    "prl-1col":     { labelZh: "PRL / PRA 单栏 (86 mm)", labelEn: "PRL / PRA 1-col (86 mm)", width: 86, dpi: 600, labels: true, arrows: true },
    "prl-2col":     { labelZh: "PRL / PRA 双栏 (178 mm)", labelEn: "PRL / PRA 2-col (178 mm)", width: 178, dpi: 600, labels: true, arrows: true },
    "optica-1col":  { labelZh: "Optica / OE 单栏 (84 mm)", labelEn: "Optica / OE 1-col (84 mm)", width: 84, dpi: 600, labels: true, arrows: true },
    "optica-2col":  { labelZh: "Optica / OE 双栏 (173 mm)", labelEn: "Optica / OE 2-col (173 mm)", width: 173, dpi: 600, labels: true, arrows: true },
    "general-2col": { labelZh: "通用双栏 (180 mm)", labelEn: "General 2-col (180 mm)", width: 180, dpi: 600, labels: true, arrows: true },
  };

  // Element selector -> [zh, en] text map (default DOM is always ZH for zero regression).
  const DICT = [
    ["header h1", "光路工作台", "Optics Workbench"],
    ["header > .row > span", "冷原子设计 · 论文出图", "Cold-Atom Optics · Publication Figures"],
    ["#tabDesign", "① 光路设计", "1. Optical Design"],
    ["#tabDraw", "② 论文出图", "2. Publication Figure"],
    ["#save", "保存光路", "Save JSON"],
    ["#pdf", "打印 / PDF", "Print / PDF"],
    ["#png", "导出 PNG", "Export PNG"],
    ["#dExportZmx", "导出 .zmx", "Export .zmx"],
    ["#dExportBom", "装调 BOM", "Alignment BOM"],
    ["#dExportJson", "保存设计", "Save Design"],
    ["#dSendToDraw", "生成论文图 →", "To Schematic →"],
    ['#dGroups [data-group="setup"]', "设置", "Setup"],
    ['#dGroups [data-group="analysis"]', "分析", "Analyze"],
    ['#dGroups [data-group="optimize"]', "优化", "Optimize"],
    ['#dGroups [data-group="tolerance"]', "公差", "Tolerance"],
    ['#dResults [data-view="summary"]', "性能", "Summary"],
    ['#dResults [data-view="spot"]', "点列图", "Spot"],
    ['#dResults [data-view="beam"]', "束宽", "Beam"],
    ['#dResults [data-view="zernike"]', "波前", "Wavefront"],
    ['#dResults [data-view="curves"]', "像质曲线", "MTF / Curves"],
    ['#dResults [data-view="tol"]', "公差", "Tolerance"],
    ['#dResults [data-view="scan"]', "扫描", "Scan"],
    ['#dResults [data-view="report"]', "位点", "Array Sites"],
    ["#dToggleSurf", "逐面 LDE", "Surface LDE"],
    ["#dImportZmx", "导入处方或报告", "Import ZMX / Report"],
    ["#dCheckPsf", "标量衍射复核", "Scalar FFT PSF"],
    ["#dRunTol", "运行灵敏度 + 蒙特卡洛", "Run Sensitivity + MC"],
    ["#dExportCalib", "导出 SLM/AOD 标定表", "Export SLM/AOD Calib"],
    ["#dBridgeArray", "实时 Optiland 矢量计算", "Run Optiland Vectorial"],
    ["#dBridgeOpt", "本机 TRF 预览", "Preview Local TRF"],
    ["#dMerit", "评价函数", "Merit Function"],
    ["#dThroughFocus", "焦面扫描", "Through-Focus"],
    ["#dOptFocus", "自动对焦优化", "Auto-Focus"],
    ["#dOpt4f", "4f 远心优化", "4f Telecentric"],
    ["#dOptDesens", "降低装调敏感度", "Desensitize"],
    ["#dSaveBase", "设为基准", "Set Baseline"],
    ["#dUndo", "撤销", "Undo"],
    ["#dRedo", "重做", "Redo"],
    ["#oblique", "斜视", "Oblique"],
    ["#top", "俯视", "Top View"],
    ["#mixOpen > span:first-child", "组合冷原子光路", "Compose Cold-Atom Modules"],
    ["#open", "打开文件", "Open File"],
    ["#reset", "恢复模板", "Reset Preset"],
    ["#drawMode aside > h2", "绘图浏览器　Schematic Explorer", "Schematic Explorer"],
    ["#drawExplorerToggle", "绘图浏览器", "Explorer"],
    [".draw-canvas-head h2", "矢量光路画布　Vector Canvas", "Vector Canvas"],
    ["#drawStatus strong", "矢量绘图模式", "Schematic Mode"],
    ["#importSites", "导入矩阵 (CSV/JSON)", "Import Matrix (CSV/JSON)"],
    ["#drawSyncDesign", "同步最新设计", "Sync Latest Design"],
    ["#drawEditInDesign", "← 回到设计台修改", "← Edit in Design"],
    ["#drawToDesign", "→ 送入设计台校核", "→ Send to Design"],
    ["#compPresetFig1", "一键 Figure 1 (光路+点列+波前)", "Quick Figure 1 (Schematic+Spot+WF)"],
    ["#compClear", "重置单图", "Single Panel"],
    ["#dLoadArray", "载入 5×5 示例", "Load 5×5 Demo"],
    ["#dReportFocus", "比较三色焦面", "Compare 3-λ Focus"],
    ["#dScan", "扫描间距", "Scan Gap"],
    ["#dOnly", "只优化选中行", "Vary Selected Only"],
    ["#dLock", "全部锁定", "Lock All"],
    ["#dAddComp", "添加元件", "Add Component"],
    ["#dSurfAdd", "插入表面", "Insert Surface"],
    ["#dSurfExpand", "展开为表面", "Expand to Surfaces"],
    ["#dSynthBtn", "自动综合 4f 中继", "Auto-Synthesize 4f"],
    ["#dStatus strong", "顺序模式", "Sequential Mode"],
    ["#langToggle", "EN", "中文"],
  ];

  let current = "zh";

  function applyLang(lang, doc) {
    const target = lang === "en" ? "en" : "zh";
    current = target;
    const root = doc || (typeof document !== "undefined" ? document : null);
    if (!root) return current;
    root.documentElement.lang = target === "en" ? "en" : "zh-CN";
    const idx = target === "en" ? 2 : 1;
    for (const [sel, zh, en] of DICT) {
      const el = root.querySelector(sel);
      if (el) el.textContent = idx === 2 ? en : zh;
    }
    const jp = root.getElementById("journalPreset");
    if (jp) {
      for (const opt of jp.options) {
        const spec = JOURNAL_PRESETS[opt.value];
        if (spec) opt.textContent = target === "en" ? spec.labelEn : spec.labelZh;
      }
    }
    try { localStorage.setItem("optics_lang", target); } catch {}
    return current;
  }

  function init() {
    if (typeof document === "undefined") return;
    const btn = document.getElementById("langToggle");
    if (btn) btn.onclick = () => applyLang(current === "zh" ? "en" : "zh");
    let saved = "";
    try {
      const q = new URLSearchParams(location.search).get("lang");
      if (q === "en" || q === "zh") saved = q;
      else saved = localStorage.getItem("optics_lang") || "";
    } catch {}
    if (!saved && typeof navigator !== "undefined" && navigator.language && !/^zh\b/i.test(navigator.language)) {
      if (typeof location !== "undefined" && /^https?:$/.test(location.protocol)
          && !["127.0.0.1", "localhost"].includes(location.hostname)) {
        saved = "en";
      }
    }
    if (saved === "en") applyLang("en");
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }

  return {
    JOURNAL_PRESETS,
    DICT,
    getLang: () => current,
    setLang: (lang, doc) => applyLang(lang, doc),
    toggle: (doc) => applyLang(current === "zh" ? "en" : "zh", doc),
  };
})();
if (typeof module !== "undefined") module.exports = OpticsI18n;
