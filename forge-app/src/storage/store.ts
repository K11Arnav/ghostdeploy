import { kvs } from '@forge/kvs';
import type {
  AnalysisReport,
  JiraContextInfo,
  ReleaseCondition,
  RolloutStrategyId,
} from '../shared/types';
import type { ServiceGraphManifest } from '../analyzer/presets';
import { recomputeGates } from '../analyzer/engine';

export interface StoredConditionState {
  confirmed: boolean;
  satisfied: boolean;
}

/** Per-context state persisted in Forge KVS. */
export interface StoredWorkspaceState {
  version: 1;
  contextKey: string;
  prUrl: string;
  headSha?: string;
  report: AnalysisReport;
  conditionStates: Record<string, StoredConditionState>;
  manualConditions: ReleaseCondition[];
  createdTasks: AnalysisReport['createdTasks'];
  selectedRolloutPlanId: RolloutStrategyId;
  seededIncidentsCount?: number;
  updatedAt: string;
}

/** Human-readable storage context, e.g. `issue:GD-12` or `project:GD`. */
export function contextStorageKey(context: JiraContextInfo): string {
  if (context.issueKey) return `issue:${context.issueKey}`;
  if (context.projectKey) return `project:${context.projectKey}`;
  return 'global';
}

function kvsKey(storageKey: string): string {
  const safe = storageKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return `ghostdeploy_state_${safe}`;
}

/** Loads persisted state for a context; returns null if missing or unreadable. */
export async function loadStoredState(storageKey: string): Promise<StoredWorkspaceState | null> {
  try {
    const stored = await kvs.get<StoredWorkspaceState>(kvsKey(storageKey));
    if (!stored || stored.version !== 1 || !stored.report) return null;
    return stored;
  } catch {
    return null;
  }
}

const MAX_STORED_STATE_BYTES = 200000;

function serializedByteSize(value: unknown): number {
  const json = JSON.stringify(value);
  return typeof Buffer !== 'undefined' ? Buffer.byteLength(json, 'utf8') : json.length;
}

function fitStoredState(state: StoredWorkspaceState): { payload: StoredWorkspaceState; bytes: number } {
  const initialBytes = serializedByteSize(state);
  if (initialBytes <= MAX_STORED_STATE_BYTES) {
    return { payload: state, bytes: initialBytes };
  }

  const trimmed = JSON.parse(JSON.stringify(state)) as StoredWorkspaceState;
  const trimSteps: Array<{
    patchMax: number;
    commentMax: number;
    maxComments?: number;
    maxFiles?: number;
    prBodyMax?: number;
    dropGeneratedManifest?: boolean;
  }> = [
    { patchMax: 400, commentMax: 400 },
    { patchMax: 120, commentMax: 200 },
    { patchMax: 0, commentMax: 160, maxComments: 12, prBodyMax: 1200 },
    { patchMax: 0, commentMax: 80, maxComments: 6, maxFiles: 60, prBodyMax: 400, dropGeneratedManifest: true },
    { patchMax: 0, commentMax: 0, maxComments: 0, maxFiles: 30, prBodyMax: 0, dropGeneratedManifest: true },
  ];

  let bytes = initialBytes;
  for (const step of trimSteps) {
    if (Array.isArray(trimmed.report.changedFiles)) {
      if (typeof step.maxFiles === 'number') {
        trimmed.report.changedFiles = trimmed.report.changedFiles.slice(0, step.maxFiles);
      }
      trimmed.report.changedFiles = trimmed.report.changedFiles.map((file) => ({
        ...file,
        patchPreview: step.patchMax > 0 ? (truncateText(file.patchPreview, step.patchMax) ?? '') : '',
      }));
    }

    if (Array.isArray(trimmed.report.reviewComments)) {
      if (typeof step.maxComments === 'number') {
        trimmed.report.reviewComments = trimmed.report.reviewComments.slice(0, step.maxComments);
      }
      trimmed.report.reviewComments = trimmed.report.reviewComments.map((comment) => ({
        ...comment,
        body: step.commentMax > 0 ? (truncateText(comment.body, step.commentMax) ?? '') : '',
      }));
    }

    if (typeof step.prBodyMax === 'number' && typeof trimmed.report.pr?.body === 'string') {
      trimmed.report.pr.body =
        step.prBodyMax > 0 ? (truncateText(trimmed.report.pr.body, step.prBodyMax) ?? '') : '';
    }

    if (step.dropGeneratedManifest && trimmed.report.blastRadius) {
      delete trimmed.report.blastRadius.generatedManifestJson;
      delete trimmed.report.blastRadius.callers;
    }

    bytes = serializedByteSize(trimmed);
    if (bytes <= MAX_STORED_STATE_BYTES) {
      return { payload: trimmed, bytes };
    }
  }

  return { payload: trimmed, bytes };
}

