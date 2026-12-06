// 交件回读核验：只认真实落盘的 order.json、wiring.json 与 sources/*.bmp 字节。
// 独立重算几何映射、收码、线性光合成与容差，输出结构化核验报告；
// 对“接法不许可 / 缺图 / 尺寸不符 / 超差 / 接线不完整”分别给出可定位的拒绝原因。

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Rat } from './rat.js';
import { decodeBmp24, pixelCodes } from './bmp.js';
import {
  validateOrder, isLicensed, measureCell, orderedEnabledSources, getCalibration,
} from './model.js';

const CH = ['R', 'G', 'B'];

function readJsonIfExists(p) {
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

function ratArray(xs) { return xs.map((r) => r.toString()); }

/**
 * 核验一个交件目录。
 * @param {string} caseDir 含 order.json、wiring.json、sources/<源id>.bmp
 * @param {{order?:object}} [opts] 可用另一工单覆盖 order.json（用于跨单复验）
 */
export function verifyCaseDir(caseDir, opts = {}) {
  const rejectReasons = [];
  const pushReject = (code, message, extra = {}) => rejectReasons.push({ code, message, ...extra });

  const order = opts.order ?? readJsonIfExists(join(caseDir, 'order.json'));
  if (!order) {
    pushReject('ORDER_MISSING', `目录 ${caseDir} 缺少 order.json 工单`);
    return finishReport({ caseDir, orderId: null, orderOverridden: !!opts.order,
      accepted: false, rejectReasons, ...emptyAudit() });
  }

  const orderErrors = validateOrder(order);
  for (const e of orderErrors) pushReject('ORDER_INVALID', e);

  const wiringDoc = readJsonIfExists(join(caseDir, 'wiring.json'));
  let wiring = Array.isArray(wiringDoc) ? wiringDoc : wiringDoc?.selections;
  if (!Array.isArray(wiring) || wiring.length === 0) {
    pushReject('WIRING_MISSING', 'wiring.json 中没有 selections 接线');
    wiring = [];
  }

  // ---- 接线完整性与许可审计 ----
  const licenseAudit = [];
  const seenMachines = new Set();
  const knownMachines = new Set((order.machines ?? []).map((m) => m.id));
  const knownSources = new Set((order.sources ?? []).map((s) => s.id));
  const wiringAudit = { complete: true, unknownMachines: [], unknownSources: [], duplicateMachines: [], missingMachines: [] };

  for (const sel of wiring) {
    if (!knownMachines.has(sel.machine)) {
      wiringAudit.unknownMachines.push(sel.machine);
      pushReject('WIRING_INVALID', `接线引用未知光机：${sel.machine}`);
    }
    if (!knownSources.has(sel.source)) {
      wiringAudit.unknownSources.push(sel.source);
      pushReject('WIRING_INVALID', `接线 ${sel.machine} 引用未声明源：${sel.source}`);
    }
    if (seenMachines.has(sel.machine)) {
      wiringAudit.duplicateMachines.push(sel.machine);
      pushReject('WIRING_INVALID', `光机 ${sel.machine} 被选择了不止一种接法`);
    }
    seenMachines.add(sel.machine);

    const machine = order.machines?.find((m) => m.id === sel.machine);
    const allowed = (machine?.licenses ?? []).map((l) => `${l.source}@${l.flip ? '镜像' : '正常'}`);
    const licensed = isLicensed(order, sel);
    licenseAudit.push({
      machine: sel.machine, source: sel.source, flip: !!sel.flip,
      connection: sel.flip ? 'mirror-row-flip' : 'normal',
      licensed, allowed,
    });
    if (!licensed && machine) {
      pushReject('LICENSE_NOT_ALLOWED',
        `接法不许可：光机 ${sel.machine} → 源 ${sel.source}（${sel.flip ? '逐行左右镜像' : '正常'}）不在许可列表 [${allowed.join('，')}]`);
    }
  }
  for (const m of order.machines ?? []) {
    if (!seenMachines.has(m.id)) {
      wiringAudit.missingMachines.push(m.id);
      wiringAudit.complete = false;
      pushReject('WIRING_INCOMPLETE', `光机 ${m.id} 未选择任何接法`);
    }
  }
  if (wiringAudit.unknownMachines.length || wiringAudit.unknownSources.length ||
      wiringAudit.duplicateMachines.length) wiringAudit.complete = false;

  // ---- 源文件审计（只审计接线实际启用的源；按工单声明顺序）----
  const enabledSources = orderedEnabledSources(order, wiring);
  const grids = new Map();
  const fileAudit = [];
  const receivedCodes = {};

  for (const sid of enabledSources) {
    const sourceSpec = order.sources.find((s) => s.id === sid);
    const file = join(caseDir, 'sources', `${sid}.bmp`);
    const audit = { source: sid, file: `sources/${sid}.bmp`, exists: existsSync(file),
      declared: sourceSpec?.size ?? null, actual: null, sizeMatch: false, decoded: false, error: null };
    if (!audit.exists) {
      audit.error = '缺少位图文件';
      pushReject('SOURCE_MISSING', `启用源 ${sid} 缺少 24 位 BMP：sources/${sid}.bmp`);
      fileAudit.push(audit);
      receivedCodes[sid] = null;
      continue;
    }
    let grid;
    try {
      grid = decodeBmp24(readFileSync(file));
      audit.decoded = true;
      audit.actual = { width: grid.width, height: grid.height };
      audit.sizeMatch = sourceSpec.size.width === grid.width && sourceSpec.size.height === grid.height;
      if (!audit.sizeMatch) {
        pushReject('SOURCE_SIZE_MISMATCH',
          `源 ${sid} 尺寸不符：工单定尺寸 ${sourceSpec.size.width}×${sourceSpec.size.height}，实际位图 ${grid.width}×${grid.height}`);
      }
      grids.set(sid, grid);
    } catch (e) {
      audit.error = e.message;
      pushReject('SOURCE_BMP_INVALID', `源 ${sid} 的 BMP 无法按 24 位未压缩位图回读：${e.message}`);
      fileAudit.push(audit);
      receivedCodes[sid] = null;
      continue;
    }

    // 回读收码：窗口首行（窗口局部 y=0）逐像素实际码值 + 全图码普查。
    const win = sourceSpec.window;
    const firstRow = [];
    for (let wx = 0; wx < win.width; wx += 1) {
      const sx = win.x + wx;
      const sy = win.y;
      if (sx < grid.width && sy < grid.height) {
        firstRow.push({ windowX: wx, sourceX: sx, sourceY: sy, rgb: pixelCodes(grid, sx, sy) });
      }
    }
    const sourceFirstRow = [];
    for (let sx = 0; sx < grid.width; sx += 1) {
      sourceFirstRow.push({ x: sx, y: 0, rgb: pixelCodes(grid, sx, 0) });
    }
    const census = { R: new Map(), G: new Map(), B: new Map() };
    for (let i = 0; i < grid.rgb.length; i += 3) {
      for (let ch = 0; ch < 3; ch += 1) {
        const c = grid.rgb[i + ch];
        census[CH[ch]].set(c, (census[CH[ch]].get(c) ?? 0) + 1);
      }
    }
    receivedCodes[sid] = {
      size: { width: grid.width, height: grid.height },
      window: win,
      windowFirstRow: firstRow,
      sourceFirstRow,
      codeCensus: {
        R: [...census.R.entries()].sort((a, b) => a[0] - b[0]).map(([code, count]) => ({ code, count })),
        G: [...census.G.entries()].sort((a, b) => a[0] - b[0]).map(([code, count]) => ({ code, count })),
        B: [...census.B.entries()].sort((a, b) => a[0] - b[0]).map(([code, count]) => ({ code, count })),
      },
    };
    fileAudit.push(audit);
  }

  // ---- 逐指定格回读合成与超差判定 ----
  const tol = Rat.from(order.tolerance ?? '0');
  const cells = [];
  const violations = [];
  let maxAbs = new Rat(0);
  for (const cell of order.checkCells ?? []) {
    const rep = measureCell(order, wiring, grids, cell);
    const target = cell.rgb.map((v) => Rat.from(v));
    const deltas = rep.measured.map((m, ch) => m.sub(target[ch]).abs());
    const ok = deltas.every((d) => d.cmp(tol) <= 0);
    deltas.forEach((d) => { if (d.cmp(maxAbs) > 0) maxAbs = d; });
    const record = {
      x: cell.x, y: cell.y, covered: rep.covered,
      target: ratArray(target),
      measured: ratArray(rep.measured),
      delta: ratArray(deltas),
      tolerance: tol.toString(),
      ok,
      contributions: rep.contributions.map((c) => ({
        machine: c.machine, source: c.source, flip: c.flip,
        map: c.map ?? null, codes: c.codes, lights: c.lights ?? null,
        black: c.black ?? null, fullIncrement: c.fullIncrement ?? null, error: c.error ?? null,
      })),
    };
    cells.push(record);
    if (!ok) {
      for (let ch = 0; ch < 3; ch += 1) {
        if (deltas[ch].cmp(tol) > 0) {
          const v = { x: cell.x, y: cell.y, channel: CH[ch],
            measured: rep.measured[ch].toString(), target: target[ch].toString(),
            delta: deltas[ch].toString() };
          violations.push(v);
          pushReject('TOLERANCE',
            `格 (${cell.x},${cell.y}) ${CH[ch]} 超差：回读 ${v.measured}，目标 ${v.target}，偏差 ${v.delta}（容差 ${tol.toString()}）`,
            { violation: v });
        }
      }
    }
  }

  const accepted = rejectReasons.length === 0;
  return {
    caseDir,
    orderId: order.id ?? null,
    orderTitle: order.title ?? null,
    orderOverridden: !!opts.order,
    accepted,
    verdict: accepted ? 'PASS_CONFIRM' : 'REJECT_CONFIRM',
    rejectReasons,
    licenseAudit,
    wiringAudit,
    fileAudit,
    enabledSources,
    enabledSourceCount: enabledSources.length,
    connectionCount: wiring.length,
    cells,
    violations,
    receivedCodes,
    summary: {
      checkCellCount: cells.length,
      violationCount: violations.length,
      maxAbsError: maxAbs.toString(),
      enabledRouteCount: enabledSources.length,
      selectedConnectionCount: wiring.length,
      machineCount: (order.machines ?? []).length,
      sourceDeclaredCount: (order.sources ?? []).length,
    },
  };
}

function emptyAudit() {
  return {
    licenseAudit: [], wiringAudit: { complete: false }, fileAudit: [],
    enabledSources: [], enabledSourceCount: 0, connectionCount: 0,
    cells: [], violations: [], receivedCodes: {},
    summary: { checkCellCount: 0, violationCount: 1, maxAbsError: '0', enabledRouteCount: 0, selectedConnectionCount: 0, machineCount: 0, sourceDeclaredCount: 0 },
  };
}

/** 仅用于报告：把核验结果压成一行中文结论。 */
export function verdictLine(r) {
  if (r.accepted) {
    return `确认通过：${r.summary.checkCellCount} 个指定格全部达标，启用源 ${r.enabledSourceCount} 路 [${r.enabledSources.join(',')}]，最大偏差 ${r.summary.maxAbsError}`;
  }
  const codes = [...new Set(r.rejectReasons.map((x) => x.code))];
  return `拒绝确认：${codes.join('、')}；超差 ${r.violations.length} 项；启用源 [${r.enabledSources.join(',')}]`;
}

export { getCalibration };
