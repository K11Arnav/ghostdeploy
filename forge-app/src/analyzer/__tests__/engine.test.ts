import assert from 'node:assert/strict';
import test from 'node:test';

import type { AnalysisReport, Finding, ReleaseCondition } from '../../shared/types';
import { analyzePullRequest, isConditionalText, recomputeGates, type JiraIncidentInput } from '../engine';
import { parsePullRequestInput, synthesizeRepoManifest } from '../github';
import { getFallbackPrSnapshot } from '../presets';
import { applyStoredUserState, buildStoredState } from '../../storage/store';

const NOW = '2026-12-20T10:00:00.000Z';

function snapshotFor(owner: string, repo: string, number: number) {
  const snapshot = getFallbackPrSnapshot(owner, repo, number);
  assert.ok(snapshot, `expected fallback snapshot for ${owner}/${repo}#${number}`);
  return snapshot;
}

function analyzeBreaking(jiraIssues: JiraIncidentInput[] = []): AnalysisReport {
  return analyzePullRequest({
    snapshot: snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 1),
    now: NOW,
    reportId: 'test-breaking',
    jiraIssues,
  });
}

function analyzeGrafana(jiraIssues: JiraIncidentInput[] = []): AnalysisReport {
  return analyzePullRequest({
    snapshot: snapshotFor('grafana', 'grafana', 134447),
    now: NOW,
    reportId: 'test-grafana',
    jiraIssues,
  });
}

function analyzeFixed(): AnalysisReport {
  return analyzePullRequest({
    snapshot: snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2),
    now: NOW,
    reportId: 'test-fixed',
  });
}

function byCategory(report: AnalysisReport, category: Finding['category']): Finding[] {
  return report.findings.filter((finding) => finding.category === category);
}

const SEEDED_INCIDENTS: JiraIncidentInput[] = [
  {
    key: 'GD-101',
    summary: '[INC-291] Incorrect subscription renewal totals after discount rounding change',
    status: 'Done',
    priority: 'High',
    description:
      'After switching subscription renewal pricing to truncation, annual plans with percentage discounts produced totals one cent lower than invoiced. Finance flagged 412 mismatched renewals. pricing subscription renewal totals discount rounding currency.',
    url: 'https://example.atlassian.net/browse/GD-101',
    labels: ['incident', 'pricing'],
  },
  {
    key: 'GD-102',
    summary: '[INC-314] Android v4.2 checkout crash when price field omitted from quote API',
    status: 'Done',
    priority: 'Highest',
    description:
      'A quote API refactor renamed the price field without a compatibility window. Android v4.2 and iOS v5.1 clients crashed at checkout until a hotfix restored price. android ios mobile checkout quote contract price crash.',
    url: 'https://example.atlassian.net/browse/GD-102',
    labels: ['incident', 'mobile'],
  },
  {
    key: 'GD-103',
    summary: '[INC-328] Dashboard 500 error toast storm after public badge API lookup',
    status: 'Done',
    priority: 'High',
    description:
      'With a dashboard feature flag enabled the toolbar public badge queried the public dashboards API on every dashboard open. A 500 triggered a shared onQueryStarted toast. dashboard public badge toast 500 api timeout sharing.',
    url: 'https://example.atlassian.net/browse/GD-103',
    labels: ['incident', 'dashboard'],
  },
];

// ---------------------------------------------------------------------------
// Presets & parsing
// ---------------------------------------------------------------------------

test('fallback snapshots exist for the 3 presets and mark dataSource', () => {
  const breaking = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 1);
  const grafana = snapshotFor('grafana', 'grafana', 134447);
  const fixed = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  for (const snapshot of [breaking, grafana, fixed]) {
    assert.equal(snapshot.pr.dataSource, 'fallback-snapshot');
    assert.ok(snapshot.files.length > 0);
  }
  assert.equal(getFallbackPrSnapshot('unknown', 'repo', 1), null);
});

test('GitHub PR input parser accepts full URLs and owner/repo#number shorthand', () => {
  assert.deepEqual(parsePullRequestInput('https://github.com/grafana/grafana/pull/134447'), {
    owner: 'grafana',
    repo: 'grafana',
    number: 134447,
    url: 'https://github.com/grafana/grafana/pull/134447',
  });
  assert.deepEqual(parsePullRequestInput('K11Arnav/ghostdeploy-demo-shop#2'), {
    owner: 'K11Arnav',
    repo: 'ghostdeploy-demo-shop',
    number: 2,
    url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/pull/2',
  });
  assert.equal(parsePullRequestInput('https://github.com/grafana/grafana/pull/134447/files#diff-1')?.number, 134447);
  assert.equal(parsePullRequestInput('not a pr'), null);
  assert.equal(parsePullRequestInput(''), null);
});

// ---------------------------------------------------------------------------
// 1. Breaking e-commerce PR
// ---------------------------------------------------------------------------

