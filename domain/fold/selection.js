import {
  createPerspective,
  applyHomography,
  cellAddress,
  cellCenter,
  mapFoldSegment,
  sameFoldProjection,
  pointOnSegment
} from './geometry.js';

export function normalizePanel(raw, index) {
  if (!raw || typeof raw !== 'object') throw new Error(`幕片 ${index + 1} 定义无效`);
  const id = String(raw.id ?? raw.panelId ?? `panel-${index}`);
  const cols = Number.isInteger(raw.cols ?? raw.width) ? raw.cols ?? raw.width : null;
  const rows = Number.isInteger(raw.rows ?? raw.height) ? raw.rows ?? raw.height : null;
  if (!cols || cols < 1 || !rows || rows < 1) throw new Error(`幕片 ${id} 的幕格行列数须为正整数`);
  let foldEdge = raw.foldEdge;
  if (!foldEdge) {
    const side = raw.foldSide ?? 'left';
    if (side === 'right') foldEdge = { a: [cols, 0], b: [cols, rows] };
    else if (side === 'top') foldEdge = { a: [0, 0], b: [cols, 0] };
    else if (side === 'bottom') foldEdge = { a: [0, rows], b: [cols, rows] };
    else foldEdge = { a: [0, 0], b: [0, rows] };
  }
  if (!Array.isArray(foldEdge.a) || !Array.isArray(foldEdge.b)) {
    throw new Error(`幕片 ${id} 缺少整条折线端点`);
  }
  return {
    id,
    order: Number.isInteger(raw.order) ? raw.order : index,
    cols,
    rows,
    foldEdge: { a: [...foldEdge.a], b: [...foldEdge.b] }
  };
}

export function normalizeRequired(raw) {
  if (Array.isArray(raw) && raw.length >= 3 && typeof raw[0] === 'string') {
    return { panel: raw[0], x: raw[1], y: raw[2] };
  }
  return {
    panel: String(raw.panel ?? raw.panelId),
    x: raw.x,
    y: raw.y
  };
}

function toPair(value) {
  if (Array.isArray(value)) {
    if (value.length === 2 && Array.isArray(value[0]) && Array.isArray(value[1])) {
      return { from: value[0], to: value[1] };
    }
    if (value.length === 4 && value.every(v => typeof v === 'number' && Number.isFinite(v))) {
      return { from: [value[0], value[1]], to: [value[2], value[3]] };
    }
  }
  if (value && typeof value === 'object') {
    const from = value.from ?? value.device ?? value.source ?? value.devicePoint;
    const to = value.to ?? value.panel ?? value.screen ?? value.target ?? value.panelPoint;
    if (Array.isArray(from) && Array.isArray(to)) return { from: [...from], to: [...to] };
  }
  throw new Error('四角对应项格式无效');
}

export function extractPairs(raw) {
  if (Array.isArray(raw.correspondences)) return raw.correspondences.map(toPair);
  if (Array.isArray(raw.pairs)) return raw.pairs.map(toPair);
  if (Array.isArray(raw.deviceCorners) && Array.isArray(raw.panelCorners)) {
    if (raw.deviceCorners.length !== 4 || raw.panelCorners.length !== 4) {
      throw new Error('设备四角与幕片四角必须各有四个点');
    }
    return raw.deviceCorners.map((device, i) => ({ from: device, to: raw.panelCorners[i] }));
  }
  if (Array.isArray(raw.corners)) {
    if (raw.corners.length !== 4) throw new Error('每份记录必须恰好登记四个四角对应');
    // 允许 [[dx,dy,px,py], ...]、[{device,panel}, ...] 或 [[device点, panel点], ...]。
    return raw.corners.map(toPair);
  }
  throw new Error('记录缺少四角对应');
}

export function normalizeCandidate(raw, context, index = 0) {
  const deviceId = String(raw.deviceId ?? raw.device ?? context.deviceId ?? '');
  const panelId = String(raw.panelId ?? raw.panel ?? '');
  if (!deviceId) throw new Error('记录缺少设备编号');
  if (!panelId) throw new Error('记录缺少幕片编号');
  if (!Number.isInteger(raw.cost) || raw.cost < 0) {
    throw new Error(`记录 ${raw.id ?? `${deviceId}/${panelId}`} 的复测代价须为非负整数`);
  }

  const mappings = [];
  let invalidReason = null;
  if (Array.isArray(raw.mappings) && raw.mappings.length) {
    for (const mapping of raw.mappings) {
      const mappingPanel = String(mapping.panelId ?? mapping.panel ?? panelId);
      try {
        mappings.push({ panelId: mappingPanel, perspective: createPerspective(extractPairs(mapping)) });
      } catch (error) {
        invalidReason ??= error.message;
        mappings.push({ panelId: mappingPanel, perspective: null, error: error.message });
      }
    }
  } else {
    try {
      mappings.push({ panelId, perspective: createPerspective(extractPairs(raw)) });
    } catch (error) {
      invalidReason = error.message;
      mappings.push({ panelId, perspective: null, error: error.message });
    }
  }

  return {
    id: String(raw.id ?? `${deviceId}:${panelId}:${index}`),
    index,
    deviceId,
    panelId,
    cost: raw.cost,
    raw,
    valid: invalidReason === null && mappings.every(m => m.perspective !== null),
    error: invalidReason,
    mappings
  };
}

