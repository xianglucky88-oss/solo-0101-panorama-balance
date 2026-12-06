import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {runSubtitleProof} from './subtitle-scenarios.js';
import {
  identifyHeads, solveBurn, subtitleDeliveries, readbackReport, formatNumber,
  CHANNEL_LABEL
} from '../domain/subtitle.js';
import {subtitleProofJob, PLANNED_ASSIGNMENT, SWAPPED_LEFT_ASSIGNMENT} from '../domain/subtitle-proof.js';

const outDir = fileURLToPath(new URL('../output/subtitle/', import.meta.url));

function labelOf(list, id) {
  return list.find((item) => item.id === id)?.label ?? id;
}

function checkRow(job, check) {
  const head = labelOf(job.heads, check.headId);
  const point = labelOf(job.points, check.pointId);
  const channel = CHANNEL_LABEL[check.channel] ?? check.channel;
  const verdict = check.ok ? '合格' : '**超差**';
  return `| ${head} | ${point} | ${channel} | ${formatNumber(check.value)} | ${formatNumber(check.tolerance)} | ${formatNumber(check.actual)} | ${formatNumber(check.diff)} | ${verdict} |`;
}

function renderMarkdown({job, result, files, proof, swapped}) {
  const mappingRows = job.heads.map((head) => {
    const modelId = result.mapping[head.id];
    const model = labelOf(job.models, modelId);
    const readings = job.flashes.map((flash) => formatNumber(head.readings[flash.id]?.R)).join('、');
    const refs = job.flashes.map((flash) => {
      const m = job.models.find((item) => item.id === modelId);
      return formatNumber(m.references[flash.id]?.R);
    }).join('、');
    return `| ${head.label}（贴${head.sticker}签） | ${readings} | ${model}（参考红 ${refs}） | ${head.sticker === model.label ? '标签一致' : '贴签互换'} |`;
  }).join('\n');

  const planRows = job.channels.map((channel) => {
    const codeId = result.solution.assignment[channel.id];
    const code = channel.codes.find((item) => item.id === codeId);
    const machine = labelOf(job.machines, channel.machine);
    return `| ${machine} | ${channel.label} | ${code?.label ?? codeId}（${codeId}） | ${code?.note ?? ''} |`;
  }).join('\n');

  const checkRows = result.solution.checks.map((check) => checkRow(job, check)).join('\n');

  const swapRows = swapped.violations.map((v) =>
    `| ${labelOf(job.heads, v.headId)} | ${labelOf(job.points, v.pointId)} | ${CHANNEL_LABEL[v.channel]} | ${formatNumber(v.actual)} | ${formatNumber(v.value)} | ${formatNumber(v.tolerance)} | ${formatNumber(v.diff)} |`
  ).join('\n');

  const fileRows = files.map((file) =>
    `| ${file.label}（${file.machineId}） | \`output/subtitle/${file.fileName}\` | ${file.bmp.length} B | ${file.panel.width}×${file.panel.height}（24 位 BMP） |`
  ).join('\n');

  const variantRows = [
    ['去掉第二闪图', proof.variants.noSecond.verdict, `合法一一对应 ${proof.variants.noSecond.permutations} 个`, '两型号在闪图一红参考同为 1/2，两解并存'],
    ['头二末读数改为 3/4', proof.variants.headTwoBad.verdict, `合法一一对应 ${proof.variants.headTwoBad.permutations} 个`, '两头都只匹配乙，无法构成一一对应'],
    ['删右格绿贡献', `${proof.variants.noGreen.identification} → ${proof.variants.noGreen.burn}`, '8 套共用码均不达标', '头一右点绿 0 对要求 1/8（容差 1/16）无码可补']
  ].map((row) => `| ${row[0]} | ${row[1]} | ${row[2]} | ${row[3]} |`).join('\n');

  return `# 双眼镜字幕烧录 · 校样报告

> 容差 ${formatNumber(job.tolerance)}；线性 RGB；底光为零；每格通道只烧一码，未列通道为零。

## 一、读数头—型号辨认（按各闪图、容差与两型号参考）

${proof.identification.verdict}：唯一一一对应为 **头一（贴甲签）↔ 型号乙**、**头二（贴乙签）↔ 型号甲**，即两头贴签互换。

| 读数头 | 各闪图实读红 | 认出型号 | 该型号各闪图红参考 | 贴签核对 |
| --- | --- | --- | --- | --- |
${mappingRows}

型号甲红参考 = (${job.flashes.map((f) => formatNumber(job.models[0].references[f.id].R)).join(', ')})；
型号乙红参考 = (${job.flashes.map((f) => formatNumber(job.models[1].references[f.id].R)).join(', ')})。

## 二、两头共用的一套达标码

枚举 ${result.triedCount} 套码集，仅 1 套全部约束达标（${result.unique ? '唯一解' : '多解取首套'}）：

| 机器（逐机 BMP） | 格通道 | 烧码 | 码贡献说明 |
| --- | --- | --- | --- |
${planRows}

即：**点亮后列左格（left-second 满码）与右格（right 满码），首枚左格保持零码**。

## 三、按认出型号复算未裁光量（回读计划码）

未裁线性光 = 零码底光 + 各格通道所选码的逐码增量（线性相加，不做驱动裁切）。

| 头 | 幕点 | 通道 | 目标 | 容差 | 复算光量 | 绝对偏差 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
${checkRows}

回读交付 BMP 的码块电平可还原同一码集（左格机两格：零/满；右格机一格：满），回读结论：**${proof.plannedReadback.verdict}**。

## 四、现场回读与对换左格码的超差报告

若现场把左格码对换为**首枚满码、后列归零**（实烧码集 \`${JSON.stringify(SWAPPED_LEFT_ASSIGNMENT)}\`），按同一型号映射复算：左点贡献两枚候选相同，故左点光量与型号辨认均不变；唯头一右点红由右格 1/4 叠加首枚附加 1/4 后成为 **1/2**，对目标 1/4 的偏差为 **1/4 > 1/16**，逐头逐点逐通道报告超差：

| 头 | 幕点 | 通道 | 复算 | 目标 | 容差 | 偏差 |
| --- | --- | --- | --- | --- | --- | --- |
${swapRows}

## 五、题目规定的变异校验

| 变异 | 裁决 | 计数 | 原因 |
| --- | --- | --- | --- |
${variantRows}

## 六、逐机 BMP 交付物

| 机器 | 文件 | 大小 | 栅格 |
| --- | --- | --- | --- |
${fileRows}

另存结构化结果 \`subtitle-proof-report.json\` 与原始校样素材（见 JSON 内 \`job\`）。普通校光流程（\`npm run check\` 既有十项）保持不变。
`;
}

