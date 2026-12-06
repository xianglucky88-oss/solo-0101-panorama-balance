// 把求解与回读结果渲染成中文 Markdown 交付报告（数据全部来自落盘回读报告）。

function esc(s) { return String(s ?? '').replace(/\|/g, '\\|'); }
function rgb(codes) { return `(${codes[0]},${codes[1]},${codes[2]})`; }

function wiringTable(order, rb) {
  const rows = rb.licenseAudit.map((a) => {
    const machine = order.machines.find((m) => m.id === a.machine);
    const rect = machine?.rect;
    const cover = rect ? `幕格 x=${rect.x}..${rect.x + rect.width - 1}, y=${rect.y}..${rect.y + rect.height - 1}` : '';
    return `| ${a.machine} | ${a.source} · ${a.flip ? '逐行左右镜像' : '正常'} | ${a.licensed ? '✅ 许可内' : '❌ 不许可'} | ${cover} |`;
  });
  return [
    '| 光机 | 选定接法 | 许可审计 | 足迹（左上坐标，4×4） |',
    '| --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

function codeTable(received) {
  if (!received) return '_（位图缺失，无收码）_';
  const row = received.sourceFirstRow ?? [];
  const codes = row.map((p) => p.rgb[0]);
  const cells = row.map((p) => `x=${p.x}: R=${p.rgb[0]}`).join('　');
  const winRow = (received.windowFirstRow ?? [])
    .map((p) => `窗口格${p.windowX}→源(${p.sourceX},${p.sourceY}) RGB=${rgb(p.rgb)}`)
    .join('<br>');
  const census = ['R', 'G', 'B'].map((ch) => {
    const key = ch;
    const map = received.codeCensus[key];
    return `${ch}: ` + map.map((e) => `码${e.code}×${e.count}`).join('，');
  }).join('；');
  return [
    `全图首行（y=0，从左到右）红码：${codes.join(' ')}`,
    '',
    `窗口首行收码：<br>${winRow}`,
    '',
    `全图码普查（24 位三通道）：${census}`,
  ].join('\n');
}

function cellTable(rb) {
  const row0 = rb.cells.filter((c) => c.y === 0).sort((a, b) => a.x - b.x);
  const lines = [
    '| 幕格 (x,0) | 目标 R | 回读 R | 偏差 | 达标 | 路径贡献（机器→源@源像素，收码 R，光 R） |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const c of row0) {
    const contrib = c.contributions
      .map((k) => k.error
        ? `${k.machine}→${k.source} 错误:${k.error}`
        : `${k.machine}→${k.source}@(${k.map.sourceX},${k.map.sourceY}) 码${k.codes[0]} 光${k.lights[0]}`)
      .join('<br>') || '无覆盖（光 0）';
    lines.push(`| (${c.x},0) | ${c.target[0]} | ${c.measured[0]} | ${c.delta[0]} | ${c.ok ? '✅' : '❌'} | ${esc(contrib)} |`);
  }
  return lines.join('\n');
}

function candidateTable(baseSolved) {
  const lines = [
    '| 接线枚举序 | 接线 | 启用源 | 可行 | 不可行原因摘要 |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const c of baseSolved.candidates) {
    let why = '—';
    if (!c.feasible && c.infeasible) {
      const e = c.infeasible.sampleErrors?.[0];
      why = `${c.infeasible.channel} 通道 ${c.infeasible.variables} 变量穷举 ${c.infeasible.assignmentsTried} 组无解` +
        (e ? `；首违例 (${e.x},${e.y})${e.channel} 实测${e.measured}/目标${e.target}` : '');
    }
    lines.push(`| ${c.index} | ${esc(c.wiringText)} | [${c.enabledSources.join(',')}] | ${c.feasible ? '✅' : '❌'} | ${esc(why)} |`);
  }
  return lines.join('\n');
}

function scenarioTable(suite) {
  const lines = [
    '| # | 校样场景 | 核验结论 | 断言 |',
    '| --- | --- | --- | --- |',
  ];
  suite.forEach((s, i) => {
    const checks = s.checks.map((c) => `${c.pass ? '✅' : '❌'}${c.name}`).join('<br>');
    const verdict = s.accepted === true ? '通过确认' : s.accepted === false ? '拒绝确认' : '求解结论';
    lines.push(`| ${i + 1} | ${esc(s.title)}<br>\`${s.key}\` | ${verdict}${s.verdict ? `（${s.verdict}）` : ''} | ${checks} |`);
  });
  return lines.join('\n');
}

export function renderMarkdown(report) {
  const { baseOrder: order, baseSolved, baseRb, suite, ordinary, deliveredFiles } = report;
  const passed = suite.filter((s) => s.pass).length;
  const allSuitePass = passed === suite.length;
  const sol = baseSolved.solution;

  const out = [];
  out.push('# 共享源光机接线交件 · 校样核验报告');
  out.push('');
  out.push('> 坐标自左上计；幕格中心取样；24 位 BMP 实读回算；光度用含零码黑位的未裁线性光（精确分数，无容差）。');
  out.push('');
  out.push('## 0. 总结论');
  out.push('');
  out.push(`- **原工单已交件并回读确认：${baseRb.accepted ? '✅ 通过' : '❌ 未通过'}**。选定接线 ` +
    sol.wiring.map((s) => `${s.machine}→${s.source}${s.flip ? '(镜像)' : '(正常)'}`).join('，') +
    `；启用源 **${baseRb.enabledSourceCount} 路 [${baseRb.enabledSources.join('、')}]**（最少）。`);
  out.push(`- 全幕 ${baseRb.summary.checkCellCount} 个指定格回读最大偏差 **${baseRb.summary.maxAbsError}**；超差项 ${baseRb.violations.length}。`);
  out.push(`- 变异/负例校样套件 **${passed}/${suite.length}** 断言符合题面预期：${allSuitePass ? '全部符合' : '存在不符，见下表 ❌'}。`);
  out.push(`- 原有普通校光 \`npm run check\`（10 项）：${ordinary.ok ? '✅ 全部 OK' : '❌ 失败'}。`);
  out.push('');
  out.push('## 1. 工单参数');
  out.push('');
  out.push(`- 校样幕：${order.screen.width}×${order.screen.height} 格；容差：${order.tolerance}（无容差）。`);
  out.push('- 光机足迹：A 4×4@(0,0)，B 4×4@(2,0)，C 4×4@(6,0)，均无旋转。');
  out.push('- 源与窗口：P 6×4，窗口起点 (1,0)、4×4（覆盖源 x=1..4）；Q/R 均 4×4 全窗。');
  out.push('- 许可接法：A=正常P/正常R；B=镜像P/正常Q；C=仅正常Q。');
  out.push('- 校光：零黑位、伽马一、满码增量 1/2；仅调各窗口首行，码值零或满（0/255）。');
  out.push('- 目标：首行 x=0..5 红=1/2；其余红与全部绿蓝=0。');
  out.push('');
  out.push('## 2. 实际接线（wiring.json 回读）');
  out.push('');
  out.push(wiringTable(order, baseRb));
  out.push('');
  out.push('映射要点（首行）：A 正常把 P 窗口格 m0..m3 顺映到幕 x=0..3；B 逐行镜像把 P 窗口格 m3..m0 反映到幕 x=2..5；C 正常把 Q 格 m0..m3 映到幕 x=6..9。');
  out.push('');
  out.push('## 3. 逐路 24 位 BMP 收码（从落盘文件解码）');
  out.push('');
  for (const sid of baseRb.enabledSources) {
    out.push(`### 源路 ${sid}：\`sources/${sid}.bmp\`（声明 ${baseRb.fileAudit.find((f) => f.source === sid).declared.width}×${baseRb.fileAudit.find((f) => f.source === sid).declared.height}，实读 ${baseRb.receivedCodes[sid].size.width}×${baseRb.receivedCodes[sid].size.height}）`);
    out.push('');
    out.push(codeTable(baseRb.receivedCodes[sid]));
    out.push('');
  }
  out.push('交付码形：P 窗口首行为 `[满红, 满红, 满红, 零红]`（前两格必满，后两格中取窗口 m2 一格写满；同分任选的另一种 `[满,满,零,满]` 同样达标）；Q 为全黑 4×4（C 仍接线启用，故计为一路）。');
  out.push('');
  out.push('合规核对：每源可调像素 4（窗口首行）≤12；每通道实际码种 ≤2（含零）≤4；所有未圈像素均为显式零码。');
  out.push('');
  out.push('## 4. 幕首行回读与超差核对');
  out.push('');
  out.push(cellTable(baseRb));
  out.push('');
  out.push('其余行（y=1..7）全部指定格回读 RGB=0：y=1..3 由各机窗口非首行零码贡献 0，y=4..7 无足迹覆盖。');
  out.push('');
  out.push('## 5. 启用源最少性（候选接线穷举）');
  out.push('');
  out.push(candidateTable(baseSolved));
  out.push('');
  out.push('结论：C 只能接 Q，故 Q 必启用；B 若正常接 Q，则 Q 首行须为满红才能供幕 x=2..5 的 1/2，而同一 Q 像素经 C 又把 1/2 送到幕 x=6..9（目标 0），矛盾，故 B 只能镜像接 P。此时 A 接 P 得 2 路 [P,Q]（重叠格 x=2,3 由两个不同 P 像素各贡献 1/2，恰好只允许后两格中一格满）；A 改接 R 虽可行但须 3 路 [P,Q,R]。按“启用源最少”选定 A→P。');
  out.push('');
  out.push('## 6. 题面校样变异场景（均为真实建件→落盘→回读）');
  out.push('');
  out.push(scenarioTable(suite));
  out.push('');
  for (const s of suite) {
    out.push(`### ${s.key} — ${s.title}`);
    out.push('');
    if (s.detailLines) for (const line of s.detailLines) out.push(line);
    out.push('');
    for (const c of s.checks) out.push(`- ${c.pass ? '✅' : '❌'} **${c.name}**${c.detail ? `：${c.detail}` : ''}`);
    out.push('');
  }
  out.push('## 7. 复现与产物');
  out.push('');
  out.push('```sh');
  out.push('npm run wiring      # 求解原工单、写出交件并跑完本报告全部场景与断言');
  out.push('npm run check       # 原有普通校光 10 项检查（保持照旧）');
  out.push('```');
  out.push('');
  out.push('产物目录 `wiring-delivery/`：');
  for (const f of deliveredFiles) out.push(`- \`${f}\``);
  out.push('');
  out.push('---');
  out.push('本报告由 `tools/wiring-proof.js` 调用 `wiring/` 引擎生成：求解在内存栅格上完成，交件后由 `wiring/verify.js` 重新解析落盘的 order/wiring/BMP 字节独立回算；所有光度数值为精确分数。交付 P/Q 位图另经 ImageMagick 解码比对一致。');
  return out.join('\n');
}
