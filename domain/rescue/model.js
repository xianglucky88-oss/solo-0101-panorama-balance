import { linear } from '../transfer.js';
import {
  domainCodes,
  emissionForCode,
  normalizeTicket
} from './normalize.js';

export function clamp01(v) { return Math.min(1, Math.max(0, v)); }

export function encodeLinearToByte(light) {
  const v = clamp01(light);
  return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
}

export function toComparisonSpace(linearLight, space) {
  if (space === 'byte' || space === 'srgb-byte') return encodeLinearToByte(linearLight);
  if (space === 'linear-255') return linearLight * 255;
  return linearLight;
}

export function mapWallToDevice(machine, sx, sy) {
  const t = machine.transform;
  let dxContinuous; let dyContinuous;
  if (t.space === 'pixel') {
    const dx = sx - t.tx;
    const dy = sy - t.ty;
    dxContinuous = (t.d * dx - t.b * dy) / t.det;
    dyContinuous = (-t.c * dx + t.a * dy) / t.det;
  } else {
    const dx = sx - t.tx;
    const dy = sy - t.ty;
    const u = (t.d * dx - t.b * dy) / t.det;
    const v = (-t.c * dx + t.a * dy) / t.det;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return null;
    dxContinuous = u * machine.width;
    dyContinuous = v * machine.height;
  }
  const dx = Math.floor(dxContinuous);
  const dy = Math.floor(dyContinuous);
  if (dx < 0 || dy < 0 || dx >= machine.width || dy >= machine.height) return null;
  return { dx, dy, key: `${machine.id}|${dx}|${dy}` };
}

function pointInPolygon(x, y, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = [polygon[i].x, polygon[i].y];
    const [xj, yj] = [polygon[j].x, polygon[j].y];
    const intersect = ((yi > y) !== (yj > y))
      && (x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

export function enumerateRegionPoints(region, width, height) {
  const points = [];
  const push = (x, y) => {
    if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error('区域幕点坐标必须是整数像素坐标');
    if (x < 0 || y < 0 || x >= width || y >= height) throw new Error(`幕点 (${x},${y}) 超出幕面 ${width}x${height}`);
    points.push({ x, y });
  };
  if (region.type === 'points') {
    for (const p of region.points) push(p.x, p.y);
  } else if (region.type === 'rect') {
    const x = Math.round(region.x);
    const y = Math.round(region.y);
    const w = Math.round(region.width);
    const h = Math.round(region.height);
    if (w <= 0 || h <= 0) throw new Error('矩形区域宽高必须为正');
    for (let yy = y; yy < y + h; yy += 1) for (let xx = x; xx < x + w; xx += 1) push(xx, yy);
  } else if (region.type === 'polygon') {
    const poly = region.points;
    if (poly.length < 3) throw new Error('多边形区域至少需要三个点');
    const minX = Math.max(0, Math.floor(Math.min(...poly.map((p) => p.x))));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(...poly.map((p) => p.x))));
    const minY = Math.max(0, Math.floor(Math.min(...poly.map((p) => p.y))));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(...poly.map((p) => p.y))));
    for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
      if (pointInPolygon(x + 0.5, y + 0.5, poly)) push(x, y);
    }
  } else {
    throw new Error('未知区域类型');
  }
  return points;
}

export function imagePixels(image, width, height, label) {
  if (!image) return null;
  if (image.rgb) {
    if (image.rgb.length !== width * height * 3) {
      throw new Error(`${label} RGB 长度 ${image.rgb.length} 与幕面 ${width}x${height} 不符`);
    }
    return image.rgb;
  }
  if (image.path) throw new Error(`${label} BMP 尚未加载：${image.path}`);
  throw new Error(`${label}缺少位图`);
}

