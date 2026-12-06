// 接线交件总驱动（可重复运行，无外部依赖）：
//   node tools/wiring-proof.js      或      npm run wiring
//
// 1) 求解题面原工单 -> wiring-delivery/（order.json、wiring.json、sources/P.bmp、Q.bmp、readback.json）
// 2) 对题面全部校样/变异场景逐一真实建件、落盘、用独立回读器核验并断言预期
// 3) 运行原有普通校光检查 tools/workflow.js（“普通校光照旧”）
// 4) 写出 wiring-delivery/proof-report.json 与 wiring-delivery/REPORT.md
// 任一断言失败则进程退出码 1。

import {
  mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync,
  copyFileSync, existsSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import { solveOrder, wiringDocument } from '../wiring/solver.js';
import { verifyCaseDir } from '../wiring/verify.js';
import { writeBmpFile } from '../wiring/bmp.js';
import { renderMarkdown } from '../wiring/report.js';
import {
  buildBaseOrder, buildBNormalOrder, buildNoAROrder, buildVariantOrder,
  ORIGINAL_WIRING, blackRaster, setPixel,
} from '../wiring/orders.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'wiring-delivery');
const CASES = join(OUT, 'cases');

function writeJson(file, obj) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function caseDir(key) {
  const d = join(CASES, key);
  mkdirSync(join(d, 'sources'), { recursive: true });
  return d;
}

function copyDeliverySource(sid, d) {
  copyFileSync(join(OUT, 'sources', `${sid}.bmp`), join(d, 'sources', `${sid}.bmp`));
}

function violationAt(rb, x, y, ch) {
  return rb.violations.find((v) => v.x === x && v.y === y && v.channel === ch) ?? null;
}

function cellAt(rb, x, y) {
  return rb.cells.find((c) => c.x === x && c.y === y) ?? null;
}

function bmpHeaderChecks(file, label, expectW, expectH) {
  const buf = readFileSync(file);
  const checks = [];
  checks.push({ name: `BMP 签名 BM（${label}）`, pass: buf[0] === 0x42 && buf[1] === 0x4d });
  checks.push({ name: `24 位（偏移28=24，${label}）`, pass: buf.readUInt16LE(28) === 24 });
  checks.push({ name: `未压缩 BI_RGB（${label}）`, pass: buf.readUInt32LE(30) === 0 });
  checks.push({ name: `宽度=${expectW}（${label}）`, pass: buf.readInt32LE(18) === expectW, detail: String(buf.readInt32LE(18)) });
  checks.push({ name: `高度=${expectH}（${label}）`, pass: buf.readInt32LE(22) === expectH, detail: String(buf.readInt32LE(22)) });
  return checks;
}

// ---------------------------------------------------------------------------
// 清理输出目录
// ---------------------------------------------------------------------------
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'sources'), { recursive: true });
mkdirSync(CASES, { recursive: true });

const suite = [];

