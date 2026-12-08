import assert from 'node:assert/strict';

import {
  addressIndex,
  applyHomography,
  createPerspective,
  mapFoldSegment,
  sameFoldProjection
} from '../domain/fold/geometry.js';
import {
  evaluateSolution,
  solveFoldSelection,
  probeFoldCell
} from '../domain/fold/selection.js';
import {
  buildFoldBitmaps,
  encodeFoldBmp,
  probeFoldDevicePixel
} from '../domain/fold/raster.js';
import { mirrorProof, twoMachineProof } from '../domain/fold/proofs.js';

let passed = 0;
function check(name, test) {
  test();
  passed += 1;
  console.log(`OK fold-${name}`);
}

function luminance(bitmap, x, y) {
  const offset = (y * bitmap.width + x) * 3;
  return (bitmap.pixels[offset] + bitmap.pixels[offset + 1] + bitmap.pixels[offset + 2]) / 3;
}

check('integer-boundary-half-open', () => {
  assert.equal(addressIndex(0, 4), 0);
  assert.equal(addressIndex(2, 4), 2);
  assert.equal(addressIndex(2.000000001, 4), 2);
  assert.equal(addressIndex(4, 4), null);
  assert.equal(addressIndex(-0.000000001, 4), 0);
});

check('mirror-perspective-is-finite-and-accepted', () => {
  const pairs = [
    { from: [4, 0], to: [0, 0] },
    { from: [0, 0], to: [4, 0] },
    { from: [0, 4], to: [4, 4] },
    { from: [4, 4], to: [0, 4] }
  ];
  const perspective = createPerspective(pairs);
  const mapped = applyHomography(perspective.deviceToPanel, [2.5, 2.5]);
  assert.ok(Math.abs(mapped[0] - 1.5) < 1e-9, `镜像映射结果异常 ${mapped}`);
  assert.ok(Math.abs(mapped[1] - 2.5) < 1e-9);
});

check('two-machine-initial-picks-a-right', () => {
  const input = twoMachineProof();
  const result = solveFoldSelection(input);
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.totalCost, 2);
  assert.deepEqual(result.choicesByGroup, { 甲: '甲-R', 乙: '乙-L' });
  assert.deepEqual(result.sequence, ['甲-R', '乙-L']);

  const aLeft = input.devices[0].records[0];
  const bLeft = input.devices[1].records[0];
  const leftOnly = evaluateSolution([aLeft, bLeft], input);
  assert.equal(leftOnly.cost, 0);
  assert.deepEqual(leftOnly.missing, ['R:1:1']);
  assert.equal(leftOnly.ok, false);
});

check('two-machine-remove-a-right-picks-b-right', () => {
  const input = twoMachineProof({ includeARight: false });
  const result = solveFoldSelection(input);
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.totalCost, 5);
  assert.deepEqual(result.choicesByGroup, { 甲: '甲-L', 乙: '乙-R' });
});

check('two-machine-equal-cost-lexicographic-device-panel-sequence', () => {
  const input = twoMachineProof({ bRightCost: 2 });
  const result = solveFoldSelection(input);
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.totalCost, 2);
  assert.deepEqual(result.choicesByGroup, { 甲: '甲-L', 乙: '乙-R' });
  assert.deepEqual(result.sequence, ['甲-L', '乙-R']);

  const aLeft = input.devices[0].records[0];
  const aRight = input.devices[0].records[1];
  const bLeft = input.devices[1].records[0];
  const bRight = input.devices[1].records[1];
  const swapped = evaluateSolution([aRight, bLeft], input);
  const preferred = evaluateSolution([aLeft, bRight], input);
  assert.equal(swapped.cost, 2);
  assert.equal(preferred.cost, 2);
  assert.equal(swapped.missing.length, 0);
  assert.equal(preferred.missing.length, 0);
});

