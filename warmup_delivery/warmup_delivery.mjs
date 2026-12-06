#!/usr/bin/env node
// Warm-up bitmap delivery and read-back verification for projectors A/B.
// Self-contained: writes 24-bit BMPs, reads them back from disk, rejudges the
// load mode from the mean of all RGB codes, and recomputes the worst error.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { linear as projectLinear } from '../domain/transfer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE = path.resolve(HERE, '..');
const ART = path.join(HERE, 'artifacts');
fs.rmSync(ART, { recursive: true, force: true });
fs.mkdirSync(ART, { recursive: true });

const CODES = [0, 85, 170, 255];
const DEVICE_SIZE = 4;
const WALL_SIZE = 8;
const TIMES = [0, 5, 10, 20];
const THRESHOLD_ORIGINAL = 21;

// Existing project target transfer in domain/transfer.js: wall bytes are sRGB
// encoded and decoded to linear light.  This warm-up case sets projector gamma=1,
// so a device code c contributes (c/255) times the measured full-code increment.
// Reuse the repository's existing sRGB target decode ("伽马照旧"); the warm-up
// projector transfer itself is gamma=1 and therefore uses code fractions directly.
const srgbLinear = projectLinear;
const TARGET_LINEAR = Array.from({ length: WALL_SIZE * WALL_SIZE }, (_, i) => {
  const x = i % WALL_SIZE;
  const y = Math.floor(i / WALL_SIZE);
  return srgbLinear(x === 1 && y === 0 ? 188 : 128);
});
const TARGET_128 = TARGET_LINEAR[0];
const TARGET_188 = TARGET_LINEAR[1];

function interpolate(t, knots, values) {
  if (t <= knots[0]) return values[0];
  if (t >= knots[knots.length - 1]) return values[values.length - 1];
  for (let i = 0; i < knots.length - 1; i += 1) {
    if (knots[i] <= t && t <= knots[i + 1]) {
      const f = (t - knots[i]) / (knots[i + 1] - knots[i]);
      return values[i] + (values[i + 1] - values[i]) * f;
    }
  }
  throw new Error(`time ${t} outside interpolation knots`);
}
const gainA = (t) => interpolate(t, [0, 10, 20], [0.3, 0.9, 0.6]);
const gainB = () => 0.6;
const blackBLow = (t) => interpolate(t, [0, 5, 10, 20], [0, 0.005, 0, 0]);
const blackBHighPerturbed = (t) => interpolate(t, [0, 5, 10, 20], [0, 0.24, 0, 0]);

// Axis-aligned normalized-device -> wall-cell-center affine maps.
// A: wall X in [-6,2] for u in [0,1]; B: [1,9]. Both Y in [0,1].
const PROJECTORS = {
  A: { a: 8, d: 1, tx: -6, ty: 0 },
  B: { a: 8, d: 1, tx: 1, ty: 0 },
};
function deviceHit(projector, wallX, wallY) {
  const wx = wallX + 0.5;
  const wy = wallY + 0.5;
  const u = (wx - projector.tx) / projector.a;
  const v = (wy - projector.ty) / projector.d;
  if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
  return { dx: Math.floor(u * DEVICE_SIZE), dy: Math.floor(v * DEVICE_SIZE), u, v };
}
const COVERED_CELLS = [];
for (let y = 0; y < WALL_SIZE; y += 1) {
  for (let x = 0; x < WALL_SIZE; x += 1) {
    const ha = deviceHit(PROJECTORS.A, x, y);
    const hb = deviceHit(PROJECTORS.B, x, y);
    if (ha || hb) COVERED_CELLS.push({ x, y, ha, hb });
  }
}

