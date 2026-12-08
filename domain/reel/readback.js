import {refreshTimeLegal, resolveTicket} from './workorder.js';
import {commandsToEvents, checkSoloLimits, closureReport} from './audit.js';
import {buildProbeCells, integralsOnInterval} from './trajectory.js';
import {evaluateWindows, optimizeCameraWindow} from './camera.js';

// 异常优先级：指令错时最先，其次越出该刻图单，再次同机同刻重复，最后数量上限。
const ANOMALY_PRIORITY = {
  'wrong-time': 1, 'command-time-mismatch': 1, 'refresh-gap': 1,
  'image-not-on-ticket': 2, 'unknown-image': 2, 'unknown-device': 2, 'uncommanded-record': 2,
  'duplicate': 3, 'duplicate-record': 3,
  'command-count-exceeded': 4, 'readback-count-exceeded': 4, 'tick-image-cap': 4,
};

// 接受数组或 {commands:[...]} / {records:[...]} / 逐机 {<deviceId>:[...]} 形态。
export function coerceRows(value, key = 'commands') {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    if (Array.isArray(value[key])) return value[key];
    if (Array.isArray(value.records)) return value.records;
    if (Array.isArray(value.commands)) return value.commands;
    const rows = [];
    for (const [device, list] of Object.entries(value)) {
      if (Array.isArray(list)) for (const row of list) rows.push({device, ...row});
    }
    return rows;
  }
  return [];
}

const timeKey = (t) => (Number.isFinite(Number(t)) ? Number(t) : Infinity);
const deviceRank = (order, id) => {
  const i = order.devices.findIndex((d) => d.id === id);
  return i < 0 ? 999 : i;
};

function makeAnomaly(order, code, device, timeMs, reason, extra = {}) {
  return {
    code,
    priority: ANOMALY_PRIORITY[code] ?? 5,
    device: typeof device === 'string' ? device : (device?.id ?? String(device ?? '?')),
    timeMs: Number.isFinite(Number(timeMs)) ? Number(timeMs) : timeMs,
    sortTime: timeKey(timeMs),
    deviceRank: deviceRank(order, device),
    reason,
    ...extra,
  };
}

function sortAnomalies(order, list) {
  return list.sort((a, b) =>
    a.sortTime - b.sortTime || a.deviceRank - b.deviceRank || a.priority - b.priority || a.code.localeCompare(b.code));
}