export function normalizeProblem(input) {
  if (!input || typeof input !== 'object') throw new Error('折幕选装素材无效');
  const panels = (input.panels ?? []).map(normalizePanel);
  const panelsById = new Map(panels.map(p => [p.id, p]));
  const devices = (input.devices ?? []).map((d, index) => {
    const id = String(d.id ?? d.deviceId ?? `device-${index}`);
    const width = Number.isInteger(d.width) ? d.width : null;
    const height = Number.isInteger(d.height) ? d.height : null;
    if (!width || width < 1 || !height || height < 1) throw new Error(`设备 ${id} 的像素尺寸须为正整数`);
    return { id, order: Number.isInteger(d.order) ? d.order : index, width, height, raw: d };
  });
  const devicesById = new Map(devices.map(d => [d.id, d]));
  const required = (input.required ?? []).map(normalizeRequired);
  for (const cell of required) {
    if (!panelsById.has(cell.panel)) throw new Error(`必照格引用了未知幕片 ${cell.panel}`);
    const panel = panelsById.get(cell.panel);
    if (!Number.isInteger(cell.x) || !Number.isInteger(cell.y) || cell.x < 0 || cell.y < 0
      || cell.x >= panel.cols || cell.y >= panel.rows) {
      throw new Error(`必照格 ${cell.panel}:${cell.x},${cell.y} 超出幕格范围`);
    }
  }
  return { panels, panelsById, devices, devicesById, required, input };
}

export function candidateKey(candidate, context) {
  const deviceOrder = context.devicesById.get(candidate.deviceId)?.order ?? Number.MAX_SAFE_INTEGER;
  const panelOrder = context.panelsById.get(candidate.panelId)?.order ?? Number.MAX_SAFE_INTEGER;
  return [deviceOrder, panelOrder, candidate.index, candidate.id];
}

function compareKey(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av < bv) return -1;
    if (av > bv) return 1;
  }
  return 0;
}

export function compareSequence(sequenceA, sequenceB) {
  const length = Math.min(sequenceA.length, sequenceB.length);
  for (let i = 0; i < length; i += 1) {
    const result = compareKey(sequenceA[i], sequenceB[i]);
    if (result !== 0) return result;
  }
  return sequenceA.length - sequenceB.length;
}

function requiredKey(cell) {
  return `${cell.panel}:${cell.x}:${cell.y}`;
}

export function collectDeviceClaims(chosen, context) {
  const claimsByDevice = new Map();
  for (const candidate of chosen) {
    const device = context.devicesById.get(candidate.deviceId);
    if (!device) continue;
    if (!claimsByDevice.has(device.id)) claimsByDevice.set(device.id, new Map());
    const pixels = claimsByDevice.get(device.id);
    for (const mapping of candidate.mappings) {
      const panel = context.panelsById.get(mapping.panelId);
      if (!mapping.perspective || !panel) continue;
      let foldSegment = null;
      try {
        foldSegment = mapFoldSegment(mapping.perspective, panel.foldEdge);
      } catch {
        foldSegment = null;
      }
      for (let y = 0; y < device.height; y += 1) {
        for (let x = 0; x < device.width; x += 1) {
          const center = [x + 0.5, y + 0.5];
          let point;
          try {
            point = applyHomography(mapping.perspective.deviceToPanel, center);
          } catch {
            continue;
          }
          const cell = cellAddress(point, panel.cols, panel.rows);
          if (!cell) continue;
          const key = `${x},${y}`;
          if (!pixels.has(key)) pixels.set(key, []);
          pixels.get(key).push({
            deviceId: device.id,
            pixel: { x, y },
            center,
            panelId: panel.id,
            panelOrder: panel.order,
            cell,
            point,
            foldSegment
          });
        }
      }
    }
  }
  return claimsByDevice;
}

