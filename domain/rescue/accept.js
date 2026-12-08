import { normalizeTicket } from './normalize.js';
import {
  buildPermissionIndex,
  buildRescueModel,
  enumerateMasks,
  evaluateMeasurement,
  evaluateModel
} from './model.js';

export function auditDeliveredPanels(ticket) {
  const permissionIndex = buildPermissionIndex(ticket);
  const errors = [];
  const panels = [];

  for (const original of ticket.originals ?? []) {
    if (original.state !== 'on') continue;
    if (!original.panel) {
      errors.push({ code: 'MISSING_ORIGINAL_BMP', machineId: original.id, message: `仍亮原机 ${original.id} 缺少原位图 BMP` });
      continue;
    }
    const expectedLength = original.width * original.height * 3;
    if (original.panel.length !== expectedLength) {
      errors.push({ code: 'BAD_ORIGINAL_BMP_LENGTH', machineId: original.id, message: `原机 ${original.id} BMP 像素长度 ${original.panel.length}，应为 ${expectedLength}` });
    }
    panels.push({ id: original.id, role: 'original', width: original.width, height: original.height, bytes: original.panel.length, illegalCount: 0 });
  }

  for (const backup of ticket.backups) {
    if (!backup.panel) {
      errors.push({ code: 'MISSING_BMP', backupId: backup.id, message: `备机 ${backup.id} 缺少实交 BMP` });
      continue;
    }
    const expectedLength = backup.width * backup.height * 3;
    if (backup.panel.length !== expectedLength) {
      errors.push({
        code: 'BAD_BMP_LENGTH', backupId: backup.id,
        message: `备机 ${backup.id} BMP 像素长度 ${backup.panel.length}，应为 ${expectedLength}`
      });
      continue;
    }
    const illegal = [];
    for (let y = 0; y < backup.height; y += 1) {
      for (let x = 0; x < backup.width; x += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          const code = backup.panel[(y * backup.width + x) * 3 + channel];
          const key = `${backup.id}|${x}|${y}|${channel}`;
          const permission = permissionIndex.get(key);
          if (!permission) {
            if (code !== 0) illegal.push({ x, y, channel, code, reason: '非放行位置必须写零' });
          } else if (!permission.codes.includes(code)) {
            illegal.push({ x, y, channel, code, allowedCodes: permission.codes, reason: '码值不在工单许可域' });
          }
        }
      }
    }
    if (illegal.length) {
      errors.push({ code: 'UNAUTHORIZED_CODE', backupId: backup.id, count: illegal.length, items: illegal.slice(0, 50), message: `备机 ${backup.id} 有 ${illegal.length} 个通道码不符合放行规则` });
    }
    panels.push({ id: backup.id, role: 'backup', width: backup.width, height: backup.height, bytes: backup.panel.length, illegalCount: illegal.length });
  }
  return { ok: errors.length === 0, errors, panels };
}

function subsetHasExplanation(configs, indices) {
  return configs.some((config) => indices.every((index) => config.measurementResults[index]?.ok));
}

function findMeasurementCore(configs, measurementCount) {
  let core = Array.from({ length: measurementCount }, (_, i) => i);
  for (let i = 0; i < measurementCount; i += 1) {
    const trial = core.filter((index) => index !== i);
    if (!subsetHasExplanation(configs, trial)) core = trial;
  }
  return core;
}

function findMinimumMeasurementCore(configs, measurements, maxCombinations = 12) {
  const n = measurements.length;
  if (n > maxCombinations) return null;
  const indices = Array.from({ length: n }, (_, i) => i);
  for (let size = 1; size <= n; size += 1) {
    const combination = [];
    const walk = (start, chosen) => {
      if (chosen.length === size) {
        if (!subsetHasExplanation(configs, chosen)) combination.push([...chosen]);
        return;
      }
      for (let i = start; i < n; i += 1) {
        chosen.push(i);
        walk(i + 1, chosen);
        chosen.pop();
        if (combination.length) return;
      }
    };
    walk(0, []);
    if (combination.length) return combination[0];
  }
  return null;
}

function measurementItem(m) {
  return {
    id: m.id,
    point: { x: m.x, y: m.y },
    channel: m.channel,
    low: m.low,
    high: m.high,
    exact: m.exact,
    precision: m.precision
  };
}

function summarizeConfig(config) {
  return {
    configurationId: config.configurationId,
    mask: config.mask,
    switchStates: { ...config.switches },
    activeBackupIds: [...config.activeIds],
    measurementResults: config.measurementResults.map((r) => ({
      id: r.id, predicted: r.predicted, low: r.low, high: r.high, ok: r.ok,
      deviationToInterval: r.deviationToInterval
    })),
    maxRescueDeviation: Math.max(0, ...config.constraintResults.filter((r) => r.zoneKind === 'rescue').map((r) => r.deviation)),
    violationCount: config.violations.length
  };
}

