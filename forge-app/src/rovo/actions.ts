import { analyzePullRequest, recomputeGates } from '../analyzer/engine';
import { parsePullRequestInput, resolvePullRequestSnapshot } from '../analyzer/github';
import { createRemediationIssue, searchProjectIncidents, verifyJiraAccess } from '../jira/client';
import {
  applyStoredUserState,
  buildStoredState,
  contextStorageKey,
  loadRepoManifestCache,
  loadSeededIncidentsCount,
  loadStoredState,
  saveRepoManifestCache,
  saveStoredState,
} from '../storage/store';
import type { AnalysisReport, Finding, ReleaseCondition, ReviewCommentExcerpt } from '../shared/types';

type LooseRecord = Record<string, any>;

function asRecord(value: unknown): LooseRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as LooseRecord) : {};
}

/**
 * Forge Rovo actions may deliver inputs directly (`{ prUrl, projectKey }`) or
 * wrapped in a payload envelope (`{ payload: { prUrl, projectKey } }`).
 */
function unwrapPayload(payload: unknown): LooseRecord {
  let current = asRecord(payload);
  for (let depth = 0; depth < 3; depth += 1) {
    const nested = asRecord(current.payload);
    if (Object.keys(nested).length > 0) {
      current = nested;
      continue;
    }
    break;
  }
  return current;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function contextIssueKey(context: unknown): string | undefined {
  const ctx = asRecord(context);
  const extension = asRecord(ctx.extension);
  return (
    readString(extension.issueKey) ??
    readString(asRecord(extension.issue).key) ??
    readString(ctx.issueKey) ??
    readString(asRecord(ctx.issue).key)
  );
}

function contextProjectKey(context: unknown): string | undefined {
  const ctx = asRecord(context);
  const extension = asRecord(ctx.extension);
  return (
    readString(extension.projectKey) ??
    readString(asRecord(extension.project).key) ??
    readString(ctx.projectKey) ??
    readString(asRecord(ctx.project).key)
  );
}

function contextSiteUrl(context: unknown): string | undefined {
  const ctx = asRecord(context);
  const extension = asRecord(ctx.extension);
  return readString(ctx.siteUrl) ?? readString(extension.siteUrl);
}

function sanitizeAndTruncate(text: string, maxLen: number): string {
  const cleaned = text.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`;
}

function compactPr(pr: AnalysisReport['pr']) {
  return {
    url: pr.url,
    title: pr.title,
    author: pr.author,
    headSha: pr.headSha,
    ciStatus: pr.ciStatus,
    dataSource: pr.dataSource,
    flakyChecks: pr.flakyChecks ?? [],
  };
}

function compactFinding(finding: Finding) {
  return {
    id: finding.id,
    category: finding.category,
    severity: finding.severity,
    title: finding.title,
    file: finding.file ?? null,
    evidence: sanitizeAndTruncate(finding.evidence, 240),
    blocksStage: finding.blocksStage,
    recommendation: finding.recommendation,
    confidence: finding.confidence,
  };
}

function compactCondition(condition: ReleaseCondition) {
  return {
    id: condition.id,
    title: condition.title,
    blocksStage: condition.blocksStage,
    scopeLimit: condition.scopeLimit,
    origin: condition.origin,
    sourceAuthor: condition.sourceAuthor ?? null,
    confirmed: condition.confirmed,
    satisfied: condition.satisfied,
    postRollout: Boolean(condition.postRollout),
  };
}

function compactReview(review: ReviewCommentExcerpt) {
  return {
    author: review.author,
    state: review.state,
    body: sanitizeAndTruncate(review.body, 300),
    url: review.url,
    createdAt: review.createdAt,
    commitId: review.commitId ?? null,
  };
}

/**
 * Rovo action `rovo-analyze-pr`: fetches a public GitHub PR live (with repo
 * manifest cache + preset fallback), matches live Jira incidents when a project
 * key is supplied, syncs with Forge KVS, and returns a concise, high-signal
 * release-risk summary.
 */
export async function rovoAnalyzePr(payload: unknown, context?: unknown) {
  const input = unwrapPayload(payload);
  const eventContext = context ?? asRecord(payload).context;
  const prUrl =
    readString(input.prUrl) ?? readString(input.url) ?? readString(input.pullRequestUrl) ?? readString(input.pullRequest);
  if (!prUrl) {
    throw new Error('Provide a GitHub pull request URL, e.g. https://github.com/owner/repo/pull/123.');
  }

  const issueKey = readString(input.issueKey) ?? readString(input.key) ?? contextIssueKey(eventContext);
  const projectKey =
    readString(input.projectKey) ??
    (issueKey ? issueKey.split('-')[0] : undefined) ??
    contextProjectKey(eventContext);
  const siteUrl = readString(input.siteUrl) ?? contextSiteUrl(eventContext);

  const hasJiraTarget = Boolean(issueKey || projectKey);
  let jiraAuthorized = false;
  let jiraAccessDenied = false;
  if (hasJiraTarget) {
    const access = await verifyJiraAccess({ issueKey, projectKey });
    jiraAuthorized = access.allowed;
    jiraAccessDenied = !access.allowed;
  }

  const jiraContext = jiraAuthorized
    ? {
        ...(issueKey ? { issueKey } : {}),
        ...(projectKey ? { projectKey } : {}),
        ...(siteUrl ? { siteUrl } : {}),
        isProjectPage: !issueKey && Boolean(projectKey),
      }
    : { isProjectPage: false };
  const storageKey = jiraAuthorized ? contextStorageKey(jiraContext) : null;

  const ref = parsePullRequestInput(prUrl);
  const [snapshot, jiraIssues, stored] = await Promise.all([
    (async () => {
      const cachedManifest = ref ? await loadRepoManifestCache(ref.owner, ref.repo) : null;
      const resolved = await resolvePullRequestSnapshot(prUrl, cachedManifest);
      if (ref && resolved.serviceGraph) {
        await saveRepoManifestCache(ref.owner, ref.repo, resolved.serviceGraph);
      }
      return resolved;
    })(),
    jiraAuthorized && projectKey ? searchProjectIncidents(projectKey, siteUrl) : Promise.resolve([]),
    storageKey ? loadStoredState(storageKey) : Promise.resolve(null),
  ]);

  const fresh = analyzePullRequest({
    snapshot,
    jiraContext,
    jiraIssues,
  });
  const report = storageKey ? applyStoredUserState(fresh, stored) : fresh;
  report.jiraContext = jiraContext;
  recomputeGates(report);

  if (storageKey) {
    const seededCount = await loadSeededIncidentsCount(storageKey);
    await saveStoredState(buildStoredState(report, storageKey, seededCount));
  }

  const recommendedPlan =
    report.rolloutPlans.find((plan) => plan.recommended) ??
    report.rolloutPlans.find((plan) => plan.id === report.selectedRolloutPlanId) ??
    report.rolloutPlans[0];

  return {
    ...(jiraAccessDenied
      ? {
          jiraAuthorized: false,
          jiraAccessNotice:
            'Access denied for the supplied Jira issue or project; skipped Jira incident lookup and workspace persistence.',
        }
      : {}),
    pr: {
      ...compactPr(report.pr),
      skippedChecksCount: report.pr.skippedChecksCount ?? 0,
    },
    gates: {
      merge: report.gates.merge,
      deploy: report.gates.deploy,
      expose: report.gates.expose,
    },
    riskScore: report.riskScore,
    riskTier: report.riskTier,
    reversibility: report.reversibility,
    blastRadius: {
      graphSource: report.blastRadius.graphSource,
      edges: report.blastRadius.edges.slice(0, 24),
      edgesTruncated: report.blastRadius.edges.length > 24,
      callers: report.blastRadius.callers ?? null,
      manifestProvenance: report.blastRadius.manifestProvenance ?? null,
      impactedServicesCount: report.blastRadius.impactedServicesCount,
      impactedTeams: report.blastRadius.impactedTeams,
      topNodes: report.blastRadius.nodes.slice(0, 10).map((node) => ({
        id: node.id,
        label: node.label,
        kind: node.kind,
        owner: node.owner,
        risk: node.risk,
        tier: node.tier,
        reason: node.reason,
      })),
    },
    findings: report.findings.map(compactFinding),
    conditions: report.conditions.map(compactCondition),
    incidents: report.incidents
      .filter((incident) => incident.source === 'jira-live')
      .map((incident) => ({
        jiraKey: incident.jiraKey,
        summary: incident.summary,
        status: incident.status,
        priority: incident.priority,
        url: incident.url,
        matchedReason: incident.matchedReason,
        overlapScore: incident.overlapScore,
        requiredRegressionCheck: incident.requiredRegressionCheck,
      })),
    recommendedRolloutPlan: recommendedPlan
      ? {
          id: recommendedPlan.id,
          name: recommendedPlan.name,
          fitScore: recommendedPlan.fitScore,
          recoveryStrategy: recommendedPlan.recoveryStrategy,
          combinedRolloutSequence: report.combinedRolloutSequence,
        }
      : null,
    reviewComments: report.reviewComments.slice(0, 8).map(compactReview),
  };
}

/**
 * Rovo action `rovo-get-gates`: loads the persisted GhostDeploy analysis for a
 * Jira issue or project from Forge KVS and reports gate status, open
 * conditions, selected rollout plan and created follow-up tasks.
 */
export async function rovoGetGates(payload: unknown, context?: unknown) {
  const input = unwrapPayload(payload);
  const eventContext = context ?? asRecord(payload).context;
  const issueKey = readString(input.issueKey) ?? readString(input.key);
  const projectKey =
    readString(input.projectKey) ??
    (issueKey ? issueKey.split('-')[0] : undefined) ??
    contextProjectKey(eventContext);

  if (!issueKey && !projectKey) {
    return {
      found: false,
      message: 'Provide either an issueKey (e.g. SCRUM-1) or a projectKey (e.g. SCRUM) to load saved GhostDeploy gates.',
    };
  }

  const access = await verifyJiraAccess({ issueKey, projectKey });
  if (!access.allowed) {
    return {
      found: false,
      authorized: false,
      message: 'Access denied: you do not have permission to view this Jira issue or project.',
    };
  }

  const jiraContext = {
    ...(issueKey ? { issueKey } : {}),
    ...(projectKey ? { projectKey } : {}),
    isProjectPage: !issueKey,
  };
  const storageKey = contextStorageKey(jiraContext);
  const stored = await loadStoredState(storageKey);
  if (!stored?.report) {
    return {
      found: false,
      storageKey,
      issueKey: issueKey ?? null,
      projectKey: projectKey ?? null,
      message: `No saved GhostDeploy analysis found for ${storageKey}. Analyze a pull request with rovo-analyze-pr or open GhostDeploy on this issue/project first.`,
    };
  }

  const report = recomputeGates(JSON.parse(JSON.stringify(stored.report)) as AnalysisReport);
  const selectedPlan =
    report.rolloutPlans.find((plan) => plan.id === report.selectedRolloutPlanId) ??
    report.rolloutPlans.find((plan) => plan.recommended) ??
    null;
  const openConditions = report.conditions.filter((condition) => !condition.satisfied);
  const satisfiedCount = report.conditions.filter((condition) => condition.satisfied).length;

  return {
    found: true,
    storageKey,
    issueKey: issueKey ?? null,
    projectKey: projectKey ?? null,
    analyzedAt: report.analyzedAt,
    pr: compactPr(report.pr),
    callerEvidence: report.blastRadius.callers ?? null,
    gates: {
      merge: report.gates.merge,
      deploy: report.gates.deploy,
      expose: report.gates.expose,
    },
    riskScore: report.riskScore,
    riskTier: report.riskTier,
    openConditions,
    satisfiedCount,
    totalConditions: report.conditions.length,
    selectedRolloutPlan: selectedPlan,
    createdTasks: report.createdTasks,
  };
}

/**
 * Rovo action `rovo-create-task`: creates a real Jira remediation / cleanup
 * task via Jira REST API v3 and optionally links it to a parent issue.
 */
export async function rovoCreateTask(payload: unknown, context?: unknown) {
  const input = unwrapPayload(payload);
  const eventContext = context ?? asRecord(payload).context;
  const projectKey = readString(input.projectKey) ?? contextProjectKey(eventContext);
  const title = readString(input.title) ?? readString(input.summary);
  const description = readString(input.description) ?? readString(input.details);
  const parentIssueKey = readString(input.parentIssueKey) ?? readString(input.parentKey);

  if (!projectKey) {
    throw new Error('Provide a projectKey (e.g. SCRUM) where the Jira task should be created.');
  }
  if (!title) {
    throw new Error('Provide a title for the Jira task.');
  }
  if (!description) {
    throw new Error('Provide a description with evidence, scope limit and acceptance criteria for the Jira task.');
  }

  const created = await createRemediationIssue({
    projectKey,
    parentIssueKey,
    title,
    description,
  });

  // Sync created task back into any existing KVS report for the issue or project.
  const access = await verifyJiraAccess({ issueKey: parentIssueKey, projectKey });
  if (access.allowed) {
    const candidateKeys = [
      ...(parentIssueKey ? [contextStorageKey({ issueKey: parentIssueKey, projectKey, isProjectPage: false })] : []),
      contextStorageKey({ projectKey, isProjectPage: true }),
    ];
    for (const storageKey of candidateKeys) {
      const stored = await loadStoredState(storageKey);
      if (!stored?.report) continue;
      const report = JSON.parse(JSON.stringify(stored.report)) as AnalysisReport;
      if (!report.createdTasks.some((task) => task.jiraKey === created.jiraKey)) {
        report.createdTasks.push({
          jiraKey: created.jiraKey,
          summary: title,
          url: created.url,
          fromId: 'rovo',
          createdAt: new Date().toISOString(),
        });
      }
      recomputeGates(report);
      await saveStoredState(buildStoredState(report, storageKey, stored.seededIncidentsCount));
      break;
    }
  }

  return {
    created: true,
    jiraKey: created.jiraKey,
    url: created.url,
    projectKey,
    linkedTo: created.linked ? (parentIssueKey ?? null) : null,
    linkFailed: Boolean(parentIssueKey && !created.linked),
  };
}