export function buildPermissionIndex(ticket) {
  const index = new Map();
  for (const backup of ticket.backups) {
    for (const rule of backup.permission.rules) {
      let dx = rule.x;
      let dy = rule.y;
      if (rule.space === 'wall') {
        const hit = mapWallToDevice(backup, rule.x + 0.5, rule.y + 0.5);
        if (!hit) throw new Error(`备机 ${backup.id} 的放行幕点 (${rule.x},${rule.y}) 不在其投影足迹内`);
        dx = hit.dx; dy = hit.dy;
      } else if (dx < 0 || dy < 0 || dx >= backup.width || dy >= backup.height) {
        throw new Error(`备机 ${backup.id} 的放行设备像素 (${dx},${dy}) 超出 ${backup.width}x${backup.height}`);
      }
      const codes = domainCodes(rule.domain);
      for (const channel of rule.channels) {
        const key = `${backup.id}|${dx}|${dy}|${channel}`;
        if (index.has(key)) {
          const existing = index.get(key);
          const merged = existing.codes.filter((code) => codes.includes(code));
          if (!merged.length) throw new Error(`备机 ${backup.id} 设备像素 (${dx},${dy}) 通道 ${channel} 的许可码域交集为空`);
          existing.codes = merged;
          existing.domain = { kind: 'set', values: merged, min: merged[0], max: merged.at(-1) };
        } else {
          const sorted = [...codes].sort((a, b) => a - b);
          index.set(key, { key, backupId: backup.id, dx, dy, channel, codes: sorted, domain: { kind: 'set', values: sorted, min: sorted[0], max: sorted.at(-1) } });
        }
      }
    }
  }
  return index;
}

function targetAt(image, x, y, channel, space, width, height) {
  const pixels = imagePixels(image, width, height, '目标位图');
  const byte = pixels[(y * width + x) * 3 + channel];
  if (space === 'byte' || space === 'srgb-byte' || space === 'linear-255') return byte;
  return linear(byte);
}

export function buildRescueModel(input, options = {}) {
  const ticket = input?.machines && input?.zones ? input : normalizeTicket(input);
  const mode = options.mode ?? 'plan';
  const permissionIndex = buildPermissionIndex(ticket);
  const variables = new Map();
  const constraintCache = new Map();

  function addVariable(key, backupId, dx, dy, channel, domain) {
    if (!variables.has(key)) {
      variables.set(key, { key, backupId, dx, dy, channel, domain });
    }
    return variables.get(key);
  }

  function makeTerms(point, channel) {
    const terms = [];
    for (const machine of ticket.machines) {
      const hit = mapWallToDevice(machine, point.x + 0.5, point.y + 0.5);
      if (!hit) continue;
      const base = {
        machineId: machine.id,
        role: machine.role,
        dx: hit.dx,
        dy: hit.dy,
        channel,
        optics: machine.optics
      };
      if (machine.role === 'original') {
        if (machine.state === 'on' && !machine.panel) {
          throw new Error(`仍亮原机 ${machine.id} 缺少原位图 BMP`);
        }
        const code = machine.panel
          ? machine.panel[(hit.dy * machine.width + hit.dx) * 3 + channel]
          : 0;
        terms.push({ ...base, active: machine.state === 'on', code });
        continue;
      }
      if (mode === 'evidence' && machine.panel) {
        if (machine.panel.length !== machine.width * machine.height * 3) {
          throw new Error(`备机 ${machine.id} 实交 BMP 长度与 ${machine.width}x${machine.height} 不符`);
        }
        const code = machine.panel[(hit.dy * machine.width + hit.dx) * 3 + channel];
        terms.push({ ...base, code });
        continue;
      }
      const varKey = `${machine.id}|${hit.dx}|${hit.dy}|${channel}`;
      const permitted = permissionIndex.get(varKey);
      if (permitted) {
        addVariable(varKey, machine.id, hit.dx, hit.dy, channel, permitted.domain);
        terms.push({ ...base, variableKey: varKey, domain: permitted.domain });
      } else {
        terms.push({ ...base, code: 0 });
      }
    }
    return terms;
  }

  const constraints = [];
  for (const kind of ['avoid', 'rescue']) {
    for (const zone of ticket.zones[kind]) {
      const points = enumerateRegionPoints(zone.region, ticket.width, ticket.height);
      for (const point of points) {
        for (const channel of zone.channels) {
          const image = zone.target === 'reference' ? ticket.reference : ticket.normal;
          const id = `${zone.id}@(${point.x},${point.y})#c${channel}`;
          const target = targetAt(image, point.x, point.y, channel, ticket.space, ticket.width, ticket.height);
          constraints.push({
            id,
            zoneId: zone.id,
            zoneKind: kind,
            zoneName: zone.id,
            point: { ...point },
            channel,
            target,
            tolerance: zone.tolerance[zone.channels.indexOf(channel)],
            terms: makeTerms(point, channel)
          });
        }
      }
    }
  }

  const measurements = ticket.measurements.map((m) => ({
    ...m,
    terms: makeTerms({ x: m.x, y: m.y }, m.channel)
  }));

  const model = {
    ticket,
    mode,
    permissionIndex,
    variables: [...variables.values()],
    constraints,
    measurements,
    width: ticket.width,
    height: ticket.height,
    space: ticket.space
  };
  constraintCache.clear();
  return model;
}