export function resolveContention(chosen, context) {
  const claimsByDevice = collectDeviceClaims(chosen, context);
  const contentions = [];
  const foldContests = [];
  const foldMismatches = [];
  const ownership = new Map();

  for (const [deviceId, pixels] of claimsByDevice) {
    const deviceOwnership = new Map();
    ownership.set(deviceId, deviceOwnership);
    const mappingFoldSegments = [];
    for (const candidate of chosen) {
      if (candidate.deviceId !== deviceId) continue;
      for (const mapping of candidate.mappings) {
        const panel = context.panelsById.get(mapping.panelId);
        if (mapping.perspective && panel) {
          let segment = null;
          try {
            segment = mapFoldSegment(mapping.perspective, panel.foldEdge);
          } catch {
            segment = null;
          }
          if (segment) mappingFoldSegments.push({ panelId: panel.id, segment });
        }
      }
    }
    const distinctFoldPanels = new Set(mappingFoldSegments.map(item => item.panelId));
    if (distinctFoldPanels.size >= 2) {
      const base = mappingFoldSegments[0].segment;
      for (const item of mappingFoldSegments.slice(1)) {
        if (!sameFoldProjection(base, item.segment)) {
          foldMismatches.push({
            type: 'fold-projection-mismatch',
            deviceId,
            panels: mappingFoldSegments.map(x => x.panelId),
            details: mappingFoldSegments
          });
        }
      }
    }

    for (const [key, claims] of pixels) {
      const panels = [...new Set(claims.map(c => c.panelId))];
      if (panels.length === 1) {
        deviceOwnership.set(key, { ownerPanelId: panels[0], claims });
        continue;
      }
      const foldSegmentsAvailable = claims.every(claim => claim.foldSegment) && mappingFoldSegments.length >= 2;
      const commonSegment = claims[0].foldSegment;
      const onFold = foldSegmentsAvailable
        && claims.every(claim => pointOnSegment(claim.center, claim.foldSegment, 1e-6))
        && pointOnSegment(claims[0].center, commonSegment, 1e-6);
      const foldsAgree = foldSegmentsAvailable
        && mappingFoldSegments.every(item => sameFoldProjection(mappingFoldSegments[0].segment, item.segment));
      if (onFold && foldsAgree) {
        const owner = claims.slice().sort((a, b) => a.panelOrder - b.panelOrder || a.panelId.localeCompare(b.panelId))[0];
        const record = {
          deviceId,
          pixel: { x: claims[0].pixel.x, y: claims[0].pixel.y },
          center: claims[0].center,
          panels,
          ownerPanelId: owner.panelId,
          claims: claims.map(c => ({ panelId: c.panelId, cell: c.cell }))
        };
        foldContests.push(record);
        deviceOwnership.set(key, { ownerPanelId: owner.panelId, claims, allowedFold: true });
      } else {
        const issue = {
          type: 'pixel-contention',
          deviceId,
          pixel: { x: claims[0].pixel.x, y: claims[0].pixel.y },
          center: claims[0].center,
          panels,
          reason: !foldsAgree ? 'fold-projection-mismatch' : onFold ? 'fold-line-mismatch' : 'off-common-fold',
          claims: claims.map(c => ({ deviceId: c.deviceId, panelId: c.panelId, cell: c.cell, point: c.point }))
        };
        contentions.push(issue);
        deviceOwnership.set(key, { ownerPanelId: null, claims, contention: issue });
      }
    }
  }
  return { claimsByDevice, contentions, foldContests, foldMismatches, ownership };
}

export function evaluateSolution(chosen, problemInput) {
  const context = normalizeProblem(problemInput);
  const normalizedChosen = chosen.map((c, i) =>
    c && Array.isArray(c.mappings) && c.valid !== undefined
      ? c
      : normalizeCandidate(c, context, i));
  const cost = normalizedChosen.reduce((sum, c) => sum + (c.valid ? c.cost : 0), 0);
  const covered = new Map();
  const geometryErrors = [];

  for (const candidate of normalizedChosen) {
    if (!candidate.valid) {
      geometryErrors.push({ candidateId: candidate.id, deviceId: candidate.deviceId, panelId: candidate.panelId, error: candidate.error });
      continue;
    }
    const device = context.devicesById.get(candidate.deviceId);
    for (const mapping of candidate.mappings) {
      const panel = context.panelsById.get(mapping.panelId);
      if (!panel || !mapping.perspective) continue;
      for (const required of context.required) {
        if (required.panel !== panel.id) continue;
        const center = cellCenter(required);
        let projected;
        try {
          projected = applyHomography(mapping.perspective.panelToDevice, center);
        } catch (error) {
          geometryErrors.push({ candidateId: candidate.id, error: error.message });
          continue;
        }
        const pixel = cellAddress(projected, device.width, device.height);
        if (!pixel) continue;
        const key = requiredKey(required);
        if (!covered.has(key)) {
          covered.set(key, {
            key,
            panelId: required.panel,
            x: required.x,
            y: required.y,
            deviceId: candidate.deviceId,
            candidateId: candidate.id,
            pixel,
            projected
          });
        }
      }
    }
  }

  const resolution = resolveContention(normalizedChosen, context);
  const requiredKeys = context.required.map(requiredKey);
  const missing = requiredKeys.filter(key => !covered.has(key));
  const valid = geometryErrors.length === 0
    && missing.length === 0
    && resolution.contentions.length === 0
    && resolution.foldMismatches.length === 0;

  return {
    ok: valid,
    cost,
    chosen: normalizedChosen,
    covered: [...covered.values()],
    coveredKeys: [...covered.keys()],
    missing,
    geometryErrors,
    contentions: resolution.contentions,
    foldContests: resolution.foldContests,
    foldMismatches: resolution.foldMismatches,
    ownership: resolution.ownership,
    context
  };
}

