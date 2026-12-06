# 共享源光机接线交件 · 校样核验报告

> 坐标自左上计；幕格中心取样；24 位 BMP 实读回算；光度用含零码黑位的未裁线性光（精确分数，无容差）。

## 0. 总结论

- **原工单已交件并回读确认：✅ 通过**。选定接线 A→P(正常)，B→P(镜像)，C→Q(正常)；启用源 **2 路 [P、Q]**（最少）。
- 全幕 80 个指定格回读最大偏差 **0**；超差项 0。
- 变异/负例校样套件 **11/11** 断言符合题面预期：全部符合。
- 原有普通校光 `npm run check`（10 项）：✅ 全部 OK。

## 1. 工单参数

- 校样幕：10×8 格；容差：0（无容差）。
- 光机足迹：A 4×4@(0,0)，B 4×4@(2,0)，C 4×4@(6,0)，均无旋转。
- 源与窗口：P 6×4，窗口起点 (1,0)、4×4（覆盖源 x=1..4）；Q/R 均 4×4 全窗。
- 许可接法：A=正常P/正常R；B=镜像P/正常Q；C=仅正常Q。
- 校光：零黑位、伽马一、满码增量 1/2；仅调各窗口首行，码值零或满（0/255）。
- 目标：首行 x=0..5 红=1/2；其余红与全部绿蓝=0。

## 2. 实际接线（wiring.json 回读）

| 光机 | 选定接法 | 许可审计 | 足迹（左上坐标，4×4） |
| --- | --- | --- | --- |
| A | P · 正常 | ✅ 许可内 | 幕格 x=0..3, y=0..3 |
| B | P · 逐行左右镜像 | ✅ 许可内 | 幕格 x=2..5, y=0..3 |
| C | Q · 正常 | ✅ 许可内 | 幕格 x=6..9, y=0..3 |

映射要点（首行）：A 正常把 P 窗口格 m0..m3 顺映到幕 x=0..3；B 逐行镜像把 P 窗口格 m3..m0 反映到幕 x=2..5；C 正常把 Q 格 m0..m3 映到幕 x=6..9。

## 3. 逐路 24 位 BMP 收码（从落盘文件解码）

### 源路 P：`sources/P.bmp`（声明 6×4，实读 6×4）

全图首行（y=0，从左到右）红码：0 255 255 255 0 0

窗口首行收码：<br>窗口格0→源(1,0) RGB=(255,0,0)<br>窗口格1→源(2,0) RGB=(255,0,0)<br>窗口格2→源(3,0) RGB=(255,0,0)<br>窗口格3→源(4,0) RGB=(0,0,0)

全图码普查（24 位三通道）：R: 码0×21，码255×3；G: 码0×24；B: 码0×24

### 源路 Q：`sources/Q.bmp`（声明 4×4，实读 4×4）

全图首行（y=0，从左到右）红码：0 0 0 0

窗口首行收码：<br>窗口格0→源(0,0) RGB=(0,0,0)<br>窗口格1→源(1,0) RGB=(0,0,0)<br>窗口格2→源(2,0) RGB=(0,0,0)<br>窗口格3→源(3,0) RGB=(0,0,0)

全图码普查（24 位三通道）：R: 码0×16；G: 码0×16；B: 码0×16

交付码形：P 窗口首行为 `[满红, 满红, 满红, 零红]`（前两格必满，后两格中取窗口 m2 一格写满；同分任选的另一种 `[满,满,零,满]` 同样达标）；Q 为全黑 4×4（C 仍接线启用，故计为一路）。

合规核对：每源可调像素 4（窗口首行）≤12；每通道实际码种 ≤2（含零）≤4；所有未圈像素均为显式零码。

## 4. 幕首行回读与超差核对

