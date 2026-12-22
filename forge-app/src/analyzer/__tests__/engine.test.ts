import assert from 'node:assert/strict';
import test from 'node:test';

import type { AnalysisReport, Finding, ReleaseCondition } from '../../shared/types';
import { analyzePullRequest, isConditionalText, recomputeGates, type JiraIncidentInput } from '../engine';
import { parsePullRequestInput, synthesizeRepoManifest } from '../github';
import { getFallbackPrSnapshot } from '../presets';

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
  assert.equal(report.conditions.length, 0);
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