/** Persists state for a context. Storage failures are logged, never fatal to the request. */
export async function saveStoredState(state: StoredWorkspaceState): Promise<void> {
  const { payload, bytes } = fitStoredState(state);
  if (bytes > MAX_STORED_STATE_BYTES) {
    console.warn(
      `GhostDeploy: state payload for ${state.contextKey} is ${bytes} bytes after trimming (limit ${MAX_STORED_STATE_BYTES}).`
    );
  }
  try {
    await kvs.set(kvsKey(state.contextKey), payload);
  } catch (error) {
    console.warn(
      `GhostDeploy: failed to persist ${state.contextKey} (${bytes} bytes): ${(error as Error).message}`
    );
  }
}

// ---------------------------------------------------------------------------
// Repo manifest cache — reuses auto-discovered topology across PRs on a repo
// ---------------------------------------------------------------------------

const MAX_MANIFEST_CACHE_BYTES = 32000;

function manifestCacheKey(owner: string, repo: string): string {
  const safeOwner = owner.toLowerCase().replace(/[^A-Za-z0-9._-]/g, '_');
  const safeRepo = repo.toLowerCase().replace(/[^A-Za-z0-9._-]/g, '_');
  return `manifest_${safeOwner}__${safeRepo}`.slice(0, 100);
}

function truncateText(value: string | undefined, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function compactManifest(
  manifest: ServiceGraphManifest,
  maxNodes: number,
  maxEdges: number,
  maxFilesPerNode: number
): ServiceGraphManifest {
  const nodes = (manifest.nodes ?? []).slice(0, maxNodes).map((node) => ({
    ...node,
    label: truncateText(node.label, 80) ?? node.label,
    owner: truncateText(node.owner, 80) ?? node.owner,
    reason: truncateText(node.reason, 180) ?? node.reason,
    affectedFiles: node.affectedFiles
      ? node.affectedFiles.slice(0, maxFilesPerNode).map((file) => truncateText(file, 160) ?? file)
      : undefined,
  }));
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = (manifest.edges ?? [])
    .filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to))
    .slice(0, maxEdges)
    .map((edge) => ({
      ...edge,
      label: truncateText(edge.label, 60) ?? edge.label,
      source: truncateText(edge.source, 100) ?? edge.source,
    }));
  const clients = (manifest.clients ?? []).slice(0, 12).map((client) => ({
    ...client,
    label: truncateText(client.label, 80) ?? client.label,
    owner: truncateText(client.owner, 80) ?? client.owner,
    dependsOn: client.dependsOn ? client.dependsOn.slice(0, 8) : undefined,
  }));
  return {
    updatedAt: manifest.updatedAt,
    nodes,
    edges,
    clients,
    autoDiscovered: manifest.autoDiscovered,
    provenance: truncateText(manifest.provenance, 240),
  };
}

function fitManifestForCache(manifest: ServiceGraphManifest): ServiceGraphManifest | null {
  const attempts: Array<{ maxNodes: number; maxEdges: number; maxFiles: number; maxJson: number }> = [
    { maxNodes: 40, maxEdges: 80, maxFiles: 12, maxJson: 14000 },
    { maxNodes: 24, maxEdges: 48, maxFiles: 8, maxJson: 6000 },
    { maxNodes: 16, maxEdges: 32, maxFiles: 6, maxJson: 0 },
    { maxNodes: 10, maxEdges: 20, maxFiles: 4, maxJson: 0 },
    { maxNodes: 6, maxEdges: 12, maxFiles: 2, maxJson: 0 },
  ];
  for (const attempt of attempts) {
    const compact = compactManifest(manifest, attempt.maxNodes, attempt.maxEdges, attempt.maxFiles);
    if (
      attempt.maxJson > 0 &&
      manifest.generatedManifestJson &&
      manifest.generatedManifestJson.length <= attempt.maxJson
    ) {
      compact.generatedManifestJson = manifest.generatedManifestJson;
    }
    if (JSON.stringify(compact).length <= MAX_MANIFEST_CACHE_BYTES) return compact;
  }
  return null;
}

