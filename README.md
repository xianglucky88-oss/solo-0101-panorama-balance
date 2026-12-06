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

## 双眼镜字幕烧录（校样）

在普通拼幕校光之外，`domain/subtitle.js` 实现双读数头的字幕烧录流水线：

1. **辨认**：`identifyHeads(job)` 按各闪图读数、容差与两型号参考读数枚举全部头—型号双射。唯一解为 `identified`（已辨认），两解为 `ambiguous`（待辨认），零解为 `mismatch`（校验不符）。
2. **烧码**：`solveBurn(job)` 用认出的映射，以型号区分零码底光与各设备格通道的逐码增量（单码可同时影响多点多通道），枚举“每格通道选一码”的共用码集，要求两头在同一套码下逐头、逐幕点、逐线性 RGB 满足目标容差（未列通道按零且无容差）。无解即停交；唯一/全部达标码由 `solutions` 返回。
3. **逐机 BMP**：`subtitleDeliveries(job, result)` 把每台机器（格）的码块栅格用 `domain/bitmap.js` 编码为 24 位 BMP；`readMachineBmp` 可回读码块电平还原实烧码。
4. **回读超差**：`readbackReport(job, mapping, burnedAssignment)` 按认出的型号复算未裁光量（底光+增量线性相加，不做裁切），逐头逐点逐通道给出偏差与超差项。

标准校样数据在 `domain/subtitle-proof.js`：两闪图甲/乙红参考 `(1/2,1/4)`、`(1/2,3/4)`、容差 `1/16`，两头贴甲乙却分别读乙甲；唯一达标码为“后列左格满码 + 右格满码（首枚左格零码）”。

```sh
npm run check -- subtitle   # 运行校样九项断言（含四种变异裁决与 BMP 回读）
npm run subtitle           # 同上，并向 output/subtitle/ 写逐机 BMP、JSON 与 Markdown 报告
```

页面底部「双眼镜字幕烧录 · 校样」面板可直接运行校样、查看辨认/烧码/复算表、下载两台机器的 BMP，并模拟“对换左格码”的回读超差报告。普通校光的既有流程与十项检查保持不变。