check('mirror-proof-four-records-and-complete-fourth-signs', () => {
  const proof = mirrorProof();
  const { input, candidates } = proof;

  const leftPerspective = createPerspective(candidates.L0.corners.map(p => ({ from: p.device, to: p.panel })));
  const r1Perspective = createPerspective(candidates.R1.corners.map(p => ({ from: p.device, to: p.panel })));
  const leftFold = mapFoldSegment(leftPerspective, input.panels[0].foldEdge);
  const r1Fold = mapFoldSegment(r1Perspective, input.panels[1].foldEdge);
  assert.equal(sameFoldProjection(leftFold, r1Fold), true);

  const r3 = evaluateSolution([candidates.L0, candidates.R3], input);
  assert.deepEqual(r3.missing, ['R:5:3']);
  assert.equal(r3.contentions.length, 0);

  const r2 = evaluateSolution([candidates.L0, candidates.R2], input);
  assert.equal(r2.missing.length, 0);
  const contest = r2.contentions.find(c => c.deviceId === 'P' && c.pixel.x === 2 && c.pixel.y === 3);
  assert.ok(contest, '应报告 (2,3) 设备像素中心争用');
  assert.deepEqual(contest.panels.sort(), ['L', 'R']);
  assert.deepEqual(contest.claims.find(c => c.panelId === 'L').cell, { x: 4, y: 3 });
  assert.deepEqual(contest.claims.find(c => c.panelId === 'R').cell, { x: 1, y: 2 });
  assert.equal(contest.reason, 'fold-projection-mismatch');

  const complete = evaluateSolution([candidates.L0, candidates.R4], input);
  assert.equal(complete.ok, true);
  assert.equal(complete.foldMismatches.length, 0);
  assert.equal(complete.foldContests.length, 8);
  assert.ok(complete.foldContests.every(c => c.ownerPanelId === 'L'));

  const result = solveFoldSelection(input);
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.sequence.at(-1), candidates.R4.id);
  assert.equal(result.totalCost, 4);

  const fullBitmaps = buildFoldBitmaps(input, result);
  const fullBitmap = fullBitmaps[0];
  assert.equal(fullBitmap.width, 13);
  for (const x of [5, 6, 7]) assert.ok(luminance(fullBitmap, x, 3) > 200, `全达标校样跨折亮条在 x=${x} 断开`);
  const fullBmp = encodeFoldBmp(fullBitmap);
  assert.deepEqual([...fullBmp.slice(0, 2)], [66, 77]);
  assert.equal(new DataView(fullBmp.buffer).getInt32(18, true), 13);
});

check('literal-registration-shape-accepts-one-to-four-per-panel', () => {
  const proof = mirrorProof();
  const literalInput = {
    version: 1,
    panels: proof.input.panels,
    required: proof.input.required,
    targets: proof.input.targets,
    devices: [{
      id: 'P', order: 0, width: 13, height: 8,
      registrations: [
        { panel: 'L', candidates: [proof.candidates.L0] },
        { panel: 'R', candidates: [proof.candidates.R1, proof.candidates.R2, proof.candidates.R3, proof.candidates.R4] }
      ]
    }]
  };
  const result = solveFoldSelection(literalInput);
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.groups.length, 2);
  assert.equal(result.sequence.at(-1), proof.candidates.R4.id);

  const fiveCandidates = {
    ...literalInput,
    devices: [{
      ...literalInput.devices[0],
      registrations: [
        { panel: 'L', candidates: [proof.candidates.L0] },
        { panel: 'R', candidates: Array.from({ length: 5 }, (_, i) => ({ ...proof.candidates.R4, id: `too-many-${i}` })) }
      ]
    }]
  };
  assert.throws(() => solveFoldSelection(fiveCandidates), /1–4/);
});

