import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { analyzeRescue, acceptRescue, planRescue } from './index.js';
import { decodeBmp } from './bmp.js';
import { normalizeTicket } from './normalize.js';

async function hydrateImage(ref, baseDir, label) {
  if (!ref || !ref.path || ref.rgb) return;
  const absolute = resolve(baseDir, ref.path);
  let bytes;
  try {
    bytes = await readFile(absolute);
  } catch (error) {
    throw new Error(`${label} BMP 无法读取 ${ref.path}：${error.message}`);
  }
  const bmp = decodeBmp(bytes);
  ref.rgb = bmp.pixels;
  ref.width = bmp.width;
  ref.height = bmp.height;
  ref.bmpPath = absolute;
}

function machinePath(machineRaw) {
  if (!machineRaw || typeof machineRaw !== 'object') return null;
  const value = machineRaw.bmp ?? machineRaw.bitmap ?? machineRaw.panelBmp ?? machineRaw.bmpPath
    ?? machineRaw.file ?? machineRaw.path ?? machineRaw.deliveredBmp;
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.path === 'string') return value.path;
  if (machineRaw.asset && typeof machineRaw.asset === 'object' && typeof machineRaw.asset.path === 'string') return machineRaw.asset.path;
  return null;
}

export async function loadRescueTicket(filePath) {
  const ticketPath = resolve(filePath);
  const baseDir = dirname(ticketPath);
  const raw = JSON.parse(await readFile(ticketPath, 'utf8'));

  // 先把工单中按 ID 给出的实交 BMP 映射补到原始机器配置。
  const deliveries = raw.deliveredBmps ?? raw.deliveries ?? raw.delivery ?? null;
  if (deliveries && typeof deliveries === 'object' && !Array.isArray(deliveries)) {
    for (const [id, value] of Object.entries(deliveries)) {
      const targetLists = [raw.backupMachines, raw.backups, raw.spareMachines, raw.backup, raw.originalMachines, raw.originals, raw.machines];
      for (const list of targetLists) {
        if (!Array.isArray(list)) continue;
        const machine = list.find((m) => m && (m.id === id || m.machineId === id || m.deviceId === id));
        if (machine && machine.bmp == null && machine.bitmap == null && machine.path == null) {
          machine.bmp = typeof value === 'string' ? value : value?.path;
        }
      }
    }
  }

  const ticket = normalizeTicket(raw);
  await hydrateImage(ticket.normal, baseDir, '正常位图');
  await hydrateImage(ticket.reference, baseDir, '参考画');

  for (const machine of ticket.machines) {
    if (machine.panel) continue;
    const path = machine.bmpPath ?? machinePath(raw.machines?.find?.((m) => m?.id === machine.id) ?? null);
    if (!path) continue;
    const absolute = resolve(baseDir, path);
    const bytes = await readFile(absolute);
    const bmp = decodeBmp(bytes);
    machine.panel = bmp.pixels;
    machine.width = bmp.width;
    machine.height = bmp.height;
    machine.bmpPath = absolute;
    machine.bmpInfo = { width: bmp.width, height: bmp.height, bpp: bmp.bpp, bytes: bytes.length };
  }

  return { ticket, raw, ticketPath, baseDir };
}

export async function planRescueFile(filePath) {
  const { ticket } = await loadRescueTicket(filePath);
  return planRescue(ticket);
}

export async function acceptRescueFile(filePath) {
  const { ticket } = await loadRescueTicket(filePath);
  return acceptRescue(ticket);
}

export async function analyzeRescueFile(filePath) {
  const { ticket } = await loadRescueTicket(filePath);
  return analyzeRescue(ticket);
}