export function validateFoldSheet(input) {
  for (const device of input.devices ?? []) {
    for (const registration of device.registrations ?? []) {
      const list = Array.isArray(registration.candidates)
        ? registration.candidates
        : (registration.cost !== undefined || registration.corners ? [registration] : []);
      if (list.length < 1 || list.length > 4) {
        throw new Error(`设备 ${device.id} 对幕片 ${registration.panel ?? registration.panelId} 须登记 1–4 份四角对应`);
      }
    }
  }
}

function normalizeGroups(input, context) {
  if (Array.isArray(input.groups) && input.groups.length) {
    return input.groups.map((group, gi) => ({
      id: String(group.id ?? `group-${gi}`),
      order: Number.isInteger(group.order) ? group.order : gi,
      candidates: (group.candidates ?? group.records ?? []).map((raw, ci) =>
        normalizeCandidate({ ...raw, device: raw.device ?? group.device ?? group.deviceId }, context, ci))
    }));
  }

  const hasRegistrations = context.devices.some(device => Array.isArray(device.raw.registrations));
  if (hasRegistrations) {
    // 显式声明 selectionUnit:'device' 时，把一台设备对各片的全部登记视为该设备的备选；
    // 默认每个 (设备,幕片) 登记槽各选一份，即“每片选一份透视”。
    if (input.selectionUnit === 'device') {
      return context.devices.map(device => ({
        id: device.id,
        order: device.order,
        candidates: device.raw.registrations.flatMap(registration =>
          (registration.candidates ?? [registration]).map((raw, ci) =>
            normalizeCandidate({
              ...raw,
              device: raw.device ?? device.id,
              panel: raw.panel ?? registration.panel ?? registration.panelId
            }, context, ci)))
      }));
    }
    return context.devices.flatMap(device => device.raw.registrations.map((registration, ri) => ({
      id: `${device.id}:${String(registration.panel ?? registration.panelId)}`,
      order: device.order * 10 + ri,
      candidates: (registration.candidates ?? [registration]).map((raw, ci) =>
        normalizeCandidate({
          ...raw,
          device: raw.device ?? device.id,
          panel: raw.panel ?? registration.panel ?? registration.panelId
        }, context, ci))
    })));
  }

  // 兼容题面验收的“每台设备登记若干备选记录”：每个设备是一个必选组合槽。
  return context.devices.map((device, di) => ({
    id: device.id,
    order: device.order,
    candidates: (device.raw.records ?? device.raw.candidates ?? []).map((raw, ci) =>
      normalizeCandidate({ ...raw, device: raw.device ?? device.id }, context, ci))
  }));
}