check('mirror-proof-remove-far-requirement-third-record-signs', () => {
  const proof = mirrorProof({ includeFarRequirement: false });
  const result = solveFoldSelection(proof.input);
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.sequence.at(-1), proof.candidates.R3.id);
  assert.equal(result.totalCost, 3);

  const cell = probeFoldCell(proof.input, result, 'R', 2, 3);
  assert.deepEqual(cell.pixel, { x: 10, y: 3 });

  const bitmaps = buildFoldBitmaps(proof.input, result);
  assert.equal(bitmaps.length, 1);
  const bitmap = bitmaps[0];
  assert.equal(bitmap.width, 13);
  assert.equal(bitmap.height, 8);
  const bmp = encodeFoldBmp(bitmap);
  assert.deepEqual([...bmp.slice(0, 2)], [66, 77]);
  assert.equal(new DataView(bmp.buffer).getInt32(18, true), 13);
  assert.equal(new DataView(bmp.buffer).getInt32(22, true), 8);
  assert.equal(bmp.length, 54 + 40 * 8);

  // 跨折细亮条在实收位图上越过折线：折线像素归登记靠前的左片，两侧仍亮。
  for (const x of [5, 6, 7, 8]) assert.ok(luminance(bitmap, x, 3) > 200, `跨折亮条在 x=${x} 断开`);
  const foldProbe = probeFoldDevicePixel(proof.input, result, 'P', 6, 3);
  assert.equal(foldProbe.ownerPanelId, 'L');
  assert.equal(foldProbe.allowedFold, true);
  assert.deepEqual(foldProbe.rgb, [255, 244, 190]);
  const rightProbe = probeFoldDevicePixel(proof.input, result, 'P', 7, 3);
  assert.equal(rightProbe.ownerPanelId, 'R');
  assert.deepEqual(rightProbe.rgb, [255, 244, 190]);
});

check('no-device-combination-is-distinguished-from-global-gap', () => {
  const degenerateInput = {
    version: 1,
    panels: [{ id: 'L', order: 0, cols: 4, rows: 4 }],
    required: [{ panel: 'L', x: 1, y: 1 }],
    devices: [{
      id: '甲', order: 0, width: 4, height: 4,
      records: [{
        id: 'bad-corner', device: '甲', panel: 'L', cost: 0,
        corners: [
          { device: [0, 0], panel: [0, 0] },
          { device: [1, 0], panel: [1, 0] },
          { device: [2, 0], panel: [2, 0] },
          { device: [0, 1], panel: [0, 1] }
        ]
      }]
    }]
  };
  const bad = solveFoldSelection(degenerateInput);
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 'no-device-combination');
  assert.equal(bad.invalidGroups[0].groupId, '甲');
  assert.match(bad.invalidGroups[0].errors[0].error, /退化|共线|不可逆|四个四角/);

  const gapInput = {
    version: 1,
    panels: [{ id: 'L', order: 0, cols: 4, rows: 4 }],
    required: [{ panel: 'L', x: 3, y: 1 }],
    devices: [{
      id: '乙', order: 0, width: 4, height: 4,
      records: [{
        id: 'projects-beyond-frame', device: '乙', panel: 'L', cost: 0,
        corners: [
          { device: [0, 0], panel: [0, 0] },
          { device: [8, 0], panel: [4, 0] },
          { device: [8, 4], panel: [4, 4] },
          { device: [0, 4], panel: [0, 4] }
        ]
      }]
    }]
  };
  const gap = solveFoldSelection(gapInput);
  assert.equal(gap.ok, false);
  assert.equal(gap.status, 'coverage-incomplete');
  assert.deepEqual(gap.missing, ['L:3:1']);
});

check('contention-only-no-solution-reports-device-panels-and-cells', () => {
  const proof = mirrorProof();
  const input = {
    ...proof.input,
    groups: [
      { id: 'L-record', candidates: [proof.candidates.L0] },
      { id: 'R-record', candidates: [proof.candidates.R2] }
    ]
  };
  const result = solveFoldSelection(input);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'contention');
  const contest = result.contentions.find(c => c.pixel.x === 2 && c.pixel.y === 3);
  assert.ok(contest);
  assert.equal(contest.deviceId, 'P');
  assert.deepEqual(contest.panels, ['L', 'R']);
  assert.deepEqual(contest.claims.map(c => `${c.panelId}:${c.cell.x},${c.cell.y}`).sort(), ['L:4,3', 'R:1,2']);
});

console.log(`\n${passed} 组折幕选装检查全部通过`);
