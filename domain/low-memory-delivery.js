import { screen as parseScreen } from './screen.js';
import { projectors as parseProjectors } from './projector.js';
import { footprint } from './footprint.js';
import { distribute } from './allocation.js';
import { drive, emission, linear } from './transfer.js';
import { wallPoint } from './transform.js';

export const BMP_HEADER_SIZE = 54;
export const BMP_BITS_PER_PIXEL = 24;

export class MemoryQuotaError extends Error {
  constructor(required, limit) {
    const widestRow = required - BMP_HEADER_SIZE;
    super(
      `低内存交付需要 ${required} 字节（BMP 头 ${BMP_HEADER_SIZE} + 最宽补齐扫描行 ${widestRow}），`
      + `当前额度为 ${limit} 字节；在任何接收端写入前拒绝`,
    );
    this.name = 'MemoryQuotaError';
    this.code = 'MEMORY_QUOTA';
    this.required = required;
    this.limit = limit;
  }
}

export class ShortWriteError extends Error {
  constructor(deviceId, meta, written, expected) {
    super(`设备 ${deviceId} 的 ${meta.kind} 写入短写：已接受 ${written}/${expected} 字节`);
    this.name = 'ShortWriteError';
    this.code = 'SHORT_WRITE';
    this.deviceId = deviceId;
    this.meta = meta;
    this.written = written;
    this.expected = expected;
  }
}

export class DeviceDeliveryError extends Error {
  constructor(deviceId, meta, message, options = {}) {
    super(`设备 ${deviceId} 交付失败（${meta?.kind ?? 'write'}）：${message}`);
    this.name = 'DeviceDeliveryError';
    this.code = 'DEVICE_DELIVERY';
    this.deviceId = deviceId;
    this.meta = meta ?? null;
    this.cause = options.cause;
  }
}

/** 24 位 BMP 单行字节数：每像素 3 字节，行末按 4 字节对齐。 */
export function paddedRowBytes(width) {
  return Math.ceil((width * BMP_BITS_PER_PIXEL / 8) / 4) * 4;
}

/**
 * 低内存交付的最小声明额度。
 * 峰值工作集只需要一个复用的 54 字节 BMP 头和一个最宽补齐行。
 */
export function requiredDeliveryQuota(devices) {
  const parsed = devices?.[0]?.transform ? devices : parseProjectors(devices);
  const widestRow = Math.max(...parsed.map((device) => paddedRowBytes(device.width)));
  return BMP_HEADER_SIZE + widestRow;
}

/**
 * 仅统计交付管线显式持有的字节缓冲。已确认并释放的块不重复计费；
 * 等待确认的当前扫描行仍是同一个扫描行缓冲，不做额外拷贝。
 */
export class MemoryLedger {
  constructor(limit = Number.MAX_SAFE_INTEGER) {
    this.limit = limit;
    this.used = 0;
    this.peak = 0;
    this.unackedBytes = 0;
    this.peakUnacked = 0;
    this.reservations = [];
  }

  reserve(bytes, kind) {
    if (!Number.isInteger(bytes) || bytes < 0) throw new Error(`非法内存预留 ${bytes}`);
    if (this.used + bytes > this.limit) {
      throw new MemoryQuotaError(this.used + bytes, this.limit);
    }
    this.used += bytes;
    this.peak = Math.max(this.peak, this.used);
    this.reservations.push({ bytes, kind });
    return bytes;
  }

  release(bytes) {
    this.used = Math.max(0, this.used - bytes);
  }

  noteUnacked(bytes) {
    this.unackedBytes += bytes;
    this.peakUnacked = Math.max(this.peakUnacked, this.unackedBytes);
  }

  noteAcknowledged(bytes) {
    this.unackedBytes = Math.max(0, this.unackedBytes - bytes);
  }

  snapshot() {
    return {
      limit: this.limit,
      used: this.used,
      peak: this.peak,
      unackedBytes: this.unackedBytes,
      peakUnacked: this.peakUnacked,
      reservations: this.reservations.map((item) => ({ ...item })),
    };
  }
}

function goalLinearAt(input, width, x, y, channel) {
  const byte = input.rgb[(y * width + x) * 3 + channel];
  // target.js 使用 Float32Array.from(bytes, linear)，这里必须保持同一舍入。
  return Math.fround(linear(byte));
}

/**
 * 按普通 planGrid 的同一地址和分配规则，计算某幕格中指定设备的 RGB 码。
 * 不建立全幕派生像素，只在需要时从固定原输入重算。
 */