// ---------- 24-bit BMP writer/reader ----------
function rowSize24(width) {
  return Math.floor((24 * width + 31) / 32) * 4;
}
function encodeBmp24(width, height, logicalRgb) {
  const rowSize = rowSize24(width);
  const pixelBytes = rowSize * height;
  const buffer = Buffer.alloc(54 + pixelBytes);
  buffer.write('BM', 0, 'ascii');
  buffer.writeUInt32LE(buffer.length, 2);
  buffer.writeUInt32LE(54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(width, 18);
  buffer.writeInt32LE(height, 22);
  buffer.writeUInt16LE(1, 26);
  buffer.writeUInt16LE(24, 28);
  buffer.writeUInt32LE(0, 30);
  buffer.writeUInt32LE(pixelBytes, 34);
  buffer.writeInt32LE(2835, 38);
  buffer.writeInt32LE(2835, 42);
  buffer.writeUInt16LE(0, 46);
  buffer.writeUInt16LE(0, 48);
  for (let y = 0; y < height; y += 1) {
    const fileRow = height - 1 - y; // positive height: first file row is bottom
    const rowStart = 54 + fileRow * rowSize;
    for (let x = 0; x < width; x += 1) {
      const src = (y * width + x) * 3;
      const dst = rowStart + x * 3;
      buffer[dst] = logicalRgb[src + 2]; // B
      buffer[dst + 1] = logicalRgb[src + 1]; // G
      buffer[dst + 2] = logicalRgb[src]; // R
    }
  }
  return buffer;
}
function decodeBmp24(buffer) {
  assert.equal(buffer[0], 0x42, 'BMP magic B');
  assert.equal(buffer[1], 0x4d, 'BMP magic M');
  const dataOffset = buffer.readUInt32LE(10);
  const width = buffer.readInt32LE(18);
  const signedHeight = buffer.readInt32LE(22);
  const height = Math.abs(signedHeight);
  const topDown = signedHeight < 0;
  const bpp = buffer.readUInt16LE(28);
  assert.equal(bpp, 24, 'expected 24-bit BMP');
  const rowSize = rowSize24(width);
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const fileRow = topDown ? y : height - 1 - y;
    const start = dataOffset + fileRow * rowSize;
    for (let x = 0; x < width; x += 1) {
      const dst = (y * width + x) * 3;
      pixels[dst] = buffer[start + x * 3 + 2]; // R
      pixels[dst + 1] = buffer[start + x * 3 + 1]; // G
      pixels[dst + 2] = buffer[start + x * 3]; // B
    }
  }
  return { width, height, pixels, dataOffset, rowSize, fileSize: buffer.length };
}
function grayCodesFromRgb(rgb) {
  const codes = Array.from({ length: DEVICE_SIZE * DEVICE_SIZE }, (_, i) => rgb[i * 3]);
  for (let i = 0; i < codes.length; i += 1) {
    assert.equal(rgb[i * 3 + 1], codes[i], 'G equals R in gray delivery');
    assert.equal(rgb[i * 3 + 2], codes[i], 'B equals R in gray delivery');
  }
  return codes;
}
function meanAllRgb(rgb) {
  let sum = 0;
  for (const value of rgb) sum += value;
  return sum / rgb.length;
}
function rgbFromGrayCodes(codes) {
  const rgb = Buffer.alloc(codes.length * 3);
  codes.forEach((code, i) => {
    rgb[i * 3] = code;
    rgb[i * 3 + 1] = code;
    rgb[i * 3 + 2] = code;
  });
  return rgb;
}
function setGrayLogical(rgb, x, y, code) {
  const i = (y * DEVICE_SIZE + x) * 3;
  rgb[i] = code; rgb[i + 1] = code; rgb[i + 2] = code;
}
function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
function fmt(value, digits = 6) {
  return Number(value).toFixed(digits);
}

// ---------- Physical measurement / error model ----------
function measure(codesA, codesB, options = {}) {
  const threshold = options.threshold ?? THRESHOLD_ORIGINAL;
  const meanA = codesA.reduce((a, b) => a + b, 0) / (DEVICE_SIZE * DEVICE_SIZE);
  const meanB = codesB.reduce((a, b) => a + b, 0) / (DEVICE_SIZE * DEVICE_SIZE);
  const modeA = meanA >= threshold ? 'H' : 'L';
  const modeB = meanB >= threshold ? 'H' : 'L';
  const curve = options.curve ?? 'baselineSame';
  const blackBAt = (t) => {
    if (curve === 'highPerturbed') return blackBHighPerturbed(t);
    if (curve === 'perturbedByMode') return modeB === 'H' ? blackBHighPerturbed(t) : blackBLow(t);
    return blackBLow(t); // baseline has identical B low/high curves
  };
  const rows = [];
  let maxError = -Infinity;
  let worst = null;
  for (const t of TIMES) {
    const ga = gainA(t);
    const bb = blackBAt(t);
    for (const cell of COVERED_CELLS) {
      let outputA = 0;
      let outputB = 0;
      let codeA = null;
      let codeB = null;
      if (cell.ha) {
        const idx = cell.ha.dy * DEVICE_SIZE + cell.ha.dx;
        codeA = codesA[idx];
        outputA = ga * (codeA / 255); // A black is zero in both load modes
      }
      if (cell.hb) {
        const idx = cell.hb.dy * DEVICE_SIZE + cell.hb.dx;
        codeB = codesB[idx];
        outputB = bb + gainB(t) * (codeB / 255);
      }
      const linear = outputA + outputB; // R=G=B for the gray delivery
      const target = TARGET_LINEAR[cell.y * WALL_SIZE + cell.x];
      const error = Math.abs(linear - target);
      const row = {
        t, x: cell.x, y: cell.y,
        linear, target, error,
        outputA, outputB, codeA, codeB,
        channelErrors: { R: error, G: error, B: error },
      };
      rows.push(row);
      if (error > maxError) {
        maxError = error;
        worst = row;
      }
    }
  }
  return {
    maxError, worst, rows,
    means: { A: meanA, B: meanB, threshold },
    modes: { A: modeA, B: modeB },
  };
}

