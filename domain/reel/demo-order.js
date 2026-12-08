import {demo} from '../demo.js';
import {screen} from '../screen.js';
import {target} from '../target.js';
import {projectors} from '../projector.js';
import {planGrid} from '../wall-grid.js';
import {bakePanel} from '../panel.js';

const clampByte = (v) => Math.max(0, Math.min(255, Math.round(v)));

// 以样例总幕图案为底生成走片帧：中搭接区变化明显（相机指标敏感），
// 单照点附近变化受控，配合提前/居中的刷新时刻与渡亮斜坡可守限。
function walkFrame(base, width, height, {phase = 0, amp = 26, grad = 18, hue = 0, freq = 9}) {
  const out = base.slice();
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const wave = Math.sin(x / freq + phase) * Math.cos(y / 7 + phase * 0.7);
      const wave2 = Math.sin((x + y) / 17 + phase * 1.3);
      const drift = (x / width - 0.5) * grad;
      for (let c = 0; c < 3; c += 1) {
        const channelBias = [0, 1.0, 0.55][c] * hue;
        const modulate = amp * (0.7 * wave + 0.3 * wave2) * (0.6 + 0.4 * (c + 1) / 3);
        out[i + c] = clampByte(base[i + c] + modulate + drift + channelBias * wave);
      }
    }
  }
  return out;
}

// 生成一份完整的双光机循环走片工单（原始 JSON 形态，交给 normalizeOrder）。
export function buildDemoOrder() {
  const asset = demo();
  const wall = screen(asset);
  const devices = projectors(asset.projectors); // 仅用于烘焙；工单里仍写原始六系数仿射
  const W = wall.width, H = wall.height;

  const wallFrames = {
    init: asset.rgb,
    walkA: walkFrame(asset.rgb, W, H, {phase: 0.6, amp: 26, grad: 18}),
    walkB: walkFrame(asset.rgb, W, H, {phase: 2.2, amp: 26, grad: -18}),
    decoyWarm: walkFrame(asset.rgb, W, H, {phase: 1.1, amp: 58, grad: 30, hue: 26, freq: 7}),
    decoyCool: walkFrame(asset.rgb, W, H, {phase: 3.4, amp: 58, grad: -30, hue: -22, freq: 7}),
  };

  // 沿用装机与转光关系：每帧经边缘权重分配 + 设备极限 + gamma 驱动，烘焙逐机位图。
  const frames = {};
  for (const [id, rgb] of Object.entries(wallFrames)) {
    const goal = target(rgb, wall);
    const grid = planGrid(wall, goal, devices);
    const panels = devices.map((p) => bakePanel(wall, p, grid[p.index]));
    frames[id] = {
      id,
      wall: {width: W, height: H, rgb: Array.from(rgb)},
      devices: Object.fromEntries(panels.map((panel) => [panel.id, {width: panel.width, height: panel.height, pixels: Array.from(panel.pixels)}])),
    };
  }

  const projectorRaw = asset.projectors.map((p) => ({...p}));
  const order = {
    kind: 'reel-proof-workorder',
    version: 1,
    name: '双光机循环走片校样·样例工单',
    periodMs: 3200,
    wall: {width: W, height: H},
    tolerance: {solo: [0.12, 0.12, 0.12]},
    maxCommandsPerDevice: 8,
    maxImagesPerTick: 4,
    initialImage: 'init',
    camera: {
      maxWindowMs: 3200,
      minWindowMs: 250,
      optimize: true,
      windows: [
        {id: 'CAM-A', startMs: 650, lengthMs: 1050},  // 覆盖 800/1600 两次换画过渡
        {id: 'CAM-B', startMs: 2500, lengthMs: 900},  // 覆盖 2400 回初态，并跨圈到 3400
      ],
    },
    frames,
    devices: [
      {
        ...projectorRaw[0], // 左机 τ=180ms，斜坡居中提前约 90ms
        transitionMs: 180,
        refresh: {granularityMs: 10, allowedTimesMs: null, minGapMs: 100},
        tickets: [
          {timeMs: 0, images: ['init'], commandTimesMs: [0]},
          {timeMs: 800, images: ['walkA', 'decoyWarm'], commandTimesMs: [710, 750, 800]},
          {timeMs: 1600, images: ['walkB', 'walkA', 'decoyCool'], commandTimesMs: [1510, 1550, 1600]},
          {timeMs: 2400, images: ['init', 'decoyWarm'], commandTimesMs: [2310, 2400]},
        ],
      },
      {
        ...projectorRaw[1], // 右机 τ=260ms，斜坡居中提前约 130ms
        transitionMs: 260,
        refresh: {granularityMs: 10, allowedTimesMs: null, minGapMs: 100},
        tickets: [
          {timeMs: 0, images: ['init'], commandTimesMs: [0]},
          {timeMs: 800, images: ['walkA', 'decoyCool'], commandTimesMs: [670, 700, 800]},
          {timeMs: 1600, images: ['walkB', 'decoyWarm'], commandTimesMs: [1470, 1500, 1600]},
          {timeMs: 2400, images: ['init'], commandTimesMs: [2270, 2400]},
        ],
      },
    ],
    targetTicks: [
      {timeMs: 0, image: 'init'},
      {timeMs: 800, image: 'walkA'},
      {timeMs: 1600, image: 'walkB'},
      {timeMs: 2400, image: 'init'},
    ],
    probes: [
      {id: 'solo-L-1', x: 5, y: 10},
      {id: 'solo-L-2', x: 30, y: 60},
      {id: 'solo-R-1', x: 120, y: 32},
      {id: 'solo-R-2', x: 110, y: 55},
      {id: 'lap-1', x: 63, y: 32},
      {id: 'lap-2', x: 50, y: 8},
      {id: 'lap-3', x: 70, y: 50},
    ],
  };
  return order;
}
