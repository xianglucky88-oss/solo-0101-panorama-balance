# 拼幕校光

展演工程师导入总幕图案与投影设备足迹，将两块平面投影重叠处的线性光通量按边缘权重和设备极限分配，输出设备栅格和合成误差。

## 启动

需要 Node.js 22 与 npm。项目使用原生 JavaScript、HTML、CSS，构建直接复制浏览器资源，无需安装 npm 依赖。

```sh
npm run build
npm run check
npm start
```

打开 `http://127.0.0.1:8080`。端口冲突时可以执行 `PORT=8081 npm start`。如需从其他机器访问，请按部署环境设置 `HOST`。

```sh
docker build -t panorama-balance .
docker run --rm -p 127.0.0.1:8080:8080 panorama-balance
```

Docker 构建需要本地已有 `node:22-bookworm` 镜像或能从镜像仓库拉取它。

## 使用

切换合成、目标、误差和覆盖视图。点击幕面取样以核对哪些设备贡献了线性光，再下载各设备的 BMP 栅格。「JSON 素材」中可编辑示例数据，也可上传同结构 JSON 后应用。

`version` 为 1。`width`、`height` 与交错 `rgb` 数组定义目标幕面。每台 `projectors` 设备提供 ID、像素尺寸、二维仿射 `transform`，以及 `feather`、`black`、`range`、`gamma`。

业务规则与可重跑的样例检查见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。

## 共享源光机接线交件（校样工单）

针对“至多三路定尺寸源、四台光机、每机两种许可接法、同源像素跨接收器共用 RGB”的接线交件题，新增无依赖的 Node ESM 引擎与校样套件：

```sh
npm run wiring
```

- 引擎模块：`wiring/rat.js`（精确分数光度）、`wiring/bmp.js`（严格 24 位 BMP 读写）、`wiring/model.js`（左上坐标/窗口/逐行翻转映射与叠加取样）、`wiring/solver.js`（接法枚举 + 精确码分配 + 启用源最少选优）、`wiring/verify.js`（落盘接线与位图回读、许可/缺图/尺寸/超差/启用路数核验）、`wiring/orders.js`（题面校样与全部变异单）、`wiring/report.js`（中文报告）。
- 交件产物：`wiring-delivery/`，含原工单 `order.json`、实际接线 `wiring.json`、逐路 `sources/P.bmp`（6×4）与 `sources/Q.bmp`（4×4 全黑）、`readback.json`、`proof-report.json` 和 `REPORT.md`；`cases/` 下是 11 个题面场景（后两格全满、C 镜像违规、Q 5×4 尺寸不符、删 Q 缺图、B 不镜像须启 P/Q/R、取消 A 接 R 无解停交、红目标 7/4 与 1 两单及跨单复验）的真实建件与回读报告。
- 原工单结论：A→P 正常、B→P 逐行镜像、C→Q 正常，只启用 P、Q 两路；P 窗口首行前两格与后两格之一写满红（实交为窗口 m0,m1,m2 满、m3 零），全幕 80 格精确达标、最大偏差 0。
- `npm run wiring` 末尾会顺带运行 `tools/workflow.js`，保证 [PROJECT_SPEC.md](PROJECT_SPEC.md) 表中的普通校光 10 项检查照旧全部通过。
