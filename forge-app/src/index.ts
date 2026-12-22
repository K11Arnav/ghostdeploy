import Resolver from '@forge/resolver';
import { DEMO_PRESETS } from './analyzer/presets';
import { parsePullRequestInput, resolvePullRequestSnapshot } from './analyzer/github';
import { analyzePullRequest, recomputeGates, type JiraIncidentInput } from './analyzer/engine';
import { createRemediationIssue, getJiraContext, searchProjectIncidents, seedDemoIncidents } from './jira/client';
import {
  applyStoredUserState,
  buildStoredState,
  contextStorageKey,
  loadRepoManifestCache,
  loadSeededIncidentsCount,
  loadStoredState,
  saveRepoManifestCache,
  saveSeededIncidentsCount,
  saveStoredState,
  type StoredWorkspaceState,
} from './storage/store';
import type {
  AnalysisReport,
  Finding,
  GateStage,
  JiraContextInfo,
  ReleaseCondition,
  RolloutStrategyId,
  WorkspaceState,
} from './shared/types';

/** Resolver payloads mirror `static/ui/src/api.ts`. */
interface AnalyzePrPayload {
  prUrl: string;
}

interface ToggleConditionPayload {
  conditionId: string;
  field?: 'confirmed' | 'satisfied';
  value?: boolean;
  confirmed?: boolean;
  satisfied?: boolean;
  id?: string;
}

interface AddConditionPayload {
  title: string;
  detail?: string;
  description?: string;
  owner?: string;
  blocksStage?: GateStage | string;
  scopeLimit?: string;
  confirmed?: boolean;
  satisfied?: boolean;
  linkedJiraKey?: string;
}

interface SelectRolloutPlanPayload {
  planId: RolloutStrategyId;
  selectedRolloutPlanId?: RolloutStrategyId;
}

interface CreateJiraTaskPayload {
  fromId?: string;
  conditionId?: string;
  findingId?: string;
  title?: string;
  summary?: string;
  description?: string;
  projectKey?: string;
  parentIssueKey?: string;
}

interface SeedIncidentsPayload {
  projectKey?: string;
}

interface CreateJiraTaskResult {
  jiraKey: string;
  url: string;
  report: AnalysisReport;
}

interface SeedIncidentsResult {
  createdKeys: string[];
  report: AnalysisReport | null;
}

type LoosePayload = Record<string, any> | undefined;

const VALID_STAGES: GateStage[] = ['MERGE', 'DEPLOY', 'EXPOSE'];
const VALID_PLANS: RolloutStrategyId[] = ['feature-flag-canary', 'shadow-comparison', 'expand-migrate-contract'];

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function normalizeStage(value: unknown, fallback: GateStage = 'EXPOSE'): GateStage {
  const stage = readString(value)?.toUpperCase() as GateStage | undefined;
  return stage && VALID_STAGES.includes(stage) ? stage : fallback;
}

function resolveProjectKey(payload: LoosePayload, context: JiraContextInfo): string | undefined {
  return (
    readString(payload?.projectKey) ??
    context.projectKey ??
    (context.issueKey ? context.issueKey.split('-')[0] : undefined)
  );
}

async function loadCurrentReport(
  context: JiraContextInfo,
  storageKey: string
): Promise<{ report: AnalysisReport | null; stored: StoredWorkspaceState | null }> {
  const stored = await loadStoredState(storageKey);
  if (!stored?.report) return { report: null, stored };
  return { report: recomputeGates({ ...stored.report, jiraContext: context }), stored };
}

async function persistReport(report: AnalysisReport, storageKey: string): Promise<void> {
  const seeded = await loadSeededIncidentsCount(storageKey);
  await saveStoredState(buildStoredState(report, storageKey, seeded));
}

async function fetchPullRequestSnapshot(prUrl: string) {
  const ref = parsePullRequestInput(prUrl);
  const cachedManifest = ref ? await loadRepoManifestCache(ref.owner, ref.repo) : null;
  const snapshot = await resolvePullRequestSnapshot(prUrl, cachedManifest);
  if (ref && snapshot.serviceGraph) {
    await saveRepoManifestCache(ref.owner, ref.repo, snapshot.serviceGraph);
  }
  return snapshot;
}

