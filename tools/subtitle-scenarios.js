import assert from 'node:assert/strict';

import {demo} from '../domain/demo.js';
import {calibrate} from '../domain/engine.js';
import {
  identifyHeads, solveBurn, runSubtitlePipeline, readbackReport,
  subtitleDeliveries, readMachineBmp, decodeBmp
} from '../domain/subtitle.js';
import {
  subtitleProofJob, proofWithoutSecondFlash, proofWithHeadTwoLastReading,
  proofWithoutRightGreen, PLANNED_ASSIGNMENT, SWAPPED_LEFT_ASSIGNMENT
} from '../domain/subtitle-proof.js';

// 校样全套断言：题目给出的每个可观察结论都在这里逐条锁定。
// 任一断言失败会抛出（npm run check -- subtitle 据此失败）；
// 全部通过时返回可供 CLI 写报告/交 BMP 的结构化结果。
export function runSubtitleProof() {
  const findings = [];
  const record = (name, description, action) => {
    try {
      const detail = action() ?? {};
      findings.push({name, description, ok: true, ...detail});
      return detail;
    } catch (error) {
      findings.push({name, description, ok: false, error: error.message});
      throw error;
    }
  };

  const job = subtitleProofJob();
  let identification;

  // 1) 两闪图 + 容差 + 两型号参考 -> 唯一一一对应，且贴签互换真相。
  const identifySummary = record('identify', '读数头与型号唯一对应（贴甲乙实读乙甲）', () => {
    const id = identifyHeads(job);
    identification = id;
    assert.equal(id.status, 'identified', `辨认状态应为 identified，实际 ${id.status}/${id.verdict}`);
    assert.deepEqual(id.mapping, {h1: 'yi', h2: 'jia'});
    const headOne = job.heads.find((h) => h.id === 'h1');
    const headTwo = job.heads.find((h) => h.id === 'h2');
    assert.equal(headOne.sticker, '甲');
    assert.equal(headTwo.sticker, '乙');
    assert.equal(id.mapping[headOne.id], 'yi'); // 贴甲的头一实读乙
    assert.equal(id.mapping[headTwo.id], 'jia'); // 贴乙的头二实读甲
    const h1Yi = id.matrix[0].models.find((m) => m.modelId === 'yi');
    const h1Jia = id.matrix[0].models.find((m) => m.modelId === 'jia');
    const h2Jia = id.matrix[1].models.find((m) => m.modelId === 'jia');
    const h2Yi = id.matrix[1].models.find((m) => m.modelId === 'yi');
    assert.ok(h1Yi.compatible && h1Yi.worst === 0);
    assert.ok(!h1Jia.compatible && h1Jia.worst === 1 / 2);
    assert.ok(h2Jia.compatible && h2Jia.worst === 0);
    assert.ok(!h2Yi.compatible && h2Yi.worst === 1 / 2);
    return {mapping: id.mapping, verdict: id.verdict};
  });

  // 2) 两头共用一套达标码：后列左格满码 + 右格满码（首枚左格零码），目标逐通道命中。
  const solved = record('solve', '共用达标码＝后列左格 + 右格', () => {
    const result = solveBurn(job, identification);
    assert.equal(result.status, 'solved');
    assert.equal(result.deliver, true);
    assert.equal(result.unique, true, '校样应只有一套达标码');
    assert.equal(result.solutions.length, 1);
    assert.equal(result.triedCount, 8, '三个格通道各 {零码,满码} 应枚举 2^3=8 套');
    assert.deepEqual(result.solution.assignment, PLANNED_ASSIGNMENT);
    assert.deepEqual(result.solution.assignment, {
      'left-first': 'zero', 'left-second': 'full', right: 'full'});
    const light = result.solution.light;
    assert.equal(light.h1.L.R, 1);            // 头一左红目标 1
    assert.equal(light.h1.R.R, 1 / 4);        // 头一右红目标 1/4
    assert.equal(light.h1.R.G, 1 / 8);        // 头一右绿要求 1/8
    assert.equal(light.h1.R.B, 0);
    assert.equal(light.h1.L.G, 0);
    assert.equal(light.h1.L.B, 0);
    assert.equal(light.h2.L.R, 1 / 4);        // 头二左红目标 1/4
    assert.equal(light.h2.R.R, 1);            // 头二右红目标 1
    assert.equal(light.h2.L.G, 0);
    assert.equal(light.h2.R.G, 0);
    assert.ok(result.solution.checks.every((check) => check.ok),
      `存在不达标约束：${result.solution.violations.map((v) => `${v.headId}/${v.pointId}/${v.channel}`).join(',')}`);
    return {assignment: result.solution.assignment,
      checks: result.solution.checks.map((c) => ({...c}))};
  });

  // 3) 逐机 BMP 交付，并从 BMP 回读还原实烧码。
  const deliveries = record('bmp', '逐机 BMP 交付与回读一致', () => {
    const result = solveBurn(job, identification);
    const files = subtitleDeliveries(job, result);
    assert.equal(files.length, job.machines.length, '应按两台机器各交一个 BMP');
    const readback = {};
    for (const file of files) {
      assert.deepEqual([...file.bmp.slice(0, 2)], [66, 77], `${file.fileName} BMP 签名应为 BM`);
      const decoded = decodeBmp(file.bmp);
      assert.equal(decoded.width, file.panel.width);
      assert.equal(decoded.height, file.panel.height);
      const assignment = readMachineBmp(file.bmp, job, file.machineId);
      readback[file.machineId] = assignment;
      if (file.machineId === 'left-machine') {
        assert.deepEqual(assignment, {'left-first': 'zero', 'left-second': 'full'});
      } else {
        assert.deepEqual(assignment, {right: 'full'});
      }
    }
    return {files: files.map((f) => ({machineId: f.machineId, label: f.label,
      fileName: f.fileName, bytes: f.bmp.length, width: f.panel.width, height: f.panel.height})),
      readback};
  });

  // 4) 回读计划实烧码：按认出型号复算未裁光量，无超差。
  const plannedReadback = record('readback-planned', '回读计划码复算无超差', () => {
    const report = readbackReport(job, identification.mapping, PLANNED_ASSIGNMENT);
    assert.equal(report.status, 'in-tolerance');
    assert.equal(report.violations.length, 0);
    assert.equal(report.unclipped, true);
    return {verdict: report.verdict, violations: report.violations.length};
  });

  // 5) 对换左格码（首枚）：左点与型号不变，头一右红为 1/2 且超差。
  const swapped = record('swap-left', '对换左格码：头一右红 1/2 超差', () => {
    const report = readbackReport(job, identification.mapping, SWAPPED_LEFT_ASSIGNMENT);
    assert.equal(report.status, 'over-tolerance');
    const violation = report.violations.find(
      (v) => v.headId === 'h1' && v.pointId === 'R' && v.channel === 'R');
    assert.ok(violation, '应报出 头一/右点/红 超差');
    assert.equal(violation.actual, 1 / 2);
    assert.equal(violation.value, 1 / 4);
    assert.equal(violation.tolerance, 1 / 16);
    assert.equal(violation.diff, 1 / 4);
    assert.equal(violation.ok, false);
    // 左点贡献两枚候选完全相同 -> 左点不变；其余通道仍合格。
    assert.equal(report.light.h1.L.R, 1);
    assert.equal(report.light.h2.L.R, 1 / 4);
    assert.equal(report.light.h1.R.G, 1 / 8);
    // 型号辨认只依赖闪图，换码不改变一一对应。
    assert.deepEqual(identifyHeads(job).mapping, identification.mapping);
    return {violations: report.violations.map((v) => ({
      headId: v.headId, pointId: v.pointId, channel: v.channel,
      actual: v.actual, target: v.value, tolerance: v.tolerance, diff: v.diff}))};
  });

  // 6) 去掉第二闪图 -> 两个一一对应 -> 待辨认，停在辨认阶段。
  const noSecond = record('variant-no-second-flash', '去掉第二闪图应待辨认（两解）', () => {
    const variant = proofWithoutSecondFlash(job);
    const id = identifyHeads(variant);
    assert.equal(id.status, 'ambiguous');
    assert.equal(id.verdict, '待辨认');
    assert.equal(id.permutations.length, 2);
    const mappings = id.permutations.map((p) => p.mapping).sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)));
    assert.deepEqual(mappings, [
      {h1: 'jia', h2: 'yi'},
      {h1: 'yi', h2: 'jia'}
    ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    const pipeline = runSubtitlePipeline(variant);
    assert.equal(pipeline.deliver, false);
    assert.equal(pipeline.stage, 'identify');
    assert.equal(pipeline.verdict, '待辨认');
    return {permutations: id.permutations.length, verdict: id.verdict};
  });

  // 7) 恢复第二闪图，单改头二末读数为 3/4 -> 零对应 -> 校验不符。
  const headTwoBad = record('variant-head-two-3-4', '头二末读数改 3/4 应校验不符（零解）', () => {
    const variant = proofWithHeadTwoLastReading(job, 3 / 4);
    const id = identifyHeads(variant);
    assert.equal(id.status, 'mismatch');
    assert.equal(id.verdict, '校验不符');
    assert.equal(id.permutations.length, 0);
    const pipeline = runSubtitlePipeline(variant);
    assert.equal(pipeline.deliver, false);
    assert.equal(pipeline.verdict, '校验不符');
    return {permutations: 0, verdict: id.verdict};
  });

  // 8) 删右格绿贡献 -> 型号仍能辨认，但烧录无解、停交。
  const noGreen = record('variant-no-right-green', '删右格绿贡献：可辨认但烧录无解', () => {
    const variant = proofWithoutRightGreen(job);
    const id = identifyHeads(variant);
    assert.equal(id.status, 'identified');
    assert.deepEqual(id.mapping, identification.mapping);
    const result = solveBurn(variant, id);
    assert.equal(result.status, 'no-solution');
    assert.equal(result.deliver, false);
    assert.equal(result.verdict, '烧录无解');
    assert.equal(result.triedCount, 8);
    const canonical = readbackReport(variant, id.mapping, PLANNED_ASSIGNMENT);
    const greenViolation = canonical.violations.find(
      (v) => v.headId === 'h1' && v.pointId === 'R' && v.channel === 'G');
    assert.ok(greenViolation);
    assert.equal(greenViolation.actual, 0);
    assert.equal(greenViolation.value, 1 / 8);
    assert.equal(greenViolation.tolerance, 1 / 16);
    return {identification: id.verdict, burn: result.verdict,
      missing: {head: 'h1', point: 'R', channel: 'G', required: 1 / 8}};
  });

  // 9) 普通校光流程保持原样（新模块未触碰旧规则）。
  record('ordinary-calibration', '普通校光照旧：样例两台光机与接边分配不变', () => {
    const asset = demo();
    const out = calibrate(asset);
    assert.equal(out.panels.length, 2);
    assert.equal(out.error.rms > 0 && out.error.rms < 0.12, true);
    return {panels: out.panels.length, rms: out.error.rms};
  });

  return {
    ok: true,
    job,
    identification,
    solved,
    deliveries,
    plannedReadback,
    swapped,
    variants: {noSecond, headTwoBad, noGreen},
    findings
  };
}
