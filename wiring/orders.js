// 题面校样工单的唯一数据来源（坐标均从左上计）。
// 原工单：10×8 幕；A/B/C 为三台 4×4 光机，左上横坐标 0/2/6、纵坐标 0、无旋转；
// P 为 6×4 源、窗口起点 (1,0)、窗口 4×4；Q/R 为 4×4 全窗。
// 许可：A 正常接 P 或 R；B 镜像接 P 或正常接 Q；C 仅正常接 Q。
// 光度：零黑位、伽马一、满码增量 1/2；只调各窗口首行、零或满；无容差。

export const ORIGINAL_WIRING = [
  { machine: 'A', source: 'P', flip: false },
  { machine: 'B', source: 'P', flip: true },
  { machine: 'C', source: 'Q', flip: false },
];

function fullScreenTargets(width, height, painter) {
  const cells = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      cells.push({ x, y, rgb: painter(x, y) });
    }
  }
  return cells;
}

function clone(v) { return JSON.parse(JSON.stringify(v)); }

export function buildBaseOrder() {
  return {
    version: 1,
    id: 'proof-main',
    title: '共享源光机接线校样·原工单（幕 10×8，首行 0–5 红 1/2）',
    screen: { width: 10, height: 8 },
    tolerance: '0',
    coordinateOrigin: 'top-left',
    machines: [
      { id: 'A', rect: { x: 0, y: 0, width: 4, height: 4 },
        licenses: [
          { source: 'P', flip: false }, // A 可正常接 P
          { source: 'R', flip: false }, // 或正常接 R
        ] },
      { id: 'B', rect: { x: 2, y: 0, width: 4, height: 4 },
        licenses: [
          { source: 'P', flip: true },  // B 可镜像接 P（逐行左右翻转）
          { source: 'Q', flip: false }, // 或正常接 Q
        ] },
      { id: 'C', rect: { x: 6, y: 0, width: 4, height: 4 },
        licenses: [
          { source: 'Q', flip: false }, // C 仅正常接 Q
        ] },
    ],
    sources: [
      { id: 'P', size: { width: 6, height: 4 }, window: { x: 1, y: 0, width: 4, height: 4 } },
      { id: 'Q', size: { width: 4, height: 4 }, window: { x: 0, y: 0, width: 4, height: 4 } },
      { id: 'R', size: { width: 4, height: 4 }, window: { x: 0, y: 0, width: 4, height: 4 } },
    ],
    calibration: {
      default: { black: '0', gamma: '1', fullIncrement: '1/2' },
      byMachine: {},
    },
    adjustable: { windowRows: [0], codeDomain: [0, 255] },
    // 幕首行 0–5 红光 1/2；余红及所有绿蓝为零；全幕 80 格均为指定格、无容差。
    checkCells: fullScreenTargets(10, 8, (x, y) => {
      const red = y === 0 && x >= 0 && x <= 5 ? '1/2' : '0';
      return [red, '0', '0'];
    }),
    rules: {
      maxSources: 3,
      maxMachines: 4,
      maxAdjustablePixelsPerSource: 12,
      maxCodesPerSource: 4,
      sharedSourceRgbAcrossReceivers: true,
      unmarkedPixelsWriteZero: true,
      sampleAtCellCenter: true,
      uncroppedLinearLight: true,
      minimizeEnabledSources: true,
      tieAnySolution: true,
      noSolutionStopDelivery: true,
    },
  };
}

/** 变异单 a：原工单改 B 接 P 不镜像（B 的 P 许可 flip 改为 false）。 */
export function buildBNormalOrder() {
  const o = clone(buildBaseOrder());
  o.id = 'proof-b-p-normal';
  o.title = '变异单·B 接 P 不镜像（应须启 P/Q/R）';
  o.machines[1].licenses[0] = { source: 'P', flip: false };
  return o;
}

/** 变异单 b：在 B 不镜像基础上，再取消 A 接 R（A 只剩正常接 P）→ 无解。 */
export function buildNoAROrder() {
  const o = clone(buildBNormalOrder());
  o.id = 'proof-no-a-r';
  o.title = '变异单·B 接 P 不镜像且取消 A 接 R（应无解停交）';
  o.machines[0].licenses = [{ source: 'P', flip: false }];
  return o;
}

/**
 * 另恢复原接法的两单：只验首行第 2 格 (2,0)；
 * A/B 黑位 1/8、满码增量 3/4；绿蓝目标 1/4；红目标分别 7/4、1。
 */
export function buildVariantOrder(redTarget) {
  const o = clone(buildBaseOrder());
  o.id = redTarget === '7/4' ? 'proof-variant-red-7-4' : 'proof-variant-red-1';
  o.title = `恢复原接法·仅验首行2·红目标 ${redTarget}（A/B 黑位1/8、满码增量3/4，绿蓝1/4）`;
  o.calibration = {
    default: { black: '0', gamma: '1', fullIncrement: '1/2' }, // C 不覆盖 (2,0)，沿用普通校光
    byMachine: {
      A: { black: '1/8', gamma: '1', fullIncrement: '3/4' },
      B: { black: '1/8', gamma: '1', fullIncrement: '3/4' },
    },
  };
  o.checkCells = [{ x: 2, y: 0, rgb: [redTarget, '1/4', '1/4'] }];
  o.lockedWiring = clone(ORIGINAL_WIRING);
  return o;
}

/** 构造一个全黑栅格（顶向下 RGB 数组）。 */
export function blackRaster(width, height) {
  return { width, height, rgb: new Array(width * height * 3).fill(0) };
}

/** 在栅格上写某像素的 RGB 码。 */
export function setPixel(grid, x, y, rgb) {
  const i = (y * grid.width + x) * 3;
  grid.rgb[i] = rgb[0];
  grid.rgb[i + 1] = rgb[1];
  grid.rgb[i + 2] = rgb[2];
}
