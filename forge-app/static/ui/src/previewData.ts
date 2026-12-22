import type {
  AnalysisReport,
  BlastEdge,
  BlastNode,
  DemoPreset,
  ReleaseCondition,
  RolloutPlan,
  WorkspaceState,
} from '../../../src/shared/types';

type Variant = 'breaking' | 'grafana' | 'safe';

export const PREVIEW_PRESETS: DemoPreset[] = [
  {
    id: 'ecommerce-breaking',
    label: '1. E-Commerce Breaking PR',
    badge: 'BREAKING',
    prUrl: 'https://github.com/acme-co/storefront/pull/482',
    description: 'Drops a pricing column and changes the quote contract while a rollout is in flight.',
  },
  {
    id: 'grafana-real',
    label: '2. Real Grafana #134447',
    badge: 'REAL PR',
    prUrl: 'https://github.com/grafana/grafana/pull/134447',
    description: 'Merged with a reviewer condition: fix the 500-path notification before expanding stacks.',
  },
  {
    id: 'ecommerce-safe',
    label: '3. E-Commerce Safe Fix',
    badge: 'SAFE',
    prUrl: 'https://github.com/acme-co/storefront/pull/491',
    description: 'Isolated badge copy fix behind a flag — every gate clears.',
  },
];

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

function node(
  id: string,
  label: string,
  kind: BlastNode['kind'],
  owner: string,
  risk: BlastNode['risk'],
  tier: BlastNode['tier'],
  reason: string,
  affectedFiles?: string[],
): BlastNode {
  return { id, label, kind, owner, risk, tier, reason, affectedFiles };
}

function edge(
  from: string,
  to: string,
  label: string,
  confidence: BlastEdge['confidence'],
  source: string,
): BlastEdge {
  return { from, to, label, confidence, source };
}

function condition(partial: Partial<ReleaseCondition> & Pick<ReleaseCondition, 'id' | 'title' | 'detail' | 'owner' | 'blocksStage' | 'scopeLimit' | 'origin'>): ReleaseCondition {
  return { confirmed: true, satisfied: false, ...partial };
}

function plan(partial: RolloutPlan): RolloutPlan {
  return partial;
}

const PRICING_PLANS: RolloutPlan[] = [
  plan({
    id: 'shadow-comparison',
    name: 'Shadow Comparison',
    tagline: 'Compute server-side totals beside the old calculator. Only the old result is served until parity is proven.',
    recommended: true,
    fitScore: 94,
    fitReason: 'Pricing math changes silently for every cart. Pairing 10k quotes proves parity before a single user sees a new total.',
    recoveryStrategy: 'Switch reads back to the legacy calculator. Accepted quotes stay untouched.',
    owner: 'checkout-on-call',
    unitOfRollout: 'sticky cart',
    stages: [
      {
        step: 1,
        name: 'Replay fixtures',
        exposure: '0% traffic · offline fixtures',
        minObservation: 'All 214 fixtures',
        exitCriteria: 'Both versions accept existing carts; kill switch verified',
        rollbackTrigger: 'Any fixture divergence in totals or rounding',
      },
      {
        step: 2,
        name: 'Sample shadow reads',
        exposure: '5% of quote requests',
        minObservation: '10,000 paired quotes + 1 peak hour',
        exitCriteria: 'Match rate ≥ 99.9% in integer minor units',
        rollbackTrigger: 'Any duplicate charge, write or reservation',
      },
      {
        step: 3,
        name: 'Internal carts',
        exposure: 'Internal staff tenants',
        minObservation: '30 min · 500 completed quotes',
        exitCriteria: 'No unexplained mismatch; latency within budget',
        rollbackTrigger: 'Confirmed incorrect total',
      },
      {
        step: 4,
        name: 'Progressive serve',
        exposure: '1% → 5% → 25% → 50% → 100%',
        minObservation: '30 min + 1,000 quotes per step',
        exitCriteria: 'Conversion and error budget stable vs control',
        rollbackTrigger: 'p95 latency +20% for two 5-min windows',
      },
    ],
    metricsToWatch: ['Quote match rate', 'p95 quote latency', 'Checkout conversion', 'Duplicate charge count', 'Compute saturation'],
    simulation: {
      label: 'Shadow replay · cart fixtures + sampled peak traffic',
      requestsCompared: 10480,
      matchRatePercent: 99.72,
      errorRateDeltaPct: 0.04,
      p95LatencyDeltaPct: 6.8,
      decision: 'HOLD',
      decisionReason: '29 mismatches trace to discount rounding on expired coupons — investigate before serving any traffic.',
      breakdown: [
        { label: 'Identical totals', count: 10451, status: 'ok' },
        { label: 'Discount rounding drift', count: 22, status: 'warn' },
        { label: 'Expired coupon edge', count: 7, status: 'fail' },
        { label: 'Missing comparison', count: 0, status: 'ok' },
      ],
    },
  }),
  plan({
    id: 'feature-flag-canary',
    name: 'Feature Flag Canary',
    tagline: 'Gate the new totals behind checkout.server_totals and widen exposure by sticky cart cohort.',
    recommended: false,
    fitScore: 71,
    fitReason: 'A flag cannot protect the unconditional migration or the shared quote contract — pair it with shadow reads.',
    recoveryStrategy: 'Disable the flag and verify the legacy path per routing configuration.',
    owner: 'checkout-on-call',
    unitOfRollout: 'sticky cart',
    stages: [
      {
        step: 1,
        name: 'Flag defaults off',
        exposure: '0% · all tenants',
        minObservation: 'One full deploy cycle',
        exitCriteria: 'No extra request or write when disabled',
        rollbackTrigger: 'Any unconditional query touching new code',
      },
      {
        step: 2,
        name: 'Internal carts',
        exposure: 'Internal tenants',
        minObservation: '30 min · 1,000 quotes',
        exitCriteria: 'Parity with legacy totals',
        rollbackTrigger: 'Confirmed wrong total',
      },
      {
        step: 3,
        name: 'Cohort expansion',
        exposure: '1% → 10% → 50% → 100%',
        minObservation: '30 min per step with matched control',
        exitCriteria: 'Conversion within 0.3pp of control',
        rollbackTrigger: 'Checkout failure rate +0.2pp for two windows',
      },
    ],
    metricsToWatch: ['Checkout conversion', 'Quote error rate', 'p95 latency', 'Flag evaluation misses'],
    simulation: {
      label: 'Canary cohort · internal + 1% sticky carts',
      requestsCompared: 2410,
      errorRateDeltaPct: 0.11,
      p95LatencyDeltaPct: 9.4,
      decision: 'ADVANCE',
      decisionReason: 'Internal cohort is clean and no writes duplicated. Expand to 10% with a matched control.',
      breakdown: [
        { label: 'Clean quote responses', count: 2396, status: 'ok' },
        { label: 'Slow (>1.2s)', count: 11, status: 'warn' },
        { label: 'Quote errors', count: 3, status: 'fail' },
      ],
    },
  }),
  plan({
    id: 'expand-migrate-contract',
    name: 'Expand · Migrate · Contract',
    tagline: 'Add price_minor, dual-write, backfill, switch reads, then drop price_cents in a later release.',
    recommended: false,
    fitScore: 88,
    fitReason: 'Required for the shared orders table regardless of serving strategy. This PR currently drops the old column too early.',
    recoveryStrategy: 'Preserve both representations through the rollback window; re-read price_cents if needed.',
    owner: 'account-service owner + DB reviewer',
    unitOfRollout: 'schema version, then tenant',
    stages: [
      {
        step: 1,
        name: 'Expand',
        exposure: 'Additive migration only',
        minObservation: 'Lock time < 2s on prod-sized data',
        exitCriteria: 'Old binaries and workers still function',
        rollbackTrigger: 'Replica lag > 5s for 2 minutes',
      },
      {
        step: 2,
        name: 'Dual write',
        exposure: 'All writers',
        minObservation: 'Old writers drained',
        exitCriteria: 'Zero write mismatches for one job cycle',
        rollbackTrigger: 'Any missed write during mixed versions',
      },
      {
        step: 3,
        name: 'Backfill',
        exposure: 'Checkpointed batches',
        minObservation: 'Row counts reconciled by tenant',
        exitCriteria: 'No overwrite of newer values',
        rollbackTrigger: 'Unexplained value divergence',
      },
      {
        step: 4,
        name: 'Contract',
        exposure: 'Drop price_cents in a later PR',
        minObservation: 'Agreed rollback window elapsed',
        exitCriteria: 'Reporting consumers migrated; restore plan approved',
        rollbackTrigger: 'App-only revert would lose data',
      },
    ],
    metricsToWatch: ['Replica lag', 'Dual-write mismatch', 'Backfill progress', 'Query p95', 'Job completion'],
    simulation: {
      label: 'Migration rehearsal · prod-sized snapshot',
      requestsCompared: 50000,
      errorRateDeltaPct: 0.0,
      p95LatencyDeltaPct: 3.1,
      decision: 'ROLLBACK',
      decisionReason: 'This PR drops price_cents before dual-write ships. Revert the migration and land the expand step first.',
      breakdown: [
        { label: 'Rows with both columns', count: 49994, status: 'ok' },
        { label: 'Rows missing new column', count: 6, status: 'fail' },
        { label: 'Readers on old column', count: 3, status: 'warn' },
      ],
    },
  }),
];

