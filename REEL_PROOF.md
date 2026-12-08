# 双光机循环走片校样 · 引擎与工单契约

本目录在「拼幕校光」既有装机/转光关系（`domain/transform.js`、`domain/transfer.js`、
`domain/bitmap.js`、`domain/wall-grid.js`、`domain/panel.js`）之上，新增循环走片校样流水线：

```
工单 JSON ──► normalizeOrder ──► solvePlan（排指令/选时刻选图/闭环/相机窗口/无解诊断）
                                   ├──► 逐机指令 JSON+CSV、逐机 BMP 图（下载产物）
                                   └──► plan.json / plan.md
下载指令 + 图 ──► 设备 ──► 实收记录 JSON
   └──► verifyReadback（异常最早定位 → 合法记录算发光/曝光/闭环 → 签单/不签/拒验）
```

全部为原生 ESM，无第三方依赖，Node 22。

## 运行

```sh
npm run reelcheck     # 11 组可重跑断言（含手算数学夹具与三类故障、两种无解分支）
npm run reeldemo      # 用内置样例工单生成 reel-out/ 全套产物与五种判单

node tools/reel.js demo [outdir]                 # 生成内置工单并跑完整流水线
node tools/reel.js plan <workorder.json> [outdir]
node tools/reel.js verify <workorder.json> <commands.json> <readback.json> [outdir]
node tools/reel.js camera <workorder.json> [commands.json]
node tools/reel.js selftest
```

`verify` 的 `<commands.json>` 可以是 `plan.json`（顶层 `commands`）、逐机下载文件
（`{commands:[...]}`）或裸数组；`<readback.json>` 可以是 `{records:[...]}` 或裸数组。

内置样例产物在 `reel-out/`：

- `workorder.json`：完整工单（两台样例光机的真实仿射/黑位/量程/伽马 + 4 张走片帧烘焙位图）。
- `plan.json`、`plan.md`：求解方案、逐机指令、守限/闭环、相机最优窗口与固定窗口指标、无解诊断。
- `commands/commands-<设备>.json|csv`：逐机指令（含 `tickMs` 所属换画刻、`timeMs` 实际刷新时刻、`image` 图码）。
- `images/<图码>__<设备>.bmp`：逐机下载位图（24bpp BMP，像素与烘焙栅格逐点一致）。
- `verdicts/verdict-clean.json|md`：干净实收 → **signed 签单**。
- `verdicts/verdict-fault-duplicate|cross-ticket|wrong-time.*`：三类注入故障 → **rejected 拒验**，
  各自给出最早异常的设备/时间/代码/原因。
- `verdicts/verdict-missing-receipt.*`：漏收一条回读 → 按延续规则计算 → **not-signed**。
- `demo-summary.json`：上述结论汇总。

## 工单 JSON 契约（`version: 1`）

所有时间均为整数毫秒；周期 `periodMs = T`，指令/记录时刻必须落在 `[0, T)`，
圈末 `T` 不得追加刷新。

