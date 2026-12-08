import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeBmp } from '../domain/bitmap.js';
import { decodeBmp } from '../domain/rescue/bmp.js';
import { emissionForCode } from '../domain/rescue/normalize.js';
import { acceptRescue, analyzeRescue, planRescue } from '../domain/rescue/index.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function rgbImage(width, height, fn) {
  const rgb = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      rgb.push(...fn(x, y));
    }
  }
  return rgb;
}

function sharedTicket() {
  return {
    version: 1,
    width: 4,
    height: 2,
    comparisonSpace: 'linear-255',
    normal: { rgb: rgbImage(4, 2, (x) => [x < 2 ? 80 : 160, 0, 0]) },
    reference: { rgb: rgbImage(4, 2, (x) => [x < 2 ? 80 : 160, 0, 0]) },
    backups: [{
      id: 'B1', width: 2, height: 1, transform: [4, 0, 0, 2, 0, 0],
      black: 0, range: 1, gamma: 1,
      permissions: { channels: [0], codes: [0, 80, 160, 255], devicePixels: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }
    }],
    zones: {
      avoid: [{ id: 'A', region: [0, 0, 1, 1], channels: [0], tolerance: [0] }],
      rescue: [{ id: 'R', region: [0, 0, 4, 2], channels: [0], tolerance: [0] }]
    },
    measurements: []
  };
}

function conflictTicket() {
  return {
    version: 1,
    width: 2,
    height: 1,
    comparisonSpace: 'linear-255',
    normal: { rgb: rgbImage(2, 1, () => [100, 0, 0]) },
    reference: { rgb: rgbImage(2, 1, (x) => [x === 0 ? 0 : 255, 0, 0]) },
    backups: [{
      id: 'B1', width: 1, height: 1, transform: [2, 0, 0, 1, 0, 0],
      black: 0, range: 1, gamma: 1,
      permissions: { channels: [0], codes: [0, 255], devicePixels: [{ x: 0, y: 0 }] }
    }],
    zones: {
      avoid: [{ id: 'A', region: [0, 0, 1, 1], channels: [0], tolerance: [100] }],
      rescue: [{ id: 'R', region: [0, 0, 2, 1], channels: [0], tolerance: [0] }]
    },
    measurements: []
  };
}

function evidenceTicket({ rescueTolerance = [100], measurements, code = 100 } = {}) {
  return {
    version: 1,
    width: 2,
    height: 1,
    comparisonSpace: 'linear-255',
    normal: { rgb: rgbImage(2, 1, () => [0, 0, 0]) },
    reference: { rgb: rgbImage(2, 1, () => [100, 0, 0]) },
    backups: [{
      id: 'B1', width: 1, height: 1, transform: [2, 0, 0, 1, 0, 0],
      black: 0, range: 1, gamma: 1,
      panel: Uint8Array.from([code, 0, 0]),
      permissions: { channels: [0], codes: [0, 100, 255], devicePixels: [{ x: 0, y: 0 }] }
    }],
    zones: {
      avoid: [{ id: 'A', region: [0, 0, 1, 1], channels: [0], tolerance: [100] }],
      rescue: [{ id: 'R', region: [0, 0, 2, 1], channels: [0], tolerance: rescueTolerance }]
    },
    measurements
  };
}

