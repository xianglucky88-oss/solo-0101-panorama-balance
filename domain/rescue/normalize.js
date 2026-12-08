// 工单归一化：兼容英文规范字段和题面中的中文业务别名。
export const CHANNEL_NAMES = { r: 0, red: 0, '红': 0, g: 1, green: 1, '绿': 1, b: 2, blue: 2, '蓝': 2 };

export function channelIndex(value) {
  if (value == null) return 0;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2) return value;
  const key = String(value).trim().toLowerCase();
  if (Object.hasOwn(CHANNEL_NAMES, key)) return CHANNEL_NAMES[key];
  const numeric = Number(key);
  if (Number.isInteger(numeric) && numeric >= 0 && numeric <= 2) return numeric;
  throw new Error(`无法识别通道 ${String(value)}`);
}

export function normalizeChannels(value, fallback = [0, 1, 2]) {
  if (value == null) return [...fallback];
  const list = Array.isArray(value) ? value : [value];
  const channels = [...new Set(list.map(channelIndex))].sort((a, b) => a - b);
  if (!channels.length) throw new Error('通道列表不能为空');
  return channels;
}

export function normalizePoint(value, label = '幕点') {
  if (Array.isArray(value)) {
    if (value.length < 2) throw new Error(`${label}需要 x,y`);
    return { x: Number(value[0]), y: Number(value[1]) };
  }
  if (value && typeof value === 'object') {
    const x = value.x ?? value[0] ?? value.col ?? value.column ?? value['横坐标'] ?? value['x坐标'];
    const y = value.y ?? value[1] ?? value.row ?? value.line ?? value['纵坐标'] ?? value['y坐标'];
    if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw new Error(`${label}坐标无效`);
    return { x: Number(x), y: Number(y) };
  }
  throw new Error(`${label}坐标无效`);
}