export function acceptRescue(input) {
  const ticket = input?.machines && input?.zones ? input : normalizeTicket(input);

  const deliveryAudit = auditDeliveredPanels(ticket);
  const originalStates = (ticket.originals ?? []).map((m) => ({
    id: m.id,
    state: m.state,
    fixed: true,
    hasBitmap: Boolean(m.panel),
    width: m.width,
    height: m.height
  }));
  if (!deliveryAudit.ok) {
    return {
      verdict: 'rejected',
      decision: '拒验',
      reason: '实交 BMP 不符合工单放行/零码规则',
      signable: false,
      originalStates,
      deliveryAudit,
      compatibleConfigurations: [],
      classification: [],
      holdItems: [],
      measurementCore: null
    };
  }

  const model = buildRescueModel(ticket, { mode: 'evidence' });
  const backupIds = ticket.backups.map((b) => b.id);
  const masks = enumerateMasks(backupIds, ticket.maxEnumeratedBackups);
  const configs = masks.map((maskState) => {
    const state = { switches: maskState.switches };
    const measurementResults = model.measurements.map((m) => evaluateMeasurement(m, state, model.space));
    const constraintResults = evaluateModel(model, state);
    return {
      ...maskState,
      measurementResults,
      measurementsOk: measurementResults.every((r) => r.ok),
      constraintResults,
      violations: constraintResults.filter((r) => !r.ok)
    };
  });

  const compatible = configs.filter((c) => c.measurementsOk);
  const sharedPixels = model.constraints
    .flatMap((c) => c.terms)
    .filter((t) => t.role === 'backup' && t.code != null)
    .reduce((map, term) => {
      const key = `${term.machineId}|${term.dx}|${term.dy}|${term.channel}`;
      if (!map.has(key)) map.set(key, { variableKey: key, backupId: term.machineId, deviceX: term.dx, deviceY: term.dy, channel: term.channel, code: term.code, wallPoints: [] });
      const group = map.get(key);
      const constraint = model.constraints.find((c) => c.terms.includes(term));
      if (constraint && !group.wallPoints.some((p) => p.x === constraint.point.x && p.y === constraint.point.y)) {
        group.wallPoints.push({ ...constraint.point });
      }
      return map;
    }, new Map());

  if (compatible.length === 0) {
    const coreIndices = findMeasurementCore(configs, model.measurements.length);
    const minimumIndices = findMinimumMeasurementCore(configs, model.measurements);
    const core = coreIndices.map((i) => measurementItem(model.measurements[i]));
    const minimumCore = minimumIndices ? minimumIndices.map((i) => measurementItem(model.measurements[i])) : null;
    return {
      verdict: 'rejected',
      decision: '拒验',
      reason: '全部旁测项合起来没有任何相容的机器开关组合',
      signable: false,
      originalStates,
      deliveryAudit,
      totalSwitchCombinations: configs.length,
      compatibleConfigurations: [],
      classification: [],
      holdItems: [],
      measurementCore: core,
      minimumMeasurementCore: minimumCore,
      measurementResults: configs.map((c) => ({ configurationId: c.configurationId, results: c.measurementResults })),
      sharedPixels: [...sharedPixels.values()].filter((g) => g.wallPoints.length > 1)
    };
  }

  const classification = ticket.backups.map((backup) => {
    const onConfigs = compatible.filter((c) => c.switches[backup.id] === 1);
    const offConfigs = compatible.filter((c) => c.switches[backup.id] === 0);
    const status = onConfigs.length && !offConfigs.length ? 'must-on'
      : offConfigs.length && !onConfigs.length ? 'must-off'
        : 'indistinguishable';
    return {
      machineId: backup.id,
      status,
      label: status === 'must-on' ? '必开' : status === 'must-off' ? '必关' : '不可分辨',
      compatibleOnCount: onConfigs.length,
      compatibleOffCount: offConfigs.length,
      onWitness: onConfigs[0] ? summarizeConfig(onConfigs[0]) : null,
      offWitness: offConfigs[0] ? summarizeConfig(offConfigs[0]) : null
    };
  });

  const holdItems = [];
  for (const config of compatible) {
    for (const violation of config.violations) {
      holdItems.push({
        configurationId: config.configurationId,
        mask: config.mask,
        switchStates: { ...config.switches },
        activeBackupIds: [...config.activeIds],
        constraintId: violation.id,
        zoneId: violation.zoneId,
        zoneKind: violation.zoneKind,
        point: { ...violation.point },
        channel: violation.channel,
        target: violation.target,
        predicted: violation.predicted,
        tolerance: violation.tolerance,
        deviation: violation.deviation,
        excess: violation.excess
      });
    }
  }

  const compatibleSummaries = compatible.map(summarizeConfig);
  const base = {
    originalStates,
    deliveryAudit,
    totalSwitchCombinations: configs.length,
    compatibleCount: compatible.length,
    compatibleConfigurations: compatibleSummaries,
    classification,
    sharedPixels: [...sharedPixels.values()].filter((g) => g.wallPoints.length > 1)
  };

  if (holdItems.length > 0) {
    return {
      ...base,
      verdict: 'deferred',
      decision: '暂缓确认',
      reason: '存在旁测相容开法使避扰区或救援区越限',
      signable: false,
      holdItems,
      measurementCore: null
    };
  }

  return {
    ...base,
    verdict: 'signed',
    decision: '签收',
    reason: '全部旁测相容开法均符合工单逐通道限差，实交 BMP 与放行规则一致',
    signable: true,
    holdItems: [],
    measurementCore: null
  };
}

export async function acceptRescueAsync(input) {
  return acceptRescue(input);
}
