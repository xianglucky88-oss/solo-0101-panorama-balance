import { createCrossFoldStripTargets } from './raster.js';

// 题面验收情节的可重跑样例。坐标均为像素/幕格坐标，边界采用半开格规则。
export function twoMachineProof(options = {}) {
  const {
    bRightCost = 5,
    includeARight = true,
    equalRightCost = false
  } = options;
  const panels = [
    { id: 'L', order: 0, cols: 4, rows: 4, foldEdge: { a: [0, 0], b: [0, 4] } },
    { id: 'R', order: 1, cols: 4, rows: 4, foldEdge: { a: [0, 0], b: [0, 4] } }
  ];
  const required = [
    { panel: 'L', x: 1, y: 1 },
    { panel: 'R', x: 1, y: 1 }
  ];
  const identityCorners = [
    { device: [0, 0], panel: [0, 0] },
    { device: [4, 0], panel: [4, 0] },
    { device: [4, 4], panel: [4, 4] },
    { device: [0, 4], panel: [0, 4] }
  ];
  const record = (device, panel, cost) => ({
    id: `${device}-${panel}`,
    device,
    panel,
    cost,
    corners: identityCorners
  });
  const targets = panels.map(panel => {
    const rgb = new Array(panel.cols * panel.rows * 3).fill(0);
    for (let y = 0; y < panel.rows; y += 1) {
      for (let x = 0; x < panel.cols; x += 1) {
        const offset = (y * panel.cols + x) * 3;
        if (panel.id === 'L') {
          rgb[offset] = 30 + x * 24;
          rgb[offset + 1] = 70 + y * 18;
          rgb[offset + 2] = 220;
        } else {
          rgb[offset] = 220;
          rgb[offset + 1] = 70 + y * 18;
          rgb[offset + 2] = 30 + x * 24;
        }
      }
    }
    return { panel: panel.id, rgb };
  });
  const aRecords = [
    record('甲', 'L', 0),
    ...(includeARight ? [record('甲', 'R', 2)] : [])
  ];
  const bRecords = [
    record('乙', 'L', 0),
    record('乙', 'R', equalRightCost ? 2 : bRightCost)
  ];
  return {
    version: 1,
    panels,
    required,
    targets,
    devices: [
      { id: '甲', order: 0, width: 4, height: 4, records: aRecords },
      { id: '乙', order: 1, width: 4, height: 4, records: bRecords }
    ]
  };
}

export const MIRROR_PROOF_GEOMETRY = Object.freeze({
  deviceWidth: 13,
  deviceHeight: 8,
  panelCols: 6,
  panelRows: 8,
  foldDeviceX: 6.5,
  stripRow: 3
});

export function mirrorProof(options = {}) {
  const { includeFarRequirement = true, costs = [1, 2, 3, 4] } = options;
  const g = MIRROR_PROOF_GEOMETRY;
  const panels = [
    {
      id: 'L', order: 0, cols: g.panelCols, rows: g.panelRows,
      foldEdge: { a: [0, 0], b: [0, g.panelRows] }
    },
    {
      id: 'R', order: 1, cols: g.panelCols, rows: g.panelRows,
      foldEdge: { a: [0, 0], b: [0, g.panelRows] }
    }
  ];
  const required = [
    { panel: 'L', x: 0, y: g.stripRow },
    { panel: 'R', x: 0, y: g.stripRow },
    { panel: 'R', x: 2, y: g.stripRow }
  ];
  if (includeFarRequirement) required.push({ panel: 'R', x: 5, y: g.stripRow });

  const panelCorners = [[0, 0], [g.panelCols, 0], [g.panelCols, g.panelRows], [0, g.panelRows]];
  const pairsFromPanelMap = mapPanelToDevice => panelCorners.map(panel => ({
    device: mapPanelToDevice(panel),
    panel
  }));

  // 左片基准：折线 x=0 投到设备像素中心列 x=6.5，左片向外投到画面左侧。
  const leftBase = {
    id: '镜像校样-左片基准',
    device: 'P',
    panel: 'L',
    cost: 0,
    corners: pairsFromPanelMap(([x, y]) => [g.foldDeviceX - x, y])
  };

  // 右片第一份：只有折线两个端点与共同投影对齐，外四角对应故意错配。
  const rightOnlyEndpoints = {
    id: '镜像校样-右片1-仅折线端点对齐',
    device: 'P',
    panel: 'R',
    cost: costs[0],
    corners: [
      { device: [g.foldDeviceX, 0], panel: [0, 0] },
      { device: [12, 8], panel: [g.panelCols, 0] },
      { device: [12, 0], panel: [g.panelCols, g.panelRows] },
      { device: [g.foldDeviceX, g.panelRows], panel: [0, g.panelRows] }
    ]
  };

  // 右片第二份：把一个非折线设备像素中心强行映进右片，制造争格心。
  const rightContestedCenter = {
    id: '镜像校样-右片2-争格心',
    device: 'P',
    panel: 'R',
    cost: costs[1],
    corners: pairsFromPanelMap(([x, y]) => [2 + x / 3, 3 + y / 4])
  };

  // 右片第三份：折线和近/中远端格正常，但最远端格中心投到画幅外。
  const rightMissingFar = {
    id: '镜像校样-右片3-漏远端',
    device: 'P',
    panel: 'R',
    cost: costs[2],
    corners: pairsFromPanelMap(([x, y]) => [g.foldDeviceX + 1.6 * x, y])
  };

  // 右片第四份：整条折线同投影，三个必照位置全部有地址。
  const rightComplete = {
    id: '镜像校样-右片4-全部达标',
    device: 'P',
    panel: 'R',
    cost: costs[3],
    corners: pairsFromPanelMap(([x, y]) => [g.foldDeviceX + x, y])
  };

  const input = {
    version: 1,
    panels,
    required,
    devices: [{ id: 'P', order: 0, width: g.deviceWidth, height: g.deviceHeight }],
    groups: [
      { id: 'L-record', candidates: [leftBase] },
      { id: 'R-records', candidates: [rightOnlyEndpoints, rightContestedCenter, rightMissingFar, rightComplete] }
    ],
    targets: createCrossFoldStripTargets(panels, g.stripRow, 1)
  };

  return {
    input,
    candidates: {
      L0: leftBase,
      R1: rightOnlyEndpoints,
      R2: rightContestedCenter,
      R3: rightMissingFar,
      R4: rightComplete
    }
  };
}
