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

## 备机救援与旁测签收

新增 `domain/rescue/` 规则引擎与 `tools/rescue.js` CLI，覆盖工单最优备机开机/共享烧码规划、无方案约束核心、实交 BMP 放行审计、同步旁测区间相容、必开/必关/不可分辨分类，以及签收/暂缓/拒验判定。完整工单格式和算法说明见 [RESCUE.md](RESCUE.md)。

```sh
npm run check:rescue
npm run rescue:example
node tools/rescue.js analyze examples/rescue/ticket.json --out examples/rescue/out --strict
```

`npm run check` 也会执行新增的 `rescue` 自检。
