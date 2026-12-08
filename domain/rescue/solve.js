import { emissionForCode } from './normalize.js';
import {
  evaluateConstraint,
  enumerateMasks,
  stateForMask,
  toComparisonSpace
} from './model.js';

const EPS = 1e-9;

function variablesForConstraints(constraints) {
  const map = new Map();
  for (const constraint of constraints) {
    for (const term of constraint.terms) {
      if (!term.variableKey || map.has(term.variableKey)) continue;
      map.set(term.variableKey, {
        key: term.variableKey,
        backupId: term.machineId,
        dx: term.dx,
        dy: term.dy,
        channel: term.channel,
        domain: term.domain
      });
    }
  }
  return [...map.values()];
}

function orderVariables(variables, constraints) {
  const usage = new Map(variables.map((v) => [v.key, 0]));
  for (const c of constraints) for (const t of c.terms) if (t.variableKey) usage.set(t.variableKey, (usage.get(t.variableKey) ?? 0) + 1);
  return [...variables].sort((a, b) => {
    const ua = usage.get(a.key) ?? 0;
    const ub = usage.get(b.key) ?? 0;
    if (ua !== ub) return ub - ua;
    const da = a.domain.values?.length ?? 256;
    const db = b.domain.values?.length ?? 256;
    return da - db || a.key.localeCompare(b.key);
  });
}

function constraintRange(constraint, switches, codes, space) {
  let fixedLinear = 0;
  let unassignedMin = 0;
  let unassignedMax = 0;
  for (const term of constraint.terms) {
    if (term.role === 'original') {
      if (term.active) fixedLinear += emissionForCode(term.code, term.optics, term.channel);
      continue;
    }
    if (switches[term.machineId] !== 1) continue;
    if (term.variableKey && !Object.hasOwn(codes, term.variableKey)) {
      const lowEmission = emissionForCode(term.domain.min, term.optics, term.channel);
      const highEmission = emissionForCode(term.domain.max, term.optics, term.channel);
      unassignedMin += Math.min(lowEmission, highEmission);
      unassignedMax += Math.max(lowEmission, highEmission);
    } else {
      const code = term.variableKey ? codes[term.variableKey] : term.code;
      fixedLinear += emissionForCode(code, term.optics, term.channel);
    }
  }
  return {
    lo: toComparisonSpace(fixedLinear + unassignedMin, space),
    hi: toComparisonSpace(fixedLinear + unassignedMax, space)
  };
}

function evaluateList(constraints, state, space) {
  return constraints.map((c) => evaluateConstraint(c, state, space));
}

function searchMask(maskState, model, constraints, variables, { optimize = false } = {}) {
  const activeBackups = new Set(maskState.activeIds);
  const vars = orderVariables(variables.filter((v) => activeBackups.has(v.backupId)), constraints);
  const codes = {};
  let bestCodes = null;
  let bestM = Infinity;
  let found = false;

  const prune = () => {
    let rescueLowerBound = 0;
    for (const c of constraints) {
      const range = constraintRange(c, maskState.switches, codes, model.space);
      const lower = c.target - c.tolerance;
      const upper = c.target + c.tolerance;
      const scale = Math.max(1, Math.abs(c.target), c.tolerance, Math.abs(range.lo), Math.abs(range.hi));
      const eps = EPS * scale;
      if (range.hi + eps < lower || range.lo - eps > upper) return false;
      if (optimize && c.zoneKind === 'rescue') {
        const minAbs = c.target < range.lo ? range.lo - c.target
          : c.target > range.hi ? c.target - range.hi
            : 0;
        if (minAbs > rescueLowerBound) rescueLowerBound = minAbs;
      }
    }
    if (optimize && bestM !== Infinity && rescueLowerBound + EPS >= bestM) return false;
    return true;
  };

  const leaf = () => {
    const state = { switches: maskState.switches, codes };
    const results = evaluateList(constraints, state, model.space);
    if (!results.every((r) => r.ok)) return false;
    found = true;
    const maxRescue = results
      .filter((r) => r.zoneKind === 'rescue')
      .reduce((max, r) => Math.max(max, r.deviation), 0);
    if (!optimize || maxRescue < bestM - EPS) {
      bestM = maxRescue;
      bestCodes = { ...codes };
    }
    return true;
  };

  const dfs = (index) => {
    if (!prune()) return false;
    if (index === vars.length) return leaf();
    const variable = vars[index];
    const domainCodes = variable.domain.values ?? Array.from({ length: 256 }, (_, i) => i);
    for (const code of domainCodes) {
      codes[variable.key] = code;
      const stopped = dfs(index + 1);
      delete codes[variable.key];
      if (!optimize && stopped && bestCodes) return true;
    }
    return false;
  };

  dfs(0);
  return { feasible: found, codes: bestCodes, maxRescueDeviation: Number.isFinite(bestM) ? bestM : null };
}

export function searchFeasible(model, constraints = model.constraints) {
  const backupIds = model.ticket.backups.map((b) => b.id);
  const variables = variablesForConstraints(constraints);
  const masks = enumerateMasks(backupIds, model.ticket.maxEnumeratedBackups);
  for (const mask of masks) {
    const result = searchMask(mask, model, constraints, variables, { optimize: false });
    if (result.feasible) return { ...result, mask };
  }
  return { feasible: false, codes: null, mask: null };
}

