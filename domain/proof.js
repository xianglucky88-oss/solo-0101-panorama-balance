// 题目指定的平幕校光 proof case。
// 幕格坐标为零起；(x+y) 为偶数的格子使用灰码 224，奇数使用灰码 48。
export const PROOF_SCREEN = Object.freeze({ width: 64, height: 48 });

export const PROOF_PROJECTORS = Object.freeze([
  Object.freeze({
    id: '甲',
    width: 41,
    height: 24,
    transform: Object.freeze([42, 8, 5, 48, -4, -4]),
    feather: 0.1,
    black: 0.01,
    range: 0.62,
    gamma: 1.8,
  }),
  Object.freeze({
    id: '乙',
    width: 35,
    height: 31,
    transform: Object.freeze([38, -7, 4, 42, 22, 1]),
    feather: 0.1,
    black: 0.02,
    range: 0.55,
    gamma: 2.2,
  }),
]);

export const PROOF_POINT = Object.freeze({ x: 26, y: 36 });
export const PROOF_EXPECTED_LIGHT = 0.3888035579759517;
export const PROOF_REQUIRED_QUOTA = 178;

export function proofGray(x, y) {
  return ((x + y) & 1) === 0 ? 224 : 48;
}

export function proofInput() {
  const { width, height } = PROOF_SCREEN;
  const rgb = new Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const gray = proofGray(x, y);
      const offset = (y * width + x) * 3;
      rgb[offset] = gray;
      rgb[offset + 1] = gray;
      rgb[offset + 2] = gray;
    }
  }
  return {
    version: 1,
    width,
    height,
    rgb,
    projectors: PROOF_PROJECTORS.map((projector) => ({ ...projector, transform: [...projector.transform] })),
  };
}