/** Loads a cached repo topology manifest for `owner/repo`; null when missing or unreadable. */
export async function loadRepoManifestCache(owner: string, repo: string): Promise<ServiceGraphManifest | null> {
  try {
    const cached = await kvs.get<ServiceGraphManifest>(manifestCacheKey(owner, repo));
    if (!cached || typeof cached !== 'object' || !Array.isArray(cached.nodes)) return null;
    return cached;
  } catch {
    return null;
  }
}

/** Persists a compact repo topology manifest (kept under Forge KVS' 32KB payload budget). */
export async function saveRepoManifestCache(owner: string, repo: string, manifest: ServiceGraphManifest): Promise<void> {
  try {
    if (!manifest || !Array.isArray(manifest.nodes) || manifest.nodes.length === 0) return;
    const compact = fitManifestForCache(manifest);
    if (!compact) return;
    await kvs.set(manifestCacheKey(owner, repo), compact);
  } catch (error) {
    console.warn(`GhostDeploy: failed to cache manifest for ${owner}/${repo}: ${(error as Error).message}`);
  }
}

function seededKey(storageKey: string): string {
  const safe = storageKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return `ghostdeploy_seeded_${safe}`;
}

/** Count of demo incidents seeded for this context (0 when never seeded). */
export async function loadSeededIncidentsCount(storageKey: string): Promise<number> {
  try {
    const value = await kvs.get<number>(seededKey(storageKey));
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

export async function saveSeededIncidentsCount(storageKey: string, count: number): Promise<void> {
  try {
    await kvs.set(seededKey(storageKey), count);
  } catch (error) {
    console.warn(`GhostDeploy: failed to persist seeded count for ${storageKey}: ${(error as Error).message}`);
  }
}

/** Captures toggled condition states, manual conditions, linked tasks and plan selection. */
export function buildStoredState(
  report: AnalysisReport,
  contextKey: string,
  seededIncidentsCount?: number
): StoredWorkspaceState {
  const conditionStates: Record<string, StoredConditionState> = {};
  const manualConditions: ReleaseCondition[] = [];

  for (const condition of report.conditions) {
    if (condition.origin === 'manual') {
      manualConditions.push({ ...condition });
    } else {
      conditionStates[condition.id] = { confirmed: condition.confirmed, satisfied: condition.satisfied };
    }
  }

  return {
    version: 1,
    contextKey,
    prUrl: report.pr.url,
    headSha: report.pr.headSha,
    report,
    conditionStates,
    manualConditions,
    createdTasks: report.createdTasks.map((task) => ({ ...task })),
    selectedRolloutPlanId: report.selectedRolloutPlanId,
    seededIncidentsCount,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Re-applies persisted user decisions onto a freshly analysed report for the same
 * PR: toggled `confirmed`/`satisfied` flags (only when the PR headSha is unchanged
 * so stale sign-offs never survive new commits), manual conditions, created Jira
 * tasks and the selected rollout plan. Findings and diff-derived items stay fresh.
 */
export function applyStoredUserState(report: AnalysisReport, stored: StoredWorkspaceState | null): AnalysisReport {
  if (!stored || stored.prUrl !== report.pr.url) return report;

  const storedHeadSha = stored.headSha ?? stored.report?.pr?.headSha;
  const sameHeadSha = Boolean(storedHeadSha && report.pr.headSha && storedHeadSha === report.pr.headSha);

  const conditions: ReleaseCondition[] = report.conditions.map((condition) => {
    if (condition.origin === 'manual' || !sameHeadSha) return condition;
    const saved = stored.conditionStates[condition.id];
    return saved ? { ...condition, confirmed: saved.confirmed, satisfied: saved.satisfied } : condition;
  });

  const existingIds = new Set(conditions.map((condition) => condition.id));
  for (const manual of stored.manualConditions ?? []) {
    if (!existingIds.has(manual.id)) {
      conditions.push({ ...manual });
      existingIds.add(manual.id);
    }
  }

  const createdTasks = stored.createdTasks.map((task) => ({ ...task }));
  for (const task of report.createdTasks) {
    if (!createdTasks.some((existing) => existing.jiraKey === task.jiraKey)) {
      createdTasks.push({ ...task });
    }
  }

  const selectedRolloutPlanId = report.rolloutPlans.some((plan) => plan.id === stored.selectedRolloutPlanId)
    ? stored.selectedRolloutPlanId
    : report.selectedRolloutPlanId;

  const next: AnalysisReport = {
    ...report,
    conditions,
    createdTasks,
    selectedRolloutPlanId,
  };
  return recomputeGates(next);
}
