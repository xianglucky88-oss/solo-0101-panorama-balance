import { encodeBmp } from '../bitmap.js';
import { cellAddress, applyHomography } from './geometry.js';
import { evaluateSolution, normalizeProblem, normalizeCandidate } from './selection.js';

export { encodeBmp as encodeFoldBmp };

function panelTargetBytes(input, panel) {
  const direct = panel.raw?.rgb ?? input.panelRgb?.[panel.id] ?? input.rgbByPanel?.[panel.id];
  if (Array.isArray(direct)) return Uint8Array.from(direct);
  if (Array.isArray(input.targets)) {
    const target = input.targets.find(t => String(t.panel ?? t.panelId) === panel.id);
    if (target && Array.isArray(target.rgb)) return Uint8Array.from(target.rgb);
  }
  return null;
}

function mappingForOwner(evaluation, deviceId, panelId) {
  return evaluation.chosen
    .filter(candidate => candidate.deviceId === deviceId && candidate.valid)
    .flatMap(candidate => candidate.mappings)
    .find(mapping => mapping.panelId === panelId && mapping.perspective);
}

// 按设备像素中心归片取图：每个设备像素中心经所签透视映回幕片格，
// 整数边界归从该整数开始的格；折线争用已由 selection 的规则裁决。
export function buildFoldBitmaps(input, selection) {
  const context = normalizeProblem(input);
  const rawChosen = Array.isArray(selection)
    ? selection
    : (selection.selections ?? selection.chosen ?? []);
  const chosen = rawChosen.map((c, i) =>
    c.mappings && Array.isArray(c.mappings) ? c : normalizeCandidate(c, context, i));
  const evaluation = evaluateSolution(chosen, input);
  const bitmaps = [];

  for (const device of context.devices) {
    const pixels = new Uint8Array(device.width * device.height * 3);
    const ownerMap = evaluation.ownership.get(device.id) ?? new Map();
    const targetCache = new Map();
    let assignedPixels = 0;
    let foldAssignedPixels = 0;

    for (let y = 0; y < device.height; y += 1) {
      for (let x = 0; x < device.width; x += 1) {
        const owner = ownerMap.get(`${x},${y}`);
        const panelId = owner?.ownerPanelId;
        if (!panelId) continue;
        const panel = context.panelsById.get(panelId);
        const mapping = mappingForOwner(evaluation, device.id, panelId);
        if (!panel || !mapping) continue;

        let point;
        try {
          point = applyHomography(mapping.perspective.deviceToPanel, [x + 0.5, y + 0.5]);
        } catch {
          continue;
        }
        const cell = cellAddress(point, panel.cols, panel.rows);
        if (!cell) continue;
        let target = targetCache.get(panelId);
        if (!target) {
          target = panelTargetBytes(input, panel);
          targetCache.set(panelId, target);
        }
        const offset = (y * device.width + x) * 3;
        if (target) {
          const sourceOffset = (cell.y * panel.cols + cell.x) * 3;
          if (sourceOffset + 2 < target.length) {
            pixels[offset] = target[sourceOffset];
            pixels[offset + 1] = target[sourceOffset + 1];
            pixels[offset + 2] = target[sourceOffset + 2];
          }
        }
        // 没有目标素材时保持黑位；归片关系仍由 assignedPixels/probe 报告。
        assignedPixels += 1;
        if (owner.allowedFold) foldAssignedPixels += 1;
      }
    }

    bitmaps.push({
      id: device.id,
      width: device.width,
      height: device.height,
      pixels,
      assignedPixels,
      foldAssignedPixels
    });
  }
  return bitmaps;
}

export function bitmapToRgba(bitmap) {
  const rgba = new Uint8ClampedArray(bitmap.width * bitmap.height * 4);
  for (let i = 0; i < bitmap.width * bitmap.height; i += 1) {
    rgba[i * 4] = bitmap.pixels[i * 3];
    rgba[i * 4 + 1] = bitmap.pixels[i * 3 + 1];
    rgba[i * 4 + 2] = bitmap.pixels[i * 3 + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { width: bitmap.width, height: bitmap.height, rgba };
}

// 点测设备位图上的一个像素中心，返回所签对应、归属幕片和取图颜色。
export function probeFoldDevicePixel(input, selection, deviceId, x, y) {
  const context = normalizeProblem(input);
  const device = context.devicesById.get(deviceId);
  if (!device) throw new Error(`未知设备 ${deviceId}`);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= device.width || y >= device.height) {
    throw new Error(`设备像素坐标超出 ${deviceId} 画幅`);
  }
  const rawChosen = Array.isArray(selection) ? selection : (selection.selections ?? selection.chosen ?? []);
  const chosen = rawChosen.map((c, i) => c.mappings && Array.isArray(c.mappings) ? c : normalizeCandidate(c, context, i));
  const evaluation = evaluateSolution(chosen, input);
  const owner = evaluation.ownership.get(deviceId)?.get(`${x},${y}`);
  if (!owner?.ownerPanelId) {
    return { deviceId, pixel: { x, y }, center: [x + 0.5, y + 0.5], ownerPanelId: null, cell: null, rgb: [0, 0, 0] };
  }
  const panel = context.panelsById.get(owner.ownerPanelId);
  const mapping = mappingForOwner(evaluation, deviceId, owner.ownerPanelId);
  const point = applyHomography(mapping.perspective.deviceToPanel, [x + 0.5, y + 0.5]);
  const cell = cellAddress(point, panel.cols, panel.rows);
  const target = panelTargetBytes(input, panel);
  let rgb = [0, 0, 0];
  if (target && cell) {
    const offset = (cell.y * panel.cols + cell.x) * 3;
    rgb = [target[offset], target[offset + 1], target[offset + 2]];
  }
  return {
    deviceId,
    pixel: { x, y },
    center: [x + 0.5, y + 0.5],
    ownerPanelId: owner.ownerPanelId,
    allowedFold: Boolean(owner.allowedFold),
    cell,
    mapped: point,
    rgb
  };
}

export function createCrossFoldStripTargets(panels, stripRow = 3, thickness = 1) {
  const targets = new Map();
  for (const panel of panels) {
    const rgb = new Array(panel.cols * panel.rows * 3).fill(18);
    for (let y = stripRow; y < Math.min(panel.rows, stripRow + thickness); y += 1) {
      for (let x = 0; x < panel.cols; x += 1) {
        const offset = (y * panel.cols + x) * 3;
        rgb[offset] = 255;
        rgb[offset + 1] = 244;
        rgb[offset + 2] = 190;
      }
    }
    targets.set(panel.id, rgb);
  }
  return [...targets.entries()].map(([panel, rgb]) => ({ panel, rgb }));
}