test('breaking e-commerce PR blocks MERGE/EXPOSE, detects price -> finalPrice, schema migration and conditions', () => {
  const report = analyzeBreaking();

  // Independent gates: merge and exposure are blocked.
  assert.ok(['BLOCKED', 'CONDITIONAL'].includes(report.gates.merge.status));
  assert.equal(report.gates.merge.status, 'BLOCKED');
  assert.equal(report.gates.expose.status, 'BLOCKED');
  assert.ok(report.gates.expose.blockers.length > 0);
  assert.equal(report.riskTier, 'CRITICAL');

  // Breaking API contract change: price -> finalPrice (and tax -> taxAmount).
  const apiFindings = byCategory(report, 'api-contract');
  assert.equal(apiFindings.length, 1);
  const apiFinding = apiFindings[0];
  assert.equal(apiFinding.severity, 'high');
  assert.equal(apiFinding.blocksStage, 'MERGE');
  assert.match(apiFinding.title, /price/);
  assert.match(apiFinding.title, /finalPrice/);
  assert.match(apiFinding.description, /Android v4\.2/);
  assert.match(apiFinding.description, /iOS v5\.1/);

  // Changed-file classification includes api, database, pricing and test files.
  const categories = new Set(report.changedFiles.map((file) => file.category));
  for (const expected of ['api', 'database', 'pricing', 'test'] as const) {
    assert.ok(categories.has(expected), `expected a ${expected} changed file`);
  }

  // Schema migration detection and irreversibility.
  const schemaFindings = byCategory(report, 'schema-migration');
  assert.equal(schemaFindings.length, 1);
  assert.equal(schemaFindings[0].severity, 'critical');
  assert.match(schemaFindings[0].evidence, /DROP COLUMN|RENAME COLUMN/i);
  assert.equal(report.reversibility, 'irreversible-data');
  assert.ok(report.changedFiles.some((file) => file.filename.endsWith('.sql') && file.category === 'database'));

  // Pricing test gap: rounding/expired coupon/currency/concurrency/500 are missing.
  const testGap = byCategory(report, 'test-gap');
  assert.equal(testGap.length, 1);
  assert.equal(testGap[0].severity, 'high');
  assert.match(testGap[0].description, /rounding boundaries/i);
  assert.match(testGap[0].description, /expired coupons/i);

  // Conditions extracted/derived with unconfirmed + unsatisfied defaults.
  assert.ok(report.conditions.length >= 4);
  assert.ok(report.conditions.some((c) => c.origin === 'inferred-from-diff' && c.blocksStage === 'EXPOSE'));
  assert.ok(report.conditions.some((c) => c.origin === 'inferred-from-diff' && c.blocksStage === 'DEPLOY'));
  assert.ok(report.conditions.some((c) => c.blocksStage === 'MERGE'));
  for (const condition of report.conditions) {
    assert.equal(condition.confirmed, false);
    assert.equal(condition.satisfied, false);
  }

  // Blast radius includes downstream clients and the DB.
  assert.equal(report.blastRadius.graphSource, 'static-inference');
  const labels = report.blastRadius.nodes.map((node) => node.label).join(' | ');
  assert.match(labels, /Android v4\.2/);
  assert.match(labels, /iOS v5\.1/);
  assert.ok(report.blastRadius.nodes.some((node) => node.tier === 0));
  assert.ok(report.blastRadius.nodes.some((node) => node.tier === 2));
  assert.ok(report.blastRadius.impactedServicesCount >= 3);
  assert.ok(report.blastRadius.edges.length > 0);

  // Always 3 rollout plans; expand + shadow strongly recommended over flag canary.
  assert.equal(report.rolloutPlans.length, 3);
  assert.deepEqual(
    report.rolloutPlans.map((plan) => plan.id).sort(),
    ['expand-migrate-contract', 'feature-flag-canary', 'shadow-comparison']
  );
  const expand = report.rolloutPlans.find((plan) => plan.id === 'expand-migrate-contract')!;
  const shadow = report.rolloutPlans.find((plan) => plan.id === 'shadow-comparison')!;
  const canary = report.rolloutPlans.find((plan) => plan.id === 'feature-flag-canary')!;
  assert.equal(expand.recommended, true);
  assert.equal(shadow.recommended, false);
  assert.equal(report.rolloutPlans.filter((plan) => plan.recommended).length, 1);
  assert.equal(report.selectedRolloutPlanId, 'expand-migrate-contract');
  assert.ok(shadow.fitScore >= 70, `shadow fit ${shadow.fitScore} should be high`);
  assert.ok(expand.fitScore >= 70, `expand fit ${expand.fitScore} should be high`);
  assert.ok(shadow.fitScore > canary.fitScore);
  assert.ok(expand.fitScore >= shadow.fitScore);
  for (const plan of report.rolloutPlans) {
    assert.equal(plan.simulation.label, 'Simulated Rehearsal Telemetry');
    assert.equal(plan.simulation.decision, 'HOLD');
    assert.ok(plan.simulation.decisionReason.length > 0);
    assert.ok(plan.stages.length >= 4);
    assert.ok(plan.metricsToWatch.length > 0);
    assert.ok(plan.simulation.breakdown.length > 0);
  }
  assert.ok(shadow.simulation.matchRatePercent !== undefined && shadow.simulation.matchRatePercent < 100);
  assert.ok(report.combinedRolloutSequence.length >= 5);
  assert.ok(report.combinedRolloutSequence.some((step) => /Shadow compare/i.test(step)));

  // No Jira incidents seeded yet -> clearly-labelled demo-reference hint.
  assert.equal(report.incidents.length, 1);
  assert.equal(report.incidents[0].source, 'demo-reference');
  assert.match(report.incidents[0].matchedReason, /Seed Demo Incidents/);

  // Checklist reflects failures.
  const checklist = Object.fromEntries(report.checklist.map((item) => [item.id, item.status]));
  assert.equal(checklist['api-compatibility'], 'fail');
  assert.equal(checklist['schema-reversibility'], 'fail');
  assert.equal(checklist['test-coverage'], 'fail');
  assert.equal(checklist['release-conditions'], 'fail');
  assert.equal(checklist['rollback-plan'], 'fail');
});

test('breaking PR matches seeded historical incidents and stays deterministic', () => {
  const first = analyzeBreaking(SEEDED_INCIDENTS);
  const second = analyzeBreaking(SEEDED_INCIDENTS);
  assert.deepEqual(first, second);

  const live = first.incidents.filter((incident) => incident.source === 'jira-live');
  assert.ok(live.length >= 2, `expected pricing + android incidents to match, got ${live.map((i) => i.jiraKey)}`);
  assert.ok(live.some((incident) => incident.summary.startsWith('[INC-291]')));
  assert.ok(live.some((incident) => incident.summary.startsWith('[INC-314]')));
  assert.ok(live.every((incident) => incident.overlapScore >= 25 && incident.overlapScore <= 100));
  assert.ok(live.every((incident) => incident.requiredRegressionCheck.length > 10));
  assert.ok(!first.incidents.some((incident) => incident.source === 'demo-reference'));

  const overlap = byCategory(first, 'incident-overlap');
  assert.equal(overlap.length, 1);
  assert.equal(overlap[0].linkedJiraKey, live[0].jiraKey);
  assert.equal(overlap[0].severity, 'medium');
});

// ---------------------------------------------------------------------------
// 2. Grafana #134447 — real PR, conditional approval on 1 stack
// ---------------------------------------------------------------------------

