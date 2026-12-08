#!/usr/bin/env node
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { encodeBmp } from '../domain/bitmap.js';
import {
  acceptRescue,
  analyzeRescue,
  decideOverall,
  planRescue
} from '../domain/rescue/index.js';
import { formatRescueMarkdown } from '../domain/rescue/report.js';
import { loadRescueTicket } from '../domain/rescue/ticket-file.js';

function parseArgs(argv) {
  let command = 'analyze';
  let ticketPath = null;
  const flags = { out: null, strict: false, json: false };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') { flags.out = argv[++i]; continue; }
    if (arg === '--strict') { flags.strict = true; continue; }
    if (arg === '--json') { flags.json = true; continue; }
    if (arg.startsWith('--out=')) { flags.out = arg.slice(6); continue; }
    positional.push(arg);
  }
  if (['analyze', 'plan', 'accept'].includes(positional[0])) {
    command = positional.shift();
  }
  ticketPath = positional[0] ?? null;
  return { command, ticketPath, flags };
}

function jsonReplacer(key, value) {
  if (value instanceof Uint8Array) return { __uint8_array__: value.length };
  if (key === 'stack') return undefined;
  return value;
}

function safeFileName(id) {
  return String(id).replace(/[^a-zA-Z0-9_.-]+/g, '_');
}

async function resolveTicketPath(inputPath) {
  const info = await stat(inputPath).catch(() => null);
  if (!info?.isDirectory()) return inputPath;
  const names = ['ticket.json', 'workorder.json', 'work-order.json', 'work_order.json', 'rescue-ticket.json', '工单.json'];
  for (const name of names) {
    const candidate = join(inputPath, name);
    const candidateInfo = await stat(candidate).catch(() => null);
    if (candidateInfo?.isFile()) return candidate;
  }
  throw new Error(`目录 ${inputPath} 中未找到 ${names.join(' / ')}`);
}

async function writePlanBmps(outDir, plan) {
  const bmpDir = join(outDir, 'plan-bmp');
  await mkdir(bmpDir, { recursive: true });
  const written = [];
  if (plan.status === 'feasible' && Array.isArray(plan.panels)) {
    for (const panel of plan.panels) {
      const name = `${safeFileName(panel.id)}.bmp`;
      await writeFile(join(bmpDir, name), encodeBmp(panel));
      written.push(name);
    }
  }
  return written;
}

function planSummary(plan) {
  if (plan.status === 'no-plan') {
    return {
      status: 'no-plan',
      retainOriginalState: true,
      unsatCore: plan.unsatCore ?? [],
      candidateCount: 0
    };
  }
  return {
    status: 'feasible',
    objective: plan.objective,
    activeBackupIds: plan.activeBackupIds,
    switchStates: plan.switchStates,
    configurationId: plan.configurationId,
    codeAssignments: plan.codeAssignments,
    sharedPixels: plan.sharedPixels,
    candidateCount: plan.candidates?.length ?? 0,
    constraintViolations: plan.constraintResults.filter((r) => !r.ok).length
  };
}

async function main() {
  const { command, ticketPath, flags } = parseArgs(process.argv.slice(2));
  if (!ticketPath) {
    console.error('用法: node tools/rescue.js <analyze|plan|accept> <工单.json> [--out 目录] [--strict] [--json]');
    process.exit(64);
  }
  const ticketFile = await resolveTicketPath(ticketPath);
  const { ticket } = await loadRescueTicket(ticketFile);

  if (command === 'plan') {
    const plan = planRescue(ticket);
    const summary = planSummary(plan);
    if (flags.out) {
      await mkdir(flags.out, { recursive: true });
      await writeFile(join(flags.out, 'plan.json'), JSON.stringify(summary, jsonReplacer, 2));
      const files = await writePlanBmps(flags.out, plan);
      console.log(JSON.stringify({ ...summary, bmpFiles: files }, null, 2));
    } else {
      console.log(JSON.stringify(summary, jsonReplacer, 2));
    }
    if (flags.strict && plan.status !== 'feasible') process.exit(2);
    return;
  }

  if (command === 'accept') {
    const acceptance = acceptRescue(ticket);
    const overall = decideOverall({ status: 'unknown' }, acceptance);
    const output = { overall, acceptance };
    if (flags.out) {
      await mkdir(flags.out, { recursive: true });
      await writeFile(join(flags.out, 'acceptance.json'), JSON.stringify(output, jsonReplacer, 2));
      const markdown = formatRescueMarkdown({
        overall,
        plan: { status: 'accepted-only' },
        acceptance
      }, { ticket });
      await writeFile(join(flags.out, 'acceptance.md'), markdown);
      console.log(`acceptance report written to ${join(flags.out, 'acceptance.md')}`);
    } else if (flags.json) {
      console.log(JSON.stringify(output, jsonReplacer, 2));
    } else {
      console.log(formatRescueMarkdown({ overall, plan: { status: 'accepted-only' }, acceptance }, { ticket }));
    }
    if (flags.strict && acceptance.verdict !== 'signed') process.exit(3);
    return;
  }

  const analysis = analyzeRescue(ticket);
  if (flags.out) {
    await mkdir(flags.out, { recursive: true });
    await writeFile(join(flags.out, 'report.json'), JSON.stringify(analysis, jsonReplacer, 2));
    const markdown = formatRescueMarkdown(analysis, { ticket, generatedAt: new Date().toISOString() });
    await writeFile(join(flags.out, 'report.md'), markdown);
    const plan = planRescue(ticket);
    const bmpFiles = await writePlanBmps(flags.out, plan);
    console.log(`报告已写入 ${join(flags.out, 'report.md')}`);
    console.log(`完整 JSON 已写入 ${join(flags.out, 'report.json')}`);
    if (bmpFiles.length) console.log(`计划 BMP: ${bmpFiles.join(', ')}（目录 ${join(flags.out, 'plan-bmp')}）`);
  } else if (flags.json) {
    console.log(JSON.stringify(analysis, jsonReplacer, 2));
  } else {
    console.log(formatRescueMarkdown(analysis, { ticket, generatedAt: new Date().toISOString() }));
  }
  if (flags.strict && analysis.overall.verdict !== 'signed') process.exit(3);
}

main().catch((error) => {
  console.error(`救援分析失败：${error.message}`);
  console.error(error.stack);
  process.exit(1);
});