```jsonc
{
  "version": 1,
  "name": "工单名",
  "periodMs": 3200,                 // 一圈周期 T
  "wall": {"width": 128, "height": 64},
  "tolerance": {"solo": [0.12, 0.12, 0.12]}, // 单照点逐通道线性光误差限（也可写单个数）
  "maxCommandsPerDevice": 8,        // 硬上限 8，工单只能收紧
  "maxImagesPerTick": 4,            // 硬上限 4
  "initialImage": "init",           // 开场初始图码；也可按机 {"左机":"init","右机":"init"}
  "camera": {
    "maxWindowMs": 3200,            // 相机窗口最长 ≤ 一圈
    "minWindowMs": 250,             // 可选，最短窗口（穷举下界，默认 1）
    "optimize": true,               // 是否额外求自由最优窗口
    "windows": [                    // 工单给定的固定相机窗口（可跨圈：start+length>T）
      {"id": "CAM-A", "startMs": 650, "lengthMs": 1050}
    ]
  },
  "devices": [
    {
      "id": "左机",
      "width": 90, "height": 64,
      "transform": [81, 0, 0, 64, 0, 0], // [a,b,c,d,tx,ty]，det 不得退化
      "feather": 0.2, "black": 0.018, "range": 0.64, "gamma": 2.1,
      "transitionMs": 180,          // 本机实测渡亮时间 τ（整数 ms；0 表示瞬变）
      "refresh": {                  // 各机整数毫秒刷新许可
        "granularityMs": 10,        // 刷新时刻须为该整数粒度的倍数
        "allowedTimesMs": [0, 710],  // 可选：显式许可时刻表；缺省为粒度网格
        "minGapMs": 100             // 同机相邻指令最小间隔
      },
      "tickets": [                   // 本机“该刻图单”：每个换画刻一条，图 ≤4
        {
          "timeMs": 800,             // 所属全圈目标换画刻 κ
          "images": ["walkA", "decoyWarm"],
          "commandTimesMs": [710, 750, 800] // 可选：该刻允许的具体下发时刻；缺省即 κ 本身
        }
      ]
    },
    { "id": "右机", "...": "..." }
  ],
  "frames": {
    "init": {
      "id": "init",
      "wall": {"width": 128, "height": 64, "rgb": [/* W*H*3 交错 0..255 */]},
      "devices": {
        "左机": {"width": 90, "height": 64, "pixels": [/* 该机位图 W*H*3 */]},
        "右机": {"width": 90, "height": 64, "pixels": [/* ... */]}
      }
    }
  },
  "targetTicks": [                  // 全圈目标换画刻（循环；t=0 缺省补 initialImage）
    {"timeMs": 0, "image": "init"},
    {"timeMs": 800, "image": "walkA"},
    {"timeMs": 1600, "image": "walkB"},
    {"timeMs": 2400, "image": "init"}
  ],
  "probes": [                       // 监测点；x/y 默认是整数像素索引（内部取 +0.5 中心）
    {"id": "solo-L-1", "x": 5, "y": 10},
    {"id": "lap-1", "x": 63, "y": 32, "role": "lap"}
  ]
}
```

要点：

- `probes` 的单照/搭接由几何覆盖**推导**：用 `devicePoint(transform, x, y)` 把幕面坐标
  反算到设备归一化坐标，`0≤u<1, 0≤v<1` 即有效覆盖；覆盖数为 1 是单照点，≥2 是搭接点。
  `role` 仅作提示。
- 设备位图是下载到光机的逐机栅格；样例工单中的设备位图由既有分配/烘焙链路
  （`planGrid` 边缘权重+设备极限+`drive` gamma 驱动，`bakePanel` 仿射重采样）从墙目标帧生成。
  外部工单也可直接给任意设备位图，引擎不依赖其生成方式。

## 物理与时序模型（与题目逐条对应）

1. **稳态线性光沿用装机和转光关系**：设备有效像素显示字节 `b` 时，通道稳态线性光为
   `E = black + range·(b/255)^gamma`（`domain/transfer.js#emission`）；幕面点经仿射落到
   设备像素；搭接点的合成光是各覆盖机同通道线性光之和（与 `sampleComposition` 一致）。
   墙目标 RGB 经 sRGB `linear()` 转线性光。
2. **渡亮过渡**：实收目标码（图码）改变的瞬间 `s`，对每个被监测像素/通道，从 `s` 时刻的
   **当刻实际光** `a` 起，以等速（线性光空间斜率恒定）过渡到新码稳态 `b`，时长为本机
   `transitionMs = τ_d`：`L(t)=a+(b-a)·clamp((t-s)/τ_d,0,1)`。τ=0 按瞬变处理。
   新过渡若在旧斜坡完成前被打断，则在新时刻以当刻实际光重新锚定。**码不变则不重启过渡**，
   原演进继续。