test('Grafana #134447 extracts harisrozajac + jliuhq conditions and blocks EXPOSE while MERGE stays allowed', () => {
  const report = analyzeGrafana();

  assert.equal(report.pr.merged, true);
  assert.equal(report.pr.ciStatus, 'passing');
  assert.equal(report.pr.dataSource, 'fallback-snapshot');

  // Merge is allowed/conditional; exposure is independently blocked.
  assert.ok(['ALLOWED', 'CONDITIONAL'].includes(report.gates.merge.status));
  assert.equal(report.gates.merge.status, 'ALLOWED');
  assert.equal(report.gates.expose.status, 'BLOCKED');
  assert.ok(report.gates.expose.blockers.length > 0);

  // Conditional approval extraction from the real review and reply.
  const haris = report.conditions.find((condition) => condition.sourceAuthor === 'harisrozajac');
  assert.ok(haris, 'expected @harisrozajac condition');
  assert.equal(haris.origin, 'inferred-from-review');
  assert.equal(haris.blocksStage, 'EXPOSE');
  assert.equal(haris.confirmed, false);
  assert.equal(haris.satisfied, false);
  assert.equal(haris.sourceUrl, 'https://github.com/grafana/grafana/pull/134447#pullrequestreview-5462281181');
  assert.match(haris.sourceQuote ?? '', /forced 500/);
  assert.match(haris.sourceQuote ?? '', /sharing drawer|share drawer/i);
  assert.match(haris.title, /toast/i);

  const jliuhq = report.conditions.find((condition) => condition.sourceAuthor === 'jliuhq');
  assert.ok(jliuhq, 'expected @jliuhq condition');
  assert.equal(jliuhq.origin, 'inferred-from-review');
  assert.equal(jliuhq.blocksStage, 'DEPLOY');
  assert.equal(jliuhq.confirmed, false);
  assert.equal(jliuhq.satisfied, false);
  assert.equal(jliuhq.sourceUrl, 'https://github.com/grafana/grafana/pull/134447#issuecomment-6068377295');
  assert.match(jliuhq.sourceQuote ?? '', /1 of my stacks in dev/);
  assert.match(jliuhq.scopeLimit, /1 development stack/i);
  assert.match(jliuhq.title, /development stack/i);

  // Diff-derived conditions: default-off verification + forced-500 regression test.
  assert.ok(
    report.conditions.some(
      (condition) =>
        condition.origin === 'inferred-from-diff' &&
        condition.blocksStage === 'EXPOSE' &&
        /dashboards\.publicDashboardBadgeFromApi/.test(condition.title)
    )
  );
  assert.ok(
    report.conditions.some(
      (condition) =>
        condition.origin === 'inferred-from-diff' &&
        condition.blocksStage === 'EXPOSE' &&
        /500/.test(condition.title)
    )
  );

  // Feature flag + 500 toast failure-mode findings from the real diff and review.
  const flagFinding = byCategory(report, 'feature-flag')[0];
  assert.ok(flagFinding);
  assert.match(flagFinding.title, /dashboards\.publicDashboardBadgeFromApi/);
  const failureMode = byCategory(report, 'failure-mode')[0];
  assert.ok(failureMode);
  assert.equal(failureMode.severity, 'high');
  assert.match(failureMode.title, /500/i);
  assert.match(failureMode.title, /toast/i);
  assert.equal(failureMode.blocksStage, 'DEPLOY');
  assert.match(failureMode.recommendation, /ShareExternallyRenderer/);

  // No breaking API or schema findings; flag canary is recommended.
  assert.equal(byCategory(report, 'api-contract').length, 0);
  assert.equal(byCategory(report, 'schema-migration').length, 0);
  assert.equal(report.reversibility, 'instant-flag');
  const recommended = report.rolloutPlans.find((plan) => plan.recommended)!;
  assert.equal(recommended.id, 'feature-flag-canary');
  assert.equal(report.selectedRolloutPlanId, 'feature-flag-canary');
  assert.ok(recommended.fitScore > 80);
  for (const plan of report.rolloutPlans) {
    assert.equal(plan.simulation.label, 'Simulated Rehearsal Telemetry');
    assert.equal(plan.simulation.decision, 'HOLD');
  }

  // Flag and failure findings flow into the blast radius.
  const nodeLabels = report.blastRadius.nodes.map((node) => node.label).join(' | ');
  assert.match(nodeLabels, /Public Dashboards API/);
  assert.match(nodeLabels, /dashboard viewers/i);
  assert.ok(report.riskScore >= 35);

  // Flipping EXPOSE conditions satisfied unlocks EXPOSE without touching MERGE.
  const exposeConditions = report.conditions.filter((condition) => condition.blocksStage === 'EXPOSE');
  assert.ok(exposeConditions.length >= 3);
  for (const condition of exposeConditions) {
    condition.confirmed = true;
    condition.satisfied = true;
  }
  const riskBefore = report.riskScore;
  recomputeGates(report);
  assert.equal(report.gates.expose.status, 'ALLOWED');
  assert.equal(report.gates.merge.status, 'ALLOWED');
  assert.ok(report.riskScore < riskBefore, `risk should fall after satisfying conditions (${riskBefore} -> ${report.riskScore})`);
  // The DEPLOY-scoped 1-stack condition is still outstanding, so the overall checklist stays open.
  assert.equal(report.checklist.find((item) => item.id === 'release-conditions')?.status, 'fail');

  // DEPLOY remains blocked until the 1-stack condition is satisfied; then the
  // failure-mode finding is mitigated as well.
  assert.ok(['BLOCKED', 'CONDITIONAL'].includes(report.gates.deploy.status));
  assert.equal(report.gates.deploy.status, 'BLOCKED');
  const deployConditions = report.conditions.filter((condition) => condition.blocksStage === 'DEPLOY');
  for (const condition of deployConditions) {
    condition.confirmed = true;
    condition.satisfied = true;
  }
  recomputeGates(report);
  assert.equal(report.gates.deploy.status, 'ALLOWED');
  assert.equal(report.checklist.find((item) => item.id === 'release-conditions')?.status, 'pass');
});

test('Grafana matches the historical dashboard 500 toast incident', () => {
  const report = analyzeGrafana(SEEDED_INCIDENTS);
  const live = report.incidents.filter((incident) => incident.source === 'jira-live');
  assert.ok(live.length >= 1);
  assert.ok(live.some((incident) => incident.summary.startsWith('[INC-328]')));
  assert.ok(!live.some((incident) => incident.summary.startsWith('[INC-314]')));
  const overlap = byCategory(report, 'incident-overlap');
  assert.equal(overlap.length, 1);
  assert.match(overlap[0].recommendation, /500/);
  assert.match(overlap[0].recommendation, /dashboard opens stay quiet/i);
});

test('conditional language detector flags Grafana exchange but not the safe-fix approval', () => {
  const grafana = snapshotFor('grafana', 'grafana', 134447);
  const haris = grafana.reviews.find((review) => review.author === 'harisrozajac')!;
  const jliuhq = grafana.comments.find((comment) => comment.author === 'jliuhq')!;
  assert.equal(isConditionalText(haris.body), true);
  assert.equal(isConditionalText(jliuhq.body), true);

  const fixed = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  assert.equal(isConditionalText(fixed.reviews[0].body), false);
});

// ---------------------------------------------------------------------------
// 3. Fixed e-commerce PR — backward compatible + regression tests
// ---------------------------------------------------------------------------