// 下载的逐机指令本身必须合法（错时/图单/重复/次数/每刻上限）。
export function validateCommandPlan(order, commands) {
  const rows = coerceRows(commands, 'commands');
  const anomalies = [];
  const seenKey = new Set();
  const perDeviceCount = new Map();
  const perTickCount = new Map();
  const perDeviceTimes = new Map();

  rows.forEach((cmd, idx) => {
    const deviceId = cmd?.device;
    const device = order.devices.find((d) => d.id === deviceId);
    const t = cmd?.timeMs;
    const img = cmd?.image;
    const where = `第 ${idx + 1} 条指令`;
    if (!device) {
      anomalies.push(makeAnomaly(order, 'unknown-device', deviceId ?? `?`, t ?? 0, `${where} 引用了未知设备 ${deviceId}`));
      return;
    }
    const tk = timeKey(t);
    if (!Number.isInteger(Number(t)) || Number(t) < 0 || Number(t) >= order.T || !refreshTimeLegal(device, Number(t), order.T)) {
      anomalies.push(makeAnomaly(order, 'wrong-time', device.id, t,
        `设备 ${device.id} 指令时刻 ${t} 不是 [0,${order.T}) 内满足整数毫秒刷新许可（粒度 ${device.refresh.granularityMs}ms${device.refresh.allowedTimesMs ? '、许可时刻表' : ''}）的整数时刻`,
        {expectedPolicy: device.refresh}));
    }
    const frame = order.frames[img];
    const hasRaster = !!(frame?.devices?.[device.id]);
    if (!frame || !hasRaster) {
      anomalies.push(makeAnomaly(order, 'unknown-image', device.id, t, `设备 ${device.id} 指令引用了无该机位图的图 ${img}`));
    } else {
      const {ticket} = resolveTicket(device, Number(t), cmd.tickMs ?? null);
      if (!ticket || !ticket.images.includes(img)) {
        const licensedAt = device.tickets.filter((x) => x.images.includes(img)).map((x) => x.timeMs);
        anomalies.push(makeAnomaly(order, 'image-not-on-ticket', device.id, t,
          `设备 ${device.id} 在 ${t}ms 换成图 ${img}，超出本机该刻图单${licensedAt.length ? `（该图只获准在 ${licensedAt.join('/')}ms 刻使用）` : '（该图不在任何刻图单中）'}`,
          {image: img, licensedTimesMs: licensedAt}));
      }
    }
    const key = `${device.id}@${t}`;
    if (seenKey.has(key)) {
      anomalies.push(makeAnomaly(order, 'duplicate', device.id, t, `设备 ${device.id} 同机同刻 ${t}ms 指令重复（${where}）`));
    } else seenKey.add(key);

    perDeviceCount.set(device.id, (perDeviceCount.get(device.id) ?? 0) + 1);
    perTickCount.set(String(t), (perTickCount.get(String(t)) ?? 0) + 1);
    if (!perDeviceTimes.has(device.id)) perDeviceTimes.set(device.id, []);
    perDeviceTimes.get(device.id).push(Number(t));
  });

  for (const [deviceId, count] of perDeviceCount) {
    if (count > order.maxCommands) {
      anomalies.push(makeAnomaly(order, 'command-count-exceeded', deviceId, Math.max(...perDeviceTimes.get(deviceId)),
        `设备 ${deviceId} 指令 ${count} 次，超过每机最多 ${order.maxCommands} 次`));
    }
  }
  for (const [tStr, count] of perTickCount) {
    if (count > order.maxImagesPerTick) {
      anomalies.push(makeAnomaly(order, 'tick-image-cap', order.devices[0]?.id ?? '?', Number(tStr),
        `刻 ${tStr}ms 共 ${count} 张图指令，超过每刻最多 ${order.maxImagesPerTick} 张`));
    }
  }
  for (const device of order.devices) {
    const ts = (perDeviceTimes.get(device.id) ?? []).filter(Number.isInteger).sort((a, b) => a - b);
    for (let i = 1; i < ts.length; i += 1) {
      if (ts[i] - ts[i - 1] < device.refresh.minGapMs) {
        anomalies.push(makeAnomaly(order, 'refresh-gap', device.id, ts[i],
          `设备 ${device.id} 相邻刷新间隔 ${ts[i] - ts[i - 1]}ms 小于许可最小间隔 ${device.refresh.minGapMs}ms`));
      }
    }
  }
  return sortAnomalies(order, anomalies);
}

