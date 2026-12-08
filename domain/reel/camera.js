import {buildProbeCells, buildStepDiffs, integralsOnInterval} from './trajectory.js';
import {lapProbes} from './probes.js';

export {lapProbes} from './probes.js';

function eventsMapFromCommands(order, commands) {
  const map = new Map();
  for (const d of order.devices) map.set(d.id, []);
  // 由指令折叠出有效码变事件（同码不重启）。
  for (const d of order.devices) {
    const rows = commands.filter((c) => c.device === d.id).sort((a, b) => a.timeMs - b.timeMs);
    let code = order.initialByDevice[d.id];
    const events = [];
    for (const row of rows) {
      if (row.image === code) continue;
      events.push({t: row.timeMs, image: row.image});
      code = row.image;
    }
    map.set(d.id, events);
  }
  return map;
}

// 计算一个窗口 [startMs, startMs+lengthMs] 内各搭接点各通道的实际/目标平均光。
export function windowAverages(order, eventsByDevice, probe, startMs, lengthMs) {
  const end = startMs + lengthMs;
  const {cellsByChannel} = buildProbeCells(order, probe, eventsByDevice, Math.max(order.T, end));
  const channels = [];
  for (let c = 0; c < 3; c += 1) {
    const integ = integralsOnInterval(cellsByChannel[c], c, startMs, end);
    channels.push({
      channel: c,
      actualMean: integ.actual / lengthMs,
      targetMean: integ.target / lengthMs,
      diffMean: integ.diff / lengthMs,
      absDiff: Math.abs(integ.diff / lengthMs),
    });
  }
  return channels;
}

// 评估工单给定的一组相机窗口；目标量 = 各窗×各搭接点×各通道 |实际均值-目标均值| 的最大绝对差。
export function evaluateWindows(order, commandsOrEvents, windows) {
  const eventsByDevice = commandsOrEvents instanceof Map
    ? commandsOrEvents
    : eventsMapFromCommands(order, commandsOrEvents ?? []);
  const laps = lapProbes(order);
  const details = [];
  let metric = 0;
  let worst = null;
  for (const win of windows ?? []) {
    const start = win.startMs ?? 0;
    const length = win.lengthMs ?? order.T;
    const probeRows = [];
    for (const probe of laps) {
      const chans = windowAverages(order, eventsByDevice, probe, start, length);
      probeRows.push({probeId: probe.id, channels: chans});
      for (const ch of chans) {
        if (ch.absDiff > metric + 1e-12) {
          metric = ch.absDiff;
          worst = {windowId: win.id ?? null, startMs: start, lengthMs: length, probeId: probe.id, channel: ch.channel, absDiff: ch.absDiff};
        }
      }
    }
    details.push({id: win.id ?? null, startMs: start, lengthMs: length, endMs: start + length, probes: probeRows});
  }
  return {metric, worst, windows: details, lapProbeIds: laps.map((p) => p.id)};
}

// 穷举整数毫秒相机窗口（长度 1..maxLength，起点 0..T-1，允许跨圈），
// 最小化 max_{搭接点,通道} |窗口实际平均光 - 目标平均光|。
// 利用每毫秒积分增量做滑动累加，复杂度 O(T*L*K)，K=搭接点数×3。
export function optimizeCameraWindow(order, commandsOrEvents, opts = {}) {
  const eventsByDevice = commandsOrEvents instanceof Map
    ? commandsOrEvents
    : eventsMapFromCommands(order, commandsOrEvents ?? []);
  const laps = lapProbes(order);
  const T = order.T;
  const maxLength = Math.min(opts.maxLengthMs ?? order.camera.maxWindowMs ?? T, T);
  const minLength = Math.max(1, opts.minLengthMs ?? order.camera.minWindowMs ?? 1);
  if (minLength > maxLength) throw new Error('相机窗口最小长度大于最大长度');
  if (laps.length === 0) {
    return {metric: 0, best: {startMs: 0, lengthMs: minLength, endMs: minLength}, entries: [], note: '无搭接点，相机指标恒为 0'};
  }
  const horizon = T * 2; // 跨圈：起点 <T，长度 ≤T，终点 ≤2T-1
  const entries = [];
  for (const probe of laps) {
    const {steps} = buildStepDiffs(order, probe, eventsByDevice, horizon);
    for (let c = 0; c < 3; c += 1) entries.push({probeId: probe.id, channel: c, step: steps[c]});
  }
  const K = entries.length;
  let best = null;
  const acc = new Float64Array(K);
  for (let s = 0; s < T; s += 1) {
    acc.fill(0);
    const maxE = Math.min(s + maxLength, horizon - 1); // e 为窗口右端（整数）
    for (let e = s + 1; e <= maxE; e += 1) {
      const idx = e - 1; // step[idx] = ∫_idx^{idx+1} g
      for (let k = 0; k < K; k += 1) acc[k] += entries[k].step[idx];
      const length = e - s;
      if (length < minLength) continue;
      let worst = 0;
      let worstK = 0;
      for (let k = 0; k < K; k += 1) {
        const m = Math.abs(acc[k]) / length;
        if (m > worst) { worst = m; worstK = k; }
      }
      if (best == null || worst < best.metric - 1e-12) {
        best = {
          metric: worst,
          startMs: s, lengthMs: length, endMs: e,
          worst: {probeId: entries[worstK].probeId, channel: entries[worstK].channel, absDiff: worst},
        };
      }
    }
  }
  // 取最优窗口的逐点均值明细。
  const detail = evaluateWindows(order, eventsByDevice, [{id: 'optimal', startMs: best.startMs, lengthMs: best.lengthMs}]);
  return {
    metric: best.metric,
    best: {startMs: best.startMs, lengthMs: best.lengthMs, endMs: best.endMs},
    worst: best.worst,
    windowDetail: detail.windows[0],
    lapProbeIds: laps.map((p) => p.id),
  };
}