function intInRange(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label}须为 ${min}..${max} 的整数`);
  return n;
}

export function normalizeCodeDomain(spec) {
  if (spec == null) return { kind: 'all', values: null, min: 0, max: 255 };
  if (typeof spec === 'number') {
    const code = intInRange(spec, 0, 255, '许可码值');
    return { kind: 'set', values: [code], min: code, max: code };
  }
  if (Array.isArray(spec)) {
    const values = [...new Set(spec.map((v) => intInRange(v, 0, 255, '许可码值')))].sort((a, b) => a - b);
    if (!values.length) throw new Error('许可码域不能为空');
    return { kind: 'set', values, min: values[0], max: values.at(-1) };
  }
  if (typeof spec === 'object') {
    const min = intInRange(spec.min ?? spec.low ?? 0, 0, 255, '码域下限');
    const max = intInRange(spec.max ?? spec.high ?? 255, 0, 255, '码域上限');
    if (min > max) throw new Error('码域下限大于上限');
    const step = Number(spec.step ?? spec.increment ?? 1);
    if (!Number.isFinite(step) || step <= 0 || !Number.isInteger(step)) throw new Error('码域步长须为正整数');
    const values = [];
    for (let code = min; code <= max; code += step) values.push(code);
    if (!values.length || values.at(-1) !== max && (max - min) % step !== 0) {
      // 不整除时仍保留最后一个合法码值，避免漏掉上限。
      if (values.at(-1) !== max) values.push(max);
    }
    return { kind: 'range', values, min, max };
  }
  throw new Error('许可码域格式无效');
}

export function domainCodes(domain) {
  return domain.values ?? Array.from({ length: 256 }, (_, i) => i);
}

export function domainEmissions(domain, optics, channel = 0) {
  const codes = domainCodes(domain);
  return codes.map((code) => emissionForCode(code, optics, channel));
}

export function emissionForCode(code, optics, channel = 0) {
  const black = optics.blackByChannel?.[channel] ?? optics.black ?? 0;
  const range = optics.rangeByChannel?.[channel] ?? optics.range ?? 1;
  const gamma = optics.gammaByChannel?.[channel] ?? optics.gamma ?? 1;
  if (gamma <= 0) throw new Error('gamma 必须为正数');
  return black + range * Math.pow(Math.max(0, Math.min(255, code)) / 255, gamma);
}

export function normalizeTransform(value, width, height) {
  let t;
  if (Array.isArray(value)) {
    if (value.length !== 6) throw new Error('仿射变换须为 [a,b,c,d,tx,ty]');
    t = { a: value[0], b: value[1], c: value[2], d: value[3], tx: value[4], ty: value[5], space: 'normalized' };
  } else if (value && typeof value === 'object') {
    t = {
      a: value.a ?? value[0], b: value.b ?? value[1], c: value.c ?? value[2],
      d: value.d ?? value[3], tx: value.tx ?? value[4] ?? value.x, ty: value.ty ?? value[5] ?? value.y,
      space: value.space ?? value.transformSpace ?? 'normalized'
    };
  } else {
    // 默认：设备整幅归一化栅格铺满工单幕面。
    t = { a: width, b: 0, c: 0, d: height, tx: 0, ty: 0, space: 'normalized' };
  }
  for (const key of ['a', 'b', 'c', 'd', 'tx', 'ty']) {
    t[key] = Number(t[key]);
    if (!Number.isFinite(t[key])) throw new Error(`仿射系数 ${key} 无效`);
  }
  if (!['normalized', 'pixel'].includes(t.space)) throw new Error('transform.space 只能是 normalized 或 pixel');
  const det = t.a * t.d - t.b * t.c;
  if (Math.abs(det) < 1e-12) throw new Error('设备仿射退化');
  t.det = det;
  return t;
}

export function normalizeOptics(value = {}) {
  const num = (v, fallback, min = -Infinity, max = Infinity) => {
    const n = v == null ? fallback : Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error('设备光学参数无效');
    return n;
  };
  return {
    black: num(value.black ?? value.blackLevel ?? value.offset ?? value['黑位'] ?? value['黑电平'], 0, 0, 1),
    range: num(value.range ?? value.maxLight ?? value.brightness ?? value['亮度上限'] ?? value['量程'], 1, 0, 10),
    gamma: num(value.gamma ?? value.gammaValue ?? value['伽马'] ?? value['gamma值'], 1, 0.05, 10),
    blackByChannel: value.blackByChannel ?? value.blackChannels ?? value['黑位通道'],
    rangeByChannel: value.rangeByChannel ?? value.rangeChannels ?? value['量程通道'],
    gammaByChannel: value.gammaByChannel ?? value.gammaChannels ?? value['伽马通道']
  };
}

export function normalizeState(value, role) {
  if (value == null || value === '') return role === 'original' ? 'on' : 'unknown';
  const s = String(value).trim().toLowerCase();
  const on = ['on', 'lit', 'active', 'enabled', 'running', 'true', '1', '亮', '点亮', '开机', '已亮', '仍亮'];
  const off = ['off', 'closed', 'disabled', 'stopped', 'false', '0', '关', '关闭', '关机', '无光', '熄灭', '停机', '故障'];
  const unknown = ['unknown', 'ambiguous', 'maybe', '?', '未知', '不可分辨', '不确定'];
  if (on.includes(s)) return 'on';
  if (off.includes(s)) return 'off';
  if (unknown.includes(s)) return 'unknown';
  throw new Error(`无法识别机器开关状态 ${String(value)}`);
}

function normalizePermission(raw, defaultChannels) {
  if (raw == null) return { channels: [...defaultChannels], globalDomain: normalizeCodeDomain(null), rules: [] };
  const p = Array.isArray(raw) ? { rules: raw } : raw;
  const channels = normalizeChannels(p.channels ?? p.channel, defaultChannels);
  const globalDomain = normalizeCodeDomain(p.codes ?? p.allowedCodes ?? p.codeValues ?? p.permittedCodes ?? p.licenseCodes);
  const ruleLists = [
    ['device', p.devicePixels ?? p.pixels ?? p.devicePoints ?? p.device],
    ['wall', p.wallPoints ?? p.wall ?? p.screenPoints ?? p.points]
  ];
  const rules = [];
  for (const [space, list] of ruleLists) {
    if (list == null) continue;
    const arr = Array.isArray(list) ? list : [list];
    for (const item of arr) {
      const items = Array.isArray(item?.points) ? item.points : [item];
      for (const pointRaw of items) {
        const point = normalizePoint(pointRaw, '放行像素');
        const ruleChannels = normalizeChannels(pointRaw?.channels ?? item?.channels ?? p.channels, channels);
        const domainSpec = pointRaw?.codes ?? pointRaw?.allowedCodes ?? item?.codes ?? item?.allowedCodes
          ?? p.codes ?? p.allowedCodes ?? p.codeValues ?? p.permittedCodes;
        rules.push({ space, x: point.x, y: point.y, channels: ruleChannels, domain: normalizeCodeDomain(domainSpec) });
      }
    }
  }
  return { channels, globalDomain, rules };
}

export function normalizeMachine(raw, index, role, canvasWidth, canvasHeight) {
  if (raw == null || typeof raw !== 'object') throw new Error(`第 ${index + 1} 台机器配置无效`);
  const id = String(raw.id ?? raw.machineId ?? raw.deviceId ?? raw.name ?? raw['设备编号'] ?? raw['机器ID'] ?? raw['编号'] ?? `${role}-${index + 1}`);
  const width = raw.width ?? raw.panelWidth ?? raw.imageWidth ?? raw.deviceWidth ?? raw['宽度'] ?? raw['像素宽'];
  const height = raw.height ?? raw.panelHeight ?? raw.imageHeight ?? raw.deviceHeight ?? raw['高度'] ?? raw['像素高'];
  const panel = raw.panel instanceof Uint8Array ? raw.panel
    : raw.pixels instanceof Uint8Array ? raw.pixels
      : Array.isArray(raw.rgb) ? Uint8Array.from(raw.rgb)
        : Array.isArray(raw.pixels) ? Uint8Array.from(raw.pixels) : null;
  const machine = {
    id,
    role,
    index,
    width: width == null ? (panel ? Math.floor(panel.length / 3 / (height ?? 1)) : canvasWidth) : intInRange(width, 1, 100000, `${id} 宽度`),
    height: height == null ? (panel ? Math.floor(panel.length / 3 / (machineWidthOf(panel, width))) : canvasHeight) : intInRange(height, 1, 100000, `${id} 高度`),
    transform: normalizeTransform(raw.transform ?? raw.affine ?? raw.matrix ?? raw['仿射变换'] ?? raw['变换'], width ?? canvasWidth, height ?? canvasHeight),
    optics: normalizeOptics(raw),
    state: normalizeState(raw.state ?? raw.status ?? raw.switch ?? raw.power ?? raw['状态'] ?? raw['开关状态'], role),
    declaredState: raw.declaredState ?? raw.signedState ?? raw['签收状态'] ?? null,
    panel,
    bmpPath: raw.bmp ?? raw.bitmap ?? raw.panelBmp ?? raw.bmpPath ?? raw.file ?? raw.path ?? raw.deliveredBmp ?? raw['位图'] ?? raw['BMP'] ?? raw['实交BMP'] ?? null,
    asset: raw.asset ?? null,
    note: raw.note ?? raw.remark ?? raw['备注'] ?? ''
  };
  if (role === 'backup') {
    const permissionRaw = raw.permissions ?? raw.permission ?? raw.allowance ?? raw.license ?? raw.approval ?? raw['放行规则'] ?? raw['许可']
      ?? (raw.allowedPixels || raw.approvedPixels || raw.permittedPixels || raw['放行像素']
        ? {
            channels: raw.allowedChannels ?? raw.approvedChannels ?? raw.permittedChannels ?? raw['放行通道']
              ?? raw.channels ?? raw.channel ?? raw['通道'],
            codes: raw.allowedCodes ?? raw.permittedCodes ?? raw.licenseCodes ?? raw['许可码值'],
            devicePixels: raw.allowedPixels ?? raw.approvedPixels ?? raw.permittedPixels ?? raw['放行像素']
          }
        : null);
    machine.permission = normalizePermission(permissionRaw, [0, 1, 2]);
  }
  return machine;
}

function machineWidthOf(panel, width) {
  return width ?? Math.max(1, Math.round(Math.sqrt(panel.length / 3)));
}

function normalizeTolerance(value, channels) {
  const scalar = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error('限差须为非负数');
    return n;
  };
  if (value == null) return channels.map(() => 0);
  if (typeof value === 'number') return channels.map(() => scalar(value));
  if (Array.isArray(value)) {
    if (value.length === 1) return channels.map(() => scalar(value[0]));
    return channels.map((c) => scalar(value[c] ?? value[0]));
  }
  if (typeof value === 'object') {
    return channels.map((c) => scalar(value[c] ?? value[channelName(c)] ?? value.r ?? value.g ?? value.b ?? 0));
  }
  throw new Error('限差格式无效');
}

function channelName(c) { return ['r', 'g', 'b'][c]; }

function normalizeRegion(raw, label) {
  if (Array.isArray(raw)) {
    if (raw.length === 4 && raw.every((v) => typeof v === 'number' || typeof v === 'string')) {
      return { type: 'rect', x: Number(raw[0]), y: Number(raw[1]), width: Number(raw[2]), height: Number(raw[3]) };
    }
    return { type: 'polygon', points: raw.map((p) => normalizePoint(p, label)) };
  }
  if (!raw || typeof raw !== 'object') throw new Error(`${label}缺少区域`);
  if (Array.isArray(raw.points) && !raw.rect && !raw.bounds && !raw.polygon) {
    return { type: 'points', points: raw.points.map((p) => normalizePoint(p, label)) };
  }
  if (raw.rect || raw.rectangle) {
    const r = raw.rect ?? raw.rectangle;
    if (Array.isArray(r)) return { type: 'rect', x: Number(r[0]), y: Number(r[1]), width: Number(r[2]), height: Number(r[3]) };
    return { type: 'rect', x: Number(r.x ?? 0), y: Number(r.y ?? 0), width: Number(r.width ?? r.w), height: Number(r.height ?? r.h) };
  }
  if (raw.bounds || raw.bbox) {
    const b = raw.bounds ?? raw.bbox;
    if (Array.isArray(b) && b.length === 4) {
      return { type: 'rect', x: Number(b[0]), y: Number(b[1]), width: Number(b[2] - b[0]), height: Number(b[3] - b[1]) };
    }
    return { type: 'rect', x: Number(b.x0 ?? b.minX ?? b.left ?? 0), y: Number(b.y0 ?? b.minY ?? b.top ?? 0),
      width: Number((b.x1 ?? b.maxX ?? b.right ?? 0) - (b.x0 ?? b.minX ?? b.left ?? 0)),
      height: Number((b.y1 ?? b.maxY ?? b.bottom ?? 0) - (b.y0 ?? b.minY ?? b.top ?? 0)) };
  }
  if (raw.polygon || raw.poly) return { type: 'polygon', points: (raw.polygon ?? raw.poly).map((p) => normalizePoint(p, label)) };
  if (raw.x != null && raw.y != null && (raw.width != null || raw.w != null)) {
    return { type: 'rect', x: Number(raw.x), y: Number(raw.y), width: Number(raw.width ?? raw.w), height: Number(raw.height ?? raw.h) };
  }
  if (Array.isArray(raw)) return { type: 'points', points: raw.map((p) => normalizePoint(p, label)) };
  throw new Error(`${label}区域格式无效`);
}

export function normalizeZone(raw, kind, index) {
  if (raw == null) return null;
  const z = typeof raw === 'string' ? { id: raw, region: raw } : raw;
  const explicitKind = z.kind ?? z.type ?? z.zoneType ?? z['类型'] ?? z['区域类型'];
  const k = String(explicitKind ?? kind).toLowerCase();
  const normalizedKind = (k.includes('avoid') || k.includes('disturb') || k.includes('避扰') || k.includes('干扰')) ? 'avoid'
    : (k.includes('rescue') || k.includes('save') || k.includes('救援') || k.includes('救')) ? 'rescue' : kind;
  const channels = normalizeChannels(z.channels ?? z.channel ?? z['通道'], [0, 1, 2]);
  const region = normalizeRegion(
    z.region ?? z.area ?? z.zone ?? z.points ?? z.rect ?? z.bounds ?? z.polygon
      ?? z['区域'] ?? z['范围'] ?? z['矩形'] ?? z['多边形'] ?? z['幕点'] ?? z,
    `${normalizedKind} 区`
  );
  const targetRaw = z.target ?? z.image ?? z.baseline ?? z['目标图'] ?? z['基准图'] ?? z['对照图'];
  let target = targetRaw ?? (normalizedKind === 'avoid' ? 'normal' : 'reference');
  if (typeof target === 'string') {
    if (/参考|reference|(^|[^a-z])ref([^a-z]|$)/i.test(target)) target = 'reference';
    else if (/正常|normal/.test(target)) target = 'normal';
  }
  return {
    id: String(z.id ?? z.name ?? z['区域ID'] ?? z['名称'] ?? `${normalizedKind}-${index + 1}`),
    kind: normalizedKind,
    channels,
    region,
    tolerance: normalizeTolerance(
      z.tolerance ?? z.limit ?? z.channelLimits ?? z.limits ?? z.maxError
        ?? z['限差'] ?? z['逐通道限差'] ?? z['允许偏差'] ?? 0,
      channels
    ),
    target,
    note: z.note ?? z['备注'] ?? ''
  };
}

export function normalizeMeasurement(raw, index, defaultPrecision) {
  if (!raw || typeof raw !== 'object') throw new Error(`第 ${index + 1} 条旁测无效`);
  const point = normalizePoint(raw.point ?? raw.xy ?? raw.coordinates ?? raw.position ?? raw['幕点'] ?? raw['位置'] ?? raw, '旁测点');
  const channel = channelIndex(raw.channel ?? raw.ch ?? raw.c ?? raw.band ?? raw['通道'] ?? 0);
  const id = String(raw.id ?? raw.measurementId ?? raw.code ?? raw['编号'] ?? raw['ID'] ?? `M${String(index + 1).padStart(3, '0')}`);
  let low; let high; let exact = false;
  if (Array.isArray(raw.value) && raw.value.length === 2) {
    [low, high] = raw.value.map(Number);
  } else if (raw.interval != null || raw.range != null || raw.bounds != null || raw['区间'] != null || raw['闭区间'] != null) {
    const interval = raw.interval ?? raw.range ?? raw.bounds ?? raw['区间'] ?? raw['闭区间'];
    if (Array.isArray(interval)) [low, high] = interval.map(Number);
    else { low = Number(interval.low ?? interval.min ?? interval['下限']); high = Number(interval.high ?? interval.max ?? interval['上限']); }
  } else if (raw.low != null || raw.min != null || raw.lower != null || raw['下限'] != null) {
    low = Number(raw.low ?? raw.min ?? raw.lower ?? raw['下限']);
    high = Number(raw.high ?? raw.max ?? raw.upper ?? raw['上限'] ?? low);
  } else if (raw.value != null || raw.reading != null || raw.read != null || raw['读数'] != null || raw['值'] != null) {
    exact = true;
    const value = Number(raw.value ?? raw.reading ?? raw.read ?? raw['读数'] ?? raw['值']);
    if (!Number.isFinite(value)) throw new Error(`旁测 ${id} 读数无效`);
    let precision = raw.precision ?? raw.digits ?? raw['精度'] ?? defaultPrecision;
    let quantum = raw.quantum ?? raw.step ?? raw.resolution ?? raw['步长'] ?? raw['分辨率'];
    if (quantum == null && precision != null) {
      const p = Number(precision);
      if (!Number.isFinite(p)) throw new Error(`旁测 ${id} 精度无效`);
      quantum = Number.isInteger(p) && p >= 0 && p <= 9 ? 10 ** (-p) : p;
    }
    quantum = Number(quantum ?? 0);
    if (quantum > 0) {
      low = value - quantum / 2;
      high = value + quantum / 2;
    } else {
      low = high = value;
    }
  } else {
    throw new Error(`旁测 ${id} 缺少读数或闭区间`);
  }
  if (![low, high].every(Number.isFinite) || low > high) throw new Error(`旁测 ${id} 区间无效`);
  return { id, x: point.x, y: point.y, channel, low, high, exact, precision: raw.precision ?? raw['精度'] ?? defaultPrecision ?? null, raw };
}

export function normalizeTicket(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('工单必须是 JSON 对象');
  const pick = (...keys) => {
    for (const key of keys) {
      if (raw[key] !== undefined && raw[key] !== null) return raw[key];
    }
    return undefined;
  };
  const width = Number(pick('width', 'Width', 'canvasWidth', '幕宽', '幕面宽', '宽度') ?? raw.canvas?.width ?? raw.screen?.width ?? raw.wall?.width);
  const height = Number(pick('height', 'Height', 'canvasHeight', '幕高', '幕面高', '高度') ?? raw.canvas?.height ?? raw.screen?.height ?? raw.wall?.height);
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error('工单缺少有效的幕面 width/height');
  }
  const imageRef = (value, label) => {
    if (value == null) return null;
    if (Array.isArray(value)) return { rgb: Uint8Array.from(value), path: null, label };
    if (value instanceof Uint8Array) return { rgb: value, path: null, label };
    if (typeof value === 'string') return { path: value, rgb: null, label };
    if (typeof value === 'object') {
      return {
        path: value.path ?? value.bmp ?? value.file ?? value.filename ?? value['路径'] ?? null,
        rgb: Array.isArray(value.rgb) ? Uint8Array.from(value.rgb) : value.pixels instanceof Uint8Array ? value.pixels : null,
        width: value.width, height: value.height, label
      };
    }
    throw new Error(`${label} 图像引用无效`);
  };

  const machineList = [];
  const originalRaw = pick('originalMachines', 'originals', 'original', 'originalProjectors', '原机', '仍亮原机', '原投影设备') ?? [];
  const backupRaw = pick('backupMachines', 'backups', 'spareMachines', 'backup', 'backupProjectors', '可启备机', '备机', '备用机', '备份机') ?? [];
  const originalArr = Array.isArray(originalRaw) ? originalRaw : [originalRaw];
  const backupArr = Array.isArray(backupRaw) ? backupRaw : [backupRaw];
  originalArr.forEach((m, i) => machineList.push(normalizeMachine(m, i, 'original', width, height)));
  backupArr.forEach((m, i) => machineList.push(normalizeMachine(m, i, 'backup', width, height)));
  const genericMachines = pick('machines', '设备', '机器');
  if (Array.isArray(genericMachines)) {
    genericMachines.forEach((m, i) => {
      const roleText = String(m.role ?? m.kind ?? m.type ?? m['角色'] ?? '').toLowerCase();
      const role = roleText.includes('backup') || roleText.includes('备') ? 'backup' : 'original';
      machineList.push(normalizeMachine(m, machineList.length + i, role, width, height));
    });
  }
  const ids = new Set(machineList.map((m) => m.id));
  if (ids.size !== machineList.length) throw new Error('机器 ID 重复');

  const failed = new Set();
  const failedRaw = pick('failedMachines', 'failed', 'faultyMachines', 'failedMachine', '故障机', '故障原机', '故障设备') ?? [];
  for (const item of Array.isArray(failedRaw) ? failedRaw : [failedRaw]) {
    if (item == null) continue;
    if (typeof item === 'string') failed.add(item);
    else failed.add(String(item.id ?? item.machineId ?? item.deviceId ?? item.name ?? item['设备编号'] ?? item['ID']));
  }
  const litIds = new Set(pick('litOriginalIds', 'stillLitIds', 'stillLit', '仍亮原机ID', '仍亮机器') ?? []);
  const closedIds = new Set(pick('closedOriginalIds', 'closedIds', 'shutOriginalIds', '关闭原机ID', '关闭机器') ?? []);
  for (const m of machineList) {
    if (m.role !== 'original') continue;
    if (closedIds.has(m.id) || failed.has(m.id)) m.state = 'off';
    if (litIds.has(m.id)) m.state = 'on';
  }

  const zoneInput = raw.zones ?? {
    avoid: pick('avoidZone', 'avoidDisturbanceZone', 'avoid', '避扰区', '避扰', '干扰区'),
    rescue: pick('rescueZone', 'rescue', '救援区', '救援')
  };
  const avoidInput = zoneInput.avoid ?? zoneInput.avoidZone
    ?? raw.avoidZone ?? raw.avoidDisturbanceZone ?? raw.avoid ?? raw['避扰区'] ?? [];
  const rescueInput = zoneInput.rescue ?? zoneInput.rescueZone
    ?? raw.rescueZone ?? raw.rescue ?? raw['救援区'] ?? [];
  const avoidArr = (Array.isArray(avoidInput) ? avoidInput : [avoidInput]).map((z, i) => normalizeZone(z, 'avoid', i)).filter(Boolean);
  const rescueArr = (Array.isArray(rescueInput) ? rescueInput : [rescueInput]).map((z, i) => normalizeZone(z, 'rescue', i)).filter(Boolean);

  const measurementPrecision = pick('measurementPrecision', 'precision', 'readingPrecision', '精度', '统一精度');
  const measurementsRaw = pick('measurements', 'sideMeasurements', 'sideReadings', 'probes', 'readings', 'records', 'sideRecords', '旁测', '旁测记录', '同步旁测', '读数记录') ?? [];
  const measurements = (Array.isArray(measurementsRaw) ? measurementsRaw : [measurementsRaw])
    .map((m, i) => normalizeMeasurement(m, i, measurementPrecision));
  const spaceRaw = String(pick('comparisonSpace', 'valueSpace', 'channelSpace', 'space', '比较空间', '量纲', '通道口径') ?? 'linear').toLowerCase();

  return {
    version: raw.version ?? raw['版本'] ?? 1,
    width, height,
    space: spaceRaw,
    measurementPrecision: measurementPrecision == null ? null : Number(measurementPrecision),
    normal: imageRef(pick('normal', 'normalBitmap', 'normalImage', 'normalPicture', '正常位图', '正常画面', '正常图像'), '正常位图'),
    reference: imageRef(pick('reference', 'referenceBitmap', 'referenceImage', 'referencePicture', '参考画', '参考位图', '参考图像'), '参考画'),
    machines: machineList,
    originals: machineList.filter((m) => m.role === 'original'),
    backups: machineList.filter((m) => m.role === 'backup'),
    failedIds: [...failed],
    zones: { avoid: avoidArr, rescue: rescueArr },
    measurements,
    toleranceEpsilon: Number(raw.toleranceEpsilon ?? 1e-9),
    maxEnumeratedBackups: Number(raw.maxEnumeratedBackups ?? 20),
    raw
  };
}
