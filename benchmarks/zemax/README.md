# Zemax / Optiland / Built-in 三方光学对标基准

本目录存放 **100% 纯真实物理面**（不含理想 `OBJECTIVE` / `PARAXIAL` 捷径）的 4 套中性原子典型光路基准，用于在 Mac 上用 Optiland 内核持续验证与 Windows Zemax OpticStudio 的数值一致性。

[NA 0.55 物镜的 Windows v2 逐点对照](NA055_VALIDATION.md)单独记录，未写入四案例 ZPL 基准。

## 内置算例

| 编号 | 算例 | 物理内容 |
| :--- | :--- | :--- |
| `01_ac254_100_doublet` | Thorlabs AC254-100-B | 813 / 780 nm 单片消色差双胶合（`N-LAK22` + `N-SF6HT`） |
| `02_fluor_tube_lens_300` | 780 nm 荧光读出筒镜 | DMLP805 等效平板 + AC508-300-B 筒镜 |
| `03_rydberg_dual_color` | 里德堡 480 / 1013 nm 双色聚焦 | LA1509 + LA1708 + AC254-150 + 4 mm 石英真空窗 |
| `04_open_na047_atom_obj` | 开源全玻璃 NA=0.47 原子物镜 | MIT 开源 4 片玻璃 (`N-BAF10/N-SF11/CAF2`，含 2 面偶次非球面) + 4 mm 石英真空窗，780/795/813 nm 消色差 |

## 快速操作

1. **在 Mac 上导出 `.zmx` 并跑 Optiland vs Built-in 对标**：
   ```sh
   make benchmark
   # 或指定 Zemax AGF 玻璃目录获得精确商业玻璃比对：
   .venv/bin/python benchmarks/zemax/run_benchmark.py --export-zmx --agf-dir /path/to/Zemax/Glasscat
   ```
2. **用 Windows Zemax OpticStudio 生成权威参考值**：
   - 将 `benchmarks/zemax/zmx/` 和 `export_zemax_reference.ZPL` 复制到装有 Zemax 的 Windows 机器；
   - 在 OpticStudio 中执行 `export_zemax_reference.ZPL`（*Programming → Execute ZPL Macro*），自动生成 `zemax_reference.json`；
   - 把 `zemax_reference.json` 放回本目录，再次运行 `make benchmark`，检查已有主波长 EFL 和轴上 RMS。单元测试不读取私人参考。

当前 ZPL 无法提供匹配瞳点的波前，完整外部验证会保持 `unverified`。本地结果见 `local_passed`。缺少参考时，运行 `.venv/bin/python benchmarks/zemax/run_benchmark.py --require-zemax` 返回 2。任一已检查指标超限返回 1。
