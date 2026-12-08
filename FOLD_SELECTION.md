# 折幕选装记录

本目录对应的实现为两片直边相接折幕提供四角透视备选、代价最小化、折线一致性、像素中心争用裁决，以及点测、预览和 BMP 交付。原“拼幕校光”平幕功能与 `npm run check` 的十项检查保持不变。

## 运行与验证

```sh
npm run check:fold     # 题面验收情节的可重跑断言
npm run check:all      # 原平幕十项 + 折幕十项
npm run build          # 语法检查并复制浏览器资源
npm start              # 打开 http://127.0.0.1:8080/fold.html
```

命令行也可直接求解 JSON，并写出 `selection.json` 与各设备 BMP：

```sh
node tools/fold-solve.js examples/fold/two-machine-tie.json --out /tmp/fold-out
node tools/fold-solve.js examples/fold/mirror-relaxed-far.json --out /tmp/fold-mirror-out
```

浏览器页面 `/fold.html` 内置“镜像校样四份右片”“去掉远端要求”“双机左右格”三组样例，可编辑 JSON、查看位图预览、点击像素点测并下载 BMP。

## 坐标与地址规则

- 设备像素坐标和幕格坐标都以格的整数边界为界：第 `(x,y)` 格占据 `[x,x+1) × [y,y+1)`，格心为 `(x+0.5,y+0.5)`。
- 幕格中心经所签的 `幕片→设备` 透视投到设备坐标后，必须落在 `[0,width) × [0,height)`；随后按 `floor` 取得设备像素。
- 投影值恰好是整数边界时，归从该整数开始的格/像素；等于画幅上界 `width` 或 `height` 时没有地址。
- 四角对应定义唯一的有限可逆平面透视。实现用四个射影标架点构造单应，接受负向/镜像映射，也不要求四角全部落在画幅内。

## 输入结构

核心求解器 `solveFoldSelection(input)` 以“选择槽 `groups`”为枚举单位，每个槽恰好选择一份候选记录：

```json
{
  "version": 1,
  "panels": [
    { "id": "L", "order": 0, "cols": 6, "rows": 8,
      "foldEdge": { "a": [0, 0], "b": [0, 8] } },
    { "id": "R", "order": 1, "cols": 6, "rows": 8,
      "foldEdge": { "a": [0, 0], "b": [0, 8] } }
  ],
  "required": [
    { "panel": "L", "x": 0, "y": 3 },
    { "panel": "R", "x": 5, "y": 3 }
  ],
  "devices": [
    { "id": "P", "order": 0, "width": 13, "height": 8 }
  ],
  "groups": [
    { "id": "R-records", "candidates": [
      {
        "id": "R4",
        "device": "P",
        "panel": "R",
        "cost": 4,
        "corners": [
          { "device": [6.5, 0], "panel": [0, 0] },
          { "device": [12.5, 0], "panel": [6, 0] },
          { "device": [12.5, 8], "panel": [6, 8] },
          { "device": [6.5, 8], "panel": [0, 8] }
        ]
      }
    ] }
  ],
  "targets": [
    { "panel": "R", "rgb": [18, 18, 18] }
  ]
}
```

`corners` 也接受 `[[dx,dy,px,py], ...]`、`[{from:[...],to:[...]}]` 或 `deviceCorners/panelCorners` 两种写法。代价必须是非负整数。

另有两种贴近登记台账的简写：

1. `devices[].records`：每台设备是一个选择槽，数组中的 `甲-L`、`甲-R` 等是该设备的备选记录；双机左右格验收使用这种形式。
2. `devices[].registrations: [{ panel, candidates: [1..4 份记录] }]`：默认每个 `(设备,幕片)` 登记槽各选一份；设置 `"selectionUnit":"device"` 时则把一台设备的全部登记作为同一设备槽的备选。

## 选择与裁决

1. 对每份候选构造 `设备→幕片` 与逆透视；退化、非有限或不可逆的候选记为单机不合格。
2. 枚举所有槽的组合，计算每份必照格中心是否获得设备像素地址。
3. 对同一设备的多个幕片映射枚举设备像素中心，按 `设备像素中心→幕片格` 建立归片关系。
4. 同一设备的双片折线端点投影必须构成同一条直线；否则记 `fold-projection-mismatch`。
5. 两个幕片争用同一设备像素中心时：
   - 该中心必须位于共同折线段上，且两条折线投影一致；
   - 允许的折线中心归 `panels[].order` 更小的登记靠前幕片；
   - 其余争用输出 `{deviceId, pixel, panels, claims:[{panelId,cell}]}`，组合不可签。
6. 在所有可行组合中最小化总复测代价；同分按 `(设备登记序, 幕片序, 候选登记序)` 排序后的最小备选序列取优。

无解结果区分：

- `no-device-combination`：存在选择槽/单机没有任何有限可逆的合格候选；
- `coverage-incomplete`：候选透视均可读，但没有组合覆盖全部必照格，返回缺失格；
- `contention`：覆盖完整的组合被非允许争用或折线不一致阻断，返回设备、幕片和格。

## 点测、预览与下载

- `probeFoldCell(input, result, panelId, x, y)`：用所签对应核对必照格中心的设备地址。
- `probeFoldDevicePixel(input, result, deviceId, x, y)`：点测设备位图像素中心，返回归片、幕格和取图 RGB。
- `buildFoldBitmaps(input, result)`：逐设备遍历像素中心，经所选透视映回幕片格并取目标图；无归属像素为黑，折线争用按靠前片裁决。
- `encodeFoldBmp(bitmap)`：复用原 BMP 编码，输出 `BM` 签名、设备宽高和自下而上的 24 位 BMP。
- `/fold.html` 的预览画布、点击点测和下载按钮全部使用上述同一所选结果。

## 题面验收情节

`tools/fold-check.js` 把题面最后一段固化为十组断言：

| 题面情节 | 可观察结果 |
| --- | --- |
| 整数边界规则 | `addressIndex(2,4)=2`、`addressIndex(4,4)=null`，近零负坐标归一到 0 |
| 镜像允许 | 反向四角对应得到有限可逆透视，中心映射符合镜像坐标 |
| 双机初始 | 甲右代价 2、乙左代价 0 的交叉组合总代价 2，选择 `甲-R`、`乙-L`；两机只照左的零代价组合缺右格 |
| 撤甲右 | 仅剩 `甲-L + 乙-R`，右片选择 `乙-R`，总代价 5 |
| 同费同分 | 甲、乙右片同费 2 时，按设备/幕片顺序选择 `甲-L + 乙-R` |
| 镜像右片四份 | 第 1 份折线端点对齐；第 2 份在设备像素 `(2,3)` 争格心，诊断含 `L:4,3` 与 `R:1,2`；第 3 份缺 `R:5:3`；第 4 份全达标并被选 |
| 跨折细亮条 | 第 3 份去掉远端要求后被选；实收 BMP 第 3 行在折缝两侧 `x=5..8` 均为亮条，折线像素 `(6,3)` 归左片 |
| 单机不合格 | 三点共线的四角记录返回 `no-device-combination` |
| 全局照不齐 | 有效透视但远端格投影出画幅，返回 `coverage-incomplete` 和缺失格 |
| 争用无解 | 仅保留争格心右记录时返回 `contention`，指出设备 `P`、幕片 `L/R` 和双方格 |

镜像样例中的具体坐标和未在题面给出的候选代价是为把自然语言验收情节变成可执行回归而构造的最小数据；真实台账可直接替换 `examples/fold/` 或页面 JSON。
