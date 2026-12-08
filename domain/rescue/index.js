import { acceptRescue } from './accept.js';
import { buildPlannedPanels, buildRescueModel } from './model.js';
import { findUnsatConstraintCore, solveModel } from './solve.js';

export { decodeBmp } from './bmp.js';
export { normalizeTicket, normalizeMachine, normalizeZone } from './normalize.js';
export { buildRescueModel, mapWallToDevice, enumerateRegionPoints } from './model.js';
export { solveModel, searchFeasible, findUnsatConstraintCore } from './solve.js';
export { auditDeliveredPanels, acceptRescue } from './accept.js';

export function planRescue(input) {
  const model = buildRescueModel(input, { mode: 'plan' });
  const result = solveModel(model);
  if (result.status === 'no-plan') {
    result.unsatCore = findUnsatConstraintCore(model);
    result.retainOriginalState = true;
  } else {
    result.panels = buildPlannedPanels(model.ticket, result.codeAssignments);
  }
  return result;
}

function publicPlan(plan) {
  if (plan.status === 'no-plan') {
    return {
      status: 'no-plan',
      decision: '无方案，保留原机状态',
      retainOriginalState: true,
      unsatCore: plan.unsatCore ?? [],
      objective: null,
      activeBackupIds: [],
      switchStates: {},
      codeAssignments: {},
      constraintResults: [],
      sharedPixels: plan.sharedPixels ?? [],
      candidates: []
    };
  }
  return {
    status: 'feasible',
    decision: '已得到最小备机数与最小救援最大偏差方案',
    retainOriginalState: false,
    objective: plan.objective,
    activeBackupIds: plan.activeBackupIds,
    switchStates: plan.switchStates,
    configurationId: plan.configurationId,
    codeAssignments: plan.codeAssignments,
    constraintResults: plan.constraintResults,
    sharedPixels: plan.sharedPixels,
    candidates: plan.candidates
  };
}

export function decideOverall(plan, acceptance) {
  if (acceptance?.verdict === 'rejected' && acceptance.reason?.includes('实交 BMP')) {
    return { verdict: 'rejected', decision: '拒验', signable: false, primaryStage: 'delivery' };
  }
  if (plan.status === 'no-plan') {
    return {
      verdict: 'no-plan',
      decision: '无可行烧录组合，保留工单固定的原机状态',
      signable: false,
      primaryStage: 'planning'
    };
  }
  if (acceptance?.verdict === 'rejected') {
    return { verdict: 'rejected', decision: '拒验', signable: false, primaryStage: 'measurements' };
  }
  if (acceptance?.verdict === 'deferred') {
    return { verdict: 'deferred', decision: '暂缓确认', signable: false, primaryStage: 'acceptance' };
  }
  if (acceptance?.verdict === 'signed') {
    return { verdict: 'signed', decision: '签收', signable: true, primaryStage: 'acceptance' };
  }
  return { verdict: 'error', decision: '分析未完成', signable: false, primaryStage: 'unknown' };
}

export function analyzeRescue(input) {
  const plan = planRescue(input);
  let acceptance;
  let acceptanceError = null;
  try {
    acceptance = acceptRescue(input);
  } catch (error) {
    acceptance = null;
    acceptanceError = { name: error.name, message: error.message, stack: error.stack };
  }
  const overall = decideOverall(plan, acceptance);
  return {
    schema: 'rescue-ticket-analysis/v1',
    overall,
    plan: publicPlan(plan),
    acceptance,
    acceptanceError
  };
}

// 常见调用名别名，便于外部测试或脚本按业务语义引用。
export const solveRescueTicket = analyzeRescue;
export const resolveRescueTicket = analyzeRescue;
export const evaluateRescueTicket = analyzeRescue;
export const runRescueTicket = analyzeRescue;
export const planTicket = planRescue;
export const acceptTicket = acceptRescue;