const PRICING_NODES: BlastNode[] = [
  node('pr-core', 'checkout/pricing.ts', 'changed', 'checkout', 'critical', 0, 'Rewrites quote math and removes the price_cents fallback read.', [
    'src/checkout/pricing.ts',
    'src/api/pricing/quote.ts',
  ]),
  node('pr-api', 'POST /v2/pricing/quote', 'changed', 'checkout', 'critical', 0, 'Response contract changes: total_cents becomes a string and currency is nested.', [
    'src/api/pricing/quote.ts',
  ]),
  node('pr-mig', '0042_drop_price_cents.sql', 'changed', 'account-db', 'critical', 0, 'Destructive migration drops the legacy column in the same release as the code change.', [
    'db/migrations/0042_drop_price_cents.sql',
  ]),
  node('svc-pricing', 'pricing-service', 'service', 'pricing-core', 'critical', 1, 'Owns quote computation; receives the changed contract directly.', ['src/checkout/pricing.ts']),
  node('svc-checkout', 'checkout-api', 'service', 'checkout', 'high', 1, 'Calls the quote endpoint on every cart mutation.', ['src/api/pricing/quote.ts']),
  node('svc-orders', 'orders-db', 'database', 'account-db', 'critical', 1, 'Shared table losing price_cents; reporting jobs read it nightly.', [
    'db/migrations/0042_drop_price_cents.sql',
  ]),
  node('cl-web', 'web-storefront', 'client', 'web-platform', 'high', 2, 'Parses total_cents as a number in 14 call sites.', ['src/lib/pricing-client.ts']),
  node('cl-ios', 'mobile-ios', 'client', 'mobile', 'high', 2, 'Ships its own quote decoder on a slower release train.', ['ios/Pricing/Quote.swift']),
  node('cl-partner', 'partner-api', 'client', 'integrations', 'medium', 2, 'External partners consume /v2/pricing/quote with contract tests.', ['docs/partner-api.md']),
  node('wk-billing', 'billing-worker', 'worker', 'billing', 'high', 2, 'Reconciles order totals from price_cents every 15 minutes.', ['src/workers/billing.ts']),
];

const PRICING_EDGES: BlastEdge[] = [
  edge('pr-core', 'svc-pricing', 'imports', 'confirmed', 'repo-manifest · tsconfig paths'),
  edge('pr-api', 'svc-checkout', 'exposes', 'confirmed', 'openapi/pricing.yaml'),
  edge('pr-mig', 'svc-orders', 'alters', 'confirmed', 'migration ledger'),
  edge('svc-checkout', 'svc-pricing', 'gRPC Quote', 'confirmed', 'service map'),
  edge('svc-pricing', 'svc-orders', 'reads/writes', 'confirmed', 'repo-manifest'),
  edge('svc-checkout', 'cl-web', 'serves', 'confirmed', 'route ownership'),
  edge('svc-checkout', 'cl-ios', 'serves', 'inferred', 'static-inference · SDK usage'),
  edge('svc-checkout', 'cl-partner', 'serves', 'inferred', 'partner contract tests'),
  edge('svc-orders', 'wk-billing', 'nightly scan', 'confirmed', 'job manifest'),
  edge('svc-pricing', 'cl-web', 'totals payload', 'inferred', 'diff heuristic'),
];