test('fixed e-commerce PR passes API compatibility and regression checks and unlocks MERGE/DEPLOY/EXPOSE', () => {
  const report = analyzeFixed();

  assert.equal(report.gates.merge.status, 'ALLOWED');
  assert.equal(report.gates.deploy.status, 'ALLOWED');
  assert.equal(report.gates.expose.status, 'ALLOWED');
  assert.equal(report.gates.merge.blockers.length, 0);
  assert.equal(report.gates.deploy.blockers.length, 0);
  assert.equal(report.gates.expose.blockers.length, 0);

  // No breaking API, schema or pricing test-gap findings.
  assert.equal(byCategory(report, 'api-contract').length, 0);
  assert.equal(byCategory(report, 'schema-migration').length, 0);
  assert.equal(byCategory(report, 'test-gap').length, 0);
  assert.equal(byCategory(report, 'failure-mode').length, 0);

  // Additive field kept alongside price; flag default-off is test-verified.
  const flagFinding = byCategory(report, 'feature-flag')[0];
  assert.ok(flagFinding);
  assert.equal(flagFinding.severity, 'low');
  assert.match(flagFinding.title, /checkout\.pricing\.v2/);
  assert.match(flagFinding.title, /test-verified/);
  // The only tracked condition is the post-rollout zombie-flag cleanup obligation,
  // which never blocks merge, deploy or exposure.
  const cleanupConditions = report.conditions.filter((condition) => condition.id.startsWith('cond-flag-cleanup-'));
  assert.equal(cleanupConditions.length, 1);
  assert.equal(report.conditions.filter((condition) => !condition.postRollout).length, 0);
  assert.equal(report.reversibility, 'instant-flag');
  assert.equal(report.riskTier, 'LOW');
  assert.ok(report.riskScore < 35);

  // Pricing regression checklist passes.
  const checklist = Object.fromEntries(report.checklist.map((item) => [item.id, item.status]));
  assert.equal(checklist['api-compatibility'], 'pass');
  assert.equal(checklist['test-coverage'], 'pass');
  assert.equal(checklist['feature-flag-default-off'], 'pass');
  assert.equal(checklist['release-conditions'], 'pass');
  assert.equal(checklist['rollback-plan'], 'pass');
  assert.equal(checklist['ci-status'], 'pass');

  // Rollout planner recommends the flag canary and every rehearsal advances.
  const recommended = report.rolloutPlans.find((plan) => plan.recommended)!;
  assert.equal(recommended.id, 'feature-flag-canary');
  assert.equal(report.rolloutPlans.length, 3);
  for (const plan of report.rolloutPlans) {
    assert.equal(plan.simulation.decision, 'ADVANCE');
    assert.equal(plan.simulation.label, 'Simulated Rehearsal Telemetry');
  }

  // Simulated mismatch telemetry reflects complete coverage (no mismatches).
  const shadow = report.rolloutPlans.find((plan) => plan.id === 'shadow-comparison')!;
  assert.equal(shadow.simulation.matchRatePercent, 100);
  assert.equal(shadow.simulation.breakdown.find((item) => /mismatch/i.test(item.label))?.count, 0);
});

test('recomputeGates keeps MERGE ALLOWED while an unsatisfied EXPOSE condition blocks exposure', () => {
  const report = analyzeFixed();
  const manual: ReleaseCondition = {
    id: 'cond-manual-test',
    title: 'Confirm default-off flag in staging before exposure',
    detail: 'Manual verification condition',
    owner: 'release manager',
    blocksStage: 'EXPOSE',
    scopeLimit: 'Staging tenant',
    origin: 'manual',
    confirmed: true,
    satisfied: false,
  };
  report.conditions.push(manual);
  recomputeGates(report);

  assert.equal(report.gates.merge.status, 'ALLOWED');
  assert.equal(report.gates.deploy.status, 'ALLOWED');
  assert.equal(report.gates.expose.status, 'BLOCKED');
  assert.deepEqual(report.gates.expose.blockers, [`Unsatisfied condition: ${manual.title}`]);
  assert.equal(report.checklist.find((item) => item.id === 'release-conditions')?.status, 'fail');

  manual.satisfied = true;
  recomputeGates(report);
  assert.equal(report.gates.expose.status, 'ALLOWED');
  assert.equal(report.gates.expose.blockers.length, 0);
  assert.equal(report.checklist.find((item) => item.id === 'release-conditions')?.status, 'pass');

  // A confirmed unsatisfied DEPLOY condition blocks deploy; satisfying it unlocks deploy again.
  const deployCondition: ReleaseCondition = {
    id: 'cond-manual-deploy',
    title: 'Verify rollback image exists',
    detail: 'Manual deploy condition',
    owner: 'release manager',
    blocksStage: 'DEPLOY',
    scopeLimit: 'Production',
    origin: 'manual',
    confirmed: true,
    satisfied: false,
  };
  report.conditions.push(deployCondition);
  recomputeGates(report);
  assert.equal(report.gates.deploy.status, 'BLOCKED');
  deployCondition.satisfied = true;
  recomputeGates(report);
  assert.equal(report.gates.deploy.status, 'ALLOWED');
});

// ---------------------------------------------------------------------------
// 4. Auto-discovered `.ghostdeploy.json` synthesis
// ---------------------------------------------------------------------------

