function num(value, digits = 6) {
  if (value == null || !Number.isFinite(value)) return '-';
  const abs = Math.abs(value);
  if (abs !== 0 && (abs < 1e-6 || abs >= 1e6)) return value.toExponential(3);
  return Number(value.toFixed(digits)).toString();
}

function stateText(states, ids) {
  if (!states) return '-';
  return ids.map((id) => `${id}=${states[id] === 1 ? '开' : '关'}`).join('，');
}

function pointText(p) { return `(${p.x},${p.y})`; }

function constraintRow(r) {
  return `| ${r.zoneKind === 'avoid' ? '避扰' : '救援'} | ${r.zoneId} | ${pointText(r.point)} | c${r.channel} | ${num(r.target)} | ${num(r.predicted)} | ${num(r.deviation)} | ${num(r.tolerance)} | ${r.ok ? '通过' : '越限'} |`;
}

export function formatRescueMarkdown(analysis, options = {}) {
  const { plan, acceptance, overall } = analysis;
  const ticket = options.ticket ?? null;
  const backupIds = ticket?.backups?.map((b) => b.id) ?? acceptance?.classification?.map((c) => c.machineId) ?? [];
  const lines = [];
  lines.push('# 拼幕备机救援签收报告');
  lines.push('');
  lines.push(`## 最终结论：${overall.decision}`);
  lines.push('');
  lines.push(`- 判定码：\`${overall.verdict}\``);
  lines.push(`- 可签收：${overall.signable ? '是' : '否'}`);
  if (overall.primaryStage) lines.push(`- 阻断阶段：${overall.primaryStage}`);
  if (options.generatedAt) lines.push(`- 生成时间：${options.generatedAt}`);
  lines.push('');

  lines.push('## 1. 最优开机与烧码方案');
  lines.push('');
  if (!plan || plan.status === 'accepted-only') {
    lines.push('本次仅运行实交 BMP 与旁测验收，未重新输出规划方案。');
    lines.push('');
  } else if (plan.status === 'no-plan') {
    lines.push('**无可行方案：保留工单固定的原机状态，不开启任何计划外备机。**');
    lines.push('');
    lines.push('### 排除全部许可组合的幕点约束核心');
    lines.push('');
    lines.push('| 区域 | 约束 | 幕点 | 通道 | 目标 | 允许区间 | 限差 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const c of plan.unsatCore ?? []) {
      lines.push(`| ${c.zoneKind === 'avoid' ? '避扰' : '救援'} | ${c.zoneId} | ${pointText(c.point)} | c${c.channel} | ${num(c.target)} | [${num(c.allowedInterval[0])}, ${num(c.allowedInterval[1])}] | ${num(c.tolerance)} |`);
    }
    lines.push('');
    lines.push(`最小核心含 ${plan.unsatCore?.length ?? 0} 条逐通道幕点约束；删除其中任一条后仍需重新求解，本报告给出的是删除法得到的极小不可行核心。`);
  } else {
    lines.push(`- 计划开启备机数（第一目标）：**${plan.objective.activeBackupCount}**`);
    lines.push(`- 救援区最大通道偏差（第二目标）：**${num(plan.objective.maxRescueDeviation)}**`);
    lines.push(`- 最优开关组合：${stateText(plan.switchStates, backupIds)}`);
    lines.push(`- 方案编号：${plan.configurationId ?? '-'}`);
    lines.push('');
    lines.push('### 逐机烧录码（仅列共享变量/已分配变量）');
    lines.push('');
    lines.push('| 备机 | 设备像素 | 通道 | 码值 | 投影到的幕点 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const group of plan.sharedPixels ?? []) {
      lines.push(`| ${group.backupId} | (${group.deviceX},${group.deviceY}) | c${group.channel} | ${group.code} | ${group.wallPoints.map(pointText).join('、')} |`);
    }
    for (const [backupId, assignments] of Object.entries(plan.codeAssignments ?? {})) {
      for (const [key, code] of Object.entries(assignments)) {
        const [dx, dy, channel] = key.split('|');
        const shared = (plan.sharedPixels ?? []).find((g) => g.backupId === backupId && g.deviceX === Number(dx) && g.deviceY === Number(dy) && g.channel === Number(channel));
        if (shared) continue;
        lines.push(`| ${backupId} | (${dx},${dy}) | c${channel} | ${code} | （单幕点或放行变量） |`);
      }
    }
    lines.push('');
    const failed = (plan.constraintResults ?? []).filter((r) => !r.ok);
    lines.push(`### 工单逐通道核验：${(plan.constraintResults ?? []).length} 项，越限 ${failed.length} 项`);
    lines.push('');
    if ((plan.constraintResults ?? []).length) {
      lines.push('| 区域 | 区域ID | 幕点 | 通道 | 目标 | 预测 | 偏差 | 限差 | 结果 |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
      const rows = [...(plan.constraintResults ?? [])].sort((a, b) => b.deviation - a.deviation).slice(0, 50);
      for (const r of rows) lines.push(constraintRow(r));
      if (plan.constraintResults.length > rows.length) lines.push(`| … | 仅显示偏差最大的 ${rows.length} 项，完整结果见 report.json | | | | | | | |`);
    }
  }
  lines.push('');

  if (acceptance) {
    lines.push('## 2. 实交 BMP 与原机固定状态核验');
    lines.push('');
    for (const original of acceptance.originalStates ?? []) {
      lines.push(`- 原机 ${original.id}：工单固定状态=${original.state === 'on' ? '仍亮（使用原位图）' : '关闭（无光）'}，原位图${original.hasBitmap ? '已加载' : '缺失'}。`);
    }
    const audit = acceptance.deliveryAudit;
    if (!audit) {
      lines.push('未执行实交 BMP 核验。');
    } else {
      lines.push(`- 放行规则与零码规则：${audit.ok ? '通过' : '不通过'}`);
      for (const panel of audit.panels ?? []) {
        lines.push(`- ${panel.id}：${panel.width}×${panel.height}，${panel.bytes} 字节像素，非法通道 ${panel.illegalCount}`);
      }
      for (const error of audit.errors ?? []) {
        lines.push(`- ❌ [${error.code}] ${error.message}`);
        for (const item of (error.items ?? []).slice(0, 20)) {
          lines.push(`  - (${item.x},${item.y}) c${item.channel} code=${item.code}：${item.reason}${item.allowedCodes ? `；许可 ${item.allowedCodes.join('/')}` : ''}`);
        }
      }
    }
    lines.push('');

    lines.push('## 3. 同步旁测与开关解释');
    lines.push('');
    lines.push(`- 枚举机器开关组合：${acceptance.totalSwitchCombinations ?? '-'} 套`);
    lines.push(`- 同时符合全部旁测的相容开法：**${acceptance.compatibleCount ?? 0}** 套`);
    lines.push('');
    if ((acceptance.classification ?? []).length) {
      lines.push('### 必开 / 必关 / 不可分辨');
      lines.push('');
      lines.push('| 机器 | 结论 | 相容开数 | 相容关数 | 可复核开法 | 可复核关法 |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      for (const c of acceptance.classification) {
        lines.push(`| ${c.machineId} | ${c.label} | ${c.compatibleOnCount} | ${c.compatibleOffCount} | ${c.onWitness ? `${c.onWitness.configurationId}：${stateText(c.onWitness.switchStates, backupIds)}` : '无'} | ${c.offWitness ? `${c.offWitness.configurationId}：${stateText(c.offWitness.switchStates, backupIds)}` : '无'} |`);
      }
      lines.push('');
    }

    if (acceptance.measurementCore?.length) {
      lines.push('### 旁测无解释：足以排除所有实收启停解释的旁测项');
      lines.push('');
      lines.push('| 旁测ID | 幕点 | 通道 | 登记闭区间/精确读数 |');
      lines.push('| --- | --- | --- | --- |');
      for (const m of acceptance.measurementCore) {
        const interval = m.exact && m.low === m.high ? `${num(m.low)}（精确）` : `[${num(m.low)}, ${num(m.high)}]`;
        lines.push(`| ${m.id} | ${pointText(m.point)} | c${m.channel} | ${interval} |`);
      }
      if (acceptance.minimumMeasurementCore && acceptance.minimumMeasurementCore.length !== acceptance.measurementCore.length) {
        lines.push('');
        lines.push(`最小基数核心另有 ${acceptance.minimumMeasurementCore.length} 项：${acceptance.minimumMeasurementCore.map((m) => m.id).join('、')}。`);
      }
      lines.push('');
      lines.push('结论：旁测合起来无解释，按规则**拒验**。');
      lines.push('');
    }

    if ((acceptance.compatibleConfigurations ?? []).length) {
      lines.push('### 全部旁测相容开法');
      lines.push('');
      lines.push('| 配置 | 开关状态 | 救援最大偏差 | 画区越限数 |');
      lines.push('| --- | --- | --- | --- |');
      for (const c of acceptance.compatibleConfigurations) {
        lines.push(`| ${c.configurationId} | ${stateText(c.switchStates, backupIds)} | ${num(c.maxRescueDeviation)} | ${c.violationCount} |`);
      }
      lines.push('');
    }

    if ((acceptance.holdItems ?? []).length) {
      lines.push('## 4. 暂缓确认证据');
      lines.push('');
      lines.push('以下相容开法会使画区越限；按规则留下开法、幕点和通道，暂缓签收：');
      lines.push('');
      lines.push('| 开法 | 区域 | 幕点 | 通道 | 目标 | 预测 | 偏差 | 限差 | 超出 |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
      for (const h of acceptance.holdItems) {
        lines.push(`| ${h.configurationId} ${stateText(h.switchStates, backupIds)} | ${h.zoneKind === 'avoid' ? '避扰' : '救援'} ${h.zoneId} | ${pointText(h.point)} | c${h.channel} | ${num(h.target)} | ${num(h.predicted)} | ${num(h.deviation)} | ${num(h.tolerance)} | ${num(h.excess)} |`);
      }
      lines.push('');
    }

    if (acceptance.verdict === 'signed') {
      lines.push('## 4. 签收依据');
      lines.push('');
      lines.push('实交 BMP 的像素/通道码值均在工单放行域内，非放行位置为零；全部旁测相容开关组合均满足避扰区与救援区逐通道限差。已签备机中不可分辨的机器仍可能未实际点亮，但不影响上述全组合核验结论。');
      lines.push('');
    }
  }

  if (analysis.acceptanceError) {
    lines.push('## 分析错误');
    lines.push('');
    lines.push('```text');
    lines.push(analysis.acceptanceError.message);
    lines.push('```');
    lines.push('');
  }

  lines.push('---');
  lines.push('本报告由 `domain/rescue` 规则引擎生成；数值比较保留工单精度与浮点容差，完整逐点数据见 `report.json`。');
  return lines.join('\n');
}
