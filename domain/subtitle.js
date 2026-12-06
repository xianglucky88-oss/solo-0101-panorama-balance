import {encodeBmp} from './bitmap.js';

// 双眼镜字幕烧录领域规则。
//
// 素材（subtitle job）按“读数头 / 幕点 / 线性 RGB / 型号 / 设备格通道”组织：
//   job.tolerance                 闪图读数与字幕目标的默认容差
//   job.flashes[].id              闪图序列（读数向量按闪图顺序给出）
//   job.models[].references       两型号各闪图的参考线性读数
//   job.heads[].readings         两读数头各闪图的实读线性读数（可能贴错标签）
//   job.points[].id               幕点（如 L 左点 / R 右点）
//   job.base[model][point][ch]    按型号区分的零码底光
//   job.targets[head][point][ch]  按头、幕点、线性 RGB 给出的字幕目标（数字或 {value,tol}）
//   job.exactUnlisted             未在 targets 列出的头/点/通道是否按零且无容差处理（默认 true）
//   job.machines[]                逐机 BMP 的机器（格）
//   job.channels[]                候选设备格通道；每格通道只烧一码，codes 为该通道可选码
//   code.increments[model][point][ch] 该码在某型号下对多点多通道的逐码增量（稀疏，未列即 0）
//
// 流水线：identifyHeads（唯一一一对应：1 解已辨认 / 2 解待辨认 / 0 解校验不符）
//        -> solveBurn（两头共用一套达标码，无解停交）
//        -> subtitleDeliveries（逐机 BMP）
//        -> readbackReport（回读实烧码，按认出的型号复算未裁光量并逐头逐点逐通道报超差）

export const CHANNELS = ['R', 'G', 'B'];
export const CHANNEL_LABEL = {R: '红', G: '绿', B: '蓝'};
export const STATUS = {
  IDENTIFIED: 'identified',
  AMBIGUOUS: 'ambiguous',
  MISMATCH: 'mismatch',
  NO_SOLUTION: 'no-solution',
  SOLVED: 'solved'
};
export const VERDICT = {
  IDENTIFIED: '已辨认',
  AMBIGUOUS: '待辨认',
  MISMATCH: '校验不符',
  NO_SOLUTION: '烧录无解',
  SOLVED: '达标可交付',
  OVER: '存在超差',
  OK: '回读合格'
};

const EPS = 1e-9;
const CELL_PX = 16; // 逐机 BMP 中每个格通道码块的边长

export function within(actual, target, tolerance) {
  return Number.isFinite(actual) && Number.isFinite(target) &&
    Math.abs(actual - target) <= (Number.isFinite(tolerance) ? tolerance : 0) + EPS;
}

// 把校样中的二进分数（1/2、1/4、1/8、1/16 等）显示成分数，其余保留四位小数。
export function formatNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 1e12) / 1e12;
  if (Number.isInteger(rounded)) return String(rounded);
  for (let denominator = 1; denominator <= 64; denominator += 1) {
    const numerator = Math.round(rounded * denominator);
    if (Math.abs(numerator / denominator - rounded) < 1e-9) {
      return `${numerator}/${denominator}`;
    }
  }
  return rounded.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function arrangements(items, length) {
  if (length === 0) return [[]];
  const result = [];
  items.forEach((item, index) => {
    const rest = items.slice(0, index).concat(items.slice(index + 1));
    for (const tail of arrangements(rest, length - 1)) result.push([item, ...tail]);
  });
  return result;
}

function channelValue(table, flashId, channel) {
  const cell = table?.[flashId];
  if (cell === undefined || cell === null) return undefined;
  return typeof cell === 'number' ? cell : cell[channel];
}

