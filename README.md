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

## 折幕选装记录

两片直边相接折幕的四角透视选装、代价优化、折线同投影、像素中心争用裁决，以及点测/预览/BMP 交付位于 `domain/fold/`。

```sh
npm run check:fold   # 镜像校样与双机左右格等验收断言
npm run check:all    # 原平幕检查 + 折幕检查
npm run build
npm start            # 打开 http://127.0.0.1:8080/fold.html
```

命令行求解示例：

```sh
node tools/fold-solve.js examples/fold/two-machine-tie.json --out /tmp/fold-out
```

输入格式、边界规则、无解分类和题面情节映射见 [FOLD_SELECTION.md](FOLD_SELECTION.md)。原有平幕合成、取样、视图和 BMP 功能保持不变。

业务规则与可重跑的样例检查见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。