// 回读实收记录校验：错时 / 超出本机该刻图单（含跨刻用图）/ 同机同刻重复 / 与下载指令不符。
export function validateReadback(order, commands, readback) {
  const cmdRows = coerceRows(commands, 'commands');
  const recRows = coerceRows(readback, 'records');
  const commandAnomalies = validateCommandPlan(order, cmdRows).map((a) => ({...a, source: 'command'}));
  const anomalies = [...commandAnomalies];

  const seenKey = new Set();
  const perDeviceCount = new Map();
  const perTickCount = new Map();
  // 指令匹配池：精确 (device,time,image) 优先，其次同机同图不同时。
  const exactMatched = new Set();
  const imageQueues = new Map(); // device|image -> [command rows]
  cmdRows.forEach((c, i) => {
    const k = `${c.device}|${c.image}`;
    if (!imageQueues.has(k)) imageQueues.set(k, []);
    imageQueues.get(k).push({...c, _i: i});
  });

  recRows.forEach((rec, idx) => {
    const deviceId = rec?.device;
    const device = order.devices.find((d) => d.id === deviceId);
    const t = rec?.timeMs;
    const img = rec?.image;
    const where = `实收第 ${idx + 1} 条`;
    if (!device) {
      anomalies.push(makeAnomaly(order, 'unknown-device', deviceId ?? '?', t ?? 0, `${where} 来自未知设备 ${deviceId}`, {source: 'readback'}));
      return;
    }
    if (!Number.isInteger(Number(t)) || Number(t) < 0 || Number(t) >= order.T || !refreshTimeLegal(device, Number(t), order.T)) {
      anomalies.push(makeAnomaly(order, 'wrong-time', device.id, t,
        `设备 ${device.id} 实收时刻 ${t} 错时：不在周期 [0,${order.T}) 或不符合整数毫秒刷新许可`, {source: 'readback'}));
    }
    const frame = order.frames[img];
    if (!frame?.devices?.[device.id]) {
      anomalies.push(makeAnomaly(order, 'unknown-image', device.id, t, `设备 ${device.id} 实收图 ${img} 无该机位图`, {source: 'readback'}));
    } else {
      const {ticket} = resolveTicket(device, Number(t), rec.tickMs ?? null);
      if (!ticket || !ticket.images.includes(img)) {
        const licensedAt = device.tickets.filter((x) => x.images.includes(img)).map((x) => x.timeMs);
        anomalies.push(makeAnomaly(order, 'image-not-on-ticket', device.id, t,
          `设备 ${device.id} 在 ${t}ms 实收换成图 ${img}，超出本机该刻图单${licensedAt.length ? `；该图只获准在别的时刻 ${licensedAt.join('/')}ms 刻使用` : '；该图不在图单'}`,
          {image: img, licensedTimesMs: licensedAt, source: 'readback'}));
      }
    }
    const key = `${device.id}@${t}`;
    const isDuplicate = seenKey.has(key);
    if (isDuplicate) {
      anomalies.push(makeAnomaly(order, 'duplicate', device.id, t, `设备 ${device.id} 同机同刻 ${t}ms 实收记录重复（${where}）`, {source: 'readback'}));
    } else {
      seenKey.add(key);
    }
    perDeviceCount.set(device.id, (perDeviceCount.get(device.id) ?? 0) + 1);
    perTickCount.set(String(t), (perTickCount.get(String(t)) ?? 0) + 1);

    // 与下载指令核对（重复条目不参与匹配，避免叠加噪声掩盖“同机同刻重复”）。
    if (!isDuplicate) {
      const exact = cmdRows.findIndex((c, i) => !exactMatched.has(i) && c.device === device.id && Number(c.timeMs) === Number(t) && c.image === img);
      if (exact >= 0) {
        exactMatched.add(exact);
      } else {
        const queue = imageQueues.get(`${device.id}|${img}`) ?? [];
        const cand = queue.find((c) => !exactMatched.has(c._i));
        if (cand) {
          exactMatched.add(cand._i);
          if (Number(cand.timeMs) !== Number(t)) {
            anomalies.push(makeAnomaly(order, 'command-time-mismatch', device.id, t,
              `设备 ${device.id} 图 ${img} 实收于 ${t}ms，下载指令时刻为 ${cand.timeMs}ms（指令错时）`,
              {image: img, expectedTimeMs: cand.timeMs, source: 'readback'}));
          }
        } else {
          anomalies.push(makeAnomaly(order, 'uncommanded-record', device.id, t,
            `设备 ${device.id} ${where} 图 ${img} 在下载指令中无对应条目`, {image: img, source: 'readback'}));
        }
      }
    }
  });

  for (const [deviceId, count] of perDeviceCount) {
    if (count > order.maxCommands) {
      anomalies.push(makeAnomaly(order, 'readback-count-exceeded', deviceId, recRows.filter((r) => r.device === deviceId).map((r) => Number(r.timeMs)).sort((a, b) => a - b).at(-1),
        `设备 ${deviceId} 实收 ${count} 条刷新，超过每机最多 ${order.maxCommands} 次`, {source: 'readback'}));
    }
  }
  for (const [tStr, count] of perTickCount) {
    if (count > order.maxImagesPerTick) {
      anomalies.push(makeAnomaly(order, 'tick-image-cap', order.devices[0]?.id ?? '?', Number(tStr),
        `刻 ${tStr}ms 实收 ${count} 张图，超过每刻最多 ${order.maxImagesPerTick} 张`, {source: 'readback'}));
    }
  }

  const missingReceipts = cmdRows
    .map((c, i) => ({cmd: c, matched: exactMatched.has(i)}))
    .filter((x) => !x.matched)
    .map((x) => ({device: x.cmd.device, timeMs: x.cmd.timeMs, image: x.cmd.image, note: '漏收/漏指令：设备延续上次目标码，实际光继续演进'}));

  return {anomalies: sortAnomalies(order, anomalies), missingReceipts};
}

