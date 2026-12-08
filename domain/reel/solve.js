import {buildProbeCells, firstViolation} from './trajectory.js';
import {deviceSoloProbes} from './probes.js';
import {refreshTimeLegal} from './workorder.js';
import {commandsToEvents, closureReport, checkSoloLimits} from './audit.js';
import {evaluateWindows, optimizeCameraWindow} from './camera.js';

const MAX_STATES_PER_LAYER = 6000;
const MAX_SOLUTIONS_PER_DEVICE = 64;
const NODE_BUDGET = 400000;

function eventsFromSeq(order, device, seq) {
  const map = new Map([[device.id, []]]);
  let code = order.initialByDevice[device.id];
  const events = [];
  for (const cmd of [...seq].sort((a, b) => a.timeMs - b.timeMs)) {
    if (cmd.image === code) continue;
    events.push({t: cmd.timeMs, image: cmd.image});
    code = cmd.image;
  }
  map.set(device.id, events);
  return map;
}

// 检查某机某前缀序列在 [0,horizon] 内的单照点守限情况，返回最早违约或 null。
function firstSoloViolation(order, device, seq, horizon) {
  const probes = deviceSoloProbes(order, device);
  const eventsByDevice = eventsFromSeq(order, device, seq);
  let earliest = null;
  for (const probe of probes) {
    const {cellsByChannel} = buildProbeCells(order, probe, eventsByDevice, horizon);
    for (let c = 0; c < 3; c += 1) {
      const v = firstViolation(cellsByChannel[c], c, order.tolSolo[c], 0, horizon);
      if (v && (!earliest || v.t < earliest.earliestMs)) {
        earliest = {
          probeId: probe.id, deviceId: device.id, channel: c,
          earliestMs: Math.round(v.t * 1000) / 1000,
          intervalMs: v.interval.map((x) => Math.round(x * 1000) / 1000),
          error: Math.round(v.error * 1e6) / 1e6,
          limit: order.tolSolo[c],
          reason: `单照点 ${probe.id}（${device.id}）通道 ${'RGB'[c]} 在约 ${Math.round(v.t * 100) / 100}ms 误差 ${v.error.toFixed(4)} 超过限 ${order.tolSolo[c]}`,
        };
      }
    }
  }
  return earliest;
}