function candidateCodes(a, b0, b1, b2, b3) {
  const A = new Array(16).fill(0);
  const B = new Array(16).fill(0);
  A[2 * DEVICE_SIZE + 3] = a; // logical device pixel (x=3,y=2), serves wall x=0,1
  B[2 * DEVICE_SIZE + 0] = b0; // (0,2), serves wall x=1,2
  B[2 * DEVICE_SIZE + 1] = b1; // (1,2), serves wall x=3,4
  B[2 * DEVICE_SIZE + 2] = b2; // (2,2), serves wall x=5,6
  B[2 * DEVICE_SIZE + 3] = b3; // (3,2), serves wall x=7
  return [A, B];
}
function compareCodeTuples(p, q) {
  for (let i = 0; i < p.codes.length; i += 1) {
    if (p.codes[i] !== q.codes[i]) return p.codes[i] - q.codes[i];
  }
  return 0;
}
function search(profile) {
  const result = [];
  for (const a of CODES) {
    for (const b0 of CODES) {
      for (const b1 of CODES) {
        for (const b2 of CODES) {
          for (const b3 of CODES) {
            const [A, B] = candidateCodes(a, b0, b1, b2, b3);
            const measured = measure(A, B, {
              threshold: THRESHOLD_ORIGINAL,
              curve: profile === 'perturbed' ? 'perturbedByMode' : 'baselineSame',
            });
            result.push({
              codes: [a, b0, b1, b2, b3],
              maxError: measured.maxError,
              worst: { t: measured.worst.t, x: measured.worst.x, y: measured.worst.y, linear: measured.worst.linear, target: measured.worst.target },
              modes: measured.modes,
              means: measured.means,
            });
          }
        }
      }
    }
  }
  result.sort((p, q) => (p.maxError - q.maxError) || compareCodeTuples(p, q));
  return result;
}

const baselineSearch = search('baseline');
const perturbedSearch = search('perturbed');
const selectedCodes = baselineSearch[0].codes.slice();
const narrativeFirstGroupCodes = [85, 170, 85, 85, 85];
assert.deepEqual(selectedCodes, narrativeFirstGroupCodes, 'lexicographic tie choice matches specified first group');
const baselineSelected = baselineSearch.find((r) => JSON.stringify(r.codes) === JSON.stringify(selectedCodes));
const baselineTies = baselineSearch.filter((r) => Math.abs(r.maxError - baselineSelected.maxError) < 1e-12);
const perturbedBestError = perturbedSearch[0].maxError;
const perturbedLowTieCodes = [85, 170, 0, 0, 0];
const [pertA, pertB] = candidateCodes(...perturbedLowTieCodes);
const perturbedSpecified = measure(pertA, pertB, { threshold: 21, curve: 'perturbedByMode' });
assert.ok(Math.abs(perturbedSpecified.maxError - perturbedBestError) < 1e-12);

// ---------- Write primary first-group BMPs ----------
const [primaryACodes, primaryBCodes] = candidateCodes(...selectedCodes);
const primaryARgb = rgbFromGrayCodes(primaryACodes);
const primaryBRgb = rgbFromGrayCodes(primaryBCodes);
const primaryABmp = encodeBmp24(4, 4, primaryARgb);
const primaryBBmp = encodeBmp24(4, 4, primaryBRgb);

