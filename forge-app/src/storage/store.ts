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

/** Persists state for a context. Storage failures are logged, never fatal to the request. */
export async function saveStoredState(state: StoredWorkspaceState): Promise<void> {
  try {
    await kvs.set(kvsKey(state.contextKey), state);
  } catch (error) {
    console.warn(`GhostDeploy: failed to persist ${state.contextKey}: ${(error as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// Repo manifest cache — reuses auto-discovered topology across PRs on a repo
// ---------------------------------------------------------------------------

const MAX_MANIFEST_CACHE_BYTES = 32000;

function manifestCacheKey(owner: string, repo: string): string {
  return `manifest:${owner.toLowerCase()}/${repo.toLowerCase()}`;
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
 * PR: toggled `confirmed`/`satisfied` flags, manual conditions, created Jira tasks
 * and the selected rollout plan. Findings and diff-derived items stay fresh.
 */
export function applyStoredUserState(report: AnalysisReport, stored: StoredWorkspaceState | null): AnalysisReport {
  if (!stored || stored.prUrl !== report.pr.url) return report;

  const conditions: ReleaseCondition[] = report.conditions.map((condition) => {
    if (condition.origin === 'manual') return condition;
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