/** 运行一个校样场景；fn(add) 内用 add(name, cond, detail) 登记断言。 */
function scenario(key, title, fn) {
  const checks = [];
  const add = (name, pass, detail = '') => checks.push({ name, pass: !!pass, detail: String(detail ?? '') });
  const rec = { key, title, dir: null, accepted: null, verdict: null, checks, pass: false, detailLines: [] };
  try {
    const out = fn(add) ?? {};
    rec.dir = out.dir ?? null;
    rec.accepted = out.accepted ?? null;
    rec.verdict = out.verdict ?? null;
    rec.detailLines = out.detailLines ?? [];
  } catch (e) {
    add('场景执行无异常', false, e.stack || e.message);
    rec.detailLines.push('异常：' + (e.stack || e.message));
  }
  rec.pass = checks.every((c) => c.pass);
  suite.push(rec);
  console.log(`${rec.pass ? 'PASS' : 'FAIL'}  ${key}  ${title}（断言 ${checks.filter((c) => c.pass).length}/${checks.length}）`);
  if (!rec.pass) {
    for (const c of checks.filter((c) => !c.pass)) console.log(`         ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  }
  return rec;
}

// ---------------------------------------------------------------------------
// 场景 00：原工单求解 + 正式交件 + 磁盘回读
// ---------------------------------------------------------------------------
const baseOrder = buildBaseOrder();
const baseSolved = solveOrder(baseOrder);

if (!baseSolved.ok) {
  console.error('原工单无解，按规则停交：', baseSolved.reason, baseSolved.orderErrors);
  writeJson(join(OUT, 'NO_SOLUTION.json'), baseSolved);
  process.exitCode = 1;
  // 仍写出报告骨架后退出由末尾统一处理；这里直接退出。
  process.exit(1);
}
const baseSol = baseSolved.solution;
const baseWiringDoc = wiringDocument(baseSol, baseOrder.id);

writeJson(join(OUT, 'order.json'), baseOrder);
writeJson(join(OUT, 'wiring.json'), baseWiringDoc);
for (const sid of baseSol.enabledSources) {
  const g = baseSol.grids.get(sid);
  writeBmpFile(join(OUT, 'sources', `${sid}.bmp`), g.width, g.height, g.rgb);
}
const baseRb = verifyCaseDir(OUT);
writeJson(join(OUT, 'readback.json'), baseRb);

const baseRec = scenario('00-base-delivery', '原工单：最少源 [P,Q] 接线并交件回读', (add) => {
  add('求解成功', baseSolved.ok);
  add('选定接线 = A→P正常 / B→P镜像 / C→Q正常',
    JSON.stringify(baseSol.wiring) === JSON.stringify(ORIGINAL_WIRING),
    baseSol.wiring.map((s) => `${s.machine}:${s.source}:${s.flip}`).join(','));
  add('启用源恰为 [P,Q]（最少 2 路；C 强制 Q）',
    JSON.stringify(baseRb.enabledSources) === JSON.stringify(['P', 'Q']),
    JSON.stringify(baseRb.enabledSources));
  add('回读判定 accepted=true', baseRb.accepted, baseRb.verdict);
  add('80 个指定格零超差', baseRb.violations.length === 0, `violations=${baseRb.violations.length}`);
  add('最大精确偏差为 0', baseRb.summary.maxAbsError === '0', baseRb.summary.maxAbsError);
  add('三条接法全部在许可列表内', baseRb.licenseAudit.every((a) => a.licensed));
  add('P/Q 位图存在且尺寸与定尺寸一致',
    baseRb.fileAudit.every((f) => f.exists && f.decoded && f.sizeMatch),
    JSON.stringify(baseRb.fileAudit.map((f) => ({ s: f.source, actual: f.actual, match: f.sizeMatch }))));
  for (const c of bmpHeaderChecks(join(OUT, 'sources', 'P.bmp'), 'sources/P.bmp', 6, 4)) add(c.name, c.pass, c.detail);
  for (const c of bmpHeaderChecks(join(OUT, 'sources', 'Q.bmp'), 'sources/Q.bmp', 4, 4)) add(c.name, c.pass, c.detail);

  const pRow = baseRb.receivedCodes.P.windowFirstRow.map((p) => p.rgb[0]);
  const pFull = pRow.filter((v) => v === 255).length;
  add('P 窗口首行前两格必满红', pRow[0] === 255 && pRow[1] === 255, `窗口首行红码=[${pRow.join(',')}]`);
  add('P 后两格恰有一格满红（题面允许任一）',
    (pRow[2] === 255) !== (pRow[3] === 255) && pFull === 3, `窗口首行红码=[${pRow.join(',')}]`);
  const qCensus = baseRb.receivedCodes.Q.codeCensus.R;
  add('Q 为全黑（仅码 0）但随 C 接线启用',
    qCensus.length === 1 && qCensus[0].code === 0 && qCensus[0].count === 16,
    JSON.stringify(qCensus));
  add('每源可调像素 4 ≤ 12、码种 ≤ 4（含零）',
    Object.values(baseSol.compliance).every((c) =>
      c.adjustablePixelPositions <= 12 &&
      c.distinctCodesPerChannel.R <= 4 && c.distinctCodesPerChannel.G <= 4 && c.distinctCodesPerChannel.B <= 4 &&
      c.includesZero));

  const s2 = cellAt(baseRb, 2, 0);
  const s3 = cellAt(baseRb, 3, 0);
  add('幕 (2,0)/(3,0) 回读红均为 1/2（两像素各半光相加）',
    s2.measured[0] === '1/2' && s3.measured[0] === '1/2',
    `(2,0)=${s2.measured[0]} (3,0)=${s3.measured[0]}`);
  const s6 = cellAt(baseRb, 6, 0);
  add('幕 (6,0) 经 C→Q 回读红为 0（共享 Q 不泄漏）', s6.measured[0] === '0', s6.measured[0]);

  const feasibleCounts = baseSolved.candidates.filter((c) => c.feasible).map((c) => `${c.index}:[${c.enabledSources.join(',')}]`);
  add('穷举确认存在 3 路 [P,Q,R] 备选但最少解为 2 路',
    baseSolved.candidates.some((c) => c.feasible && JSON.stringify(c.enabledSources) === JSON.stringify(['P', 'Q', 'R'])),
    `可行接线=${feasibleCounts.join(' ')}`);

  return {
    dir: OUT, accepted: baseRb.accepted, verdict: baseRb.verdict,
    detailLines: [
      `实际接线：${baseWiringDoc.selections.map((s) => `${s.machine}→${s.source}（${s.connection === 'mirror-row-flip' ? '镜像' : '正常'}）`).join('；')}`,
      `P 窗口首行回读红码（窗口格 m0..m3）：[${pRow.join(', ')}]；源全首行红码：[${baseRb.receivedCodes.P.sourceFirstRow.map((p) => p.rgb[0]).join(', ')}]`,
      `首行幕格回读红：x0..9 = [${[...Array(10)].map((_, x) => cellAt(baseRb, x, 0).measured[0]).join(', ')}]`,
      `启用路数：${baseRb.enabledSourceCount}（${baseRb.enabledSources.join('、')}）；接线选择数：${baseRb.connectionCount}`,
    ],
  };
});
// baseRec 仅用于确保场景入列；报告数据直接用 baseRb/baseSolved。
void baseRec;

// ---------------------------------------------------------------------------
// 场景 01：P 后两格都写满 -> 幕 2、3 红为 1，其余达标
// ---------------------------------------------------------------------------
scenario('01-both-last-full', '把 P 后两格都写满回读：幕 2、3 红为 1 而其余达标', (add) => {
  const d = caseDir('01-both-last-full');
  writeJson(join(d, 'order.json'), baseOrder);
  writeJson(join(d, 'wiring.json'), { kind: 'shared-source-wiring', version: 1, orderId: baseOrder.id, selections: ORIGINAL_WIRING });
  const p = blackRaster(6, 4);
  for (let wx = 0; wx < 4; wx += 1) setPixel(p, 1 + wx, 0, [255, 0, 0]); // 窗口首行四格全满
  writeBmpFile(join(d, 'sources', 'P.bmp'), p.width, p.height, p.rgb);
  writeBmpFile(join(d, 'sources', 'Q.bmp'), 4, 4, blackRaster(4, 4).rgb);

  const rb = verifyCaseDir(d);
  writeJson(join(d, 'verify.json'), rb);
  const v2 = violationAt(rb, 2, 0, 'R');
  const v3 = violationAt(rb, 3, 0, 'R');
  const badKeys = rb.violations.map((v) => `(${v.x},${v.y},${v.channel})`);

  add('核验结论为拒绝确认', rb.accepted === false, rb.verdict);
  add('拒绝原因全部为 TOLERANCE（许可/文件均正常）',
    rb.rejectReasons.length === 2 && rb.rejectReasons.every((r) => r.code === 'TOLERANCE'),
    rb.rejectReasons.map((r) => r.code).join(','));
  add('超差项恰为 (2,0)R、(3,0)R',
    rb.violations.length === 2 && !!v2 && !!v3 && badKeys.sort().join('|') === '(2,0,R)|(3,0,R)',
    badKeys.join(' '));
  add('幕 2、3 回读红均为 1', v2?.measured === '1' && v3?.measured === '1',
    `(2)=${v2?.measured} (3)=${v3?.measured}`);
  add('目标 1/2、偏差 1/2', v2?.target === '1/2' && v3?.target === '1/2' && v2?.delta === '1/2',
    `target=${v2?.target} delta=${v2?.delta}`);
  add('其余 78 格全部达标', rb.cells.filter((c) => !c.ok).length === 2);
  const c2 = cellAt(rb, 2, 0);
  add('(2,0) 两条贡献各为满码半光 1/2（A 读 P(3,0)、镜像 B 读 P(4,0)）',
    c2.contributions.length === 2 && c2.contributions.every((k) => k.codes[0] === 255 && k.lights[0] === '1/2'),
    c2.contributions.map((k) => `${k.machine}:${k.lights[0]}`).join('+'));

  return {
    dir: d, accepted: rb.accepted, verdict: rb.verdict,
    detailLines: [
      `回读超差：${rb.violations.map((v) => `幕(${v.x},${v.y})${v.channel} 实测 ${v.measured} / 目标 ${v.target} / 偏差 ${v.delta}`).join('；')}`,
      '幕首行 x0..9 回读红：' + `[${[...Array(10)].map((_, x) => cellAt(rb, x, 0).measured[0]).join(', ')}]`,
    ],
  };
});

// ---------------------------------------------------------------------------
// 场景 02：C 改镜像 Q —— 等光但接法不许可，必须报违规
// ---------------------------------------------------------------------------
scenario('02-c-mirror-illegal', 'C 改镜像接 Q：光仍相等，但接法不许可须报违规', (add) => {
  const d = caseDir('02-c-mirror-illegal');
  const illegalWiring = ORIGINAL_WIRING.map((s) => (s.machine === 'C' ? { ...s, flip: true } : s));
  writeJson(join(d, 'order.json'), baseOrder);
  writeJson(join(d, 'wiring.json'), { kind: 'shared-source-wiring', version: 1, orderId: baseOrder.id, selections: illegalWiring });
  copyDeliverySource('P', d);
  copyDeliverySource('Q', d); // Q 全黑，镜像不改变任何像素光

  const rb = verifyCaseDir(d);
  writeJson(join(d, 'verify.json'), rb);
  const cAudit = rb.licenseAudit.find((a) => a.machine === 'C');
  add('核验结论为拒绝确认', rb.accepted === false, rb.verdict);
  add('报出 LICENSE_NOT_ALLOWED 且指明 C→Q 镜像',
    rb.rejectReasons.some((r) => r.code === 'LICENSE_NOT_ALLOWED' && r.message.includes('C') && r.message.includes('镜像')),
    rb.rejectReasons.map((r) => r.message).join('；'));
  add('许可审计中 C 不许可、允许列表仅 Q@正常',
    cAudit?.licensed === false && cAudit.connection === 'mirror-row-flip' &&
    JSON.stringify(cAudit.allowed) === JSON.stringify(['Q@正常']),
    JSON.stringify(cAudit));
  add('光度仍全部达标（Q 全黑，镜像等光）', rb.violations.length === 0, `violations=${rb.violations.length}`);
  add('文件审计正常（P/Q 尺寸相符）', rb.fileAudit.every((f) => f.decoded && f.sizeMatch));

  return {
    dir: d, accepted: rb.accepted, verdict: rb.verdict,
    detailLines: [
      `许可审计：${rb.licenseAudit.map((a) => `${a.machine}→${a.source}@${a.flip ? '镜像' : '正常'}=${a.licensed ? '许可' : '不许可'}`).join('；')}`,
      '尽管回读 80 格零超差，仍因“接法不许可”拒绝确认——合规先于光度。',
    ],
  };
});

// ---------------------------------------------------------------------------
// 场景 03：Q 换成 5×4 全黑 -> 尺寸不符，拒验并指明源
// ---------------------------------------------------------------------------
scenario('03-q-size-5x4', '换 Q 为 5×4 全黑位图：尺寸不符须指明 Q 并拒绝确认', (add) => {
  const d = caseDir('03-q-size-5x4');
  writeJson(join(d, 'order.json'), baseOrder);
  writeJson(join(d, 'wiring.json'), { kind: 'shared-source-wiring', version: 1, orderId: baseOrder.id, selections: ORIGINAL_WIRING });
  copyDeliverySource('P', d);
  writeBmpFile(join(d, 'sources', 'Q.bmp'), 5, 4, blackRaster(5, 4).rgb);

  const rb = verifyCaseDir(d);
  writeJson(join(d, 'verify.json'), rb);
  const qf = rb.fileAudit.find((f) => f.source === 'Q');
  add('核验结论为拒绝确认', rb.accepted === false, rb.verdict);
  add('报出 SOURCE_SIZE_MISMATCH 且指明 Q 与 4×4→5×4',
    rb.rejectReasons.some((r) => r.code === 'SOURCE_SIZE_MISMATCH' && r.message.includes('Q') && r.message.includes('5×4')),
    rb.rejectReasons.map((r) => r.message).join('；'));
  add('文件审计记录声明 4×4、实读 5×4、sizeMatch=false',
    qf?.declared.width === 4 && qf?.declared.height === 4 && qf.actual.width === 5 && qf.actual.height === 4 && qf.sizeMatch === false,
    JSON.stringify({ declared: qf?.declared, actual: qf?.actual }));
  add('无许可违规', rb.licenseAudit.every((a) => a.licensed));

  return {
    dir: d, accepted: rb.accepted, verdict: rb.verdict,
    detailLines: [`Q 文件头实读尺寸 ${qf?.actual.width}×${qf?.actual.height}，工单定尺寸 4×4；窗口虽只取前 4 列仍判尺寸不符。`],
  };
});

// ---------------------------------------------------------------------------
// 场景 04：删除 Q -> 缺图，拒验
// ---------------------------------------------------------------------------
scenario('04-q-missing', '删除 Q 位图：缺图须指明 Q 并拒绝确认', (add) => {
  const d = caseDir('04-q-missing');
  writeJson(join(d, 'order.json'), baseOrder);
  writeJson(join(d, 'wiring.json'), { kind: 'shared-source-wiring', version: 1, orderId: baseOrder.id, selections: ORIGINAL_WIRING });
  copyDeliverySource('P', d); // 故意不放 Q.bmp

  const rb = verifyCaseDir(d);
  writeJson(join(d, 'verify.json'), rb);
  const qf = rb.fileAudit.find((f) => f.source === 'Q');
  add('核验结论为拒绝确认', rb.accepted === false, rb.verdict);
  add('报出 SOURCE_MISSING 且指明 Q/sources/Q.bmp',
    rb.rejectReasons.some((r) => r.code === 'SOURCE_MISSING' && r.message.includes('Q') && r.message.includes('Q.bmp')),
    rb.rejectReasons.map((r) => r.message).join('；'));
  add('文件审计 Q exists=false', qf?.exists === false && qf?.decoded === false);
  add('P 仍可正常解码', rb.fileAudit.find((f) => f.source === 'P')?.decoded === true);

  return {
    dir: d, accepted: rb.accepted, verdict: rb.verdict,
    detailLines: ['接线仍引用 Q（C 仅能接 Q），但 sources/Q.bmp 不存在 → 缺图拒验。'],
  };
});

// ---------------------------------------------------------------------------
// 场景 05：原工单改 B 接 P 不镜像 -> 须启 P/Q/R
// ---------------------------------------------------------------------------
scenario('05-b-normal-p', '原工单改 B 接 P 不镜像：求解须启 P/Q/R 三路并回读达标', (add) => {
  const order5 = buildBNormalOrder();
  const solved5 = solveOrder(order5);
  add('求解成功', solved5.ok, solved5.reason ?? '');
  if (!solved5.ok) return { dir: null, accepted: null, verdict: 'SOLVE_FAILED' };
  const s5 = solved5.solution;
  const d = caseDir('05-b-normal-p');
  writeJson(join(d, 'order.json'), order5);
  const doc5 = wiringDocument(s5, order5.id);
  writeJson(join(d, 'wiring.json'), doc5);
  for (const sid of s5.enabledSources) {
    const g = s5.grids.get(sid);
    writeBmpFile(join(d, 'sources', `${sid}.bmp`), g.width, g.height, g.rgb);
  }
  writeJson(join(d, 'solution-summary.json'), {
    enabledSources: s5.enabledSources, wiring: s5.wiring, maxAbsError: s5.maxAbsError,
    writtenNonZero: s5.writtenNonZero, search: s5.search,
  });
  const rb = verifyCaseDir(d);
  writeJson(join(d, 'verify.json'), rb);

  const sig = rb.licenseAudit.map((a) => `${a.machine}=${a.source}:${a.flip}`).sort().join(';');
  add('启用源为 [P,Q,R] 三路', JSON.stringify(rb.enabledSources) === JSON.stringify(['P', 'Q', 'R']),
    JSON.stringify(rb.enabledSources));
  add('接线为 A→R正常、B→P正常（不镜像）、C→Q正常',
    sig === 'A=R:false;B=P:false;C=Q:false', sig);
  add('落盘回读 accepted=true 且零超差', rb.accepted && rb.violations.length === 0 && rb.summary.maxAbsError === '0',
    `${rb.verdict} maxErr=${rb.summary.maxAbsError} violations=${rb.violations.length}`);
  add('三条接法均许可', rb.licenseAudit.every((a) => a.licensed));
  const aPnBn = solved5.candidates.find((c) => c.wiringText.includes('A→P(正常)') && c.wiringText.includes('B→P(正常)'));
  add('A→P 与 B→P 不镜像的组合被精确证明无解（共享 P 像素方程矛盾）',
    aPnBn && aPnBn.feasible === false && !!aPnBn.infeasible,
    aPnBn ? JSON.stringify(aPnBn.infeasible?.sampleErrors?.[0] ?? aPnBn.infeasible) : '候选缺失');
  const feasible = solved5.candidates.filter((c) => c.feasible);
  add('唯一可行接线即 3 路 [P,Q,R]', feasible.length === 1 &&
    JSON.stringify(feasible[0].enabledSources) === JSON.stringify(['P', 'Q', 'R']),
    feasible.map((c) => c.wiringText).join(' | '));

  return {
    dir: d, accepted: rb.accepted, verdict: rb.verdict,
    detailLines: [
      `求解接线：${s5.wiring.map((s) => `${s.machine}→${s.source}(${s.flip ? '镜像' : '正常'})`).join('；')}`,
      `A→P+B→P正常时：幕 x0 强制 P m0 满、x1 强制 m1 满；重叠 x2 中 B 读到的 m0 已带 1/2，迫使 A 侧 m2=0，而 x4 仅由 B 读 m2 且要求 1/2 —— 同一像素矛盾，故 A 必须改接 R。`,
      `回读首行红：x0..9 = [${[...Array(10)].map((_, x) => cellAt(rb, x, 0).measured[0]).join(', ')}]`,
    ],
  };
});

// ---------------------------------------------------------------------------
// 场景 06：再取消 A 接 R -> 无解停交（不写 wiring/位图交付）
// ---------------------------------------------------------------------------
scenario('06-no-a-r-no-solution', '在 05 基础上取消 A 接 R：无解，停交并留 NO_SOLUTION', (add) => {
  const order6 = buildNoAROrder();
  const solved6 = solveOrder(order6);
  const d = join(CASES, '06-no-a-r');
  mkdirSync(d, { recursive: true });
  writeJson(join(d, 'order.json'), order6);
  writeJson(join(d, 'NO_SOLUTION.json'), {
    key: '06-no-a-r-no-solution', orderId: order6.id, title: order6.title,
    solved: false, reason: solved6.ok ? '意外有解' : solved6.reason,
    candidates: solved6.candidates,
  });

  add('求解器判定无解 ok=false', solved6.ok === false);
  add('A 仅 P 后共 2 条候选（B=P正常 或 B=Q正常），全部不可行',
    !solved6.ok && solved6.candidates.length === 2 && solved6.candidates.every((c) => c.feasible === false),
    JSON.stringify(solved6.candidates.map((c) => ({ t: c.wiringText, f: c.feasible }))));
  const aPnBn6 = solved6.ok ? null : solved6.candidates.find((c) => c.wiringText.includes('A→P(正常)') && c.wiringText.includes('B→P(正常)'));
  add('原 05 场景的制胜结构 A→P/B→P正常 在此被证伪（共享 P 像素矛盾）',
    !!aPnBn6 && aPnBn6.feasible === false && aPnBn6.infeasible?.channel === 'R' &&
    (aPnBn6.infeasible?.sampleErrors?.length ?? 0) > 0,
    JSON.stringify(aPnBn6?.infeasible?.sampleErrors?.[0] ?? aPnBn6?.infeasible ?? null));
  add('按“无解停交”不产出 wiring.json 与 sources/',
    !existsSync(join(d, 'wiring.json')) && !existsSync(join(d, 'sources')),
    `wiring=${existsSync(join(d, 'wiring.json'))} sourcesDir=${existsSync(join(d, 'sources'))}`);
  add('NO_SOLUTION.json 已留档可复查', existsSync(join(d, 'NO_SOLUTION.json')));

  return {
    dir: d, accepted: null, verdict: 'NO_SOLUTION_STOP',
    detailLines: [
      'A 被取消 R 许可后只剩正常接 P：A→P 与 B→P 不镜像的共享像素方程矛盾（同 05 场景推导）；B 若改走正常接 Q，则 Q 被 C 共用、幕 6–9 零目标迫使 Q 首行全零，幕 4/5 又得不到 1/2，同样无解。',
      '处理：停止交件，仅保留 order.json 与 NO_SOLUTION.json 诊断，不生成任何交付 BMP。',
    ],
  };
});

// ---------------------------------------------------------------------------
// 场景 07/08：恢复原接法的两单（仅验 (2,0)，新校光，红目标 7/4 与 1）
// ---------------------------------------------------------------------------
function runVariant(key, redTarget) {
  const title = `恢复原接法·仅验首行2·红目标 ${redTarget}（A/B 黑位1/8 增量3/4，绿蓝1/4）`;
  return scenario(key, title, (add) => {
    const orderV = buildVariantOrder(redTarget);
    const solvedV = solveOrder(orderV);
    add('求解成功', solvedV.ok, solvedV.reason ?? '');
    if (!solvedV.ok) return { dir: null, accepted: null, verdict: 'SOLVE_FAILED' };
    const sv = solvedV.solution;
    add('锁定原接法被采用', JSON.stringify(sv.wiring) === JSON.stringify(ORIGINAL_WIRING),
      sv.wiring.map((s) => `${s.machine}:${s.source}:${s.flip}`).join(','));
    add('仅启用 P/Q 两路', JSON.stringify(sv.enabledSources) === JSON.stringify(['P', 'Q']),
      JSON.stringify(sv.enabledSources));

    const d = caseDir(key);
    writeJson(join(d, 'order.json'), orderV);
    writeJson(join(d, 'wiring.json'), wiringDocument(sv, orderV.id));
    for (const sid of sv.enabledSources) {
      const g = sv.grids.get(sid);
      writeBmpFile(join(d, 'sources', `${sid}.bmp`), g.width, g.height, g.rgb);
    }
    writeJson(join(d, 'solution-summary.json'), {
      enabledSources: sv.enabledSources, wiring: sv.wiring, maxAbsError: sv.maxAbsError,
      writtenNonZero: sv.writtenNonZero,
    });
    const rb = verifyCaseDir(d);
    writeJson(join(d, 'verify.json'), rb);
    const c2 = cellAt(rb, 2, 0);
    add('本单回读 accepted=true', rb.accepted, rb.verdict);
    add(`(2,0) 红回读恰为 ${redTarget}`, c2.measured[0] === redTarget, `实测 ${c2.measured[0]}`);
    add('(2,0) 绿/蓝回读恰为 1/4（零码黑位叠加）', c2.measured[1] === '1/4' && c2.measured[2] === '1/4',
      `G=${c2.measured[1]} B=${c2.measured[2]}`);
    add('零超差', rb.violations.length === 0);
    const pRow = rb.receivedCodes.P.windowFirstRow.map((p) => p.rgb[0]);
    const contrib = c2.contributions.map((k) => `${k.machine}:码${k.codes[0]}→光${k.lights[0]}`).join(' + ');
    add('两条 A/B 路径贡献与码形自洽', c2.contributions.length === 2, contrib);

    return {
      dir: d, accepted: rb.accepted, verdict: rb.verdict,
      detailLines: [
        `P 窗口首行红码 [m0..m3]=[${pRow.join(', ')}]；(2,0) 合成：${contrib} = ${c2.measured[0]}（目标 ${redTarget}）`,
        `绿蓝通道 P 像素零码，A/B 各贡献黑位 1/8，合计 1/4。`,
      ],
    };
  });
}
const recV1 = runVariant('07-variant-order1-red-7-4', '7/4');
const recV2 = runVariant('08-variant-order2-red-1', '1');
void recV1; void recV2;

// ---------------------------------------------------------------------------
// 场景 09：用第一单（红目标 7/4）实交件复验第二单（目标 1）-> 报红 7/4 超差
// ---------------------------------------------------------------------------
scenario('09-crosscheck-v1-artifact-vs-order2', '第一单实交件复验第二单：应报红 7/4 而超差', (add) => {
  const d1 = join(CASES, '07-variant-order1-red-7-4');
  const order2 = buildVariantOrder('1');
  const cross = verifyCaseDir(d1, { order: order2 }); // 读 07 的真实 wiring+位图，套用第二单工单
  writeJson(join(d1, 'crosscheck-against-order2.json'), cross);
  const v = violationAt(cross, 2, 0, 'R');
  add('跨单复验结论为拒绝确认', cross.accepted === false, cross.verdict);
  add('唯一超差为 (2,0)R：回读 7/4、第二单目标 1',
    cross.violations.length === 1 && v?.measured === '7/4' && v?.target === '1',
    JSON.stringify(cross.violations));
  add('偏差为 3/4', v?.delta === '3/4', v?.delta);
  add('绿蓝仍达标 1/4', cellAt(cross, 2, 0)?.measured[1] === '1/4' && cellAt(cross, 2, 0)?.measured[2] === '1/4');
  add('接线许可与文件尺寸按第二单审计仍全部正常（超差纯属目标不同）',
    cross.licenseAudit.every((a) => a.licensed) && cross.fileAudit.every((f) => f.sizeMatch));
  return {
    dir: d1, accepted: cross.accepted, verdict: cross.verdict,
    detailLines: [
      '被复验位图：cases/07-variant-order1-red-7-4/sources/P.bmp（窗口 m2,m3 双满红）。',
      `以第二单目标（红=1）回读同一实交件：实测红 ${v?.measured}，偏差 ${v?.delta} → TOLERANCE 拒验，符合题面。`,
    ],
  };
});

// ---------------------------------------------------------------------------
// 场景 10（反向补充）：第二单实交件复验第一单目标 7/4 -> 实测 1 超差
// ---------------------------------------------------------------------------
scenario('10-crosscheck-reverse', '反向补充：第二单实交件复验第一单目标 7/4 同样超差', (add) => {
  const d2 = join(CASES, '08-variant-order2-red-1');
  const order1 = buildVariantOrder('7/4');
  const cross = verifyCaseDir(d2, { order: order1 });
  writeJson(join(d2, 'crosscheck-against-order1.json'), cross);
  const v = violationAt(cross, 2, 0, 'R');
  add('反向跨单也判拒绝', cross.accepted === false);
  add('(2,0)R 实测 1、目标 7/4、偏差 3/4',
    v?.measured === '1' && v?.target === '7/4' && v?.delta === '3/4',
    JSON.stringify(cross.violations));
  return {
    dir: d2, accepted: cross.accepted, verdict: cross.verdict,
    detailLines: ['第二单件 P 窗口仅 m2 满、m3 零（A 满光 7/8 + B 黑位 1/8 = 1），对 7/4 目标欠 3/4。'],
  };
});

// ---------------------------------------------------------------------------
// 普通校光照旧：运行既有 10 项检查
// ---------------------------------------------------------------------------
let ordinary = { ok: false, lines: [], output: '', error: null };
try {
  const out = execFileSync(process.execPath, [join(ROOT, 'tools', 'workflow.js')], { cwd: ROOT, encoding: 'utf8' });
  ordinary.output = out;
  ordinary.lines = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('OK '));
  ordinary.ok = ordinary.lines.length === 10;
} catch (e) {
  ordinary.error = e.message;
  ordinary.output = (e.stdout ? e.stdout.toString() : '') + (e.stderr ? e.stderr.toString() : '');
}
console.log(`普通校光 npm run check：${ordinary.ok ? 'PASS（10/10 OK）' : 'FAIL'}`);

// ---------------------------------------------------------------------------
// 汇总 JSON 报告
// ---------------------------------------------------------------------------
const suiteView = suite.map((s) => ({
  key: s.key, title: s.title, dir: s.dir ? relative(ROOT, s.dir) : null,
  pass: s.pass, accepted: s.accepted, verdict: s.verdict,
  checks: s.checks, detailLines: s.detailLines,
}));

const proofReport = {
  title: '共享源光机接线交件·校样套件报告',
  entry: 'npm run wiring',
  summary: {
    scenarioCount: suite.length,
    passed: suite.filter((s) => s.pass).length,
    failed: suite.filter((s) => !s.pass).length,
    baseDeliveryAccepted: baseRb.accepted,
    baseEnabledSources: baseRb.enabledSources,
    baseMaxAbsError: baseRb.summary.maxAbsError,
    ordinaryChecksOk: ordinary.ok,
  },
  base: {
    orderId: baseOrder.id,
    wiring: baseWiringDoc,
    readbackSummary: baseRb.summary,
    licenseAudit: baseRb.licenseAudit,
    fileAudit: baseRb.fileAudit,
    receivedCodes: baseRb.receivedCodes,
    candidateTrace: baseSolved.candidates,
    cellRow0: baseRb.cells.filter((c) => c.y === 0).sort((a, b) => a.x - b.x)
      .map((c) => ({ x: c.x, target: c.target, measured: c.measured, delta: c.delta, ok: c.ok })),
  },
  scenarios: suiteView,
  ordinaryChecks: ordinary,
};
writeJson(join(OUT, 'proof-report.json'), proofReport);

function walkFiles(dir, base = dir) {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(p, base));
    else out.push(relative(OUT, p));
  }
  return out;
}
const deliveredFiles = walkFiles(OUT).sort();
deliveredFiles.push('REPORT.md');

const markdown = renderMarkdown({
  baseOrder, baseSolved, baseRb, suite, ordinary, deliveredFiles,
});
writeFileSync(join(OUT, 'REPORT.md'), markdown, 'utf8');

// 控制台总览
console.log('\n================ 交件总览 ================');
console.log(`交付目录：${OUT}`);
console.log(`原工单：${baseRb.accepted ? '确认通过' : '未通过'}；启用源 ${baseRb.enabledSourceCount} 路 [${baseRb.enabledSources.join(',')}]；最大偏差 ${baseRb.summary.maxAbsError}`);
console.log(`场景套件：${proofReport.summary.passed}/${proofReport.summary.scenarioCount} 场景全部断言通过`);
console.log(`普通校光：${ordinary.ok ? '10/10 OK' : '失败'}`);
const allPass = suite.every((s) => s.pass) && ordinary.ok && baseRb.accepted;
console.log(allPass ? 'RESULT: ALL PROOF CHECKS PASSED' : 'RESULT:存在失败项，见 wiring-delivery/REPORT.md');
if (!allPass) process.exitCode = 1;