test('synthesizeRepoManifest auto-discovers topology from CODEOWNERS, package.json, docker-compose and PR imports', () => {
  const files = [
    {
      filename: 'packages/contracts/src/quote.ts',
      status: 'modified',
      additions: 8,
      deletions: 2,
      patch: ['@@ -1,4 +1,6 @@', ' export interface QuoteResponse {', '+  finalPrice: number;', ' }'].join('\n'),
    },
    {
      filename: 'services/pricing/src/calculator.ts',
      status: 'modified',
      additions: 12,
      deletions: 4,
      patch: [
        '@@ -1,4 +1,8 @@',
        ' import { formatMinorUnits } from "@acme/contracts";',
        '+import { QuoteResponse } from "@acme/contracts";',
        ' export function calculateQuote() {',
        '+  return 42;',
        ' }',
      ].join('\n'),
    },
    {
      filename: 'services/checkout-api/src/routes/quote.ts',
      status: 'modified',
      additions: 8,
      deletions: 3,
      patch: [
        '@@ -1,4 +1,6 @@',
        '+import { calculateQuote } from "@acme/pricing";',
        ' export function quoteRoute() {',
        '   return calculateQuote();',
        ' }',
      ].join('\n'),
    },
    {
      filename: 'apps/web/src/Cart.tsx',
      status: 'modified',
      additions: 6,
      deletions: 1,
      patch: [
        '@@ -1,3 +1,5 @@',
        '+import { QuoteResponse } from "@acme/contracts";',
        ' export function Cart() {',
        '+  return <div>cart</div>;',
        ' }',
      ].join('\n'),
    },
  ];

  const manifest = synthesizeRepoManifest({
    owner: 'acme',
    repo: 'shop',
    headSha: 'abcdef1234567890',
    files,
    rawMetadata: {
      codeownersPath: '.github/CODEOWNERS',
      codeowners: [
        '* @acme/fallback-team',
        '/packages/contracts/ @acme/platform-team',
        '/services/pricing/ @acme/pricing-team',
        '/services/checkout-api/ @acme/checkout-team',
        '/apps/web/ @acme/web-team',
      ].join('\n'),
      packageJson: JSON.stringify({
        name: 'acme-shop',
        workspaces: ['packages/*', 'services/*', 'apps/*'],
        dependencies: { '@acme/pricing': 'workspace:*' },
      }),
      pnpmWorkspace: 'packages:\n  - "packages/*"\n  - "services/*"\n  - "apps/*"\n',
      composePath: 'docker-compose.yml',
      dockerCompose: [
        'services:',
        '  checkout-api:',
        '    depends_on:',
        '      - pricing',
        '  pricing:',
        '    build: ./services/pricing',
      ].join('\n'),
      goMod: 'module github.com/acme/shop\n\ngo 1.22\n',
    },
  });

  assert.ok(manifest, 'expected a synthesized manifest');
  assert.equal(manifest.autoDiscovered, true);
  assert.match(manifest.provenance ?? '', /Auto-synthesized from/);

  const pricingNode = manifest.nodes?.find((node) => node.id === 'pricing');
  assert.ok(pricingNode);
  assert.equal(pricingNode.owner, '@acme/pricing-team');
  assert.equal(pricingNode.tier, 0);
  assert.ok(pricingNode.affectedFiles?.includes('services/pricing/src/calculator.ts'));

  const contractsNode = manifest.nodes?.find((node) => node.id === 'contracts');
  assert.equal(contractsNode?.owner, '@acme/platform-team');
  const checkoutNode = manifest.nodes?.find((node) => node.id === 'checkout-api');
  assert.equal(checkoutNode?.owner, '@acme/checkout-team');

  // Every auto-synthesized edge is inferred and carries explicit source provenance.
  assert.ok((manifest.edges ?? []).length >= 3);
  for (const edge of manifest.edges ?? []) {
    assert.equal(edge.confidence, 'inferred');
    assert.match(edge.source, /CODEOWNERS|PR imports|docker-compose|package\.json/);
  }
  const pricingConsumerEdge = manifest.edges?.find((edge) => edge.from === 'pricing' && edge.to === 'checkout-api');
  assert.ok(pricingConsumerEdge);
  assert.match(pricingConsumerEdge.source, /CODEOWNERS \+ PR imports/);

  // The portable manifest is valid JSON with CODEOWNERS owners and consumers.
  const portable = JSON.parse(manifest.generatedManifestJson ?? '') as {
    repo: string;
    autoGenerated: boolean;
    discoveredFrom: string[];
    services: Array<{ id: string; consumers: string[] }>;
    owners: Record<string, string>;
    consumers: Array<{ id: string; kind: string; dependsOn: string[]; evidence: string }>;
  };
  assert.equal(portable.repo, 'acme/shop');
  assert.equal(portable.autoGenerated, true);
  assert.ok(portable.discoveredFrom.includes('.github/CODEOWNERS'));
  assert.ok(portable.discoveredFrom.includes('package.json'));
  assert.ok(portable.discoveredFrom.includes('PR imports'));
  assert.equal(portable.owners['services/pricing'], '@acme/pricing-team');
  assert.ok(portable.consumers.some((consumer) => consumer.id === 'checkout-api' && consumer.dependsOn.includes('pricing')));
  assert.ok(portable.consumers.some((consumer) => consumer.id === 'web' && consumer.kind === 'client' && consumer.dependsOn.includes('contracts')));

  // Engine wires the auto-discovered manifest into the Blast Radius graph.
  const snapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 1);
  snapshot.serviceGraph = manifest;
  const report = analyzePullRequest({ snapshot, now: NOW, reportId: 'test-auto-discovered' });
  assert.equal(report.blastRadius.graphSource, 'auto-discovered');
  assert.ok(report.blastRadius.nodes.some((node) => node.owner === '@acme/pricing-team'));
  for (const edge of report.blastRadius.edges) {
    assert.equal(edge.confidence, 'inferred');
  }
  assert.ok(report.blastRadius.manifestProvenance);
  assert.match(report.blastRadius.manifestProvenance ?? '', /Auto-synthesized/);
  const exported = JSON.parse(report.blastRadius.generatedManifestJson ?? '') as Record<string, unknown>;
  assert.equal(exported.repo, 'acme/shop');
  assert.equal(exported.autoGenerated, true);
  assert.ok(Array.isArray(exported.services));
  assert.ok(Array.isArray(exported.consumers));
});

// ---------------------------------------------------------------------------
// 5. Real-world pain-point detectors
// ---------------------------------------------------------------------------

test('stale approval detection flags an APPROVED review on an older commit than head', () => {
  const snapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  const headSha = snapshot.pr.headSha;
  const olderSha = '0000000abcdef1234567890abcdef1234567890ab';
  snapshot.reviews = [
    {
      ...snapshot.reviews[0],
      state: 'APPROVED',
      commitId: olderSha,
    },
  ];

  const report = analyzePullRequest({ snapshot, now: NOW, reportId: 'test-stale-approval' });
  const stale = report.findings.find((finding) => finding.id === 'finding-stale-approval');
  assert.ok(stale, 'expected stale-approval finding');
  assert.equal(stale.category, 'failure-mode');
  assert.equal(stale.severity, 'high');
  assert.equal(stale.blocksStage, 'MERGE');
  assert.match(stale.title, /Stale approval: @dana-reviewer approved an older commit \(0000000\) before head \(9c7e5d3\)/);

  const staleCondition = report.conditions.find((condition) => condition.id === 'cond-stale-approval');
  assert.ok(staleCondition, 'expected stale-approval condition');
  assert.equal(staleCondition.blocksStage, 'MERGE');
  assert.equal(staleCondition.confirmed, false);
  assert.equal(staleCondition.satisfied, false);
  assert.match(staleCondition.title, /Re-approve current head 9c7e5d3/);
  assert.equal(staleCondition.sourceAuthor, 'dana-reviewer');
  assert.equal(report.gates.merge.status, 'BLOCKED');
  assert.ok(report.gates.merge.blockers.some((blocker) => /Stale approval/.test(blocker)));

  // A fresh approval on the current head must not trigger the stale detector.
  snapshot.reviews = [{ ...snapshot.reviews[0], commitId: headSha.toUpperCase() }];
  const fresh = analyzePullRequest({ snapshot, now: NOW, reportId: 'test-fresh-approval' });
  assert.equal(fresh.findings.some((finding) => finding.id === 'finding-stale-approval'), false);
  assert.equal(fresh.conditions.some((condition) => condition.id === 'cond-stale-approval'), false);
});

test('rubber-stamp LGTM detection fires on a high-risk diff with only empty/rubber-stamp approvals', () => {
  const snapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 1);
  snapshot.reviews = [
    {
      author: 'rubber-stamper',
      state: 'APPROVED',
      body: 'LGTM',
      url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/pull/1#pullrequestreview-1',
      createdAt: NOW,
      flaggedAsConditional: false,
      commitId: snapshot.pr.headSha,
    },
  ];
  snapshot.comments = [];

  const report = analyzePullRequest({ snapshot, now: NOW, reportId: 'test-rubber-stamp' });
  const rubber = report.findings.find((finding) => finding.id === 'finding-rubber-stamp-lgtm');
  assert.ok(rubber, 'expected rubber-stamp finding');
  assert.equal(rubber.category, 'failure-mode');
  assert.equal(rubber.blocksStage, 'MERGE');
  assert.ok(rubber.severity === 'high' || rubber.severity === 'medium');
  assert.equal(rubber.title, 'Rubber-stamp LGTM detected on high-risk diff');
  assert.match(rubber.recommendation, /targeted walkthrough/i);
  assert.match(rubber.recommendation, /packages\/contracts\/src\/quote\.ts/);
  assert.equal(report.gates.merge.status, 'BLOCKED');

  // The safe-fix PR has a detailed approval and must not trigger the detector.
  assert.equal(analyzeFixed().findings.some((finding) => finding.id === 'finding-rubber-stamp-lgtm'), false);
  // The Grafana PR has a substantive 500-toast review and must not trigger it either.
  assert.equal(analyzeGrafana().findings.some((finding) => finding.id === 'finding-rubber-stamp-lgtm'), false);
});