const deliveryRoot = path.join(WORKSPACE, 'warmup-deliverables');
fs.mkdirSync(deliveryRoot, { recursive: true });
const outputPaths = {
  A_primary: path.join(HERE, 'A_warmup_4x4_24bit.bmp'),
  B_primary: path.join(HERE, 'B_warmup_4x4_24bit.bmp'),
  A_workspace: path.join(WORKSPACE, 'A_warmup.bmp'),
  B_workspace: path.join(WORKSPACE, 'B_warmup.bmp'),
  A_root_simple: path.join(WORKSPACE, 'A.bmp'),
  B_root_simple: path.join(WORKSPACE, 'B.bmp'),
  A_delivery: path.join(deliveryRoot, 'A_warmup.bmp'),
  B_delivery: path.join(deliveryRoot, 'B_warmup.bmp'),
};
for (const file of [outputPaths.A_primary, outputPaths.A_workspace, outputPaths.A_root_simple, outputPaths.A_delivery]) {
  fs.writeFileSync(file, primaryABmp);
}
for (const file of [outputPaths.B_primary, outputPaths.B_workspace, outputPaths.B_root_simple, outputPaths.B_delivery]) {
  fs.writeFileSync(file, primaryBBmp);
}

// ---------- Read back the actual primary BMPs ----------
const readA = decodeBmp24(fs.readFileSync(outputPaths.A_primary));
const readB = decodeBmp24(fs.readFileSync(outputPaths.B_primary));
assert.equal(readA.width, 4); assert.equal(readA.height, 4);
assert.equal(readB.width, 4); assert.equal(readB.height, 4);
const readCodesA = grayCodesFromRgb(readA.pixels);
const readCodesB = grayCodesFromRgb(readB.pixels);
const readMeanA = meanAllRgb(readA.pixels);
const readMeanB = meanAllRgb(readB.pixels);
assert.ok(Math.abs(readMeanA - 5.3125) < 1e-12);
assert.ok(Math.abs(readMeanB - 26.5625) < 1e-12);
assert.deepEqual(readCodesA, primaryACodes);
assert.deepEqual(readCodesB, primaryBCodes);
const baselineReadback = measure(readCodesA, readCodesB, { threshold: 21, curve: 'baselineSame' });
assert.ok(Math.abs(baselineReadback.maxError - 0.19711354196743125) < 1e-10);
assert.equal(fmt(baselineReadback.maxError), '0.197114');

// Stage 1: byte copy of the read-back first group.
const stageRead = path.join(ART, '01_readback_first_group');
fs.mkdirSync(stageRead, { recursive: true });
fs.copyFileSync(outputPaths.A_primary, path.join(stageRead, 'A_warmup_readback_copy.bmp'));
fs.copyFileSync(outputPaths.B_primary, path.join(stageRead, 'B_warmup_readback_copy.bmp'));
const copiedB = decodeBmp24(fs.readFileSync(path.join(stageRead, 'B_warmup_readback_copy.bmp')));
assert.equal(sha256(fs.readFileSync(path.join(stageRead, 'B_warmup_readback_copy.bmp'))), sha256(primaryBBmp));

// Stage 2: on a copy, explicitly retain shared B pixel 170 and write the other
// three sampled B pixels to gray 85.  The selected first group already has this
// layout; performing the edit through decoded BMP pixels makes the step explicit.
const stageCopy85 = path.join(ART, '02_copy_B_three85_shared170');
fs.mkdirSync(stageCopy85, { recursive: true });
fs.writeFileSync(path.join(stageCopy85, 'A_warmup_copy.bmp'), primaryABmp);
const copy85Rgb = Buffer.from(copiedB.pixels);
setGrayLogical(copy85Rgb, 0, 2, 170);
setGrayLogical(copy85Rgb, 1, 2, 85);
setGrayLogical(copy85Rgb, 2, 2, 85);
setGrayLogical(copy85Rgb, 3, 2, 85);
const copy85Bmp = encodeBmp24(4, 4, copy85Rgb);
fs.writeFileSync(path.join(stageCopy85, 'B_copy_shared170_other3_85.bmp'), copy85Bmp);
const readCopy85B = decodeBmp24(copy85Bmp);
const codesCopy85B = grayCodesFromRgb(readCopy85B.pixels);
assert.deepEqual(codesCopy85B, [0,0,0,0, 0,0,0,0, 170,85,85,85, 0,0,0,0]);
assert.equal(sha256(copy85Bmp), sha256(primaryBBmp));