// 单个读数头与单个型号在全部闪图、全部已列参考通道上的容差校验证据。
export function pairEvidence(job, head, model) {
  const defaultTol = job.tolerance ?? 0;
  const checks = [];
  let compatible = true;
  let worst = 0;
  for (const flash of job.flashes ?? []) {
    const tolerance = flash.tolerance ?? defaultTol;
    for (const channel of CHANNELS) {
      const reference = channelValue(model.references, flash.id, channel);
      if (reference === undefined) continue; // 该型号此闪图未给该通道参考
      const reading = channelValue(head.readings, flash.id, channel);
      if (reading === undefined) {
        compatible = false;
        checks.push({flashId: flash.id, flashLabel: flash.label ?? flash.id, channel,
          channelLabel: CHANNEL_LABEL[channel], reference, reading: null, tolerance,
          diff: null, ok: false, reason: '缺读数'});
        continue;
      }
      const diff = Math.abs(reading - reference);
      worst = Math.max(worst, diff);
      const ok = within(reading, reference, tolerance);
      if (!ok) compatible = false;
      checks.push({flashId: flash.id, flashLabel: flash.label ?? flash.id, channel,
        channelLabel: CHANNEL_LABEL[channel], reference, reading, tolerance, diff, ok});
    }
  }
  return {headId: head.id, modelId: model.id, compatible, worst, checks};
}

// 按各闪图、容差及两型号参考读数，确定读数头与型号的唯一一一对应。
// 1 个合法双射 -> identified；2 个及以上 -> ambiguous（待辨认）；0 个 -> mismatch（校验不符）。
export function identifyHeads(job) {
  const heads = job.heads ?? [];
  const models = job.models ?? [];
  if (heads.length === 0 || models.length === 0) {
    throw new Error('字幕素材须包含读数头与型号参考');
  }
  const matrix = heads.map((head) => ({
    headId: head.id,
    headLabel: head.label ?? head.id,
    sticker: head.sticker ?? null,
    models: models.map((model) => pairEvidence(job, head, model))
  }));
  const evidence = new Map();
  for (const row of matrix) for (const cell of row.models) {
    evidence.set(`${cell.headId}\u0000${cell.modelId}`, cell);
  }
  const modelIds = models.map((model) => model.id);
  const permutations = arrangements(modelIds, heads.length).map((perm) => {
    const mapping = {};
    const pairs = [];
    let valid = true;
    heads.forEach((head, index) => {
      const modelId = perm[index];
      mapping[head.id] = modelId;
      const evidenceCell = evidence.get(`${head.id}\u0000${modelId}`);
      pairs.push(evidenceCell);
      if (!evidenceCell?.compatible) valid = false;
    });
    return {mapping, pairs, valid};
  });
  const valid = permutations.filter((perm) => perm.valid);
  if (valid.length === 1) {
    return {status: STATUS.IDENTIFIED, verdict: VERDICT.IDENTIFIED,
      mapping: valid[0].mapping, permutations: valid, matrix};
  }
  if (valid.length > 1) {
    return {status: STATUS.AMBIGUOUS, verdict: VERDICT.AMBIGUOUS,
      mapping: null, permutations: valid, matrix};
  }
  return {status: STATUS.MISMATCH, verdict: VERDICT.MISMATCH,
    mapping: null, permutations: [], matrix};
}

// 展开全部目标约束：显式目标用自带或默认容差；未列通道按“零且无容差”补精确零约束。
export function buildConstraints(job) {
  const defaultTol = job.tolerance ?? 0;
  const targets = job.targets ?? {};
  const constraints = [];
  for (const head of job.heads ?? []) {
    for (const point of job.points ?? []) {
      const cell = targets[head.id]?.[point.id];
      for (const channel of CHANNELS) {
        const declared = cell?.[channel];
        if (declared !== undefined) {
          if (typeof declared === 'object' && declared !== null) {
            constraints.push({headId: head.id, pointId: point.id, channel,
              value: declared.value ?? 0, tolerance: declared.tol ?? declared.tolerance ?? defaultTol});
          } else {
            constraints.push({headId: head.id, pointId: point.id, channel,
              value: declared, tolerance: defaultTol});
          }
        } else if (job.exactUnlisted !== false) {
          constraints.push({headId: head.id, pointId: point.id, channel,
            value: 0, tolerance: 0});
        }
      }
    }
  }
  return constraints;
}

function resolveCode(channel, codeId) {
  const codes = channel.codes ?? [];
  let code = codes.find((item) => item.id === codeId);
  if (!code && (codeId === undefined || codeId === null)) {
    code = codes.find((item) => item.code === 0 || item.zero === true)
      ?? {id: 'zero', code: 0, label: '零码', increments: {}};
  }
  if (!code) throw new Error(`格通道 ${channel.label ?? channel.id} 缺少烧码 ${String(codeId)}`);
  return code;
}

