import {encodeBmp} from '../bitmap.js';

const safeName = (id) => String(id).replace(/[^\w一-龥.-]+/g, '_');

// 逐机指令文件（JSON + CSV 文本）。
export function commandArtifacts(order, plan) {
  const files = [];
  for (const device of order.devices) {
    const seq = plan.schedule?.[device.id] ?? plan.commands.filter((c) => c.device === device.id);
    const rawCmds = (Array.isArray(seq) && seq[0]?.timeMs != null && !seq[0]?.device)
      ? seq
      : plan.commands.filter((c) => c.device === device.id);
    const commands = rawCmds.map((c, i) => ({seq: i + 1, device: device.id, tickMs: c.tickMs ?? c.timeMs, timeMs: c.timeMs, image: c.image}));
    const json = {
      kind: 'reel-device-commands', version: 1,
      workorder: order.name, device: device.id, periodMs: order.T,
      maxCommands: order.maxCommands, transitionMs: device.transitionMs,
      refresh: device.refresh,
      commands,
    };
    files.push({path: `commands/commands-${safeName(device.id)}.json`, text: JSON.stringify(json, null, 2)});
    const csv = ['seq,device,tickMs,timeMs,image', ...commands.map((c) => `${c.seq},${c.device},${c.tickMs},${c.timeMs},${c.image}`)].join('\n') + '\n';
    files.push({path: `commands/commands-${safeName(device.id)}.csv`, text: csv});
  }
  return files;
}

// 下载逐机图：计划引用到的每个 (图, 机) 导出 BMP（沿用 encodeBmp 与设备位图尺寸）。
export function imageArtifacts(order, plan) {
  const files = [];
  const needed = new Map(); // deviceId -> Set(imageId)
  for (const cmd of plan.commands ?? []) {
    if (!needed.has(cmd.device)) needed.set(cmd.device, new Set());
    needed.get(cmd.device).add(cmd.image);
  }
  // 初始图也一并交付（开场稳态所需）。
  for (const d of order.devices) needed.get(d.id)?.add(order.initialByDevice[d.id]);
  for (const [deviceId, imageIds] of needed) {
    const device = order.devices.find((d) => d.id === deviceId);
    for (const imageId of imageIds) {
      const raster = order.frames[imageId]?.devices?.[deviceId];
      if (!raster) continue;
      const bytes = encodeBmp({width: raster.width, height: raster.height, pixels: raster.pixels});
      files.push({path: `images/${safeName(imageId)}__${safeName(deviceId)}.bmp`, bytes});
    }
  }
  return files;
}

const fmt = (x, n = 6) => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(n) : String(x));

export function planMarkdown(order, plan) {
  const lines = [];
  lines.push(`# 循环走片校样方案 · ${order.name}`);
  lines.push('');
  lines.push(`- 周期 T = **${order.T} ms**；每机最多 ${order.maxCommands} 次指令；每刻最多 ${order.maxImagesPerTick} 张图`);
  lines.push(`- 单照逐通道误差限（线性光）：R=${order.tolSolo[0]}, G=${order.tolSolo[1]}, B=${order.tolSolo[2]}`);
  lines.push('');
  if (!plan.ok) {
    lines.push('## 无解诊断');
    lines.push('');
    lines.push(`- 分支：**${plan.branch === 'solo_prefixes_all_dead' ? '单照区前缀全部失效' : '仍有前缀但不闭合'}**`);
    const d = plan.diagnosis;
    if (d) lines.push(`- ${d.reason ?? JSON.stringify(d, null, 2)}`);
    return lines.join('\n') + '\n';
  }
  lines.push('## 逐机指令（同刻两机一起生效）');
  lines.push('');
  lines.push('| 设备 | 序 | 时刻 ms | 图码 |');
  lines.push('| --- | --- | --- | --- |');
  for (const cmd of plan.commands) {
    const di = order.devices.findIndex((d) => d.id === cmd.device);
    const seq = plan.commands.filter((c) => c.device === cmd.device).indexOf(cmd) + 1;
    lines.push(`| ${cmd.device} | ${seq} | ${cmd.timeMs} | ${cmd.image} |`);
    void di;
  }
  lines.push('');
  lines.push(`- 单照守限：${plan.solo.ok ? '全部通过' : '存在违约'}`);
  if (!plan.solo.ok) for (const v of plan.solo.violations.slice(0, 20)) lines.push(`  - ${v.reason}`);
  lines.push(`- 闭环：码闭合=${plan.closure.codeClosed}，光闭合=${plan.closure.lightClosed}`);
  for (const d of plan.closure.perDevice) lines.push(`  - ${d.deviceId}: 末码 ${d.finalCode}（初码 ${d.initialCode}），最大光差 ${fmt(d.maxLightDiff, 9)}`);
  const opt = plan.camera?.optimal;
  if (opt) {
    lines.push('');
    lines.push('## 相机窗口最优放置（窗口 ≤ 一圈，可跨圈）');
    lines.push('');
    lines.push(`- 最优窗口：起点 **${opt.best.startMs} ms**，长度 **${opt.best.lengthMs} ms**（右端 ${opt.best.endMs} ms）`);
    lines.push(`- 各窗×搭接点×通道 实际/目标平均光最大绝对差 = **${fmt(opt.metric)}**`);
    if (opt.worst) lines.push(`- 最差点：${opt.worst.probeId} 通道 ${opt.worst.channel}（${'RGB'[opt.worst.channel]}），差 ${fmt(opt.worst.absDiff)}`);
  }
  if (plan.camera?.fixed) {
    lines.push('');
    lines.push(`## 工单固定相机窗口指标：${fmt(plan.camera.fixed.metric)}`);
  }
  return lines.join('\n') + '\n';
}

