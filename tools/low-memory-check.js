import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { proofInput, PROOF_EXPECTED_LIGHT, PROOF_POINT, PROOF_REQUIRED_QUOTA } from '../domain/proof.js';
import { calibrate } from '../domain/engine.js';
import { inspect } from '../domain/inspect.js';
import { encodeBmp } from '../domain/bitmap.js';
import { devicePoint, wallPoint } from '../domain/transform.js';
import {
  MemoryQuotaError,
  computeWallSummary,
  createReceivedBmpReader,
  deliverLowMemory,
} from '../domain/low-memory-delivery.js';

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

class SpyReceiver {
  constructor(id) {
    this.id = id;
    this.writeMetas = [];
    this.chunks = [];
  }

  write(chunk, meta) {
    this.writeMetas.push(meta);
    this.chunks.push(Buffer.from(chunk));
    return chunk.byteLength;
  }

  received() {
    return Buffer.concat(this.chunks);
  }

  get writeCount() {
    return this.writeMetas.length;
  }
}

/**
 * 可控的只追加接收端：复制每次写入的原字节；可延迟指定扫描行确认，
 * 也可在指定扫描行模拟短写或拒绝。
 */
class ScriptedReceiver extends SpyReceiver {
  constructor(id, behavior = {}) {
    super(id);
    this.delayRow = behavior.delayRow ?? null;
    this.shortRow = behavior.shortRow ?? null;
    this.rejectRow = behavior.rejectRow ?? null;
    this.pending = [];
  }

  write(chunk, meta) {
    this.writeMetas.push({ ...meta });

    if (meta.kind === 'row' && meta.row === this.rejectRow) {
      throw new Error(`${this.id} 接收端拒绝第 ${meta.row + 1} 个扫描行写入`);
    }

    const copied = Buffer.from(chunk);
    if (meta.kind === 'row' && meta.row === this.shortRow) {
      const written = Math.max(0, chunk.byteLength - 1);
      this.chunks.push(copied.subarray(0, written));
      return written;
    }

    this.chunks.push(copied);

    if (meta.kind === 'row' && meta.row === this.delayRow) {
      let resolveAck;
      const ack = new Promise((resolve) => {
        resolveAck = resolve;
      });
      const pending = {
        meta: { ...meta },
        sourceChunk: chunk,
        copiedChunk: copied,
        ack,
        resolveAck,
      };
      this.pending.push(pending);
      return ack.then(() => chunk.byteLength);
    }

    return chunk.byteLength;
  }

  async waitForPending(predicate, timeoutMs = 1000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const pending = this.pending.find((item) => predicate(item.meta));
      if (pending) return pending;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error(`等待 ${this.id} 的延迟确认写入超时`);
  }

  acknowledge(pending) {
    pending.resolveAck();
  }
}

function receiverSpecs(projectors, receivers) {
  return projectors.map((projector, index) => ({
    id: projector.id,
    receiver: receivers[index],
  }));
}

class AppendFileReceiver {
  constructor(path) {
    this.path = path;
  }

  async write(chunk) {
    await appendFile(this.path, chunk);
    return chunk.byteLength;
  }
}

function assertSameSummary(actual, expected) {
  assert.equal(actual.missing, expected.missing, '未覆盖数不一致');
  assert.equal(actual.overlap, expected.overlap, '搭接数不一致');
  assert.equal(actual.max, expected.max, '线性光最大误差不一致');
  assert.equal(actual.rms, expected.rms, '线性光 RMS 不一致');
}

function assertReceivedBmps(receivers, expectedBmps) {
  receivers.forEach((receiver, index) => {
    const actual = receiver.received();
    const expected = expectedBmps[index];
    assert.equal(actual.length, expected.length, `${receiver.id} BMP 长度不一致`);
    assert.ok(actual.equals(expected), `${receiver.id} 实收 BMP 未逐字节等同普通校光`);
  });
}