3. **开场与圈末**：`t=0` 为初始图稳态（两机初始场即初始图稳态）；合法方案必须在 `T`
   同时满足末码 = 初始码、全有效像素实际光 = 初始稳态（数值容差 `1e-6`），且没有 `t=T`
   的额外刷新。周期循环按 `t mod T` 延拓，相机窗口允许跨越接缝。
4. **守限判定**：把时间轴在“全部设备分段边界 + 渡亮折点 + 目标换画刻及其周期副本”上
   剖成统一单元格；每格内实际光为线性、目标为常数。`firstViolation` 精确求最早越过
   `tolerance.solo[c]` 的时刻（含线性交叉点，可到小数 ms），`maxErrorOnInterval` 给区间最大差。
   单照点（覆盖数 1）逐通道在整个首圈 `[0,T]` 守限是硬约束。
5. **曝光/发光**：`integralsOnInterval` 精确积分分段线性光，给出每探针每通道
   `∫₀ᵀ L(t)dt`（线性光·ms，即曝光量）与均值；回读验单时写入 `verdict.json`。
6. **相机窗口优化**：目标量
   `max_{窗 w, 搭接点 q, 通道 c} | mean_{t∈w} L_实际(q,c,t) − mean_{t∈w} G_目标(q,c,t)|`。
   枚举整数起点 `s∈[0,T−1]` 与长度 `minWindow..min(maxWindow,T)`，窗口可跨圈（时间轴建到
   `2T`）；用每毫秒 `g=实际−目标` 积分增量做滑动累加，`O(T·L·K)`（`K=搭接点数×3`）
   得到全局最优窗口与指标；`evaluateWindows` 同时评估工单给定的固定窗口。

## 求解与无解诊断（`domain/reel/solve.js`）

- 每机独立做**按刻分层的前缀枚举**：每个 `tickets[i]` 是一个决策层，每层先把存活前缀在
  `[0, 刻点]` 上做单照守限扫描，再分叉“不下发 / 从该刻 `commandTimesMs`（缺省刻点）中选
  许可时刻 × 图单中的一张”，并执行整数毫秒粒度、许可时刻表、最小间隔、每机 ≤8 次等闸门；
  每层状态数与搜索节点有上限保护（`MAX_STATES_PER_LAYER=6000`、`NODE_BUDGET=400000`，
  触顶时结果带 `truncated` 标志）。
- 末层在 `[0,T]` 全周期扫描；存活前缀再做码+光闭环检查，收集可行闭合序列（每机至多 64 条）。
- 两机可行序列两两组合（全局每刻图片数 ≤4 复核；同刻时刻相同即同时生效，时间轴自动同锚），
  若工单给了固定相机窗口，按其指标选最优组合；否则取每机首条可行序列，并对最终方案求自由最优窗。
- 无解区分两支，输出结构化 `diagnosis`：
  - `solo_prefixes_all_dead`（**单照区最早让全部首圈前缀失效**）：某分层/尾扫后存活前缀池
    为空，报告 `roundHorizonMs`（耗尽所在刻）、`earliestMs`（致死轨迹中最早越限时刻）、
    `intervalMs`（所在线性段）、`pointId/channel/error/limit/reason` 与被杀前缀数。
    内置断言夹具中该时刻手算为 400ms。
  - `prefixes_exist_but_not_closed`（**仍有前缀但不闭合**）：存在全程守限的前缀
    （`alivePrefixCount>0`），但没有一条能在圈末同时回初始码与初始光；给出最佳前缀的
    `finalCode/codeClosed/maxLightDiff/lightClosed/reasons`。内置夹具构造了“返回刻唯一许可
    时刻过晚 + τ=400ms”，最佳光差 ≈0.226。

## 回读验单（`domain/reel/readback.js`）

先校验**下载指令**与**实收记录**，异常代码：