export function termLight(term, state) {
  if (term.role === 'original') {
    return term.active ? emissionForCode(term.code, term.optics, term.channel) : 0;
  }
  const on = state.switches?.[term.machineId] === 1;
  if (!on) return 0;
  const code = term.variableKey ? state.codes?.[term.variableKey] : term.code;
  if (code == null) throw new Error(`缺少烧录码变量 ${term.variableKey}`);
  return emissionForCode(code, term.optics, term.channel);
}

export function evaluatePointTerms(terms, state, space = 'linear') {
  const linear = terms.reduce((sum, term) => sum + termLight(term, state), 0);
  return { linear, value: toComparisonSpace(linear, space) };
}

export function evaluateConstraint(constraint, state, space) {
  const predicted = evaluatePointTerms(constraint.terms, state, space ?? constraint.modelSpace);
  const deviation = Math.abs(predicted.value - constraint.target);
  return {
    id: constraint.id,
    zoneId: constraint.zoneId,
    zoneKind: constraint.zoneKind,
    point: { ...constraint.point },
    channel: constraint.channel,
    target: constraint.target,
    predicted: predicted.value,
    predictedLinear: predicted.linear,
    tolerance: constraint.tolerance,
    deviation,
    excess: Math.max(0, deviation - constraint.tolerance),
    ok: deviation <= constraint.tolerance + 1e-9
  };
}

export function evaluateModel(model, state) {
  return model.constraints.map((c) => evaluateConstraint(c, state, model.space));
}

export function evaluateMeasurement(measurement, state, space) {
  const predicted = evaluatePointTerms(measurement.terms, state, space ?? modelSpace(measurement));
  const ok = predicted.value >= measurement.low - 1e-9 && predicted.value <= measurement.high + 1e-9;
  return {
    id: measurement.id,
    point: { x: measurement.x, y: measurement.y },
    channel: measurement.channel,
    low: measurement.low,
    high: measurement.high,
    exact: measurement.exact,
    precision: measurement.precision,
    predicted: predicted.value,
    predictedLinear: predicted.linear,
    deviationToInterval: Math.max(measurement.low - predicted.value, 0, predicted.value - measurement.high),
    ok
  };
}

function modelSpace(measurement) {
  return measurement.space ?? 'linear';
}

export function stateForMask(backupIds, mask) {
  const switches = {};
  const activeIds = [];
  backupIds.forEach((id, i) => {
    const on = ((mask >>> i) & 1) === 1 ? 1 : 0;
    switches[id] = on;
    if (on) activeIds.push(id);
  });
  return { switches, activeIds, mask, configurationId: `CFG-${mask.toString(2).padStart(Math.max(1, backupIds.length), '0')}` };
}

export function enumerateMasks(backupIds, maxCount = 20) {
  const n = backupIds.length;
  if (n > maxCount) throw new Error(`备机数量 ${n} 超过可枚举上限 ${maxCount}；请缩小工单或扩展求解器`);
  const masks = [];
  for (let mask = 0; mask < (1 << n); mask += 1) masks.push(stateForMask(backupIds, mask));
  return masks;
}

export function buildPlannedPanels(ticket, codeAssignments) {
  return ticket.backups.map((backup) => {
    const pixels = new Uint8Array(backup.width * backup.height * 3);
    const assigned = codeAssignments[backup.id] ?? {};
    for (const [key, code] of Object.entries(assigned)) {
      const match = /^(\d+)\|(\d+)\|(\d+)$/.exec(key);
      if (!match) continue;
      const dx = Number(match[1]); const dy = Number(match[2]); const channel = Number(match[3]);
      pixels[(dy * backup.width + dx) * 3 + channel] = code;
    }
    return { id: backup.id, width: backup.width, height: backup.height, pixels };
  });
}
