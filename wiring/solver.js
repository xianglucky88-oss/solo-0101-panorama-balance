// 接线求解器：
//  1) 枚举每台光机的一种许可接法（工单锁定时只评估锁定接线）；
//  2) 对每条接线，把“指定幕格中心取样 -> 源像素码 -> 线性光 -> 多路径相加”
//     建成精确有理方程；可调像素只在工单声明的窗口首行、码域 {0,255}（零或满）；
//  3) 每通道独立穷举码分配（RGB 互不耦合），同一源像素跨路径共用一个变量；
//  4) 在所有达标接线中选“启用源数最少”，同分按枚举序取第一个（同分任选）；
//  5) 全部不可行则返回 ok:false，调用方按“无解停交”处理，不产出交付件。

import { Rat, codeToLight } from './rat.js';
import {
  validateOrder, mapCell, getCalibration, measureCell,
  orderedEnabledSources, wiringKey,
} from './model.js';

function cartesian(arrays) {
  let out = [[]];
  for (const arr of arrays) {
    const next = [];
    for (const prefix of out) for (const item of arr) next.push([...prefix, item]);
    out = next;
  }
  return out;
}

function sourceIndex(order, sourceId) {
  return order.sources.findIndex((s) => s.id === sourceId);
}

/** 枚举接线（每机选一接法）。 */
export function enumerateWirings(order) {
  if (Array.isArray(order.lockedWiring) && order.lockedWiring.length > 0) {
    // 锁定接线按 machines 顺序补齐排列（调用方已给出完整选择）。
    const byMachine = new Map(order.lockedWiring.map((s) => [s.machine, s]));
    return [order.machines.map((m) => byMachine.get(m.id)).filter(Boolean)];
  }
  const perMachine = order.machines.map((m) =>
    m.licenses.map((lic) => ({ machine: m.id, source: lic.source, flip: lic.flip })));
  return cartesian(perMachine);
}

function buildEmptyGrids(order) {
  const grids = new Map();
  for (const s of order.sources) {
    grids.set(s.id, {
      width: s.size.width,
      height: s.size.height,
      rgb: new Array(s.size.width * s.size.height * 3).fill(0),
    });
  }
  return grids;
}

const CHANNELS = ['R', 'G', 'B'];

/**
 * 为一条接线收集方程项与变量表。
 * 返回 { cells, terms: cells[cellIndex][ch] -> Term[], varsByChannel: ch -> Var[] }
 * Term: { varKey:string|null, sourceId, x, y, machine }
 */
function buildEquations(order, wiring) {
  const cells = order.checkCells;
  const adjustableRows = new Set(order.adjustable?.windowRows ?? [0]);
  const varMapByChannel = [new Map(), new Map(), new Map()];

  const terms = cells.map(() => [ [], [], [] ]);
  cells.forEach((cell, ci) => {
    for (const sel of wiring) {
      const map = mapCell(order, sel, cell);
      if (!map) continue;
      const adjustable = adjustableRows.has(map.windowY);
      for (let ch = 0; ch < 3; ch += 1) {
        let varKey = null;
        if (adjustable) {
          varKey = `${map.sourceId}@${map.x},${map.y}#${ch}`;
          if (!varMapByChannel[ch].has(varKey)) {
            varMapByChannel[ch].set(varKey, {
              key: varKey, sourceId: map.sourceId, x: map.x, y: map.y, channel: ch,
            });
          }
        }
        terms[ci][ch].push({
          varKey, sourceId: map.sourceId, x: map.x, y: map.y, machine: sel.machine,
        });
      }
    }
  });

  const varsByChannel = [0, 1, 2].map((ch) => {
    const vars = [...varMapByChannel[ch].values()];
    vars.sort((a, b) =>
      sourceIndex(order, a.sourceId) - sourceIndex(order, b.sourceId) ||
      a.y - b.y || a.x - b.x || a.channel - b.channel);
    return vars;
  });
  return { cells, terms, varsByChannel };
}

