import {integer, number, requireValue, text} from '../../core/validation.js';
import {devicePoint} from '../transform.js';
import {emission} from '../transfer.js';

// 循环走片校样工单 (reel-proof work order), schema version 1.
// 所有时刻均为整数毫秒，周期 T=periodMs；指令时刻落在 [0,T)，圈末 T 不得追加刷新。

export const REEL_VERSION = 1;
export const HARD_MAX_COMMANDS_PER_DEVICE = 8; // 每机最多八次
export const HARD_MAX_IMAGES_PER_TICK = 4;     // 每刻最多四张图
export const LIGHT_EPS = 1e-9;

const clone = (value) => JSON.parse(JSON.stringify(value));

export function normalizeTolerance(value) {
  if (Array.isArray(value)) {
    requireValue(value.length === 3, '单照误差限须为单值或三通道数组');
    return value.map((v) => number(v, 0, 10, '单照逐通道误差限'));
  }
  const v = number(value ?? 0.08, 0, 10, '单照误差限');
  return [v, v, v];
}

function normalizeRefresh(raw) {
  const r = raw ?? {};
  const granularityMs = integer(r.granularityMs ?? 1, 1, 60000, '刷新整数毫秒粒度');
  let allowedTimesMs = null;
  if (r.allowedTimesMs != null) {
    requireValue(Array.isArray(r.allowedTimesMs) && r.allowedTimesMs.length > 0, '刷新许可时刻须为非空整数数组');
    allowedTimesMs = [...new Set(r.allowedTimesMs.map((t) => integer(t, 0, 120000, '刷新许可时刻')))].sort((a, b) => a - b);
  }
  const minGapMs = integer(r.minGapMs ?? 0, 0, 120000, '同机两次刷新最小间隔');
  return {granularityMs, allowedTimesMs, minGapMs};
}

function normalizeTickets(rawTickets, deviceId, frameIds, T) {
  const tickets = (rawTickets ?? []).map((ticket, i) => {
    const timeMs = integer(ticket.timeMs, 0, T - 1, `设备 ${deviceId} 第 ${i + 1} 刻时刻`);
    const images = ticket.images;
    requireValue(Array.isArray(images) && images.length >= 1, `设备 ${deviceId} 时刻 ${timeMs} 图单不能为空`);
    requireValue(images.length <= HARD_MAX_IMAGES_PER_TICK, `设备 ${deviceId} 刻 ${timeMs} 图单超过四张`);
    const ids = [];
    for (const image of images) {
      const id = text(image, `设备 ${deviceId} 刻 ${timeMs} 图号`);
      requireValue(frameIds.has(id), `设备 ${deviceId} 刻 ${timeMs} 图单引用了未定义图 ${id}`);
      requireValue(!ids.includes(id), `设备 ${deviceId} 刻 ${timeMs} 图单内图 ${id} 重复`);
      ids.push(id);
    }
    // 该刻允许的具体刷新时刻（整数毫秒）；缺省即只在刻点本身下发（同刻同步）。
    let commandTimesMs = null;
    if (ticket.commandTimesMs != null) {
      requireValue(Array.isArray(ticket.commandTimesMs) && ticket.commandTimesMs.length > 0, `设备 ${deviceId} 刻 ${timeMs} 指令时刻表须非空`);
      commandTimesMs = [...new Set(ticket.commandTimesMs.map((t) => integer(t, 0, T - 1, `设备 ${deviceId} 刻 ${timeMs} 指令时刻`)))].sort((a, b) => a - b);
      requireValue(commandTimesMs.some((t) => true), '');
    }
    return {timeMs, images: ids, commandTimesMs};
  });
  tickets.sort((a, b) => a.timeMs - b.timeMs);
  const times = new Set();
  for (const ticket of tickets) {
    requireValue(!times.has(ticket.timeMs), `设备 ${deviceId} 同一刻 ${ticket.timeMs} 出现两张图单`);
    times.add(ticket.timeMs);
  }
  return tickets;
}

