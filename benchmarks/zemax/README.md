# 顺序光学对照基准

`make benchmark` 导出四套顺序光学处方，并用内置追迹器与 Optiland 做本地对照。每套处方有三个视场，每个视场包含 3,209 个等权瞳点。通过条件和功率模型见[数值验证说明](../../docs/VERIFICATION.md)。

| 算例 | 处方 | 主波长 / 次波长 |
| --- | --- | --- |
| `01_ac254_100_doublet` | AC254-100-B 双胶合透镜 | 813 / 780 nm |
| `02_fluor_tube_lens_300` | 荧光成像筒镜和等效平板 | 780 / 813 nm |
| `03_rydberg_dual_color` | 里德堡双色聚焦和 4 mm 石英窗 | 480 / 1013 nm |
| `04_open_na047_atom_obj` | 四片开源物镜，NA 0.46，焦距约 27.1 mm，含 4 mm 石英窗 | 813 / 780 nm |

第四套沿用原文件标识。基准使用均匀入瞳。工作台的 5×5 示例使用高斯入瞳，另在焦面扫描中评估 795 nm。

## 本地运行和外部参考

```sh
make benchmark
.venv/bin/python benchmarks/zemax/run_benchmark.py --json
.venv/bin/python benchmarks/zemax/run_benchmark.py --export-template build/zemax-input.json
.venv/bin/python benchmarks/zemax/run_benchmark.py --ref build/zemax-results.json --require-zemax
```

输入模板仅包含采样约定和处方标识，导出时要求使用新文件名。没有外部数据时，`local_passed` 单独表示本地一致性，`zemax_status` 保持 `unverified`，`all_passed` 为 `false`。已检查指标超限或数据格式无效时命令失败。加上 `--require-zemax` 后，缺少完整外部参考返回 2，完整通过返回 0。

## 逐点数据格式

1. 将 `zmx/` 下的四个文件和输入模板用于独立的 OpticStudio 计算。核对材料库、入瞳直径、波长顺序、像面和视场，关闭自动重新对焦。记录实际版本。若玻璃库需要匹配，可在本地指定 `--agf-dir`。
2. 每套保留模板的 `protocol` 和 `sampling`，填写 `opticstudio_version`、主波长 `efl_mm`、次波长减主波长的近轴后焦差 `d_chr_um` 和 `samples`。长度单位分别为 mm、µm。
3. `samples` 按 `fields_deg` 顺序存放各视场数组。每个数组依次遍历 `y=-1…1`、`x=-1…1`，步长均为 1/32，保留 `x²+y²≤1` 的点。每个点为 `[x_um, y_um, opd_waves]`。坐标为像面截距，光程差为出瞳参考球上该光线相对主光线的光程差，单位为波，保留倾斜。被挡光线写 `null` 并保留所在位置。
4. 将独立结果写入 `build/zemax-results.json` 或 `benchmarks/zemax/zemax_reference.json`。程序检查所有视场的瞳点数、截光掩码和逐点误差，并分别与两个本地内核比较。四套数据齐全且均通过才会显示完整通过。

[旧 ZPL 宏](export_zemax_reference.ZPL)只能提供汇总量。兼容读取时仅作焦距和轴上 RMS 初筛，不能据此判定逐点波前通过。公开仓库没有附带匹配的 OpticStudio 独立输出。测试中的小型构造数据只检查解析与判定逻辑。