function groupCodesByBackup(ticket, codes) {
  const grouped = {};
  for (const backup of ticket.backups) grouped[backup.id] = {};
  for (const [key, code] of Object.entries(codes ?? {})) {
    const parts = key.split('|');
    const backupId = parts[0];
    const dx = parts[1];
    const dy = parts[2];
    const channel = parts[3];
    if (!grouped[backupId]) grouped[backupId] = {};
    grouped[backupId][`${dx}|${dy}|${channel}`] = code;
  }
  return grouped;
}

export function solveModel(model) {
  const ticket = model.ticket;
  const backupIds = ticket.backups.map((b) => b.id);
  const variables = variablesForConstraints(model.constraints);
  const masks = enumerateMasks(backupIds, ticket.maxEnumeratedBackups);

  let minimumCount = null;
  for (let count = 0; count <= backupIds.length; count += 1) {
    const countMasks = masks.filter((m) => m.activeIds.length === count);
    for (const mask of countMasks) {
      const probe = searchMask(mask, model, model.constraints, variables, { optimize: false });
      if (probe.feasible) {
        minimumCount = count;
        break;
      }
    }
    if (minimumCount != null) break;
  }

  if (minimumCount == null) {
    return { status: 'no-plan', model, minimumCount: null, candidates: [] };
  }

  const candidates = [];
  for (const mask of masks.filter((m) => m.activeIds.length === minimumCount)) {
    const result = searchMask(mask, model, model.constraints, variables, { optimize: true });
    if (result.feasible) {
      candidates.push({ mask, ...result });
    }
  }
  if (!candidates.length) throw new Error('最小开启数已找到但优化搜索未返回方案，属于求解器内部错误');
  candidates.sort((a, b) => {
    if (Math.abs(a.maxRescueDeviation - b.maxRescueDeviation) > EPS) return a.maxRescueDeviation - b.maxRescueDeviation;
    return a.mask.mask - b.mask.mask;
  });
  const best = candidates[0];
  const state = { switches: best.mask.switches, codes: best.codes };
  const constraintResults = evaluateList(model.constraints, state, model.space);
  const maxRescue = Math.max(...constraintResults.filter((r) => r.zoneKind === 'rescue').map((r) => r.deviation), 0);

  // 对工单已放行但未进入区域约束的变量，补一个合法码；未放行位置仍由面板初始化为零。
  const codeAssignments = groupCodesByBackup(ticket, best.codes);
  for (const [key, info] of model.permissionIndex.entries()) {
    if (state.switches[info.backupId] !== 1) continue;
    if (!Object.hasOwn(best.codes, key)) {
      const preferred = info.codes.includes(0) ? 0 : info.codes[0];
      best.codes[key] = preferred;
      codeAssignments[info.backupId][`${info.dx}|${info.dy}|${info.channel}`] = preferred;
    }
  }

  const sharedPixels = buildSharedPixels(model, best.codes);
  return {
    status: 'feasible',
    model,
    objective: { activeBackupCount: minimumCount, maxRescueDeviation: maxRescue },
    activeBackupIds: best.mask.activeIds,
    switchStates: { ...best.mask.switches },
    configurationId: best.mask.configurationId,
    codes: best.codes,
    codeAssignments,
    constraintResults,
    sharedPixels,
    candidates: candidates.map((c) => ({
      configurationId: c.mask.configurationId,
      mask: c.mask.mask,
      activeBackupIds: c.mask.activeIds,
      maxRescueDeviation: c.maxRescueDeviation
    }))
  };
}

export function buildSharedPixels(model, codes) {
  const groups = new Map();
  for (const constraint of model.constraints) {
    for (const term of constraint.terms) {
      if (term.role !== 'backup' || !term.variableKey) continue;
      const key = term.variableKey;
      if (!groups.has(key)) {
        groups.set(key, {
          variableKey: key,
          backupId: term.machineId,
          deviceX: term.dx,
          deviceY: term.dy,
          channel: term.channel,
          code: codes?.[key],
          wallPoints: []
        });
      }
      const group = groups.get(key);
      if (!group.wallPoints.some((p) => p.x === constraint.point.x && p.y === constraint.point.y)) {
        group.wallPoints.push({ ...constraint.point });
      }
    }
  }
  return [...groups.values()].filter((g) => g.wallPoints.length > 1);
}

export function findUnsatConstraintCore(model) {
  let current = [...model.constraints];
  for (const constraint of model.constraints) {
    const trial = current.filter((c) => c.id !== constraint.id);
    const probe = searchFeasible(model, trial);
    if (!probe.feasible) current = trial;
  }
  return current.map((c) => describeConstraint(c));
}

export function describeConstraint(c) {
  return {
    id: c.id,
    zoneId: c.zoneId,
    zoneKind: c.zoneKind,
    point: c.point,
    channel: c.channel,
    target: c.target,
    tolerance: c.tolerance,
    allowedInterval: [c.target - c.tolerance, c.target + c.tolerance]
  };
}

// 便于测试和 CLI 直接构造固定开关状态。
export function evaluatePlanState(model, switches, codes = {}) {
  const maskState = stateForMask(model.ticket.backups.map((b) => b.id), Object.entries(switches).reduce((mask, [id, on]) => {
    const index = model.ticket.backups.findIndex((b) => b.id === id);
    return on ? mask | (1 << index) : mask;
  }, 0));
  return evaluateList(model.constraints, { switches: maskState.switches, codes }, model.space);
}
