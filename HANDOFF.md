# 光路项目交接

当前分支为 `public`，本轮基线为 `491f808`。本地归档，不推送。用 `git log -1 --oneline -- HANDOFF.md` 查看本轮提交。

## 先看结论

修复了会改变验收判断的三类问题，包括公差补偿误移像面、裁光后功率和阱深偏差，以及修改处方后复用旧报告。**旧版公差良率、阱深、焦面扫描和阵列报告需要从原始处方重新计算。** 打开 `build/光路绘图.html` 使用本次离线版，带报告的构建请运行 `make release`。`make bundle` 会覆盖离线页且不嵌入报告。

| 检查内容 | 本轮结果与复查入口 |
| --- | --- |
| 公差补偿 | 关闭全部扰动的 40 次试验保持原位，Strehl 约 0.97256，良率 100%。按真实追迹结果选择补偿量，原位也参与比较。见 `optics_tolerance.py` 和 `editor/tolerance.js`。 |
| 功率与阱深 | 按入瞳、物理口径和镀膜依次计算损耗。示例窗半径缩至 1 mm 时，透过窗口的功率比例约 17%。读取 `power_transmitted_mw` 和 `rb87_effective`。兼容字段 `effective_power_mw` 只含镀膜，`rb87` 未扣损耗。 |
| 高 NA 快速估算 | 真实物镜用瞳面相干积分估算参考半径，离焦只通过 Strehl 计入。813 nm 示例轴上为 1.274 mK，标量 FFT 为 1.279 mK。此处的差值仅针对该示例，明显裁光或离轴时请使用采样 PSF。 |
| 阵列和导出 | 扫描、报告和浏览器校验处方、材料和计算设置。公开示例为 NA 约 0.46、焦距约 27.1 mm，保留原文件名中的 na047。5×5 阵列每点入射 1.5 mW，813 nm 水平偏振矢量计算的平均阱深约 1.216 mK，最低约 1.146 mK。 |
| 材料、像差和原子模型 | 核对组合镜内部光阑、逐面镀膜和玻璃色散。修正 Fringe 14/15 与 Noll 16/17 映射和参考波长。四物种共用目录，采用参考点加双线色散近似，散射只估计弹性分量。详见 [验证说明](docs/VERIFICATION.md)。 |

## 复查与交付

使用项目虚拟环境，浏览器测试需 Chrome 和可由 Node 加载的 Playwright，桥接测试需允许本地回环端口。先执行测试，再构建和检查带报告的离线版。

```sh
make lint
OPTICS_FULL_MATRIX=1 make test
make benchmark
make release FOCUS_WORKERS=2
node examples/compare_focus.cjs
make test-e2e
.venv/bin/python -m zipfile -t build/冷原子绘图包.zip
```

本轮本地验证通过 91 项 Python 测试（含单独运行的 2 项桥接测试）、74 项 JavaScript 测试、静态检查、Chrome 端到端测试（离线页、报告下载、本地桥接和过期结果拦截）、发布构建和 ZIP 完整性检查。压缩包内源码与本轮代码核对一致，原有同名产物已备份至 `build/archives/pre-reliability-491f808/`。

本地内置追迹器与 Optiland 0.7.1 在四套均匀入瞳算例中逐点对齐，共 38,508 个瞳点，裁光掩码差异为零。最大截距差约 0.000214 µm，最大光程差偏差约 0.000768 波。回归测试使用相同瞳点和质心定义，避免将不同采样环数的光斑 RMS 直接比较。

## 后续工作

1. 外部 OpticStudio 24.1 四套公开基准逐点对照已全部通过：将四套实测结果汇总写入本地 [build/zemax-results.json](build/zemax-results.json) 后，执行 `.venv/bin/python benchmarks/zemax/run_benchmark.py --ref build/zemax-results.json --require-zemax` 返回退出码 `0`（`local_passed=True`、`zemax_status=pass`、`all_passed=True`）。四套共 38,508 条主波长瞳点截光差异全为 `0`，Built-in / Optiland 与 OpticStudio 24.1 的最差偏差分别在 `04_open_na047_atom_obj` 处为 `max Δxy = 1.34×10⁻⁵ / 2.05×10⁻⁴ µm`、`max ΔOPD = 3.30×10⁻⁶ / 7.70×10⁻⁴ λ`、`EFL = 2.16×10⁻⁸ mm`、`d_chr = 1.94×10⁻⁶ µm`（前三套落点差均 `≤ 2.10×10⁻⁸ µm`、OPD 差 `≤ 2.05×10⁻⁹ λ`）。独立实测文件保留在本地忽略目录 `build/zemax-results.json`，未打入仓库源码。
2. 未接入真实 SLM、AOD 或相机。实际装调前需要独立测量逐点功率、焦面与阵列均匀性。原子极化率模型不适合直接用于近共振或宽谱精密预测。
3. 本地验证不包含云端 CI。发布前另行复核第三方材料和许可证，等待明确发布指令。