| 幕格 (x,0) | 目标 R | 回读 R | 偏差 | 达标 | 路径贡献（机器→源@源像素，收码 R，光 R） |
| --- | --- | --- | --- | --- | --- |
| (0,0) | 1/2 | 1/2 | 0 | ✅ | A→P@(1,0) 码255 光1/2 |
| (1,0) | 1/2 | 1/2 | 0 | ✅ | A→P@(2,0) 码255 光1/2 |
| (2,0) | 1/2 | 1/2 | 0 | ✅ | A→P@(3,0) 码255 光1/2<br>B→P@(4,0) 码0 光0 |
| (3,0) | 1/2 | 1/2 | 0 | ✅ | A→P@(4,0) 码0 光0<br>B→P@(3,0) 码255 光1/2 |
| (4,0) | 1/2 | 1/2 | 0 | ✅ | B→P@(2,0) 码255 光1/2 |
| (5,0) | 1/2 | 1/2 | 0 | ✅ | B→P@(1,0) 码255 光1/2 |
| (6,0) | 0 | 0 | 0 | ✅ | C→Q@(0,0) 码0 光0 |
| (7,0) | 0 | 0 | 0 | ✅ | C→Q@(1,0) 码0 光0 |
| (8,0) | 0 | 0 | 0 | ✅ | C→Q@(2,0) 码0 光0 |
| (9,0) | 0 | 0 | 0 | ✅ | C→Q@(3,0) 码0 光0 |

其余行（y=1..7）全部指定格回读 RGB=0：y=1..3 由各机窗口非首行零码贡献 0，y=4..7 无足迹覆盖。

## 5. 启用源最少性（候选接线穷举）

| 接线枚举序 | 接线 | 启用源 | 可行 | 不可行原因摘要 |
| --- | --- | --- | --- | --- |
| 0 | A→P(正常) \| B→P(逐行镜像) \| C→Q(正常) | [P,Q] | ✅ | — |
| 1 | A→P(正常) \| B→Q(正常) \| C→Q(正常) | [P,Q] | ❌ | R 通道 8 变量穷举 256 组无解；首违例 (0,0)R 实测0/目标1/2 |
| 2 | A→R(正常) \| B→P(逐行镜像) \| C→Q(正常) | [P,Q,R] | ✅ | — |
| 3 | A→R(正常) \| B→Q(正常) \| C→Q(正常) | [Q,R] | ❌ | R 通道 8 变量穷举 256 组无解；首违例 (0,0)R 实测0/目标1/2 |

结论：C 只能接 Q，故 Q 必启用；B 若正常接 Q，则 Q 首行须为满红才能供幕 x=2..5 的 1/2，而同一 Q 像素经 C 又把 1/2 送到幕 x=6..9（目标 0），矛盾，故 B 只能镜像接 P。此时 A 接 P 得 2 路 [P,Q]（重叠格 x=2,3 由两个不同 P 像素各贡献 1/2，恰好只允许后两格中一格满）；A 改接 R 虽可行但须 3 路 [P,Q,R]。按“启用源最少”选定 A→P。

## 6. 题面校样变异场景（均为真实建件→落盘→回读）

