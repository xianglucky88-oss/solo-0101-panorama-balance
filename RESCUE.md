# 拼幕备机救援与同步旁测签收

`domain/rescue/` 实现题面中的两类联动决策：

1. **规划**：在工单放行的备机开关与共享烧录码组合中，先最小化计划开启备机数，再最小化救援区全部幕点、全部通道的最大偏差；无可行方案时保留原机状态并给出不可行幕点约束核心。
2. **验收**：以实交 BMP、工单固定的原机状态和同步旁测记录为准，枚举所有旁测相容的备机开关组合；分别列出必开、必关、不可分辨机器及可复核开法；无解释则拒验并给旁测核心，任一相容开法越限则暂缓，全部合规才签收。

## 快速运行

内置合成示例包含 1 台仍亮原机、1 台故障原机、2 台备机、BMP、避扰区、救援区和旁测：

```sh
npm run rescue:example
node tools/rescue.js analyze examples/rescue/ticket.json \
  --out examples/rescue/out --strict
```

产物：

- `report.md`：中文签收报告；
- `report.json`：完整逐点、逐配置、逐机器结果；
- `plan-bmp/<备机ID>.bmp`：求解得到的计划 BMP。示例中 `BAK-A` 的计划 BMP 与实交 `bak-a.bmp` 字节一致。

只运行内置规则测试：

```sh
npm run check:rescue
npm run check -- rescue
```

CLI 也支持分阶段命令：

```sh
node tools/rescue.js plan   <工单.json> --out out/plan
node tools/rescue.js accept <工单.json> --out out/accept
node tools/rescue.js analyze <工单.json> --out out
```

不加 `--strict` 时，分析成功完成即退出 0；加 `--strict` 后只有最终 `signed` 退出 0，`deferred`/`rejected`/`no-plan` 退出非零。

## 工单格式

最小规范字段如下。BMP 路径相对于工单 JSON 所在目录；也可以直接内联 `rgb` 数组或 `panel`/`pixels`。

```json
{
  "version": 1,
  "width": 16,
  "height": 8,
  "comparisonSpace": "linear-255",
  "normal": { "path": "normal.bmp" },
  "reference": { "path": "reference.bmp" },
  "failedMachines": ["ORIG-F"],
  "originalMachines": [
    {
      "id": "ORIG-A",
      "state": "on",
      "bmp": "orig-a.bmp",
      "width": 16,
      "height": 8,
      "transform": [16, 0, 0, 8, 0, 0],
      "black": 0,
      "range": 1,
      "gamma": 1
    }
  ],
  "backupMachines": [
    {
      "id": "BAK-A",
      "bmp": "bak-a.bmp",
      "width": 8,
      "height": 4,
      "transform": [16, 0, 0, 8, 0, 0],
      "black": 0.002,
      "range": 1,
      "gamma": 1,
      "permissions": {
        "channels": [0],
        "codes": [0, 40, 80, 120, 160, 200, 255],
        "devicePixels": [{ "x": 4, "y": 0 }, { "x": 5, "y": 0 }]
      }
    }
  ],
  "zones": {
    "avoid": [
      {
        "id": "AVOID-LEFT",
        "region": [0, 0, 8, 8],
        "channels": [0, 1, 2],
        "tolerance": [2, 2, 2],
        "target": "normal"
      }
    ],
    "rescue": [
      {
        "id": "RESCUE-RIGHT",
        "region": [8, 0, 8, 8],
        "channels": [0, 1, 2],
        "tolerance": [2, 2, 2],
        "target": "reference"
      }
    ]
  },
  "measurements": [
    { "id": "M1", "point": [10, 2], "channel": 0, "low": 199, "high": 202 },
    { "id": "M2", "point": [2, 2], "channel": 0, "value": 200, "precision": 3 }
  ]
}
```

### 字段说明

- `comparisonSpace`：
  - `linear`（默认）：BMP 目标按现有 `linear(byte)` 转线性光，预测按投影机公式求和；
  - `byte`：预测线性光经 sRGB 编码后与目标字节比较；
  - `linear-255`：预测线性光乘 255，适合 `black=0,range=1,gamma=1` 的码域直算样例。
- `transform`：与原应用一致的 `[a,b,c,d,tx,ty]`，把设备归一化坐标 `(u=(x+0.5)/width, v=(y+0.5)/height)` 映射到幕面坐标；也支持 `{..., space:"pixel"}` 直接映射设备像素坐标。
- 区域支持：
  - 矩形 `[x,y,width,height]` 或 `{x,y,width,height}`；
  - 显式幕点 `{ "type": "points", "points": [[x,y], ...] }`；
  - 多边形 `[[x,y], ...]` 或 `{ "polygon": [...] }`。