| code | 含义 |
| --- | --- |
| `wrong-time` / `command-time-mismatch` / `refresh-gap` | 指令错时：非整数/越周期/不符整数毫秒许可格或许可时刻表/与下载时刻不一致/间隔不足 |
| `image-not-on-ticket` | 超出本机该刻图单；含“同一时刻换成该机只获准在别的刻使用的图”（`licensedTimesMs` 列出获准刻） |
| `duplicate` | 同机同刻重复（重复条目不参与指令匹配，避免噪声） |
| `unknown-device` / `unknown-image` / `uncommanded-record` | 引用未知设备/无位图/实收了未下载条目 |
| `command-count-exceeded` / `readback-count-exceeded` / `tick-image-cap` | 每机 >8 次或每刻 >4 图 |

异常按 `(时间, 设备序, 优先级[错时=1, 图单=2, 重复=3, 上限=4], 代码)` 排序，
`firstAnomaly` 即题目要求的“最早异常的设备、时间和原因”，结论 `rejected` 并拒验；
`anomalies` 保留全量清单。

无异常时按**实收记录**重放：

- 记录即实际收到的目标码流；与下载指令缺失的对应项列入 `missingReceipts`（漏收/漏指令），
  设备沿用上一次目标码，斜坡/实际光继续随时间演进（`collapseEvents` 同码折叠、不重启过渡）。
- 计算单照守限、逐探针曝光、两机码/光闭环、固定与最优相机窗口。
- 三态结论：
  - `rejected`：记录/指令异常，拒验（不进入发光签单）；
  - `not-signed`：记录合法但越限或闭环失败（包括“码已回初态、光未回初态”），附 `reasons`；
  - `signed`：单照全程守限且两机码与光均回初态，方可签单。

## 模块索引

| 文件 | 职责 |
| --- | --- |
| `domain/reel/workorder.js` | 工单归一化/校验、刷新许可、刻图单解析、几何命中、初始光场 |
| `domain/reel/trajectory.js` | 渡亮分段、统一单元格剖分、误差扫描/最早越限、积分、毫秒增量、全机闭环光场 |
| `domain/reel/probes.js` | 单照/搭接点分类 |
| `domain/reel/audit.js` | 指令→有效事件、单照守限审计、闭环报告 |
| `domain/reel/camera.js` | 窗口均值、固定窗口评估、跨圈穷举最优窗口 |
| `domain/reel/solve.js` | 分层前缀求解、两支无解诊断、机间组合选优 |
| `domain/reel/readback.js` | 指令/回读校验、最早异常、实收计算与签单裁决 |
| `domain/reel/exporter.js` | 逐机指令 JSON/CSV、BMP 图、Markdown 报告 |
| `domain/reel/demo-order.js` | 内置双光机样例工单（复用 demo 仿射/转光与烘焙链路） |
| `tools/reel.js` | CLI：demo/plan/verify/camera/selftest |
| `tools/reel-check.js` | 11 组断言（`npm run reelcheck`） |

## 自检覆盖（`tools/reel-check.js`）

1. A 分支：大步阶 + 紧限，全部前缀在 400ms 单照点失效；
2. B 分支：守限前缀存在但返回斜坡圈末未完成（光差 ≈0.226）；
3. 干净实收签单，且 soloA 通道周期曝光手算 = 400 线性光·ms；
4. 同机同刻重复 → 最早 `duplicate`；
5. 跨刻用图（hot 仅在 400 刻获准却在 800 刻实收）→ `image-not-on-ticket`；
6. 错时（403ms 破坏 5ms 格且与指令 400ms 不符）→ 时序类最早异常；
7. 跨设备多故障按时间取最早（乙@400 重复先于甲@800 跨图）；
8. 漏收返回指令 → 甲延续 hot，码不闭合，`not-signed`；
9. 码回初态但 τ=400 晚返回致圈末光差 ≈0.26 → 不得签单；
10. 相机穷举最优窗口指标不劣于整圈窗口；
11. 内置样例端到端：方案可行、干净签单、重复/跨图拒验、漏收不签。

既有 `npm run check` 的 10 组拼幕校光检查与 `npm run build` 对全部 JS 的语法检查均保持通过。