| # | 校样场景 | 核验结论 | 断言 |
| --- | --- | --- | --- |
| 1 | 原工单：最少源 [P,Q] 接线并交件回读<br>`00-base-delivery` | 通过确认（PASS_CONFIRM） | ✅求解成功<br>✅选定接线 = A→P正常 / B→P镜像 / C→Q正常<br>✅启用源恰为 [P,Q]（最少 2 路；C 强制 Q）<br>✅回读判定 accepted=true<br>✅80 个指定格零超差<br>✅最大精确偏差为 0<br>✅三条接法全部在许可列表内<br>✅P/Q 位图存在且尺寸与定尺寸一致<br>✅BMP 签名 BM（sources/P.bmp）<br>✅24 位（偏移28=24，sources/P.bmp）<br>✅未压缩 BI_RGB（sources/P.bmp）<br>✅宽度=6（sources/P.bmp）<br>✅高度=4（sources/P.bmp）<br>✅BMP 签名 BM（sources/Q.bmp）<br>✅24 位（偏移28=24，sources/Q.bmp）<br>✅未压缩 BI_RGB（sources/Q.bmp）<br>✅宽度=4（sources/Q.bmp）<br>✅高度=4（sources/Q.bmp）<br>✅P 窗口首行前两格必满红<br>✅P 后两格恰有一格满红（题面允许任一）<br>✅Q 为全黑（仅码 0）但随 C 接线启用<br>✅每源可调像素 4 ≤ 12、码种 ≤ 4（含零）<br>✅幕 (2,0)/(3,0) 回读红均为 1/2（两像素各半光相加）<br>✅幕 (6,0) 经 C→Q 回读红为 0（共享 Q 不泄漏）<br>✅穷举确认存在 3 路 [P,Q,R] 备选但最少解为 2 路 |
| 2 | 把 P 后两格都写满回读：幕 2、3 红为 1 而其余达标<br>`01-both-last-full` | 拒绝确认（REJECT_CONFIRM） | ✅核验结论为拒绝确认<br>✅拒绝原因全部为 TOLERANCE（许可/文件均正常）<br>✅超差项恰为 (2,0)R、(3,0)R<br>✅幕 2、3 回读红均为 1<br>✅目标 1/2、偏差 1/2<br>✅其余 78 格全部达标<br>✅(2,0) 两条贡献各为满码半光 1/2（A 读 P(3,0)、镜像 B 读 P(4,0)） |
| 3 | C 改镜像接 Q：光仍相等，但接法不许可须报违规<br>`02-c-mirror-illegal` | 拒绝确认（REJECT_CONFIRM） | ✅核验结论为拒绝确认<br>✅报出 LICENSE_NOT_ALLOWED 且指明 C→Q 镜像<br>✅许可审计中 C 不许可、允许列表仅 Q@正常<br>✅光度仍全部达标（Q 全黑，镜像等光）<br>✅文件审计正常（P/Q 尺寸相符） |
| 4 | 换 Q 为 5×4 全黑位图：尺寸不符须指明 Q 并拒绝确认<br>`03-q-size-5x4` | 拒绝确认（REJECT_CONFIRM） | ✅核验结论为拒绝确认<br>✅报出 SOURCE_SIZE_MISMATCH 且指明 Q 与 4×4→5×4<br>✅文件审计记录声明 4×4、实读 5×4、sizeMatch=false<br>✅无许可违规 |
| 5 | 删除 Q 位图：缺图须指明 Q 并拒绝确认<br>`04-q-missing` | 拒绝确认（REJECT_CONFIRM） | ✅核验结论为拒绝确认<br>✅报出 SOURCE_MISSING 且指明 Q/sources/Q.bmp<br>✅文件审计 Q exists=false<br>✅P 仍可正常解码 |
| 6 | 原工单改 B 接 P 不镜像：求解须启 P/Q/R 三路并回读达标<br>`05-b-normal-p` | 通过确认（PASS_CONFIRM） | ✅求解成功<br>✅启用源为 [P,Q,R] 三路<br>✅接线为 A→R正常、B→P正常（不镜像）、C→Q正常<br>✅落盘回读 accepted=true 且零超差<br>✅三条接法均许可<br>✅A→P 与 B→P 不镜像的组合被精确证明无解（共享 P 像素方程矛盾）<br>✅唯一可行接线即 3 路 [P,Q,R] |
| 7 | 在 05 基础上取消 A 接 R：无解，停交并留 NO_SOLUTION<br>`06-no-a-r-no-solution` | 求解结论（NO_SOLUTION_STOP） | ✅求解器判定无解 ok=false<br>✅A 仅 P 后共 2 条候选（B=P正常 或 B=Q正常），全部不可行<br>✅原 05 场景的制胜结构 A→P/B→P正常 在此被证伪（共享 P 像素矛盾）<br>✅按“无解停交”不产出 wiring.json 与 sources/<br>✅NO_SOLUTION.json 已留档可复查 |
| 8 | 恢复原接法·仅验首行2·红目标 7/4（A/B 黑位1/8 增量3/4，绿蓝1/4）<br>`07-variant-order1-red-7-4` | 通过确认（PASS_CONFIRM） | ✅求解成功<br>✅锁定原接法被采用<br>✅仅启用 P/Q 两路<br>✅本单回读 accepted=true<br>✅(2,0) 红回读恰为 7/4<br>✅(2,0) 绿/蓝回读恰为 1/4（零码黑位叠加）<br>✅零超差<br>✅两条 A/B 路径贡献与码形自洽 |
| 9 | 恢复原接法·仅验首行2·红目标 1（A/B 黑位1/8 增量3/4，绿蓝1/4）<br>`08-variant-order2-red-1` | 通过确认（PASS_CONFIRM） | ✅求解成功<br>✅锁定原接法被采用<br>✅仅启用 P/Q 两路<br>✅本单回读 accepted=true<br>✅(2,0) 红回读恰为 1<br>✅(2,0) 绿/蓝回读恰为 1/4（零码黑位叠加）<br>✅零超差<br>✅两条 A/B 路径贡献与码形自洽 |
| 10 | 第一单实交件复验第二单：应报红 7/4 而超差<br>`09-crosscheck-v1-artifact-vs-order2` | 拒绝确认（REJECT_CONFIRM） | ✅跨单复验结论为拒绝确认<br>✅唯一超差为 (2,0)R：回读 7/4、第二单目标 1<br>✅偏差为 3/4<br>✅绿蓝仍达标 1/4<br>✅接线许可与文件尺寸按第二单审计仍全部正常（超差纯属目标不同） |
| 11 | 反向补充：第二单实交件复验第一单目标 7/4 同样超差<br>`10-crosscheck-reverse` | 拒绝确认（REJECT_CONFIRM） | ✅反向跨单也判拒绝<br>✅(2,0)R 实测 1、目标 7/4、偏差 3/4 |

