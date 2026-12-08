// 折幕选装所用的有限可逆平面透视与离散边界规则。
// 坐标约定：设备/幕片网格的第 (x,y) 格占据 [x,x+1) × [y,y+1)，
// 格心为 (x+0.5,y+0.5)；整数边界归从该整数开始的格。

export const GEOMETRY_EPS = 1e-9;
const SNAP_EPS = 1e-8;

export function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function pointIsFinite(p) {
  return Array.isArray(p) && p.length >= 2 && isFiniteNumber(p[0]) && isFiniteNumber(p[1]);
}

function solve3(matrix, rhs) {
  const a = matrix.map((row, r) => [row[0], row[1], row[2], rhs[r]]);
  for (let col = 0; col < 3; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < 3; row += 1) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) <= GEOMETRY_EPS) {
      throw new Error('四角对应退化：三个点共线或矩阵不可逆');
    }
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const divisor = a[col][col];
    for (let c = col; c < 4; c += 1) a[col][c] /= divisor;
    for (let row = 0; row < 3; row += 1) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let c = col; c < 4; c += 1) a[row][c] -= factor * a[col][c];
    }
  }
  return [a[0][3], a[1][3], a[2][3]];
}

export function invertMatrix3(m) {
  const inv = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let col = 0; col < 3; col += 1) {
    const rhs = [col === 0 ? 1 : 0, col === 1 ? 1 : 0, col === 2 ? 1 : 0];
    const solved = solve3(m, rhs);
    for (let row = 0; row < 3; row += 1) inv[row][col] = solved[row];
  }
  return inv;
}

export function multiplyMatrix3(a, b) {
  const out = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c];
    }
  }
  return out;
}

export function determinant3(m) {
  return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
}

function homogeneous(p) {
  return [p[0], p[1], 1];
}

// pairs: [{from:[x,y], to:[x,y]}]，方向为 from -> to。
// 用四个射影标架点直接构造单应，避免把 h22 固定为 1 而漏掉一般透视。
export function homographyFromFourPairs(pairs) {
  if (!Array.isArray(pairs) || pairs.length !== 4) {
    throw new Error('每份记录必须恰好登记四个四角对应');
  }
  for (const pair of pairs) {
    if (!pointIsFinite(pair.from) || !pointIsFinite(pair.to)) {
      throw new Error('四角对应包含非有限坐标');
    }
  }
  const source = pairs.map(p => homogeneous(p.from));
  const target = pairs.map(p => homogeneous(p.to));

  const sourceBasis = [
    [source[0][0], source[1][0], source[2][0]],
    [source[0][1], source[1][1], source[2][1]],
    [source[0][2], source[1][2], source[2][2]]
  ];
  const alpha = solve3(sourceBasis, source[3]);
  const targetBasis = [
    [target[0][0], target[1][0], target[2][0]],
    [target[0][1], target[1][1], target[2][1]],
    [target[0][2], target[1][2], target[2][2]]
  ];
  const beta = solve3(targetBasis, target[3]);

  const sourceFrame = Array.from({ length: 3 }, (_, r) => [
    alpha[0] * source[0][r], alpha[1] * source[1][r], alpha[2] * source[2][r]
  ]);
  const targetFrame = Array.from({ length: 3 }, (_, r) => [
    beta[0] * target[0][r], beta[1] * target[1][r], beta[2] * target[2][r]
  ]);

  const matrix = multiplyMatrix3(targetFrame, invertMatrix3(sourceFrame));
  if (!matrix.every(row => row.every(isFiniteNumber)) || Math.abs(determinant3(matrix)) <= GEOMETRY_EPS) {
    throw new Error('平面透视退化或不可逆');
  }
  return matrix;
}

export function applyHomography(matrix, point) {
  const h = Array.isArray(matrix[0])
    ? matrix
    : [matrix.slice(0, 3), matrix.slice(3, 6), matrix.slice(6, 9)];
  const [x, y] = point;
  const w = h[2][0] * x + h[2][1] * y + h[2][2];
  if (!isFiniteNumber(w) || Math.abs(w) <= GEOMETRY_EPS) {
    throw new Error('透视变换在该点没有有限像');
  }
  const xw = h[0][0] * x + h[0][1] * y + h[0][2];
  const yw = h[1][0] * x + h[1][1] * y + h[1][2];
  if (![xw, yw, w].every(isFiniteNumber)) throw new Error('透视变换产生非有限坐标');
  return [xw / w, yw / w];
}

export function createPerspective(pairs) {
  const deviceToPanel = homographyFromFourPairs(pairs);
  const panelToDevice = invertMatrix3(deviceToPanel);
  return { deviceToPanel, panelToDevice };
}

export function snapInteger(value) {
  const rounded = Math.round(value);
  if (isFiniteNumber(value) && Math.abs(value - rounded) <= SNAP_EPS) return rounded;
  return value;
}

// 返回整数格/像素下标；坐标落在 [0, extent) 才有地址。
// 恰好等于上界 extent 时属于不存在的“从 extent 开始的格”，因此无地址。
export function addressIndex(coordinate, extent) {
  if (!isFiniteNumber(coordinate) || !Number.isInteger(extent) || extent <= 0) return null;
  const value = snapInteger(coordinate);
  if (value < -SNAP_EPS || value >= extent + SNAP_EPS) return null;
  if (value < 0) return 0;
  if (value >= extent) return null;
  return Math.floor(value) || 0;
}

export function cellAddress(point, cols, rows) {
  const x = addressIndex(point[0], cols);
  const y = addressIndex(point[1], rows);
  return x === null || y === null ? null : { x, y };
}

export function cellCenter(cell) {
  return [cell.x + 0.5, cell.y + 0.5];
}

export function distancePointSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq <= GEOMETRY_EPS) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  const qx = a[0] + t * dx;
  const qy = a[1] + t * dy;
  return Math.hypot(p[0] - qx, p[1] - qy);
}

export function pointOnSegment(p, segment, tolerance = 1e-7) {
  const [a, b] = segment;
  return distancePointSegment(p, a, b) <= tolerance;
}

function lineDistance(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length <= GEOMETRY_EPS) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / length;
}

// 两条由折线端点投出的线段是否表示同一条投影直线。
// 单应把直线映为直线；端点一致且方向共线时，整条实体折线同投影。
export function sameFoldProjection(segmentA, segmentB, tolerance = 1e-7) {
  const [a0, a1] = segmentA;
  const [b0, b1] = segmentB;
  if (Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) <= GEOMETRY_EPS) return false;
  if (Math.hypot(b1[0] - b0[0], b1[1] - b0[1]) <= GEOMETRY_EPS) return false;
  return lineDistance(b0, a0, a1) <= tolerance
    && lineDistance(b1, a0, a1) <= tolerance
    && lineDistance(a0, b0, b1) <= tolerance
    && lineDistance(a1, b0, b1) <= tolerance;
}

export function mapFoldSegment(perspective, foldEdge) {
  return [
    applyHomography(perspective.panelToDevice, foldEdge.a),
    applyHomography(perspective.panelToDevice, foldEdge.b)
  ];
}
