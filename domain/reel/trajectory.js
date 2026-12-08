import {probeHit, steadyChannel} from './workorder.js';
import {linear, emission} from '../transfer.js';

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// 把某机的原始指令/实收记录折叠成“目标码改变”事件序列。
// 开场为初始图稳态；同码指令不重启过渡（码不变则继续）。
export function collapseEvents(records, deviceId, initialId) {
  const rows = records
    .filter((r) => r.device === deviceId)
    .map((r) => ({t: r.timeMs, image: r.image}))
    .sort((a, b) => a.t - b.t);
  const events = [];
  let code = initialId;
  for (const row of rows) {
    if (row.image === code) continue;
    events.push({t: row.t, image: row.image});
    code = row.image;
  }
  return {events, finalCode: code};
}

// 周期目标光：给定幕面坐标取当时生效目标帧的线性光（墙 RGB → 线性，沿用 transfer.linear）。
export function targetLightAt(order, frameId, x, y, channel) {
  const frame = order.frames[frameId];
  const wall = frame.wall;
  const ix = Math.max(0, Math.min(wall.width - 1, Math.floor(x)));
  const iy = Math.max(0, Math.min(wall.height - 1, Math.floor(y)));
  const byte = wall.rgb[(iy * wall.width + ix) * 3 + channel];
  return linear(byte);
}

export function activeTargetFrameAt(order, t) {
  const T = order.T;
  const tt = ((t % T) + T) % T;
  let active = order.ticks[0];
  for (const tick of order.ticks) {
    if (tick.timeMs <= tt) active = tick;
    else break;
  }
  return active;
}

// 单机单探针对应像素、单通道的分段线性实际光（覆盖 [0,T]）。
// 每段 {a,b,va,vb}：t∈[a,b] 时 L 从 va 等速到 vb。
export function deviceChannelSegments(order, device, events, hit, channel, horizon) {
  const frameOf = (imageId) => order.frames[imageId].devices[device.id].pixels;
  const v0 = steadyChannel(frameOf(order.initialByDevice[device.id]), device, hit.px, hit.py, channel);
  const segs = [];
  // 当前过渡斜坡：t0 锚点时刻，from=锚点实际光，to=新码稳态，tau=本机渡亮时间。
  let ramp = {t0: 0, from: v0, to: v0, tau: device.transitionMs};
  let emittedTo = 0;

  const valueAt = (r, t) => {
    if (r.tau <= 0) return t >= r.t0 ? r.to : r.from;
    const u = clamp01((t - r.t0) / r.tau);
    return r.from + (r.to - r.from) * u;
  };
  const emitUntil = (endT) => {
    if (endT <= emittedTo) return;
    const rampEnd = ramp.tau > 0 ? ramp.t0 + ramp.tau : ramp.t0;
    const kink = Math.min(endT, rampEnd);
    if (kink > ramp.t0) {
      segs.push({a: emittedTo, b: kink, va: valueAt(ramp, emittedTo), vb: valueAt(ramp, kink)});
    } else if (kink === ramp.t0 && emittedTo < ramp.t0) {
      // 过渡时长 0：旧斜坡到 t0 为止（下面新斜坡从 t0 取新值）。
    }
    if (endT > kink) {
      const flatStart = Math.max(kink, ramp.t0);
      segs.push({a: flatStart, b: endT, va: ramp.to, vb: ramp.to});
    }
    emittedTo = endT;
  };

  for (const ev of events) {
    const t = ev.t;
    if (t > horizon) break;
    emitUntil(t);
    const anchor = valueAt(ramp, t);
    const to = steadyChannel(frameOf(ev.image), device, hit.px, hit.py, channel);
    ramp = {t0: t, from: anchor, to, tau: device.transitionMs};
  }
  emitUntil(horizon);
  // 清理可能的零长段并合并相邻同值段（保持端点约定）。
  return segs.filter((s) => s.b > s.a);
}

function segValueLeft(segs, t) {
  // t 处取左侧极限（单元格右端点用）。
  let value = segs[0]?.va ?? 0;
  for (const s of segs) {
    if (t >= s.a && t <= s.b) {
      const u = s.b === s.a ? 0 : (t - s.a) / (s.b - s.a);
      value = s.va + (s.vb - s.va) * u;
      if (t === s.b) return s.vb;
    }
  }
  return value;
}
function segValueRight(segs, t) {
  // t 处取右侧极限（单元格左端点用；tau=0 跳变时取新值）。
  for (const s of segs) {
    if (t >= s.a && t <= s.b) {
      if (t === s.a) return s.va;
      const u = s.b === s.a ? 0 : (t - s.a) / (s.b - s.a);
      return s.va + (s.vb - s.va) * u;
    }
  }
  return segs[segs.length - 1]?.vb ?? 0;
}