export function verdictMarkdown(order, verdict) {
  const lines = [`# 回读验单 · ${order.name}`, '', `**结论：${verdict.summary}**`, ''];
  if (verdict.firstAnomaly) {
    const a = verdict.firstAnomaly;
    lines.push('## 最早异常（拒验）');
    lines.push('');
    lines.push(`- 设备：**${a.device}**`);
    lines.push(`- 时间：**${a.timeMs} ms**`);
    lines.push(`- 原因（${a.code}）：${a.reason}`);
    lines.push('');
    lines.push(`共发现 ${verdict.anomalies.length} 条异常，按最早时间排序：`);
    for (const x of verdict.anomalies.slice(0, 30)) lines.push(`1. [${x.code}] ${x.device} @ ${x.timeMs}ms：${x.reason}`);
  } else {
    lines.push('## 实收计算');
    const a = verdict.actuals;
    lines.push('');
    lines.push('### 闭环');
    for (const d of a.closure.perDevice) lines.push(`- ${d.deviceId}: 末码 ${d.finalCode}/${d.initialCode}，码闭合=${d.codeClosed}，最大光差=${fmt(d.maxLightDiff, 9)}，光闭合=${d.lightClosed}`);
    lines.push('');
    lines.push('### 单照误差');
    lines.push(a.solo.ok ? '- 全程守限。' : `- ${a.solo.violations.length} 条违约（最早）：`);
    for (const v of a.solo.violations.slice(0, 10)) lines.push(`- ${v.reason}`);
    lines.push('');
    lines.push('### 曝光（∫线性光 dt，线性光·ms）');
    lines.push('| 点 | 覆盖机数 | R 曝光 | G 曝光 | B 曝光 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const e of a.exposure) {
      lines.push(`| ${e.probeId} | ${e.coverage} | ${fmt(e.channels[0].exposureLightMs, 1)} | ${fmt(e.channels[1].exposureLightMs, 1)} | ${fmt(e.channels[2].exposureLightMs, 1)} |`);
    }
    if (a.cameraOptimal) {
      lines.push('');
      lines.push(`### 实收轨迹相机最优窗口：${a.cameraOptimal.best.startMs}ms + ${a.cameraOptimal.best.lengthMs}ms，最大平均差 ${fmt(a.cameraOptimal.metric)}`);
    }
    if (verdict.missingReceipts.length) {
      lines.push('');
      lines.push(`### 漏收/漏指令 ${verdict.missingReceipts.length} 条（延续上次目标码，光继续演进）`);
      for (const m of verdict.missingReceipts) lines.push(`- ${m.device} @ ${m.timeMs}ms 图 ${m.image}`);
    }
    if (verdict.reasons.length) {
      lines.push('');
      lines.push('### 不签原因');
      for (const r of verdict.reasons) lines.push(`- ${r}`);
    }
  }
  return lines.join('\n') + '\n';
}