function pricingReport(): AnalysisReport {
  return {
    reportId: 'rpt_preview_482',
    analyzedAt: iso(3),
    jiraContext: {
      issueKey: 'PROJ-12',
      issueSummary: 'Server-side checkout totals',
      projectKey: 'PROJ',
      isProjectPage: false,
    },
    pr: {
      url: 'https://github.com/acme-co/storefront/pull/482',
      owner: 'acme-co',
      repo: 'storefront',
      number: 482,
      title: 'feat(pricing): compute checkout totals server-side',
      body: 'Moves discount and tax math into pricing-service. Removes the legacy price_cents column and returns totals as strings.',
      state: 'open',
      merged: false,
      author: 'maya.chen',
      headSha: '9f3c2ab',
      baseBranch: 'main',
      headBranch: 'pricing/server-totals',
      changedFilesCount: 9,
      additions: 412,
      deletions: 188,
      ciStatus: 'failing',
      ciChecks: [
        { name: 'unit · checkout', conclusion: 'success' },
        { name: 'contract-tests · pricing', conclusion: 'failure' },
        { name: 'migration-safety', conclusion: 'success' },
        { name: 'e2e · cart', conclusion: 'pending' },
      ],
      dataSource: 'live-github',
      fetchedAt: iso(4),
    },
    gates: {
      merge: {
        stage: 'MERGE',
        status: 'CONDITIONAL',
        summary: 'Approve once two inferred conditions are confirmed and contract tests pass.',
        blockers: ['2 inferred conditions awaiting confirmation', 'Failing check: contract-tests · pricing'],
      },
      deploy: {
        stage: 'DEPLOY',
        status: 'BLOCKED',
        summary: 'Destructive migration ships before dual-write exists. Revert and expand first.',
        blockers: ['0042 drops price_cents before dual-write', 'No regression test for coupon rounding'],
      },
      expose: {
        stage: 'EXPOSE',
        status: 'BLOCKED',
        summary: 'No rollout is safe until quote parity is proven on 10k sampled carts.',
        blockers: ['Shadow comparison not rehearsed', 'Rollout condition unconfirmed', 'Mobile decoder still on numbers'],
      },
    },
    riskScore: 82,
    riskTier: 'CRITICAL',
    reversibility: 'dual-write-required',
    checklist: [
      { id: 'req', label: 'Requirements', status: 'warn', detail: 'Acceptance criteria cover totals, not partner or mobile clients.' },
      { id: 'api', label: 'API Compatibility', status: 'fail', detail: 'total_cents number → string breaks 3 deployed consumers.' },
      { id: 'schema', label: 'Schema Safety', status: 'fail', detail: 'Column dropped in the same release; no expand/contract split.' },
      { id: 'test', label: 'Regression Coverage', status: 'warn', detail: 'Rounding fixtures exist but are skipped in CI.' },
      { id: 'hist', label: 'Historical Incidents', status: 'fail', detail: '2 prior incidents match this path, both pricing drift.' },
      { id: 'cond', label: 'Release Conditions', status: 'warn', detail: '1 of 4 conditions satisfied; 2 still drafts.' },
    ],
    changedFiles: [
      {
        filename: 'src/checkout/pricing.ts',
        status: 'modified',
        additions: 168,
        deletions: 94,
        category: 'pricing',
        patchPreview: '- const total = cart.items.reduce((sum, i) => sum + i.price_cents, 0)\n- return { total_cents: total }\n+ const total = pricingEngine.quote(cart)\n+ return { total: { amount: total.toMinorUnitString(), currency } }',
      },
      {
        filename: 'src/api/pricing/quote.ts',
        status: 'modified',
        additions: 74,
        deletions: 31,
        category: 'api',
        patchPreview: '- total_cents: z.number()\n+ total: z.object({ amount: z.string(), currency: z.string() })',
      },
      {
        filename: 'db/migrations/0042_drop_price_cents.sql',
        status: 'added',
        additions: 12,
        deletions: 0,
        category: 'database',
        patchPreview: 'ALTER TABLE orders\n  DROP COLUMN price_cents;\n-- no backfill or dual-write in this release',
      },
      {
        filename: 'src/lib/pricing-client.ts',
        status: 'modified',
        additions: 38,
        deletions: 22,
        category: 'frontend',
        patchPreview: '- const cents = data.total_cents\n+ const cents = Number(data.total.amount)',
      },
      {
        filename: 'src/workers/billing.ts',
        status: 'modified',
        additions: 41,
        deletions: 18,
        category: 'other',
        patchPreview: '- SELECT price_cents FROM orders\n+ SELECT total_amount FROM orders',
      },
      {
        filename: 'src/checkout/pricing.test.ts',
        status: 'modified',
        additions: 56,
        deletions: 12,
        category: 'test',
        patchPreview: '+ it.skip("rounds expired coupons", ...)',
      },
      {
        filename: 'src/flags.ts',
        status: 'modified',
        additions: 9,
        deletions: 2,
        category: 'feature-flag',
        patchPreview: "+ export const SERVER_TOTALS = 'checkout.server_totals'",
      },
      {
        filename: 'docs/partner-api.md',
        status: 'modified',
        additions: 10,
        deletions: 7,
        category: 'config',
        patchPreview: '- total_cents (number)\n+ total.amount (string)',
      },
      {
        filename: 'ios/Pricing/Quote.swift',
        status: 'modified',
        additions: 4,
        deletions: 2,
        category: 'frontend',
        patchPreview: '- let cents: Int = json["total_cents"]\n+ let cents = json["total"]["amount"]',
      },
    ],
    blastRadius: {
      nodes: PRICING_NODES,
      edges: PRICING_EDGES,
      graphSource: 'repo-manifest',
      freshness: 'refreshed 4 min ago · head 9f3c2ab',
      impactedServicesCount: 7,
      impactedTeams: ['checkout', 'pricing-core', 'web-platform', 'mobile', 'billing', 'account-db'],
    },
    findings: [
      {
        id: 'f-api',
        category: 'api-contract',
        severity: 'critical',
        title: 'Quote response changes total_cents from number to string',
        description: 'The OpenAPI schema and three deployed consumers still decode a numeric field.',
        whyItMatters: 'A type shift breaks mobile and partner clients at parse time — not at deploy time — so failures surface in the wild.',
        evidence: '- total_cents: z.number()\n+ total: z.object({ amount: z.string(), currency: z.string() })',
        file: 'src/api/pricing/quote.ts',
        blocksStage: 'MERGE',
        owner: 'checkout',
        recommendation: 'Ship an additive total object, keep total_cents for one release, and migrate decoders behind contract tests.',
        confidence: 'high',
      },
      {
        id: 'f-schema',
        category: 'schema-migration',
        severity: 'critical',
        title: 'Destructive migration drops price_cents in the same release',
        description: '0042 drops the column the billing worker and rollback image still read.',
        whyItMatters: 'After deletion an application revert cannot restore data. This is the one non-reversible step in the change.',
        evidence: 'ALTER TABLE orders DROP COLUMN price_cents;\n-- no dual-write, no backfill, no rollback window',
        file: 'db/migrations/0042_drop_price_cents.sql',
        blocksStage: 'DEPLOY',
        owner: 'account-db',
        recommendation: 'Split into expand → dual-write → backfill → contract. Drop the column in a later PR with an approved restore plan.',
        confidence: 'high',
      },
      {
        id: 'f-test',
        category: 'test-gap',
        severity: 'high',
        title: 'Coupon rounding regression test is skipped',
        description: 'The only test covering expired-coupon rounding is marked it.skip.',
        whyItMatters: 'Shadow replay shows 29 mismatches in exactly this path; without the test the fix cannot be proven.',
        evidence: '+ it.skip("rounds expired coupons", ...)',
        file: 'src/checkout/pricing.test.ts',
        blocksStage: 'MERGE',
        owner: 'checkout',
        recommendation: 'Unskip, assert integer minor units, and verify the test fails against head~1.',
        confidence: 'high',
      },
      {
        id: 'f-fail',
        category: 'failure-mode',
        severity: 'high',
        title: 'Quote timeout falls back to a stale local total',
        description: 'On pricing-service timeout the client returns a cached total without marking it stale.',
        whyItMatters: 'Users can check out at yesterday’s price during a partial outage.',
        evidence: '+ if (!res.ok) return cachedQuote // freshness ignored',
        file: 'src/lib/pricing-client.ts',
        blocksStage: 'DEPLOY',
        owner: 'web-platform',
        recommendation: 'Fail closed or annotate the quote with its fetch timestamp and block checkout on stale data.',
        confidence: 'medium',
      },
      {
        id: 'f-perf',
        category: 'performance',
        severity: 'medium',
        title: 'Two extra pricing-service calls per cart mutation',
        description: 'Every quantity change now triggers a fresh server quote.',
        whyItMatters: 'At peak traffic this doubles quote volume and tightens the p95 budget.',
        evidence: '+ await refreshQuote(cartId) // debounce missing',
        file: 'src/checkout/pricing.ts',
        blocksStage: 'DEPLOY',
        owner: 'pricing-core',
        recommendation: 'Debounce cart mutations and reuse quotes keyed by cart revision.',
        confidence: 'inferred',
      },
      {
        id: 'f-incident',
        category: 'incident-overlap',
        severity: 'high',
        title: 'Matches PROJ-1180 and PROJ-1244 pricing drift incidents',
        description: 'Both prior incidents came from mixed-version totals during a pricing change.',
        whyItMatters: 'The same failure mode has already cost two rollbacks in this service.',
        evidence: 'PROJ-1180 · 3,412 orders reconciled\nPROJ-1244 · mobile totals off by 1 cent',
        blocksStage: 'EXPOSE',
        owner: 'checkout',
        recommendation: 'Attach the historical regression check to the release condition before any exposure.',
        confidence: 'high',
      },
    ],
    conditions: [
      condition({
        id: 'c-review',
        title: 'Confirm partner-api contract tests before merge',
        detail: 'The PR author says partner clients are “unaffected”, but no contract test run is attached. Confirm with the integrations owner or attach a green run.',
        owner: 'integrations',
        blocksStage: 'MERGE',
        scopeLimit: 'all environments',
        sourceAuthor: 'priya.n',
        sourceUrl: 'https://github.com/acme-co/storefront/pull/482#pullrequestreview-1',
        sourceQuote: 'Can we see the partner contract run before this lands? The payload type is not obviously safe.',
        origin: 'inferred-from-review',
        confirmed: false,
        satisfied: false,
      }),
      condition({
        id: 'c-migration',
        title: 'Split 0042 into expand/contract before deploy',
        detail: 'Drop price_cents only after dual-write and backfill complete. Preserve the rollback image for one release.',
        owner: 'account-db',
        blocksStage: 'DEPLOY',
        scopeLimit: 'production + staging',
        origin: 'inferred-from-diff',
        confirmed: true,
        satisfied: false,
      }),
      condition({
        id: 'c-shadow',
        title: 'Rehearse 10,000 paired quotes with zero unexplained mismatches',
        detail: 'Shadow comparison must reach 99.9% parity in integer minor units, covering expired coupons and multi-currency carts.',
        owner: 'checkout-on-call',
        blocksStage: 'EXPOSE',
        scopeLimit: 'internal tenants first',
        sourceAuthor: 'dev-lead',
        sourceUrl: 'https://github.com/acme-co/storefront/pull/482#issuecomment-2',
        sourceQuote: 'No user traffic until we see parity on a real sample.',
        origin: 'inferred-from-review',
        confirmed: true,
        satisfied: false,
      }),
      condition({
        id: 'c-mobile',
        title: 'Mobile decoder accepts string amounts',
        detail: 'iOS build 8.4 ships a numeric decoder. Confirm the fix is in the release train before exposure.',
        owner: 'mobile',
        blocksStage: 'EXPOSE',
        scopeLimit: 'iOS only',
        origin: 'manual',
        confirmed: true,
        satisfied: false,
      }),
    ],
    incidents: [
      {
        jiraKey: 'PROJ-1180',
        summary: 'Order totals drifted after pricing column change',
        status: 'Done',
        priority: 'Highest',
        url: 'https://example.atlassian.net/browse/PROJ-1180',
        matchedReason: 'Same orders.price_cents path; mixed-version readers.',
        overlapScore: 91,
        requiredRegressionCheck: 'Reconcile 1,000 orders across old and new readers before exposure.',
        source: 'jira-live',
      },
      {
        jiraKey: 'PROJ-1244',
        summary: 'Mobile checkout showed totals off by one cent',
        status: 'Done',
        priority: 'High',
        url: 'https://example.atlassian.net/browse/PROJ-1244',
        matchedReason: 'Rounding of integer minor units in the iOS decoder.',
        overlapScore: 74,
        requiredRegressionCheck: 'Snapshot test iOS decoder against server minor units.',
        source: 'jira-live',
      },
    ],
    rolloutPlans: PRICING_PLANS,
    combinedRolloutSequence: [
      'Shadow compare 10k quotes',
      'Expand schema + dual-write',
      'Internal carts',
      '1% → 10% → 50% → 100%',
      'Contract old column',
    ],
    selectedRolloutPlanId: 'shadow-comparison',
    reviewComments: [
      {
        author: 'priya.n',
        state: 'COMMENTED',
        body: 'Can we see the partner contract run before this lands? The payload type is not obviously safe.',
        url: 'https://github.com/acme-co/storefront/pull/482#pullrequestreview-1',
        createdAt: iso(180),
        flaggedAsConditional: true,
      },
      {
        author: 'dev-lead',
        state: 'APPROVED',
        body: 'Approving the direction, but no user traffic until we see parity on a real sample.',
        url: 'https://github.com/acme-co/storefront/pull/482#issuecomment-2',
        createdAt: iso(120),
        flaggedAsConditional: true,
      },
      {
        author: 'sam.k',
        state: 'COMMENTED',
        body: 'Nice cleanup. The skipped coupon test worries me a little.',
        url: 'https://github.com/acme-co/storefront/pull/482#discussion_r3',
        createdAt: iso(95),
        flaggedAsConditional: false,
      },
    ],
    createdTasks: [],
  };
}

