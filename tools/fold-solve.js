#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { solveFoldSelection } from '../domain/fold/selection.js';
import { buildFoldBitmaps, encodeFoldBmp } from '../domain/fold/raster.js';

function usage() {
  console.error('用法: node tools/fold-solve.js <选装素材.json> [--out <输出目录>]');
  console.error('  --out 存在时写入 selection.json 与各设备 BMP；无解时以状态码 1 退出。');
}

const args = process.argv.slice(2);
let inputPath = null;
let outDir = null;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--out') outDir = args[++i];
  else if (args[i] === '--help' || args[i] === '-h') {
    usage();
    process.exit(0);
  } else if (!inputPath) inputPath = args[i];
  else {
    usage();
    process.exit(2);
  }
}
if (!inputPath) {
  usage();
  process.exit(2);
}

const input = JSON.parse(await readFile(inputPath, 'utf8'));
const result = solveFoldSelection(input);

if (outDir && result.ok) {
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'selection.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  const bitmaps = buildFoldBitmaps(input, result);
  for (const bitmap of bitmaps) {
    await writeFile(join(outDir, `${bitmap.id}.bmp`), encodeFoldBmp(bitmap));
  }
  console.error(`已写入 ${bitmaps.length} 份 BMP 与 selection.json 到 ${outDir}`);
}

console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exit(1);