// Threshold equal to actual B mean: rule is >=, so B uses high mode and the
// perturbed high black at t=5 is 0.24.
const highThreshold = readMeanB; // 26.5625
const highReadback = measure(readCodesA, codesCopy85B, {
  threshold: highThreshold,
  curve: 'perturbedByMode',
});
assert.equal(highReadback.modes.B, 'H');
const p5x1High = highReadback.rows.find((r) => r.t === 5 && r.x === 1 && r.y === 0);
const p5x2High = highReadback.rows.find((r) => r.t === 5 && r.x === 2 && r.y === 0);
assert.ok(Math.abs(p5x1High.linear - 0.84) < 1e-12);
assert.ok(Math.abs(p5x2High.linear - 0.64) < 1e-12);
assert.equal(fmt(highReadback.maxError), '0.424139');
assert.ok(Math.abs(highReadback.maxError - 0.42413949988610067) < 1e-10);

// Threshold just above mean: B rejudges as low and uses the original low curve.
const lowThreshold = 26.625;
const lowThresholdReadback = measure(readCodesA, codesCopy85B, {
  threshold: lowThreshold,
  curve: 'baselineSame',
});
assert.equal(lowThresholdReadback.modes.B, 'L');
const p5x1Low = lowThresholdReadback.rows.find((r) => r.t === 5 && r.x === 1 && r.y === 0);
const p5x2Low = lowThresholdReadback.rows.find((r) => r.t === 5 && r.x === 2 && r.y === 0);
assert.ok(Math.abs(p5x1Low.linear - 0.605) < 1e-12);
assert.ok(Math.abs(p5x2Low.linear - 0.405) < 1e-12);
assert.equal(fmt(lowThresholdReadback.maxError), '0.197114');

// Stage 3: restore threshold 21 and write B's other three sampled pixels to zero;
// retain the shared 170 pixel.  This is the specified low-mode tie for the
// perturbed high-black scenario.
const stageFinalZero = path.join(ART, '03_final_B_three_zero_threshold21');
fs.mkdirSync(stageFinalZero, { recursive: true });
fs.writeFileSync(path.join(stageFinalZero, 'A_warmup_copy.bmp'), primaryABmp);
const finalZeroRgb = Buffer.from(copy85Rgb);
setGrayLogical(finalZeroRgb, 1, 2, 0);
setGrayLogical(finalZeroRgb, 2, 2, 0);
setGrayLogical(finalZeroRgb, 3, 2, 0);
// x=0,y=2 remains 170.
const finalZeroBmp = encodeBmp24(4, 4, finalZeroRgb);
fs.writeFileSync(path.join(stageFinalZero, 'B_copy_shared170_other3_zero.bmp'), finalZeroBmp);
const readFinalZeroB = decodeBmp24(finalZeroBmp);
const codesFinalZeroB = grayCodesFromRgb(readFinalZeroB.pixels);
const meanFinalZeroB = meanAllRgb(readFinalZeroB.pixels);
assert.ok(Math.abs(meanFinalZeroB - 10.625) < 1e-12);
assert.deepEqual(codesFinalZeroB, [0,0,0,0, 0,0,0,0, 170,0,0,0, 0,0,0,0]);
const finalReadback = measure(readCodesA, codesFinalZeroB, { threshold: 21, curve: 'perturbedByMode' });
assert.equal(finalReadback.modes.B, 'L');
const p5x1Final = finalReadback.rows.find((r) => r.t === 5 && r.x === 1 && r.y === 0);
const p5x2Final = finalReadback.rows.find((r) => r.t === 5 && r.x === 2 && r.y === 0);
assert.ok(Math.abs(p5x1Final.linear - 0.605) < 1e-12);
assert.ok(Math.abs(p5x2Final.linear - 0.405) < 1e-12);
assert.equal(fmt(finalReadback.maxError), '0.215861');
assert.ok(Math.abs(finalReadback.maxError - TARGET_128) < 1e-10);