function grafanaReport(): AnalysisReport {
  const base = pricingReport();
  const quote =
    'I forced a 500 locally and got an error notification on every dashboard open. Could we limit the notification to the sharing drawer before rolling this out to other stacks?';
  const nodes: BlastNode[] = [
    node('g-changed', 'public_dashboard_badge.tsx', 'changed', 'dashboards', 'high', 0, 'Public badge now resolves through the API instead of the cached dashboard model.', [
      'public/app/features/dashboard/components/PublicDashboardBadge.tsx',
    ]),
    node('g-flag', 'dashboards.publicDashboardBadgeFromApi', 'changed', 'dashboards', 'medium', 0, 'New feature flag defaults on for all tenants in this diff.', ['conf/defaults.ini']),
    node('g-svc', 'dashboard-service', 'service', 'dashboards', 'medium', 1, 'Serves the badge lookup and owns the 500 path.', ['pkg/services/dashboards/service.go']),
    node('g-share', 'sharing drawer', 'client', 'dashboards', 'medium', 1, 'Consumes the badge and surfaces load failures.', ['public/app/features/dashboard/components/ShareModal']),
    node('g-web', 'dashboard viewers', 'client', 'grafana-oss', 'high', 2, 'Every dashboard open renders the badge and its error notification.', []),
    node('g-dev', 'dev stacks', 'client', 'grafana-oss', 'medium', 2, 'Named development stack permitted for the one-stack test.', []),
    node('g-alert', 'notification surface', 'worker', 'dashboards', 'high', 2, 'Error toast fires on ordinary opens, not only the sharing drawer.', []),
  ];
  const edges: BlastEdge[] = [
    edge('g-changed', 'g-svc', 'fetches badge', 'confirmed', 'repo-manifest'),
    edge('g-flag', 'g-changed', 'gates', 'confirmed', 'flag registry'),
    edge('g-changed', 'g-share', 'renders in', 'confirmed', 'component tree'),
    edge('g-svc', 'g-web', 'serves', 'confirmed', 'route ownership'),
    edge('g-changed', 'g-dev', 'enabled on', 'inferred', 'static-inference'),
    edge('g-changed', 'g-alert', 'emits on error', 'inferred', 'diff heuristic'),
  ];
  return {
    ...base,
    reportId: 'rpt_preview_134447',
    analyzedAt: iso(2),
    jiraContext: {
      issueKey: 'PROJ-12',
      issueSummary: 'Public dashboard badge API lookup',
      projectKey: 'PROJ',
      isProjectPage: false,
    },
    pr: {
      url: 'https://github.com/grafana/grafana/pull/134447',
      owner: 'grafana',
      repo: 'grafana',
      number: 134447,
      title: 'Dashboards: load public dashboard badge from API',
      body: 'Replaces the cached badge with an API lookup behind dashboards.publicDashboardBadgeFromApi.',
      state: 'merged',
      merged: true,
      author: 'ashley.w',
      headSha: '4d81c0e',
      baseBranch: 'main',
      headBranch: 'dashboards/public-badge-api',
      changedFilesCount: 6,
      additions: 188,
      deletions: 64,
      ciStatus: 'passing',
      ciChecks: [
        { name: 'unit · dashboards', conclusion: 'success' },
        { name: 'integration · sharing', conclusion: 'success' },
        { name: 'e2e · public dashboard', conclusion: 'success' },
      ],
      dataSource: 'live-github',
      fetchedAt: iso(3),
    },
    gates: {
      merge: {
        stage: 'MERGE',
        status: 'CONDITIONAL',
        summary: 'Approved with a reviewer condition: contain the 500-path notification before expansion.',
        blockers: ['Reviewer condition unconfirmed: notification scope'],
      },
      deploy: {
        stage: 'DEPLOY',
        status: 'CONDITIONAL',
        summary: 'Safe on one named development stack only. Flag must default off elsewhere.',
        blockers: ['Flag currently defaults on for all tenants', 'One-stack scope not yet recorded'],
      },
      expose: {
        stage: 'EXPOSE',
        status: 'BLOCKED',
        summary: 'Hold all expansion until the fix is accepted and the regression test passes on the RC.',
        blockers: ['Sharing-drawer-only notification not verified', 'No 500-path regression test'],
      },
    },
    riskScore: 58,
    riskTier: 'HIGH',
    reversibility: 'instant-flag',
    checklist: [
      { id: 'req', label: 'Requirements', status: 'pass', detail: 'Jira acceptance criteria match the badge lookup intent.' },
      { id: 'api', label: 'API Compatibility', status: 'pass', detail: 'Additive endpoint; no deployed consumer contract changes.' },
      { id: 'schema', label: 'Schema Safety', status: 'pass', detail: 'No migration in this diff.' },
      { id: 'test', label: 'Regression Coverage', status: 'warn', detail: 'No test forces a 500 and asserts quiet dashboard opens.' },
      { id: 'hist', label: 'Historical Incidents', status: 'warn', detail: '1 related notification-noise incident matched.' },
      { id: 'cond', label: 'Release Conditions', status: 'warn', detail: '1 of 2 conditions satisfied; reviewer condition still a draft.' },
    ],
    blastRadius: {
      nodes,
      edges,
      graphSource: 'static-inference',
      freshness: 'refreshed 3 min ago · merge 8b1f0aa',
      impactedServicesCount: 4,
      impactedTeams: ['dashboards', 'grafana-oss'],
    },
    findings: [
      {
        id: 'g-f1',
        category: 'failure-mode',
        severity: 'high',
        title: '500 response triggers a notification on every dashboard open',
        description: 'The badge error path surfaces a global toast instead of staying inside the sharing drawer.',
        whyItMatters: 'Reviewer reproduced it locally: ordinary dashboard opens become noisy during an API blip.',
        evidence: '+ notifyError("Failed to load public dashboard badge")\n// fires in dashboard shell, not sharing drawer',
        file: 'public/app/features/dashboard/components/PublicDashboardBadge.tsx',
        blocksStage: 'EXPOSE',
        owner: 'dashboards',
        recommendation: 'Scope the notification to the sharing drawer; dashboard opens must stay quiet on 500.',
        confidence: 'high',
      },
      {
        id: 'g-f2',
        category: 'test-gap',
        severity: 'medium',
        title: 'No regression test for the 500 path',
        description: 'Nothing asserts that a failed badge lookup leaves dashboard opens quiet.',
        whyItMatters: 'The reviewer explicitly asked for this evidence before expansion.',
        evidence: '// no test forces 500 for /api/public/dashboards/:uid',
        blocksStage: 'MERGE',
        owner: 'dashboards',
        recommendation: 'Add a test that simulates 500 and asserts no global notification, while the drawer still reports the failure.',
        confidence: 'high',
      },
      {
        id: 'g-f3',
        category: 'feature-flag',
        severity: 'medium',
        title: 'Flag defaults on for existing tenants',
        description: 'The diff enables publicDashboardBadgeFromApi globally instead of defaulting off.',
        whyItMatters: 'A flag that is already on cannot protect initialization or contain the change.',
        evidence: '+ public_dashboard_badge_from_api = true',
        file: 'conf/defaults.ini',
        blocksStage: 'DEPLOY',
        owner: 'dashboards',
        recommendation: 'Default off; enable on one named development stack, then internal tenants.',
        confidence: 'high',
      },
    ],
    conditions: [
      condition({
        id: 'g-c1',
        title: 'Scope the 500 notification to the sharing drawer',
        detail: 'When the badge lookup returns 500, ordinary dashboard opens must stay quiet. The sharing drawer must still surface the failure.',
        owner: 'dashboards',
        blocksStage: 'EXPOSE',
        scopeLimit: '1 dev stack only',
        sourceAuthor: 'grafana-reviewer',
        sourceUrl: 'https://github.com/grafana/grafana/pull/134447#pullrequestreview-5462281181',
        sourceQuote: quote,
        origin: 'inferred-from-review',
        confirmed: false,
        satisfied: false,
      }),
      condition({
        id: 'g-c2',
        title: 'Verify flag defaults off for new and existing tenants',
        detail: 'Confirm no extra request occurs when the flag is disabled, and the legacy badge path still works.',
        owner: 'dashboards',
        blocksStage: 'DEPLOY',
        scopeLimit: 'all tenants',
        origin: 'inferred-from-diff',
        confirmed: true,
        satisfied: true,
      }),
    ],
    incidents: [
      {
        jiraKey: 'PROJ-1301',
        summary: 'Dashboard toast spam during API latency spike',
        status: 'Done',
        priority: 'High',
        url: 'https://example.atlassian.net/browse/PROJ-1301',
        matchedReason: 'Same global notification surface on dashboard open.',
        overlapScore: 68,
        requiredRegressionCheck: 'Simulate 500 and assert a single drawer-scoped message.',
        source: 'jira-live',
      },
    ],
    reviewComments: [
      {
        author: 'grafana-reviewer',
        state: 'APPROVED',
        body: quote,
        url: 'https://github.com/grafana/grafana/pull/134447#pullrequestreview-5462281181',
        createdAt: iso(300),
        flaggedAsConditional: true,
      },
      {
        author: 'ashley.w',
        state: 'COMMENTED',
        body: 'Agreed — I will test on one development stack and fix before expanding to other stacks or environments.',
        url: 'https://github.com/grafana/grafana/pull/134447#issuecomment-6068377295',
        createdAt: iso(280),
        flaggedAsConditional: true,
      },
    ],
    combinedRolloutSequence: ['Flag off by default', 'One dev stack', 'Internal tenants', '1% → 10% → 50% → 100%', 'Flag cleanup'],
    selectedRolloutPlanId: 'feature-flag-canary',
    rolloutPlans: PRICING_PLANS.map((p) =>
      p.id === 'feature-flag-canary'
        ? {
            ...p,
            recommended: true,
            fitScore: 96,
            fitReason: 'Badge lookup is instant to disable and isolated per tenant — a flag is the right unit of rollout.',
            stages: [
              { step: 1, name: 'Flag off', exposure: '0% · all tenants', minObservation: 'One deploy cycle', exitCriteria: 'No extra request when disabled; legacy path green', rollbackTrigger: 'Any unconditional badge call' },
              { step: 2, name: 'One dev stack', exposure: '1 named dev stack', minObservation: 'Public + private + 404/500/timeout', exitCriteria: 'Dashboard opens quiet; drawer reports 500', rollbackTrigger: 'Any noisy open on 500' },
              { step: 3, name: 'Internal tenants', exposure: 'Internal only', minObservation: '30 min · 2,000 opens', exitCriteria: 'No spurious notifications vs control', rollbackTrigger: 'Repeated notification noise' },
              { step: 4, name: 'Expand', exposure: '1% → 10% → 50% → 100%', minObservation: '30 min + 2,000 opens per step', exitCriteria: 'Dashboard failure rate within 0.2pp of control', rollbackTrigger: 'Failure rate +0.2pp for two windows' },
            ],
            metricsToWatch: ['Badge lookup error rate', 'Dashboard open p95', 'Notification volume', 'Flag evaluation'],
            simulation: {
              ...p.simulation,
              label: 'Rehearsal · 500 injected on one dev stack',
              decision: 'HOLD',
              decisionReason: '500 still produces a global notification. Hold expansion until the drawer scoping fix lands.',
              breakdown: [
                { label: 'Quiet dashboard opens', count: 1987, status: 'ok' },
                { label: 'Noisy opens on 500', count: 13, status: 'fail' },
                { label: 'Drawer error surfaced', count: 13, status: 'ok' },
              ],
            },
          }
        : { ...p, recommended: false, fitScore: p.id === 'shadow-comparison' ? 62 : 48 },
    ),
  };
}

