// 接线工单领域模型：
//  - 幕格坐标从左上计，格 (x,y) 的中心为 (x+0.5, y+0.5)；
//  - 光机足迹为幕上的整数格矩形，源内窗口与设备栅格等尺寸，1 源像素对应 1 幕格；
//  - 接法 flip=true 表示“逐行左右翻转”：窗口内列号 j -> window.width-1-j（行号不变）；
//  - 同一源像素被多台光机共用同一份 RGB（所有路径都从同一个栅格读数）；
//  - 同一幕格上各路径的线性光相加，不裁剪。

import { Rat, ZERO, codeToLight } from './rat.js';

export const LIMITS = {
  maxSources: 3,
  maxMachines: 4,
  maxAdjustablePixelsPerSource: 12,
  maxCodesPerSource: 4,
};

export function findById(list, id, label) {
  const item = list.find((it) => it.id === id);
  if (!item) throw new Error(`${label}不存在：${id}`);
  return item;
}

export function getCalibration(order, machineId) {
  const d = order.calibration?.default ?? { black: '0', gamma: '1', fullIncrement: '1' };
  const over = order.calibration?.byMachine?.[machineId];
  const raw = { ...d, ...(over ?? {}) };
  return {
    black: Rat.from(raw.black ?? '0'),
    fullIncrement: Rat.from(raw.fullIncrement ?? raw.range ?? '1'),
    gamma: Number(raw.gamma ?? 1),
  };
}

/** 工单静态校验；返回错误数组（空数组表示规格可用）。 */
export function validateOrder(order) {
  const errors = [];
  const err = (m) => errors.push(m);

  if (!order || typeof order !== 'object') return ['工单不是对象'];
  const screen = order.screen;
  if (!screen || !Number.isInteger(screen.width) || !Number.isInteger(screen.height) ||
      screen.width <= 0 || screen.height <= 0) {
    err('幕尺寸非法（需正整数 width/height）');
  }

  const machines = order.machines ?? [];
  const sources = order.sources ?? [];
  if (machines.length < 1 || machines.length > LIMITS.maxMachines) {
    err(`光机数量须为 1..${LIMITS.maxMachines}，实际 ${machines.length}`);
  }
  if (sources.length < 1 || sources.length > LIMITS.maxSources) {
    err(`定尺寸源数量须为 1..${LIMITS.maxSources}，实际 ${sources.length}`);
  }

  const machineIds = new Set();
  for (const m of machines) {
    if (!m.id) err('存在缺少 id 的光机');
    if (machineIds.has(m.id)) err(`光机 id 重复：${m.id}`);
    machineIds.add(m.id);
    const r = m.rect;
    if (!r || ![r.x, r.y, r.width, r.height].every(Number.isInteger) ||
        r.width <= 0 || r.height <= 0) {
      err(`光机 ${m.id} 足迹矩形非法`);
    } else if (screen && (r.x < 0 || r.y < 0 || r.x + r.width > screen.width || r.y + r.height > screen.height)) {
      err(`光机 ${m.id} 足迹 ${JSON.stringify(r)} 超出幕 ${screen.width}×${screen.height}`);
    }
    if (!Array.isArray(m.licenses) || m.licenses.length === 0) {
      err(`光机 ${m.id} 没有任何许可接法`);
    }
    for (const lic of m.licenses ?? []) {
      if (!sources.some((s) => s.id === lic.source)) {
        err(`光机 ${m.id} 的接法引用了未声明源：${lic.source}`);
      }
      if (typeof lic.flip !== 'boolean') {
        err(`光机 ${m.id}→${lic.source} 的 flip 必须是布尔值`);
      }
    }
  }

  const sourceIds = new Set();
  for (const s of sources) {
    if (!s.id) err('存在缺少 id 的源');
    if (sourceIds.has(s.id)) err(`源 id 重复：${s.id}`);
    sourceIds.add(s.id);
    const sz = s.size;
    if (!sz || !Number.isInteger(sz.width) || !Number.isInteger(sz.height) || sz.width <= 0 || sz.height <= 0) {
      err(`源 ${s.id} 定尺寸非法`);
    }
    const w = s.window;
    if (!w || ![w.x, w.y, w.width, w.height].every(Number.isInteger) || w.width <= 0 || w.height <= 0) {
      err(`源 ${s.id} 窗口非法`);
    } else if (sz && (w.x < 0 || w.y < 0 || w.x + w.width > sz.width || w.y + w.height > sz.height)) {
      err(`源 ${s.id} 窗口 ${JSON.stringify(w)} 超出图像尺寸 ${sz.width}×${sz.height}`);
    }
  }

  // “源内等设备尺寸的窗口”：凡许可接到某源的光机，其栅格必须与该源窗口等尺寸。
  for (const m of machines) {
    for (const lic of m.licenses ?? []) {
      const s = sources.find((it) => it.id === lic.source);
      if (s && m.rect && s.window &&
          (m.rect.width !== s.window.width || m.rect.height !== s.window.height)) {
        err(`光机 ${m.id} 栅格 ${m.rect.width}×${m.rect.height} 与源 ${s.id} 窗口 ${s.window.width}×${s.window.height} 不等尺寸`);
      }
    }
  }

  // 可调像素预算：窗口首行（工单可调行）合计不超过 12。
  const rows = order.adjustable?.windowRows ?? [0];
  for (const s of sources) {
    const count = rows.length * (s.window?.width ?? 0);
    if (count > LIMITS.maxAdjustablePixelsPerSource) {
      err(`源 ${s.id} 可调像素 ${count} 超过每源 ${LIMITS.maxAdjustablePixelsPerSource} 上限`);
    }
    const domain = order.adjustable?.codeDomain ?? [0, 255];
    if (!domain.includes(0)) err(`源 ${s.id} 的码域必须包含零码`);
    if (new Set(domain).size > LIMITS.maxCodesPerSource) {
      err(`源 ${s.id} 码数 ${domain.length} 超过每源 ${LIMITS.maxCodesPerSource} 种含零八位码上限`);
    }
    for (const c of domain) {
      if (!Number.isInteger(c) || c < 0 || c > 255) err(`源 ${s.id} 码值越界：${c}`);
    }
  }

  try { Rat.from(order.tolerance ?? '0'); } catch { err(`容差不是分数：${order.tolerance}`); }

  for (const cell of order.checkCells ?? []) {
    if (!Number.isInteger(cell.x) || !Number.isInteger(cell.y) ||
        cell.x < 0 || cell.y < 0 || cell.x >= screen.width || cell.y >= screen.height) {
      err(`指定格越界：${JSON.stringify(cell)}`);
    }
    if (!Array.isArray(cell.rgb) || cell.rgb.length !== 3) {
      err(`格 (${cell.x},${cell.y}) 目标 RGB 必须为 3 项`);
    } else {
      for (const v of cell.rgb) { try { Rat.from(v); } catch { err(`格 (${cell.x},${cell.y}) 目标光非法：${v}`); } }
    }
  }

  if (Array.isArray(order.lockedWiring)) {
    const seen = new Set();
    for (const sel of order.lockedWiring) {
      if (!machineIds.has(sel.machine)) err(`锁定接线引用未知光机：${sel.machine}`);
      if (seen.has(sel.machine)) err(`锁定接线中光机 ${sel.machine} 重复`);
      seen.add(sel.machine);
      if (!sourceIds.has(sel.source)) err(`锁定接线引用未知源：${sel.source}`);
    }
  }
  return errors;
}