export function computeWallCellCodes(input, screen, devices, wx, wy, deviceIndex) {
  const hits = footprint(devices, wx + 0.5, wy + 0.5);
  const codes = [0, 0, 0];
  for (let channel = 0; channel < 3; channel += 1) {
    const target = goalLinearAt(input, screen.width, wx, wy, channel);
    const shares = distribute(hits, target);
    const hitIndex = hits.findIndex((hit) => hit.p.index === deviceIndex);
    codes[channel] = hitIndex < 0 ? 0 : drive(shares[hitIndex], hits[hitIndex].p);
  }
  return codes;
}

/**
 * 复刻 bakePanel 对单个设备像素的真实映射：
 * 设备像素中心 -> 仿射 -> floor 到幕格；幕外保持 BMP 初始黑码。
 */
export function computeDevicePixelCodes(input, screen, devices, device, dx, dy) {
  const point = wallPoint(device.transform, (dx + 0.5) / device.width, (dy + 0.5) / device.height);
  const wx = Math.floor(point[0]);
  const wy = Math.floor(point[1]);
  if (wx < 0 || wy < 0 || wx >= screen.width || wy >= screen.height) return [0, 0, 0];
  return computeWallCellCodes(input, screen, devices, wx, wy, device.index);
}

function fillBmpHeader(header, view, device) {
  const rowBytes = paddedRowBytes(device.width);
  const imageBytes = rowBytes * device.height;
  header[0] = 0x42; // 'B'
  header[1] = 0x4d; // 'M'
  view.setUint32(2, BMP_HEADER_SIZE + imageBytes, true);
  view.setUint32(10, BMP_HEADER_SIZE, true);
  view.setUint32(14, 40, true); // BITMAPINFOHEADER
  view.setInt32(18, device.width, true);
  view.setInt32(22, device.height, true); // 正数：自下而上
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, BMP_BITS_PER_PIXEL, true);
  view.setUint32(30, 0, true); // BI_RGB
  view.setUint32(34, imageBytes, true);
  // 分辨率、调色板和颜色计数保持复用缓冲中的零值。
  return rowBytes;
}

function fillBmpRow(row, rowBytes, input, screen, devices, device, bmpRow) {
  const deviceRow = device.height - 1 - bmpRow;
  for (let dx = 0; dx < device.width; dx += 1) {
    const [red, green, blue] = computeDevicePixelCodes(input, screen, devices, device, dx, deviceRow);
    const offset = dx * 3;
    // BMP 扫描行内顺序为 B、G、R；面板派生像素是普通校光使用的 RGB。
    row[offset] = blue;
    row[offset + 1] = green;
    row[offset + 2] = red;
  }
  // 显式补齐 4 字节对齐填充，复用时不能残留上一台设备的像素。
  row.fill(0, device.width * 3, rowBytes);
}

async function writeAcknowledgedChunk(receiver, chunk, meta, ledger) {
  if (!receiver || typeof receiver.write !== 'function') {
    throw new DeviceDeliveryError(meta.deviceId, meta, '接收端必须提供顺序追加 write(chunk, meta)');
  }
  ledger.noteUnacked(chunk.byteLength);
  let outcome;
  try {
    const returned = await receiver.write(chunk, meta);
    // 兼容直接返回确认 Promise，或返回 { ack } / { confirmation } 确认句柄的接收端。
    const confirmation = returned?.ack ?? returned?.confirmation;
    outcome = confirmation && typeof confirmation.then === 'function' ? await confirmation : returned;
  } catch (cause) {
    throw new DeviceDeliveryError(meta.deviceId, meta, '接收端拒绝写入', { cause });
  }

  const written = typeof outcome === 'number'
    ? outcome
    : typeof outcome?.written === 'number'
      ? outcome.written
      : typeof outcome?.bytes === 'number'
        ? outcome.bytes
        : chunk.byteLength;
  if (!Number.isFinite(written) || written < 0) {
    throw new DeviceDeliveryError(meta.deviceId, meta, `接收端返回无效写入长度 ${String(outcome)}`);
  }
  if (written !== chunk.byteLength) {
    throw new ShortWriteError(meta.deviceId, meta, written, chunk.byteLength);
  }
  ledger.noteAcknowledged(chunk.byteLength);
  return written;
}

function errorReport(error) {
  return {
    name: error?.name ?? 'Error',
    code: error?.code ?? 'DEVICE_DELIVERY',
    message: error?.message ?? String(error),
    deviceId: error?.deviceId ?? null,
    row: error?.meta?.row ?? null,
    phase: error?.meta?.kind ?? null,
    required: error?.required ?? null,
    limit: error?.limit ?? null,
  };
}