// 分层（按该机油单刻推进）枚举首圈前缀，区分：
//  A. 某一层全部前缀被单照误差杀死 → 最早失效时段/时刻；
//  B. 仍有守限前缀走到 T，但无一满足码+光闭环。
export function analyzeDevice(order, device) {
  const tickets = device.tickets;
  let states = [{seq: [], lastT: 0, count: 0}];
  let nodeBudget = NODE_BUDGET;
  let truncated = false;

  for (let i = 0; i < tickets.length; i += 1) {
    const t = tickets[i].timeMs;
    const survivors = [];
    const deaths = [];
    for (const state of states) {
      if (nodeBudget-- <= 0) { truncated = true; survivors.push(state); continue; }
      const v = firstSoloViolation(order, device, state.seq, t);
      if (v) deaths.push({state, violation: v});
      else survivors.push(state);
    }
    if (survivors.length === 0 && deaths.length > 0) {
      const vTimes = deaths.map((d) => d.violation.earliestMs);
      const killer = deaths.reduce((a, b) => (a.violation.earliestMs <= b.violation.earliestMs ? a : b)).violation;
      return {
        deviceId: device.id, branch: 'A', truncated,
        diagnosis: {
          branch: 'solo_prefixes_all_dead',
          deviceId: device.id,
          roundHorizonMs: t,
          earliestMs: Math.min(...vTimes),
          latestKillMs: Math.max(...vTimes),
          intervalMs: killer.intervalMs,
          pointId: killer.probeId, channel: killer.channel,
          error: killer.error, limit: killer.limit,
          reason: `设备 ${device.id}：到第 ${i + 1} 个刻 ${t}ms 为止，全部首圈前缀均在单照区违约；最早约 ${killer.earliestMs}ms（${killer.reason}）`,
          killedPrefixCount: deaths.length,
        },
        solutions: [],
      };
    }
    // 在本刻分叉：不下发，或从该刻图单的许可指令时刻中选一个时刻 + 一张图。
    const next = [];
    for (const state of survivors) {
      next.push(state);
      if (state.count >= order.maxCommands) continue;
      const ticket = tickets[i];
      const timeOptions = (ticket.commandTimesMs ?? [ticket.timeMs])
        .filter((tOpt) => refreshTimeLegal(device, tOpt, order.T));
      for (const tOpt of timeOptions) {
        if (tOpt - state.lastT < device.refresh.minGapMs) continue;
        for (const image of ticket.images) {
          if (next.length >= MAX_STATES_PER_LAYER) { truncated = true; break; }
          next.push({seq: [...state.seq, {timeMs: tOpt, image, tickMs: ticket.timeMs}], lastT: tOpt, count: state.count + 1});
          if (nodeBudget-- <= 0) { truncated = true; break; }
        }
        if (truncated && next.length >= MAX_STATES_PER_LAYER) break;
      }
    }
    states = next;
    if (states.length === 0) {      return {
        deviceId: device.id, branch: 'A', truncated,
        diagnosis: {branch: 'solo_prefixes_all_dead', deviceId: device.id, roundHorizonMs: t, reason: `设备 ${device.id} 在刻 ${t}ms 无可继续的合法前缀（刷新许可/次数/间隔限制）`},
        solutions: [],
      };
    }
  }

  // 末层：在完整周期 [0,T] 上做最终守限扫描。
  const alive = [];
  const tailDeaths = [];
  for (const state of states) {
    const v = firstSoloViolation(order, device, state.seq, order.T);
    if (v) tailDeaths.push({state, violation: v});
    else alive.push(state);
  }
  if (alive.length === 0) {
    const killer = tailDeaths.reduce((a, b) => (a.violation.earliestMs <= b.violation.earliestMs ? a : b)).violation;
    return {
      deviceId: device.id, branch: 'A', truncated,
      diagnosis: {
        branch: 'solo_prefixes_all_dead', deviceId: device.id, roundHorizonMs: order.T,
        earliestMs: killer.earliestMs, latestKillMs: Math.max(...tailDeaths.map((d) => d.violation.earliestMs)),
        intervalMs: killer.intervalMs, pointId: killer.probeId, channel: killer.channel,
        error: killer.error, limit: killer.limit,
        reason: `设备 ${device.id}：所有走到圈末的前缀都在单照区违约；最早约 ${killer.earliestMs}ms（${killer.reason}）`,
        killedPrefixCount: tailDeaths.length,
      },
      solutions: [],
    };
  }

  // 守限前缀存在：检查闭环，收集可行解。
  const solutions = [];
  let bestPrefix = null;
  for (const state of alive) {
    const eventsMap = eventsFromSeq(order, device, state.seq);
    const closure = closureReport(order, eventsMap);
    const mine = closure.perDevice[0];
    const candidate = {seq: state.seq, count: state.count, closure: mine};
    if (!bestPrefix || mine.maxLightDiff < bestPrefix.closure.maxLightDiff) bestPrefix = candidate;
    if (mine.closed) {
      solutions.push(candidate);
      if (solutions.length >= MAX_SOLUTIONS_PER_DEVICE) break;
    }
  }
  if (solutions.length > 0) return {deviceId: device.id, branch: 'closed', truncated, solutions, alivePrefixCount: alive.length};

  return {
    deviceId: device.id, branch: 'B', truncated, alivePrefixCount: alive.length,
    diagnosis: {
      branch: 'prefixes_exist_but_not_closed', deviceId: device.id,
      latestValidPrefixEndMs: order.T,
      alivePrefixCount: alive.length,
      best: bestPrefix,
      reason: `设备 ${device.id}：仍有 ${alive.length} 条首圈前缀全程满足单照误差限，但没有一条能在圈末同时回到初始码与初始光；最佳前缀：${bestPrefix.closure.reasons.join('；')}`,
    },
    solutions: [],
  };
}

function mergeCommands(order, pair) {
  const commands = [];
  for (const analysis of pair) {
    const device = order.devices.find((d) => d.id === analysis.deviceId);
    const sol = analysis.solution;
    for (const cmd of sol.seq) commands.push({device: device.id, timeMs: cmd.timeMs, image: cmd.image, tickMs: cmd.tickMs ?? cmd.timeMs});
  }
  commands.sort((a, b) => a.timeMs - b.timeMs || order.devices.findIndex((d) => d.id === a.device) - order.devices.findIndex((d) => d.id === b.device));
  return commands;
}

