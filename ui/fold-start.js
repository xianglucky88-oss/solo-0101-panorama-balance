import { mirrorProof, twoMachineProof } from '../domain/fold/proofs.js';
import { solveFoldSelection } from '../domain/fold/selection.js';
import {
  buildFoldBitmaps,
  bitmapToRgba,
  encodeFoldBmp,
  probeFoldDevicePixel
} from '../domain/fold/raster.js';
import { drawPixels } from './preview.js';
import { showDownloads } from './actions.js';

const source = document.getElementById('source');
const status = document.getElementById('status');
const previews = document.getElementById('previews');
const probe = document.getElementById('probe');
const diagnostics = document.getElementById('diagnostics');
const summary = document.getElementById('summary');
const downloads = document.getElementById('downloads');

let current = null;

function setSample(value) {
  source.value = JSON.stringify(value, null, 2);
  render();
}

function renderResult(input, result) {
  previews.replaceChildren();
  downloads.replaceChildren();
  summary.replaceChildren();
  probe.textContent = '点击位图像素中心进行点测。';

  if (!result.ok) {
    status.textContent = `无解：${result.status} — ${result.reason ?? '未找到合格组合'}`;
    status.style.color = '#ff8a8a';
    diagnostics.textContent = JSON.stringify(result, null, 2);
    return;
  }

  status.style.color = '#8ee6a8';
  status.textContent = `已签选 ${result.sequence.length} 份记录，总复测代价 ${result.totalCost}。`;
  diagnostics.textContent = JSON.stringify({
    status: result.status,
    totalCost: result.totalCost,
    sequence: result.sequence,
    choicesByGroup: result.choicesByGroup,
    foldContests: result.foldContests.map(c => ({
      deviceId: c.deviceId,
      pixel: c.pixel,
      panels: c.panels,
      ownerPanelId: c.ownerPanelId
    }))
  }, null, 2);

  const line = document.createElement('p');
  line.className = 'probe-line';
  line.textContent = `备选序列：${result.sequence.join(' → ')}`;
  summary.append(line);
  for (const item of result.selections) {
    const row = document.createElement('p');
    row.className = 'probe-line';
    row.textContent = `设备 ${item.deviceId} / 幕片 ${item.panelId}：${item.id}，复测代价 ${item.cost}`;
    summary.append(row);
  }

  const bitmaps = buildFoldBitmaps(input, result);
  current = { input, result, bitmaps };

  for (const bitmap of bitmaps) {
    const box = document.createElement('div');
    box.className = 'fold-bitmap';
    const title = document.createElement('h3');
    title.textContent = `${bitmap.id} 设备位图 ${bitmap.width}×${bitmap.height}；按像素中心归片 ${bitmap.assignedPixels} 点，其中折线裁决 ${bitmap.foldAssignedPixels} 点`;
    const canvas = document.createElement('canvas');
    canvas.className = 'fold-canvas';
    canvas.setAttribute('aria-label', `${bitmap.id} 折幕设备位图，点击取样`);
    drawPixels(canvas, bitmapToRgba(bitmap));
    canvas.style.width = `${Math.min(bitmap.width * 12, 560)}px`;
    canvas.style.maxWidth = '100%';
    canvas.style.height = 'auto';
    canvas.addEventListener('click', event => {
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(bitmap.width - 1, Math.floor((event.clientX - rect.left) / rect.width * canvas.width)));
      const y = Math.max(0, Math.min(bitmap.height - 1, Math.floor((event.clientY - rect.top) / rect.height * canvas.height)));
      const reading = probeFoldDevicePixel(current.input, current.result, bitmap.id, x, y);
      const cell = reading.cell ? `(${reading.cell.x}, ${reading.cell.y})` : '无地址';
      probe.textContent = `设备 ${bitmap.id} 像素 (${x}, ${y})，中心 (${reading.center[0]}, ${reading.center[1]}) → 幕片 ${reading.ownerPanelId ?? '无归属'}，格 ${cell}，取图 RGB ${reading.rgb.join(' / ')}${reading.allowedFold ? '；折线中心，归登记靠前片' : ''}`;
    });
    box.append(title, canvas);
    previews.append(box);
  }

  showDownloads(downloads, bitmaps.map(bitmap => ({
    label: `下载 ${bitmap.id} BMP`,
    file: () => ({
      name: `fold-${bitmap.id}.bmp`,
      mime: 'image/bmp',
      bytes: encodeFoldBmp(bitmap)
    })
  })));
}

function render() {
  try {
    const input = JSON.parse(source.value);
    const result = solveFoldSelection(input);
    renderResult(input, result);
  } catch (error) {
    current = null;
    status.style.color = '#ff8a8a';
    status.textContent = `素材或选装计算失败：${error.message}`;
    diagnostics.textContent = error.stack ?? error.message;
    previews.replaceChildren();
    downloads.replaceChildren();
    summary.replaceChildren();
  }
}

document.getElementById('apply').addEventListener('click', render);
document.getElementById('sample-mirror').addEventListener('click', () => setSample(mirrorProof().input));
document.getElementById('sample-relaxed').addEventListener('click', () => setSample(mirrorProof({ includeFarRequirement: false }).input));
document.getElementById('sample-two').addEventListener('click', () => setSample(twoMachineProof()));

setSample(mirrorProof().input);