// 为一个探针构造统一单元格剖分：断点含全部设备分段边界与目标换画刻（含跨圈副本）。
// cells[c] = [{l,r,al,ar,tgt}]，实际光在 [l,r] 上由 al 线性到 ar，目标为常数 tgt。
export function buildProbeCells(order, probe, eventsByDevice, horizonMs) {
  const H = horizonMs ?? order.T;
  const breaks = new Set([0, H]);
  const deviceSegs = new Map(); // deviceIndex -> channel -> segs
  for (const hit of probe.hits) {
    const device = order.devices[hit.deviceIndex];
    const events = eventsByDevice.get(device.id) ?? [];
    const byChannel = [];
    for (let c = 0; c < 3; c += 1) {
      const segs = deviceChannelSegments(order, device, events, hit, c, H);
      byChannel[c] = segs;
      for (const s of segs) { breaks.add(s.a); breaks.add(s.b); }
      for (const ev of events) { breaks.add(ev.t); breaks.add(ev.t + device.transitionMs); }
    }
    deviceSegs.set(device.id, byChannel);
  }
  // 目标换画刻的周期副本（支持跨圈窗口）。
  for (const tick of order.ticks) {
    for (let base = 0; tick.timeMs + base < H + 1e-9; base += order.T) breaks.add(tick.timeMs + base);
  }
  const xs = [...breaks].filter((t) => t >= 0 && t <= H).sort((a, b) => a - b);
  const cellsByChannel = [[], [], []];
  for (let i = 0; i < xs.length - 1; i += 1) {
    const l = xs[i], r = xs[i + 1];
    if (r - l <= 1e-12) continue;
    const mid = (l + r) / 2;
    const targetFrameAtL = activeTargetFrameAt(order, l + 1e-9); // 左端点按新刻生效
    for (let c = 0; c < 3; c += 1) {
      let al = 0, ar = 0;
      for (const hit of probe.hits) {
        const segs = deviceSegs.get(hit.deviceId)[c];
        al += segValueRight(segs, l);
        ar += segValueLeft(segs, r);
      }
      const tgt = targetLightAt(order, targetFrameAtL.image, probe.x, probe.y, c);
      void mid;
      cellsByChannel[c].push({l, r, al, ar, tgt});
    }
  }
  return {cellsByChannel, horizon: H};
}

function cellActualAt(cell, t) {
  const u = (t - cell.l) / (cell.r - cell.l);
  return cell.al + (cell.ar - cell.al) * u;
}

// 区间 [lo,hi] 上 |实际-目标| 的最大值及最早达到位置（精确到线性交叉）。
export function maxErrorOnInterval(cells, c, lo, hi) {
  let max = -1, at = lo;
  for (const cell of cells) {
    if (cell.r <= lo || cell.l >= hi) continue;
    const cl = Math.max(cell.l, lo), cr = Math.min(cell.r, hi);
    if (cr <= cl) continue;
    const vl = cellActualAt(cell, cl) - cell.tgt;
    const vr = cellActualAt(cell, cr) - cell.tgt;
    for (const [t, e] of [[cl, vl], [cr, vr]]) {
      const ae = Math.abs(e);
      if (ae > max + 1e-12) { max = ae; at = t; }
    }
  }
  return {max, at};
}

// 最早使 |误差| > limit 的时刻；返回 null 表示全程守限。
export function firstViolation(cells, c, limit, lo = 0, hi = null) {
  const H = cells[cells.length - 1]?.r ?? lo;
  const end = hi ?? H;
  for (const cell of cells) {
    if (cell.r <= lo || cell.l >= end) continue;
    const cl = Math.max(cell.l, lo), cr = Math.min(cell.r, end);
    if (cr <= cl) continue;
    const eL = cellActualAt(cell, cl) - cell.tgt;
    const eR = cellActualAt(cell, cr) - cell.tgt;
    // 仿射误差 e(t)；检查端点与越过 ±limit 的最早交叉。
    const candidates = [{t: cl, e: eL}, {t: cr, e: eR}];
    for (const bound of [limit, -limit]) {
      if (Math.abs(eR - eL) > 1e-15) {
        const tc = cl + (bound - eL) * (cr - cl) / (eR - eL);
        if (tc > cl + 1e-12 && tc < cr - 1e-12) candidates.push({t: tc, e: bound});
      }
    }
    candidates.sort((a, b) => a.t - b.t);
    for (const cand of candidates) {
      if (Math.abs(cand.e) > limit + 1e-10) return {t: cand.t, interval: [cell.l, cell.r], error: Math.abs(cand.e), limit, channel: c};
    }
  }
  return null;
}