/** 交付单台设备；失败抛出，由批量入口转换成设备报告。 */
export async function deliverDeviceBmp({
  input, screen, devices, device, receiver, header, headerView, row, ledger,
}) {
  const deviceId = device.id;
  const rowBytes = paddedRowBytes(device.width);
  const headerMeta = {
    deviceId,
    deviceIndex: device.index,
    kind: 'header',
    chunkIndex: 0,
    chunkCount: device.height + 1,
    byteOffset: 0,
    byteLength: BMP_HEADER_SIZE,
  };
  fillBmpHeader(header, headerView, device);
  await writeAcknowledgedChunk(receiver, header, headerMeta, ledger);

  let acknowledgedBytes = BMP_HEADER_SIZE;
  for (let bmpRow = 0; bmpRow < device.height; bmpRow += 1) {
    fillBmpRow(row, rowBytes, input, screen, devices, device, bmpRow);
    const chunk = row.subarray(0, rowBytes);
    const meta = {
      deviceId,
      deviceIndex: device.index,
      kind: 'row',
      row: bmpRow,
      deviceRow: device.height - 1 - bmpRow,
      chunkIndex: bmpRow + 1,
      chunkCount: device.height + 1,
      byteOffset: BMP_HEADER_SIZE + bmpRow * rowBytes,
      byteLength: rowBytes,
    };
    await writeAcknowledgedChunk(receiver, chunk, meta, ledger);
    acknowledgedBytes += rowBytes;
  }

  return {
    id: deviceId,
    index: device.index,
    status: 'delivered',
    width: device.width,
    height: device.height,
    rowBytes,
    byteLength: BMP_HEADER_SIZE + rowBytes * device.height,
    chunkCount: device.height + 1,
    acknowledgedBytes,
  };
}

function normalizeReceiverSpecs(devices, receivers) {
  if (Array.isArray(receivers)) {
    return devices.map((device, index) => {
      const spec = receivers[index]
        ?? receivers.find((candidate) => candidate?.id === device.id || candidate?.deviceId === device.id);
      if (!spec) throw new Error(`缺少设备 ${device.id} 的顺序追加接收端`);
      return { id: device.id, receiver: spec.receiver ?? spec };
    });
  }
  if (receivers instanceof Map) {
    return devices.map((device) => ({ id: device.id, receiver: receivers.get(device.id) }));
  }
  if (receivers && typeof receivers === 'object') {
    return devices.map((device) => ({
      id: device.id,
      receiver: receivers[device.id] ?? receivers[device.index],
    }));
  }
  throw new Error('receivers 必须是按设备顺序的数组、以设备 ID 为键的对象或 Map');
}

/** 从已确认并组装的 24 位 BMP 字节中读取某设备像素（dx 为设备列，dy 为设备顶行序）。 */
export function readBmpPixel(bytes, device, dx, dy) {
  const view = new DataView(bytes.buffer, bytes.byteOffset ?? 0, bytes.byteLength);
  if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) throw new Error('实收数据不是 BMP');
  const width = view.getInt32(18, true);
  const height = view.getInt32(22, true);
  const bits = view.getUint16(28, true);
  if (width !== device.width || height !== device.height || bits !== 24) {
    throw new Error(`BMP 尺寸/位深与设备 ${device.id} 不符`);
  }
  const rowBytes = paddedRowBytes(width);
  const dataOffset = view.getUint32(10, true);
  const bmpRow = height > 0 ? height - 1 - dy : dy;
  const offset = dataOffset + bmpRow * rowBytes + dx * 3;
  return [bytes[offset + 2], bytes[offset + 1], bytes[offset]]; // 转回 RGB
}

export function createReceivedBmpReader(receivedByDevice, devices) {
  return (deviceIndex, dx, dy) => {
    const device = devices[deviceIndex] ?? devices.find((item) => item.index === deviceIndex);
    const bytes = receivedByDevice[device.id] ?? receivedByDevice[device.index];
    if (!bytes) throw new Error(`缺少设备 ${device.id} 已确认 BMP`);
    return readBmpPixel(bytes, device, dx, dy);
  };
}

export function createGeneratedPixelReader(input, screen, devices) {
  return (deviceIndex, dx, dy) => {
    const device = devices[deviceIndex] ?? devices.find((item) => item.index === deviceIndex);
    return computeDevicePixelCodes(input, screen, devices, device, dx, dy);
  };
}

/**
 * 按普通 simulate/residual 的真实取样地址重算汇总。
 * 外层是幕格中心 (x+0.5,y+0.5)；footprint 反解到设备归一化坐标后，
 * floor 出的 BMP 像素地址就是确认位图中的量化码地址。
 */