function safeReport(): AnalysisReport {
  const base = grafanaReport();
  return {
    ...base,
    reportId: 'rpt_preview_491',
    analyzedAt: iso(1),
    jiraContext: {
      ...base.jiraContext,
      issueSummary: 'Clarify free-shipping badge copy',
    },
    pr: {
      ...base.pr,
      url: 'https://github.com/acme-co/storefront/pull/491',
      owner: 'acme-co',
      repo: 'storefront',
      number: 491,
      title: 'fix(cart): clarify free-shipping badge copy',
      body: 'Copy-only change behind cart.free_shipping_badge. No contract or schema impact.',
      state: 'open',
      merged: false,
      author: 'leo.t',
      headSha: 'c1a77de',
      baseBranch: 'main',
      headBranch: 'copy/free-shipping-badge',
      changedFilesCount: 2,
      additions: 24,
      deletions: 11,
      ciStatus: 'passing',
      ciChecks: [
        { name: 'unit · cart', conclusion: 'success' },
        { name: 'lint', conclusion: 'success' },
      ],
    },
    gates: {
      merge: { stage: 'MERGE', status: 'ALLOWED', summary: 'All required checks pass and the diff is copy-only.', blockers: [] },
      deploy: { stage: 'DEPLOY', status: 'ALLOWED', summary: 'No schema, config or contract changes. Safe to ship.', blockers: [] },
      expose: { stage: 'EXPOSE', status: 'ALLOWED', summary: 'Flag defaults off; rollback is instant.', blockers: [] },
    },
    riskScore: 14,
    riskTier: 'LOW',
    reversibility: 'instant-flag',
    checklist: [
      { id: 'req', label: 'Requirements', status: 'pass', detail: 'Copy matches PROJ-12 acceptance criteria.' },
      { id: 'api', label: 'API Compatibility', status: 'pass', detail: 'No API surface touched.' },
      { id: 'schema', label: 'Schema Safety', status: 'pass', detail: 'No migration.' },
      { id: 'test', label: 'Regression Coverage', status: 'pass', detail: 'Snapshot covers both flag states.' },
      { id: 'hist', label: 'Historical Incidents', status: 'pass', detail: 'No related incidents.' },
      { id: 'cond', label: 'Release Conditions', status: 'pass', detail: '1 of 1 condition satisfied.' },
    ],
    blastRadius: {
      nodes: [
        node('s-changed', 'FreeShippingBadge.tsx', 'changed', 'cart', 'low', 0, 'Copy-only change inside the badge component.', ['src/cart/FreeShippingBadge.tsx']),
        node('s-svc', 'cart-service', 'service', 'cart', 'low', 1, 'Renders the badge; no API change.', []),
        node('s-web', 'web-storefront', 'client', 'web-platform', 'low', 2, 'Single rendering surface.', []),
      ],
      edges: [
        edge('s-changed', 's-svc', 'renders in', 'confirmed', 'repo-manifest'),
        edge('s-svc', 's-web', 'serves', 'confirmed', 'route ownership'),
      ],
      graphSource: 'repo-manifest',
      freshness: 'refreshed just now · head c1a77de',
      impactedServicesCount: 1,
      impactedTeams: ['cart'],
    },
    findings: [
      {
        id: 's-f1',
        category: 'feature-flag',
        severity: 'low',
        title: 'Flag cleanup can follow after one cycle',
        description: 'cart.free_shipping_badge can be removed once the copy is confirmed.',
        whyItMatters: 'Keeps the flag inventory small; not a blocker.',
        evidence: "+ 'cart.free_shipping_badge': false",
        file: 'src/flags.ts',
        blocksStage: 'EXPOSE',
        owner: 'cart',
        recommendation: 'Schedule cleanup after one normal usage cycle.',
        confidence: 'high',
      },
    ],
    conditions: [
      condition({
        id: 's-c1',
        title: 'Confirm copy with design before flag cleanup',
        detail: 'Design signed off in the PR thread. Remove the flag after one cycle.',
        owner: 'cart',
        blocksStage: 'EXPOSE',
        scopeLimit: 'one release cycle',
        origin: 'manual',
        confirmed: true,
        satisfied: true,
      }),
    ],
    incidents: [],
    reviewComments: [
      {
        author: 'design-lead',
        state: 'APPROVED',
        body: 'Copy reads well in both flag states. Ship it.',
        url: 'https://github.com/acme-co/storefront/pull/491#pullrequestreview-9',
        createdAt: iso(60),
        flaggedAsConditional: false,
      },
    ],
    combinedRolloutSequence: ['Flag off by default', 'Internal tenants', '10% → 50% → 100%', 'Flag cleanup'],
    selectedRolloutPlanId: 'feature-flag-canary',
    rolloutPlans: PRICING_PLANS.map((p) =>
      p.id === 'feature-flag-canary'
        ? {
            ...p,
            name: 'Feature Flag Canary',
            tagline: 'Ship the badge copy behind cart.free_shipping_badge and widen exposure by tenant cohort.',
            recommended: true,
            fitScore: 93,
            fitReason: 'Copy-only change behind an instant kill switch — no schema, contract or compute to rehearse.',
            recoveryStrategy: 'Disable cart.free_shipping_badge; the old copy returns instantly.',
            owner: 'cart',
            unitOfRollout: 'tenant cohort',
            stages: [
              { step: 1, name: 'Flag off', exposure: '0% · all tenants', minObservation: 'One deploy cycle', exitCriteria: 'No visual diff when disabled', rollbackTrigger: 'Any unexpected layout shift' },
              { step: 2, name: 'Internal tenants', exposure: 'Internal only', minObservation: '30 min · one smoke pass', exitCriteria: 'Copy renders correctly in both cart states', rollbackTrigger: 'Localization or truncation defect' },
              { step: 3, name: 'Full rollout', exposure: '10% → 50% → 100%', minObservation: 'One normal usage cycle', exitCriteria: 'No support tickets; schedule flag cleanup', rollbackTrigger: 'Any regression in cart conversion' },
            ],
            metricsToWatch: ['Cart conversion', 'Badge render errors', 'Flag evaluation', 'Support tickets'],
            simulation: {
              label: 'Canary rehearsal · internal tenants',
              requestsCompared: 1200,
              errorRateDeltaPct: 0,
              p95LatencyDeltaPct: -0.4,
              decision: 'ADVANCE',
              decisionReason: 'Copy renders correctly in both flag states and no conversion drift was observed.',
              breakdown: [
                { label: 'Clean badge renders', count: 1200, status: 'ok' },
                { label: 'Truncated labels', count: 0, status: 'ok' },
                { label: 'Render errors', count: 0, status: 'ok' },
              ],
            },
          }
        : { ...p, recommended: false, fitScore: p.id === 'shadow-comparison' ? 58 : 34 },
    ),
    createdTasks: [],
  };
}

