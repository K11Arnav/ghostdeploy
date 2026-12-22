import type {
  AnalysisReport,
  GateStage,
  RolloutStrategyId,
  WorkspaceState,
} from '../../../src/shared/types';
import { createPreviewSession } from './previewData';

type ForgeBridge = typeof import('@forge/bridge');

let bridgePromise: Promise<ForgeBridge> | null = null;

/**
 * `@forge/bridge` connects to the parent frame at module-evaluation time and
 * throws outside Jira. Loading it lazily keeps the local preview alive while
 * still using the real bridge inside Jira.
 */
function loadBridge(): Promise<ForgeBridge> {
  if (!bridgePromise) bridgePromise = import('@forge/bridge');
  return bridgePromise;
}

export type ApiMode = 'live' | 'preview';

const preview = createPreviewSession();
let mode: ApiMode = 'live';
let previewReason = '';
const modeListeners = new Set<(mode: ApiMode, reason: string) => void>();

function emitMode(next: ApiMode, reason: string) {
  mode = next;
  previewReason = reason;
  modeListeners.forEach((listener) => listener(mode, previewReason));
}

export function getApiMode(): ApiMode {
  return mode;
}

export function getPreviewReason(): string {
  return previewReason;
}

export function onApiModeChange(listener: (mode: ApiMode, reason: string) => void): () => void {
  modeListeners.add(listener);
  return () => modeListeners.delete(listener);
}

/** Local dev / static preview detection — never true inside the Jira iframe (including forge tunnel). */
function outsideJira(): boolean {
  if (typeof window === 'undefined') return true;
  const fileProtocol = window.location.protocol === 'file:';
  const noBridgeHost = !window.parent || window.parent === window;
  return fileProtocol || noBridgeHost;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'The Forge bridge is unavailable outside Jira.';
}

/**
 * Inside Jira every wrapper awaits the real Forge resolver through
 * `@forge/bridge`. Outside Jira (localhost / file:// / no parent frame) the
 * bridge cannot exist, so we detect that up front and serve the deterministic
 * preview workspace instead of crashing on a missing `window.__bridge`.
 */
async function call<T>(name: string, payload: Record<string, unknown>, fallback: () => Promise<T>): Promise<T> {
  if (mode === 'preview') return fallback();

  // Provably outside Jira (localhost, file://, no parent frame): never touch the bridge.
  if (outsideJira()) {
    emitMode('preview', 'No Forge parent frame detected — running outside Jira.');
    return fallback();
  }

  try {
    const bridge = await loadBridge();
    const result = await bridge.invoke<T>(name, payload);
    if (mode !== 'live') emitMode('live', '');
    return result;
  } catch (error) {
    // The bridge throws this exact error when it cannot reach a Forge parent frame.
    const message = messageOf(error);
    if (/Unable to establish a connection with the Custom UI bridge/i.test(message)) {
      emitMode('preview', message);
      return fallback();
    }
    // Inside Jira any other resolver failure is a real error — let it surface.
    throw error;
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function getWorkspaceState(): Promise<WorkspaceState> {
  return call('getWorkspaceState', {}, async () => {
    await wait(380);
    return preview.workspace;
  });
}

export function analyzePr(prUrl: string): Promise<AnalysisReport> {
  return call('analyzePr', { prUrl }, () => preview.analyze(prUrl));
}

export function toggleCondition(
  conditionId: string,
  field: 'confirmed' | 'satisfied',
  value: boolean,
): Promise<AnalysisReport> {
  return call('toggleCondition', { conditionId, field, value }, () =>
    preview.toggleCondition(conditionId, field, value),
  );
}

export function addCondition(input: {
  title: string;
  detail: string;
  owner: string;
  blocksStage: GateStage;
  scopeLimit: string;
}): Promise<AnalysisReport> {
  return call('addCondition', input, () => preview.addCondition(input));
}

export function selectRolloutPlan(planId: RolloutStrategyId): Promise<AnalysisReport> {
  return call('selectRolloutPlan', { planId }, () => preview.selectPlan(planId));
}

export function createJiraTask(input: {
  fromId: string;
  title: string;
  description: string;
}): Promise<{ jiraKey: string; url: string; report: AnalysisReport }> {
  return call('createJiraTask', input, () => preview.createTask(input));
}

export function seedDemoIncidents(): Promise<{ createdKeys: string[]; report: AnalysisReport | null }> {
  return call('seedDemoIncidents', {}, () => preview.seedIncidents());
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!outsideJira()) {
    try {
      const bridge = await loadBridge();
      await bridge.router.open(url);
      return;
    } catch {
      // fall through to window.open
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function errorMessage(error: unknown): string {
  return messageOf(error);
}