function evaluateChannel(order, terms, cells, ch, codeByVar) {
  const tol = Rat.from(order.tolerance ?? '0');
  const errors = [];
  cells.forEach((cell, ci) => {
    let sum = new Rat(0);
    for (const t of terms[ci][ch]) {
      const code = t.varKey ? (codeByVar.get(t.varKey) ?? 0) : 0; // 未圈像素一律写零
      const cal = getCalibration(order, t.machine);
      sum = sum.add(codeToLight(code, cal));
    }
    const target = Rat.from(cell.rgb[ch]);
    const delta = sum.sub(target).abs();
    if (delta.cmp(tol) > 0) {
      errors.push({ cellIndex: ci, x: cell.x, y: cell.y, channel: CHANNELS[ch],
        measured: sum.toString(), target: target.toString(), delta: delta.toString() });
    }
  });
  return errors;
}

/** 穷举某通道码分配，返回第一个全格达标的分配（Map varKey->code）。 */
function solveChannel(order, eq, ch) {
  const vars = eq.varsByChannel[ch];
  const domain = (order.adjustable?.codeDomain ?? [0, 255]).slice().sort((a, b) => a - b);
  const n = vars.length;
  const total = domain.length ** n;
  for (let combo = 0; combo < total; combo += 1) {
    const codeByVar = new Map();
    let k = combo;
    for (let i = 0; i < n; i += 1) {
      const digit = k % domain.length; // 第 0 个变量变化最快，枚举确定
      k = Math.floor(k / domain.length);
      codeByVar.set(vars[i].key, domain[digit]);
    }
    const errors = evaluateChannel(order, eq.terms, eq.cells, ch, codeByVar);
    if (errors.length === 0) return { codeByVar, tried: combo + 1, variableCount: n };
  }
  return { codeByVar: null, tried: total, variableCount: n,
    lastErrors: evaluateChannel(order, eq.terms, eq.cells, ch, new Map()) };
}

function complianceAudit(order, grids, assignmentInfo) {
  const adjustableRows = order.adjustable?.windowRows ?? [0];
  const perSource = {};
  for (const s of order.sources) {
    const grid = grids.get(s.id);
    const census = { R: new Map(), G: new Map(), B: new Map() };
    for (let i = 0; i < grid.rgb.length; i += 3) {
      for (let ch = 0; ch < 3; ch += 1) {
        const c = grid.rgb[i + ch];
        census[CHANNELS[ch]].set(c, (census[CHANNELS[ch]].get(c) ?? 0) + 1);
      }
    }
    perSource[s.id] = {
      size: `${s.size.width}×${s.size.height}`,
      window: s.window,
      adjustablePixelPositions: adjustableRows.length * s.window.width,
      codeCensus: {
        R: [...census.R.entries()].sort((a, b) => a[0] - b[0]).map(([code, count]) => ({ code, count })),
        G: [...census.G.entries()].sort((a, b) => a[0] - b[0]).map(([code, count]) => ({ code, count })),
        B: [...census.B.entries()].sort((a, b) => a[0] - b[0]).map(([code, count]) => ({ code, count })),
      },
      distinctCodesPerChannel: {
        R: census.R.size, G: census.G.size, B: census.B.size,
      },
      includesZero: [census.R.has(0), census.G.has(0), census.B.has(0)].every(Boolean),
    };
  }
  return perSource;
}

/**
 * 求解工单。
 * @returns {{ok:true, solution:object, candidates:Array} | {ok:false, reason:string, candidates:Array, orderErrors:string[]}}
 */