// 按认出的型号复算一套共用烧码下的未裁线性光量（底光 + 各码逐码增量，线性相加，不做裁切）。
export function computeLight(job, mapping, assignment) {
  const light = {};
  for (const head of job.heads ?? []) {
    const modelId = mapping[head.id];
    light[head.id] = {};
    for (const point of job.points ?? []) {
      light[head.id][point.id] = {R: 0, G: 0, B: 0};
      for (const channel of CHANNELS) {
        light[head.id][point.id][channel] += job.base?.[modelId]?.[point.id]?.[channel] ?? 0;
      }
    }
  }
  for (const channel of job.channels ?? []) {
    const code = resolveCode(channel, assignment?.[channel.id]);
    for (const head of job.heads ?? []) {
      const modelId = mapping[head.id];
      const table = code.increments?.[modelId];
      if (!table) continue;
      for (const point of job.points ?? []) {
        for (const channelName of CHANNELS) {
          const delta = table[point.id]?.[channelName];
          if (delta !== undefined) light[head.id][point.id][channelName] += delta;
        }
      }
    }
  }
  return light;
}

// 逐头逐点逐通道核对目标容差，返回完整检查表与超差项。
export function evaluateConstraints(job, mapping, assignment) {
  const constraints = buildConstraints(job);
  const light = computeLight(job, mapping, assignment);
  const checks = constraints.map((constraint) => {
    const actual = light[constraint.headId]?.[constraint.pointId]?.[constraint.channel] ?? 0;
    const delta = actual - constraint.value;
    const ok = within(actual, constraint.value, constraint.tolerance);
    return {...constraint, actual, signedDiff: delta, diff: Math.abs(delta), ok};
  });
  return {light, checks, violations: checks.filter((check) => !check.ok)};
}

// 枚举每格通道“选一码”的全部共用码集（笛卡尔积）。
export function enumerateAssignments(job) {
  let assignments = [{}];
  for (const channel of job.channels ?? []) {
    const codeIds = (channel.codes ?? []).map((code) => code.id);
    if (codeIds.length === 0) {
      throw new Error(`格通道 ${channel.label ?? channel.id} 未提供可选码`);
    }
    const next = [];
    for (const base of assignments) {
      for (const codeId of codeIds) next.push({...base, [channel.id]: codeId});
    }
    assignments = next;
  }
  return assignments;
}

// 烧录规划：辨认不唯一时停在辨认阶段；辨认唯一后枚举共用码集，求全部达标解。
export function solveBurn(job, identification = identifyHeads(job)) {
  if (identification.status !== STATUS.IDENTIFIED) {
    return {stage: 'identify', status: identification.status, verdict: identification.verdict,
      deliver: false, identification};
  }
  const mapping = identification.mapping;
  const tried = enumerateAssignments(job).map((assignment) => {
    const evaluation = evaluateConstraints(job, mapping, assignment);
    return {assignment, feasible: evaluation.violations.length === 0, ...evaluation};
  });
  const solutions = tried.filter((candidate) => candidate.feasible);
  if (solutions.length === 0) {
    return {stage: 'burn', status: STATUS.NO_SOLUTION, verdict: VERDICT.NO_SOLUTION,
      deliver: false, identification, mapping, triedCount: tried.length, tried};
  }
  return {stage: 'deliver', status: STATUS.SOLVED, verdict: VERDICT.SOLVED,
    deliver: true, identification, mapping, triedCount: tried.length, tried,
    solutions, solution: solutions[0], unique: solutions.length === 1};
}

// 完整流水线别名：输入素材，输出辨认 + 烧录结论。
export function runSubtitlePipeline(job) {
  return solveBurn(job);
}
export const burnSubtitles = runSubtitlePipeline;
export const identify = identifyHeads;
export const planBurn = solveBurn;

// 回读现场实烧码：按校验认出的型号复算未裁光量，逐头逐点逐通道报超差。
export function readbackReport(job, mapping, burnedAssignment) {
  const evaluation = evaluateConstraints(job, mapping, burnedAssignment);
  return {kind: 'readback', unclipped: true, burned: {...burnedAssignment},
    status: evaluation.violations.length > 0 ? 'over-tolerance' : 'in-tolerance',
    verdict: evaluation.violations.length > 0 ? VERDICT.OVER : VERDICT.OK,
    ...evaluation};
}
export const reportReadback = readbackReport;