### 00-base-delivery — 原工单：最少源 [P,Q] 接线并交件回读

实际接线：A→P（正常）；B→P（镜像）；C→Q（正常）
P 窗口首行回读红码（窗口格 m0..m3）：[255, 255, 255, 0]；源全首行红码：[0, 255, 255, 255, 0, 0]
首行幕格回读红：x0..9 = [1/2, 1/2, 1/2, 1/2, 1/2, 1/2, 0, 0, 0, 0]
启用路数：2（P、Q）；接线选择数：3

- ✅ **求解成功**
- ✅ **选定接线 = A→P正常 / B→P镜像 / C→Q正常**：A:P:false,B:P:true,C:Q:false
- ✅ **启用源恰为 [P,Q]（最少 2 路；C 强制 Q）**：["P","Q"]
- ✅ **回读判定 accepted=true**：PASS_CONFIRM
- ✅ **80 个指定格零超差**：violations=0
- ✅ **最大精确偏差为 0**：0
- ✅ **三条接法全部在许可列表内**
- ✅ **P/Q 位图存在且尺寸与定尺寸一致**：[{"s":"P","actual":{"width":6,"height":4},"match":true},{"s":"Q","actual":{"width":4,"height":4},"match":true}]
- ✅ **BMP 签名 BM（sources/P.bmp）**
- ✅ **24 位（偏移28=24，sources/P.bmp）**
- ✅ **未压缩 BI_RGB（sources/P.bmp）**
- ✅ **宽度=6（sources/P.bmp）**：6
- ✅ **高度=4（sources/P.bmp）**：4
- ✅ **BMP 签名 BM（sources/Q.bmp）**
- ✅ **24 位（偏移28=24，sources/Q.bmp）**
- ✅ **未压缩 BI_RGB（sources/Q.bmp）**
- ✅ **宽度=4（sources/Q.bmp）**：4
- ✅ **高度=4（sources/Q.bmp）**：4
- ✅ **P 窗口首行前两格必满红**：窗口首行红码=[255,255,255,0]
- ✅ **P 后两格恰有一格满红（题面允许任一）**：窗口首行红码=[255,255,255,0]
- ✅ **Q 为全黑（仅码 0）但随 C 接线启用**：[{"code":0,"count":16}]
- ✅ **每源可调像素 4 ≤ 12、码种 ≤ 4（含零）**
- ✅ **幕 (2,0)/(3,0) 回读红均为 1/2（两像素各半光相加）**：(2,0)=1/2 (3,0)=1/2
- ✅ **幕 (6,0) 经 C→Q 回读红为 0（共享 Q 不泄漏）**：0
- ✅ **穷举确认存在 3 路 [P,Q,R] 备选但最少解为 2 路**：可行接线=0:[P,Q] 2:[P,Q,R]

### 01-both-last-full — 把 P 后两格都写满回读：幕 2、3 红为 1 而其余达标