export function solveOrder(order) {
  const orderErrors = validateOrder(order);
  if (orderErrors.length > 0) {
    return { ok: false, reason: '工单规格校验失败', orderErrors, candidates: [] };
  }

  const wirings = enumerateWirings(order);
  const candidates = [];

  for (let wi = 0; wi < wirings.length; wi += 1) {
    const wiring = wirings[wi];
    const enabled = orderedEnabledSources(order, wiring);
    const eq = buildEquations(order, wiring);

    const channelResults = [0, 1, 2].map((ch) => solveChannel(order, eq, ch));
    const failedCh = channelResults.findIndex((r) => r.codeByVar === null);

    const candidate = {
      index: wi,
      wiring,
      wiringText: wiringKey(wiring),
      enabledSources: enabled,
      feasible: failedCh === -1,
    };

    if (failedCh !== -1) {
      const r = channelResults[failedCh];
      candidate.infeasible = {
        channel: CHANNELS[failedCh],
        variables: r.variableCount,
        assignmentsTried: r.tried,
        sampleErrors: (r.lastErrors ?? []).slice(0, 6),
      };
      candidates.push(candidate);
      continue;
    }

    // 合并三通道码分配到源栅格（其余像素保持 0 —— 未圈写零）。
    const grids = buildEmptyGrids(order);
    const written = [];
    for (let ch = 0; ch < 3; ch += 1) {
      for (const [key, code] of channelResults[ch].codeByVar) {
        const [srcPart, coordPart] = key.split('@');
        const [xy, chPart] = coordPart.split('#');
        const [x, y] = xy.split(',').map(Number);
        const grid = grids.get(srcPart);
        const idx = (y * grid.width + x) * 3 + ch;
        grid.rgb[idx] = code;
        if (code !== 0) written.push({ source: srcPart, x, y, channel: CHANNELS[ch], code });
      }
    }

    // 用同一套取样核心复核内存栅格，生成逐格贡献。
    const cellReports = order.checkCells.map((cell) => measureCell(order, wiring, grids, cell));
    const maxAbsError = new Rat(0);
    const violations = [];
    const tol = Rat.from(order.tolerance ?? '0');
    order.checkCells.forEach((cell, ci) => {
      const rep = cellReports[ci];
      for (let ch = 0; ch < 3; ch += 1) {
        const target = Rat.from(cell.rgb[ch]);
        const d = rep.measured[ch].sub(target).abs();
        if (d.cmp(maxAbsError) > 0) maxAbsError = d;
        if (d.cmp(tol) > 0) {
          violations.push({ x: cell.x, y: cell.y, channel: CHANNELS[ch],
            measured: rep.measured[ch].toString(), target: target.toString(), delta: d.toString() });
        }
      }
    });

    candidate.solution = {
      wiring,
      enabledSources: enabled,
      grids,
      cellReports,
      maxAbsError: maxAbsError.toString(),
      violations,
      writtenNonZero: written,
      compliance: complianceAudit(order, grids),
      search: channelResults.map((r, ch) => ({
        channel: CHANNELS[ch], variables: r.variableCount, assignmentsTried: r.tried,
      })),
    };
    candidates.push(candidate);
  }

  const feasible = candidates.filter((c) => c.feasible);
  if (feasible.length === 0) {
    return {
      ok: false,
      reason: '所有许可接线与码分配均无法满足指定格目标，按规则无解停交',
      orderErrors: [],
      candidates,
    };
  }

  feasible.sort((a, b) =>
    a.enabledSources.length - b.enabledSources.length || a.index - b.index);
  const best = feasible[0];
  return {
    ok: true,
    orderErrors: [],
    candidates: candidates.map((c) => ({
      index: c.index, wiringText: c.wiringText, enabledSources: c.enabledSources,
      feasible: c.feasible, infeasible: c.infeasible ?? null,
    })),
    solution: best.solution,
  };
}

/** 把求解出的接线转成可落盘的 wiring.json 文档。 */
export function wiringDocument(solution, orderId) {
  return {
    kind: 'shared-source-wiring',
    version: 1,
    orderId,
    selections: solution.wiring.map((s) => ({
      machine: s.machine,
      source: s.source,
      flip: s.flip,
      connection: s.flip ? 'mirror-row-flip' : 'normal',
    })),
    enabledSources: solution.enabledSources,
    enabledSourceCount: solution.enabledSources.length,
  };
}