export function solveFoldSelection(input) {
  validateFoldSheet(input);
  const context = normalizeProblem(input);
  const groups = normalizeGroups(input, context);
  if (!groups.length) throw new Error('没有可选装机记录组');
  for (const group of groups) {
    if (!group.candidates.length) throw new Error(`记录组 ${group.id} 没有登记任何四角对应`);
  }

  const attempts = [];
  const chosen = [];
  function walk(groupIndex) {
    if (groupIndex === groups.length) {
      const evaluation = evaluateSolution(chosen, input);
      attempts.push({ chosen: [...chosen], evaluation });
      return;
    }
    for (const candidate of groups[groupIndex].candidates) {
      chosen.push(candidate);
      walk(groupIndex + 1);
      chosen.pop();
    }
  }
  walk(0);

  const feasible = attempts.filter(a => a.evaluation.ok);
  if (feasible.length) {
    let best = feasible[0];
    for (const attempt of feasible.slice(1)) {
      const a = best.evaluation;
      const b = attempt.evaluation;
      if (b.cost < a.cost) {
        best = attempt;
        continue;
      }
      if (b.cost === a.cost) {
        const seqA = a.chosen.slice().sort((x, y) => compareKey(candidateKey(x, context), candidateKey(y, context))).map(c => candidateKey(c, context));
        const seqB = b.chosen.slice().sort((x, y) => compareKey(candidateKey(x, context), candidateKey(y, context))).map(c => candidateKey(c, context));
        if (compareSequence(seqB, seqA) < 0) best = attempt;
      }
    }
    const evaluation = best.evaluation;
    const sorted = evaluation.chosen.slice().sort((x, y) => compareKey(candidateKey(x, context), candidateKey(y, context)));
    return {
      ok: true,
      status: 'selected',
      totalCost: evaluation.cost,
      groups: groups.map(g => {
        const choice = evaluation.chosen.find(c => c.id && g.candidates.some(x => x.id === c.id));
        return { groupId: g.id, candidateId: choice?.id ?? null, panelId: choice?.panelId ?? null, cost: choice?.cost ?? null };
      }),
      choicesByGroup: Object.fromEntries(groups.map(g => {
        const choice = evaluation.chosen.find(c => g.candidates.some(x => x.id === c.id));
        return [g.id, choice?.id ?? null];
      })),
      selections: sorted.map(c => ({
        id: c.id,
        deviceId: c.deviceId,
        panelId: c.panelId,
        cost: c.cost,
        key: candidateKey(c, context),
        pairs: c.raw.corners ?? c.raw.correspondences
      })),
      sequence: sorted.map(c => c.id),
      coverage: evaluation.covered,
      missing: [],
      contentions: evaluation.contentions,
      foldContests: evaluation.foldContests,
      foldMismatches: evaluation.foldMismatches,
      attemptCount: attempts.length
    };
  }

  const invalidGroups = groups.filter(g => g.candidates.every(c => !c.valid)).map(g => ({
    groupId: g.id,
    deviceId: context.devicesById.has(g.id) ? g.id : null,
    errors: g.candidates.map(c => ({ candidateId: c.id, error: c.error }))
  }));

  const coverageCompleteContended = attempts.filter(a =>
    a.evaluation.missing.length === 0
    && (a.evaluation.contentions.length > 0 || a.evaluation.foldMismatches.length > 0));
  const byMissing = attempts.slice().sort((a, b) => a.evaluation.missing.length - b.evaluation.missing.length);
  const bestCoverage = byMissing[0]?.evaluation;

  if (invalidGroups.length) {
    return {
      ok: false,
      status: 'no-device-combination',
      reason: '存在单机没有任何有限可逆的合格四角组合',
      invalidGroups,
      attempts: attempts.length
    };
  }
  if (coverageCompleteContended.length) {
    const e = coverageCompleteContended[0].evaluation;
    return {
      ok: false,
      status: 'contention',
      reason: '所有覆盖完整的组合均存在非允许折线争用或折线投影不一致',
      contentions: e.contentions,
      foldMismatches: e.foldMismatches,
      missing: e.missing,
      attempts: attempts.length
    };
  }
  return {
    ok: false,
    status: 'coverage-incomplete',
    reason: '单机透视组合均可读，但没有组合能覆盖全部必照格',
    missing: bestCoverage?.missing ?? context.required.map(requiredKey),
    nearestCoverage: bestCoverage?.covered ?? [],
    contentions: attempts.flatMap(a => a.evaluation.contentions),
    foldMismatches: attempts.flatMap(a => a.evaluation.foldMismatches),
    attempts: attempts.length
  };
}

// 对一组已签记录做点测：返回某必照格在设备画幅中的地址和归属。
export function probeFoldCell(input, chosenRawOrResult, panelId, x, y) {
  const context = normalizeProblem(input);
  const chosen = Array.isArray(chosenRawOrResult)
    ? chosenRawOrResult.map((c, i) => normalizeCandidate(c, context, i))
    : (chosenRawOrResult.selections ?? []).map((s, i) => normalizeCandidate(s.raw ?? s, context, i));
  const evaluation = evaluateSolution(chosen, input);
  const hit = evaluation.covered.find(c => c.panelId === panelId && c.x === x && c.y === y);
  if (!hit) {
    const error = new Error(`必照格 ${panelId}:${x},${y} 未被所签对应覆盖`);
    error.code = 'CELL_NOT_COVERED';
    throw error;
  }
  return hit;
}