// 主求解：逐机找闭合可行序列（单照约束与闭环按机独立），再按相机窗口指标选机间组合。
export function solvePlan(order) {
  const analyses = order.devices.map((d) => analyzeDevice(order, d));
  const deadA = analyses.filter((a) => a.branch === 'A').sort((a, b) =>
    (a.diagnosis.earliestMs ?? Infinity) - (b.diagnosis.earliestMs ?? Infinity));
  if (deadA.length > 0) {
    return {ok: false, outcome: 'infeasible', branch: 'solo_prefixes_all_dead', diagnosis: deadA[0].diagnosis, analyses: summarize(analyses)};
  }
  const deadB = analyses.filter((a) => a.branch === 'B');
  if (deadB.length > 0) {
    return {ok: false, outcome: 'infeasible', branch: 'prefixes_exist_but_not_closed', diagnoses: deadB.map((a) => a.diagnosis), diagnosis: deadB[0].diagnosis, analyses: summarize(analyses)};
  }

  // 组合选择：若工单给了固定相机窗口，用其指标选最优机间组合；否则取每机首个可行序列。
  const fixedWindows = order.camera.windows;
  let chosen = null;
  let chosenFixed = null;
  let chosenMetric = Infinity;
  const lists = analyses.map((a) => a.solutions);
  const pairCount = lists[0].length * lists[1].length;
  let evaluated = 0;
  outer:
  for (let i = 0; i < lists[0].length; i += 1) {
    for (let j = 0; j < lists[1].length; j += 1) {
      const pair = [{deviceId: order.devices[0].id, solution: lists[0][i]}, {deviceId: order.devices[1].id, solution: lists[1][j]}];
      const commands = mergeCommands(order, pair);
      evaluated += 1;
      if (fixedWindows.length > 0) {
        const fixed = evaluateWindows(order, commands, fixedWindows);
        if (fixed.metric < chosenMetric - 1e-12) {
          chosenMetric = fixed.metric; chosen = pair; chosenFixed = fixed;
        }
      } else {
        chosen = pair;
        break outer;
      }
      if (evaluated >= 4096) break outer;
    }
  }
  if (!chosen) {
    // 退化：任取首个。
    chosen = [{deviceId: order.devices[0].id, solution: lists[0][0]}, {deviceId: order.devices[1].id, solution: lists[1][0]}];
  }
  const commands = mergeCommands(order, chosen);
  const eventsByDevice = commandsToEvents(order, commands);
  const solo = checkSoloLimits(order, eventsByDevice);
  const closure = closureReport(order, eventsByDevice);
  const fixed = chosenFixed ?? (fixedWindows.length ? evaluateWindows(order, commands, fixedWindows) : null);
  const optimal = order.camera.optimize === false ? null : optimizeCameraWindow(order, commands);

  // 每刻图片数硬上限复核（同刻两机指令一起生效；同机同刻不得重复）。
  const perTick = new Map();
  for (const c of commands) perTick.set(c.timeMs, (perTick.get(c.timeMs) ?? 0) + 1);
  const tickCounts = [...perTick.entries()].map(([timeMs, count]) => ({timeMs, count}));
  const capOk = tickCounts.every((t) => t.count <= order.maxImagesPerTick);

  return {
    ok: true, outcome: 'feasible', branch: 'closed',
    commands,
    schedule: Object.fromEntries(chosen.map((p) => [p.deviceId, p.solution.seq])),
    commandCounts: Object.fromEntries(chosen.map((p) => [p.deviceId, p.solution.seq.length])),
    tickCounts, capOk, pairCount, pairEvaluated: evaluated,
    solo, closure,
    camera: {fixed: fixed ? {metric: fixed.metric, worst: fixed.worst, windows: fixed.windows.map((w) => ({id: w.id, startMs: w.startMs, lengthMs: w.lengthMs}))} : null, optimal},
    analyses: summarize(analyses),
  };
}

function summarize(analyses) {
  return analyses.map((a) => ({
    deviceId: a.deviceId, branch: a.branch, truncated: !!a.truncated,
    solutionCount: a.solutions.length, alivePrefixCount: a.alivePrefixCount ?? null,
    diagnosis: a.diagnosis ?? null,
  }));
}
