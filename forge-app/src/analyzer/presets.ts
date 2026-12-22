import type {
  BlastEdge,
  BlastNode,
  CallerEvidence,
  DemoPreset,
  PullRequestSummary,
  ReviewCommentExcerpt,
} from '../shared/types';

/** Raw changed-file payload, mirroring the subset of the GitHub pulls/files API we consume. */
export interface RawPullRequestFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
}

/** Optional `.ghostdeploy.json` service graph manifest stored in the analysed repository. */
export interface ServiceGraphManifest {
  updatedAt?: string;
  nodes?: BlastNode[];
  edges?: BlastEdge[];
  clients?: Array<{
    id: string;
    label: string;
    owner: string;
    version: string;
    dependsOn?: string[];
  }>;
  /** True when the manifest was synthesized from repository metadata + the PR diff. */
  autoDiscovered?: boolean;
  /** Human-readable explanation of where the manifest came from. */
  provenance?: string;
  /** Pretty-printed portable `.ghostdeploy.json` teams can drop straight into their repo. */
  generatedManifestJson?: string;
}

/**
 * Normalised snapshot of a pull request. The same shape is produced by the live
 * GitHub fetcher and by the bundled fallback snapshots below.
 */
export interface PrSnapshot {
  pr: PullRequestSummary;
  files: RawPullRequestFile[];
  reviews: ReviewCommentExcerpt[];
  comments: ReviewCommentExcerpt[];
  callers?: CallerEvidence;
  serviceGraph?: ServiceGraphManifest;
}

export const DEMO_PRESETS: DemoPreset[] = [
  {
    id: 'ecommerce-breaking',
    label: 'Checkout Pricing Refactor',
    badge: 'Breaking API + Schema',
    prUrl: 'https://github.com/K11Arnav/ghostdeploy/pull/1',
    description:
      'Renames the quote price field, drops a column and changes rounding. Blocked at merge and never safe to expose until clients migrate.',
  },
  {
    id: 'grafana-real',
    label: 'Grafana #134447',
    badge: 'Real PR · 1-Stack Approval',
    prUrl: 'https://github.com/grafana/grafana/pull/134447',
    description:
      'A real merged Grafana PR: approved with a follow-up condition to test on one dev stack after a forced 500 produced toast noise.',
  },
  {
    id: 'ecommerce-fixed',
    label: 'Checkout Pricing Safe Fix',
    badge: 'Backward Compatible',
    prUrl: 'https://github.com/K11Arnav/ghostdeploy/pull/2',
    description:
      'Additive price field behind a default-off flag with rounding, expired-coupon, currency and error-path regression tests.',
  },
];

const joined = (...rows: string[]): string => rows.join('\n');

// ---------------------------------------------------------------------------
// Preset 1 — Breaking checkout pricing refactor
// ---------------------------------------------------------------------------