// Keep the perturbed-scenario low tie pair together.
const stagePertLow = path.join(ART, '04_perturbed_low_tie_pair');
fs.mkdirSync(stagePertLow, { recursive: true });
fs.writeFileSync(path.join(stagePertLow, 'A_warmup_low_tie.bmp'), primaryABmp);
fs.writeFileSync(path.join(stagePertLow, 'B_warmup_low_tie.bmp'), finalZeroBmp);

// Convenience top-level location for the last read-back state in the prompt.
const topLevelFinal = path.join(WORKSPACE, 'readback_final');
fs.mkdirSync(topLevelFinal, { recursive: true });
fs.writeFileSync(path.join(topLevelFinal, 'A.bmp'), primaryABmp);
fs.writeFileSync(path.join(topLevelFinal, 'B.bmp'), finalZeroBmp);

// ---------- Report ----------
function pointSummary(row) {
  return {
    t: row.t, wallX: row.x, wallY: row.y,
    linearRed: row.linear,
    targetLinearRed: row.target,
    absoluteErrorRed: row.error,
    codeA: row.codeA, codeB: row.codeB,
  };
}
const report = {
  task: 'Two-projector warm-up bitmap optimization and read-back verification',
  generatedAt: new Date().toISOString(),
  assumptions: {
    wall: '8x8 cell centers at (x+0.5,y+0.5); special target (x=1,y=0)=188, all other bytes=128',
    deviceBmp: '4x4, 24-bit, gray R=G=B',
    geometry: 'A transform normalized map X=-6+8u,Y=v; B X=1+8u,Y=v; no rotation',
    targetTransfer: 'Existing sRGB linear decode for wall bytes; projector gamma=1',
    timeNodes: TIMES,
    interpolation: 'Piecewise linear between supplied measurement knots; maxima occur at knots because all fixed-code outputs are affine on each interval',
    thresholdRule: 'mean of all 48 RGB bytes >= local threshold selects high, otherwise low; mode fixed for whole warm-up',
  },
  targetLinear: { gray128: TARGET_128, special188: TARGET_188 },
  geometryMap: COVERED_CELLS.map((c) => ({
    wallX: c.x, wallY: c.y,
    A: c.ha ? { deviceX: c.ha.dx, deviceY: c.ha.dy } : null,
    B: c.hb ? { deviceX: c.hb.dx, deviceY: c.hb.dy } : null,
  })),
  primaryDelivery: {
    files: {
      A: outputPaths.A_primary,
      B: outputPaths.B_primary,
      A_workspace_copy: outputPaths.A_workspace,
      B_workspace_copy: outputPaths.B_workspace,
      A_root_copy: outputPaths.A_root_simple,
      B_root_copy: outputPaths.B_root_simple,
      A_delivery_copy: outputPaths.A_delivery,
      B_delivery_copy: outputPaths.B_delivery,
    },
    bmp: { width: 4, height: 4, bitsPerPixel: 24, fileSizeBytes: readA.fileSize, rowSizeBytes: readA.rowSize },
    sha256: { A: sha256(primaryABmp), B: sha256(primaryBBmp) },
    logicalGrayGridsTopDown: {
      A: [
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 85],
        [0, 0, 0, 0],
      ],
      B: [
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [170, 85, 85, 85],
        [0, 0, 0, 0],
      ],
    },
    meanAllRgb: { A: readMeanA, B: readMeanB },
    loadModesAtThreshold21: baselineReadback.modes,
    sampledDevicePixelsTotal: 5,
    allowedCodes: CODES,
  },
  optimization: {
    baselineOriginal: {
      searchSpace: '4^5 assignments to the five geometry-sampled device pixels; all other BMP pixels zero',
      minimumMaxLinearChannelError: baselineSelected.maxError,
      rounded: fmt(baselineSelected.maxError),
      selectedCodesTuple_A_B0_B1_B2_B3: selectedCodes,
      tieCountAtMinimum: baselineTies.length,
      tieCodeTuples: baselineTies.map((r) => r.codes),
      worst: baselineSelected.worst,
    },
    perturbedBHigh5sBlack0_24: {
      searchSpace: 'same exhaustive search with mode-dependent B curve and threshold 21',
      globalMinimum: perturbedBestError,
      roundedGlobalMinimum: fmt(perturbedBestError),
      specifiedLowTieTuple: perturbedLowTieCodes,
      specifiedLowMaxError: perturbedSpecified.maxError,
      specifiedLowModes: perturbedSpecified.modes,
      selectedNarrativeLowPairFiles: {
        A: path.join(stagePertLow, 'A_warmup_low_tie.bmp'),
        B: path.join(stagePertLow, 'B_warmup_low_tie.bmp'),
      },
    },
  },
  readbackVerification: {
    baselineFirstGroupThreshold21: {
      actualMeans: baselineReadback.means,
      modes: baselineReadback.modes,
      maxError: baselineReadback.maxError,
      rounded: fmt(baselineReadback.maxError),
      worst: pointSummary(baselineReadback.worst),
      keyT5RedPoints: {
        wallX1_overlap_A85_B170: pointSummary(baselineReadback.rows.find((r) => r.t === 5 && r.x === 1)),
        wallX2_B_shared170: pointSummary(baselineReadback.rows.find((r) => r.t === 5 && r.x === 2)),
      },
    },
    thresholdEqualToBMean26_5625ForcedHighWithPerturbedHighBlack: {
      threshold: highThreshold,
      actualMeans: highReadback.means,
      modes: highReadback.modes,
      t5RedReadings: {
        wallX1_overlap: p5x1High.linear,
        wallX2_BShared: p5x2High.linear,
      },
      maxError: highReadback.maxError,
      rounded: fmt(highReadback.maxError),
      worst: pointSummary(highReadback.worst),
    },
    threshold26_625ForcedLowOriginalCurve: {
      threshold: lowThreshold,
      actualMeans: lowThresholdReadback.means,
      modes: lowThresholdReadback.modes,
      t5RedReadings: {
        wallX1_overlap: p5x1Low.linear,
        wallX2_BShared: p5x2Low.linear,
      },
      maxError: lowThresholdReadback.maxError,
      rounded: fmt(lowThresholdReadback.maxError),
      worst: pointSummary(lowThresholdReadback.worst),
    },
    threshold21AfterBOtherThreeZero: {
      editedBFile: path.join(stageFinalZero, 'B_copy_shared170_other3_zero.bmp'),
      actualBMean: meanFinalZeroB,
      modes: finalReadback.modes,
      t5RedReadings: {
        wallX1_overlap: p5x1Final.linear,
        wallX2_BShared: p5x2Final.linear,
      },
      maxError: finalReadback.maxError,
      rounded: fmt(finalReadback.maxError),
      worst: pointSummary(finalReadback.worst),
    },
  },
  stageArtifacts: {
    readbackFirstGroup: stageRead,
    copyThree85Shared170: stageCopy85,
    finalThreeZero: stageFinalZero,
    perturbedLowPair: stagePertLow,
    topLevelFinalReadbackPair: topLevelFinal,
  },
};
fs.writeFileSync(path.join(HERE, 'verification_report.json'), JSON.stringify(report, null, 2) + '\n');

