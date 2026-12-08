// 生成一个自洽的合成工单示例：一台仍亮原机、一台故障原机、两台可启备机；
// 其中一台备机的旁测状态不可分辨，但所有相容开法都满足限差，因此可签收。
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeBmp } from '../domain/bitmap.js';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(process.argv[2] ?? join(here, '..', 'examples', 'rescue'));
await mkdir(outDir, { recursive: true });

const W = 16;
const H = 8;
const writeBmp = async (name, width, height, pixels) => {
  await writeFile(join(outDir, name), encodeBmp({ width, height, pixels }));
};

// 仍亮原机：左避扰区保留 20 码，右救援区让位给备机。
const originalPixels = new Uint8Array(W * H * 3);
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const i = (y * W + x) * 3;
    originalPixels[i] = x < 8 ? 20 : 0;
    originalPixels[i + 1] = 0;
    originalPixels[i + 2] = 0;
  }
}
await writeBmp('orig-a.bmp', W, H, originalPixels);

// 正常位图只用于左侧避扰区基线；右侧内容在本示例中不进入避扰区。
const normalPixels = new Uint8Array(W * H * 3);
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    normalPixels[(y * W + x) * 3] = x < 8 ? 20 : 0;
  }
}
await writeBmp('normal.bmp', W, H, normalPixels);

// 参考画：右救援区目标为 200 码（线性码域口径）。
const referencePixels = new Uint8Array(W * H * 3);
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    referencePixels[(y * W + x) * 3] = x >= 8 ? 200 : 0;
  }
}
await writeBmp('reference.bmp', W, H, referencePixels);

// 主备机分辨率 8x4，一个设备像素覆盖 2x2 幕点；仅右半救援区的 4x4 设备像素放行 R 通道。
const backupAPixels = new Uint8Array(8 * 4 * 3);
const permittedPixels = [];
for (let dy = 0; dy < 4; dy += 1) {
  for (let dx = 4; dx < 8; dx += 1) {
    permittedPixels.push({ x: dx, y: dy });
    const i = (dy * 8 + dx) * 3;
    backupAPixels[i] = 200;
  }
}
await writeBmp('bak-a.bmp', 8, 4, backupAPixels);

// 第二台备机已烧零图；零码开机仍有其 0.001 黑位。旁测没有任何读数能区分它的开关。
const backupBPixels = new Uint8Array(8 * 4 * 3);
await writeBmp('bak-b.bmp', 8, 4, backupBPixels);

const ticket = {
  version: 1,
  title: '合成示例：避扰与救援区逐通道限差',
  width: W,
  height: H,
  comparisonSpace: 'linear-255',
  normal: { path: 'normal.bmp' },
  reference: { path: 'reference.bmp' },
  failedMachines: ['ORIG-F'],
  originalMachines: [
    {
      id: 'ORIG-A',
      name: '仍亮原机',
      state: 'on',
      bmp: 'orig-a.bmp',
      width: W,
      height: H,
      transform: [W, 0, 0, H, 0, 0],
      black: 0,
      range: 1,
      gamma: 1
    },
    {
      id: 'ORIG-F',
      name: '故障原机',
      state: 'off',
      transform: [W, 0, 0, H, 0, 0],
      black: 0.02,
      range: 0.8,
      gamma: 2.2
    }
  ],
  backupMachines: [
    {
      id: 'BAK-A',
      name: '主救援备机',
      bmp: 'bak-a.bmp',
      width: 8,
      height: 4,
      transform: [W, 0, 0, H, 0, 0],
      black: 0.002,
      range: 1,
      gamma: 1,
      permissions: {
        channels: [0],
        codes: [0, 40, 80, 120, 160, 200, 255],
        devicePixels: permittedPixels
      }
    },
    {
      id: 'BAK-B',
      name: '未被旁测分辨的备机',
      bmp: 'bak-b.bmp',
      width: 8,
      height: 4,
      transform: [W, 0, 0, H, 0, 0],
      black: 0.001,
      range: 1,
      gamma: 1
    }
  ],
  zones: {
    avoid: [
      {
        id: 'AVOID-LEFT',
        name: '左侧避扰区',
        region: [0, 0, 8, H],
        channels: [0, 1, 2],
        tolerance: [2, 2, 2],
        target: 'normal'
      }
    ],
    rescue: [
      {
        id: 'RESCUE-RIGHT',
        name: '右侧救援区',
        region: [8, 0, 8, H],
        channels: [0, 1, 2],
        tolerance: [2, 2, 2],
        target: 'reference'
      }
    ]
  },
  measurementPrecision: 3,
  measurements: [
    {
      id: 'SIDE-AVOID-1',
      point: [2, 2],
      channel: 0,
      low: 19,
      high: 22
    },
    {
      id: 'SIDE-RESCUE-1',
      point: [10, 2],
      channel: 0,
      low: 199,
      high: 202
    }
  ]
};

await writeFile(join(outDir, 'ticket.json'), JSON.stringify(ticket, null, 2) + '\n');
console.log(`示例工单与 BMP 已生成：${outDir}`);