// 由装机/转光关系求某幕面坐标在某设备上的有效像素与通道稳态线性光。
export function probeHit(device, x, y) {
  const [u, v] = devicePoint(device.transform, x, y);
  if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
  const px = Math.min(device.width - 1, Math.floor(u * device.width));
  const py = Math.min(device.height - 1, Math.floor(v * device.height));
  return {u, v, px, py};
}

export function steadyChannel(frameRaster, device, px, py, channel) {
  const bytes = frameRaster; // Uint8Array|number[]，设备位图 RGB 交错
  const offset = (py * device.width + px) * 3 + channel;
  return emission(bytes[offset], device);
}

export function normalizeOrder(input) {
  requireValue(input && typeof input === 'object', '工单须为 JSON 对象');
  requireValue(input.version === REEL_VERSION, '工单版本须为 1');
  const T = integer(input.periodMs, 1, 600000, '周期');
  const wall = {width: integer(input.wall?.width, 1, 4096, '幕宽'), height: integer(input.wall?.height, 1, 4096, '幕高')};
  const tolSolo = normalizeTolerance(input.tolerance?.solo ?? input.tolerance);
  const maxCommands = integer(input.maxCommandsPerDevice ?? HARD_MAX_COMMANDS_PER_DEVICE, 1, HARD_MAX_COMMANDS_PER_DEVICE, '每机指令上限');
  const maxImagesPerTick = integer(input.maxImagesPerTick ?? HARD_MAX_IMAGES_PER_TICK, 1, HARD_MAX_IMAGES_PER_TICK, '每刻图片上限');
  requireValue(maxImagesPerTick <= HARD_MAX_IMAGES_PER_TICK, '每刻最多四张图');

  const rawFrames = input.frames ?? {};
  const frameIds = new Set(Object.keys(rawFrames));
  requireValue(frameIds.size > 0, '工单未给任何图');

  const initialRaw = input.initialImage;
  const initialByDevice = {};
  if (typeof initialRaw === 'string') {
    requireValue(frameIds.has(initialRaw), `初始图 ${initialRaw} 未在图册中`);
    for (const d of input.devices ?? []) initialByDevice[d.id] = initialRaw;
  } else if (initialRaw && typeof initialRaw === 'object') {
    for (const [deviceId, frameId] of Object.entries(initialRaw)) {
      requireValue(frameIds.has(frameId), `设备 ${deviceId} 初始图 ${frameId} 未在图册中`);
      initialByDevice[deviceId] = frameId;
    }
  } else {
    throw new Error('初始图缺失');
  }

  const seenDeviceIds = new Set();
  const devices = (input.devices ?? []).map((raw, index) => {
    const id = text(raw.id, '设备编号');
    requireValue(!seenDeviceIds.has(id), `设备编号重复 ${id}`);
    seenDeviceIds.add(id);
    const width = integer(raw.width, 1, 4096, `设备 ${id} 宽`);
    const height = integer(raw.height, 1, 4096, `设备 ${id} 高`);
    const transform = (raw.transform ?? []).map((v) => number(v, -4096, 4096, `设备 ${id} 仿射系数`));
    requireValue(transform.length === 6, `设备 ${id} 仿射须为六系数`);
    const det = transform[0] * transform[3] - transform[1] * transform[2];
    requireValue(Math.abs(det) >= 1e-3, `设备 ${id} 足迹退化`);
    const device = {
      id, index, width, height, transform: {a: transform[0], b: transform[1], c: transform[2], d: transform[3], tx: transform[4], ty: transform[5], det},
      feather: number(raw.feather ?? 0.2, 0.01, 0.5, `设备 ${id} 羽化`),
      black: number(raw.black ?? 0, 0, 0.25, `设备 ${id} 黑位`),
      range: number(raw.range ?? 1, 0.05, 1, `设备 ${id} 亮度范围`),
      gamma: number(raw.gamma ?? 1, 0.5, 4, `设备 ${id} 伽马`),
      transitionMs: integer(raw.transitionMs ?? 0, 0, 600000, `设备 ${id} 实测渡亮时间`),
      refresh: normalizeRefresh(raw.refresh),
      tickets: [],
    };
    device.tickets = normalizeTickets(raw.tickets, id, frameIds, T);
    for (const frameId of new Set([...device.tickets.flatMap((t) => t.images), initialByDevice[id]].filter(Boolean))) {
      const frame = rawFrames[frameId];
      const ras = frame?.devices?.[id];
      requireValue(ras && Array.isArray(ras.pixels) && ras.pixels.length === width * height * 3,
        `设备 ${id} 缺图 ${frameId} 的 ${width}x${height} 位图`);
    }
    requireValue(initialByDevice[id], `设备 ${id} 未指定初始图`);
    return device;
  });
  requireValue(devices.length === 2, '循环走片校样须给两台光机');
  const deviceIds = new Set(devices.map((d) => d.id));
  requireValue(Object.keys(initialByDevice).every((id) => deviceIds.has(id)), '初始图按机指定了未知设备');

  // 图册归一化：设备位图转 Uint8Array；墙目标图保留 RGB。
  const frames = {};
  for (const [id, raw] of Object.entries(rawFrames)) {
    const frame = {id, wall: null, devices: {}};
    if (raw.wall) {
      const w = integer(raw.wall.width ?? wall.width, 1, 4096, `图 ${id} 幕宽`);
      const h = integer(raw.wall.height ?? wall.height, 1, 4096, `图 ${id} 幕高`);
      requireValue(Array.isArray(raw.wall.rgb) && raw.wall.rgb.length === w * h * 3, `图 ${id} 墙 RGB 长度不符`);
      frame.wall = {width: w, height: h, rgb: Uint8Array.from(raw.wall.rgb, (v) => integer(v, 0, 255, `图 ${id} 通道`))};
    }
    for (const d of devices) {
      const ras = raw.devices?.[d.id];
      if (ras) {
        requireValue(Array.isArray(ras.pixels) && ras.pixels.length === d.width * d.height * 3, `图 ${id} 设备 ${d.id} 位图长度不符`);
        frame.devices[d.id] = {width: d.width, height: d.height, pixels: Uint8Array.from(ras.pixels, (v) => integer(v, 0, 255, `图 ${id} 设备 ${d.id} 通道`))};
      }
    }
    frames[id] = frame;
  }

  // 全圈目标换画刻（循环）。t=0 缺省补初始图；若给了 t=0 必须就是初始态。
  const ticks = (input.targetTicks ?? []).map((tick) => ({
    timeMs: integer(tick.timeMs, 0, T - 1, '目标换画刻'),
    image: text(tick.image, '目标图号'),
  }));
  for (const tick of ticks) requireValue(frameIds.has(tick.image), `目标换画刻引用未定义图 ${tick.image}`);
  ticks.sort((a, b) => a.timeMs - b.timeMs);
  const tickTimes = new Set();
  for (const tick of ticks) {
    requireValue(!tickTimes.has(tick.timeMs), `目标换画刻时刻 ${tick.timeMs} 重复`);
    tickTimes.add(tick.timeMs);
  }
  if (ticks.length === 0 || ticks[0].timeMs !== 0) ticks.unshift({timeMs: 0, image: initialRaw && typeof initialRaw === 'string' ? initialRaw : Object.values(initialByDevice)[0]});
  else requireValue(ticks[0].image === (typeof initialRaw === 'string' ? initialRaw : ticks[0].image), '开场 t=0 目标须为初始图');

  // 监测点：连续幕面坐标（默认按整数像素索引取中心 +0.5），几何推导单照/搭接。
  const probes = (input.probes ?? []).map((raw, i) => {
    const id = text(raw.id ?? `P${i + 1}`, '监测点编号');
    let x = Number(raw.x), y = Number(raw.y);
    requireValue(Number.isFinite(x) && Number.isFinite(y), `监测点 ${id} 坐标无效`);
    if (!raw.coord) { x += 0.5; y += 0.5; } // 整数像素索引 → 像素中心
    requireValue(x >= 0 && x <= wall.width && y >= 0 && y <= wall.height, `监测点 ${id} 超出幕面`);
    const hits = devices.map((d) => {
      const hit = probeHit(d, x, y);
      return hit ? {deviceIndex: d.index, deviceId: d.id, ...hit} : null;
    }).filter(Boolean);
    return {id, x, y, role: raw.role ?? null, hits, coverage: hits.length};
  });

  const cameraRaw = input.camera ?? {};
  const camera = {
    maxWindowMs: integer(cameraRaw.maxWindowMs ?? T, 1, T, '相机窗口最大长度'),
    minWindowMs: integer(cameraRaw.minWindowMs ?? 1, 1, T, '相机窗口最小长度'),
    optimize: cameraRaw.optimize !== false,
    windows: Array.isArray(cameraRaw.windows) ? cameraRaw.windows.map((w, i) => ({
      id: text(w.id ?? `W${i + 1}`, '相机窗口编号'),
      startMs: w.startMs == null ? null : integer(w.startMs, 0, T - 1, '相机窗口起点'),
      lengthMs: integer(w.lengthMs ?? cameraRaw.lengthMs ?? T, 1, cameraRaw.maxWindowMs ?? T, '相机窗口长度'),
    })) : [],
  };

  return {
    kind: 'reel-proof-workorder', version: REEL_VERSION,
    name: typeof input.name === 'string' ? input.name : '未命名循环走片校样',
    T, wall, tolSolo, maxCommands, maxImagesPerTick,
    devices, frames, initialByDevice, ticks, probes, camera,
    raw: clone(input),
  };
}