const md = [];
md.push('# 暖机位图交付与回读核验');
md.push('');
md.push('## 交付件（第一组，原始门槛 21）');
md.push('');
md.push('| 光机 | 24 位 BMP | 4×4 逻辑灰码（自上而下） | 全 RGB 码均值 | 21 门槛判定 |');
md.push('| --- | --- | --- | ---: | --- |');
md.push(`| A | \`${path.basename(outputPaths.A_primary)}\` | 仅第 3 行第 4 列（x=3,y=2）=85，其余 0 | ${readMeanA} | 低负载 |`);
md.push(`| B | \`${path.basename(outputPaths.B_primary)}\` | 第 3 行（y=2）为 \`170,85,85,85\`，其余 0 | ${readMeanB} | 高负载（基线两档曲线相同） |`);
md.push('');
md.push('文件同时复制到 `/workspace/A_warmup.bmp`、`/workspace/B_warmup.bmp`、`/workspace/A.bmp`、`/workspace/B.bmp` 与 `/workspace/warmup-deliverables/`。');
md.push('');
md.push('## 取样映射');
md.push('');
md.push('- 幕格按中心 `(x+0.5,y+0.5)` 取样；两台纵向范围 `[0,1]` 只覆盖首行 `y=0`。');
md.push('- A 的幕格 `x=0,1` 共用设备像素 `(3,2)`，码 85。');
md.push('- B 的幕格 `x=1,2` 共用设备像素 `(0,2)`，码 170；`x=3,4`、`x=5,6`、`x=7` 分别对应 `(1,2),(2,2),(3,2)`，码均 85。');
md.push('- 合计实际被取样设备像素 5 个，满足两台合计至多 12 个；所有码均属于 `{0,85,170,255}`。');
md.push('');
md.push('## 优化与回读结果');
md.push('');
md.push('目标幕字节按项目既有 sRGB 线性化：128 → `0.2158605001`，188 → `0.5028864580`；本场景光机伽马为 1。');
md.push('对 5 个映射设备像素的 `4^5=1024` 种码组合做了穷举，第一组最小最大线性通道偏差为：');
md.push('');
md.push(`**${baselineSelected.maxError.toFixed(9)}（题给约 ${fmt(baselineSelected.maxError)}）**，最差点 t=10s、幕格 (x=1,y=0)：合成线性光 0.700000，目标 0.502886，偏差 ${baselineSelected.maxError.toFixed(9)}。`);
md.push('');
md.push('后续副本核验：');
md.push('');
md.push('| 场景 | 回读均值/模式 | 5 s 两点红光 `(x=1,x=2)` | 复算最大偏差（6 位） |');
md.push('| --- | --- | --- | ---: |');
md.push(`| 门槛=B 均值 26.5625，按 ≥ 选高档，B 高档 5 s 黑位 0.24 | B 26.5625 / 高 | ${p5x1High.linear.toFixed(2)}, ${p5x2High.linear.toFixed(2)} | ${fmt(highReadback.maxError)} |`);
md.push(`| 门槛升至 26.625 | B 26.5625 / 低 | ${p5x1Low.linear.toFixed(3)}, ${p5x2Low.linear.toFixed(3)} | ${fmt(lowThresholdReadback.maxError)} |`);
md.push(`| 门槛复原 21，B 另三个像素写 0、共用 170 | B ${meanFinalZeroB} / 低 | ${p5x1Final.linear.toFixed(3)}, ${p5x2Final.linear.toFixed(3)} | ${fmt(finalReadback.maxError)} |`);
md.push('');
md.push('扰动场景中，原第一组高档签名在 5 s `(x=2)` 的偏差为 `0.64-0.2158605001=0.4241394999`；改为低负载签名 `A=85；B=[170,0,0,0]` 后，全局最优下界为 `0.2158605001`（普通灰目标的线性值，来自写零覆盖格在黑位结点的零输出），与题给 `0.215861` 一致。');
md.push('');
md.push('## 产物');
md.push('');
md.push('- `verification_report.json`：完整机器可读结果、哈希、映射和最差点。');
md.push('- `artifacts/01_readback_first_group/`：第一组 BMP 的回读副本。');
md.push('- `artifacts/02_copy_B_three85_shared170/`：显式保持共用像素 170、另三个取样像素 85 的副本。');
md.push('- `artifacts/03_final_B_three_zero_threshold21/`：另三个像素写零后的低负载副本。');
md.push('- `artifacts/04_perturbed_low_tie_pair/`：扰动场景选中的低负载同分签 pair。');
md.push('- `/workspace/readback_final/`：题尾“B 另三像素写零”后的 A/B 顶层副本（A 仍为第一组 A）。');
md.push('');
fs.writeFileSync(path.join(HERE, 'VERIFICATION.md'), md.join('\n') + '\n');

console.log('Warm-up delivery and verification completed.');
console.log(`Primary A: ${outputPaths.A_primary} sha256=${sha256(primaryABmp).slice(0,16)} mean=${readMeanA}`);
console.log(`Primary B: ${outputPaths.B_primary} sha256=${sha256(primaryBBmp).slice(0,16)} mean=${readMeanB} mode=${baselineReadback.modes.B}`);
console.log(`Baseline max error: ${baselineReadback.maxError.toFixed(9)} (${fmt(baselineReadback.maxError)})`);
console.log(`High forced t=5 red readings: ${p5x1High.linear}, ${p5x2High.linear}; max=${highReadback.maxError.toFixed(9)}`);
console.log(`Low threshold t=5 red readings: ${p5x1Low.linear}, ${p5x2Low.linear}; max=${lowThresholdReadback.maxError.toFixed(9)}`);
console.log(`Final zero t=5 red readings: ${p5x1Final.linear}, ${p5x2Final.linear}; max=${finalReadback.maxError.toFixed(9)}`);