async function main() {
  const proof = runSubtitleProof(); // 全部校样断言在此执行，失败即抛出
  const job = subtitleProofJob();
  const identification = identifyHeads(job);
  const result = solveBurn(job, identification);
  if (!result.deliver) throw new Error(`校样基线应当可交付，实际：${result.verdict}`);
  const files = subtitleDeliveries(job, result);
  const swapped = readbackReport(job, identification.mapping, SWAPPED_LEFT_ASSIGNMENT);

  await mkdir(outDir, {recursive: true});
  for (const file of files) {
    await writeFile(join(outDir, file.fileName), file.bmp);
  }
  await writeFile(join(outDir, 'subtitle-proof-report.json'), JSON.stringify(proof, null, 2) + '\n');
  const markdown = renderMarkdown({job, result, files, proof, swapped});
  await writeFile(join(outDir, 'subtitle-proof-report.md'), markdown);

  console.log('双眼镜字幕烧录校样：9 项场景断言全部通过');
  console.log(`辨认：头一(贴甲) -> ${labelOf(job.models, identification.mapping.h1)}；头二(贴乙) -> ${labelOf(job.models, identification.mapping.h2)}（唯一一一对应）`);
  console.log(`共用码集：${JSON.stringify(PLANNED_ASSIGNMENT)}（枚举 ${result.triedCount} 套，唯一达标）`);
  console.log(`回读计划码：${proof.plannedReadback.verdict}；对换首枚：${swapped.verdict}，头一/右点/红=${formatNumber(swapped.violations[0].actual)}（偏差 ${formatNumber(swapped.violations[0].diff)}）`);
  console.log(`变异：去第二闪图 -> ${proof.variants.noSecond.verdict}；头二末读3/4 -> ${proof.variants.headTwoBad.verdict}；删右绿 -> ${proof.variants.noGreen.burn}`);
  for (const file of files) {
    console.log(`交付 BMP：${join('output/subtitle', file.fileName)}（${file.bmp.length} 字节，${file.panel.width}x${file.panel.height}）`);
  }
  console.log(`报告：${join('output/subtitle', 'subtitle-proof-report.md')}`);
}

main().catch((error) => {
  console.error(`校样失败：${error.message}`);
  process.exitCode = 1;
});