export function loadOrderJson(text) {
  return normalizeOrder(JSON.parse(text));
}

// 某机在某时刻是否满足整数毫秒刷新许可（周期界 [0,T) 由 T 给出）。
export function refreshTimeLegal(device, t, T) {
  if (!Number.isInteger(t) || t < 0 || t >= T) return false;
  const r = device.refresh;
  if (t % r.granularityMs !== 0) return false;
  if (r.allowedTimesMs && !r.allowedTimesMs.includes(t)) return false;
  return true;
}

export function ticketAt(device, t) {
  return device.tickets.find((ticket) => ticket.timeMs === t) ?? null;
}

// 定位某条指令/实收记录所属的“本机该刻图单”：优先显式 tickMs，其次刻点时刻，再次该刻声明的指令时刻。
export function resolveTicket(device, t, tickMs = null) {
  if (tickMs != null && Number.isFinite(Number(tickMs))) {
    const byTick = device.tickets.find((x) => x.timeMs === Number(tickMs));
    if (byTick) return {ticket: byTick, mode: 'tick'};
  }
  const exact = device.tickets.find((x) => x.timeMs === Number(t));
  if (exact) return {ticket: exact, mode: 'exact'};
  const byCommandTime = device.tickets.find((x) => Array.isArray(x.commandTimesMs) && x.commandTimesMs.includes(Number(t)));
  if (byCommandTime) return {ticket: byCommandTime, mode: 'command-times'};
  return {ticket: null, mode: null};
}

export function imageAllowedAt(order, deviceId, t, imageId) {
  const device = order.devices.find((d) => d.id === deviceId);
  if (!device) return false;
  const ticket = ticketAt(device, t);
  return !!ticket && ticket.images.includes(imageId);
}

// 初始稳态线性光场（某机全部有效像素 ×3）。
export function initialField(order, device) {
  const frameId = order.initialByDevice[device.id];
  const raster = order.frames[frameId].devices[device.id].pixels;
  const field = new Float64Array(device.width * device.height * 3);
  for (let py = 0; py < device.height; py += 1) {
    for (let px = 0; px < device.width; px += 1) {
      for (let c = 0; c < 3; c += 1) {
        const k = (py * device.width + px) * 3 + c;
        field[k] = emission(raster[k], device);
      }
    }
  }
  return field;
}

export {emission};
