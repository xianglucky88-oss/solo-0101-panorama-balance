import {byId, node} from './document.js';
import {showTable} from './table.js';
import {showDownloads} from './actions.js';
import {
  subtitleProofJob, PLANNED_ASSIGNMENT, SWAPPED_LEFT_ASSIGNMENT
} from '../domain/subtitle-proof.js';
import {
  identifyHeads, solveBurn, readbackReport, subtitleDeliveries,
  formatNumber, CHANNEL_LABEL
} from '../domain/subtitle.js';

const labelOf = (list, id) => list.find((item) => item.id === id)?.label ?? id;
const pointLabel = (job, id) => labelOf(job.points, id);
const headLabel = (job, id) => labelOf(job.heads, id);

function checkRows(job, checks) {
  return checks.map((check) => [
    headLabel(job, check.headId),
    pointLabel(job, check.pointId),
    CHANNEL_LABEL[check.channel] ?? check.channel,
    formatNumber(check.value),
    formatNumber(check.tolerance),
    formatNumber(check.actual),
    formatNumber(check.diff),
    check.ok ? '合格' : '超差'
  ]);
}

function renderIdentify(job, container, identification) {
  if (!identification.mapping) {
    showTable(container, ['读数头', '贴签', '闪图红读数', '候选型号', '结论'],
      job.heads.map((head) => [
        head.label, `贴${head.sticker}签`,
        job.flashes.map((flash) => formatNumber(head.readings[flash.id]?.R)).join(' / '),
        '—', identification.verdict
      ]));
    return;
  }
  const rows = job.heads.map((head) => {
    const modelId = identification.mapping[head.id];
    const model = job.models.find((item) => item.id === modelId);
    const readings = job.flashes.map((flash) => formatNumber(head.readings[flash.id]?.R)).join(' / ');
    const refs = job.flashes.map((flash) => formatNumber(model?.references[flash.id]?.R)).join(' / ');
    const labelCheck = head.sticker === model?.label ? '标签一致' : '贴签互换';
    return [head.label, `贴${head.sticker}签`, readings, `${model?.label ?? modelId}`, refs, labelCheck];
  });
  showTable(container, ['读数头', '贴签', '各闪图红读数', '辨认型号', '型号参考红', '贴签核对'], rows);
}

function renderPlan(job, container, downloads, result) {
  const rows = job.channels.map((channel) => {
    const codeId = result.solution.assignment[channel.id];
    const code = channel.codes.find((item) => item.id === codeId);
    const machine = job.machines.find((item) => item.id === channel.machine);
    return [machine?.label ?? channel.machine, channel.label,
      code?.label ?? codeId, code?.note ?? ''];
  });
  showTable(container, ['机器（逐机 BMP）', '格通道', '实烧码', '逐码增量说明'], rows);
  const files = subtitleDeliveries(job, result);
  showDownloads(downloads, files.map((file) => ({
    label: `下载 ${file.label} BMP · ${file.fileName}`,
    file: () => ({name: file.fileName, mime: 'image/bmp', bytes: file.bmp})
  })));
}

function renderChecks(job, container, checks) {
  showTable(container,
    ['头', '幕点', '线性通道', '目标', '容差', '未裁复算', '偏差', '结论'],
    checkRows(job, checks));
}

function renderReadback(job, container, report, title) {
  if (report.violations.length === 0) {
    container.replaceChildren(node('p', `${title}：${report.verdict}，逐头逐点逐通道均在容差内。`));
    return;
  }
  showTable(container,
    ['头', '幕点', '通道', '目标', '容差', '未裁复算', '偏差', '结论'],
    checkRows(job, report.violations));
}

export function mountSubtitle() {
  const job = subtitleProofJob();
  const verdict = byId('subtitle-verdict');
  const identifyBox = byId('subtitle-identify');
  const planBox = byId('subtitle-plan');
  const downloadsBox = byId('subtitle-downloads');
  const checksBox = byId('subtitle-checks');
  const readbackBox = byId('subtitle-readback');

  function runBaseline() {
    const identification = identifyHeads(job);
    verdict.textContent = `辨认：${identification.verdict}`;
    verdict.className = `verdict ${identification.status}`;
    renderIdentify(job, identifyBox, identification);
    const result = solveBurn(job, identification);
    if (!result.deliver) {
      verdict.textContent += `；烧录停交：${result.verdict}`;
      verdict.className = 'verdict mismatch';
      planBox.replaceChildren(node('p', `无解停交：${result.verdict}`));
      downloadsBox.replaceChildren();
      checksBox.replaceChildren();
      readbackBox.replaceChildren();
      return;
    }
    verdict.textContent += `；共用码：${result.verdict}（枚举 ${result.triedCount} 套，唯一解）`;
    verdict.className = 'verdict identified';
    renderPlan(job, planBox, downloadsBox, result);
    renderChecks(job, checksBox, result.solution.checks);
    const report = readbackReport(job, identification.mapping, PLANNED_ASSIGNMENT);
    renderReadback(job, readbackBox, report, '回读计划实烧码');
  }

  function runSwap() {
    const identification = identifyHeads(job);
    const report = readbackReport(job, identification.mapping, SWAPPED_LEFT_ASSIGNMENT);
    renderReadback(job, readbackBox, report, '回读对换后的左格码');
    const first = report.violations[0];
    verdict.textContent = first
      ? `模拟回读对换：${report.verdict} — ${headLabel(job, first.headId)}·${pointLabel(job, first.pointId)}·${CHANNEL_LABEL[first.channel]} 复算 ${formatNumber(first.actual)}，偏差 ${formatNumber(first.diff)}（容差 ${formatNumber(first.tolerance)}）`
      : `模拟回读对换：${report.verdict}`;
    verdict.className = 'verdict over';
  }

  byId('subtitle-run').addEventListener('click', runBaseline);
  byId('subtitle-swap').addEventListener('click', runSwap);
  runBaseline();
}