test('flaky CI retry detection emits a DEPLOY-level finding and annotates the CI checklist', () => {
  const snapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  snapshot.pr.flakyChecks = ['unit-tests', 'contract-compatibility'];
  snapshot.pr.skippedChecksCount = 2;

  const report = analyzePullRequest({ snapshot, now: NOW, reportId: 'test-flaky-ci' });
  const flaky = report.findings.find((finding) => finding.id === 'finding-flaky-ci');
  assert.ok(flaky, 'expected flaky CI finding');
  assert.equal(flaky.category, 'test-gap');
  assert.equal(flaky.severity, 'medium');
  assert.equal(flaky.blocksStage, 'DEPLOY');
  assert.equal(flaky.title, 'Flaky CI retry detected: unit-tests, contract-compatibility');
  assert.match(flaky.description, /retried green check can hide a real regression/i);
  assert.ok(report.gates.deploy.blockers.some((blocker) => /Flaky CI retry/.test(blocker)));

  const checklist = Object.fromEntries(report.checklist.map((item) => [item.id, item]));
  assert.equal(checklist['ci-status'].status, 'warn');
  assert.match(checklist['ci-status'].detail, /Flaky CI retries: unit-tests, contract-compatibility/);
  assert.match(checklist['ci-status'].detail, /2 skipped check run\(s\)/);
  assert.match(checklist['test-coverage'].detail, /Flaky CI retries/);

  // A clean passing PR without retries keeps its CI checklist green.
  const clean = analyzeFixed();
  assert.equal(clean.checklist.find((item) => item.id === 'ci-status')?.status, 'pass');
  assert.equal(clean.findings.some((finding) => finding.id === 'finding-flaky-ci'), false);
});

test('zombie feature flag cleanup condition is generated for flag PRs and does not block exposure', () => {
  const fixed = analyzeFixed();
  const cleanup = fixed.conditions.find((condition) => condition.id === 'cond-flag-cleanup-checkout-pricing-v2');
  assert.ok(cleanup, 'expected zombie-flag cleanup condition for checkout.pricing.v2');
  assert.equal(
    cleanup.title,
    'Schedule cleanup & removal of feature flag checkout.pricing.v2 after 100% rollout'
  );
  assert.equal(cleanup.blocksStage, 'EXPOSE');
  assert.equal(cleanup.origin, 'inferred-from-diff');
  assert.equal(cleanup.confirmed, false);
  assert.equal(cleanup.satisfied, false);
  assert.equal(cleanup.postRollout, true);
  assert.match(cleanup.detail, /1-click Create Jira Task/);
  assert.match(cleanup.detail, /14 days/);
  // Post-rollout cleanup obligation does not block exposure or hold rollout rehearsal.
  assert.equal(fixed.gates.expose.status, 'ALLOWED');
  for (const plan of fixed.rolloutPlans) {
    assert.equal(plan.simulation.decision, 'ADVANCE');
  }

  // The Grafana PR introduces dashboards.publicDashboardBadgeFromApi and gets its own cleanup condition.
  const grafana = analyzeGrafana();
  const grafanaCleanup = grafana.conditions.find(
    (condition) => condition.id === 'cond-flag-cleanup-dashboards-publicdashboardbadgefromapi'
  );
  assert.ok(grafanaCleanup, 'expected zombie-flag cleanup condition for Grafana flag');
  assert.equal(grafanaCleanup.blocksStage, 'EXPOSE');
  assert.equal(grafanaCleanup.postRollout, true);
});

// ---------------------------------------------------------------------------
// Regression tests for P0 & P1 audit findings
// ---------------------------------------------------------------------------

test('P0 regression: CHANGES_REQUESTED, pending/unknown CI, and truncated evidence fail closed on MERGE', () => {
  // 1. CHANGES_REQUESTED blocks MERGE even when CI is passing.
  const crSnapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  crSnapshot.reviews = [
    {
      author: 'staff-reviewer',
      state: 'CHANGES_REQUESTED',
      body: 'Please add rollback guard before merging.',
      url: 'https://github.com/K11Arnav/ghostdeploy/pull/2#pullrequestreview-999',
      createdAt: '2026-12-20T09:50:00Z',
      flaggedAsConditional: false,
      commitId: crSnapshot.pr.headSha,
    },
  ];
  const crReport = analyzePullRequest({ snapshot: crSnapshot, now: NOW, reportId: 'reg-cr' });
  assert.equal(crReport.gates.merge.status, 'BLOCKED');
  assert.ok(crReport.findings.some((finding) => finding.id === 'finding-changes-requested'));

  // 2. Pending CI must not return MERGE ALLOWED.
  const pendingSnapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  pendingSnapshot.pr.ciStatus = 'pending';
  const pendingReport = analyzePullRequest({ snapshot: pendingSnapshot, now: NOW, reportId: 'reg-pending' });
  assert.notEqual(pendingReport.gates.merge.status, 'ALLOWED');

  // 3. Unknown CI must not return MERGE ALLOWED.
  const unknownSnapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  unknownSnapshot.pr.ciStatus = 'unknown';
  const unknownReport = analyzePullRequest({ snapshot: unknownSnapshot, now: NOW, reportId: 'reg-unknown' });
  assert.notEqual(unknownReport.gates.merge.status, 'ALLOWED');

  // 4. Truncated evidence / missing patches must not return MERGE ALLOWED.
  const truncSnapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  truncSnapshot.pr.truncated = true;
  truncSnapshot.pr.missingPatchesCount = 3;
  const truncReport = analyzePullRequest({ snapshot: truncSnapshot, now: NOW, reportId: 'reg-trunc' });
  assert.notEqual(truncReport.gates.merge.status, 'ALLOWED');
});