回读超差：幕(2,0)R 实测 1 / 目标 1/2 / 偏差 1/2；幕(3,0)R 实测 1 / 目标 1/2 / 偏差 1/2
幕首行 x0..9 回读红：[1/2, 1/2, 1, 1, 1/2, 1/2, 0, 0, 0, 0]

- ✅ **核验结论为拒绝确认**：REJECT_CONFIRM
- ✅ **拒绝原因全部为 TOLERANCE（许可/文件均正常）**：TOLERANCE,TOLERANCE
- ✅ **超差项恰为 (2,0)R、(3,0)R**：(2,0,R) (3,0,R)
- ✅ **幕 2、3 回读红均为 1**：(2)=1 (3)=1
- ✅ **目标 1/2、偏差 1/2**：target=1/2 delta=1/2
- ✅ **其余 78 格全部达标**
- ✅ **(2,0) 两条贡献各为满码半光 1/2（A 读 P(3,0)、镜像 B 读 P(4,0)）**：A:1/2+B:1/2

### 02-c-mirror-illegal — C 改镜像接 Q：光仍相等，但接法不许可须报违规

许可审计：A→P@正常=许可；B→P@镜像=许可；C→Q@镜像=不许可
尽管回读 80 格零超差，仍因“接法不许可”拒绝确认——合规先于光度。

- ✅ **核验结论为拒绝确认**：REJECT_CONFIRM
- ✅ **报出 LICENSE_NOT_ALLOWED 且指明 C→Q 镜像**：接法不许可：光机 C → 源 Q（逐行左右镜像）不在许可列表 [Q@正常]
- ✅ **许可审计中 C 不许可、允许列表仅 Q@正常**：{"machine":"C","source":"Q","flip":true,"connection":"mirror-row-flip","licensed":false,"allowed":["Q@正常"]}
- ✅ **光度仍全部达标（Q 全黑，镜像等光）**：violations=0
- ✅ **文件审计正常（P/Q 尺寸相符）**

### 03-q-size-5x4 — 换 Q 为 5×4 全黑位图：尺寸不符须指明 Q 并拒绝确认

Q 文件头实读尺寸 5×4，工单定尺寸 4×4；窗口虽只取前 4 列仍判尺寸不符。

- ✅ **核验结论为拒绝确认**：REJECT_CONFIRM
- ✅ **报出 SOURCE_SIZE_MISMATCH 且指明 Q 与 4×4→5×4**：源 Q 尺寸不符：工单定尺寸 4×4，实际位图 5×4
- ✅ **文件审计记录声明 4×4、实读 5×4、sizeMatch=false**：{"declared":{"width":4,"height":4},"actual":{"width":5,"height":4}}
- ✅ **无许可违规**

### 04-q-missing — 删除 Q 位图：缺图须指明 Q 并拒绝确认

接线仍引用 Q（C 仅能接 Q），但 sources/Q.bmp 不存在 → 缺图拒验。

- ✅ **核验结论为拒绝确认**：REJECT_CONFIRM
- ✅ **报出 SOURCE_MISSING 且指明 Q/sources/Q.bmp**：启用源 Q 缺少 24 位 BMP：sources/Q.bmp
- ✅ **文件审计 Q exists=false**
- ✅ **P 仍可正常解码**

### 05-b-normal-p — 原工单改 B 接 P 不镜像：求解须启 P/Q/R 三路并回读达标

求解接线：A→R(正常)；B→P(正常)；C→Q(正常)
A→P+B→P正常时：幕 x0 强制 P m0 满、x1 强制 m1 满；重叠 x2 中 B 读到的 m0 已带 1/2，迫使 A 侧 m2=0，而 x4 仅由 B 读 m2 且要求 1/2 —— 同一像素矛盾，故 A 必须改接 R。
回读首行红：x0..9 = [1/2, 1/2, 1/2, 1/2, 1/2, 1/2, 0, 0, 0, 0]

- ✅ **求解成功**
- ✅ **启用源为 [P,Q,R] 三路**：["P","Q","R"]
- ✅ **接线为 A→R正常、B→P正常（不镜像）、C→Q正常**：A=R:false;B=P:false;C=Q:false
- ✅ **落盘回读 accepted=true 且零超差**：PASS_CONFIRM maxErr=0 violations=0
- ✅ **三条接法均许可**
- ✅ **A→P 与 B→P 不镜像的组合被精确证明无解（共享 P 像素方程矛盾）**：{"cellIndex":0,"x":0,"y":0,"channel":"R","measured":"0","target":"1/2","delta":"1/2"}
- ✅ **唯一可行接线即 3 路 [P,Q,R]**：A→R(正常) | B→P(正常) | C→Q(正常)