export function computeWallSummary(input, screen, devices, readPixel) {
  let missing = 0;
  let overlap = 0;
  let maxError = 0;
  let sumSquared = 0;
  let channelCount = 0;

  for (let y = 0; y < screen.height; y += 1) {
    for (let x = 0; x < screen.width; x += 1) {
      const hits = footprint(devices, x + 0.5, y + 0.5);
      if (hits.length === 0) missing += 1;
      else if (hits.length > 1) overlap += 1;

      const emitted = [0, 0, 0];
      for (const hit of hits) {
        const dx = Math.floor(hit.u * hit.p.width);
        const dy = Math.floor(hit.v * hit.p.height);
        const rgb = readPixel(hit.p.index, dx, dy);
        for (let channel = 0; channel < 3; channel += 1) {
          emitted[channel] += emission(rgb[channel], hit.p);
        }
      }

      const sourceOffset = (y * screen.width + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        // 与 simulate -> Float32Array 再进入 residual 的量化路径一致。
        const actual = Math.fround(emitted[channel]);
        const goal = Math.fround(linear(input.rgb[sourceOffset + channel]));
        const delta = Math.abs(actual - goal);
        if (delta > maxError) maxError = delta;
        sumSquared += delta * delta;
        channelCount += 1;
      }
    }
  }

  return {
    width: screen.width,
    height: screen.height,
    pixels: screen.width * screen.height,
    missing,
    overlap,
    max: maxError,
    rms: Math.sqrt(sumSquared / channelCount),
  };
}

/**
 * 低内存顺序交付入口。
 *
 * @param {object} input 固定原始校光输入；原 RGB 数组可随机读取且不计入派生额度。
 * @param {Array|Map|object} receivers 每台设备一个只追加接收端。
 * @param {object} [options]
 * @param {number} [options.quota] 显式字节额度；低于 requiredDeliveryQuota 时零写入拒绝。
 * @param {Function} [options.readPixel] 汇总使用的确认位图读取器；默认重算同字节码。
 * @param {boolean} [options.summary=true] 全部成功后是否重算摘要。
 */
export async function deliverLowMemory(input, receivers, options = {}) {
  const screen = parseScreen(input);
  const devices = parseProjectors(input.projectors);
  const required = requiredDeliveryQuota(devices);
  const requestedQuota = options.quota
    ?? options.memoryBytes
    ?? options.memoryLimit
    ?? options.limit
    ?? (typeof options.memory === 'number' ? options.memory : undefined);
  const quota = requestedQuota === undefined
    ? Number.MAX_SAFE_INTEGER
    : Number(requestedQuota);
  if (!Number.isFinite(quota) || quota < 0) {
    throw new Error(`内存额度须为非负有限字节数，收到 ${String(requestedQuota)}`);
  }

  if (quota < required) {
    throw new MemoryQuotaError(required, quota);
  }

  const ledger = new MemoryLedger(quota);
  const header = new Uint8Array(BMP_HEADER_SIZE);
  const headerView = new DataView(header.buffer);
  const widestRow = Math.max(...devices.map((device) => paddedRowBytes(device.width)));
  const row = new Uint8Array(widestRow);
  ledger.reserve(BMP_HEADER_SIZE, 'bmp-header');
  ledger.reserve(widestRow, 'widest-scanline');

  const specs = normalizeReceiverSpecs(devices, receivers);
  const results = [];
  try {
    for (const spec of specs) {
      const device = devices.find((item) => item.id === spec.id)
        ?? devices[results.length];
      try {
        const result = await deliverDeviceBmp({
          input, screen, devices, device,
          receiver: spec.receiver,
          header, headerView, row, ledger,
        });
        results.push(result);
      } catch (error) {
        results.push({
          id: device.id,
          index: device.index,
          status: 'failed',
          error: errorReport(error),
        });
        // 全部确认才算完成：一台设备失败后不再复用工作缓冲发送后续设备。
        break;
      }
    }

    const ok = results.length === specs.length
      && results.every((result) => result.status === 'delivered');
    let summary = null;
    if (ok && options.summary !== false) {
      const readPixel = options.readPixel
        ?? createGeneratedPixelReader(input, screen, devices);
      summary = computeWallSummary(input, screen, devices, readPixel);
    }

    return {
      ok,
      requiredQuota: required,
      quota,
      results,
      summary,
      memory: ledger.snapshot(),
      temporaryStorage: { used: false, cleanedUp: true },
    };
  } finally {
    // 复用缓冲随函数作用域释放；本实现不创建临储文件。
    ledger.release(BMP_HEADER_SIZE);
    ledger.release(widestRow);
  }
}