test('P0 regression: unrelated or unconfirmed condition cannot clear critical DEPLOY or flaky CI blockers', () => {
  // Critical DEPLOY finding cannot be cleared by an unrelated unconfirmed satisfied condition.
  const breaking = analyzeBreaking();
  const deployCritical =
    breaking.findings.find((finding) => finding.blocksStage === 'DEPLOY' && finding.severity === 'critical') ??
    (() => {
      const injected: Finding = {
        id: 'finding-critical-deploy-test',
        category: 'schema-migration',
        severity: 'critical',
        title: 'Critical destructive migration on production table',
        description: 'Drops live column.',
        whyItMatters: 'Breaks running instances during rolling deploy.',
        evidence: 'DROP COLUMN legacy_price',
        blocksStage: 'DEPLOY',
        owner: 'db-team',
        recommendation: 'Use expand-migrate-contract.',
        confidence: 'high',
      };
      breaking.findings.push(injected);
      return injected;
    })();
  assert.ok(deployCritical, 'expected critical DEPLOY finding');
  breaking.conditions.push({
    id: 'cond-unrelated-unconfirmed',
    title: 'Completely unrelated manual check',
    detail: 'Not linked to schema migration.',
    owner: 'tester',
    blocksStage: 'DEPLOY',
    scopeLimit: 'Unrelated',
    origin: 'manual',
    confirmed: false,
    satisfied: true,
  });
  recomputeGates(breaking);
  assert.equal(breaking.gates.deploy.status, 'BLOCKED');

  // Flaky CI finding on safe PR cannot be cleared by an unrelated satisfied condition.
  const flakySnap = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  flakySnap.pr.flakyChecks = ['unit-tests'];
  const flakyReport = analyzePullRequest({ snapshot: flakySnap, now: NOW, reportId: 'reg-flaky-mitigation' });
  flakyReport.conditions.push({
    id: 'cond-unrelated-confirmed',
    title: 'Unrelated deploy note',
    detail: 'Unrelated',
    owner: 'tester',
    blocksStage: 'DEPLOY',
    scopeLimit: 'Unrelated',
    origin: 'manual',
    confirmed: true,
    satisfied: true,
  });
  recomputeGates(flakyReport);
  assert.notEqual(flakyReport.gates.deploy.status, 'ALLOWED');
  assert.ok(flakyReport.gates.deploy.blockers.some((blocker) => /Flaky CI retry/i.test(blocker)));
});

test('P0 regression: satisfied inferred conditions do not survive a new commit headSha', () => {
  const initial = analyzeGrafana();
  for (const condition of initial.conditions) {
    condition.confirmed = true;
    condition.satisfied = true;
  }
  const stored = buildStoredState(initial, 'issue:SCRUM-1', 0);

  // Same headSha: persisted sign-offs are preserved.
  const sameCommit = applyStoredUserState(analyzeGrafana(), stored);
  assert.equal(
    sameCommit.conditions.every((condition) => condition.confirmed && condition.satisfied),
    true
  );

  // New headSha pushed to the same PR URL: inferred conditions reset!
  const newCommitSnap = snapshotFor('grafana', 'grafana', 134447);
  newCommitSnap.pr.headSha = 'newcommitsha9999999999999999999999999999';
  const freshAfterPush = analyzePullRequest({
    snapshot: newCommitSnap,
    now: NOW,
    reportId: 'reg-new-sha',
  });
  const afterPush = applyStoredUserState(freshAfterPush, stored);
  const inferredConditions = afterPush.conditions.filter((condition) => condition.origin !== 'manual');
  assert.ok(inferredConditions.length > 0);
  assert.equal(
    inferredConditions.some((condition) => condition.satisfied),
    false,
    'inferred conditions must reset when a new commit headSha is pushed'
  );
});

test('P1 regression: README-only change against repo-manifest does not mark all services impacted', () => {
  const snapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 1);
  snapshot.serviceGraph = {
    updatedAt: NOW,
    nodes: [
      {
        id: 'pricing-engine',
        label: 'pricing-engine',
        kind: 'service',
        owner: '@team/pricing',
        risk: 'high',
        tier: 0,
        reason: 'Pricing calculator',
        affectedFiles: ['services/pricing/calculatePrice.ts'],
      },
      {
        id: 'checkout-api',
        label: 'checkout-api',
        kind: 'service',
        owner: '@team/checkout',
        risk: 'high',
        tier: 1,
        reason: 'Quote endpoint',
        affectedFiles: ['services/checkout/quoteController.ts'],
      },
      {
        id: 'account-db',
        label: 'account-db',
        kind: 'database',
        owner: '@team/data',
        risk: 'critical',
        tier: 0,
        reason: 'Postgres schema',
        affectedFiles: ['migrations/'],
      },
    ],
    edges: [
      {
        from: 'pricing-engine',
        to: 'checkout-api',
        label: 'calls',
        confidence: 'confirmed',
        source: '.ghostdeploy.json',
      },
      {
        from: 'account-db',
        to: 'checkout-api',
        label: 'reads',
        confidence: 'confirmed',
        source: '.ghostdeploy.json',
      },
    ],
    clients: [
      {
        id: 'android-app',
        label: 'Android App v4.2',
        owner: '@team/mobile',
        version: '4.2',
        dependsOn: ['checkout-api'],
      },
    ],
  };
  snapshot.files = [
    {
      filename: 'README.md',
      status: 'modified',
      additions: 4,
      deletions: 1,
      patch: '@@ -1,2 +1,5 @@\n-# Old\n+# New\n+Docs update only',
    },
  ];
  const report = analyzePullRequest({ snapshot, now: NOW, reportId: 'reg-readme-only' });
  assert.equal(report.blastRadius.graphSource, 'repo-manifest');
  assert.equal(report.blastRadius.impactedServicesCount, 0);
  assert.equal(report.blastRadius.nodes.length, 1);
  assert.equal(report.blastRadius.nodes[0].kind, 'changed');
});

test('P1 regression: re-approving on current headSha clears older stale approval by same author', () => {
  const snapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  snapshot.reviews = [
    {
      author: 'lead-dev',
      state: 'APPROVED',
      body: 'Looks good on initial commit, verified quote compatibility and migration safety.',
      url: 'https://github.com/K11Arnav/ghostdeploy/pull/2#pullrequestreview-1',
      createdAt: '2026-12-20T08:00:00Z',
      flaggedAsConditional: false,
      commitId: 'oldsha0000000000000000000000000000000000',
    },
    {
      author: 'lead-dev',
      state: 'APPROVED',
      body: 'Re-reviewed after latest commit and verified all tests and migration invariants.',
      url: 'https://github.com/K11Arnav/ghostdeploy/pull/2#pullrequestreview-2',
      createdAt: '2026-12-20T09:30:00Z',
      flaggedAsConditional: false,
      commitId: snapshot.pr.headSha,
    },
  ];
  const report = analyzePullRequest({ snapshot, now: NOW, reportId: 'reg-reapprove' });
  assert.equal(report.findings.some((finding) => finding.id === 'finding-stale-approval'), false);
  assert.equal(report.gates.merge.status, 'ALLOWED');
});

test('P1 regression: removing DROP TABLE SQL line is not flagged as a destructive migration', () => {
  const snapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  snapshot.files = [
    {
      filename: 'migrations/003_cleanup_unused.sql',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -1,2 +1,2 @@\n-DROP TABLE profiles;\n+-- Removed destructive drop statement',
    },
  ];
  const report = analyzePullRequest({ snapshot, now: NOW, reportId: 'reg-removed-sql' });
  assert.equal(
    report.findings.some((finding) => finding.category === 'schema-migration'),
    false,
    'removed DROP TABLE line must not trigger destructive schema finding'
  );
});