### 06-no-a-r-no-solution — 在 05 基础上取消 A 接 R：无解，停交并留 NO_SOLUTION

A 被取消 R 许可后只剩正常接 P：A→P 与 B→P 不镜像的共享像素方程矛盾（同 05 场景推导）；B 若改走正常接 Q，则 Q 被 C 共用、幕 6–9 零目标迫使 Q 首行全零，幕 4/5 又得不到 1/2，同样无解。
处理：停止交件，仅保留 order.json 与 NO_SOLUTION.json 诊断，不生成任何交付 BMP。

- ✅ **求解器判定无解 ok=false**
- ✅ **A 仅 P 后共 2 条候选（B=P正常 或 B=Q正常），全部不可行**：[{"t":"A→P(正常) | B→P(正常) | C→Q(正常)","f":false},{"t":"A→P(正常) | B→Q(正常) | C→Q(正常)","f":false}]
- ✅ **原 05 场景的制胜结构 A→P/B→P正常 在此被证伪（共享 P 像素矛盾）**：{"cellIndex":0,"x":0,"y":0,"channel":"R","measured":"0","target":"1/2","delta":"1/2"}
- ✅ **按“无解停交”不产出 wiring.json 与 sources/**：wiring=false sourcesDir=false
- ✅ **NO_SOLUTION.json 已留档可复查**

### 07-variant-order1-red-7-4 — 恢复原接法·仅验首行2·红目标 7/4（A/B 黑位1/8 增量3/4，绿蓝1/4）

P 窗口首行红码 [m0..m3]=[0, 0, 255, 255]；(2,0) 合成：A:码255→光7/8 + B:码255→光7/8 = 7/4（目标 7/4）
绿蓝通道 P 像素零码，A/B 各贡献黑位 1/8，合计 1/4。

- ✅ **求解成功**
- ✅ **锁定原接法被采用**：A:P:false,B:P:true,C:Q:false
- ✅ **仅启用 P/Q 两路**：["P","Q"]
- ✅ **本单回读 accepted=true**：PASS_CONFIRM
- ✅ **(2,0) 红回读恰为 7/4**：实测 7/4
- ✅ **(2,0) 绿/蓝回读恰为 1/4（零码黑位叠加）**：G=1/4 B=1/4
- ✅ **零超差**
- ✅ **两条 A/B 路径贡献与码形自洽**：A:码255→光7/8 + B:码255→光7/8

### 08-variant-order2-red-1 — 恢复原接法·仅验首行2·红目标 1（A/B 黑位1/8 增量3/4，绿蓝1/4）

P 窗口首行红码 [m0..m3]=[0, 0, 255, 0]；(2,0) 合成：A:码255→光7/8 + B:码0→光1/8 = 1（目标 1）
绿蓝通道 P 像素零码，A/B 各贡献黑位 1/8，合计 1/4。

- ✅ **求解成功**
- ✅ **锁定原接法被采用**：A:P:false,B:P:true,C:Q:false
- ✅ **仅启用 P/Q 两路**：["P","Q"]
- ✅ **本单回读 accepted=true**：PASS_CONFIRM
- ✅ **(2,0) 红回读恰为 1**：实测 1
- ✅ **(2,0) 绿/蓝回读恰为 1/4（零码黑位叠加）**：G=1/4 B=1/4
- ✅ **零超差**
- ✅ **两条 A/B 路径贡献与码形自洽**：A:码255→光7/8 + B:码0→光1/8

### 09-crosscheck-v1-artifact-vs-order2 — 第一单实交件复验第二单：应报红 7/4 而超差

被复验位图：cases/07-variant-order1-red-7-4/sources/P.bmp（窗口 m2,m3 双满红）。
以第二单目标（红=1）回读同一实交件：实测红 7/4，偏差 3/4 → TOLERANCE 拒验，符合题面。

- ✅ **跨单复验结论为拒绝确认**：REJECT_CONFIRM
- ✅ **唯一超差为 (2,0)R：回读 7/4、第二单目标 1**：[{"x":2,"y":0,"channel":"R","measured":"7/4","target":"1","delta":"3/4"}]
- ✅ **偏差为 3/4**：3/4
- ✅ **绿蓝仍达标 1/4**
- ✅ **接线许可与文件尺寸按第二单审计仍全部正常（超差纯属目标不同）**

### 10-crosscheck-reverse — 反向补充：第二单实交件复验第一单目标 7/4 同样超差

第二单件 P 窗口仅 m2 满、m3 零（A 满光 7/8 + B 黑位 1/8 = 1），对 7/4 目标欠 3/4。

- ✅ **反向跨单也判拒绝**
- ✅ **(2,0)R 实测 1、目标 7/4、偏差 3/4**：[{"x":2,"y":0,"channel":"R","measured":"1","target":"7/4","delta":"3/4"}]

## 7. 复现与产物

```sh
npm run wiring      # 求解原工单、写出交件并跑完本报告全部场景与断言
npm run check       # 原有普通校光 10 项检查（保持照旧）
```

产物目录 `wiring-delivery/`：
- `cases/01-both-last-full/order.json`
- `cases/01-both-last-full/sources/P.bmp`
- `cases/01-both-last-full/sources/Q.bmp`
- `cases/01-both-last-full/verify.json`
- `cases/01-both-last-full/wiring.json`
- `cases/02-c-mirror-illegal/order.json`
- `cases/02-c-mirror-illegal/sources/P.bmp`
- `cases/02-c-mirror-illegal/sources/Q.bmp`
- `cases/02-c-mirror-illegal/verify.json`
- `cases/02-c-mirror-illegal/wiring.json`
- `cases/03-q-size-5x4/order.json`
- `cases/03-q-size-5x4/sources/P.bmp`
- `cases/03-q-size-5x4/sources/Q.bmp`
- `cases/03-q-size-5x4/verify.json`
- `cases/03-q-size-5x4/wiring.json`
- `cases/04-q-missing/order.json`
- `cases/04-q-missing/sources/P.bmp`
- `cases/04-q-missing/verify.json`
- `cases/04-q-missing/wiring.json`
- `cases/05-b-normal-p/order.json`
- `cases/05-b-normal-p/solution-summary.json`
- `cases/05-b-normal-p/sources/P.bmp`
- `cases/05-b-normal-p/sources/Q.bmp`
- `cases/05-b-normal-p/sources/R.bmp`
- `cases/05-b-normal-p/verify.json`
- `cases/05-b-normal-p/wiring.json`
- `cases/06-no-a-r/NO_SOLUTION.json`
- `cases/06-no-a-r/order.json`
- `cases/07-variant-order1-red-7-4/crosscheck-against-order2.json`
- `cases/07-variant-order1-red-7-4/order.json`
- `cases/07-variant-order1-red-7-4/solution-summary.json`
- `cases/07-variant-order1-red-7-4/sources/P.bmp`
- `cases/07-variant-order1-red-7-4/sources/Q.bmp`
- `cases/07-variant-order1-red-7-4/verify.json`
- `cases/07-variant-order1-red-7-4/wiring.json`
- `cases/08-variant-order2-red-1/crosscheck-against-order1.json`
- `cases/08-variant-order2-red-1/order.json`
- `cases/08-variant-order2-red-1/solution-summary.json`
- `cases/08-variant-order2-red-1/sources/P.bmp`
- `cases/08-variant-order2-red-1/sources/Q.bmp`
- `cases/08-variant-order2-red-1/verify.json`
- `cases/08-variant-order2-red-1/wiring.json`
- `order.json`
- `proof-report.json`
- `readback.json`
- `sources/P.bmp`
- `sources/Q.bmp`
- `wiring.json`
- `REPORT.md`

---
本报告由 `tools/wiring-proof.js` 调用 `wiring/` 引擎生成：求解在内存栅格上完成，交件后由 `wiring/verify.js` 重新解析落盘的 order/wiring/BMP 字节独立回算；所有光度数值为精确分数。交付 P/Q 位图另经 ImageMagick 解码比对一致。