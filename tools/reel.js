#!/usr/bin/env node
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

import {normalizeOrder} from '../domain/reel/workorder.js';
import {solvePlan} from '../domain/reel/solve.js';
import {verifyReadback, coerceRows} from '../domain/reel/readback.js';
import {commandArtifacts, imageArtifacts, planMarkdown, verdictMarkdown} from '../domain/reel/exporter.js';
import {buildDemoOrder} from '../domain/reel/demo-order.js';
import {optimizeCameraWindow, evaluateWindows} from '../domain/reel/camera.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function writeArtifact(outDir, file) {
  const full = join(outDir, file.path);
  await mkdir(dirname(full), {recursive: true});
  if (file.bytes) await writeFile(full, Buffer.from(file.bytes));
  else await writeFile(full, file.text ?? JSON.stringify(file.json ?? null, 2));
}

async function writeJson(path, value) {
  await mkdir(dirname(path), {recursive: true});
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}

async function emitPlanArtifacts(outDir, order, plan) {
  await writeJson(join(outDir, 'plan.json'), plan);
  await writeFile(join(outDir, 'plan.md'), planMarkdown(order, plan));
  for (const f of commandArtifacts(order, plan)) await writeArtifact(outDir, f);
  for (const f of imageArtifacts(order, plan)) await writeArtifact(outDir, f);
}

function printPlanSummary(plan) {
  if (!plan.ok) {
    console.log(`[reel] 无解：${plan.branch}`);
    console.log(`[reel] ${plan.diagnosis?.reason ?? ''}`);
    return;
  }
  console.log(`[reel] 可行方案：${plan.commands.length} 条指令；每机次数 ${JSON.stringify(plan.commandCounts)}`);
  console.log(`[reel] 单照守限=${plan.solo.ok}；闭环 code=${plan.closure.codeClosed} light=${plan.closure.lightClosed}`);
  const opt = plan.camera?.optimal;
  if (opt) console.log(`[reel] 最优相机窗口 ${opt.best.startMs}ms+${opt.best.lengthMs}ms，最大平均差 ${opt.metric.toFixed(6)}（最差点 ${opt.worst?.probeId} ch${opt.worst?.channel}）`);
}

async function cmdPlan(orderPath, outDir) {
  const raw = await readJson(orderPath);
  const order = normalizeOrder(raw);
  const plan = solvePlan(order);
  await emitPlanArtifacts(outDir, order, plan);
  printPlanSummary(plan);
  console.log(`[reel] 产物已写入 ${outDir}`);
  return plan;
}

async function cmdVerify(orderPath, commandsPath, readbackPath, outDir) {
  const order = normalizeOrder(await readJson(orderPath));
  const commands = await readJson(commandsPath);
  const readback = await readJson(readbackPath);
  const verdict = verifyReadback(order, commands, readback);
  await writeJson(join(outDir, 'verdict.json'), verdict);
  await writeFile(join(outDir, 'verdict.md'), verdictMarkdown(order, verdict));
  await writeJson(join(outDir, 'timeline.json'), {effectiveTimeline: verdict.actuals?.effectiveTimeline ?? null});
  console.log(`[reel] ${verdict.summary}`);
  if (verdict.firstAnomaly) console.log(`[reel] 最早异常：${verdict.firstAnomaly.device} @ ${verdict.firstAnomaly.timeMs}ms [${verdict.firstAnomaly.code}] ${verdict.firstAnomaly.reason}`);
  console.log(`[reel] 验单产物已写入 ${outDir}`);
  return verdict;
}

async function cmdCamera(orderPath, commandsPath) {
  const order = normalizeOrder(await readJson(orderPath));
  const commands = commandsPath ? coerceRows(await readJson(commandsPath), 'commands') : solvePlan(order).commands;
  const optimal = optimizeCameraWindow(order, commands);
  const fixed = order.camera.windows.length ? evaluateWindows(order, commands, order.camera.windows) : null;
  console.log(JSON.stringify({optimal: {metric: optimal.metric, best: optimal.best, worst: optimal.worst}, fixed: fixed ? {metric: fixed.metric, worst: fixed.worst} : null}, null, 2));
}