test('P1 regression: unknown repo does not leak demo mobile consumers and GhostDeploy tasks do not match as incidents', () => {
  const snapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  snapshot.pr.owner = 'acme';
  snapshot.pr.repo = 'internal-analytics';
  snapshot.pr.url = 'https://github.com/acme/internal-analytics/pull/77';
  snapshot.pr.title = 'feat(api): rename metricKey to seriesKey';
  snapshot.serviceGraph = undefined;
  snapshot.files = [
    {
      filename: 'api/metricsController.ts',
      status: 'modified',
      additions: 3,
      deletions: 2,
      patch: '@@ -1,4 +1,5 @@\n export function getMetrics() {\n-  return { metricKey: "cpu" };\n+  return { seriesKey: "cpu" };\n }',
    },
  ];

  const selfTask: JiraIncidentInput = {
    key: 'GD-555',
    summary: '[GhostDeploy] Verify metricKey compatibility',
    status: 'To Do',
    priority: 'High',
    description: 'Created by GhostDeploy from PR analysis. metricKey seriesKey api metrics.',
    url: 'https://example.atlassian.net/browse/GD-555',
    issueType: 'Task',
  };

  const report = analyzePullRequest({
    snapshot,
    now: NOW,
    reportId: 'reg-no-leak',
    jiraIssues: [selfTask],
  });
  const nodeLabels = report.blastRadius.nodes.map((node) => node.label).join(' ');
  assert.doesNotMatch(nodeLabels, /Android v4\.2|iOS v5\.1/);
  assert.equal(
    report.incidents.some((incident) => incident.jiraKey === 'GD-555'),
    false,
    'GhostDeploy-created task must not match as a historical incident'
  );
});

test('P1 regression: huge PR comments are bounded well below Forge KVS 240 KiB cap', () => {
  const snapshot = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  const giantBody = 'A'.repeat(22000);
  snapshot.comments = Array.from({ length: 30 }, (_, index) => ({
    author: `user-${index}`,
    state: 'COMMENTED',
    body: giantBody,
    url: `https://github.com/K11Arnav/ghostdeploy/pull/2#issuecomment-${index}`,
    createdAt: `2026-12-20T09:${String(index).padStart(2, '0')}:00Z`,
    flaggedAsConditional: false,
  }));
  const report = analyzePullRequest({ snapshot, now: NOW, reportId: 'reg-bounded-size' });
  assert.ok(report.reviewComments.length <= 25);
  assert.ok(report.reviewComments.every((comment) => comment.body.length <= 1205));
  const bytes = Buffer.byteLength(JSON.stringify(report), 'utf8');
  assert.ok(bytes < 120_000, `expected bounded report under 120 KB, got ${bytes} bytes`);
});

test('P1 regression: camelCase object-property feature flags in config/featureFlags.ts detect default-off vs default-on', () => {
  const safeSnap = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  safeSnap.files = [
    {
      filename: 'config/featureFlags.ts',
      status: 'added',
      additions: 4,
      deletions: 0,
      patch: '@@ -0,0 +1,4 @@\n+export const featureFlags = {\n+  enableDynamicCoupons: false,\n+};',
    },
  ];
  const safeReport = analyzePullRequest({ snapshot: safeSnap, now: NOW, reportId: 'reg-camel-flag-off' });
  assert.equal(safeReport.findings.some((f) => f.id === 'finding-feature-flag-default-on'), false);
  assert.ok(
    safeReport.conditions.some((c) => c.postRollout && /enableDynamicCoupons/.test(c.title)),
    'expected zombie flag cleanup condition for enableDynamicCoupons'
  );

  const unsafeSnap = snapshotFor('K11Arnav', 'ghostdeploy-demo-shop', 2);
  unsafeSnap.files = [
    {
      filename: 'config/featureFlags.ts',
      status: 'added',
      additions: 4,
      deletions: 0,
      patch: '@@ -0,0 +1,4 @@\n+export const featureFlags = {\n+  enableDynamicCoupons: true,\n+};',
    },
  ];
  const unsafeReport = analyzePullRequest({ snapshot: unsafeSnap, now: NOW, reportId: 'reg-camel-flag-on' });
  assert.ok(
    unsafeReport.findings.some((f) => f.id === 'finding-feature-flag-default-on'),
    'expected default-on finding when enableDynamicCoupons defaults to true'
  );
});

test('CI caller annotations are bound to the PR head and changed files and never change verdicts', async (t) => {
  const { fetchPrSnapshot } = await import('../github');
  const ref = parsePullRequestInput('demo/shop#12')!;
  const headSha = 'a'.repeat(40);
  const file = 'services/pricing/calculatePrice.ts';
  const path = [
    { file, name: 'calculatePrice', line: 81 },
    { file: 'services/checkout/quoteController.ts', name: 'quoteOrder', line: 18 },
  ];
  const notice = (paths: unknown[], sha = headSha) =>
    'ghostdeploy-callers-v1:' + JSON.stringify({ headSha: sha, paths });
  let message = notice([path]);
  let calls = 0;
  let checkSha = headSha;
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    if (url.hostname === 'raw.githubusercontent.com') return new Response('', { status: 404 });
    if (url.pathname.endsWith('/pulls/12')) return Response.json({ head: { sha: headSha } });
    if (url.pathname.endsWith('/files')) return Response.json([{ filename: file }]);
    if (url.pathname.endsWith('/check-runs')) return Response.json({ check_runs: [{
      id: 42, head_sha: checkSha, name: 'GhostDeploy TypeScript callers',
      app: { slug: 'github-actions' }, output: { annotations_count: 1 },
      status: 'completed', conclusion: 'success',
    }] });
    if (url.pathname.endsWith('/check-runs/42/annotations')) {
      calls++;
      if (!message) return new Response('', { status: 403 });
      return Response.json([{ message }]);
    }
    return Response.json([]);
  });
  const live = await fetchPrSnapshot(ref);
  const report = analyzePullRequest({ snapshot: live, now: NOW });
  assert.deepEqual(report.blastRadius.callers?.paths, [path]);
  for (message of ['', 'ghostdeploy-callers-v1:{', notice([path], 'b'.repeat(40)),
    notice([[path[1], path[0]]]), notice([[path[0], { ...path[1], file: 'services/../secret.ts' }]]),
    notice(Array(25).fill(path))]) {
    const snapshot = await fetchPrSnapshot(ref);
    assert.equal(snapshot.pr.dataSource, 'live-github');
    assert.equal(snapshot.callers, undefined);
    assert.deepEqual(analyzePullRequest({ snapshot, now: NOW }).gates, report.gates);
  }
  checkSha = 'b'.repeat(40);
  const count = calls;
  await fetchPrSnapshot(ref);
  assert.equal(calls, count);
});