export async function runLowMemoryChecks() {
  const input = proofInput();
  const ordinary = calibrate(input);
  const expectedBmps = ordinary.panels.map((panel) => Buffer.from(encodeBmp(panel)));
  const projectorIds = input.projectors.map((projector) => projector.id);

  // 1. 指定幕格的真实取样地址、确认位图量化码和叠光。
  const probe = inspect(ordinary, PROOF_POINT.x, PROOF_POINT.y);
  const lightA = probe.lights.find((item) => item.id === '甲');
  const lightB = probe.lights.find((item) => item.id === '乙');
  assert.deepEqual(lightA.signal, [0, 0, 0], '幕格 (26,36) 甲 RGB 应为 0');
  assert.deepEqual(lightB.signal, [210, 210, 210], '幕格 (26,36) 乙 RGB 应为 210');

  // 真实取样地址来自幕格中心的反解；甲选中的设备像素前向烘焙到相邻第 35 幕行，
  // 说明同一幕点的贡献确实跨越了仿射足迹行，不能按当前幕格直接取派生网格。
  const expectedAddresses = { 甲: [23, 18, 26, 35], 乙: [9, 25, 26, 36] };
  for (const projector of ordinary.projectors) {
    const [u, v] = devicePoint(
      projector.transform,
      PROOF_POINT.x + 0.5,
      PROOF_POINT.y + 0.5,
    );
    const dx = Math.floor(u * projector.width);
    const dy = Math.floor(v * projector.height);
    const [sourceX, sourceY] = wallPoint(
      projector.transform,
      (dx + 0.5) / projector.width,
      (dy + 0.5) / projector.height,
    ).map(Math.floor);
    assert.deepEqual(
      [dx, dy, sourceX, sourceY],
      expectedAddresses[projector.id],
      `${projector.id} 的真实取样/烘焙地址不符`,
    );
  }

  assert.ok(Math.abs(probe.linear[0] - PROOF_EXPECTED_LIGHT) < 1e-12, '叠光应约为 0.38880');
  assert.equal(probe.linear[0].toFixed(5), '0.38880');
  assert.equal(PROOF_REQUIRED_QUOTA, 54 + 124);
  console.log('OK proof-point: 甲 RGB=0, 乙 RGB=210, 叠光=', probe.linear[0].toFixed(12));

  // 2. 177 字节低于 178 字节最低额度：任何接收端写入前拒绝，并报告所需额度。
  {
    const receivers = [new SpyReceiver('甲'), new SpyReceiver('乙')];
    await assert.rejects(
      deliverLowMemory(input, receiverSpecs(input.projectors, receivers), { quota: 177 }),
      (error) => {
        assert.ok(error instanceof MemoryQuotaError);
        assert.equal(error.required, 178);
        assert.equal(error.limit, 177);
        return true;
      },
    );
    for (const receiver of receivers) {
      assert.equal(receiver.writeCount, 0, `${receiver.id} 在额度不足时发生了写入`);
      assert.equal(receiver.chunks.length, 0);
    }
    console.log('OK quota-177: 零写入，报告 required=178');
  }

  // 3. 178 字节恰好等于 BMP 头 + 最宽补齐行：交付字节和摘要均与普通校光一致。
  {
    const receivers = [new ScriptedReceiver('甲'), new ScriptedReceiver('乙')];
    const result = await deliverLowMemory(input, receiverSpecs(input.projectors, receivers), { quota: 178 });
    assert.equal(result.ok, true);
    assert.equal(result.requiredQuota, 178);
    assert.equal(result.memory.peak, 178);
    assert.ok(result.memory.peak <= 178);
    assert.deepEqual(result.results.map((item) => item.chunkCount), [25, 32]);
    assertReceivedBmps(receivers, expectedBmps);

    const receivedByDevice = Object.fromEntries(
      projectorIds.map((id, index) => [id, receivers[index].received()]),
    );
    const summaryFromConfirmedBmp = computeWallSummary(
      input,
      ordinary.screen,
      ordinary.projectors,
      createReceivedBmpReader(receivedByDevice, ordinary.projectors),
    );
    assertSameSummary(result.summary, ordinary.error);
    assertSameSummary(summaryFromConfirmedBmp, ordinary.error);

    // (26,36) 的反解地址分别落在两台设备的第 5 个 BMP 扫描行（零起 row=5）。
    const aOffset = 54 + 5 * 124 + 23 * 3;
    const bOffset = 54 + 5 * 108 + 9 * 3;
    assert.deepEqual([...expectedBmps[0].subarray(aOffset, aOffset + 3)], [0, 0, 0]);
    assert.deepEqual([...expectedBmps[1].subarray(bOffset, bOffset + 3)], [210, 210, 210]);
    assert.equal(result.summary.missing, 575);
    assert.equal(result.summary.overlap, 1000);
    console.log('OK quota-178: 3030/3402 BMP 逐字节一致；missing=575 overlap=1000');
    console.log(`   max=${result.summary.max.toFixed(12)} rms=${result.summary.rms.toFixed(12)}`);
  }

  // 4. 充裕额度下结果不变；管线仍只使用头和最宽行两个复用缓冲。
  {
    const receivers = [new ScriptedReceiver('甲'), new ScriptedReceiver('乙')];
    const result = await deliverLowMemory(input, receiverSpecs(input.projectors, receivers), { quota: 1024 * 1024 });
    assert.equal(result.ok, true);
    assert.equal(result.memory.peak, 178);
    assertReceivedBmps(receivers, expectedBmps);
    assertSameSummary(result.summary, ordinary.error);
    console.log('OK generous-quota: 交件与摘要仍与普通结果一致');
  }

  // 5. 178 额度下延迟确认乙的第 5 个扫描行（非首行，正是幕点 B 像素所在行）。
  {
    const receivers = [new ScriptedReceiver('甲'), new ScriptedReceiver('乙', { delayRow: 5 })];
    const delivery = deliverLowMemory(input, receiverSpecs(input.projectors, receivers), { quota: 178 });
    let settled = false;
    delivery.then(() => { settled = true; }, () => { settled = true; });

    const pending = await receivers[1].waitForPending((meta) => meta.kind === 'row' && meta.row === 5);
    await tick(25);
    assert.equal(settled, false, '延迟确认尚未完成时不得宣告交付完成');
    assert.equal(receivers[0].writeCount, 25, '甲应已顺序完成全部写入和确认');
    assert.equal(receivers[1].writeCount, 7, '乙应已写头和第 0..5 行并停在第 5 行确认前');

    const rowOffset = 54 + 5 * 108;
    assert.ok(
      pending.copiedChunk.equals(expectedBmps[1].subarray(rowOffset, rowOffset + 108)),
      '待确认数据必须就是对应原字节',
    );
    assert.ok(
      Buffer.from(pending.sourceChunk).equals(expectedBmps[1].subarray(rowOffset, rowOffset + 108)),
      '未确认期间源扫描行必须保持原样',
    );

    receivers[1].acknowledge(pending);
    const result = await delivery;
    assert.equal(result.ok, true, '延迟确认后应成功完成');
    assert.equal(settled, true);
    assertReceivedBmps(receivers, expectedBmps);
    assertSameSummary(result.summary, ordinary.error);
    assert.equal(result.memory.peakUnacked, 124);
    console.log('OK delayed-ack: 乙非首行确认前未完成，确认后 BMP 与摘要最终一致');
  }

  // 6. 乙非首行短写：整批报告乙失败，甲的已确认交件保留。
  {
    const receivers = [new ScriptedReceiver('甲'), new ScriptedReceiver('乙', { shortRow: 5 })];
    const result = await deliverLowMemory(input, receiverSpecs(input.projectors, receivers), { quota: 178 });
    assert.equal(result.ok, false);
    assert.equal(result.results.length, 2);
    assert.equal(result.results[0].status, 'delivered');
    assert.ok(receivers[0].received().equals(expectedBmps[0]));

    const failed = result.results[1];
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error.deviceId, '乙');
    assert.equal(failed.error.code, 'SHORT_WRITE');
    assert.equal(failed.error.phase, 'row');
    assert.equal(failed.error.row, 5);
    assert.equal(receivers[1].writeCount, 7);
    assert.equal(receivers[1].received().length, 54 + 5 * 108 + 107);
    assert.equal(result.summary, null);
    console.log('OK short-write: 已报告设备乙失败（row=5, 107/108），甲交付保留');
  }

  // 7. 接收端拒绝非首行写入同样报告失败设备。
  {
    const receivers = [new ScriptedReceiver('甲'), new ScriptedReceiver('乙', { rejectRow: 5 })];
    const result = await deliverLowMemory(input, receiverSpecs(input.projectors, receivers), { quota: 178 });
    assert.equal(result.ok, false);
    const failed = result.results[1];
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error.deviceId, '乙');
    assert.equal(failed.error.code, 'DEVICE_DELIVERY');
    assert.equal(failed.error.phase, 'row');
    assert.equal(failed.error.row, 5);
    assert.match(failed.error.message, /拒绝/);
    console.log('OK receiver-reject: 已报告设备乙拒绝写入');
  }

  // 8. 真实可定位文件接收端：顺序追加落盘并逐字节核对；临时目录无论成败均清理。
  {
    const tempDir = await mkdtemp(join(tmpdir(), 'panorama-low-memory-'));
    try {
      const receivers = input.projectors.map((projector) => ({
        id: projector.id,
        receiver: new AppendFileReceiver(join(tempDir, `${projector.id}.bmp`)),
      }));
      const result = await deliverLowMemory(input, receivers, { quota: 178 });
      assert.equal(result.ok, true);
      for (let index = 0; index < input.projectors.length; index += 1) {
        const path = join(tempDir, `${input.projectors[index].id}.bmp`);
        const actual = await readFile(path);
        assert.ok(actual.equals(expectedBmps[index]));
      }
      assertSameSummary(result.summary, ordinary.error);
      console.log('OK file-receiver: 顺序追加文件与普通 BMP 一致');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
    await assert.rejects(readFile(join(tempDir, '甲.bmp')), /ENOENT/);
    console.log('OK temp-cleanup: 可定位临储目录已清理');
  }

  console.log('\n全部低内存交付验收通过');
}

const invokedEntry = process.argv[1] ? resolve(process.argv[1]) : null;
if (invokedEntry === fileURLToPath(import.meta.url)) {
  runLowMemoryChecks().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