async function cmdDemo(outDir = join(repoRoot, 'reel-out')) {
  await mkdir(outDir, {recursive: true});
  const rawOrder = buildDemoOrder();
  await writeFile(join(outDir, 'workorder.json'), JSON.stringify(rawOrder) + '\n');
  const order = normalizeOrder(rawOrder);
  const plan = solvePlan(order);
  await emitPlanArtifacts(outDir, order, plan);
  await writeJson(join(outDir, 'commands', 'commands-all.json'), {kind: 'reel-commands', version: 1, periodMs: order.T, commands: plan.commands});
  printPlanSummary(plan);

  // 干净回读：计划指令全部按刻实收。
  const cleanRecords = plan.commands.map((c) => ({...c}));
  await writeJson(join(outDir, 'readbacks', 'readback-clean.json'), {records: cleanRecords});
  const clean = verifyReadback(order, plan.commands, cleanRecords);
  await writeJson(join(outDir, 'verdicts', 'verdict-clean.json'), clean);
  await writeFile(join(outDir, 'verdicts', 'verdict-clean.md'), verdictMarkdown(order, clean));
  console.log(`[demo] 干净回读：${clean.verdict} — ${clean.summary}`);

  // 故障回读矩阵（每种只注入一类典型异常；按刻 tickMs 锚定，兼容提前/居中时刻）。
  const records = plan.commands.map((c) => ({...c}));
  const cmdAtTick = (device, tick) => plan.commands.find((c) => c.device === device && (c.tickMs ?? c.timeMs) === tick);

  const dup = records.map((r) => ({...r}));
  const victim = cmdAtTick('左机', 800);
  if (victim) dup.push({...victim});
  const vDup = verifyReadback(order, plan.commands, dup);
  await writeJson(join(outDir, 'verdicts', 'verdict-fault-duplicate.json'), vDup);
  await writeFile(join(outDir, 'verdicts', 'verdict-fault-duplicate.md'), verdictMarkdown(order, vDup));
  console.log(`[demo] 重复故障：${vDup.verdict}，最早 ${vDup.firstAnomaly?.device} @ ${vDup.firstAnomaly?.timeMs} [${vDup.firstAnomaly?.code}]`);

  const cross = records.map((r) => ({...r}));
  const target = cross.find((r) => r.device === '左机' && (r.tickMs ?? r.timeMs) === 2400);
  if (target) target.image = 'walkB'; // walkB 只获准在左机 1600 刻使用
  const vCross = verifyReadback(order, plan.commands, cross);
  await writeJson(join(outDir, 'verdicts', 'verdict-fault-cross-ticket.json'), vCross);
  await writeFile(join(outDir, 'verdicts', 'verdict-fault-cross-ticket.md'), verdictMarkdown(order, vCross));
  console.log(`[demo] 跨刻用图：${vCross.verdict}，最早 ${vCross.firstAnomaly?.device} @ ${vCross.firstAnomaly?.timeMs} [${vCross.firstAnomaly?.code}]`);

  const wrongTime = records.map((r) => ({...r}));
  const wtCmd = cmdAtTick('右机', 1600);
  const wt = wrongTime.find((r) => r.device === '右机' && (r.tickMs ?? r.timeMs) === 1600);
  if (wt && wtCmd) wt.timeMs = wtCmd.timeMs + 3; // 破坏 10ms 整数许可格
  const vTime = verifyReadback(order, plan.commands, wrongTime);
  await writeJson(join(outDir, 'verdicts', 'verdict-fault-wrong-time.json'), vTime);
  await writeFile(join(outDir, 'verdicts', 'verdict-fault-wrong-time.md'), verdictMarkdown(order, vTime));
  console.log(`[demo] 错时故障：${vTime.verdict}，最早 ${vTime.firstAnomaly?.device} @ ${vTime.firstAnomaly?.timeMs} [${vTime.firstAnomaly?.code}]`);

  const retCmd = cmdAtTick('右机', 2400);
  const missing = records.filter((r) => !(r.device === '右机' && (r.tickMs ?? r.timeMs) === 2400 && (retCmd ? r.timeMs === retCmd.timeMs : true)));
  const vMiss = verifyReadback(order, plan.commands, missing);
  await writeJson(join(outDir, 'verdicts', 'verdict-missing-receipt.json'), vMiss);
  await writeFile(join(outDir, 'verdicts', 'verdict-missing-receipt.md'), verdictMarkdown(order, vMiss));
  console.log(`[demo] 漏收回读：${vMiss.verdict} — ${vMiss.summary}`);

  // 落盘各实收记录，便于用 verify 子命令独立复算。
  await writeJson(join(outDir, 'readbacks', 'readback-fault-duplicate.json'), {records: dup});
  await writeJson(join(outDir, 'readbacks', 'readback-fault-cross-ticket.json'), {records: cross});
  await writeJson(join(outDir, 'readbacks', 'readback-fault-wrong-time.json'), {records: wrongTime});
  await writeJson(join(outDir, 'readbacks', 'readback-missing-receipt.json'), {records: missing});

  const summary = {
    generatedAt: new Date().toISOString(),
    outDir,
    plan: {ok: plan.ok, branch: plan.branch, commands: plan.commands.length, cameraMetric: plan.camera?.optimal?.metric ?? null},
    verdicts: {
      clean: clean.verdict,
      faultDuplicate: vDup.firstAnomaly ? `${vDup.firstAnomaly.device}@${vDup.firstAnomaly.timeMs}:${vDup.firstAnomaly.code}` : vDup.verdict,
      faultCrossTicket: vCross.firstAnomaly ? `${vCross.firstAnomaly.device}@${vCross.firstAnomaly.timeMs}:${vCross.firstAnomaly.code}` : vCross.verdict,
      faultWrongTime: vTime.firstAnomaly ? `${vTime.firstAnomaly.device}@${vTime.firstAnomaly.timeMs}:${vTime.firstAnomaly.code}` : vTime.verdict,
      missingReceipt: vMiss.verdict,
    },
  };
  await writeJson(join(outDir, 'demo-summary.json'), summary);
  console.log('[demo] 全部产物与判单已写入', outDir);
  return summary;
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'demo') await cmdDemo(args[0]);
  else if (cmd === 'plan') await cmdPlan(args[0], args[1] ?? join(repoRoot, 'reel-out', 'plan'));
  else if (cmd === 'verify') {
    if (args.length < 3) throw new Error('用法: reel.js verify <workorder.json> <commands.json> <readback.json> [outdir]');
    await cmdVerify(args[0], args[1], args[2], args[3] ?? join(repoRoot, 'reel-out', 'verify'));
  } else if (cmd === 'camera') await cmdCamera(args[0], args[1]);
  else if (cmd === 'selftest') {
    const {runReelChecks} = await import('./reel-check.js');
    const ok = await runReelChecks();
    process.exitCode = ok ? 0 : 1;
  } else {
    console.log('用法:');
    console.log('  node tools/reel.js demo [outdir]');
    console.log('  node tools/reel.js plan <workorder.json> [outdir]');
    console.log('  node tools/reel.js verify <workorder.json> <commands.json> <readback.json> [outdir]');
    console.log('  node tools/reel.js camera <workorder.json> [commands.json]');
    console.log('  node tools/reel.js selftest');
    if (cmd) process.exitCode = 2;
  }
} catch (err) {
  console.error('[reel] 错误：', err.message);
  if (process.env.REEL_DEBUG) console.error(err.stack);
  process.exitCode = 1;
}