export function runRescueChecks() {
  // BMP 往返。
  const source = { width: 2, height: 1, pixels: Uint8Array.from([255, 0, 0, 0, 255, 0]) };
  const decoded = decodeBmp(encodeBmp(source));
  assert.equal(decoded.width, 2);
  assert.deepEqual([...decoded.pixels], [...source.pixels]);

  // 多行且行尾有 4 字节对齐填充时，解码不得错位。
  const paddedSource = {
    width: 3,
    height: 2,
    pixels: Uint8Array.from([
      255, 0, 0, 0, 255, 0, 0, 0, 255,
      1, 2, 3, 4, 5, 6, 7, 8, 9
    ])
  };
  const paddedDecoded = decodeBmp(encodeBmp(paddedSource));
  assert.deepEqual([...paddedDecoded.pixels], [...paddedSource.pixels]);

  // 开机零码仍叠加黑位；关机贡献由开关状态直接置零，不调用该发射值。
  assert.ok(Math.abs(emissionForCode(0, { black: 0.043, range: 0.64, gamma: 2.1 }) - 0.043) < 1e-12);
  assert.equal(emissionForCode(255, { black: 0, range: 1, gamma: 1 }), 1);

  // 一个设备像素覆盖多个幕点时必须共用一个码；目标按设备格不同，求解器应选最少备机和零最大偏差。
  const plan = planRescue(sharedTicket());
  assert.equal(plan.status, 'feasible');
  assert.equal(plan.objective.activeBackupCount, 1);
  assert.equal(plan.objective.maxRescueDeviation, 0);
  assert.deepEqual(plan.activeBackupIds, ['B1']);
  assert.equal(plan.codes['B1|0|0|0'], 80);
  assert.equal(plan.codes['B1|1|0|0'], 160);
  const shared0 = plan.sharedPixels.find((g) => g.variableKey === 'B1|0|0|0');
  const shared1 = plan.sharedPixels.find((g) => g.variableKey === 'B1|1|0|0');
  assert.equal(shared0.wallPoints.length, 4);
  assert.equal(shared1.wallPoints.length, 4);
  assert.equal(plan.panels[0].pixels[0], 80);
  assert.equal(plan.panels[0].pixels[3], 160);

  // 两台备机都能独立完成时，最小开启数为 1；同目标值下按确定性掩码选择靠前设备。
  const twoBackupTicket = {
    version: 1, width: 2, height: 1, comparisonSpace: 'linear-255',
    normal: { rgb: rgbImage(2, 1, () => [0, 0, 0]) },
    reference: { rgb: rgbImage(2, 1, () => [100, 0, 0]) },
    backups: ['B1', 'B2'].map((id) => ({
      id, width: 1, height: 1, transform: [2, 0, 0, 1, 0, 0],
      black: 0, range: 1, gamma: 1,
      permissions: { channels: [0], codes: [0, 100, 255], devicePixels: [{ x: 0, y: 0 }] }
    })),
    zones: {
      avoid: [{ id: 'A', region: [0, 0, 1, 1], channels: [0], tolerance: [100] }],
      rescue: [{ id: 'R', region: [0, 0, 2, 1], channels: [0], tolerance: [0] }]
    },
    measurements: []
  };
  const twoPlan = planRescue(twoBackupTicket);
  assert.equal(twoPlan.status, 'feasible');
  assert.equal(twoPlan.objective.activeBackupCount, 1);
  assert.equal(twoPlan.objective.maxRescueDeviation, 0);
  assert.deepEqual(twoPlan.activeBackupIds, ['B1']);
  assert.equal(twoPlan.candidates.length, 2);

  // 同一共享码无法同时满足两个互相冲突的幕点约束；核心应指出这两个救援点。
  const noPlan = planRescue(conflictTicket());
  assert.equal(noPlan.status, 'no-plan');
  assert.equal(noPlan.retainOriginalState, true);
  const coreIds = noPlan.unsatCore.map((c) => c.id).sort();
  assert.deepEqual(coreIds, ['R@(0,0)#c0', 'R@(1,0)#c0'].sort());

  // 宽闭区间同时容纳开机(100)和关机(0)，且两种开法都不越限：不可分辨但签收。
  const ambiguousSign = acceptRescue(evidenceTicket({
    measurements: [{ id: 'M1', point: [0, 0], channel: 0, low: 0, high: 100 }]
  }));
  assert.equal(ambiguousSign.verdict, 'signed');
  assert.equal(ambiguousSign.compatibleCount, 2);
  const cls = ambiguousSign.classification[0];
  assert.equal(cls.status, 'indistinguishable');
  assert.ok(cls.onWitness.configurationId === 'CFG-1');
  assert.ok(cls.offWitness.configurationId === 'CFG-0');

  // 同一宽旁测下，收紧救援限差后关机开法越限：暂缓并留下配置、幕点、通道。
  const hold = acceptRescue(evidenceTicket({
    rescueTolerance: [0],
    measurements: [{ id: 'M1', point: [0, 0], channel: 0, low: 0, high: 100 }]
  }));
  assert.equal(hold.verdict, 'deferred');
  assert.ok(hold.holdItems.length >= 2);
  assert.ok(hold.holdItems.some((h) => h.configurationId === 'CFG-0' && h.point.x === 1 && h.channel === 0));
  assert.ok(hold.holdItems.every((h) => h.switchStates.B1 === 0));

  // 精确读数 + 统一精度量化：100.00 登记值的半精度区间仍包含模型值 100。
  const mustOn = acceptRescue(evidenceTicket({
    rescueTolerance: [0],
    measurements: [{ id: 'M1', point: [1, 0], channel: 0, value: 100, precision: 2 }]
  }));
  assert.equal(mustOn.verdict, 'signed');
  assert.equal(mustOn.classification[0].status, 'must-on');
  assert.equal(mustOn.compatibleConfigurations[0].configurationId, 'CFG-1');

  // 精确零读数只解释关机；宽松限差下关机合规，列为必关并给关法。
  const mustOff = acceptRescue(evidenceTicket({
    rescueTolerance: [100],
    measurements: [{ id: 'M1', point: [0, 0], channel: 0, value: 0 }]
  }));
  assert.equal(mustOff.verdict, 'signed');
  assert.equal(mustOff.classification[0].status, 'must-off');
  assert.equal(mustOff.classification[0].offWitness.configurationId, 'CFG-0');

  // 两条旁测分别支持开/关，合起来无解释；极小核心必须包含两条。
  const noExplanation = acceptRescue(evidenceTicket({
    measurements: [
      { id: 'M-ON', point: [0, 0], channel: 0, low: 99, high: 101 },
      { id: 'M-OFF', point: [1, 0], channel: 0, low: 0, high: 0 }
    ]
  }));
  assert.equal(noExplanation.verdict, 'rejected');
  assert.deepEqual(noExplanation.measurementCore.map((m) => m.id).sort(), ['M-OFF', 'M-ON']);
  assert.deepEqual(noExplanation.minimumMeasurementCore.map((m) => m.id).sort(), ['M-OFF', 'M-ON']);

  // 非法实交码必须拒验。
  const illegal = acceptRescue(evidenceTicket({
    measurements: [{ id: 'M1', point: [0, 0], channel: 0, low: 0, high: 100 }],
    code: 123
  }));
  // 123 不在许可域 [0,100,255]。
  assert.equal(illegal.verdict, 'rejected');
  assert.equal(illegal.deliveryAudit.errors[0].code, 'UNAUTHORIZED_CODE');

  // CLI 端到端：读 BMP 工单、写报告和计划 BMP。
  const dir = mkdtempSync(join(tmpdir(), 'rescue-check-'));
  try {
    writeFileSync(join(dir, 'normal.bmp'), encodeBmp({ width: 2, height: 1, pixels: Uint8Array.from([0, 0, 0, 0, 0, 0]) }));
    writeFileSync(join(dir, 'reference.bmp'), encodeBmp({ width: 2, height: 1, pixels: Uint8Array.from([100, 0, 0, 100, 0, 0]) }));
    writeFileSync(join(dir, 'backup.bmp'), encodeBmp({ width: 1, height: 1, pixels: Uint8Array.from([100, 0, 0]) }));
    const ticketPath = join(dir, 'ticket.json');
    writeFileSync(ticketPath, JSON.stringify({
      version: 1, width: 2, height: 1, comparisonSpace: 'linear-255',
      normal: { path: 'normal.bmp' }, reference: { path: 'reference.bmp' },
      backups: [{
        id: 'B1', bmp: 'backup.bmp', width: 1, height: 1, transform: [2, 0, 0, 1, 0, 0],
        black: 0, range: 1, gamma: 1,
        permissions: { channels: [0], codes: [0, 100, 255], devicePixels: [{ x: 0, y: 0 }] }
      }],
      zones: {
        avoid: [{ id: 'A', region: [0, 0, 1, 1], channels: [0], tolerance: [100] }],
        rescue: [{ id: 'R', region: [0, 0, 2, 1], channels: [0], tolerance: [100] }]
      },
      measurements: [{ id: 'M1', point: [0, 0], channel: 0, low: 0, high: 100 }]
    }));
    const outDir = join(dir, 'out');
    const cli = join(projectRoot, 'tools', 'rescue.js');
    const stdout = execFileSync(process.execPath, [cli, 'analyze', ticketPath, '--out', outDir], { encoding: 'utf8' });
    assert.match(stdout, /report\.md/);
    const report = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'));
    assert.equal(report.overall.verdict, 'signed');
    const markdown = readFileSync(join(outDir, 'report.md'), 'utf8');
    assert.match(markdown, /最终结论：签收/);
    assert.match(markdown, /不可分辨/);
    const plannedBmp = decodeBmp(readFileSync(join(outDir, 'plan-bmp', 'B1.bmp')));
    assert.equal(plannedBmp.width, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // 组合入口不抛错且给出完整结构。
  const analysis = analyzeRescue(evidenceTicket({
    measurements: [{ id: 'M1', point: [0, 0], channel: 0, low: 0, high: 100 }]
  }));
  assert.equal(analysis.schema, 'rescue-ticket-analysis/v1');
  assert.equal(analysis.acceptance.verdict, 'signed');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runRescueChecks();
  console.log('OK rescue');
}