// 按合法实收记录计算发光（探针轨迹）、曝光（周期积分）、闭环与相机窗口。
export function computeActuals(order, records) {
  const eventsByDevice = commandsToEvents(order, coerceRows(records, 'records'));
  const solo = checkSoloLimits(order, eventsByDevice);
  const closure = closureReport(order, eventsByDevice);
  const exposure = [];
  for (const probe of order.probes) {
    const oneMap = new Map(probe.hits.map((h) => [order.devices[h.deviceIndex].id, eventsByDevice.get(order.devices[h.deviceIndex].id) ?? []]));
    const {cellsByChannel} = buildProbeCells(order, probe, oneMap, order.T);
    const channels = [];
    for (let c = 0; c < 3; c += 1) {
      const integ = integralsOnInterval(cellsByChannel[c], c, 0, order.T);
      channels.push({channel: c, exposureLightMs: integ.actual, meanLight: integ.actual / order.T, targetExposureLightMs: integ.target});
    }
    exposure.push({probeId: probe.id, coverage: probe.coverage, channels});
  }
  const cameraFixed = order.camera.windows.length ? evaluateWindows(order, eventsByDevice, order.camera.windows) : null;
  const cameraOptimal = order.camera.optimize === false ? null : optimizeCameraWindow(order, eventsByDevice);
  const effectiveTimeline = Object.fromEntries(order.devices.map((d) => [
    d.id,
    (eventsByDevice.get(d.id) ?? []).map((e) => ({timeMs: e.t, image: e.image})),
  ]));
  return {eventsByDevice, solo, closure, exposure, cameraFixed, cameraOptimal, effectiveTimeline};
}

// 完整验单：返回拒验/不签/签单三态与最早异常。
export function verifyReadback(order, commands, readback) {
  const {anomalies, missingReceipts} = validateReadback(order, commands, readback);
  if (anomalies.length > 0) {
    const first = anomalies[0];
    return {
      verdict: 'rejected',
      signed: false,
      rejected: true,
      firstAnomaly: {device: first.device, timeMs: first.timeMs, code: first.code, reason: first.reason},
      anomalies,
      missingReceipts,
      summary: `拒验：最早异常为设备 ${first.device} 在 ${String(first.timeMs)}ms（${first.code}）：${first.reason}`,
    };
  }
  const actuals = computeActuals(order, readback);
  const reasons = [];
  if (!actuals.solo.ok) reasons.push(...actuals.solo.violations.slice(0, 10).map((v) => v.reason));
  if (!actuals.closure.closed) for (const d of actuals.closure.perDevice) reasons.push(...d.reasons);
  const signed = actuals.solo.ok && actuals.closure.closed;
  return {
    verdict: signed ? 'signed' : 'not-signed',
    signed,
    rejected: false,
    anomalies: [],
    missingReceipts,
    actuals: {
      solo: actuals.solo,
      closure: actuals.closure,
      exposure: actuals.exposure,
      cameraFixed: actuals.cameraFixed ? {metric: actuals.cameraFixed.metric, worst: actuals.cameraFixed.worst} : null,
      cameraOptimal: actuals.cameraOptimal ? {metric: actuals.cameraOptimal.metric, best: actuals.cameraOptimal.best, worst: actuals.cameraOptimal.worst} : null,
      effectiveTimeline: actuals.effectiveTimeline,
    },
    summary: signed
      ? `签单：${order.name} 首圈单照逐通道误差守限，两机码与光均回到初态；相机最优窗口最大平均差 ${actuals.cameraOptimal?.metric?.toFixed(6) ?? '—'}`
      : `验讫不签：合法实收记录下仍有 ${reasons.length} 项不闭合/越限`,
    reasons,
  };
}