/**
 * Fetches the PR (live GitHub, preset fallback), runs the deterministic engine
 * with current Jira incident history and re-applies persisted user decisions
 * when the same PR is re-analyzed.
 */
async function analyzeWithContext(
  jiraContext: JiraContextInfo,
  prUrl: string,
  stored: StoredWorkspaceState | null,
  jiraIssues: JiraIncidentInput[],
  preloadedSnapshot?: Awaited<ReturnType<typeof resolvePullRequestSnapshot>>
): Promise<AnalysisReport> {
  const snapshot = preloadedSnapshot ?? (await fetchPullRequestSnapshot(prUrl));
  const fresh = analyzePullRequest({ snapshot, jiraContext, jiraIssues });
  const report = applyStoredUserState(fresh, stored);
  report.jiraContext = jiraContext;
  return recomputeGates(report);
}

function fallbackConditionDescription(condition: ReleaseCondition, report: AnalysisReport): string {
  return [
    condition.detail,
    '',
    `Blocks stage: ${condition.blocksStage}`,
    `Scope limit: ${condition.scopeLimit}`,
    `Owner: ${condition.owner}`,
    condition.sourceQuote
      ? `Source: "${condition.sourceQuote}" — @${condition.sourceAuthor ?? 'reviewer'}${condition.sourceUrl ? ` (${condition.sourceUrl})` : ''}`
      : '',
    '',
    `PR: ${report.pr.url}`,
    'Created by GhostDeploy from a tracked release condition.',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

function fallbackFindingDescription(finding: Finding, report: AnalysisReport): string {
  return [
    finding.description,
    '',
    `Why it matters: ${finding.whyItMatters}`,
    `Evidence (${finding.file ?? 'diff'}): ${finding.evidence}`,
    `Recommendation: ${finding.recommendation}`,
    `Blocks stage: ${finding.blocksStage}`,
    `Owner: ${finding.owner} · Confidence: ${finding.confidence}`,
    '',
    `PR: ${report.pr.url}`,
    'Created by GhostDeploy from PR analysis.',
  ].join('\n');
}

const resolver = new Resolver();

// 1. Load persisted workspace state for the current Jira context.
resolver.define<LoosePayload, WorkspaceState>('getWorkspaceState', async ({ context }) => {
  const jiraContext = await getJiraContext(context);
  const storageKey = contextStorageKey(jiraContext);
  const { report } = await loadCurrentReport(jiraContext, storageKey);
  const seededIncidentsCount = await loadSeededIncidentsCount(storageKey);
  return {
    jiraContext,
    report,
    presets: DEMO_PRESETS.map((preset) => ({ ...preset })),
    seededIncidentsCount,
  };
});

// 2. Fetch + analyze a PR, returning the full report.
resolver.define<AnalyzePrPayload, AnalysisReport>('analyzePr', async ({ payload, context }) => {
  const jiraContext = await getJiraContext(context);
  const storageKey = contextStorageKey(jiraContext);
  const prUrl =
    readString(payload?.prUrl) ?? readString((payload as LoosePayload)?.url) ?? readString((payload as LoosePayload)?.pullRequestUrl);
  if (!prUrl) {
    throw new Error('Provide a GitHub pull request URL, e.g. https://github.com/owner/repo/pull/123.');
  }

  const [jiraIssues, stored, snapshot] = await Promise.all([
    jiraContext.projectKey
      ? searchProjectIncidents(jiraContext.projectKey, jiraContext.siteUrl)
      : Promise.resolve([]),
    loadStoredState(storageKey),
    fetchPullRequestSnapshot(prUrl),
  ]);
  const report = await analyzeWithContext(jiraContext, prUrl, stored, jiraIssues, snapshot);
  await persistReport(report, storageKey);
  return report;
});

// 3. Set/toggle confirmed|satisfied on a condition, then recompute the 3 gates.
resolver.define<ToggleConditionPayload, AnalysisReport>('toggleCondition', async ({ payload, context }) => {
  const jiraContext = await getJiraContext(context);
  const storageKey = contextStorageKey(jiraContext);
  const { report } = await loadCurrentReport(jiraContext, storageKey);
  if (!report) {
    throw new Error('Analyze a pull request before updating release conditions.');
  }

  const loose = payload as LoosePayload;
  const conditionId = readString(payload?.conditionId) ?? readString(loose?.id) ?? readString(loose?.fromId);
  const condition = report.conditions.find((item) => item.id === conditionId);
  if (!condition) {
    throw new Error(`Release condition not found: ${conditionId ?? '(missing conditionId)'}`);
  }

  const field = readString(payload?.field)?.toLowerCase();
  const explicitValue =
    readBoolean(payload?.value) ??
    readBoolean(field === 'confirmed' ? payload?.confirmed : field === 'satisfied' ? payload?.satisfied : undefined);

  if (field === 'confirmed' || field === 'satisfied') {
    condition[field] = explicitValue !== undefined ? explicitValue : !condition[field];
  } else if (typeof payload?.confirmed === 'boolean' || typeof payload?.satisfied === 'boolean') {
    if (typeof payload?.confirmed === 'boolean') condition.confirmed = payload.confirmed;
    if (typeof payload?.satisfied === 'boolean') condition.satisfied = payload.satisfied;
  } else {
    // Legacy toggle: flip `satisfied` (and confirm implicitly when marking it satisfied).
    condition.satisfied = explicitValue !== undefined ? explicitValue : !condition.satisfied;
    if (condition.satisfied) condition.confirmed = true;
  }

  recomputeGates(report);
  await persistReport(report, storageKey);
  return report;
});

// 4. Add a manual release condition.
resolver.define<AddConditionPayload, AnalysisReport>('addCondition', async ({ payload, context }) => {
  const jiraContext = await getJiraContext(context);
  const storageKey = contextStorageKey(jiraContext);
  const { report } = await loadCurrentReport(jiraContext, storageKey);
  if (!report) {
    throw new Error('Analyze a pull request before adding release conditions.');
  }

  const title = readString(payload?.title) ?? readString((payload as LoosePayload)?.summary);
  if (!title) {
    throw new Error('Provide a title for the new release condition.');
  }

  const condition: ReleaseCondition = {
    id: `cond-manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    detail:
      readString(payload?.detail) ??
      readString(payload?.description) ??
      'Manually added by a reviewer; confirm scope and evidence before marking satisfied.',
    owner: readString(payload?.owner) ?? 'manual reviewer',
    blocksStage: normalizeStage(payload?.blocksStage, 'EXPOSE'),
    scopeLimit: readString(payload?.scopeLimit) ?? 'Manual condition',
    origin: 'manual',
    confirmed: readBoolean(payload?.confirmed) ?? true,
    satisfied: readBoolean(payload?.satisfied) ?? false,
    linkedJiraKey: readString(payload?.linkedJiraKey),
  };

  report.conditions.push(condition);
  recomputeGates(report);
  await persistReport(report, storageKey);
  return report;
});

// 5. Select which rollout plan is active.
resolver.define<SelectRolloutPlanPayload, AnalysisReport>('selectRolloutPlan', async ({ payload, context }) => {
  const jiraContext = await getJiraContext(context);
  const storageKey = contextStorageKey(jiraContext);
  const { report } = await loadCurrentReport(jiraContext, storageKey);
  if (!report) {
    throw new Error('Analyze a pull request before selecting a rollout plan.');
  }

  const planId = (readString(payload?.planId) ??
    readString(payload?.selectedRolloutPlanId) ??
    readString((payload as LoosePayload)?.id)) as RolloutStrategyId | undefined;
  if (!planId || !VALID_PLANS.includes(planId)) {
    throw new Error(`Unknown rollout plan: ${planId ?? '(missing planId)'}`);
  }
  if (!report.rolloutPlans.some((plan) => plan.id === planId)) {
    throw new Error(`Rollout plan ${planId} is not available for this report.`);
  }

  report.selectedRolloutPlanId = planId;
  recomputeGates(report);
  await persistReport(report, storageKey);
  return report;
});

// 6. Create a real Jira follow-up task from a condition or finding, linked to the issue.
resolver.define<CreateJiraTaskPayload, CreateJiraTaskResult>('createJiraTask', async ({ payload, context }) => {
  const jiraContext = await getJiraContext(context);
  const storageKey = contextStorageKey(jiraContext);
  const { report } = await loadCurrentReport(jiraContext, storageKey);
  if (!report) {
    throw new Error('Analyze a pull request before creating a Jira task.');
  }

  const loose = payload as LoosePayload;
  const fromId =
    readString(payload?.fromId) ?? readString(payload?.conditionId) ?? readString(payload?.findingId);
  const condition = fromId ? report.conditions.find((item) => item.id === fromId) : undefined;
  const finding = fromId ? report.findings.find((item) => item.id === fromId) : undefined;

  let title = readString(payload?.title) ?? readString(payload?.summary);
  let description = readString(payload?.description);

  if (!title) {
    if (condition) {
      title = `[GhostDeploy] ${condition.title}`;
      description = description ?? fallbackConditionDescription(condition, report);
    } else if (finding) {
      title = `[GhostDeploy] ${finding.title}`;
      description = description ?? fallbackFindingDescription(finding, report);
    } else {
      throw new Error('Provide a condition/finding id (fromId) or a title for the Jira task.');
    }
  }
  if (!description) {
    description = [
      `Created by GhostDeploy from ${report.pr.url}`,
      '',
      `PR: ${report.pr.title} (${report.pr.owner}/${report.pr.repo}#${report.pr.number})`,
      `Gates: MERGE ${report.gates.merge.status} · DEPLOY ${report.gates.deploy.status} · EXPOSE ${report.gates.expose.status}`,
    ].join('\n');
  }

  const projectKey = resolveProjectKey(loose, jiraContext);
  if (!projectKey) {
    throw new Error(
      'GhostDeploy needs a Jira project to create the task. Open it from an issue or project page, or pass projectKey.'
    );
  }
  const parentIssueKey = readString(payload?.parentIssueKey) ?? jiraContext.issueKey;

  const created = await createRemediationIssue({ projectKey, parentIssueKey, title, description });
  report.createdTasks.push({
    jiraKey: created.jiraKey,
    summary: title,
    url: created.url,
    fromId: fromId ?? 'manual',
    createdAt: new Date().toISOString(),
  });
  if (condition) condition.linkedJiraKey = created.jiraKey;
  if (finding) finding.linkedJiraKey = created.jiraKey;

  recomputeGates(report);
  await persistReport(report, storageKey);
  return { jiraKey: created.jiraKey, url: created.url, report };
});

// 7. Seed the 3 realistic historical incidents, then refresh incident matching.
resolver.define<SeedIncidentsPayload, SeedIncidentsResult>('seedDemoIncidents', async ({ payload, context }) => {
  const jiraContext = await getJiraContext(context);
  const storageKey = contextStorageKey(jiraContext);
  const projectKey = resolveProjectKey(payload as LoosePayload, jiraContext);
  if (!projectKey) {
    throw new Error(
      'GhostDeploy needs a Jira project to seed demo incidents. Open it from an issue or project page.'
    );
  }

  const result = await seedDemoIncidents(projectKey, jiraContext.siteUrl);
  const createdKeys = result.incidents
    .filter((incident) => incident.created && incident.jiraKey)
    .map((incident) => incident.jiraKey);
  const presentCount = result.incidents.filter((incident) => incident.jiraKey).length;
  if (presentCount > 0) {
    await saveSeededIncidentsCount(storageKey, presentCount);
  }

  const stored = await loadStoredState(storageKey);
  if (!stored?.report) {
    return { createdKeys, report: null };
  }

  let report: AnalysisReport;
  try {
    const jiraIssues = await searchProjectIncidents(projectKey, jiraContext.siteUrl);
    report = await analyzeWithContext(jiraContext, stored.report.pr.url, stored, jiraIssues);
  } catch {
    // Keep the stored analysis if the PR snapshot cannot be refreshed right now.
    report = recomputeGates({ ...stored.report, jiraContext });
  }
  await persistReport(report, storageKey);
  return { createdKeys, report };
});

export { rovoAnalyzePr, rovoGetGates, rovoCreateTask } from './rovo/actions';

export const handler = resolver.getDefinitions();
