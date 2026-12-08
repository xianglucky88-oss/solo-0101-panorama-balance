import assert from 'node:assert/strict';
import {normalizeOrder} from '../domain/reel/workorder.js';
import {solvePlan} from '../domain/reel/solve.js';
import {verifyReadback} from '../domain/reel/readback.js';
import {optimizeCameraWindow, evaluateWindows} from '../domain/reel/camera.js';
import {buildDemoOrder} from '../domain/reel/demo-order.js';
import {visible} from '../domain/transfer.js';

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`OK reel/${name}`);
  } catch (err) {
    console.error(`FAIL reel/${name}\n  ${err.message}`);
    if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
    process.exitCode = 1;
    failures.push(name);
  }
}
const failures = [];

// 8x4 幕面：甲机 2x2 覆盖全幕（transform [8,0,0,4,0,0]），乙机覆盖右半（[4,0,0,4,4,0]）。
// gamma=1/black=0/range=1 时设备稳态线性光=字节/255；墙 RGB 用 sRGB 编码由目标关系反推。
const LEVELS = {init: 0, hot: 1, near: 0.3, warm: 0.3};

function frameCatalog(levels) {
  const frames = {};
  for (const [id, level] of Object.entries(levels)) {
    const wallByte = visible(level);
    const devByte = Math.round(255 * level);
    frames[id] = {
      id,
      wall: {width: 8, height: 4, rgb: new Array(8 * 4 * 3).fill(wallByte)},
      devices: {
        甲: {width: 2, height: 2, pixels: new Array(2 * 2 * 3).fill(devByte)},
        乙: {width: 2, height: 2, pixels: new Array(2 * 2 * 3).fill(devByte)},
      },
    };
  }
  return frames;
}

function deviceDef(id, transitionMs, tickets, granularityMs = 1) {
  return {
    id, width: 2, height: 2,
    transform: id === '甲' ? [8, 0, 0, 4, 0, 0] : [4, 0, 0, 4, 4, 0],
    feather: 0.2, black: 0, range: 1, gamma: 1, transitionMs,
    refresh: {granularityMs, allowedTimesMs: null, minGapMs: 0},
    tickets,
  };
}

function miniOrder(cfg) {
  const T = cfg.T ?? 1000;
  return {
    version: 1, kind: 'reel-proof-workorder', name: 'mini',
    periodMs: T, wall: {width: 8, height: 4},
    tolerance: {solo: [cfg.tol ?? 0.3, cfg.tol ?? 0.3, cfg.tol ?? 0.3]},
    initialImage: 'init',
    camera: {maxWindowMs: T, optimize: cfg.optimize ?? false, windows: cfg.windows ?? []},
    devices: [
      deviceDef('甲', cfg.tauA ?? 100, cfg.ticketsA, cfg.granularity ?? 1),
      deviceDef('乙', cfg.tauB ?? 100, cfg.ticketsB ?? cfg.ticketsA, cfg.granularity ?? 1),
    ],
    frames: frameCatalog(cfg.levels ?? LEVELS),
    targetTicks: cfg.ticks,
    probes: cfg.probes ?? [{id: 'soloA', x: 1, y: 1}, {id: 'lap1', x: 5, y: 1}],
  };
}

const simpleTickets = (hotTime = 400, returnTime = 800) => [
  {timeMs: 0, images: ['init'], commandTimesMs: [0]},
  {timeMs: hotTime, images: ['hot'], commandTimesMs: [hotTime]},
  {timeMs: returnTime, images: ['init'], commandTimesMs: [returnTime]},
];

