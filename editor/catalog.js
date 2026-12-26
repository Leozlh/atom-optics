// Auto-generated from editor/catalog.json — do not edit directly.
const OpticsCatalog = {
  "ATOM_SPECIES": {
    "Rb87": {
      "label": "⁸⁷Rb", "massU": 86.9091805,
      "linesNmHzWeight": [[794.97885, 5750000, 1], [780.24121, 6066600, 2]],
      "reference": {"waveNm": 1064, "alphaAu": 687, "source": "https://arxiv.org/pdf/2307.13382#page=13"}
    },
    "Cs133": {
      "label": "¹³³Cs", "massU": 132.9054519,
      "linesNmHzWeight": [[894.59296, 4561200, 1], [852.34728, 5222700, 2]],
      "reference": {"waveNm": 1064, "alphaAu": 1162, "source": "https://arxiv.org/pdf/2307.13382#page=13"}
    },
    "Sr88": {
      "label": "⁸⁸Sr", "massU": 87.9056125,
      "linesNmHzWeight": [[460.8620, 30500000, 3], [689.4488, 7400, 3]],
      "reference": {"waveNm": 813.4, "alphaAu": 286, "source": "https://arxiv.org/pdf/1210.7272#page=6"}
    },
    "Yb171": {
      "label": "¹⁷¹Yb", "massU": 170.9363315,
      "linesNmHzWeight": [[398.9110, 29100000, 3], [555.8020, 182400, 3]],
      "reference": {"waveNm": 759.37, "alphaAu": 186, "source": "https://arxiv.org/pdf/0908.2278#page=9"}
    }
  },
  "GLASS": {
    "AIR": {
      "name": "AIR",
      "nFixed": 1
    },
    "MIRROR": {
      "name": "MIRROR",
      "nFixed": 1,
      "mirror": true
    },
    "F_SILICA": {
      "name": "F_SILICA",
      "B": [
        0.6961663,
        0.4079426,
        0.8974794
      ],
      "C": [
        0.00467914826,
        0.0135120631,
        97.9340025
      ]
    },
    "N-BK7": {
      "name": "N-BK7",
      "B": [
        1.03961212,
        0.231792344,
        1.01046945
      ],
      "C": [
        0.00600069867,
        0.0200179144,
        103.560653
      ]
    },
    "N-BAF10": {
      "name": "N-BAF10",
      "B": [
        1.5851495,
        0.143559385,
        1.08521269
      ],
      "C": [
        0.00926681282,
        0.0424489805,
        105.613573
      ]
    },
    "N-SF6HT": {
      "name": "N-SF6HT",
      "B": [
        1.77931763,
        0.338149866,
        2.08734474
      ],
      "C": [
        0.0133714182,
        0.0617533621,
        174.01759
      ]
    },
    "N-SF5": {
      "name": "N-SF5",
      "B": [
        1.52481889,
        0.187085527,
        1.42729015
      ],
      "C": [
        0.011254756,
        0.0588995392,
        129.141675
      ]
    },
    "N-SF11": {
      "name": "N-SF11",
      "B": [
        1.73759695,
        0.313747346,
        1.89878101
      ],
      "C": [
        0.013188707,
        0.0623068142,
        155.23629
      ]
    },
    "N-SF1": {
      "name": "N-SF1",
      "B": [
        1.55912923,
        0.284246288,
        0.968842926
      ],
      "C": [
        0.0121319194,
        0.0536324041,
        119.076253
      ]
    },
    "N-LAK22": {
      "name": "N-LAK22",
      "B": [
        1.14229781,
        0.535138441,
        1.04088385
      ],
      "C": [
        0.00585778594,
        0.0198546147,
        100.834017
      ]
    },
    "SF5": {
      "name": "SF5",
      "B": [
        1.46141885,
        0.247713019,
        0.949995832
      ],
      "C": [
        0.0111826126,
        0.0508594669,
        112.041888
      ]
    },
    "N-SF10": {
      "name": "N-SF10",
      "B": [
        1.62153902,
        0.256287842,
        1.64447552
      ],
      "C": [
        0.012224146,
        0.0595736775,
        147.468793
      ]
    },
    "CAF2": {
      "name": "CAF2",
      "B": [
        0.5675888,
        0.4710914,
        3.8484723
      ],
      "C": [
        0.00252643,
        0.01007833,
        1200.556
      ]
    },
    "SAPPHIRE": {
      "name": "SAPPHIRE",
      "B": [
        1.4313493,
        0.65054713,
        5.3414021
      ],
      "C": [
        0.0052799261,
        0.0142382647,
        325.017834
      ]
    }
  },
  "CATALOG": {
    "AC254-50-B": {
      "vendorPart": "AC254-050-B",
      "kind": "DOUBLET",
      "f": 50,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 33.55,
      "t1": 7.5,
      "g1": "N-LAK22",
      "r2": -27.05,
      "t2": 1.8,
      "g2": "N-SF6HT",
      "r3": -125.6,
      "desc": "1\" NIR 消色差双胶合 f=50",
      "source": "ESK",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC254-75-B": {
      "vendorPart": "AC254-075-B",
      "kind": "DOUBLET",
      "f": 75,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 36.9,
      "t1": 5.0,
      "g1": "N-BAF10",
      "r2": -42.17,
      "t2": 1.6,
      "g2": "N-SF6HT",
      "r3": 417.8,
      "desc": "1\" NIR 消色差双胶合 f=75",
      "source": "AC254",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC254-100-B": {
      "kind": "DOUBLET",
      "f": 100,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 66.68,
      "t1": 4.0,
      "g1": "N-LAK22",
      "r2": -53.7,
      "t2": 1.5,
      "g2": "N-SF6HT",
      "r3": -259.41,
      "desc": "1\" NIR 消色差双胶合 f=100",
      "source": "AC254",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC254-150-B": {
      "kind": "DOUBLET",
      "f": 150,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 83.6,
      "t1": 4.0,
      "g1": "N-LAK22",
      "r2": -89.33,
      "t2": 3.5,
      "g2": "N-SF6HT",
      "r3": -1330.5,
      "desc": "1\" NIR 消色差双胶合 f=150",
      "source": "AC254",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC254-200-B": {
      "kind": "DOUBLET",
      "f": 200,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 106.4,
      "t1": 4.0,
      "g1": "N-LAK22",
      "r2": -96.6,
      "t2": 4.0,
      "g2": "N-SF10",
      "r3": 2000.0,
      "desc": "1\" NIR 消色差双胶合 f=200",
      "source": "AC254",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC254-250-B": {
      "kind": "DOUBLET",
      "f": 250,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 52.0,
      "t1": 4.0,
      "g1": "SF5",
      "r2": -65.31,
      "t2": 1.5,
      "g2": "N-SF6HT",
      "r3": 111.51,
      "desc": "1\" NIR 消色差双胶合 f=250",
      "source": "AC254",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC254-300-B": {
      "kind": "DOUBLET",
      "f": 300,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 62.4,
      "t1": 4.0,
      "g1": "SF5",
      "r2": -77.4,
      "t2": 2.0,
      "g2": "N-SF6HT",
      "r3": 134.0,
      "desc": "1\" NIR 消色差双胶合 f=300",
      "source": "AC254",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC254-400-B": {
      "kind": "DOUBLET",
      "f": 400,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 83.6,
      "t1": 3.5,
      "g1": "SF5",
      "r2": -106.41,
      "t2": 1.8,
      "g2": "N-SF6HT",
      "r3": 181.55,
      "desc": "1\" NIR 消色差双胶合 f=400",
      "source": "AC254",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC254-500-B": {
      "kind": "DOUBLET",
      "f": 500,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 60.6,
      "t1": 4.0,
      "g1": "N-SF10",
      "r2": -62.75,
      "t2": 2.0,
      "g2": "N-SF6HT",
      "r3": 87.57,
      "desc": "1\" NIR 消色差双胶合 f=500",
      "source": "AC254",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC508-100-B": {
      "kind": "DOUBLET",
      "f": 100,
      "dia": 50.8,
      "ca": 22.9,
      "r1": 65.8,
      "t1": 13.0,
      "g1": "N-LAK22",
      "r2": -56.0,
      "t2": 2.0,
      "g2": "N-SF6HT",
      "r3": -280.6,
      "desc": "2\" NIR 消色差双胶合 f=100",
      "source": "AC508",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC508-150-B": {
      "kind": "DOUBLET",
      "f": 150,
      "dia": 50.8,
      "ca": 22.9,
      "r1": 112.2,
      "t1": 8.2,
      "g1": "N-LAK22",
      "r2": -95.9,
      "t2": 5.0,
      "g2": "N-SF6HT",
      "r3": -325.1,
      "desc": "2\" NIR 消色差双胶合 f=150",
      "source": "AC508",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC508-200-B": {
      "kind": "DOUBLET",
      "f": 200,
      "dia": 50.8,
      "ca": 22.9,
      "r1": 134.0,
      "t1": 8.2,
      "g1": "N-LAK22",
      "r2": -109.2,
      "t2": 5.0,
      "g2": "N-SF6HT",
      "r3": -515.2,
      "desc": "2\" NIR 消色差双胶合 f=200",
      "source": "AC508",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC508-250-B": {
      "kind": "DOUBLET",
      "f": 250,
      "dia": 50.8,
      "ca": 22.9,
      "r1": 121.22,
      "t1": 6.6,
      "g1": "N-BAF10",
      "r2": -146.14,
      "t2": 2.6,
      "g2": "N-SF6HT",
      "r3": 1235.9,
      "desc": "2\" NIR 消色差双胶合 f=250",
      "source": "ESK",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC508-300-B": {
      "kind": "DOUBLET",
      "f": 300,
      "dia": 50.8,
      "ca": 22.9,
      "r1": 201.8,
      "t1": 6.6,
      "g1": "N-LAK22",
      "r2": -161.5,
      "t2": 2.6,
      "g2": "N-SF6HT",
      "r3": -760.0,
      "desc": "2\" NIR 消色差双胶合 f=300",
      "source": "ESK",
      "bandNm": [
        650,
        1050
      ]
    },
    "AC508-400-B": {
      "kind": "DOUBLET",
      "f": 400,
      "dia": 50.8,
      "ca": 22.9,
      "r1": 280.55,
      "t1": 4.5,
      "g1": "N-LAK22",
      "r2": -208.0,
      "t2": 2.6,
      "g2": "N-SF6HT",
      "r3": -859.0,
      "desc": "2\" NIR 消色差双胶合 f=400",
      "source": "ESK",
      "bandNm": [
        650,
        1050
      ]
    },
    "LA1509-B": {
      "kind": "SINGLET",
      "f": 100,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 51.5,
      "t1": 3.6,
      "g1": "N-BK7",
      "r2": 0,
      "desc": "1\" N-BK7 平凸单透镜 f=100",
      "source": "LA",
      "bandNm": [
        650,
        1050
      ]
    },
    "LA1433-B": {
      "kind": "SINGLET",
      "f": 150,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 77.3,
      "t1": 3.1,
      "g1": "N-BK7",
      "r2": 0,
      "desc": "1\" N-BK7 平凸单透镜 f=150",
      "source": "LA",
      "bandNm": [
        650,
        1050
      ]
    },
    "LA1708-B": {
      "kind": "SINGLET",
      "f": 200,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 103,
      "t1": 2.8,
      "g1": "N-BK7",
      "r2": 0,
      "desc": "1\" N-BK7 平凸单透镜 f=200",
      "source": "LA",
      "bandNm": [
        650,
        1050
      ]
    },
    "LA1461-B": {
      "kind": "SINGLET",
      "f": 250,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 128.8,
      "t1": 2.6,
      "g1": "N-BK7",
      "r2": 0,
      "desc": "1\" N-BK7 平凸单透镜 f=250",
      "source": "LA",
      "bandNm": [
        650,
        1050
      ]
    },
    "LA1484-B": {
      "kind": "SINGLET",
      "f": 300,
      "dia": 25.4,
      "ca": 11.4,
      "r1": 154.5,
      "t1": 2.5,
      "g1": "N-BK7",
      "r2": 0,
      "desc": "1\" N-BK7 平凸单透镜 f=300",
      "source": "LA",
      "bandNm": [
        650,
        1050
      ]
    },
    "PBS252": {
      "kind": "PLATE",
      "dia": 25.4,
      "ca": 11.4,
      "t": 25.4,
      "g": "N-SF1",
      "desc": "1\" 偏振分束立方体 (620-1000 nm)",
      "model": "等效平板"
    },
    "DMLP805": {
      "kind": "PLATE",
      "dia": 25.4,
      "ca": 11.4,
      "t": 2,
      "g": "F_SILICA",
      "desc": "1\" 长通二向色镜 (805 nm 分光)",
      "model": "等效平板"
    },
    "WIN-FS-2mm": {
      "kind": "WINDOW",
      "dia": 38,
      "ca": 16,
      "t": 2,
      "g": "F_SILICA",
      "desc": "熔融石英真空腔窗 2 mm",
      "model": "平行石英窗"
    },
    "WIN-FS-3mm": {
      "kind": "WINDOW",
      "dia": 38,
      "ca": 16,
      "t": 3,
      "g": "F_SILICA",
      "desc": "熔融石英真空腔窗 3 mm",
      "model": "平行石英窗"
    },
    "WIN-FS-4mm": {
      "kind": "WINDOW",
      "dia": 38,
      "ca": 16,
      "t": 4,
      "g": "F_SILICA",
      "desc": "熔融石英真空腔窗 4 mm (常用)",
      "model": "平行石英窗"
    },
    "WIN-FS-6mm": {
      "kind": "WINDOW",
      "dia": 38,
      "ca": 16,
      "t": 6,
      "g": "F_SILICA",
      "desc": "熔融石英真空腔窗 6 mm",
      "model": "平行石英窗"
    },
    "OBJ-NA055-F20": {
      "kind": "OBJECTIVE",
      "f": 20,
      "na": 0.55,
      "dia": 22,
      "ca": 11,
      "wd": 14,
      "compGlass": "F_SILICA",
      "compThickness": 4,
      "desc": "高 NA 原子物镜 NA=0.55, f=20 mm (4 mm 石英窗补偿)",
      "model": "理想窗补物镜"
    },
    "OBJ-NA065-F18": {
      "kind": "OBJECTIVE",
      "f": 18,
      "na": 0.65,
      "dia": 23.4,
      "ca": 11.7,
      "wd": 12,
      "compGlass": "F_SILICA",
      "compThickness": 4,
      "desc": "高 NA 原子物镜 NA=0.65, f=18 mm (4 mm 石英窗补偿)",
      "model": "理想窗补物镜"
    },
    "OBJ-NA070-F15": {
      "kind": "OBJECTIVE",
      "f": 15,
      "na": 0.7,
      "dia": 21,
      "ca": 10.5,
      "wd": 10,
      "compGlass": "F_SILICA",
      "compThickness": 4,
      "desc": "超高 NA 原子物镜 NA=0.70, f=15 mm (4 mm 石英窗补偿)",
      "model": "理想窗补物镜"
    },
    "OBJ-NA050-F26": {
      "kind": "OBJECTIVE",
      "f": 26,
      "na": 0.5,
      "dia": 26,
      "ca": 13,
      "wd": 18,
      "compGlass": "F_SILICA",
      "compThickness": 4,
      "desc": "长工作距物镜 NA=0.50, f=26 mm (4 mm 石英窗补偿)",
      "model": "理想窗补物镜"
    },
    "OBJ-OPEN-NA047-F26": {
      "kind": "REAL_OBJECTIVE",
      "f": 27.13,
      "na": 0.46,
      "dia": 30.0,
      "ca": 14.0,
      "wd": 10.0,
      "compGlass": "F_SILICA",
      "compThickness": 4.0,
      "desc": "开源全玻璃物镜示例 NA=0.46, f=27.1 mm (4 mm 石英窗，780/795/813 nm)",
      "model": "MIT 开源 4 片处方 (N-BAF10/N-SF11/CAF2，含 2 个偶次非球面)",
      "bandNm": [
        780,
        852
      ],
      "surfaces": [
        {
          "R": 67.0421,
          "d": 7.2,
          "glass": "N-BAF10",
          "ca": 14.0,
          "conic": -0.75187,
          "asphere": [
            -5.58979e-06,
            -5.57087e-10
          ],
          "surfType": "EVENASPH",
          "label": "L1a前"
        },
        {
          "R": -26.7888,
          "d": 3.6,
          "glass": "N-SF11",
          "ca": 14.0,
          "label": "L1胶合"
        },
        {
          "R": 89.2465,
          "d": 1.2,
          "glass": "AIR",
          "ca": 14.0,
          "label": "L1b后"
        },
        {
          "R": 33.2964,
          "d": 7.6,
          "glass": "CAF2",
          "ca": 15.0,
          "label": "L2前"
        },
        {
          "R": -67.7043,
          "d": 1.2,
          "glass": "AIR",
          "ca": 15.0,
          "label": "L2后"
        },
        {
          "R": 23.3131,
          "d": 7.0,
          "glass": "N-BAF10",
          "ca": 14.5,
          "conic": -0.53256,
          "asphere": [
            9.36413e-06,
            2.85749e-09
          ],
          "surfType": "EVENASPH",
          "label": "L3前"
        },
        {
          "R": 122.1221,
          "d": 10.0,
          "glass": "AIR",
          "ca": 13.5,
          "label": "L3后"
        }
      ]
    }
  },
  "PRESETS": {
    "光镊 4f 中继 + 高 NA 物镜 + 真空窗": {
      "name": "光镊 4f 中继 + 高 NA 物镜 + 真空窗",
      "role": "trap",
      "wave": 813,
      "wave2": 780,
      "w0": 2.2,
      "z0": 0,
      "m2": 1.05,
      "powerMw": 1.5,
      "fieldsDeg": [
        0,
        0.35,
        0.7
      ],
      "note": "从 SLM 入瞳经消色差 4f 中继扩束，再经理想窗补物镜与 4 mm 石英窗到达原子面。光斑由当前参数计算。",
      "components": [
        {
          "id": "SLM",
          "kind": "STOP",
          "label": "SLM / 准直入瞳",
          "ca": 8,
          "d": 94,
          "varD": false
        },
        {
          "id": "L1",
          "kind": "DOUBLET",
          "part": "AC254-100-B",
          "label": "L1 4f前镜",
          "reversed": false,
          "d": 332.153,
          "varD": true
        },
        {
          "id": "L2",
          "kind": "DOUBLET",
          "part": "AC254-250-B",
          "label": "L2 4f后镜",
          "reversed": true,
          "d": 140,
          "varD": false
        },
        {
          "id": "PBS",
          "kind": "PLATE",
          "part": "PBS252",
          "label": "PBS 合束",
          "d": 45,
          "varD": false
        },
        {
          "id": "DM",
          "kind": "PLATE",
          "part": "DMLP805",
          "label": "DM 805nm",
          "d": 40,
          "varD": false
        },
        {
          "id": "OL",
          "kind": "OBJECTIVE",
          "part": "OBJ-NA055-F20",
          "label": "OL 高NA物镜",
          "compThickness": 4,
          "d": 10,
          "varD": false
        },
        {
          "id": "WIN",
          "kind": "WINDOW",
          "part": "WIN-FS-4mm",
          "label": "石英真空窗",
          "t": 4,
          "g": "F_SILICA",
          "ca": 16,
          "d": 7.26254,
          "varD": true
        },
        {
          "id": "Atoms",
          "kind": "IMAGE",
          "label": "^{87}Rb 原子面",
          "ca": 4,
          "d": 0
        }
      ]
    },
    "2D AOD 重排 4f 远心扫描": {
      "name": "2D AOD 重排 4f 远心扫描",
      "role": "move",
      "wave": 852,
      "wave2": 813,
      "w0": 2.6,
      "z0": 0,
      "m2": 1.05,
      "powerMw": 3,
      "fieldsDeg": [
        0,
        0.75,
        1.5
      ],
      "note": "正交 AOD 用一个扫描面表示。以正向视场采样扫描，检查物镜入瞳与边缘光斑。",
      "components": [
        {
          "id": "AOD",
          "kind": "STOP",
          "label": "AOD 扫描面",
          "ca": 6,
          "d": 138.7,
          "varD": false
        },
        {
          "id": "L1",
          "kind": "DOUBLET",
          "part": "AC508-150-B",
          "label": "L1 2\"前镜",
          "reversed": false,
          "d": 438.714,
          "varD": true
        },
        {
          "id": "L2",
          "kind": "DOUBLET",
          "part": "AC508-300-B",
          "label": "L2 2\"后镜",
          "reversed": true,
          "d": 260,
          "varD": false
        },
        {
          "id": "DM",
          "kind": "PLATE",
          "part": "DMLP805",
          "label": "DM 合束",
          "d": 30,
          "varD": false
        },
        {
          "id": "OL",
          "kind": "OBJECTIVE",
          "part": "OBJ-NA065-F18",
          "label": "OL NA0.65",
          "compThickness": 4,
          "d": 8,
          "varD": false
        },
        {
          "id": "WIN",
          "kind": "WINDOW",
          "part": "WIN-FS-4mm",
          "label": "石英真空窗",
          "t": 4,
          "g": "F_SILICA",
          "ca": 16,
          "d": 7.25188,
          "varD": true
        },
        {
          "id": "Atoms",
          "kind": "IMAGE",
          "label": "^{87}Rb 阵列面",
          "ca": 4,
          "d": 0
        }
      ]
    },
    "780 nm 荧光读出筒镜成像": {
      "name": "780 nm 荧光读出筒镜成像",
      "role": "read",
      "wave": 780,
      "wave2": 813,
      "w0": 6.5,
      "z0": 0,
      "m2": 1,
      "powerMw": 0.1,
      "fieldsDeg": [
        0,
        0.25,
        0.5
      ],
      "note": "从物镜出瞳起算，二向色镜按等效透射平板处理。筒镜聚焦至 sCMOS，不含物镜内部处方。",
      "components": [
        {
          "id": "Pupil",
          "kind": "STOP",
          "label": "物镜出瞳 (无限远)",
          "ca": 11,
          "d": 40,
          "varD": false
        },
        {
          "id": "DM",
          "kind": "PLATE",
          "part": "DMLP805",
          "label": "DM 透射荧光",
          "d": 60,
          "varD": false
        },
        {
          "id": "TL",
          "kind": "DOUBLET",
          "part": "AC508-300-B",
          "label": "TL 筒镜 f=300",
          "reversed": false,
          "d": 295.047,
          "varD": true
        },
        {
          "id": "sCMOS",
          "kind": "IMAGE",
          "label": "sCMOS 像面",
          "ca": 10,
          "d": 0
        }
      ]
    },
    "里德堡 480/1013 nm 双色聚焦对比": {
      "name": "里德堡 480/1013 nm 双色聚焦对比",
      "role": "blue",
      "wave": 480,
      "wave2": 1013,
      "w0": 1.5,
      "z0": 0,
      "m2": 1.1,
      "powerMw": 20,
      "fieldsDeg": [
        0,
        0.15,
        0.3
      ],
      "note": "对比两种波长的几何色焦移。480 nm 超出 B 系列标称镀膜范围，示例不预测透过率。",
      "components": [
        {
          "id": "Fiber",
          "kind": "STOP",
          "label": "光纤准直口",
          "ca": 6,
          "d": 50,
          "varD": false
        },
        {
          "id": "L1",
          "kind": "SINGLET",
          "part": "LA1509-B",
          "label": "L1 扩束前镜",
          "reversed": false,
          "d": 291.839,
          "varD": true
        },
        {
          "id": "L2",
          "kind": "SINGLET",
          "part": "LA1708-B",
          "label": "L2 扩束后镜",
          "reversed": true,
          "d": 120,
          "varD": false
        },
        {
          "id": "L3",
          "kind": "DOUBLET",
          "part": "AC254-150-B",
          "label": "L3 腔外聚焦",
          "reversed": false,
          "d": 138,
          "varD": false
        },
        {
          "id": "WIN",
          "kind": "WINDOW",
          "part": "WIN-FS-4mm",
          "label": "石英真空窗",
          "t": 4,
          "g": "F_SILICA",
          "ca": 16,
          "d": 5.112,
          "varD": true
        },
        {
          "id": "Atoms",
          "kind": "IMAGE",
          "label": "^{87}Rb 激发区",
          "ca": 4,
          "d": 0
        }
      ]
    },
    "开源高 NA 原子物镜示例 (NA=0.46, f=27.1 mm + 4 mm 石英窗)": {
      "name": "开源高 NA 原子物镜示例 (NA=0.46, f=27.1 mm + 4 mm 石英窗)",
      "role": "trap",
      "wave": 813.0,
      "wave2": 780.0,
      "w0": 10.0,
      "z0": 0.0,
      "m2": 1.0,
      "powerMw": 1.5,
      "fieldsDeg": [
        0.0,
        0.2,
        0.35
      ],
      "note": "开源 MIT 4 片全玻璃物镜示例 (N-BAF10/N-SF11/CAF2, EPD=25 mm, WD=10 mm + 4 mm 石英窗)，面向 780/795/813 nm 中性原子光镊阵列演示。",
      "components": [
        {
          "id": "Pupil",
          "kind": "STOP",
          "label": "物镜入瞳 (Ø25.0 mm)",
          "ca": 14.0,
          "d": 2.0,
          "varD": false
        },
        {
          "id": "OL",
          "kind": "REAL_OBJECTIVE",
          "part": "OBJ-OPEN-NA047-F26",
          "label": "开源高NA物镜",
          "d": 10.0,
          "varD": false
        },
        {
          "id": "WIN",
          "kind": "WINDOW",
          "part": "WIN-FS-4mm",
          "label": "4mm 石英真空窗",
          "t": 4.0,
          "g": "F_SILICA",
          "ca": 16.0,
          "d": 6.28399,
          "varD": true
        },
        {
          "id": "Atoms",
          "kind": "IMAGE",
          "label": "⁸⁷Rb 原子阵列面",
          "ca": 4.0,
          "d": 0.0
        }
      ]
    }
  },
  "SOURCES": {
    "AC254": "https://www.thorlabs.com/catalogpages/Obsolete/2022/AC508-200-B.pdf#page=13",
    "AC508": "https://www.thorlabs.com/catalogpages/Obsolete/2022/AC508-200-B.pdf#page=14",
    "ESK": "https://www.thorlabs.com/catalogpages/obsolete/2020/ESK50-A.pdf#page=7",
    "LA": "https://www.thorlabs.com/images/Catalog/V20/V20_3_Optics.pdf#page=9",
    "SF5": "https://refractiveindex.info/?book=SCHOTT-optical&page=SF5&shelf=specs",
    "N-SF10": "https://media.schott.com/api/public/content/38cbbe876d324e03b1881d33f3d26635?download=true&v=ae4e3db8#page=104"
  }
};
if (typeof module !== "undefined") module.exports = OpticsCatalog;