const BREAKING_PR: PullRequestSummary = {
  url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/pull/1',
  owner: 'K11Arnav',
  repo: 'ghostdeploy-demo-shop',
  number: 1,
  title: 'Checkout Pricing Refactor (Breaking API + Schema + Rounding Risk)',
  body: joined(
    '## Summary',
    'Refactors the quote API and pricing calculator so totals are computed from integer minor units and returned as `finalPrice`.',
    '',
    '## Changes',
    '- Rename `price` to `finalPrice` in `QuoteResponse` and the quote route payload.',
    '- Rename `tax` to `taxAmount`.',
    '- Add a migration that renames `orders.price` to `final_price` and drops `orders.legacy_price_cents`.',
    '- Switch rounding from truncation to `Math.round` and remove the coupon expiry guard.',
    '',
    '## Notes',
    '- Fixes the double-rounding drift reported by finance.'
  ),
  state: 'open',
  merged: false,
  author: 'arnav-k11',
  headSha: 'b1f4c2d9e7a0431f8c2b5d6e9f0a1b2c3d4e5f60',
  baseBranch: 'main',
  headBranch: 'feature/checkout-pricing-refactor',
  changedFilesCount: 7,
  additions: 342,
  deletions: 128,
  ciStatus: 'passing',
  ciChecks: [
    { name: 'lint', conclusion: 'success', url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/actions/runs/1001' },
    { name: 'unit-tests', conclusion: 'success', url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/actions/runs/1001' },
    { name: 'build-checkout-api', conclusion: 'success', url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/actions/runs/1002' },
  ],
  dataSource: 'fallback-snapshot',
  fetchedAt: '2026-12-20T09:00:00.000Z',
};

const BREAKING_FILES: RawPullRequestFile[] = [
  {
    filename: 'packages/contracts/src/quote.ts',
    status: 'modified',
    additions: 9,
    deletions: 7,
    patch: joined(
      '@@ -1,16 +1,18 @@',
      ' export interface QuoteResponse {',
      '   quoteId: string;',
      '   currency: string;',
      '-  price: number;',
      '-  tax: number;',
      '+  finalPrice: number;',
      '+  taxAmount: number;',
      '+  priceVersion: "v2";',
      '   discountCode?: string;',
      ' }',
      '',
      ' export interface QuoteRequest {',
      '   cartId: string;',
      '   discountCode?: string;',
      '-  currency?: string;',
      '+  currency: string;',
      ' }'
    ),
  },
  {
    filename: 'services/checkout-api/src/routes/quote.ts',
    status: 'modified',
    additions: 24,
    deletions: 18,
    patch: joined(
      '@@ -38,15 +38,16 @@ router.post("/quote", async (req, res) => {',
      '   const quote = await pricing.calculateQuote(req.body);',
      '   res.json({',
      '     quoteId: quote.id,',
      '     currency: quote.currency,',
      '-    price: quote.price,',
      '-    tax: quote.tax,',
      '+    finalPrice: quote.finalPrice,',
      '+    taxAmount: quote.taxAmount,',
      '     discountCode: quote.discountCode,',
      '   });',
      ' });',
      '',
      '@@ -60,10 +61,9 @@ router.post("/quote/validate", async (req, res) => {',
      '-  if (req.body.price === undefined) {',
      '-    return res.status(400).json({ error: "price is required" });',
      '-  }',
      '+  if (req.body.finalPrice === undefined) {',
      '+    return res.status(400).json({ error: "finalPrice is required" });',
      '+  }',
      '   return res.json({ ok: true });'
    ),
  },
  {
    filename: 'services/pricing/src/calculator.ts',
    status: 'modified',
    additions: 46,
    deletions: 31,
    patch: joined(
      '@@ -12,24 +12,30 @@ export function calculateQuote(cart: Cart): Quote {',
      '   const subtotal = cart.items.reduce((sum, item) => sum + item.unitPrice * item.qty, 0);',
      '   const discountRate = resolveDiscount(cart.coupon, now);',
      '   const taxRate = taxRateFor(cart.currency);',
      '-  const total = subtotal * (1 - discountRate) * (1 + taxRate);',
      '-  return Math.floor(total * 100) / 100; // legacy truncation',
      '+  const discounted = subtotal * (1 - discountRate);',
      '+  const withTax = discounted * (1 + taxRate);',
      '+  // Round half away from zero to 2 decimals for display',
      '+  const finalPrice = Math.round(withTax * 100) / 100;',
      '+  return finalPrice;',
      ' }',
      '',
      ' function resolveDiscount(coupon: Coupon | undefined, now: Date): number {',
      '   if (!coupon) return 0;',
      '-  if (coupon.expiresAt && coupon.expiresAt < now) {',
      '-    return 0; // expired coupon guard',
      '-  }',
      '   return coupon.percent / 100;',
      ' }',
      '',
      '-// legacy: { price, tax }',
      '+// v2: { finalPrice, taxAmount }'
    ),
  },
  {
    filename: 'services/pricing/src/currency.ts',
    status: 'modified',
    additions: 22,
    deletions: 14,
    patch: joined(
      '@@ -1,14 +1,18 @@',
      '-export const CENT_FACTOR = 100;',
      '+export const CENT_FACTOR = 1000;',
      ' export function toMinorUnits(amount: number, currency: string): number {',
      '-  return Math.round(amount * CENT_FACTOR);',
      '+  // JPY and KRW have zero decimal places, most others have two',
      '+  if (currency === "JPY" || currency === "KRW") {',
      '+    return Math.round(amount);',
      '+  }',
      '+  return Math.round(amount * CENT_FACTOR);',
      ' }',
      '-export function roundCurrency(amount: number): number {',
      '-  return Math.floor(amount * 100) / 100;',
      '-}',
      '+export function roundCurrency(amount: number, currency = "USD"): number {',
      '+  return toMinorUnits(amount, currency) / 100;',
      '+}'
    ),
  },
  {
    filename: 'migrations/2026_12_18_checkout_pricing_refactor.sql',
    status: 'added',
    additions: 12,
    deletions: 0,
    patch: joined(
      '@@ -0,0 +1,12 @@',
      '+-- Checkout pricing refactor: rename and drop legacy price columns',
      '+ALTER TABLE orders RENAME COLUMN price TO final_price;',
      '+ALTER TABLE orders RENAME COLUMN tax TO tax_amount;',
      '+ALTER TABLE order_items ADD COLUMN final_unit_price NUMERIC(12,2) NOT NULL DEFAULT 0;',
      '+ALTER TABLE orders DROP COLUMN legacy_price_cents;',
      '+CREATE INDEX idx_orders_final_price ON orders (final_price);',
      '+-- TODO: backfill order_items.final_unit_price from unit_price'
    ),
  },
  {
    filename: 'services/pricing/src/calculator.test.ts',
    status: 'modified',
    additions: 18,
    deletions: 4,
    patch: joined(
      '@@ -1,12 +1,18 @@',
      ' describe("calculateQuote", () => {',
      '-  it("returns the subtotal without discount", () => {',
      '-    expect(calculateQuote(cart({ items: [item(100, 1)] })).finalPrice).toBe(100);',
      '-  });',
      '+  it("applies a 10% discount", () => {',
      '+    const quote = calculateQuote(cart({ items: [item(100, 1)], coupon: coupon(10) }));',
      '+    expect(quote.finalPrice).toBe(90);',
      '+  });',
      '+',
      '+  it("applies tax after discount", () => {',
      '+    const quote = calculateQuote(cart({ items: [item(200, 2)], coupon: coupon(5) }));',
      '+    expect(quote.finalPrice).toBe(418);',
      '+  });',
      ' });'
    ),
  },
  {
    filename: 'services/checkout-api/src/routes/quote.test.ts',
    status: 'modified',
    additions: 11,
    deletions: 4,
    patch: joined(
      '@@ -10,10 +10,17 @@ describe("POST /quote", () => {',
      '-  it("returns price", async () => {',
      '-    const res = await request(app).post("/quote").send(cartPayload);',
      '-    expect(res.body.price).toBe(42);',
      '+  it("returns finalPrice", async () => {',
      '+    const res = await request(app).post("/quote").send(cartPayload);',
      '+    expect(res.body.finalPrice).toBe(42);',
      '   });',
      '+',
      '+  it("rejects missing finalPrice", async () => {',
      '+    const res = await request(app).post("/quote/validate").send({});',
      '+    expect(res.status).toBe(400);',
      '+  });',
      ' });'
    ),
  },
];

const BREAKING_REVIEWS: ReviewCommentExcerpt[] = [
  {
    author: 'dana-reviewer',
    state: 'COMMENTED',
    body: joined(
      'Left a note about the rollout: the Android and iOS clients still parse `price` from `/quote`.',
      'We should migrate them before rollout or keep a compatibility field.'
    ),
    url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/pull/1#pullrequestreview-900001',
    createdAt: '2026-12-19T15:10:00.000Z',
    flaggedAsConditional: false,
  },
];

const BREAKING_COMMENTS: ReviewCommentExcerpt[] = [
  {
    author: 'arnav-k11',
    state: 'COMMENTED',
    body: 'Once merged I can follow up with the Android client migration next sprint. That should be fine as a follow-up before rollout.',
    url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/pull/1#issuecomment-900002',
    createdAt: '2026-12-19T16:02:00.000Z',
    flaggedAsConditional: false,
  },
];

// ---------------------------------------------------------------------------
// Preset 2 — Real Grafana PR #134447
// ---------------------------------------------------------------------------

const GRAFANA_PR: PullRequestSummary = {
  url: 'https://github.com/grafana/grafana/pull/134447',
  owner: 'grafana',
  repo: 'grafana',
  number: 134447,
  title: 'Dashboards API: call public dashboard API to show public badge',
  body: joined(
    'Resolves [grafana-org/issues/1014](https://github.com/grafana/grafana-org/issues/1014)',
    '',
    '### What is this feature?',
    '',
    'The dashboard toolbar\'s "Public" badge decides whether to render from `meta.publicDashboardEnabled`, which comes from `access.isPublic` on `/dto`. Behind the new `dashboards.publicDashboardBadgeFromApi` toggle, it asks the public dashboards API instead and ignores that field.',
    '',
    'This is to decouple the field in light of routing the dashboard APIs directly to the MT service, where the field will return `false` unconditionally.'
  ),
  state: 'closed',
  merged: true,
  author: 'jliuhq',
  headSha: '625d32cb28502b33a5f6469e5bf25581f8727aab',
  baseBranch: 'main',
  headBranch: 'jessica.1014.call-api',
  changedFilesCount: 7,
  additions: 188,
  deletions: 2,
  ciStatus: 'passing',
  ciChecks: [
    {
      name: 'main',
      conclusion: 'success',
      url: 'https://github.com/grafana/grafana/actions/runs/37843471326/job/113538411773',
    },
    {
      name: 'Detect breaking changes between PR and base',
      conclusion: 'success',
      url: 'https://github.com/grafana/grafana/actions/runs/37787555777/job/113406794777',
    },
    {
      name: 'Build PR packages artifacts',
      conclusion: 'success',
      url: 'https://github.com/grafana/grafana/actions/runs/37787555777/job/113406796456',
    },
    {
      name: 'build / variants (targz) / distroless-slim',
      conclusion: 'success',
      url: 'https://github.com/grafana/grafana/actions/runs/37787556748/job/113358928481',
    },
    {
      name: 'Playwright test report',
      conclusion: 'success',
      url: 'https://github.com/grafana/grafana/actions/runs/37787556968/job/113358605134',
    },
  ],
  dataSource: 'fallback-snapshot',
  fetchedAt: '2026-12-20T09:00:00.000Z',
};

const GRAFANA_FILES: RawPullRequestFile[] = [
  {
    filename: 'packages/grafana-runtime/src/internal/openFeature/openfeature-types.gen.d.ts',
    status: 'modified',
    additions: 1,
    deletions: 0,
    patch: joined(
      '@@ -29,6 +29,7 @@ declare module "@openfeature/core" {',
      '     | "useKubernetesShortURLsAPI"',
      '     | "dashboardNewLayouts"',
      '     | "dashboards.libraryPanelRepeatFromServerResolution"',
      '+    | "dashboards.publicDashboardBadgeFromApi"',
      '     | "dashboard.notebooks"',
      '     | "dashboardUndoRedo"'
    ),
  },
  {
    filename: 'packages/grafana-runtime/src/internal/openFeature/openfeature.gen.ts',
    status: 'modified',
    additions: 13,
    deletions: 0,
    patch: joined(
      '@@ -504,6 +506,17 @@ export const useFlagDashboardsLibraryPanelRepeatFromServerResolution = (options?',
      '+/**',
      '+ * Resolves the dashboard toolbar public-share badge from the public dashboards API instead of the access.isPublic field on /dto',
      '+ *',
      '+ * **Details:**',
      '+ * - flag key: `dashboards.publicDashboardBadgeFromApi`',
      '+ * - default value: `false`',
      '+ */',
      '+export const useFlagDashboardsPublicDashboardBadgeFromApi = (options?: ReactFlagEvaluationOptions): boolean => {',
      '+  return useFlag("dashboards.publicDashboardBadgeFromApi", false, options).value;',
      '+};'
    ),
  },
  {
    filename: 'pkg/services/featuremgmt/registry.go',
    status: 'modified',
    additions: 8,
    deletions: 0,
    patch: joined(
      '@@ -660,6 +660,14 @@ var (',
      '+		{',
      '+			Name:        "dashboards.publicDashboardBadgeFromApi",',
      '+			Description: "Resolves the dashboard toolbar public-share badge from the public dashboards API instead of the access.isPublic field on /dto",',
      '+			Stage:       FeatureStageExperimental,',
      '+			Generate:    Generate{React: true},',
      '+			Owner:       grafanaDashboardsSquad,',
      '+			Expression:  "false",',
      '+		},'
    ),
  },
  {
    filename: 'pkg/services/featuremgmt/toggles_gen.csv',
    status: 'modified',
    additions: 1,
    deletions: 0,
    patch: joined(
      '@@ -74,6 +74,7 @@ Created,Name,Stage,Owner,requiresDevMode,RequiresRestart,FrontendOnly',
      '+2026-10-06,dashboards.publicDashboardBadgeFromApi,experimental,@grafana/dashboards-squad,false,false,true'
    ),
  },
  {
    filename: 'pkg/services/featuremgmt/toggles_gen.json',
    status: 'modified',
    additions: 14,
    deletions: 0,
    patch: joined(
      '@@ -1612,6 +1612,20 @@',
      '+    {',
      '+      "metadata": {',
      '+        "name": "dashboards.publicDashboardBadgeFromApi",',
      '+        "resourceVersion": "1791322319214",',
      '+        "creationTimestamp": "2026-10-06T21:31:59Z"',
      '+      },',
      '+      "spec": {',
      '+        "description": "Resolves the dashboard toolbar public-share badge from the public dashboards API instead of the access.isPublic field on /dto",',
      '+        "stage": "experimental",',
      '+        "codeowner": "@grafana/dashboards-squad",',
      '+        "frontend": true,',
      '+        "expression": "false"',
      '+      }',
      '+    },'
    ),
  },
  {
    filename: 'public/app/features/dashboard-scene/scene/new-toolbar/actions/PublicDashboardBadge.test.tsx',
    status: 'added',
    additions: 139,
    deletions: 0,
    patch: joined(
      '@@ -0,0 +1,139 @@',
      '+import { OpenFeatureProvider } from "@openfeature/react-sdk";',
      '+import { cleanup, render, screen } from "@testing-library/react";',
      '+',
      '+import { FlagKeys } from "@grafana/runtime/internal";',
      '+import { getTestFeatureFlagClient, setTestFlags } from "@grafana/test-utils/unstable";',
      '+',
      '+import { PublicDashboardBadge } from "./PublicDashboardBadge";',
      '+',
      '+const mockUseGetPublicDashboardQuery = jest.fn();',
      '+jest.mock("app/features/dashboard/api/publicDashboardApi", () => ({',
      '+  useGetPublicDashboardQuery: (uid: string, options?: { skip?: boolean }) => mockUseGetPublicDashboardQuery(uid, options),',
      '+}));',
      '+',
      '+const PUBLIC_DASHBOARD = { uid: "public-dashboard-1", isEnabled: true };',
      '+const badge = () => screen.queryByTestId(selectors.pages.Dashboard.DashNav.publicDashboardTag);',
      '+const querySkipped = () => mockUseGetPublicDashboardQuery.mock.calls.at(-1)?.[1]?.skip;',
      '+',
      '+describe("PublicDashboardBadge", () => {',
      '+  afterEach(() => {',
      '+    cleanup();',
      '+    mockUseGetPublicDashboardQuery.mockReset();',
      '+    setTestFlags({});',
      '+  });',
      '+',
      '+  it("renders nothing when public dashboards are disabled", () => {',
      '+    config.publicDashboardsEnabled = false;',
      '+    renderBadge({ publicDashboardEnabled: true });',
      '+    expect(badge()).not.toBeInTheDocument();',
      '+  });',
      '+',
      '+  describe("with dashboards.publicDashboardBadgeFromApi disabled", () => {',
      '+    it("shows the badge from access.isPublic", () => {',
      '+      renderBadge({ publicDashboardEnabled: true });',
      '+      expect(badge()).toBeInTheDocument();',
      '+    });',
      '+    it("hides the badge from access.isPublic without asking the API", () => {',
      '+      renderBadge({ publicDashboardEnabled: false, publicDashboard: PUBLIC_DASHBOARD });',
      '+      expect(badge()).not.toBeInTheDocument();',
      '+      expect(querySkipped()).toBe(true);',
      '+    });',
      '+    it("falls back to the API when access.isPublic is absent", () => {',
      '+      renderBadge({ publicDashboardEnabled: undefined, publicDashboard: PUBLIC_DASHBOARD });',
      '+      expect(badge()).toBeInTheDocument();',
      '+      expect(querySkipped()).toBe(false);',
      '+    });',
      '+  });',
      '+',
      '+  describe("with dashboards.publicDashboardBadgeFromApi enabled", () => {',
      '+    beforeEach(() => {',
      '+      setTestFlags({ [FlagKeys.DashboardsPublicDashboardBadgeFromApi]: true });',
      '+    });',
      '+    it("shows the badge for a public dashboard the API reports even though access.isPublic is false", () => {',
      '+      renderBadge({ publicDashboardEnabled: false, publicDashboard: PUBLIC_DASHBOARD });',
      '+      expect(badge()).toBeInTheDocument();',
      '+    });',
      '+    it("hides the badge when the API reports no public dashboard even though access.isPublic is true", () => {',
      '+      renderBadge({ publicDashboardEnabled: true });',
      '+      expect(badge()).not.toBeInTheDocument();',
      '+    });',
      '+    it("never skips the query", () => {',
      '+      renderBadge({ publicDashboardEnabled: false });',
      '+      expect(querySkipped()).toBe(false);',
      '+    });',
      '+  });',
      '+});'
    ),
  },
  {
    filename: 'public/app/features/dashboard-scene/scene/new-toolbar/actions/PublicDashboardBadge.tsx',
    status: 'modified',
    additions: 12,
    deletions: 2,
    patch: joined(
      '@@ -3,6 +3,7 @@ import { css } from "@emotion/css";',
      ' import { selectors } from "@grafana/e2e-selectors";',
      ' import { t } from "@grafana/i18n";',
      ' import { config } from "@grafana/runtime";',
      '+import { useFlagDashboardsPublicDashboardBadgeFromApi } from "@grafana/runtime/internal";',
      ' import { Badge, useStyles2 } from "@grafana/ui";',
      ' import { useGetPublicDashboardQuery } from "app/features/dashboard/api/publicDashboardApi";',
      '',
      '@@ -22,12 +23,21 @@ export const PublicDashboardBadge = ({ dashboard }: ToolbarActionProps) => {',
      ' };',
      '',
      ' function PublicDashboardBadgeInternal({ uid, hasPublicDashboard }: { uid: string; hasPublicDashboard?: boolean }) {',
      '+  // When enabled, always call the public dashboard API to check if the dashboard is a public dashboard',
      '+  // and decouple the usage of `meta.publicDashboardEnabled`',
      '+  const fromApi = useFlagDashboardsPublicDashboardBadgeFromApi();',
      '+',
      '   const { data: publicDashboard } = useGetPublicDashboardQuery(uid, {',
      '-    skip: hasPublicDashboard !== undefined && !hasPublicDashboard,',
      '+    skip: !fromApi && hasPublicDashboard !== undefined && !hasPublicDashboard,',
      '   });',
      '   const styles = useStyles2(getStyles);',
      ' ',
      '-  const showBadge = hasPublicDashboard !== undefined ? hasPublicDashboard : !!publicDashboard;',
      '+  let showBadge: boolean;',
      '+  if (fromApi) {',
      '+    showBadge = !!publicDashboard;',
      '+  } else {',
      '+    showBadge = hasPublicDashboard !== undefined ? hasPublicDashboard : !!publicDashboard;',
      '+  }',
      ' ',
      '   if (!showBadge) {',
      '     return null;'
    ),
  },
];

const GRAFANA_REVIEWS: ReviewCommentExcerpt[] = [
  {
    author: 'copilot-pull-request-reviewer[bot]',
    state: 'COMMENTED',
    body: 'Changes recommended: 2 open findings — use the generated feature flag hook to support runtime updates; paused public dashboards incorrectly show the Public badge.',
    url: 'https://github.com/grafana/grafana/pull/134447#pullrequestreview-5448089360',
    createdAt: '2026-10-07T20:41:10.000Z',
    flaggedAsConditional: false,
  },
  {
    author: 'harisrozajac',
    state: 'APPROVED',
    body: joined(
      "This looks good! With the flag on, any non-404 from this GET now toasts on every dashboard open (verified locally with a forced 500). Could we keep the toast for the share drawer only, e.g. move it out of `onQueryStarted` into `ShareExternallyRenderer`? I'm still approving, and this is fine as a follow-up before rollout."
    ),
    url: 'https://github.com/grafana/grafana/pull/134447#pullrequestreview-5462281181',
    createdAt: '2026-10-08T20:10:47.000Z',
    flaggedAsConditional: false,
  },
];

const GRAFANA_COMMENTS: ReviewCommentExcerpt[] = [
  {
    author: 'jliuhq',
    state: 'COMMENTED',
    body: joined(
      '> This looks good! With the flag on, any non-404 from this GET now toasts on every dashboard open (verified locally with a forced 500). Could we keep the toast for the share drawer only? I am still approving, and this is fine as a follow-up before rollout.',
      '',
      'Ah I see. This would be annoying.',
      "If you don't mind, I'll merge this for now first so that I can enable this on 1 of my stacks in dev with MT dashboard direct routing enabled and do some real E2E testing.",
      "I'll fix this in a follow-up PR before rolling it out to other dev instances and other envs."
    ),
    url: 'https://github.com/grafana/grafana/pull/134447#issuecomment-6068377295',
    createdAt: '2026-10-08T20:23:51.000Z',
    flaggedAsConditional: false,
  },
];

// ---------------------------------------------------------------------------
// Preset 3 — Backward-compatible checkout pricing fix
// ---------------------------------------------------------------------------

const FIXED_PR: PullRequestSummary = {
  url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/pull/2',
  owner: 'K11Arnav',
  repo: 'ghostdeploy-demo-shop',
  number: 2,
  title: 'Checkout Pricing Safe Fix (Backward Compatible + Regression Tests)',
  body: joined(
    '## Summary',
    'Same rounding fix as #1, but additive and guarded by a default-off feature flag.',
    '',
    '- Keeps `price` and `tax` in `QuoteResponse` and adds `finalPrice` / `taxAmount` alongside.',
    '- Adds `checkout.pricing.v2` flag (default `false`) to route between legacy and minor-unit calculation.',
    '- Restores the expired coupon guard and adds regression tests for rounding, expired coupons, currency precision, concurrent carts and 500 error handling.',
    '',
    'No database migration is required: `orders.price` is reused and `final_price` is computed at read time.'
  ),
  state: 'open',
  merged: false,
  author: 'arnav-k11',
  headSha: '9c7e5d3b1a2f4e6d8c0b7a9f5e3d1c2b4a6f8e02',
  baseBranch: 'main',
  headBranch: 'fix/checkout-pricing-safe-fix',
  changedFilesCount: 6,
  additions: 268,
  deletions: 22,
  ciStatus: 'passing',
  ciChecks: [
    { name: 'lint', conclusion: 'success', url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/actions/runs/2001' },
    { name: 'unit-tests', conclusion: 'success', url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/actions/runs/2001' },
    { name: 'contract-compatibility', conclusion: 'success', url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/actions/runs/2002' },
  ],
  dataSource: 'fallback-snapshot',
  fetchedAt: '2026-12-20T09:05:00.000Z',
};

const FIXED_FILES: RawPullRequestFile[] = [
  {
    filename: 'packages/contracts/src/quote.ts',
    status: 'modified',
    additions: 8,
    deletions: 0,
    patch: joined(
      '@@ -1,10 +1,18 @@',
      ' export interface QuoteResponse {',
      '   quoteId: string;',
      '   currency: string;',
      '   price: number;',
      '   tax: number;',
      '+  /** Additive field: equals price until pricing v2 is enabled. */',
      '+  finalPrice?: number;',
      '+  /** Additive field: equals tax until pricing v2 is enabled. */',
      '+  taxAmount?: number;',
      '+  priceVersion?: "v1" | "v2";',
      '   discountCode?: string;',
      ' }'
    ),
  },
  {
    filename: 'services/checkout-api/src/flags.ts',
    status: 'added',
    additions: 14,
    deletions: 0,
    patch: joined(
      '@@ -0,0 +1,14 @@',
      '+export const PRICING_V2_FLAG = "checkout.pricing.v2";',
      '+',
      '+export interface PricingFlags {',
      '+  pricingV2: boolean;',
      '+}',
      '+',
      '+export const defaultFlags: PricingFlags = {',
      '+  pricingV2: false, // default off until rollout conditions are met',
      '+};',
      '+',
      '+export function isPricingV2Enabled(flags: PricingFlags = defaultFlags): boolean {',
      '+  return flags.pricingV2;',
      '+}'
    ),
  },
  {
    filename: 'services/checkout-api/src/routes/quote.ts',
    status: 'modified',
    additions: 36,
    deletions: 12,
    patch: joined(
      '@@ -38,15 +38,24 @@ router.post("/quote", async (req, res) => {',
      '   const quote = await pricing.calculateQuote(req.body);',
      '   res.json({',
      '     quoteId: quote.id,',
      '     currency: quote.currency,',
      '     price: quote.price,',
      '     tax: quote.tax,',
      '+    finalPrice: quote.finalPrice ?? quote.price,',
      '+    taxAmount: quote.taxAmount ?? quote.tax,',
      '+    priceVersion: isPricingV2Enabled(req.flags) ? "v2" : "v1",',
      '     discountCode: quote.discountCode,',
      '   });',
      ' });'
    ),
  },
  {
    filename: 'services/pricing/src/calculator.ts',
    status: 'modified',
    additions: 58,
    deletions: 20,
    patch: joined(
      '@@ -12,24 +12,38 @@ export function calculateQuote(cart: Cart, options: { flags?: PricingFlags } = {',
      '   const subtotal = cart.items.reduce((sum, item) => sum + item.unitPrice * item.qty, 0);',
      '   const discountRate = resolveDiscount(cart.coupon, now);',
      '   const taxRate = taxRateFor(cart.currency);',
      '-  const total = subtotal * (1 - discountRate) * (1 + taxRate);',
      '-  return Math.floor(total * 100) / 100; // legacy truncation',
      '+  const total = subtotal * (1 - discountRate) * (1 + taxRate);',
      '+  const legacyPrice = Math.floor(total * 100) / 100;',
      '+  if (!isPricingV2Enabled(options.flags)) {',
      '+    return { price: legacyPrice, tax: legacyTax, finalPrice: legacyPrice, taxAmount: legacyTax, priceVersion: "v1" };',
      '+  }',
      '+  // v2: round half even in integer minor units to avoid currency drift',
      '+  const finalPrice = roundHalfEven(total, cart.currency);',
      '+  return { price: legacyPrice, tax: legacyTax, finalPrice, taxAmount: legacyTax, priceVersion: "v2" };',
      ' }',
      '',
      ' function resolveDiscount(coupon: Coupon | undefined, now: Date): number {',
      '   if (!coupon) return 0;',
      '+  if (coupon.expiresAt && coupon.expiresAt < now) {',
      '+    return 0; // expired coupon guard restored',
      '+  }',
      '   return coupon.percent / 100;',
      ' }'
    ),
  },
  {
    filename: 'services/pricing/src/calculator.test.ts',
    status: 'modified',
    additions: 96,
    deletions: 6,
    patch: joined(
      '@@ -1,12 +1,96 @@',
      ' describe("calculateQuote", () => {',
      '+  it("keeps the legacy price field when the flag is off", () => {',
      '+    expect(PRICING_V2_FLAG_DEFAULT).toBe(false);',
      '+    expect(isPricingV2Enabled()).toBe(false);',
      '+    const quote = calculateQuote(cart({ items: [item(100, 1)] }));',
      '+    expect(quote.price).toBe(100);',
      '+  });',
      '+',
      '+  it("handles half-even rounding edge cases consistently", () => {',
      '+    const quote = calculateQuote(v2Cart({ items: [item(10.005, 1)], currency: "USD" }));',
      '+    expect(quote.finalPrice).toBe(10);',
      '+    expect(quote.taxAmount).toBeDefined();',
      '+  });',
      '+',
      '+  it("ignores expired coupons", () => {',
      '+    const quote = calculateQuote(v2Cart({ items: [item(100, 1)], coupon: expiredCoupon(25) }));',
      '+    expect(quote.finalPrice).toBe(100);',
      '+  });',
      '+',
      '+  it("preserves currency precision for JPY zero-decimal and KWD three-decimal currencies", () => {',
      '+    expect(roundHalfEven(1234.5, "JPY")).toBe(1235);',
      '+    expect(roundHalfEven(1.005, "KWD")).toBe(1.005);',
      '+  });',
      '+',
      '+  it("keeps concurrent carts isolated under parallel requests", async () => {',
      '+    const results = await Promise.all(concurrentCarts(50).map((c) => calculateQuote(c)));',
      '+    expect(new Set(results.map((r) => r.finalPrice)).size).toBe(1);',
      '+  });',
      '+',
      '+  it("returns a 500 error response without corrupting totals when the pricing engine fails", async () => {',
      '+    const res = await failingPricingRequest(500);',
      '+    expect(res.status).toBe(500);',
      '+    expect(res.body.error).toBe("pricing_unavailable");',
      '+  });',
      ' });'
    ),
  },
  {
    filename: 'services/checkout-api/src/routes/quote.test.ts',
    status: 'modified',
    additions: 56,
    deletions: 4,
    patch: joined(
      '@@ -10,10 +10,56 @@ describe("POST /quote", () => {',
      '   it("still returns the legacy price field", async () => {',
      '     const res = await request(app).post("/quote").send(cartPayload);',
      '     expect(res.body.price).toBe(42);',
      '+    expect(res.body.finalPrice).toBe(42);',
      '   });',
      '+',
      '+  it("returns price and finalPrice together for backward compatibility", async () => {',
      '+    const res = await request(app).post("/quote").send(v2Payload);',
      '+    expect(res.body.price).toBeDefined();',
      '+    expect(res.body.finalPrice).toBeCloseTo(res.body.price, 2);',
      '+  });',
      '+',
      '+  it("keeps the flag default off in the API process", () => {',
      '+    expect(defaultFlags.pricingV2).toBe(false);',
      '+  });',
      '+',
      '+  it("surfaces a clean 500 error when the pricing service fails", async () => {',
      '+    const res = await request(app).post("/quote").send({ cartId: "boom" });',
      '+    expect(res.status).toBe(500);',
      '+    expect(res.body.error).toBe("pricing_unavailable");',
      '+  });',
      ' });'
    ),
  },
];

const FIXED_REVIEWS: ReviewCommentExcerpt[] = [
  {
    author: 'dana-reviewer',
    state: 'APPROVED',
    body: 'LGTM — keeping `price` while adding `finalPrice` makes this safe for Android v4.2 and iOS v5.1. Tests cover rounding, expired coupons, currency precision and the 500 path.',
    url: 'https://github.com/K11Arnav/ghostdeploy-demo-shop/pull/2#pullrequestreview-900101',
    createdAt: '2026-12-19T18:20:00.000Z',
    flaggedAsConditional: false,
    commitId: FIXED_PR.headSha,
  },
];

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

const keyOf = (owner: string, repo: string, number: number): string =>
  `${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`;

const FALLBACK_FACTORIES: Record<string, () => PrSnapshot> = {
  [keyOf('K11Arnav', 'ghostdeploy', 1)]: () => ({
    pr: { ...BREAKING_PR, url: 'https://github.com/K11Arnav/ghostdeploy/pull/1', repo: 'ghostdeploy' },
    files: BREAKING_FILES.map((f) => ({ ...f })),
    reviews: BREAKING_REVIEWS.map((r) => ({ ...r })),
    comments: BREAKING_COMMENTS.map((r) => ({ ...r })),
  }),
  [keyOf('K11Arnav', 'ghostdeploy-demo-shop', 1)]: () => ({
    pr: { ...BREAKING_PR },
    files: BREAKING_FILES.map((f) => ({ ...f })),
    reviews: BREAKING_REVIEWS.map((r) => ({ ...r })),
    comments: BREAKING_COMMENTS.map((r) => ({ ...r })),
  }),
  [keyOf('grafana', 'grafana', 134447)]: () => ({
    pr: { ...GRAFANA_PR },
    files: GRAFANA_FILES.map((f) => ({ ...f })),
    reviews: GRAFANA_REVIEWS.map((r) => ({ ...r })),
    comments: GRAFANA_COMMENTS.map((r) => ({ ...r })),
  }),
  [keyOf('K11Arnav', 'ghostdeploy', 2)]: () => ({
    pr: { ...FIXED_PR, url: 'https://github.com/K11Arnav/ghostdeploy/pull/2', repo: 'ghostdeploy' },
    files: FIXED_FILES.map((f) => ({ ...f })),
    reviews: FIXED_REVIEWS.map((r) => ({ ...r })),
    comments: [],
  }),
  [keyOf('K11Arnav', 'ghostdeploy-demo-shop', 2)]: () => ({
    pr: { ...FIXED_PR },
    files: FIXED_FILES.map((f) => ({ ...f })),
    reviews: FIXED_REVIEWS.map((r) => ({ ...r })),
    comments: [],
  }),
};

/**
 * Returns a deep-ish copy of the bundled fallback snapshot for a known demo PR,
 * or `null` when the PR is not one of the presets.
 */
export function getFallbackPrSnapshot(owner: string, repo: string, number: number): PrSnapshot | null {
  const factory = FALLBACK_FACTORIES[keyOf(owner, repo, number)];
  if (!factory) return null;
  const snapshot = factory();
  snapshot.pr.dataSource = 'fallback-snapshot';
  return snapshot;
}