/** 把一个幕格映射到某条接法下的源像素；不在光机足迹内返回 null。 */
export function mapCell(order, selection, cell) {
  const machine = order.machines.find((m) => m.id === selection.machine);
  const source = order.sources.find((s) => s.id === selection.source);
  if (!machine || !source) return null;
  const r = machine.rect;
  if (cell.x < r.x || cell.x >= r.x + r.width || cell.y < r.y || cell.y >= r.y + r.height) return null;
  const jx = cell.x - r.x;
  const jy = cell.y - r.y;
  const w = source.window;
  if (jx >= w.width || jy >= w.height) return null;
  const windowX = selection.flip ? w.width - 1 - jx : jx; // 逐行左右翻转
  const windowY = jy; // 不做上下翻转/旋转
  return {
    sourceId: source.id,
    x: w.x + windowX,
    y: w.y + windowY,
    windowX,
    windowY,
    deviceX: jx,
    deviceY: jy,
  };
}

/** 接线是否落在该光机的许可接法内（精确匹配源与翻转标志）。 */
export function isLicensed(order, selection) {
  const machine = order.machines.find((m) => m.id === selection.machine);
  if (!machine) return false;
  return machine.licenses.some((l) => l.source === selection.source && l.flip === selection.flip);
}

/**
 * 对一个幕格做中心取样与线性光合成。
 * @param grids Map<sourceId,{width,height,rgb:Array<number>|Uint8Array}> 顶向下 RGB 码栅格
 */
export function measureCell(order, wiring, grids, cell) {
  const measured = [ZERO, ZERO, ZERO];
  const contributions = [];
  let covered = false;
  for (const sel of wiring) {
    const map = mapCell(order, sel, cell);
    if (!map) continue;
    covered = true;
    const grid = grids.get(map.sourceId);
    if (!grid) {
      contributions.push({
        machine: sel.machine, source: sel.source, flip: !!sel.flip,
        map, codes: null, error: `缺少源栅格 ${map.sourceId}`,
      });
      continue;
    }
    const idx = (map.y * grid.width + map.x) * 3;
    const codes = [grid.rgb[idx], grid.rgb[idx + 1], grid.rgb[idx + 2]];
    const cal = getCalibration(order, sel.machine);
    const lights = [0, 1, 2].map((ch) => codeToLight(codes[ch], cal));
    for (let ch = 0; ch < 3; ch += 1) measured[ch] = measured[ch].add(lights[ch]);
    contributions.push({
      machine: sel.machine,
      source: sel.source,
      flip: !!sel.flip,
      map: { sourceX: map.x, sourceY: map.y, windowX: map.windowX, windowY: map.windowY },
      codes,
      black: cal.black.toString(),
      fullIncrement: cal.fullIncrement.toString(),
      lights: lights.map((r) => r.toString()),
    });
  }
  return { x: cell.x, y: cell.y, covered, measured, contributions };
}

export function wiringKey(wiring) {
  return wiring.map((s) => `${s.machine}→${s.source}(${s.flip ? '逐行镜像' : '正常'})`).join(' | ');
}

export function enabledSourcesOf(wiring) {
  return [...new Set(wiring.map((s) => s.source))];
}

/** 启用源按工单 sources 声明顺序归一化（报告/断言口径一致）。 */
export function orderedEnabledSources(order, wiring) {
  const set = new Set(wiring.map((s) => s.source));
  return (order.sources ?? []).map((s) => s.id).filter((id) => set.has(id));
}
