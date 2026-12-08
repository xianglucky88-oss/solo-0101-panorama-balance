import {buildProbeCells, firstViolation, deviceClosureAtT} from './trajectory.js';
import {soloProbes} from './probes.js';

// 指令/实收行 → 每机有效码变事件（同码延续；排序）。
export function commandsToEvents(order, commands) {
  const map = new Map();
  for (const d of order.devices) map.set(d.id, []);
  for (const d of order.devices) {
    const rows = (commands ?? [])
      .filter((c) => c.device === d.id)
      .sort((a, b) => a.timeMs - b.timeMs);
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

// 对全部单照点逐通道做精确守限扫描；返回按时间最早排序的违约记录。
export function checkSoloLimits(order, eventsByDevice, horizonMs = order.T, tolOverride = null) {
  const violations = [];
  for (const probe of soloProbes(order)) {
    const device = order.devices[probe.hits[0].deviceIndex];
    const oneMap = new Map([[device.id, eventsByDevice.get(device.id) ?? []]]);
    const {cellsByChannel} = buildProbeCells(order, probe, oneMap, horizonMs);
    for (let c = 0; c < 3; c += 1) {
      const limit = tolOverride ? tolOverride[c] : order.tolSolo[c];
      const v = firstViolation(cellsByChannel[c], c, limit, 0, horizonMs);
      if (v) {
        violations.push({
          probeId: probe.id, deviceId: device.id, channel: c,
          earliestMs: Math.round(v.t * 1000) / 1000,
          intervalMs: v.interval.map((x) => Math.round(x * 1000) / 1000),
          error: Math.round(v.error * 1e6) / 1e6,
          limit,
          reason: `单照点 ${probe.id}（${device.id}）通道 ${'RGB'[c]} 在 ${Math.round(v.t * 100) / 100}ms 实际与目标线性光差 ${v.error.toFixed(4)} 超过限 ${limit}`,
        });
      }
    }
  }
  violations.sort((a, b) => a.earliestMs - b.earliestMs || a.deviceId.localeCompare(b.deviceId));
  return {ok: violations.length === 0, violations};
}

// 逐机闭环：码回初态 + 全有效像素光回初态。
export function closureReport(order, eventsByDevice, lightTol = 1e-6) {
  const perDevice = [];
  let codeClosedAll = true, lightClosedAll = true;
  for (const device of order.devices) {
    const events = eventsByDevice.get(device.id) ?? [];
    let finalCode = order.initialByDevice[device.id];
    for (const ev of events) finalCode = ev.image;
    const codeClosed = finalCode === order.initialByDevice[device.id];
    const closure = deviceClosureAtT(order, device, events, order.T);
    const lightClosed = closure.maxLightDiff <= lightTol;
    codeClosedAll &&= codeClosed;
    lightClosedAll &&= lightClosed;
    perDevice.push({
      deviceId: device.id,
      initialCode: order.initialByDevice[device.id],
      finalCode,
      codeClosed,
      maxLightDiff: closure.maxLightDiff,
      maxLightDiffAtPixel: closure.maxPixel,
      lightClosed,
      validPixelCount: closure.validCount,
      closed: codeClosed && lightClosed,
      reasons: [
        ...(codeClosed ? [] : [`圈末码 ${finalCode} 未回到初始码 ${order.initialByDevice[device.id]}`]),
        ...(lightClosed ? [] : [`圈末光未回初态，最大差 ${closure.maxLightDiff.toExponential(3)}（像素 ${closure.maxPixel}）`]),
      ],
    });
  }
  return {closed: codeClosedAll && lightClosedAll, codeClosed: codeClosedAll, lightClosed: lightClosedAll, perDevice};
}