- `tolerance` 可为标量、`[R,G,B]` 或 `{r,g,b}`；按每个区域实际 `channels` 逐通道取限差。
- `permissions.devicePixels` 是设备栅格坐标；`permissions.wallPoints` 是幕点坐标，会反算到设备像素。同一 `备机|设备像素|通道` 只有一个码变量，因此该设备像素覆盖的所有幕点必然烧录同一个码。
- 未出现在放行索引中的设备像素/通道在计划面板中保持 0；实交 BMP 审计会拒绝任何非零非法码或许可域外码值。
- 旁测读数：
  - `{low,high}` / `{min,max}` / `{interval:[a,b]}`：闭区间；
  - `{value}` + 顶层或条目 `precision`（小数位数，如 `3`，或直接给量化步长 `0.001`）：按统一登记精度扩展为舍入区间；
  - 不提供精度时，精确读数按单点严格相容处理。
- 机器状态支持中文/英文别名：`on/亮/开机/仍亮`、`off/关/关闭/无光/故障`、`unknown/不可分辨`。`failedMachines` 中的原机若未显式给状态，会固定为关闭。
- 顶层和嵌套字段还兼容题面中文别名，例如 `正常位图`、`参考画`、`故障机`、`可启备机`、`避扰区`、`救援区`、`旁测记录`、`限差`、`放行像素`、`许可码值`、`读数`/`闭区间`。

## 计算规则

### 光量

每台开启机器在幕点 `(x,y)`、通道 `c` 的贡献为：

```text
emission(code) = black + range * (code / 255)^gamma
```

关闭机器贡献 0；开启但烧录零码时仍计入 `black`。一个幕点的通道预测为所有投影命中机器贡献之和，再转换到工单比较空间。

### 规划优化

对每个备机子集按开启数从小到大枚举；对固定开关集合，将每个共享设备像素通道作为有限离散码变量进行带回溯的 CSP 搜索，并用“未分配变量可达区间”剪枝。

- 硬约束：避扰区每项 `|预测-正常画面| <= 逐通道限差`；救援区每项 `|预测-参考画| <= 逐通道限差`。
- 第一目标：最小 `Σ 备机开启数`。
- 第二目标：在最小开启数的所有组合中最小化 `max_{救援区幕点,通道} |预测-参考画|`。
- 全部门约束不可行时，用删除法求一个极小不可行约束核心；约束数量很小时还会尝试最小基数核心。报告中的核心项可直接定位到区域、幕点和通道。

### 旁测验收

对 `2^备机数` 个开关组合逐一计算全部旁测：

- 精确/量化读数和闭区间均使用闭区间相容判定；
- 仅保留同时满足全部旁测的配置；
- 对每个相容配置重新计算全部避扰/救援约束；
- 按机器统计 `must-on`、`must-off`、`indistinguishable`，并给出至少一个可复核的开/关见证配置；
- 旁测无相容配置时，求足以排除所有开关解释的旁测核心，结论为 `rejected/拒验`；
- 有相容配置但任一配置越限时，输出 `holdItems`（配置 ID、开关状态、区域、幕点、通道、目标、预测、限差、超出量），结论为 `deferred/暂缓确认`；
- 实交 BMP 缺文件、尺寸错误、非放行位置非零或码值越域，结论为 `rejected/拒验`；
- 其余情况结论为 `signed/签收`。

## 编程接口

```js
import { analyzeRescue, planRescue, acceptRescue } from './domain/rescue/index.js';
import { loadRescueTicket, analyzeRescueFile } from './domain/rescue/ticket-file.js';

const { ticket } = await loadRescueTicket('./examples/rescue/ticket.json');
const analysis = analyzeRescue(ticket);
console.log(analysis.overall.verdict); // signed | deferred | rejected | no-plan
const byFile = await analyzeRescueFile('./examples/rescue/ticket.json');
```

核心返回字段：

- `analysis.plan`：规划结论、目标值、开关、码分配、逐点约束结果、共享像素；
- `analysis.plan.unsatCore`：无方案时的不可行幕点约束；
- `analysis.acceptance.compatibleConfigurations`：全部旁测相容开法摘要；
- `analysis.acceptance.classification`：必开/必关/不可分辨及见证；
- `analysis.acceptance.measurementCore`：旁测无解释时的排除项；
- `analysis.acceptance.holdItems`：暂缓证据；
- `analysis.acceptance.deliveryAudit`：实交 BMP 与放行规则审计。

## 已验证场景

`tools/rescue-check.js` 覆盖：

- 24/32 位 BMP 解码及多行填充往返；
- 一个设备像素覆盖多个幕点时共用同一码；
- 最小备机数与救援最大偏差目标；
- 共享码冲突时的不可行幕点核心；
- 宽区间同时容纳开/关且全合规时签收；
- 相容关机配置越限时暂缓并保留证据；
- 精确读数、统一精度量化、必开/必关分类；
- 两条分别支持开/关的旁测合起来无解释时的核心；
- 非法许可码拒验；
- CLI 读取 BMP 工单并写出 `report.json`/`report.md`/计划 BMP 的端到端路径。