export async function runReelChecks() {
  // ---------- A 分支：单照区全部首圈前缀失效 ----------
  check('branch-a-solo-all-prefixes-dead', () => {
    const order = normalizeOrder(miniOrder({
      tol: 0.3, tauA: 100,
      ticks: [{timeMs: 0, image: 'init'}, {timeMs: 400, image: 'hot'}, {timeMs: 800, image: 'init'}],
      ticketsA: simpleTickets(),
    }));
    const plan = solvePlan(order);
    assert.equal(plan.ok, false);
    assert.equal(plan.branch, 'solo_prefixes_all_dead');
    assert.equal(plan.diagnosis.deviceId, '甲');
    assert.equal(plan.diagnosis.earliestMs, 400);
    assert.equal(plan.diagnosis.pointId, 'soloA');
    assert.match(plan.diagnosis.reason, /单照/);
  });

  // ---------- B 分支：有守限前缀但不闭合（返回刻许可时刻太晚 + 渡亮未完成） ----------
  check('branch-b-prefixes-but-not-closed', () => {
    const order = normalizeOrder(miniOrder({
      tol: 0.55, tauA: 400, tauB: 100,
      ticks: [{timeMs: 0, image: 'init'}, {timeMs: 300, image: 'hot'}, {timeMs: 700, image: 'warm'}, {timeMs: 900, image: 'init'}],
      ticketsA: [
        {timeMs: 0, images: ['init'], commandTimesMs: [0]},
        {timeMs: 300, images: ['hot'], commandTimesMs: [100, 300]}, // τ=400，100 居中斜坡
        {timeMs: 700, images: ['warm'], commandTimesMs: [500, 700]}, // 500 居中
        {timeMs: 900, images: ['init'], commandTimesMs: [900]},     // 最晚返回，圈末光未回
      ],
      ticketsB: simpleTickets(300, 900).map((t) => ({...t, commandTimesMs: [t.timeMs]})),
      levels: {init: 0, hot: 1, warm: 0.3},
    }));
    const plan = solvePlan(order);
    assert.equal(plan.ok, false, JSON.stringify(plan.analyses));
    assert.equal(plan.branch, 'prefixes_exist_but_not_closed');
    const d = plan.diagnosis;
    assert.equal(d.deviceId, '甲');
    assert.ok(d.alivePrefixCount > 0);
    assert.equal(d.best.closure.codeClosed, true); // 码能回初态
    assert.equal(d.best.closure.lightClosed, false); // 光回不去
    assert.ok(Math.abs(d.best.closure.maxLightDiff - 0.2235) < 0.02, d.best.closure.maxLightDiff);
  });

  // ---------- 干净实收：签单 + 曝光手算（同刻下发，误差峰恰为步长 1，限取 1.0 守限） ----------
  check('clean-readback-signed-and-exposure', () => {
    const order = normalizeOrder(miniOrder({tol: 1.0, ticketsA: simpleTickets()}));
    const commands = [
      {device: '甲', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '乙', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '甲', timeMs: 800, image: 'init', tickMs: 800},
      {device: '乙', timeMs: 800, image: 'init', tickMs: 800},
    ];
    const verdict = verifyReadback(order, commands, commands);
    assert.equal(verdict.verdict, 'signed', verdict.summary + ' ' + JSON.stringify(verdict.reasons));
    const exp = verdict.actuals.exposure.find((e) => e.probeId === 'soloA');
    // 0→1 斜坡 100ms（三角 50）+ 平 300 + 1→0 斜坡（50）= 400 线性光·ms
    assert.ok(Math.abs(exp.channels[0].exposureLightMs - 400) < 3, exp.channels[0].exposureLightMs);
    assert.equal(verdict.actuals.closure.closed, true);
  });

  // ---------- 同机同刻重复 → 最早异常拒验 ----------
  check('fault-duplicate-earliest', () => {
    const order = normalizeOrder(miniOrder({tol: 0.05, ticketsA: simpleTickets()}));
    const commands = [
      {device: '甲', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '乙', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '甲', timeMs: 800, image: 'init', tickMs: 800},
      {device: '乙', timeMs: 800, image: 'init', tickMs: 800},
    ];
    const records = [...commands, {...commands[0]}];
    const v = verifyReadback(order, commands, records);
    assert.equal(v.verdict, 'rejected');
    assert.equal(v.firstAnomaly.code, 'duplicate');
    assert.equal(v.firstAnomaly.device, '甲');
    assert.equal(v.firstAnomaly.timeMs, 400);
  });

  // ---------- 跨刻用图（只获准在别的时刻）→ 图单异常 ----------
  check('fault-cross-ticket-image-rejected', () => {
    const order = normalizeOrder(miniOrder({tol: 0.05, ticketsA: simpleTickets()}));
    const commands = [
      {device: '甲', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '乙', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '甲', timeMs: 800, image: 'init', tickMs: 800},
      {device: '乙', timeMs: 800, image: 'init', tickMs: 800},
    ];
    const records = commands.map((r) => ({...r}));
    records[2].image = 'hot'; // 甲@800 换成仅在 400 刻获准的 hot
    const v = verifyReadback(order, commands, records);
    assert.equal(v.verdict, 'rejected');
    assert.equal(v.firstAnomaly.code, 'image-not-on-ticket');
    assert.equal(v.firstAnomaly.device, '甲');
    assert.equal(v.firstAnomaly.timeMs, 800);
    assert.match(v.firstAnomaly.reason, /别的时刻|licensed/);
  });

  // ---------- 指令错时（非许可整数格 + 与下载时刻不符） ----------
  check('fault-wrong-time', () => {
    const order = normalizeOrder(miniOrder({tol: 0.05, granularity: 5, ticketsA: simpleTickets()}));
    const commands = [
      {device: '甲', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '乙', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '甲', timeMs: 800, image: 'init', tickMs: 800},
      {device: '乙', timeMs: 800, image: 'init', tickMs: 800},
    ];
    const records = commands.map((r) => ({...r}));
    records[0].timeMs = 403;
    const v = verifyReadback(order, commands, records);
    assert.equal(v.verdict, 'rejected');
    assert.equal(v.firstAnomaly.device, '甲');
    assert.equal(v.firstAnomaly.timeMs, 403);
    assert.ok(['wrong-time', 'command-time-mismatch'].includes(v.firstAnomaly.code), v.firstAnomaly.code);
  });

  // ---------- 最早异常跨设备/时间排序 ----------
  check('earliest-anomaly-across-devices', () => {
    const order = normalizeOrder(miniOrder({tol: 0.05, ticketsA: simpleTickets()}));
    const commands = [
      {device: '甲', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '乙', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '甲', timeMs: 800, image: 'init', tickMs: 800},
      {device: '乙', timeMs: 800, image: 'init', tickMs: 800},
    ];
    const records = commands.map((r) => ({...r}));
    records.push({...commands[1]}); // 乙@400 重复（早）
    records[2].image = 'hot';       // 甲@800 跨刻图（晚）
    const v = verifyReadback(order, commands, records);
    assert.equal(v.firstAnomaly.device, '乙');
    assert.equal(v.firstAnomaly.timeMs, 400);
    assert.equal(v.firstAnomaly.code, 'duplicate');
  });

  // ---------- 漏收：延续上次目标码，码不回 → 不签 ----------
  check('missing-receipt-continues-last-code', () => {
    const order = normalizeOrder(miniOrder({tol: 0.05, ticketsA: simpleTickets()}));
    const commands = [
      {device: '甲', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '乙', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '甲', timeMs: 800, image: 'init', tickMs: 800},
      {device: '乙', timeMs: 800, image: 'init', tickMs: 800},
    ];
    const records = commands.filter((r) => !(r.device === '甲' && r.timeMs === 800));
    const v = verifyReadback(order, commands, records);
    assert.equal(v.verdict, 'not-signed');
    assert.ok(v.missingReceipts.some((m) => m.device === '甲' && m.timeMs === 800));
    const jia = v.actuals.closure.perDevice.find((d) => d.deviceId === '甲');
    assert.equal(jia.codeClosed, false);
    assert.equal(jia.finalCode, 'hot');
  });

  // ---------- 码回初态但光未回 → 不能签单 ----------
  check('code-returned-but-light-not-closed', () => {
    const order = normalizeOrder(miniOrder({
      tol: 0.6, tauA: 400, tauB: 100,
      ticks: [{timeMs: 0, image: 'init'}, {timeMs: 300, image: 'hot'}, {timeMs: 700, image: 'warm'}, {timeMs: 950, image: 'init'}],
      ticketsA: [
        {timeMs: 0, images: ['init'], commandTimesMs: [0]},
        {timeMs: 300, images: ['hot'], commandTimesMs: [100, 300]},
        {timeMs: 700, images: ['warm'], commandTimesMs: [500, 700]},
        {timeMs: 950, images: ['init'], commandTimesMs: [950]},
      ],
      ticketsB: [
        {timeMs: 0, images: ['init'], commandTimesMs: [0]},
        {timeMs: 300, images: ['hot'], commandTimesMs: [300]},
        {timeMs: 700, images: ['warm'], commandTimesMs: [700]},
        {timeMs: 950, images: ['init'], commandTimesMs: [950]},
      ],
      levels: {init: 0, hot: 1, warm: 0.3},
    }));
    const records = [
      {device: '甲', timeMs: 100, image: 'hot', tickMs: 300},
      {device: '甲', timeMs: 500, image: 'warm', tickMs: 700},
      {device: '甲', timeMs: 950, image: 'init', tickMs: 950},
      {device: '乙', timeMs: 300, image: 'hot', tickMs: 300},
      {device: '乙', timeMs: 700, image: 'warm', tickMs: 700},
      {device: '乙', timeMs: 950, image: 'init', tickMs: 950},
    ];
    const v = verifyReadback(order, records, records);
    assert.equal(v.verdict, 'not-signed', JSON.stringify(v.reasons));
    const jia = v.actuals.closure.perDevice.find((d) => d.deviceId === '甲');
    assert.equal(jia.codeClosed, true);
    assert.equal(jia.lightClosed, false);
    assert.ok(jia.maxLightDiff > 0.2, jia.maxLightDiff);
    assert.ok(v.reasons.some((r) => /光未回初态/.test(r)));
  });

  // ---------- 相机窗口穷举最优不劣于整圈窗口 ----------
  check('camera-optimizer-beats-full-cycle-window', () => {
    const order = normalizeOrder(miniOrder({tol: 0.05, ticketsA: simpleTickets()}));
    const commands = [
      {device: '甲', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '乙', timeMs: 400, image: 'hot', tickMs: 400},
      {device: '甲', timeMs: 800, image: 'init', tickMs: 800},
      {device: '乙', timeMs: 800, image: 'init', tickMs: 800},
    ];
    const opt = optimizeCameraWindow(order, commands);
    const full = evaluateWindows(order, commands, [{id: 'full', startMs: 0, lengthMs: 1000}]);
    assert.ok(opt.metric >= 0);
    assert.ok(opt.metric <= full.metric + 1e-9, `opt=${opt.metric} full=${full.metric}`);
    assert.ok(opt.best.lengthMs >= 1 && opt.best.lengthMs <= 1000);
  });

  // ---------- 内置样例工单端到端 ----------
  check('built-in-demo-order-end-to-end', () => {
    const raw = buildDemoOrder();
    const order = normalizeOrder(raw);
    assert.equal(order.devices.length, 2);
    const plan = solvePlan(order);
    assert.equal(plan.ok, true, plan.diagnosis?.reason ?? '');
    assert.ok(plan.commands.length >= 4, `计划指令数过少: ${plan.commands.length}`);
    assert.ok(plan.commandCounts['左机'] <= 8 && plan.commandCounts['右机'] <= 8);
    const clean = verifyReadback(order, plan.commands, plan.commands);
    assert.equal(clean.verdict, 'signed', clean.summary + ' | ' + JSON.stringify(clean.reasons?.slice(0, 5)));
    // 演示三类故障都必须拒验且给出最早异常。
    const atTick = (device, tick) => plan.commands.find((c) => c.device === device && (c.tickMs ?? c.timeMs) === tick);
    const dup = plan.commands.map((c) => ({...c}));
    const victim = atTick('左机', 800);
    assert.ok(victim, '左机 800 刻应有指令');
    dup.push({...victim});
    const vDup = verifyReadback(order, plan.commands, dup);
    assert.equal(vDup.verdict, 'rejected');
    assert.equal(vDup.firstAnomaly.code, 'duplicate');
    const cross = plan.commands.map((c) => ({...c}));
    const x = cross.find((c) => c.device === '左机' && (c.tickMs ?? c.timeMs) === 2400);
    assert.ok(x, '左机 2400 回初刻应有指令');
    x.image = 'walkB';
    const vCross = verifyReadback(order, plan.commands, cross);
    assert.equal(vCross.verdict, 'rejected');
    assert.equal(vCross.firstAnomaly.code, 'image-not-on-ticket');
    const ret = atTick('右机', 2400);
    const missing = plan.commands.filter((c) => !(c.device === '右机' && (c.tickMs ?? c.timeMs) === 2400 && (ret ? c.timeMs === ret.timeMs : true)));
    const vMiss = verifyReadback(order, plan.commands, missing);
    assert.ok(['not-signed', 'rejected'].includes(vMiss.verdict));
  });

  console.log(`\n reel checks: ${passed} passed, ${failures.length} failed`);
  return failures.length === 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runReelChecks().then((ok) => process.exit(ok ? 0 : 1));
}
