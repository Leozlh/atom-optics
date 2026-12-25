# AtomOptics · 光路绘图与中性原子光学设计工作台

> [🚀 在线体验 Live Demo](https://leozlh.github.io/atom-optics/?lang=zh&mode=design) · [English README](README.md) · [数值验证说明](docs/VERIFICATION.md) · [贡献指南](CONTRIBUTING.md)

<p align="center">
  <img src="https://leozlh.github.io/atom-optics/assets/workbench-hero.png" alt="AtomOptics 光学设计工作台" width="900" />
</p>

面向中性原子量子计算与冷原子/AMO 物理实验的**零依赖浏览器光学设计工作台**（支持可选本机 Python/Optiland 矢量衍射桥接）与**论文级矢量光路绘图工具链**。

- **零安装直接开箱**：直接用浏览器打开 [editor/index.html](editor/index.html)，或运行 `make bundle` 生成单文件 `build/光路绘图.html`（内置 `EN / 中文` 一键切换）。
- **MIT 开源高 NA 物镜示例**：内置一套完全从零合成的 MIT 开源 4 片全玻璃高 NA 物镜处方 [examples/open_objective_na047.optics.json](examples/open_objective_na047.optics.json)（`N-BAF10 / N-SF11 / CAF2` + 4 mm 石英真空窗，780/795/813 nm 三色 300×300 µm 5×5 光镊阵列演示）。

## 核心能力

1. **Zemax 风格顺序光路设计与像质分析（浏览器离线）**
   - 逐面 Lens Data Editor（`STANDARD` / `EVENASPH` 圆锥与 `A4–A12` 非球面、任意面内部光阑 `STO` 与逆向入瞳瞄准、多波长 `PWAV`、二维视场与 `VDX/VDY/VCX/VCY` 渐晕、`.AGF` 自定义玻璃库与镀膜透过率预算、`.zmx` 双向无损读写）。
   - **完整像质分析套件**：64×64 标量衍射 MTF、65×65 几何 MTF、光线扇 / OPD 扇、场曲与畸变、41×41 2D 波前 OPD 图、128×128 2D FFT PSF（Linear/Log10）、Noll Z1–Z15 与 Fringe Z1–Z16 分解、基准叠加与差值 `Δ`、全场 MTF 对比表及双反射鬼像分析。
   - **多自由度优化与公差分析**：内置 Hybrid DLS + BFGS 与 Hooke-Jeeves 评价函数编辑器（`EFFL`、`AXCL`、`LACL`、`TELE`、`MNCG`/`MNEG`/`MNCA`、硬约束、`R/k/d/A4/A6` 变量）；可编辑 TDE 公差表、Worst Offenders 灵敏度、逆灵敏度与蒙特卡洛良率直方图。
2. **中性原子物理与本机 Optiland 矢量衍射桥接**
   - 前后端统一 4 种原子偶极阱引擎（$^{87}\mathrm{Rb}$ / $^{133}\mathrm{Cs}$ / $^{88}\mathrm{Sr}$ / $^{171}\mathrm{Yb}$ 阱深、振荡频率、散射率、反冲加热率与 Lamb-Dicke 参数）。
   - `make serve` 启动仅监听 `127.0.0.1` 的本机桥接后，网页一键调用 Optiland 矢量光镊阵列（Richards-Wolf）与本机 TRF 非破坏式优化预览，并导出逐字节一致的 SLM/AOD 预畸变与功率均衡标定 CSV。
3. **论文级冷原子光路矢量出图**
   - 组合式冷原子实验光路（静态光镊、原子重排、拉曼寻址、里德堡双光子激发、荧光读出），支持 Nature/Science/PRL/Optica 栏宽预设、设计↔绘图双向同步、多子图拼版、实验相机荧光占据矩阵 CSV/JSON 导入（含 Otsu 自动二值化与重排保真度统计）以及真文本矢量 SVG/PDF/600 DPI PNG 导出。

## 快速开始

```bash
# 1. 零安装使用浏览器工作台
open editor/index.html

# 2. 安装 Python + Optiland 完整环境
make setup-venv

# 3. 启动本机 127.0.0.1 Optiland 矢量与 TRF 桥接（可选）
make serve

# 4. 生成离线单文件工作台与 5×5 矢量阵列六联图发布包
make release

# 5. 运行测试与校验
make test-fast      # 全量 JS + 快速 Python 套件 (~1 min)
make test           # 全量 JS + Python 套件
make benchmark      # Built-in vs Optiland 四算例基准与 .zmx 导出
make lint           # ruff 静态检查
```

## 数值验证

所有合成基准（含偶次非球面、内部光阑、多波长 2D 视场、`.AGF` 自定义玻璃与 65×65 截光 MTF）均与 OpticStudio 24.1 交叉验证至 `10⁻¹⁴ mm`（EFL）/ `10⁻⁸ µm`（实光线）/ `10⁻⁹ λ`（OPD）/ `6.4×10⁻⁸`（MTF），详情见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