function buildReport(variant: Variant): AnalysisReport {
  if (variant === 'grafana') return grafanaReport();
  if (variant === 'safe') return safeReport();
  return pricingReport();
}

function variantForUrl(url: string): Variant {
  if (url.includes('134447') || url.includes('grafana')) return 'grafana';
  if (url.includes('/491') || url.toLowerCase().includes('safe')) return 'safe';
  return 'breaking';
}

export function createPreviewWorkspace(): WorkspaceState {
  return {
    jiraContext: {
      issueKey: 'PROJ-12',
      issueSummary: 'Checkout totals hardening',
      projectKey: 'PROJ',
      isProjectPage: false,
    },
    report: null,
    presets: PREVIEW_PRESETS,
    seededIncidentsCount: 0,
  };
}

export interface PreviewSession {
  workspace: WorkspaceState;
  analyze(prUrl: string): Promise<AnalysisReport>;
  toggleCondition(conditionId: string, field: 'confirmed' | 'satisfied', value: boolean): Promise<AnalysisReport>;
  addCondition(input: { title: string; detail: string; owner: string; blocksStage: ReleaseCondition['blocksStage']; scopeLimit: string }): Promise<AnalysisReport>;
  selectPlan(planId: RolloutPlan['id']): Promise<AnalysisReport>;
  createTask(input: { fromId: string; title: string; description: string }): Promise<{ jiraKey: string; url: string; report: AnalysisReport }>;
  seedIncidents(): Promise<{ createdKeys: string[]; report: AnalysisReport | null }>;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createPreviewSession(): PreviewSession {
  const workspace = createPreviewWorkspace();
  let taskSeq = 1402;
  let incidentSeq = 1350;

  const requireReport = (): AnalysisReport => {
    if (!workspace.report) throw new Error('Analyze a pull request first.');
    return workspace.report;
  };

  return {
    workspace,
    async analyze(prUrl) {
      await wait(650);
      const report = buildReport(variantForUrl(prUrl));
      report.pr.url = prUrl || report.pr.url;
      workspace.report = report;
      return report;
    },
    async toggleCondition(conditionId, field, value) {
      await wait(240);
      const report = requireReport();
      report.conditions = report.conditions.map((c) =>
        c.id === conditionId ? { ...c, [field]: value } : c,
      );
      const total = report.conditions.filter((c) => c.blocksStage === 'EXPOSE').length;
      const done = report.conditions.filter((c) => c.blocksStage === 'EXPOSE' && c.satisfied).length;
      const open = report.conditions.filter((c) => !c.confirmed || !c.satisfied);
      report.gates = {
        ...report.gates,
        merge:
          open.filter((c) => c.blocksStage === 'MERGE').length > 0
            ? { ...report.gates.merge, status: 'CONDITIONAL', summary: 'Merge waits on confirmed, satisfied conditions.', blockers: open.filter((c) => c.blocksStage === 'MERGE').map((c) => c.title) }
            : { ...report.gates.merge, status: 'ALLOWED', summary: 'All merge conditions confirmed and satisfied.', blockers: [] },
        expose: {
          ...report.gates.expose,
          status: open.length === 0 ? 'ALLOWED' : done === total ? 'CONDITIONAL' : 'BLOCKED',
          summary: open.length === 0 ? 'All release conditions satisfied. Exposure permitted.' : `${open.length} condition${open.length === 1 ? '' : 's'} still open before exposure.`,
          blockers: open.map((c) => c.title),
        },
      };
      report.checklist = report.checklist.map((item) =>
        item.id === 'cond'
          ? {
              ...item,
              status: open.length === 0 ? 'pass' : 'warn',
              detail: `${report.conditions.filter((c) => c.satisfied).length} of ${report.conditions.length} conditions satisfied.`,
            }
          : item,
      );
      workspace.report = { ...report };
      return workspace.report;
    },
    async addCondition(input) {
      await wait(260);
      const report = requireReport();
      report.conditions = [
        ...report.conditions,
        {
          id: `c-preview-${Date.now()}`,
          ...input,
          origin: 'manual',
          confirmed: true,
          satisfied: false,
        },
      ];
      report.checklist = report.checklist.map((item) =>
        item.id === 'cond'
          ? {
              ...item,
              status: 'warn',
              detail: `${report.conditions.filter((c) => c.satisfied).length} of ${report.conditions.length} conditions satisfied.`,
            }
          : item,
      );
      workspace.report = { ...report };
      return workspace.report;
    },
    async selectPlan(planId) {
      await wait(180);
      const report = requireReport();
      report.selectedRolloutPlanId = planId;
      workspace.report = { ...report };
      return workspace.report;
    },
    async createTask(input) {
      await wait(520);
      const report = requireReport();
      const jiraKey = `PROJ-${taskSeq++}`;
      const url = `https://example.atlassian.net/browse/${jiraKey}`;
      report.createdTasks = [
        ...report.createdTasks,
        { jiraKey, summary: input.title, url, fromId: input.fromId, createdAt: new Date().toISOString() },
      ];
      report.conditions = report.conditions.map((c) =>
        c.id === input.fromId ? { ...c, linkedJiraKey: jiraKey } : c,
      );
      report.findings = report.findings.map((f) =>
        f.id === input.fromId ? { ...f, linkedJiraKey: jiraKey } : f,
      );
      workspace.report = { ...report };
      return { jiraKey, url, report: workspace.report };
    },
    async seedIncidents() {
      await wait(700);
      const report = workspace.report;
      if (!report) return { createdKeys: [], report: null };
      const createdKeys = [`PROJ-${incidentSeq++}`, `PROJ-${incidentSeq++}`];
      report.incidents = [
        ...report.incidents,
        {
          jiraKey: createdKeys[0],
          summary: 'Mixed-version totals during pricing rollout',
          status: 'Done',
          priority: 'Highest',
          url: `https://example.atlassian.net/browse/${createdKeys[0]}`,
          matchedReason: 'Seeded demo incident · same orders.price_cents reader path.',
          overlapScore: 83,
          requiredRegressionCheck: 'Reconcile 500 orders across old and new readers.',
          source: 'demo-reference',
        },
        {
          jiraKey: createdKeys[1],
          summary: 'Checkout error budget burned by stale quote fallback',
          status: 'Done',
          priority: 'High',
          url: `https://example.atlassian.net/browse/${createdKeys[1]}`,
          matchedReason: 'Seeded demo incident · stale cache fallback on quote timeout.',
          overlapScore: 61,
          requiredRegressionCheck: 'Assert stale quotes block checkout.',
          source: 'demo-reference',
        },
      ];
      workspace.seededIncidentsCount += createdKeys.length;
      workspace.report = { ...report };
      return { createdKeys, report: workspace.report };
    },
  };
}
