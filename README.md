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

## 双光机循环走片校样

在拼幕校光的装机仿射与线性转光关系之上，新增循环走片校样引擎（`domain/reel/`、`tools/reel.js`、`tools/reel-check.js`）：按工单排定每机最多 8 次整数毫秒刷新指令与每刻最多 4 图，按本机实测渡亮时间做线性过渡仿真，守单照点逐通道误差限与圈末码/光双闭环，穷举可跨圈相机窗口以最小化各搭接点各通道实际与目标平均光的最大绝对差，并对回读实收记录做最早异常定位与签单裁决；无解时区分“单照区最早让全部首圈前缀失效”与“仍有前缀但不闭合”。

```sh
npm run reelcheck   # 11 组校样引擎断言
npm run reeldemo    # 生成 reel-out/ 逐机指令、BMP 图与全套验单
node tools/reel.js plan <工单.json> [输出目录]
node tools/reel.js verify <工单.json> <指令.json> <实收记录.json> [输出目录]
```

工单/指令/实收 JSON 契约、物理模型与诊断口径见 [REEL_PROOF.md](REEL_PROOF.md)。