// 把某台机器（格）的烧码渲染成码块栅格：每个格通道一个灰度块，电平取码的 drive。
export function burnPanel(job, machineId, assignment) {
  const machine = (job.machines ?? []).find((item) => item.id === machineId);
  const channels = (job.channels ?? []).filter((channel) => channel.machine === machineId);
  const width = Math.max(1, channels.length) * CELL_PX;
  const height = CELL_PX;
  const pixels = new Uint8Array(width * height * 3);
  channels.forEach((channel, index) => {
    const code = resolveCode(channel, assignment?.[channel.id]);
    const drive = code.drive ?? (Number(code.code) === 0 ? 0 : 255);
    const byte = Math.max(0, Math.min(255, Math.round(drive)));
    for (let y = 0; y < CELL_PX; y += 1) {
      for (let x = 0; x < CELL_PX; x += 1) {
        const dst = (y * width + index * CELL_PX + x) * 3;
        pixels[dst] = byte;
        pixels[dst + 1] = byte;
        pixels[dst + 2] = byte;
      }
    }
  });
  return {id: machineId, label: machine?.label ?? machineId, width, height, pixels,
    channelIds: channels.map((channel) => channel.id)};
}

// 为一套达标码生成逐机 BMP（复用普通校光的 24 位 BMP 编码）。
export function subtitleDeliveries(job, result) {
  const assignment = result.solution.assignment;
  return (job.machines ?? []).map((machine) => {
    const panel = burnPanel(job, machine.id, assignment);
    return {machineId: machine.id, label: machine.label ?? machine.id, panel,
      fileName: `subtitle-${machine.id}.bmp`, bmp: encodeBmp(panel)};
  });
}

// 最小 24 位 BMP 解码器，用于把交付 BMP 回读成栅格。
export function decodeBmp(bytes) {
  const bmp = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (bmp[0] !== 66 || bmp[1] !== 77) throw new Error('回读失败：BMP 签名不是 BM');
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
  const dataOffset = view.getUint32(10, true);
  const width = view.getInt32(18, true);
  const heightSigned = view.getInt32(22, true);
  const bitsPerPixel = view.getUint16(28, true);
  if (bitsPerPixel !== 24) throw new Error('回读失败：仅支持 24 位 BMP');
  const height = Math.abs(heightSigned);
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const topDown = heightSigned < 0;
  const pixels = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const sourceRow = topDown ? y : height - 1 - y;
    for (let x = 0; x < width; x += 1) {
      const source = dataOffset + sourceRow * rowSize + x * 3;
      const destination = (y * width + x) * 3;
      pixels[destination] = bmp[source + 2];
      pixels[destination + 1] = bmp[source + 1];
      pixels[destination + 2] = bmp[source];
    }
  }
  return {width, height, pixels};
}

// 从机器栅格的码块中心电平反解每通道实烧码。
export function assignmentFromPanel(job, panel, machineId) {
  const channels = (job.channels ?? []).filter((channel) => channel.machine === machineId);
  const assignment = {};
  channels.forEach((channel, index) => {
    const x = index * CELL_PX + Math.floor(CELL_PX / 2);
    const y = Math.floor(CELL_PX / 2);
    const gray = panel.pixels[(y * panel.width + x) * 3];
    let best = null;
    let bestDistance = Infinity;
    for (const code of channel.codes ?? []) {
      const drive = code.drive ?? (Number(code.code) === 0 ? 0 : 255);
      const distance = Math.abs(Math.round(drive) - gray);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = code;
      }
    }
    if (!best || bestDistance > 4) {
      throw new Error(`回读失败：格通道 ${channel.label ?? channel.id} 电平 ${gray} 无法对应候选码`);
    }
    assignment[channel.id] = best.id;
  });
  return assignment;
}

// 回读某台机器的交付 BMP，还原现场实烧码集（仅含该机器的格通道）。
export function readMachineBmp(bytes, job, machineId) {
  return assignmentFromPanel(job, decodeBmp(bytes), machineId);
}

export function channelLabel(channel) {
  return CHANNEL_LABEL[channel] ?? channel;
}
