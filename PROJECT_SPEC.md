# 拼幕校光 · 产品规格

展演工程师导入总幕图案与投影设备足迹，将两块平面投影重叠处的线性光通量按边缘权重和设备极限分配，输出设备栅格和合成误差。

## 输入和产物

`version` 为 1。`width`、`height` 与交错 `rgb` 数组定义目标幕面。每台 `projectors` 设备提供 ID、像素尺寸、二维仿射 `transform`，以及 `feather`、`black`、`range`、`gamma`。

切换合成、目标、误差和覆盖视图。点击幕面取样以核对哪些设备贡献了线性光，再下载各设备的 BMP 栅格。

## 模块

- `domain/` 保存应用规则与业务计算。
- `core/` 负责基础输入校验。
- `ui/` 负责读写页面、预览与下载。
- `server/` 提供静态文件访问。
- `tools/` 负责构建和有界样例检查。

## 业务检查

| 项目 | 命令 | 可观察结果 |
| --- | --- | --- |
| 导入目标及设备 | `npm run check -- load` | 接受样例两台光机，拒绝长度不符的目标 RGB。 |
| 安装投影 | `npm run check -- projection` | 退化仿射无法标定，样例接边探针能查到两台设备。 |
| 独立覆盖 | `npm run check -- solo` | 靠外探针只能收到一台光机。 |
| 重叠光分配 | `npm run check -- overlap` | 接边样点两台光相加，各通道与目标差小于 0.06。 |
| 叠加黑位 | `npm run check -- blackout` | 黑目标无法消去设备黑位，样例重叠探针仍有 0.043 的线性光。 |
| 设备亮度上限 | `npm run check -- limit` | 单设备区域的白目标受设备上限约束。 |
| 未覆盖区 | `npm run check -- gaps` | 撤掉一台设备后报告未覆盖像素，右侧外区没有光源。 |
| 合成误差汇总 | `npm run check -- residual` | 样例重建有非零且受控的误差，覆盖画幅尺寸吻合。 |
| 幕面取样地址 | `npm run check -- probe` | 有效坐标返回目标颜色，无效坐标触发错误。 |
| 设备 BMP 交付 | `npm run check -- export` | BMP 签名和设备宽度与生成的栅格相符。 |
| 双眼镜字幕烧录校样 | `npm run check -- subtitle` | 贴签互换下唯一辨认头一↔乙、头二↔甲；唯一达标共用码为后列左格满码＋右格满码，复算全部命中；对换首枚左格使头一右红为 1/2 且偏差 1/4 超差；去掉第二闪图报待辨认（两解），头二末读数改 3/4 报校验不符（零解），删右格绿贡献后可辨认但烧录无解；逐机 BMP 回读码集一致，普通校光检查照旧。 |

`npm run check` 会执行表中所有检查。样例覆盖当前交付的生产入口，全面的设备、平台和性能测试仍待展开。

## 双眼镜字幕烧录

`domain/subtitle.js` 提供 `identifyHeads`、`solveBurn`/`runSubtitlePipeline`、`readbackReport`、`subtitleDeliveries`/`readMachineBmp` 与容差/分数格式化；`domain/subtitle-proof.js` 是题目校样素材及三种变异；`tools/subtitle-scenarios.js` 锁定全部可观察结论，`tools/subtitle.js` 运行校样并把逐机 BMP 与 `subtitle-proof-report.json`/`.md` 写入 `output/subtitle/`。页面 `ui/subtitle.js` 在 `index.html` 的校样面板中呈现同一流水线。裁决三态为：唯一双射 `identified`（已辨认）、多解 `ambiguous`（待辨认）、零解 `mismatch`（校验不符）；烧码无共用达标集时 `no-solution`（烧录无解、停交）。