// 区间积分：实际光 ∫L dt 与目标光 ∫G dt（线性光·毫秒）。
export function integralsOnInterval(cells, c, lo, hi) {
  let act = 0, tgt = 0;
  for (const cell of cells) {
    if (cell.r <= lo || cell.l >= hi) continue;
    const cl = Math.max(cell.l, lo), cr = Math.min(cell.r, hi);
    if (cr <= cl) continue;
    const aL = cellActualAt(cell, cl), aR = cellActualAt(cell, cr);
    act += (aL + aR) / 2 * (cr - cl);
    tgt += cell.tgt * (cr - cl);
  }
  return {actual: act, target: tgt, diff: act - tgt};
}

// 每毫秒整数格上的 g=实际-目标 积分（供相机窗口滑动枚举 O(1) 查询）。
export function buildStepDiffs(order, probe, eventsByDevice, horizonMs) {
  const {cellsByChannel, horizon} = buildProbeCells(order, probe, eventsByDevice, horizonMs);
  const steps = [0, 1, 2].map(() => new Float64Array(horizon));
  for (let c = 0; c < 3; c += 1) {
    for (let t = 0; t < horizon; t += 1) {
      const {diff} = integralsOnInterval(cellsByChannel[c], c, t, t + 1);
      steps[c][t] = diff;
    }
  }
  return {steps, horizon, cellsByChannel};
}

// 全机有效像素在 T 时刻的实际光场与末码（闭环用）。
export function deviceClosureAtT(order, device, events, T) {
  const N = device.width * device.height;
  const valid = new Uint8Array(N);
  for (let py = 0; py < device.height; py += 1) {
    for (let px = 0; px < device.width; px += 1) {
      const u = (px + 0.5) / device.width, v = (py + 0.5) / device.height;
      const [wx, wy] = [device.transform.a * u + device.transform.b * v + device.transform.tx,
                        device.transform.c * u + device.transform.d * v + device.transform.ty];
      valid[py * device.width + px] = wx >= 0 && wy >= 0 && wx <= order.wall.width && wy <= order.wall.height ? 1 : 0;
    }
  }
  const initRaster = order.frames[order.initialByDevice[device.id]].devices[device.id].pixels;
  const from = new Float64Array(N * 3), to = new Float64Array(N * 3);
  for (let k = 0; k < N * 3; k += 1) { from[k] = emission(initRaster[k], device); to[k] = from[k]; }
  const initField = new Float64Array(from); // 开场初始稳态（重放前快照）
  let t0 = 0;
  const tau = device.transitionMs;
  const valueAt = (t) => {
    const out = new Float64Array(N * 3);
    if (tau <= 0) { for (let k = 0; k < N * 3; k += 1) out[k] = t >= t0 ? to[k] : from[k]; return out; }
    const u = clamp01((t - t0) / tau);
    for (let k = 0; k < N * 3; k += 1) out[k] = from[k] + (to[k] - from[k]) * u;
    return out;
  };
  for (const ev of events) {
    if (ev.t >= T) break;
    const anchor = valueAt(ev.t);
    const raster = order.frames[ev.image].devices[device.id].pixels;
    for (let k = 0; k < N * 3; k += 1) { from[k] = anchor[k]; to[k] = emission(raster[k], device); }
    t0 = ev.t;
  }
  const atT = valueAt(T);
  let maxLightDiff = 0, maxPixel = -1;
  for (let p = 0; p < N; p += 1) {
    if (!valid[p]) continue;
    for (let c = 0; c < 3; c += 1) {
      const k = p * 3 + c;
      const d = Math.abs(atT[k] - initField[k]);
      if (d > maxLightDiff) { maxLightDiff = d; maxPixel = p; }
    }
  }
  return {atT, initField, maxLightDiff, maxPixel, validCount: valid.reduce((a, b) => a + b, 0)};
}
