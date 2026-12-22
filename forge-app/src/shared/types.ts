export type GateStatus = 'ALLOWED' | 'CONDITIONAL' | 'BLOCKED';
export type Severity = 'critical' | 'high' | 'medium' | 'low';
export type GateStage = 'MERGE' | 'DEPLOY' | 'EXPOSE';

export interface GateDecision {
  stage: GateStage;
  status: GateStatus;
  summary: string;
  blockers: string[];
}

export interface PullRequestSummary {
  url: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  body: string;
  state: string;
  merged: boolean;
  author: string;
  headSha: string;
  baseBranch: string;
  headBranch: string;
  changedFilesCount: number;
  additions: number;
  deletions: number;
  ciStatus: 'passing' | 'failing' | 'pending' | 'unknown';
  ciChecks: Array<{
    name: string;
    conclusion: string;
    url?: string;
  }>;
  /** Check names that failed/timed out/cancelled on one run and succeeded on another. */
  flakyChecks?: string[];
  /** Number of check runs whose conclusion was `skipped`. */
  skippedChecksCount?: number;
  /** True when GitHub pagination caps truncated files, reviews, comments, or checks. */
  truncated?: boolean;
  /** Number of changed files whose diff patch was omitted by GitHub. */
  missingPatchesCount?: number;
  dataSource: 'live-github' | 'fallback-snapshot';
  fetchedAt: string;
}

export interface ChangedFileSummary {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  category: 'api' | 'database' | 'pricing' | 'feature-flag' | 'frontend' | 'test' | 'config' | 'other';
  patchPreview: string;
}

export interface BlastNode {
  id: string;
  label: string;
  kind: 'changed' | 'service' | 'client' | 'database' | 'worker';
  owner: string;
  risk: 'critical' | 'high' | 'medium' | 'low';
  tier: 0 | 1 | 2;
  reason: string;
  affectedFiles?: string[];
}

export interface BlastEdge {
  from: string;
  to: string;
  label: string;
  confidence: 'confirmed' | 'inferred';
  source: string;
}

export interface FunctionLocation {
  file: string;
  name: string;
  line: number;
}

export interface CallerEvidence {
  paths: FunctionLocation[][];
  truncated: boolean;
}

export interface BlastRadiusGraph {
  callers?: CallerEvidence;
  nodes: BlastNode[];
  edges: BlastEdge[];
  graphSource: 'repo-manifest' | 'auto-discovered' | 'static-inference';
  freshness: string;
  impactedServicesCount: number;
  impactedTeams: string[];
  manifestProvenance?: string;
  generatedManifestJson?: string;
}

export interface Finding {
  id: string;
  category: 'api-contract' | 'schema-migration' | 'test-gap' | 'failure-mode' | 'performance' | 'feature-flag' | 'incident-overlap';
  severity: Severity;
  title: string;
  description: string;
  whyItMatters: string;
  evidence: string;
  file?: string;
  blocksStage: GateStage;
  owner: string;
  recommendation: string;
  confidence: 'high' | 'medium' | 'inferred';
  linkedJiraKey?: string;
}

export interface ReleaseCondition {
  id: string;
  title: string;
  detail: string;
  owner: string;
  blocksStage: GateStage;
  scopeLimit: string;
  sourceAuthor?: string;
  sourceUrl?: string;
  sourceQuote?: string;
  origin: 'inferred-from-review' | 'inferred-from-diff' | 'manual';
  confirmed: boolean;
  satisfied: boolean;
  /** Post-rollout obligation (e.g. feature-flag sunset) that does not block exposure itself. */
  postRollout?: boolean;
  /** Finding IDs that this condition explicitly mitigates once both confirmed and satisfied. */
  mitigatesFindingIds?: string[];
  linkedJiraKey?: string;
}

export interface HistoricalIncident {
  jiraKey: string;
  summary: string;
  status: string;
  priority: string;
  url: string;
  matchedReason: string;
  overlapScore: number;
  requiredRegressionCheck: string;
  source: 'jira-live' | 'demo-reference';
}

export interface ChecklistItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail' | 'unknown';
  detail: string;
}

export type RolloutStrategyId = 'feature-flag-canary' | 'shadow-comparison' | 'expand-migrate-contract';

export interface RolloutStage {
  step: number;
  name: string;
  exposure: string;
  minObservation: string;
  exitCriteria: string;
  rollbackTrigger: string;
}

export interface RolloutPlan {
  id: RolloutStrategyId;
  name: string;
  tagline: string;
  recommended: boolean;
  fitScore: number;
  fitReason: string;
  recoveryStrategy: string;
  owner: string;
  unitOfRollout: string;
  stages: RolloutStage[];
  metricsToWatch: string[];
  simulation: {
    label: string;
    requestsCompared: number;
    matchRatePercent?: number;
    errorRateDeltaPct: number;
    p95LatencyDeltaPct: number;
    decision: 'ADVANCE' | 'HOLD' | 'ROLLBACK';
    decisionReason: string;
    breakdown: Array<{ label: string; count: number; status: 'ok' | 'warn' | 'fail' }>;
  };
}

export interface ReviewCommentExcerpt {
  author: string;
  state: string;
  body: string;
  url: string;
  createdAt: string;
  flaggedAsConditional: boolean;
  /** Commit SHA the review was submitted against (GitHub `review.commit_id`). */
  commitId?: string;
}

export interface JiraContextInfo {
  issueKey?: string;
  issueSummary?: string;
  projectKey?: string;
  siteUrl?: string;
  isProjectPage: boolean;
}

export interface AnalysisReport {
  reportId: string;
  analyzedAt: string;
  jiraContext: JiraContextInfo;
  pr: PullRequestSummary;
  gates: {
    merge: GateDecision;
    deploy: GateDecision;
    expose: GateDecision;
  };
  riskScore: number;
  riskTier: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  reversibility: 'instant-flag' | 'app-revert' | 'dual-write-required' | 'irreversible-data';
  checklist: ChecklistItem[];
  changedFiles: ChangedFileSummary[];
  blastRadius: BlastRadiusGraph;
  findings: Finding[];
  conditions: ReleaseCondition[];
  incidents: HistoricalIncident[];
  rolloutPlans: RolloutPlan[];
  combinedRolloutSequence: string[];
  selectedRolloutPlanId: RolloutStrategyId;
  reviewComments: ReviewCommentExcerpt[];
  createdTasks: Array<{
    jiraKey: string;
    summary: string;
    url: string;
    fromId: string;
    createdAt: string;
  }>;
}

export interface DemoPreset {
  id: string;
  label: string;
  badge: string;
  prUrl: string;
  description: string;
}

export interface WorkspaceState {
  jiraContext: JiraContextInfo;
  report: AnalysisReport | null;
  presets: DemoPreset[];
  seededIncidentsCount: number;
}
