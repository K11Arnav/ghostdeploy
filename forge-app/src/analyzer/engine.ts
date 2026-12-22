import type {
  AnalysisReport,
  BlastEdge,
  BlastNode,
  BlastRadiusGraph,
  ChangedFileSummary,
  ChecklistItem,
  Finding,
  GateDecision,
  GateStatus,
  HistoricalIncident,
  JiraContextInfo,
  ReleaseCondition,
  ReviewCommentExcerpt,
  RolloutPlan,
  RolloutStage,
  RolloutStrategyId,
  Severity,
} from '../shared/types';
import type { PrSnapshot, RawPullRequestFile } from './presets';

/** Minimal Jira issue shape consumed by historical incident matching. */
export interface JiraIncidentInput {
  key: string;
  summary: string;
  status: string;
  priority: string;
  description: string;
  url: string;
  issueType?: string;
  labels?: string[];
}

export interface AnalyzeInput {
  snapshot: PrSnapshot;
  jiraContext?: JiraContextInfo;
  jiraIssues?: JiraIncidentInput[];
  reportId?: string;
  now?: string;
  selectedRolloutPlanId?: RolloutStrategyId;
  createdTasks?: AnalysisReport['createdTasks'];
}

type FileCategory = ChangedFileSummary['category'];

// ---------------------------------------------------------------------------
// Classification & normalisation helpers
// ---------------------------------------------------------------------------

const CATEGORY_ORDER: FileCategory[] = ['api', 'database', 'pricing', 'feature-flag', 'frontend', 'other', 'config'];

export function classifyFile(filename: string, patch = ''): FileCategory {
  const path = filename.toLowerCase();
  const base = path.split('/').pop() ?? path;

  if (
    /(^|\/)(__tests__|tests?|spec|specs)\//.test(path) ||
    /\.(test|spec)\.[a-z0-9]+$/.test(path) ||
    /(^|\/)test_[^/]+$/.test(path) ||
    patch.includes('describe("') ||
    patch.includes("describe('")
  ) {
    return 'test';
  }
  if (
    /\.sql$/.test(path) ||
    /(^|\/)migrations?\//.test(path) ||
    /schema\.prisma$/.test(path) ||
    /\b(create|alter|drop)\s+table\b|\bdrop\s+column\b|\brename\s+column\b/i.test(patch)
  ) {
    return 'database';
  }
  if (
    /(^|\/)(flags?|feature[-_]?flags?|toggles?|openfeature|featuremgmt|launchdarkly|unleash)[^/]*\//.test(path) ||
    /(^|\/)(flags?|toggles?|openfeature)[^/]*\.[a-z]+$/.test(base) ||
    /feature[-_]?flag|featuremgmt|openfeature|toggles_gen|feature_toggle/i.test(path)
  ) {
    return 'feature-flag';
  }
  if (
    /(^|\/)(api|routes?|controllers?|handlers?|resolvers?|dto|contracts?|openapi|graphql)\//.test(path) ||
    /(^|\/)(server|router|endpoints?)[^/]*\.[a-z]+$/.test(path) ||
    /contract|openapi|swagger|\.proto$/.test(base)
  ) {
    return 'api';
  }
  if (
    /(^|\/)(pricing|price|discount|coupon|tax|rounding|currency|billing|invoice|payment|checkout|cart|quote|orders?)[^/]*\//.test(path) ||
    /(pricing|price|discount|coupon|tax|rounding|currency|billing|invoice|payment|checkout|cart|quote)/.test(base)
  ) {
    if (!/\.(tsx|jsx|vue|svelte|css|scss)$/.test(base)) return 'pricing';
  }
  if (/\.(tsx|jsx|vue|svelte)$/.test(path) || /(^|\/)(ui|web|frontend|components?|pages|views|screens?)\//.test(path)) {
    return 'frontend';
  }
  if (
    /\.(json|ya?ml|toml|ini|env|lock)$/.test(path) ||
    /(^|\/)(dockerfile|makefile|\.github\/)/.test(path) ||
    /(^|\/)(config|configs|settings)\b/.test(path)
  ) {
    return 'config';
  }
  return 'other';
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function stableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function slug(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'item';
}

function fullSlug(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
}

function inferOwner(repo: string, corpus: string): string {
  const hay = `${repo} ${corpus}`.toLowerCase();
  if (hay.includes('grafana') || hay.includes('dashboard')) return 'dashboard team';
  if (/checkout|pricing|quote|cart|order|payment/.test(hay)) return 'checkout on-call';
  if (/android|ios|mobile/.test(hay)) return 'mobile team';
  return 'service owner';
}

interface AddedRemoved {
  added: string[];
  removed: string[];
}

function splitPatchLines(patch: string): AddedRemoved {
  const added: string[] = [];
  const removed: string[] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added.push(line.slice(1));
    else if (line.startsWith('-')) removed.push(line.slice(1));
  }
  return { added, removed };
}

// ---------------------------------------------------------------------------
// Detection: API breaking changes, schema, pricing coverage, feature flags
// ---------------------------------------------------------------------------

interface BreakingApiReport {
  renames: Array<{ from: string; to: string }>;
  removedFields: string[];
  addedFields: string[];
  file: string;
  affectedClients: string[];
}

const RESERVED_IDENTIFIERS = new Set([
  'if', 'else', 'return', 'const', 'let', 'var', 'true', 'false', 'null', 'undefined', 'type', 'interface',
  'export', 'import', 'from', 'function', 'await', 'async', 'new', 'throw', 'case', 'default', 'switch',
  'for', 'while', 'class', 'extends', 'this', 'super', 'typeof', 'in', 'of', 'as', 'void', 'delete',
  'try', 'catch', 'finally', 'break', 'continue', 'enum', 'declare', 'readonly', 'public', 'private',
  'protected', 'static', 'yield', 'instanceof', 'do', 'with', 'debugger', 'implements', 'package',
]);

/** Extracts object/interface field names declared on a single patch line. */
function extractFieldName(rawLine: string): string | null {
  const line = rawLine.replace(/^\s+/, '');
  // interface/type members: `price?: number;` or `price: number;`
  const memberMatch = line.match(/^["']?([A-Za-z_$][\w$]*)["']?\??\s*:\s*(.+)$/);
  if (!memberMatch) return null;
  const name = memberMatch[1];
  if (!name || RESERVED_IDENTIFIERS.has(name.toLowerCase())) return null;
  const value = memberMatch[2].trim();
  // Skip control-flow `case x:` / ternary fragments / labels / URLs.
  if (/^(case\b|https?:|=>)/.test(value) || line.startsWith('case ')) return null;
  return name;
}

function detectBreakingApiChanges(files: RawPullRequestFile[], clients: string[]): BreakingApiReport | null {
  const removedAll = new Set<string>();
  const addedAll = new Set<string>();
  const perFile: Array<{ file: string; added: string[]; removed: string[] }> = [];

  for (const file of files) {
    if (classifyFile(file.filename, file.patch) === 'test') continue;
    const { added, removed } = splitPatchLines(file.patch);
    const addedFields: string[] = [];
    const removedFields: string[] = [];
    for (const line of removed) {
      const field = extractFieldName(line);
      if (field) {
        removedFields.push(field);
        removedAll.add(field);
      }
    }
    for (const line of added) {
      const field = extractFieldName(line);
      if (field) {
        addedFields.push(field);
        addedAll.add(field);
      }
    }
    if (removedFields.length > 0 && addedFields.length > 0) {
      perFile.push({ file: file.filename, added: addedFields, removed: removedFields });
    }
  }

  if (removedAll.size === 0) return null;

  const trulyRemoved = [...removedAll].filter((field) => !addedAll.has(field));
  if (trulyRemoved.length === 0) return null;

  const renames: Array<{ from: string; to: string }> = [];
  for (const from of trulyRemoved) {
    const lowerFrom = from.toLowerCase();
    if (lowerFrom.length < 3) continue;
    for (const to of addedAll) {
      const lowerTo = to.toLowerCase();
      if (lowerTo === lowerFrom || lowerTo.length <= lowerFrom.length) continue;
      if (lowerTo.includes(lowerFrom)) {
        renames.push({ from, to });
        break;
      }
    }
  }

  const contractContext = files.some(
    (file) =>
      classifyFile(file.filename, file.patch) === 'api' &&
      /interface\s+\w*Response|QuoteResponse|res\.json|openapi|paths:|schema/i.test(file.patch)
  );

  if (renames.length === 0 && !contractContext) return null;

  const primary = perFile.find((entry) => entry.removed.some((field) => trulyRemoved.includes(field)));
  const file = primary?.file ?? files.find((f) => classifyFile(f.filename, f.patch) === 'api')?.filename ?? files[0]?.filename ?? '';

  return {
    renames,
    removedFields: trulyRemoved,
    addedFields: [...addedAll].filter((field) => !trulyRemoved.includes(field)),
    file,
    affectedClients: clients,
  };
}

interface SchemaReport {
  statements: string[];
  destructive: boolean;
  rename: boolean;
  file: string;
}

function detectSchemaChanges(files: RawPullRequestFile[]): SchemaReport | null {
  const statements: string[] = [];
  let file = '';
  for (const changed of files) {
    if (classifyFile(changed.filename, changed.patch) !== 'database') continue;
    const { added } = splitPatchLines(changed.patch);
    // Only inspect added lines so removing a destructive SQL statement never triggers a false positive.
    for (const line of added) {
      if (/^\s*--/.test(line)) continue;
      const matches = line.match(
        /\b(DROP\s+COLUMN|DROP\s+TABLE|RENAME\s+COLUMN|ALTER\s+TABLE|ALTER\s+COLUMN|ADD\s+COLUMN|CREATE\s+TABLE|CREATE\s+INDEX|TRUNCATE\s+TABLE)\b/gi
      );
      if (matches) {
        statements.push(truncate(line, 160));
        if (!file) file = changed.filename;
      }
    }
  }
  if (statements.length === 0) return null;
  const joinedSql = statements.join('\n');
  return {
    statements,
    destructive: /\bDROP\s+(COLUMN|TABLE)\b|\bTRUNCATE\b/i.test(joinedSql),
    rename: /\bRENAME\s+COLUMN\b/i.test(joinedSql),
    file,
  };
}

const PRICING_EDGE_CASES: Array<{ key: string; label: string; pattern: RegExp }> = [
  { key: 'rounding', label: 'rounding boundaries', pattern: /round(?:ing)?|half[- ]?(?:even|up|away)|0\.005|\.005/i },
  { key: 'expired-coupon', label: 'expired coupons', pattern: /expired?\s+coupon|coupon[^.\n]{0,30}expir|expir[^.\n]{0,30}coupon/i },
  { key: 'currency-precision', label: 'currency precision', pattern: /currency\s+precision|zero[- ]decimal|three[- ]decimal|minor\s+units?|\bJPY\b|\bKWD\b/i },
  { key: 'concurrency', label: 'concurrency', pattern: /concurren|parallel/i },
  { key: 'error-500', label: '500 error handling', pattern: /\b500\b|pricing_unavailable|engine fail|timeout/i },
];

interface PricingReport {
  isPricing: boolean;
  testCorpus: string;
  missingEdgeCases: string[];
  coveredEdgeCases: string[];
  primaryFile: string;
}

function detectPricing(files: RawPullRequestFile[]): PricingReport {
  const testCorpus = files
    .filter((file) => classifyFile(file.filename, file.patch) === 'test')
    .map((file) => `${file.filename}\n${file.patch}`)
    .join('\n');

  const pricingFiles = files.filter((file) => {
    const category = classifyFile(file.filename, file.patch);
    if (category === 'test' || category === 'config') return false;
    if (category === 'pricing') return true;
    return /discount|rounding|coupon|currency|\btax\b|finalPrice|price/i.test(file.patch) &&
      /calculator|pricing|checkout|quote|cart|order|billing|invoice/i.test(file.filename);
  });

  const isPricing = pricingFiles.length > 0;
  const coveredEdgeCases: string[] = [];
  const missingEdgeCases: string[] = [];
  for (const edgeCase of PRICING_EDGE_CASES) {
    if (testCorpus && edgeCase.pattern.test(testCorpus)) coveredEdgeCases.push(edgeCase.key);
    else missingEdgeCases.push(edgeCase.key);
  }
  return {
    isPricing,
    testCorpus,
    coveredEdgeCases,
    missingEdgeCases,
    primaryFile: pricingFiles[0]?.filename ?? '',
  };
}

interface FeatureFlagReport {
  flagKey: string | null;
  defaultOff: boolean;
  defaultOffVerifiedInTests: boolean;
  touchesRemoteQuery: boolean;
  errorToastMentioned: boolean;
  consumerFile: string;
}

const EXTENSION_LIKE = /\.(ts|tsx|js|jsx|json|go|css|scss|svg|md|sql|yaml|yml|csv|png|html)$/i;
const NON_FLAG_PREFIX = /^(www|http|https|api|com|org|net|io)\b/i;

function detectFeatureFlag(
  files: RawPullRequestFile[],
  comments: ReviewCommentExcerpt[],
  pricing: PricingReport
): FeatureFlagReport {
  const nonTest = files.filter((f) => classifyFile(f.filename, f.patch) !== 'test');
  const flagFiles = nonTest.filter((file) => classifyFile(file.filename, file.patch) === 'feature-flag');
  const candidates: string[] = [];

  for (const file of flagFiles) {
    const { added } = splitPatchLines(file.patch);
    for (const line of added) {
      const quoted = line.match(/["'`]([a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+)["'`]/gi) ?? [];
      for (const raw of quoted) {
        const key = raw.slice(1, -1);
        if (EXTENSION_LIKE.test(key) || NON_FLAG_PREFIX.test(key)) continue;
        if (!candidates.includes(key)) candidates.push(key);
      }
      // Also match unquoted TS/JS object property flags, e.g. `enableDynamicCoupons: false`
      const propMatch = line.match(/\b((?:enable|disable|use|is|flag)[A-Z][A-Za-z0-9_]{2,})\s*[:=]\s*(?:true|false)\b/);
      if (propMatch && !candidates.includes(propMatch[1])) {
        candidates.push(propMatch[1]);
      }
    }
  }

  // Also catch inline flag keys referenced directly in consuming files.
  if (candidates.length === 0) {
    for (const file of nonTest) {
      for (const line of splitAddRemovedOnlyAdded(file.patch, /flag|toggle|openfeature|useFlag/i)) {
        const match = line.match(/["'`]([a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+)["'`]/i);
        if (match && !EXTENSION_LIKE.test(match[1]) && !NON_FLAG_PREFIX.test(match[1])) {
          if (!candidates.includes(match[1])) candidates.push(match[1]);
        }
      }
    }
  }

  const trimmedCandidates = candidates.filter((key) => !pricing.isPricing || !/test|mock/i.test(key));
  const flagKey = trimmedCandidates[0] ?? null;

  let defaultOff = false;
  if (flagKey) {
    const flagIdentRe = buildFlagIdentifierRegex(flagKey);
    const defaultFalseRe =
      /Expression\s*:\s*["']false["']|(?:default\w*|expression|enabled|value)\s*[:=]\s*false\b|useFlag\([^)]*,\s*false\b|:\s*false\b|=\s*false\b/i;
    for (const file of nonTest) {
      const { added } = splitPatchLines(file.patch);
      for (let i = 0; i < added.length; i += 1) {
        if (!flagIdentRe.test(added[i])) continue;
        const windowStart = Math.max(0, i - 2);
        const windowEnd = Math.min(added.length - 1, i + 2);
        for (let j = windowStart; j <= windowEnd; j += 1) {
          if (defaultFalseRe.test(added[j])) {
            defaultOff = true;
            break;
          }
        }
        if (defaultOff) break;
      }
      if (defaultOff) break;
    }
  }

  const defaultOffVerifiedInTests = Boolean(
    flagKey &&
      (/expect\([^)]*(?:default|DEFAULT|Flag|FLAG|pricingV2|isPricingV2Enabled)[^)]*\)\.toBe\(false\)/.test(
        pricing.testCorpus
      ) ||
        new RegExp(`assert\\.(?:strict)?[Ee]qual\\([^)]*${flagKey.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}[^)]*,\\s*false\\)`).test(
          pricing.testCorpus
        ))
  );

  const consumerFile = nonTest.find((file) => /use(?:Get)?\w*Query|onQueryStarted|fetch\(|api\//i.test(file.patch))?.filename ?? '';
  const commentCorpus = comments.map((comment) => comment.body).join('\n');
  const touchesRemoteQuery = Boolean(
    flagKey &&
      (consumerFile.length > 0 ||
        /useGet\w*Query|use\w*Query|onQueryStarted|fetch\(/i.test(nonTest.map((f) => f.patch).join('\n')))
  );
  const errorToastMentioned = /toast|onQueryStarted|error notification/i.test(
    `${commentCorpus}\n${nonTest.map((f) => f.patch).join('\n')}`
  );

  return {
    flagKey,
    defaultOff,
    defaultOffVerifiedInTests,
    touchesRemoteQuery,
    errorToastMentioned,
    consumerFile,
  };
}

function splitAddRemovedOnlyAdded(patch: string, filter: RegExp): string[] {
  const { added } = splitPatchLines(patch);
  return added.filter((line) => filter.test(line));
}

function buildFlagIdentifierRegex(flagKey: string): RegExp {
  const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = flagKey.split(/[._-]+/).filter(Boolean);
  const variants = new Set<string>([escapeRe(flagKey)]);
  if (parts.length >= 2) {
    const fullCamel = parts
      .map((part, idx) => (idx === 0 ? part.toLowerCase() : part[0].toUpperCase() + part.slice(1)))
      .join('');
    variants.add(escapeRe(fullCamel));
    const tail2 = parts.slice(-2);
    const tail2Camel = tail2[0].toLowerCase() + tail2[1][0].toUpperCase() + tail2[1].slice(1);
    if (tail2Camel.length >= 4) variants.add(escapeRe(tail2Camel));
    const last = parts[parts.length - 1];
    if (last.length >= 6) variants.add(escapeRe(last));
  }
  return new RegExp(`(?:${[...variants].join('|')})`, 'i');
}

// ---------------------------------------------------------------------------
// Conditional approval extraction
// ---------------------------------------------------------------------------

const CONDITIONAL_PATTERNS: RegExp[] = [
  /before rollout/i,
  /before rolling\b/i,
  /before enabling/i,
  /before expand(?:ing)?/i,
  /follow[- ]?up/i,
  /as long as/i,
  /\bprovided\b/i,
  /\b(?:1|one)\s+(?:of\s+my\s+|dev\s+|development\s+|single\s+)?stack\b/i,
  /\b(?:dev|development|staging)\s+stack\b/i,
  /stacks?\s+in\s+dev\b/i,
  /dev instances?/i,
  /behind a flag/i,
  /after migration/i,
  /staging first/i,
  /monitor for/i,
];

export function isConditionalText(body: string): boolean {
  return CONDITIONAL_PATTERNS.some((pattern) => pattern.test(body));
}

/** Prefers the author's own reply over quoted text when the comment quotes another reviewer. */
function quoteForCondition(body: string, max = 360): string {
  const unquoted = body
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join(' ')
    .trim();
  return truncate(unquoted || body, max);
}

function deriveReviewCondition(comment: ReviewCommentExcerpt, reportOwner: string): ReleaseCondition {
  const lower = comment.body.toLowerCase();
  const quote = quoteForCondition(comment.body);
  const baseId = `cond-review-${slug(comment.author)}-${stableHash(comment.url || comment.body)}`;

  if (/\b(?:1|one)\s+(?:of\s+my\s+|dev\s+)?stacks?\b|stacks?\s+in\s+dev|dev instances?|\bdev\b[^.\n]{0,30}\b(?:env|environment)/i.test(lower)) {
    return {
      id: baseId,
      title: 'Test on one development stack before expanding to other environments',
      detail:
        `${comment.author} agreed to keep this change on a single development stack for real E2E testing and to land the follow-up fix before rolling out to other dev instances or environments.`,
      owner: reportOwner,
      blocksStage: 'DEPLOY',
      scopeLimit: '1 development stack in dev',
      sourceAuthor: comment.author,
      sourceUrl: comment.url,
      sourceQuote: quote,
      origin: 'inferred-from-review',
      confirmed: false,
      satisfied: false,
    };
  }

  if (/toast|onquerystarted|notification|error surface|error message/i.test(lower)) {
    return {
      id: baseId,
      title: 'Restrict the 500 error toast to the sharing drawer',
      detail:
        'Reviewer observed that with the flag on, a forced 500 toasts on every dashboard open. Keep ordinary dashboard opens quiet and surface the failure only in the sharing drawer before rollout.',
      owner: reportOwner,
      blocksStage: 'EXPOSE',
      scopeLimit: 'Sharing drawer only',
      sourceAuthor: comment.author,
      sourceUrl: comment.url,
      sourceQuote: quote,
      origin: 'inferred-from-review',
      confirmed: false,
      satisfied: false,
    };
  }

  const firstSentence = comment.body.replace(/^[>\s]+/gm, '').split(/(?<=[.!?])\s+/)[0] ?? comment.body;
  return {
    id: baseId,
    title: truncate(firstSentence, 96),
    detail: `Conditional approval language extracted from ${comment.author}'s comment. Confirm the exact scope with the reviewer before relying on it.`,
    owner: reportOwner,
    blocksStage: 'EXPOSE',
    scopeLimit: 'Scoped rollout per reviewer',
    sourceAuthor: comment.author,
    sourceUrl: comment.url,
    sourceQuote: quote,
    origin: 'inferred-from-review',
    confirmed: false,
    satisfied: false,
  };
}

// ---------------------------------------------------------------------------
// Historical incident matching
// ---------------------------------------------------------------------------

const CURATED_RISK_TERMS = [
  'pricing', 'price', 'discount', 'rounding', 'currency', 'coupon', 'tax', 'checkout', 'quote', 'cart',
  'order', 'orders', 'android', 'ios', 'mobile', 'subscription', 'renewal', 'totals', 'migration',
  'column', 'backfill', 'schema', 'dashboard', 'public', 'badge', 'toast', '500', 'api', 'crash',
  'timeout', 'sharing', 'flag', 'refactor', 'contract', 'error', 'notification',
];

const STOPWORDS = new Set([
  'this', 'that', 'with', 'from', 'when', 'then', 'have', 'will', 'into', 'after', 'before', 'their',
  'there', 'which', 'would', 'could', 'should', 'about', 'only', 'also', 'more', 'than', 'them', 'they',
  'your', 'code', 'test', 'tests', 'file', 'files', 'added', 'update', 'updated', 'change', 'changes',
  'using', 'used', 'make', 'made', 'must', 'need', 'needs', 'over', 'under', 'each', 'some', 'does',
  'done', 'been', 'being', 'were', 'what', 'where', 'while', 'value', 'values', 'number', 'fields',
  'field', 'return', 'returns', 'true', 'false', 'http', 'https', 'github', 'com', 'pull',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((token) => token.length >= 4 && !STOPWORDS.has(token));
}

function curatedTermsIn(text: string): string[] {
  const lower = text.toLowerCase();
  return CURATED_RISK_TERMS.filter((term) => {
    if (term === 'api') return /\bapi\b/.test(lower);
    return lower.includes(term);
  });
}

function requiredRegressionCheck(summary: string): string {
  const text = summary.toLowerCase();
  if (/android|ios|mobile|crash|omitted/.test(text)) {
    return 'Run contract tests with Android v4.2 and iOS v5.1 payloads; verify the legacy price field is still returned.';
  }
  if (/dashboard|toast|500|badge|public/.test(text)) {
    return 'Force a 500 on the public badge API and confirm dashboard opens stay quiet while the sharing drawer still reports the error.';
  }
  if (/rounding|discount|price|total|pricing|renewal|coupon|currency/.test(text)) {
    return 'Replay historical pricing fixtures (including expired coupons and currency precision) and compare totals in integer minor units before serving traffic.';
  }
  if (/migration|column|backfill|schema|drop/.test(text)) {
    return 'Verify dual-write backfill reconciliation and the rollback snapshot before any column is removed.';
  }
  return `Add a regression test reproducing "${truncate(summary, 80)}" before expanding the rollout.`;
}

const INCIDENT_SIGNAL_RE =
  /\[?INC-\d+\]?|\b(outage|crash|regression|storm|mismatch|incident|postmortem|sev[0-3]|500|rollback|hotfix|broken)\b/i;

function isGhostDeployTask(issue: JiraIncidentInput): boolean {
  if (/^\s*\[GhostDeploy\]/i.test(issue.summary ?? '')) return true;
  if (/Created by GhostDeploy/i.test(issue.description ?? '')) return true;
  return false;
}

function hasIncidentSignal(issue: JiraIncidentInput): boolean {
  const issueType = (issue.issueType ?? '').toLowerCase();
  if (issueType === 'bug' || issueType === 'incident' || issueType.includes('incident')) return true;
  if ((issue.labels ?? []).some((label) => /incident|bug|outage|postmortem/i.test(label))) return true;
  return INCIDENT_SIGNAL_RE.test(`${issue.summary ?? ''} ${issue.description ?? ''}`);
}

function buildIncidents(
  prCorpus: string,
  jiraIssues: JiraIncidentInput[],
  prUrl: string
): HistoricalIncident[] {
  const prCurated = new Set(curatedTermsIn(prCorpus));
  const prTokens = new Set(tokenize(prCorpus));

  const scored: HistoricalIncident[] = [];
  for (const issue of jiraIssues) {
    if (!issue.summary && !issue.description) continue;
    if (isGhostDeployTask(issue)) continue;
    const issueText = [issue.summary, issue.description, (issue.labels ?? []).join(' ')].join(' ');
    const issueTokens = new Set(tokenize(issueText));
    const sharedCurated = curatedTermsIn(issueText).filter((term) => prCurated.has(term));
    const sharedTokens = [...issueTokens].filter((token) => prTokens.has(token));
    if (!hasIncidentSignal(issue) && sharedCurated.length < 3) continue;
    const rawScore = sharedCurated.length * 14 + sharedTokens.length * 5;
    if (sharedCurated.length === 0 && sharedTokens.length < 3) continue;
    if (rawScore < 25) continue;

    const score = Math.min(100, rawScore);
    scored.push({
      jiraKey: issue.key,
      summary: issue.summary,
      status: issue.status,
      priority: issue.priority,
      url: issue.url,
      matchedReason:
        `Shares ${sharedCurated.length} risk term(s): ${sharedCurated.slice(0, 5).join(', ') || 'general overlap'}` +
        (sharedTokens.length > 0 ? ` plus ${sharedTokens.length} code/topic token(s).` : '.'),
      overlapScore: score,
      requiredRegressionCheck: requiredRegressionCheck(issue.summary),
      source: 'jira-live',
    });
  }

  if (scored.length === 0) {
    return [
      {
        jiraKey: 'DEMO-INC-HINT',
        summary: 'No matching historical incidents in this Jira project yet',
        status: 'Hint',
        priority: 'Info',
        url: prUrl,
        matchedReason:
          'Click "Seed Demo Incidents" to create 3 realistic historical incidents (pricing rounding, Android contract break, dashboard 500 toast) in this project, then re-analyze.',
        overlapScore: 0,
        requiredRegressionCheck:
          'Seed demo incidents so historical failures can be matched to this PR and attached as mandatory regression checks.',
        source: 'demo-reference',
      },
    ];
  }

  return scored.sort((a, b) => b.overlapScore - a.overlapScore).slice(0, 5);
}

// ---------------------------------------------------------------------------
// Findings & release conditions derived from the diff
// ---------------------------------------------------------------------------

interface AnalysisContext {
  snapshot: PrSnapshot;
  pr: PrSnapshot['pr'];
  now: string;
  owner: string;
  changedFiles: ChangedFileSummary[];
  rawFiles: RawPullRequestFile[];
  pricing: PricingReport;
  schema: SchemaReport | null;
  breaking: BreakingApiReport | null;
  flag: FeatureFlagReport;
  reviewComments: ReviewCommentExcerpt[];
  commentsAll: ReviewCommentExcerpt[];
}

function edgeCaseLabels(keys: string[]): string {
  return keys
    .map((key) => PRICING_EDGE_CASES.find((edge) => edge.key === key)?.label ?? key)
    .join(', ');
}

// ---------------------------------------------------------------------------
// Review-quality detectors: stale approvals & rubber-stamp LGTMs
// ---------------------------------------------------------------------------

const RUBBER_STAMP_RE = /^(lgtm|looks good( to me)?|ship it|approved|👍|\+1)[!.\s]*$/i;

function isRubberStampBody(body: string): boolean {
  const trimmed = body.trim();
  return trimmed.length === 0 || trimmed.length < 20 || RUBBER_STAMP_RE.test(trimmed);
}

const DECISIVE_REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);

/**
 * Computes each reviewer's latest decisive review state (grouped case-insensitively by author,
 * ordered by timestamp with original array order as tie-breaker).
 */
function latestReviewerStates(reviews: ReviewCommentExcerpt[]): ReviewCommentExcerpt[] {
  const ordered = reviews
    .map((review, index) => ({ review, index }))
    .sort((a, b) => (a.review.createdAt || '').localeCompare(b.review.createdAt || '') || a.index - b.index);
  const byAuthor = new Map<string, ReviewCommentExcerpt>();
  for (const { review } of ordered) {
    const state = review.state.toUpperCase();
    if (!DECISIVE_REVIEW_STATES.has(state)) continue;
    const authorKey = review.author.trim().toLowerCase();
    if (!authorKey) continue;
    byAuthor.set(authorKey, review);
  }
  return [...byAuthor.values()];
}

function detectChangesRequested(ctx: AnalysisContext): ReviewCommentExcerpt[] {
  return latestReviewerStates(ctx.snapshot.reviews).filter(
    (review) => review.state.toUpperCase() === 'CHANGES_REQUESTED'
  );
}

interface StaleApproval {
  author: string;
  body: string;
  url: string;
  commitId: string;
}

function detectStaleApprovals(ctx: AnalysisContext): StaleApproval[] {
  const head = (ctx.pr.headSha ?? '').toLowerCase();
  if (!head) return [];
  const stale: StaleApproval[] = [];
  for (const review of latestReviewerStates(ctx.snapshot.reviews)) {
    if (review.state.toUpperCase() !== 'APPROVED') continue;
    const commitId = review.commitId;
    if (!commitId || commitId.toLowerCase() === head) continue;
    stale.push({ author: review.author, body: review.body, url: review.url, commitId });
  }
  return stale;
}

interface RubberStampReport {
  approvals: ReviewCommentExcerpt[];
  highRiskReasons: string[];
  changedPaths: string[];
  severity: 'high' | 'medium';
}

function detectRubberStamp(ctx: AnalysisContext): RubberStampReport | null {
  const approvals = ctx.commentsAll.filter((comment) => comment.state.toUpperCase() === 'APPROVED');
  if (approvals.length === 0) return null;

  const highRiskReasons: string[] = [];
  const diffSize = ctx.pr.additions + ctx.pr.deletions;
  if (diffSize >= 250) highRiskReasons.push(`large diff (${ctx.pr.additions} additions / ${ctx.pr.deletions} deletions)`);
  if (ctx.breaking) highRiskReasons.push('breaking API contract change');
  if (ctx.schema) highRiskReasons.push('database migration');
  if (ctx.pricing.isPricing) highRiskReasons.push('pricing calculation change');
  if (highRiskReasons.length === 0) return null;

  // Every approval must be empty or purely rubber-stamp...
  if (!approvals.every((approval) => isRubberStampBody(approval.body))) return null;
  // ...and there must be no substantive review comment elsewhere on the PR.
  const hasSubstantiveComment = ctx.commentsAll.some((comment) => {
    const trimmed = comment.body.trim();
    return trimmed.length >= 20 && !RUBBER_STAMP_RE.test(trimmed);
  });
  if (hasSubstantiveComment) return null;

  const changedPaths = [
    ...new Set(
      ctx.rawFiles
        .filter((file) => !isTestFile(file.filename))
        .map((file) => file.filename)
    ),
  ].slice(0, 12);
  const severity: RubberStampReport['severity'] =
    ctx.breaking || ctx.schema || ctx.pricing.isPricing ? 'high' : 'medium';

  return { approvals, highRiskReasons, changedPaths, severity };
}

function isTestFile(filename: string): boolean {
  const path = filename.toLowerCase();
  return (
    /(^|\/)(__tests__|tests?|spec|specs)\//.test(path) ||
    /\.(test|spec)\.[a-z0-9]+$/.test(path) ||
    /(^|\/)test_[^/]+$/.test(path)
  );
}

function buildFindings(ctx: AnalysisContext): Finding[] {
  const findings: Finding[] = [];
  const { breaking, schema, pricing, flag, owner, pr } = ctx;
  const affectedClients = breaking?.affectedClients ?? [];

  if (breaking) {
    const renameText = breaking.renames.length
      ? breaking.renames.map((rename) => `\`${rename.from}\` → \`${rename.to}\``).join(', ')
      : `removed field(s) ${breaking.removedFields.map((f) => `\`${f}\``).join(', ')}`;
    findings.push({
      id: 'finding-api-contract-breaking',
      category: 'api-contract',
      severity: 'high',
      title: `Breaking API contract: ${renameText}`,
      description:
        `The diff removes ${breaking.removedFields.map((f) => `\`${f}\``).join(', ')} from the response contract and introduces ` +
        `${breaking.addedFields.map((f) => `\`${f}\``).join(', ')} without a compatibility window.` +
        (affectedClients.length > 0
          ? ` Affected consumers: ${affectedClients.join(', ')}.`
          : ' Downstream API consumers pinned to the removed field(s) may fail at runtime.'),
      whyItMatters:
        'Clients pinned to the old contract (field missing / undefined) fail at runtime the moment this artifact is deployed, even if the behaviour is behind a flag.',
      evidence: truncate(
        `Removed: ${breaking.removedFields.join(', ')} · Added: ${breaking.addedFields.join(', ')} · File: ${breaking.file}`,
        240
      ),
      file: breaking.file,
      blocksStage: 'MERGE',
      owner: owner === 'service owner' ? 'API owner' : owner,
      recommendation:
        'Keep `price`/`tax` and add `finalPrice`/`taxAmount` alongside them (or version the endpoint), then migrate clients before removing legacy fields.',
      confidence: 'high',
    });
  }

  if (schema) {
    const destructive = schema.destructive;
    findings.push({
      id: 'finding-schema-migration',
      category: 'schema-migration',
      severity: destructive ? 'critical' : schema.rename ? 'high' : 'medium',
      title: destructive
        ? 'Destructive schema migration renames and drops pricing columns'
        : schema.rename
          ? 'Schema migration renames columns used by live readers'
          : 'Database schema migration needs coordinated rollout',
      description:
        `Migration contains: ${schema.statements.slice(0, 4).join(' · ')}. ` +
        (destructive
          ? 'Dropping columns destroys the legacy representation, so reverting the application cannot restore the data.'
          : 'Renaming or altering columns breaks old binaries during mixed-version operation.'),
      whyItMatters:
        'A traffic flag cannot isolate a shared table change. Old app versions, dashboards and workers still read the old columns and will error or silently return wrong totals.',
      evidence: truncate(schema.statements.join(' | '), 240),
      file: schema.file,
      blocksStage: 'MERGE',
      owner: 'data platform (with DB reviewer)',
      recommendation:
        'Expand first: add nullable replacement columns, dual-write both representations, backfill in checkpointed batches, and drop legacy columns only in a later release with a restore plan.',
      confidence: 'high',
    });
  }

  if (pricing.isPricing && pricing.missingEdgeCases.length > 0) {
    findings.push({
      id: 'finding-pricing-test-gap',
      category: 'test-gap',
      severity: pricing.missingEdgeCases.length >= 2 ? 'high' : 'medium',
      title: 'Pricing change lacks regression coverage for edge cases',
      description:
        `The pricing calculation changed but the test diff does not cover: ${edgeCaseLabels(pricing.missingEdgeCases)}. ` +
        `Covered: ${pricing.coveredEdgeCases.length > 0 ? edgeCaseLabels(pricing.coveredEdgeCases) : 'basic discount/tax happy paths only'}.`,
      whyItMatters:
        'Rounding, expiry and currency precision bugs are silent and only surface on real carts. A green CI run on happy-path tests does not show that totals are correct.',
      evidence: truncate(
        `Pricing files: ${pricing.primaryFile || 'calculator'} · Missing: ${pricing.missingEdgeCases.join(', ')}`,
        240
      ),
      file: pricing.primaryFile || undefined,
      blocksStage: 'MERGE',
      owner: owner === 'service owner' ? 'pricing owner' : owner,
      recommendation:
        'Add tests for rounding boundaries, expired coupons, zero/three-decimal currency precision, concurrent carts and the 500 pricing-engine failure path before merging.',
      confidence: 'high',
    });
  }

  if (flag.flagKey) {
    if (!flag.defaultOff) {
      findings.push({
        id: 'finding-feature-flag-default-on',
        category: 'feature-flag',
        severity: 'high',
        title: `Feature flag ${flag.flagKey} does not default off`,
        description: 'The flag registry change does not show an explicit `false` default for existing and new tenants.',
        whyItMatters: 'Merging would immediately change production behaviour before any rollout gate is confirmed.',
        evidence: `Flag key: ${flag.flagKey} · no default-off expression in the diff`,
        file: ctx.rawFiles.find((f) => f.patch.includes(flag.flagKey!))?.filename,
        blocksStage: 'MERGE',
        owner,
        recommendation: `Set ${flag.flagKey} default to false and verify no extra request fires while disabled.`,
        confidence: 'high',
      });
    } else if (flag.touchesRemoteQuery && !flag.defaultOffVerifiedInTests) {
      findings.push({
        id: 'finding-feature-flag-off-unverified',
        category: 'feature-flag',
        severity: 'low',
        title: `Feature flag ${flag.flagKey} defaults off in code, but no test asserts the off-path`,
        description:
          'The generated flag expression is `false`, yet the changed tests do not assert the default value or that the disabled path issues no extra request.',
        whyItMatters: 'A default-off guarantee that only exists in generated code can regress silently.',
        evidence: `Flag key: ${flag.flagKey} · default expression: false · off-path assertion: absent`,
        file: ctx.rawFiles.find((f) => f.patch.includes(flag.flagKey!))?.filename,
        blocksStage: 'MERGE',
        owner,
        recommendation: 'Add a test asserting the flag default is false and the legacy path behaves identically while disabled.',
        confidence: 'inferred',
      });
    } else {
      findings.push({
        id: 'finding-feature-flag-off-verified',
        category: 'feature-flag',
        severity: 'low',
        title: `Feature flag ${flag.flagKey} defaults off and the off-path is test-verified`,
        description:
          'The flag is registered with a `false` default and regression tests assert the disabled state and legacy field values.',
        whyItMatters:
          'A default-off, kill-switchable flag makes rollout exposure reversible without redeploying the artifact.',
        evidence: `Flag key: ${flag.flagKey} · default: false · test assertion: present`,
        file: ctx.rawFiles.find((f) => f.patch.includes(flag.flagKey!))?.filename,
        blocksStage: 'MERGE',
        owner,
        recommendation: 'Keep the flag default off through merging, then expand cohorts only after release conditions are evidenced.',
        confidence: 'high',
      });
    }
  } else if (pricing.isPricing && (breaking || schema)) {
    findings.push({
      id: 'finding-feature-flag-missing',
      category: 'feature-flag',
      severity: 'medium',
      title: 'No feature flag or kill switch guards this pricing change',
      description:
        'The refactor ships unconditionally: there is no default-off flag to separate deploying the artifact from exposing the new calculation.',
      whyItMatters:
        'Without a kill switch the only recovery is a full revert or redeploy, which cannot protect in-flight carts or mixed-version schema.',
      evidence: `Changed files: ${ctx.changedFiles.filter((f) => f.category !== 'test').map((f) => f.filename).slice(0, 3).join(', ')}`,
      blocksStage: 'DEPLOY',
      owner,
      recommendation: 'Introduce a default-off flag (e.g. checkout.pricing.v2) or pair with shadow + expand/contract rollout stages.',
      confidence: 'medium',
    });
  }

  if (flag.flagKey && flag.touchesRemoteQuery) {
    const forcedErrorEvidence = flag.errorToastMentioned;
    findings.push({
      id: 'finding-failure-mode-toast',
      category: 'failure-mode',
      severity: forcedErrorEvidence ? 'high' : 'medium',
      title: forcedErrorEvidence
        ? 'Forced 500 surfaces an error toast on every dashboard open while the flag is on'
        : `New remote lookup behind ${flag.flagKey} has no 500/timeout regression test`,
      description: forcedErrorEvidence
        ? 'With the flag on, any non-404 from the badge GET triggers the shared `onQueryStarted` toast on every ordinary dashboard open. Reviewer verified this locally with a forced 500; the changed tests mock the query and never exercise a 500/timeout response.'
        : 'The flag causes an extra remote request, but the changed tests do not exercise a 500 or timeout response from the new endpoint.',
      whyItMatters:
        'Non-404 failures turn a background badge check into user-visible noise on every dashboard open, and the default-off flag only hides it until exposure.',
      evidence: truncate(
        `Consumer: ${flag.consumerFile || 'dashboard toolbar'} · handler: onQueryStarted / shared toast · 500 test: absent`,
        240
      ),
      file: flag.consumerFile || undefined,
      blocksStage: 'DEPLOY',
      owner,
      recommendation:
        'Move the error toast out of `onQueryStarted` into `ShareExternallyRenderer` (sharing drawer only) and add a regression test that forces a 500 and asserts ordinary dashboard opens stay quiet.',
      confidence: forcedErrorEvidence ? 'high' : 'inferred',
    });
  }

  // Flaky CI retries: a check failed/timed out/cancelled once and passed on a retry.
  const flakyChecks = ctx.pr.flakyChecks ?? [];
  if (flakyChecks.length > 0) {
    const skipped = ctx.pr.skippedChecksCount ?? 0;
    findings.push({
      id: 'finding-flaky-ci',
      category: 'test-gap',
      severity: 'medium',
      title: `Flaky CI retry detected: ${flakyChecks.join(', ')}`,
      description:
        `Check(s) ${flakyChecks.join(', ')} failed, timed out or were cancelled on an earlier run and passed on a retry. ` +
        'A retried green check can hide a real regression in the current diff.' +
        (skipped > 0 ? ` ${skipped} check run(s) were also skipped.` : ''),
      whyItMatters:
        'Retrying until green masks nondeterministic failures; the same race, timeout or flake can surface as a production incident after deploy.',
      evidence: truncate(
        `Retried checks: ${flakyChecks.join(', ')} · Skipped check runs: ${skipped} · Head: ${ctx.pr.headSha.slice(0, 7)}`,
        240
      ),
      blocksStage: 'DEPLOY',
      owner,
      recommendation:
        `Inspect the failing attempt log for ${flakyChecks.join(', ')}, reproduce it against the current head, and fix or add a deterministic regression test before deploying.`,
      confidence: 'high',
    });
  }

  // Changes requested: any reviewer's latest decisive review state is CHANGES_REQUESTED.
  const changesRequested = detectChangesRequested(ctx);
  if (changesRequested.length > 0) {
    const authors = changesRequested.map((review) => `@${review.author}`);
    const primary = changesRequested[0];
    findings.push({
      id: 'finding-changes-requested',
      category: 'failure-mode',
      severity: 'high',
      title: `Changes requested by ${authors.join(', ')}`,
      description:
        `${authors.join(', ')} submitted a CHANGES_REQUESTED review and has not subsequently approved or dismissed it. ` +
        'Merge is blocked until the requested changes are addressed and re-approved.',
      whyItMatters:
        'Merging while a reviewer has an unresolved CHANGES_REQUESTED review bypasses required review sign-off.',
      evidence: truncate(
        `Reviewer(s): ${authors.join(', ')}${primary.body ? ` · "${truncate(primary.body, 120)}"` : ''}${primary.url ? ` · ${primary.url}` : ''}`,
        240
      ),
      blocksStage: 'MERGE',
      owner,
      recommendation: `Address the requested changes from ${authors.join(', ')} and obtain an updated approval before merging.`,
      confidence: 'high',
    });
  }

  // Stale approval: an APPROVED review was submitted against an older commit SHA.
  const staleApprovals = detectStaleApprovals(ctx);
  if (staleApprovals.length > 0) {
    const stale = staleApprovals[0];
    const commit7 = stale.commitId.slice(0, 7);
    const head7 = ctx.pr.headSha.slice(0, 7);
    findings.push({
      id: 'finding-stale-approval',
      category: 'failure-mode',
      severity: 'high',
      title: `Stale approval: @${stale.author} approved an older commit (${commit7}) before head (${head7})`,
      description:
        `@${stale.author} approved commit ${commit7}, but the pull request head is now ${head7}. ` +
        'New commits or a force-push landed after the approval, so the approval does not cover the code that would merge.',
      whyItMatters:
        'Merging on a stale approval can ship unreviewed changes that were pushed after the reviewer last looked at the diff.',
      evidence: truncate(
        `Approved commit: ${stale.commitId} · Head commit: ${ctx.pr.headSha}${stale.url ? ` · Review: ${stale.url}` : ''}`,
        240
      ),
      blocksStage: 'MERGE',
      owner,
      recommendation: `Ask @${stale.author} (or another required reviewer) to re-review and approve the current head commit ${head7}.`,
      confidence: 'high',
    });
  }

  // Rubber-stamp LGTM on a high-risk, large diff with zero substantive review.
  const rubberStamp = detectRubberStamp(ctx);
  if (rubberStamp) {
    const approvers = [...new Set(rubberStamp.approvals.map((approval) => `@${approval.author}`))];
    const approvalSummary = rubberStamp.approvals
      .map((approval) => `@${approval.author}: "${truncate(approval.body, 40) || '(empty)'}"`)
      .join('; ');
    findings.push({
      id: 'finding-rubber-stamp-lgtm',
      category: 'failure-mode',
      severity: rubberStamp.severity,
      title: 'Rubber-stamp LGTM detected on high-risk diff',
      description:
        `The PR is high-risk (${rubberStamp.highRiskReasons.join(', ')}) and was approved only with empty or rubber-stamp ` +
        `LGTM response(s): ${approvalSummary}. No substantive review comment addresses the changed paths.`,
      whyItMatters:
        'A one-line LGTM on a large or breaking diff means no reviewer actually walked the risky paths, leaving API, schema or pricing regressions unexamined.',
      evidence: truncate(
        `High-risk reasons: ${rubberStamp.highRiskReasons.join(', ')} · Approvals: ${approvalSummary} · Paths: ${rubberStamp.changedPaths.slice(0, 5).join(', ')}`,
        240
      ),
      blocksStage: 'MERGE',
      owner,
      recommendation:
        `Run a targeted walkthrough of the changed paths (${rubberStamp.changedPaths.slice(0, 6).join(', ') || 'changed files'}) with ${approvers.join(', ')} and require at least one substantive review comment on the high-risk logic before merge.`,
      confidence: 'high',
    });
  }

  return findings;
}

function buildConditions(
  ctx: AnalysisContext,
  findings: Finding[],
  incidents: HistoricalIncident[]
): ReleaseCondition[] {
  const { breaking, schema, pricing, flag, owner } = ctx;
  const linkedJiraKey = incidents.find((incident) => incident.source === 'jira-live')?.jiraKey;
  const conditions: ReleaseCondition[] = [];
  const seenTitles = new Set<string>();

  const push = (condition: ReleaseCondition): void => {
    const key = condition.title.toLowerCase();
    if (seenTitles.has(key)) return;
    seenTitles.add(key);
    conditions.push(condition);
  };

  const findingIds = new Set(findings.map((finding) => finding.id));
  const existingFindingIds = (...ids: string[]): string[] | undefined => {
    const matched = ids.filter((id) => findingIds.has(id));
    return matched.length > 0 ? matched : undefined;
  };

  // 1. Conditional approvals extracted from reviews and issue comments.
  for (const comment of ctx.commentsAll) {
    if (!comment.flaggedAsConditional) continue;
    // Avoid duplicating the diff-derived migration/rollback conditions when the
    // review comment is only restating the client migration concern.
    if (
      breaking &&
      /android|ios|client|migrat/i.test(comment.body) &&
      !/toast|stack|dev\b|flag/i.test(comment.body)
    ) {
      continue;
    }
    const condition = deriveReviewCondition(comment, owner);
    const mitigatesFindingIds =
      condition.blocksStage === 'DEPLOY'
        ? existingFindingIds('finding-failure-mode-toast')
        : undefined;
    push({
      ...condition,
      ...(mitigatesFindingIds ? { mitigatesFindingIds } : {}),
      ...(linkedJiraKey ? { linkedJiraKey } : {}),
    });
  }

  // 1b. Stale approvals: the approval was for an older commit than the current head.
  const staleApprovals = detectStaleApprovals(ctx);
  if (staleApprovals.length > 0) {
    const stale = staleApprovals[0];
    const commit7 = stale.commitId.slice(0, 7);
    const head7 = ctx.pr.headSha.slice(0, 7);
    push({
      id: 'cond-stale-approval',
      title: `Re-approve current head ${head7} after @${stale.author}'s stale approval on commit ${commit7}`,
      detail:
        `@${stale.author} approved commit ${commit7}, but the PR head is now ${head7}. ` +
        'Obtain a fresh approval from a required reviewer on the current head SHA (or revert the post-approval commits) before merging.',
      owner,
      blocksStage: 'MERGE',
      scopeLimit: `Current head commit ${head7}`,
      sourceAuthor: stale.author,
      sourceUrl: stale.url || undefined,
      sourceQuote: stale.body || `Approved commit ${stale.commitId} before new commits landed on head ${ctx.pr.headSha}.`,
      origin: 'inferred-from-review',
      confirmed: false,
      satisfied: false,
      mitigatesFindingIds: existingFindingIds('finding-stale-approval'),
      linkedJiraKey,
    });
  }

  // 2. Conditions derived from the diff itself.
  if (flag.flagKey && !(flag.defaultOff && flag.defaultOffVerifiedInTests)) {
    push({
      id: `cond-diff-flag-default-${stableHash(flag.flagKey)}`,
      title: `Verify ${flag.flagKey} defaults off and no extra request fires when disabled`,
      detail:
        `Before exposing ${flag.flagKey}, confirm it evaluates to false for existing and new tenants, the legacy path behaves identically, and disabling it stops the extra lookup request.`,
      owner,
      blocksStage: 'EXPOSE',
      scopeLimit: 'All existing and new tenants',
      origin: 'inferred-from-diff',
      confirmed: false,
      satisfied: false,
      mitigatesFindingIds: existingFindingIds('finding-feature-flag-default-on', 'finding-feature-flag-off-unverified'),
      linkedJiraKey,
    });
  }

  if (flag.flagKey && flag.touchesRemoteQuery) {
    push({
      id: 'cond-diff-500-regression-test',
      title: 'Keep ordinary dashboard opens quiet on a forced 500 and add a regression test',
      detail:
        'Force a 500 locally with the flag on: opening a dashboard must not toast, while the sharing drawer still surfaces the failure. Add a regression test that fails against the current onQueryStarted toast.',
      owner,
      blocksStage: 'EXPOSE',
      scopeLimit: 'Sharing drawer only',
      origin: 'inferred-from-diff',
      confirmed: false,
      satisfied: false,
      linkedJiraKey,
    });
  }

  // Zombie feature-flag cleanup: every new flag carries a post-rollout sunset obligation.
  if (flag.flagKey) {
    push({
      id: `cond-flag-cleanup-${fullSlug(flag.flagKey)}`,
      title: `Schedule cleanup & removal of feature flag ${flag.flagKey} after 100% rollout`,
      detail:
        `After ${flag.flagKey} has been at 100% rollout for a normal usage cycle, delete the flag, the legacy code path and stale flag configuration so it does not become a zombie flag. ` +
        'Use the 1-click Create Jira Task action to schedule flag sunset within 14 days of 100% rollout.',
      owner,
      blocksStage: 'EXPOSE',
      scopeLimit: `Post-rollout cleanup: ${flag.flagKey}`,
      origin: 'inferred-from-diff',
      confirmed: false,
      satisfied: false,
      postRollout: true,
      linkedJiraKey,
    });
  }

  if (breaking) {
    const clients = breaking.affectedClients.length > 0 ? breaking.affectedClients.join(', ') : 'downstream API clients';
    push({
      id: 'cond-diff-migrate-clients',
      title: `Migrate ${clients} to the new field names before cutover`,
      detail:
        `The removed field(s) ${breaking.removedFields.map((f) => `\`${f}\``).join(', ')} must keep working until every deployed client reads the replacement field(s). Ship a compatibility layer or version the contract first.`,
      owner: 'mobile & partner clients',
      blocksStage: 'DEPLOY',
      scopeLimit: `${clients} at deployed versions`,
      origin: 'inferred-from-diff',
      confirmed: false,
      satisfied: false,
      mitigatesFindingIds: existingFindingIds('finding-api-contract-breaking', 'finding-feature-flag-missing'),
      linkedJiraKey,
    });
    push({
      id: 'cond-diff-hold-exposure',
      title: 'Hold exposure until legacy quote fields are restored and all clients are migrated',
      detail:
        `Exposure remains blocked while ${clients} can receive payloads without the removed field(s). Restore the additive contract and verify client compatibility before enabling the new pricing path for any tenant.`,
      owner: 'mobile & partner clients',
      blocksStage: 'EXPOSE',
      scopeLimit: 'All checkout tenants',
      origin: 'inferred-from-diff',
      confirmed: false,
      satisfied: false,
      mitigatesFindingIds: existingFindingIds('finding-api-contract-breaking'),
      linkedJiraKey,
    });
  }

  if (schema) {
    push({
      id: 'cond-diff-dual-write-backfill',
      title: schema.destructive
        ? 'Archive legacy price data, complete dual-write backfill and reconcile row counts before cutover'
        : 'Complete dual-write backfill and reconcile row counts before read cutover',
      detail:
        `Rehearse ${schema.file} on production-sized data, dual-write both representations, backfill in checkpointed retry-safe batches, and reconcile counts/values per tenant. ` +
        (schema.destructive
          ? 'Dropping the legacy column requires an approved restore or forward-repair plan because an app revert cannot restore the data.'
          : 'Keep old reads authoritative until every old writer has drained.'),
      owner: 'data platform (with DB reviewer)',
      blocksStage: 'DEPLOY',
      scopeLimit: 'orders / order_items tables',
      origin: 'inferred-from-diff',
      confirmed: false,
      satisfied: false,
      mitigatesFindingIds: existingFindingIds('finding-schema-migration', 'finding-feature-flag-missing'),
      linkedJiraKey,
    });
  }

  if (pricing.isPricing && pricing.missingEdgeCases.length > 0) {
    push({
      id: 'cond-diff-pricing-regression-tests',
      title: 'Add pricing regression tests for rounding, expired coupons, currency precision, concurrency and 500 handling',
      detail: `Missing coverage: ${edgeCaseLabels(pricing.missingEdgeCases)}. Tests must fail against the old broken calculation and pass against the fix.`,
      owner: owner === 'service owner' ? 'pricing owner' : owner,
      blocksStage: 'MERGE',
      scopeLimit: 'Pricing calculator and quote API',
      origin: 'inferred-from-diff',
      confirmed: false,
      satisfied: false,
      mitigatesFindingIds: existingFindingIds('finding-pricing-test-gap'),
      linkedJiraKey,
    });
  }

  // If a finding blocks MERGE without any matching condition, surface it as an explicit condition too.
  const hasMergeCondition = conditions.some((condition) => condition.blocksStage === 'MERGE');
  if (!hasMergeCondition) {
    const mergeFinding = findings.find(
      (finding) => finding.blocksStage === 'MERGE' && (finding.severity === 'high' || finding.severity === 'critical')
    );
    if (mergeFinding) {
      push({
        id: `cond-diff-${mergeFinding.id}`,
        title: mergeFinding.recommendation,
        detail: mergeFinding.whyItMatters,
        owner: mergeFinding.owner,
        blocksStage: 'MERGE',
        scopeLimit: mergeFinding.file ?? 'Changed modules',
        origin: 'inferred-from-diff',
        confirmed: false,
        satisfied: false,
        mitigatesFindingIds: [mergeFinding.id],
        linkedJiraKey,
      });
    }
  }

  return conditions;
}

// ---------------------------------------------------------------------------
// Blast radius graph
// ---------------------------------------------------------------------------

function riskFromFindings(findings: Finding[], file?: string): BlastNode['risk'] {
  const relevant = file ? findings.filter((finding) => !finding.file || finding.file === file) : findings;
  const match = [...relevant]
    .filter((finding) => finding.category !== 'feature-flag' || finding.severity !== 'low')
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity))[0];
  return match ? match.severity : 'low';
}

function severityRank(severity: Severity): number {
  return severity === 'critical' ? 4 : severity === 'high' ? 3 : severity === 'medium' ? 2 : 1;
}

function portableId(id: string): string {
  const sanitized = id.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized || 'node';
}

/** Builds a portable, committable `.ghostdeploy.json` from any blast-radius graph. */
function buildPortableManifestJson(params: {
  repo: string;
  autoGenerated: boolean;
  discoveredFrom: string[];
  nodes: BlastNode[];
  edges: BlastEdge[];
}): string {
  const { repo, autoGenerated, discoveredFrom, nodes, edges } = params;
  const idMap = new Map<string, string>();
  const used = new Set<string>();
  for (const node of nodes) {
    let candidate = portableId(node.id);
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${portableId(node.id)}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    idMap.set(node.id, candidate);
  }
  const mapId = (id: string): string => idMap.get(id) ?? portableId(id);

  const serviceNodes = nodes.filter((node) => node.kind === 'changed' || node.kind === 'service' || node.kind === 'database');
  const serviceIds = new Set(serviceNodes.map((node) => node.id));
  const owners: Record<string, string> = {};
  for (const node of nodes) owners[mapId(node.id)] = node.owner;

  const consumersMap = new Map<
    string,
    {
      id: string;
      label: string;
      kind: 'service' | 'client' | 'worker';
      owner: string;
      dependsOn: string[];
      evidence: string[];
    }
  >();
  const addConsumer = (node: BlastNode, dependsOnId: string, evidence: string): void => {
    const id = mapId(node.id);
    const existing = consumersMap.get(id) ?? {
      id,
      label: node.label,
      kind: node.kind === 'client' ? 'client' : node.kind === 'worker' ? 'worker' : 'service',
      owner: node.owner,
      dependsOn: [],
      evidence: [],
    };
    const dep = mapId(dependsOnId);
    if (dep !== id && !existing.dependsOn.includes(dep)) existing.dependsOn.push(dep);
    if (existing.evidence.length < 3 && !existing.evidence.includes(evidence)) existing.evidence.push(evidence);
    consumersMap.set(id, existing);
  };

  for (const edge of edges) {
    const target = nodes.find((node) => node.id === edge.to);
    if (!target || serviceIds.has(edge.to)) continue;
    addConsumer(target, edge.from, `${edge.label} (${edge.source})`);
  }
  for (const node of nodes) {
    if (node.kind !== 'client' && node.kind !== 'worker') continue;
    if (consumersMap.has(mapId(node.id))) continue;
    const incoming = edges.filter((edge) => edge.to === node.id);
    for (const edge of incoming) addConsumer(node, edge.from, `${edge.label} (${edge.source})`);
    if (incoming.length === 0) addConsumer(node, serviceNodes[0]?.id ?? node.id, node.reason);
  }

  const services = serviceNodes.map((node) => ({
    id: mapId(node.id),
    label: node.label,
    owner: node.owner,
    paths: node.affectedFiles ?? [],
    consumers: [...new Set(edges.filter((edge) => edge.from === node.id).map((edge) => mapId(edge.to)))],
  }));

  return JSON.stringify(
    {
      repo,
      autoGenerated,
      discoveredFrom,
      services,
      owners,
      consumers: [...consumersMap.values()],
    },
    null,
    2
  );
}

function manifestPatternMatchesFile(pattern: string, filename: string): boolean {
  const cleanFile = filename.replace(/^\/+/, '').replace(/\\/g, '/').toLowerCase();
  const cleanPattern = pattern.replace(/^\/+/, '').replace(/\\/g, '/').trim().toLowerCase();
  if (!cleanPattern) return false;
  if (cleanFile === cleanPattern) return true;
  if (/[*?]/.test(cleanPattern)) {
    const escaped = cleanPattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '(?:.*/)?')
      .replace(/\*\*/g, '.*')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]');
    return new RegExp(`^${escaped}$`).test(cleanFile);
  }
  const prefix = cleanPattern.endsWith('/') ? cleanPattern : `${cleanPattern}/`;
  return cleanFile.startsWith(prefix);
}

function matchManifestNodeFiles(node: BlastNode, filenames: string[]): string[] {
  const matched: string[] = [];
  const patterns = node.affectedFiles ?? [];
  const bareId = node.id.toLowerCase().replace(/^(svc|mod|db|client|worker):/, '');
  for (const filename of filenames) {
    const cleanFile = filename.replace(/^\/+/, '').replace(/\\/g, '/').toLowerCase();
    const matchedByPattern = patterns.some((pattern) => manifestPatternMatchesFile(pattern, filename));
    const segments = cleanFile.split('/');
    const matchedById = bareId.length >= 3 && segments.some((seg) => seg === bareId || seg.startsWith(`${bareId}.`));
    if (matchedByPattern || matchedById) {
      matched.push(filename);
    }
  }
  return matched;
}

function buildBlastRadius(ctx: AnalysisContext, findings: Finding[]): BlastRadiusGraph {
  const manifest = ctx.snapshot.serviceGraph;
  const shortSha = ctx.pr.headSha.slice(0, 7) || 'unknown';
  const repoSlug = `${ctx.pr.owner}/${ctx.pr.repo}`;
  if (manifest && Array.isArray(manifest.nodes) && manifest.nodes.length > 0) {
    const graphSource: BlastRadiusGraph['graphSource'] = manifest.autoDiscovered ? 'auto-discovered' : 'repo-manifest';
    const manifestProvenance =
      manifest.provenance ??
      (graphSource === 'repo-manifest'
        ? `Committed .ghostdeploy.json at ${shortSha}`
        : `Auto-synthesized from repository metadata at ${shortSha}`);

    let nodes: BlastNode[];
    let edges: BlastEdge[];

    if (graphSource === 'auto-discovered') {
      nodes = manifest.nodes.map((node) => ({ ...node }));
      edges = (manifest.edges ?? []).map((edge) => ({ ...edge }));
    } else {
      // Traverse committed repo-manifest starting ONLY from nodes touched by changed files.
      const changedFilenames = ctx.rawFiles.map((file) => file.filename);
      const manifestNodesById = new Map<string, BlastNode>();
      for (const node of manifest.nodes) manifestNodesById.set(node.id, node);

      const seedMatchedFiles = new Map<string, string[]>();
      for (const node of manifest.nodes) {
        const matched = matchManifestNodeFiles(node, changedFilenames);
        if (matched.length > 0) seedMatchedFiles.set(node.id, matched);
      }

      if (seedMatchedFiles.size === 0) {
        const changedNode: BlastNode = {
          id: 'mod:unmapped-files',
          label: changedFilenames.length === 1 ? changedFilenames[0] : 'Changed Repository Files',
          kind: 'changed',
          owner: ctx.owner,
          risk: 'low',
          tier: 0,
          reason:
            changedFilenames.length > 0
              ? `No service in .ghostdeploy.json matched ${changedFilenames.slice(0, 3).join(', ')}`
              : 'No changed files matched any service in .ghostdeploy.json',
          affectedFiles: changedFilenames,
        };
        const generatedManifestJson =
          manifest.generatedManifestJson ??
          buildPortableManifestJson({
            repo: repoSlug,
            autoGenerated: false,
            discoveredFrom: ['.ghostdeploy.json'],
            nodes: [changedNode],
            edges: [],
          });
        return {
          nodes: [changedNode],
          edges: [],
          graphSource: 'repo-manifest',
          freshness: `Manifest ${manifest.updatedAt ? `updated ${manifest.updatedAt}` : 'from analysed commit'} (${shortSha})`,
          impactedServicesCount: 0,
          impactedTeams: [changedNode.owner],
          manifestProvenance,
          generatedManifestJson,
        };
      }

      const outgoing = new Map<string, BlastEdge[]>();
      for (const edge of manifest.edges ?? []) {
        const bucket = outgoing.get(edge.from) ?? [];
        bucket.push(edge);
        outgoing.set(edge.from, bucket);
      }

      const distance = new Map<string, number>();
      const queue: string[] = [];
      for (const seedId of seedMatchedFiles.keys()) {
        distance.set(seedId, 0);
        queue.push(seedId);
      }

      while (queue.length > 0) {
        const current = queue.shift()!;
        const dist = distance.get(current) ?? 0;
        for (const edge of outgoing.get(current) ?? []) {
          if (!manifestNodesById.has(edge.to)) continue;
          if (!distance.has(edge.to)) {
            distance.set(edge.to, dist + 1);
            queue.push(edge.to);
          }
        }
      }

      nodes = [];
      for (const [nodeId, dist] of distance) {
        const base = manifestNodesById.get(nodeId)!;
        const tier: BlastNode['tier'] =
          dist === 0 ? 0 : dist >= 2 || base.kind === 'client' || base.kind === 'worker' ? 2 : 1;
        const matchedFiles = seedMatchedFiles.get(nodeId);
        nodes.push({
          ...base,
          tier,
          ...(matchedFiles ? { affectedFiles: matchedFiles } : {}),
        });
      }

      edges = (manifest.edges ?? [])
        .filter((edge) => distance.has(edge.from) && distance.has(edge.to))
        .map((edge) => ({ ...edge }));

      // Include manifest.clients depending on any reachable node.
      for (const client of manifest.clients ?? []) {
        const reachableDeps = (client.dependsOn ?? []).filter((dep) => distance.has(dep));
        if (reachableDeps.length === 0) continue;
        const clientId = manifestNodesById.has(client.id) ? client.id : `client:${client.id}`;
        if (!nodes.some((n) => n.id === clientId)) {
          nodes.push({
            id: clientId,
            label: client.version ? `${client.label} ${client.version}` : client.label,
            kind: 'client',
            owner: client.owner,
            risk: ctx.breaking ? 'critical' : 'medium',
            tier: 2,
            reason: ctx.breaking
              ? `Consumes the removed field(s) ${ctx.breaking.removedFields.join(', ')}`
              : 'Downstream consumer declared in .ghostdeploy.json',
          });
        }
        for (const dep of reachableDeps) {
          if (!edges.some((e) => e.from === dep && e.to === clientId)) {
            edges.push({
              from: dep,
              to: clientId,
              label: 'used by',
              confidence: 'confirmed',
              source: '.ghostdeploy.json',
            });
          }
        }
      }
    }

    const generatedManifestJson =
      manifest.generatedManifestJson ??
      buildPortableManifestJson({
        repo: repoSlug,
        autoGenerated: graphSource !== 'repo-manifest',
        discoveredFrom: graphSource === 'repo-manifest' ? ['.ghostdeploy.json'] : ['repository metadata + PR diff'],
        nodes,
        edges,
      });
    return {
      nodes,
      edges,
      graphSource,
      freshness:
        graphSource === 'auto-discovered'
          ? `Auto-discovered at ${shortSha} · analysed ${ctx.now}`
          : `Manifest ${manifest.updatedAt ? `updated ${manifest.updatedAt}` : 'from analysed commit'} (${shortSha})`,
      impactedServicesCount: nodes.filter((node) => node.tier > 0).length,
      impactedTeams: [...new Set(nodes.map((node) => node.owner))].sort(),
      manifestProvenance,
      generatedManifestJson,
    };
  }

  const nodes: BlastNode[] = [];
  const edges: BlastEdge[] = [];
  const prHay = `${ctx.pr.repo} ${ctx.pr.title} ${ctx.pr.body} ${ctx.reviewComments.map((c) => c.body).join(' ')}`.toLowerCase();
  const isDashboardContext = /grafana|dashboard/.test(prHay);
  const addNode = (node: BlastNode): void => {
    if (!nodes.some((existing) => existing.id === node.id)) nodes.push(node);
  };
  const addEdge = (from: string, to: string, label: string, source = 'static-inference'): void => {
    if (!edges.some((e) => e.from === from && e.to === to && e.label === label)) {
      edges.push({ from, to, label, confidence: 'inferred', source });
    }
  };

  // Tier 0 — changed modules grouped by category.
  const byCategory = new Map<FileCategory, RawPullRequestFile[]>();
  for (const file of ctx.rawFiles) {
    const category = classifyFile(file.filename, file.patch);
    if (category === 'test' || category === 'config') continue;
    const bucket = byCategory.get(category) ?? [];
    bucket.push(file);
    byCategory.set(category, bucket);
  }
  const moduleLabels: Record<string, { label: string; owner: string }> = {
    api: { label: 'API & Contracts', owner: isDashboardContext ? 'dashboard platform' : 'checkout-platform' },
    database: { label: 'Orders Database Schema', owner: 'data-platform' },
    pricing: { label: 'Pricing Calculator', owner: 'checkout-platform' },
    'feature-flag': { label: 'Feature Flag Registry', owner: 'platform-config' },
    frontend: { label: isDashboardContext ? 'Dashboard Toolbar UI' : 'Checkout Web UI', owner: isDashboardContext ? 'dashboard-squad' : 'web-checkout' },
    other: { label: 'Shared Modules', owner: 'service-owners' },
  };
  for (const category of CATEGORY_ORDER) {
    const bucket = byCategory.get(category);
    if (!bucket || bucket.length === 0) continue;
    const meta = moduleLabels[category] ?? moduleLabels.other;
    const risk = bucket.some((file) => riskFromFindings(findings, file.filename) === 'critical')
      ? 'critical'
      : bucket.some((file) => riskFromFindings(findings, file.filename) === 'high')
        ? 'high'
        : category === 'database' || category === 'api'
          ? 'medium'
          : 'low';
    addNode({
      id: `mod:${category}`,
      label: meta.label,
      kind: category === 'database' ? 'database' : 'changed',
      owner: meta.owner,
      risk,
      tier: 0,
      reason: `${bucket.length} changed file(s): ${bucket.map((file) => file.filename.split('/').pop()).slice(0, 3).join(', ')}`,
      affectedFiles: bucket.map((file) => file.filename),
    });
  }

  // Tier 1 — direct services inferred from paths and findings.
  const serviceIds: string[] = [];
  if (byCategory.has('pricing')) {
    addNode({
      id: 'svc:pricing-engine',
      label: 'Pricing Engine',
      kind: 'service',
      owner: 'checkout-platform',
      risk: ctx.breaking || ctx.pricing.missingEdgeCases.length > 0 ? 'high' : 'medium',
      tier: 1,
      reason: 'Executes the modified pricing calculator for every quote request',
    });
    addEdge('mod:pricing', 'svc:pricing-engine', 'imports calculator');
    serviceIds.push('svc:pricing-engine');
  }

  const apiServiceNames = [...new Set(
    ctx.rawFiles
      .filter((file) => classifyFile(file.filename, file.patch) === 'api')
      .map((file) => file.filename.match(/services\/([a-z0-9-]+)\//i)?.[1])
      .filter((name): name is string => Boolean(name))
  )];
  if (byCategory.has('api') || apiServiceNames.length > 0) {
    const serviceName = apiServiceNames[0] ?? 'quote-api';
    const id = `svc:${serviceName}`;
    addNode({
      id,
      label: serviceName
        .split('-')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' '),
      kind: 'service',
      owner: isDashboardContext ? 'dashboard platform' : 'checkout-platform',
      risk: ctx.breaking ? 'high' : 'medium',
      tier: 1,
      reason: ctx.breaking
        ? 'Serves quote responses whose contract dropped legacy fields'
        : 'Serves the modified API routes and contract types',
    });
    if (byCategory.has('api')) addEdge('mod:api', id, 'routes & contracts');
    if (byCategory.has('pricing')) addEdge('mod:pricing', id, 'called by');
    serviceIds.push(id);
  }

  if (isDashboardContext && (ctx.flag.flagKey || byCategory.has('frontend'))) {
    const id = 'svc:public-dashboards-api';
    addNode({
      id,
      label: 'Public Dashboards API',
      kind: 'service',
      owner: 'dashboards-squad',
      risk: ctx.flag.touchesRemoteQuery ? 'high' : 'medium',
      tier: 1,
      reason: ctx.flag.flagKey
        ? `Called on dashboard open when ${ctx.flag.flagKey} is enabled`
        : 'Backs the public badge state shown in the toolbar',
    });
    if (byCategory.has('frontend')) addEdge('mod:frontend', id, 'queries');
    if (byCategory.has('feature-flag')) addEdge('mod:feature-flag', id, 'gates request');
    serviceIds.push(id);
  }

  if (byCategory.has('database')) {
    const id = 'db:orders';
    addNode({
      id,
      label: 'orders / order_items database',
      kind: 'database',
      owner: 'data-platform',
      risk: ctx.schema?.destructive ? 'critical' : 'high',
      tier: 1,
      reason: ctx.schema?.destructive
        ? 'Migration renames pricing columns and drops legacy_price_cents'
        : 'Migration alters tables used by live checkout readers and workers',
    });
    addEdge('mod:database', id, 'runs migration');
    const apiSvc = serviceIds.find((service) => service.startsWith('svc:') && service !== 'svc:pricing-engine');
    if (apiSvc) addEdge(apiSvc, id, 'reads/writes');
    serviceIds.push(id);
  }

  // Tier 2 — downstream consumers, mobile clients and workers.
  const manifestClients = manifest?.clients ?? [];
  if (manifestClients.length > 0) {
    for (const client of manifestClients) {
      const id = `client:${client.id}`;
      addNode({
        id,
        label: `${client.label} ${client.version}`,
        kind: 'client',
        owner: client.owner,
        risk: ctx.breaking ? 'critical' : 'medium',
        tier: 2,
        reason: ctx.breaking
          ? `Consumes the removed field(s) ${ctx.breaking.removedFields.join(', ')}`
          : 'Downstream consumer declared in .ghostdeploy.json',
      });
      for (const dependency of client.dependsOn ?? []) addEdge(dependency, id, 'used by');
    }
  } else if (ctx.breaking) {
    const source = serviceIds.find((id) => id.startsWith('svc:')) ?? 'mod:api';
    if (ctx.breaking.affectedClients.length > 0) {
      const targets = [
        { id: 'client:android-4-2', label: 'Android v4.2', owner: 'mobile-android', risk: 'critical' as const, reason: 'Parses QuoteResponse.price, which the diff removes in favour of finalPrice' },
        { id: 'client:ios-5-1', label: 'iOS v5.1', owner: 'mobile-ios', risk: 'critical' as const, reason: 'Parses QuoteResponse.price and tax from /quote; both fields are removed' },
        { id: 'client:partner-api-v2', label: 'Partner Checkout API v2', owner: 'partner-integrations', risk: 'high' as const, reason: 'Integrates against the unversioned /quote payload without a contract test' },
      ];
      for (const target of targets) {
        addNode({ ...target, kind: 'client', tier: 2 });
        addEdge(source, target.id, 'called by clients');
      }
    } else {
      addNode({
        id: 'client:api-consumers',
        label: 'Downstream API Consumers',
        kind: 'client',
        owner: 'api-consumers',
        risk: 'high',
        tier: 2,
        reason: `Consumes removed field(s): ${ctx.breaking.removedFields.join(', ')}`,
      });
      addEdge(source, 'client:api-consumers', 'called by clients');
    }
  } else if (ctx.pricing.isPricing) {
    addNode({
      id: 'client:checkout-web',
      label: 'Checkout Web',
      kind: 'client',
      owner: 'web-checkout',
      risk: 'low',
      tier: 2,
      reason: 'Renders finalPrice when the flag is enabled; legacy price stays available',
    });
    if (serviceIds[0]) addEdge(serviceIds[0], 'client:checkout-web', 'serves quotes to');
  }

  if (isDashboardContext && ctx.flag.flagKey) {
    addNode({
      id: 'client:dashboard-viewers',
      label: 'All dashboard viewers (each dashboard open)',
      kind: 'client',
      owner: 'dashboard-squad',
      risk: ctx.flag.errorToastMentioned ? 'high' : 'medium',
      tier: 2,
      reason: ctx.flag.errorToastMentioned
        ? 'With the flag on, a forced 500 toasts on every dashboard open until the toast is moved to the sharing drawer'
        : 'Every dashboard open calls the public badge API while the flag is on',
    });
    const source = serviceIds.find((id) => id === 'svc:public-dashboards-api') ?? serviceIds[0] ?? 'mod:frontend';
    addEdge(source, 'client:dashboard-viewers', 'response surfaced to', 'review-comment + static-inference');
  }

  if (byCategory.has('database')) {
    addNode({
      id: 'worker:invoice-reconciliation',
      label: 'Nightly Invoice Reconciliation Worker',
      kind: 'worker',
      owner: 'finance-ops',
      risk: ctx.schema?.destructive ? 'high' : 'medium',
      tier: 2,
      reason: 'Recomputes order totals from the orders table and writes finance reports',
    });
    addEdge('db:orders', 'worker:invoice-reconciliation', 'read in batch job');
  }

  const manifestProvenance = `Static inference from ${ctx.rawFiles.length} changed files at ${shortSha} · no committed or discovered repo manifest`;
  const generatedManifestJson = buildPortableManifestJson({
    repo: repoSlug,
    autoGenerated: true,
    discoveredFrom: ['PR diff changed files', 'static path heuristics'],
    nodes,
    edges,
  });

  return {
    nodes,
    edges,
    graphSource: 'static-inference',
    freshness: `Static inference from ${ctx.rawFiles.length} changed files at ${shortSha} · analysed ${ctx.now}`,
    impactedServicesCount: nodes.filter((node) => node.tier > 0).length,
    impactedTeams: [...new Set(nodes.map((node) => node.owner))].sort(),
    manifestProvenance,
    generatedManifestJson,
  };
}

// ---------------------------------------------------------------------------
// 3-strategy rollout planner + simulated rehearsal telemetry
// ---------------------------------------------------------------------------

interface RehearsalMetrics {
  held: boolean;
  highOrCritical: Finding[];
  unmet: ReleaseCondition[];
  satisfiedCount: number;
  mismatchCount: number;
  matchRatePercent: number;
  edgeCasesMissing: string[];
  edgeCasesCovered: string[];
}

function rehearsalMetrics(ctx: AnalysisContext, findings: Finding[], conditions: ReleaseCondition[]): RehearsalMetrics {
  const highOrCritical = findings.filter((finding) => finding.severity === 'critical' || finding.severity === 'high');
  // Post-rollout obligations (e.g. flag cleanup) are tracked but never hold rollout rehearsal.
  const blockingConditions = conditions.filter((condition) => !condition.postRollout);
  const unmet = blockingConditions.filter((condition) => !condition.satisfied);
  const edgeCasesMissing = ctx.pricing.isPricing ? ctx.pricing.missingEdgeCases : [];
  const edgeCasesCovered = ctx.pricing.isPricing ? ctx.pricing.coveredEdgeCases : [];
  const mismatchCount =
    ctx.pricing.isPricing && edgeCasesMissing.length > 0
      ? 43 + edgeCasesMissing.length * 37 + (ctx.breaking ? 61 : 0)
      : 0;
  const shadowRequests = 10000 + ctx.changedFiles.length * 250;
  const matchRatePercent =
    mismatchCount === 0 ? 100 : Math.round((1 - mismatchCount / shadowRequests) * 10000) / 100;
  return {
    held: highOrCritical.length > 0 || unmet.length > 0,
    highOrCritical,
    unmet,
    satisfiedCount: blockingConditions.length - unmet.length,
    mismatchCount,
    matchRatePercent,
    edgeCasesMissing,
    edgeCasesCovered,
  };
}

function holdReason(metrics: RehearsalMetrics): string {
  const blocker = metrics.highOrCritical[0]?.title ?? metrics.unmet[0]?.title ?? 'unresolved risk';
  return `Held at rehearsal: ${metrics.highOrCritical.length} unresolved high/critical finding(s) (${truncate(blocker, 84)}) and ${metrics.unmet.length} unsatisfied release condition(s) remain.`;
}

function advanceReason(metrics: RehearsalMetrics, conditionsCount: number): string {
  return `Advance: no high/critical findings remain, all ${conditionsCount} release condition(s) are satisfied, and the narrow-cohort telemetry shows no regression.`;
}

function buildRolloutPlans(
  ctx: AnalysisContext,
  findings: Finding[],
  conditions: ReleaseCondition[]
): { plans: RolloutPlan[]; combined: string[]; recommendedId: RolloutStrategyId } {
  const metrics = rehearsalMetrics(ctx, findings, conditions);
  const hasFlag = Boolean(ctx.flag.flagKey);
  const hasSchema = Boolean(ctx.schema);
  const hasBreaking = Boolean(ctx.breaking);
  const destructive = Boolean(ctx.schema?.destructive);
  const isPricing = ctx.pricing.isPricing;
  const testsComplete = metrics.edgeCasesMissing.length === 0;
  const frontendFiles = ctx.changedFiles.filter((file) => file.category === 'frontend').length;
  const clientsCount = ctx.breaking?.affectedClients.length ?? 0;

  // --- Fit scores (deterministic from PR characteristics) ---
  let flagScore = 68;
  if (hasFlag) flagScore += 16;
  if (hasFlag && !hasSchema && !hasBreaking) flagScore += 8;
  if (frontendFiles > 0) flagScore += 6;
  if (hasBreaking) flagScore -= 18;
  if (destructive) flagScore -= 14;
  if (isPricing && !hasFlag) flagScore -= 8;

  let shadowScore = 56;
  if (isPricing) shadowScore += 20;
  if (isPricing && testsComplete) shadowScore += 8;
  if (hasBreaking) shadowScore += 8;
  if (hasSchema) shadowScore += 4;

  let expandScore = 56;
  if (hasSchema) expandScore += 24;
  if (hasBreaking) expandScore += 16;
  if (clientsCount > 0) expandScore += 10;
  if (!hasSchema && !hasBreaking) expandScore -= 12;

  const flagFit = clamp(flagScore, 5, 99);
  const shadowFit = clamp(shadowScore, 5, 99);
  const expandFit = clamp(expandScore, 5, 99);

  const tiePriority: Record<RolloutStrategyId, number> = {
    'expand-migrate-contract': 3,
    'shadow-comparison': 2,
    'feature-flag-canary': 1,
  };
  const fitById: Record<RolloutStrategyId, number> = {
    'feature-flag-canary': flagFit,
    'shadow-comparison': shadowFit,
    'expand-migrate-contract': expandFit,
  };
  const recommendedId = (Object.keys(fitById) as RolloutStrategyId[]).sort(
    (a, b) => fitById[b] - fitById[a] || tiePriority[b] - tiePriority[a]
  )[0];

  const owner = ctx.owner;
  const blockingConditions = conditions.filter((condition) => !condition.postRollout);
  const requestsFor = (base: number, perFile: number): number => base + ctx.changedFiles.length * perFile;
  const decision = metrics.held ? ('HOLD' as const) : ('ADVANCE' as const);
  const decisionReason = metrics.held
    ? holdReason(metrics)
    : advanceReason(metrics, blockingConditions.length);

  // --- Plan A: feature flag canary ---
  const flagStages: RolloutStage[] = [
    {
      step: 1,
      name: 'Verify flag-off safety before merge',
      exposure: '0% of tenants — flag default off',
      minObservation: 'One release-candidate build with required CI green',
      exitCriteria:
        'Flag defaults to false for existing and new tenants, no extra request fires while disabled, and the legacy path works in the target environment.',
      rollbackTrigger: 'Any request or badge change observed while the flag is off',
    },
    {
      step: 2,
      name: 'Single development stack + internal users',
      exposure: 'Internal users and 1 named development stack',
      minObservation: 'One E2E session plus 24 hours of stack telemetry',
      exitCriteria:
        'Public and private dashboards, 404, 500 and timeout paths behave as specified; evidence attached to each Jira condition.',
      rollbackTrigger: 'Any 500 toast on an ordinary dashboard open, wrong badge, or failed E2E check',
    },
    {
      step: 3,
      name: 'Partial tenant cohorts',
      exposure: '1% → 10% → 50% of eligible tenants, sticky by tenant or stack',
      minObservation: '≥ 30 minutes and ≥ 2,000 opens per stage with a matched control',
      exitCriteria:
        'No confirmed wrong state, no repeated spurious notifications, and error-rate delta ≤ 0.2 percentage points.',
      rollbackTrigger: 'Dashboard failure increase > 0.2pp for two consecutive 5-minute windows',
    },
    {
      step: 4,
      name: 'Full rollout and flag cleanup',
      exposure: '100% of eligible tenants',
      minObservation: 'One normal usage cycle',
      exitCriteria: 'Metrics stable across the cycle; schedule removal of the legacy path and the flag.',
      rollbackTrigger: 'Any regression after cleanup; re-enable the legacy path while repairing forward',
    },
  ];

  const featureFlagPlan: RolloutPlan = {
    id: 'feature-flag-canary',
    name: 'Feature flag canary',
    tagline: 'Ship dark behind a default-off flag, verify the off-path, then expand tenant cohorts.',
    recommended: recommendedId === 'feature-flag-canary',
    fitScore: flagFit,
    fitReason: hasFlag
      ? `${ctx.flag.flagKey} is registered default-off, so exposure can be reversed without redeploying.` +
        (hasBreaking || destructive ? ' Score reduced: a flag cannot protect schema changes or removed API fields.' : '')
      : 'No default-off flag exists in this diff, so deploy and exposure cannot be separated without adding one first.',
    recoveryStrategy: hasFlag
      ? `Disable ${ctx.flag.flagKey}, then verify the legacy path behaves correctly on each routing configuration. If the old data source is unavailable, restore compatible routing too.`
      : 'Revert the artifact and redeploy; ensure in-flight carts and schema writes are reconciled first.',
    owner,
    unitOfRollout: 'sticky tenant or stack',
    stages: flagStages,
    metricsToWatch: [
      'error_rate_by_flag_cohort',
      'spurious_toast_or_notification_count',
      'p95_endpoint_latency_delta',
      'flag_evaluation_and_default_state',
    ],
    simulation: {
      label: 'Simulated Rehearsal Telemetry',
      requestsCompared: requestsFor(6400, 120),
      errorRateDeltaPct: ctx.flag.errorToastMentioned ? 0.68 : hasFlag ? -0.02 : 0.35,
      p95LatencyDeltaPct: ctx.flag.errorToastMentioned ? 4.8 : hasBreaking ? 6.2 : 2.1,
      decision,
      decisionReason,
      breakdown: [
        {
          label: 'Flag registered with default off',
          count: hasFlag && ctx.flag.defaultOff ? 1 : 0,
          status: !hasFlag ? 'fail' : ctx.flag.defaultOff ? 'ok' : 'fail',
        },
        {
          label: 'Off-path asserted by tests',
          count: ctx.flag.defaultOffVerifiedInTests ? 1 : 0,
          status: ctx.flag.defaultOffVerifiedInTests ? 'ok' : hasFlag ? 'warn' : 'fail',
        },
        {
          label: 'Remote error-path (500/timeout) cases covered',
          count: hasFlag && ctx.flag.touchesRemoteQuery && !ctx.flag.errorToastMentioned ? 1 : 0,
          status: hasFlag && ctx.flag.touchesRemoteQuery && !ctx.flag.errorToastMentioned ? 'ok' : ctx.flag.errorToastMentioned ? 'fail' : 'ok',
        },
        {
          label: 'Release conditions satisfied',
          count: metrics.satisfiedCount,
          status: metrics.unmet.length === 0 ? 'ok' : 'warn',
        },
      ],
    },
  };

  // --- Plan B: shadow comparison ---
  const shadowStages: RolloutStage[] = [
    {
      step: 1,
      name: 'Replay representative fixtures',
      exposure: '0% of user traffic — offline replay only',
      minObservation: 'Discounts, rounding, currency and expiry fixture suites',
      exitCriteria: 'Both versions accept existing carts; a kill switch and a cap on extra compute are verified.',
      rollbackTrigger: 'Any fixture mismatch or missing kill switch',
    },
    {
      step: 2,
      name: 'Shadow sample with identical inputs',
      exposure: '5% of requests shadowed; only the old result reaches the user',
      minObservation: '≥ 1,000 paired quotes; no duplicate charges, writes, notifications or reservations',
      exitCriteria: 'Both versions receive the same immutable inputs and clock; zero duplicate side effects.',
      rollbackTrigger: 'Any duplicate charge, write, notification or reservation',
    },
    {
      step: 3,
      name: 'Compare totals in integer minor units',
      exposure: 'Shadow comparison only — 0% served by the candidate',
      minObservation: '≥ 10,000 paired quotes across one peak period, including rare discount cases',
      exitCriteria: 'Every mismatch explained and fixed; mismatch rate = 0 before serving any traffic.',
      rollbackTrigger: 'Any confirmed incorrect total or p95 latency rise > 20% for two 5-minute windows',
    },
    {
      step: 4,
      name: 'Serve candidate to narrow cohorts',
      exposure: 'Internal carts, then 1% → 5% → 25% → 50% → 100%',
      minObservation: '≥ 30 minutes and ≥ 1,000 completed quotes per partial stage',
      exitCriteria: 'Totals match control, conversion evidence is conclusive, and no unexplained mismatch remains.',
      rollbackTrigger: 'Any confirmed incorrect total — switch new calculations back to old and reconcile quotes',
    },
  ];

  const shadowPlan: RolloutPlan = {
    id: 'shadow-comparison',
    name: 'Shadow comparison + canary',
    tagline: 'Compare old and candidate calculations on identical inputs; only the old result reaches users.',
    recommended: recommendedId === 'shadow-comparison',
    fitScore: shadowFit,
    fitReason: isPricing
      ? 'The pricing calculation changed, so paired shadow comparison in integer minor units catches rounding, expiry and currency mismatches before any user sees them.' +
        (testsComplete ? '' : ' Score reduced: edge-case coverage is incomplete.')
      : 'No financial calculation changed, so there is little value in comparing a candidate against a control.',
    recoveryStrategy:
      'Switch new calculations back to the old implementation while keeping already accepted quotes intact.',
    owner,
    unitOfRollout: 'sticky cart',
    stages: shadowStages,
    metricsToWatch: [
      'paired_total_mismatch_rate',
      'p95_latency_delta_vs_control',
      'extra_compute_cost_per_quote',
      'quote_conversion_rate',
    ],
    simulation: {
      label: 'Simulated Rehearsal Telemetry',
      requestsCompared: requestsFor(10000, 250),
      matchRatePercent: metrics.matchRatePercent,
      errorRateDeltaPct: isPricing && !testsComplete ? 0.09 : 0.01,
      p95LatencyDeltaPct: isPricing ? (testsComplete ? 2.4 : 6.4) : 3.1,
      decision,
      decisionReason,
      breakdown: [
        {
          label: 'Paired quotes compared',
          count: requestsFor(10000, 250),
          status: 'ok',
        },
        {
          label: 'Unexplained total mismatches',
          count: metrics.mismatchCount,
          status: metrics.mismatchCount === 0 ? 'ok' : 'fail',
        },
        {
          label: 'Pricing edge-case fixtures covered',
          count: isPricing ? metrics.edgeCasesCovered.length : 0,
          status: !isPricing ? 'warn' : metrics.edgeCasesMissing.length === 0 ? 'ok' : 'warn',
        },
        {
          label: 'Duplicate side effects (writes/charges)',
          count: 0,
          status: 'ok',
        },
      ],
    },
  };

  // --- Plan C: expand → migrate → contract ---
  const expandStages: RolloutStage[] = [
    {
      step: 1,
      name: 'Expand: add the new representation additively',
      exposure: '0% of traffic — schema/contract expansion only',
      minObservation: 'Rehearsal on production-sized data; lock duration and old binaries checked',
      exitCriteria: 'New columns/fields are nullable and additive; old readers and background workers still work.',
      rollbackTrigger: 'Lock duration above agreed limit or any old binary/worker failure',
    },
    {
      step: 2,
      name: 'Dual-write both representations',
      exposure: 'Writers update old and new; old reads remain authoritative',
      minObservation: 'Wait for old writers to drain; reconcile writes missed during mixed versions',
      exitCriteria: 'Zero unexplained mismatches between representations across tenants.',
      rollbackTrigger: 'Any unresolved mismatch — keep old reads authoritative and inspect dual writes',
    },
    {
      step: 3,
      name: 'Backfill in checkpointed batches',
      exposure: 'Background batches; no user traffic cut over',
      minObservation: 'Checkpointed, retry-safe batches; replica lag monitored',
      exitCriteria: 'Row counts and values reconciled per tenant; backfill does not overwrite newer values.',
      rollbackTrigger: 'Replica lag > 5 seconds for 2 minutes',
    },
    {
      step: 4,
      name: 'Migrate reads in narrow cohorts',
      exposure: 'Internal tenants, then 1% → 10% → 50% → 100%',
      minObservation: 'One complete relevant job cycle and clean comparisons per stage',
      exitCriteria: 'Zero unexplained mismatches; all client payloads accepted on the new representation.',
      rollbackTrigger: 'Any mismatch — return reads to the old column immediately',
    },
    {
      step: 5,
      name: 'Contract: remove legacy fields and columns in a later release',
      exposure: 'Cleanup release after the rollback window',
      minObservation: 'Retain dual writes for the agreed rollback window; check jobs and reporting consumers',
      exitCriteria:
        'Old readers/writers removed in a separate release; approved restore or forward-repair plan exists before dropping columns.',
      rollbackTrigger: 'After column deletion an app revert alone cannot restore data — require restore/forward repair',
    },
  ];

  const expandPlan: RolloutPlan = {
    id: 'expand-migrate-contract',
    name: 'Expand → migrate → contract',
    tagline: 'Additive schema and contract first, dual-write and backfill, remove legacy only in a later release.',
    recommended: recommendedId === 'expand-migrate-contract',
    fitScore: expandFit,
    fitReason: hasSchema || hasBreaking
      ? `Breaking contract/schema surface detected${destructive ? ' with destructive DDL' : ''}; a traffic percentage cannot isolate shared tables or removed fields, so changes must be expanded additively before cutover.`
      : 'No schema or breaking contract change to expand; this plan adds process without addressing a risk.',
    recoveryStrategy:
      'Preserve the old representation through the rollback window; keep old reads authoritative until reconciliation is clean and never drop legacy data without an approved restore plan.',
    owner,
    unitOfRollout: 'schema version, then tenant',
    stages: expandStages,
    metricsToWatch: [
      'dual_write_mismatch_count',
      'replica_lag_seconds',
      'backfill_rows_reconciled',
      'legacy_client_error_rate',
    ],
    simulation: {
      label: 'Simulated Rehearsal Telemetry',
      requestsCompared: requestsFor(8400, 90) + ctx.pr.additions * 3,
      errorRateDeltaPct: destructive ? 0.12 : 0.02,
      p95LatencyDeltaPct: destructive ? 1.8 : 1.2,
      decision,
      decisionReason,
      breakdown: [
        {
          label: 'Additive expand path available',
          count: hasSchema || hasBreaking ? 1 : 0,
          status: hasSchema || hasBreaking ? 'ok' : 'warn',
        },
        {
          label: 'Legacy client payloads still accepted',
          count: hasBreaking ? 0 : 3,
          status: hasBreaking ? 'fail' : 'ok',
        },
        {
          label: 'Destructive DDL requiring restore plan',
          count: destructive ? 1 : 0,
          status: destructive ? 'fail' : 'ok',
        },
        {
          label: 'Backfill batches verified',
          count: hasSchema ? (metrics.held ? 0 : 12) : 0,
          status: hasSchema ? (metrics.held ? 'warn' : 'ok') : 'ok',
        },
      ],
    },
  };

  const plans = [featureFlagPlan, shadowPlan, expandPlan];

  // --- Cross-strategy sequence ---
  const combined: string[] = [];
  if (hasFlag) {
    combined.push(
      `Ship ${ctx.flag.flagKey} default-off; verify no extra request or behaviour change occurs while disabled.`
    );
  } else if (isPricing || hasSchema) {
    combined.push('Add a default-off kill switch before any pricing behaviour is exposed to real carts.');
  }
  if (hasBreaking) {
    const clients = ctx.breaking?.affectedClients.length ? ctx.breaking.affectedClients.join(', ') : 'all API clients';
    combined.push(
      `Expand the contract: keep ${ctx.breaking?.removedFields.map((field) => `\`${field}\``).join(', ') || 'legacy fields'} alongside the new fields and migrate ${clients}.`
    );
  }
  if (hasSchema) {
    combined.push('Expand the schema additively, dual-write both representations and backfill in checkpointed batches with reconciliation.');
  }
  if (isPricing) {
    combined.push(
      `Shadow compare old vs new calculations on 5% of carts for ≥ 10,000 paired quotes in integer minor units (${metrics.edgeCasesMissing.length === 0 ? 'edge-case fixtures included' : `close gaps: ${edgeCaseLabels(metrics.edgeCasesMissing)}`}).`
    );
  }
  if (hasBreaking || hasSchema) {
    combined.push('Contract: remove legacy fields/columns only in a follow-up release after the rollback window and reconciliation are clean.');
  }
  combined.push(
    hasFlag
      ? 'Canary internal users and 1 named dev stack, then 1% → 10% → 50% → 100% of eligible tenants with a matched control.'
      : 'Canary internal users, then 1% → 5% → 25% → 50% → 100% of eligible carts with a matched control.'
  );
  combined.push(
    blockingConditions.length > 0
      ? `Hold expansion until all ${blockingConditions.length} release condition(s) are confirmed, satisfied and evidenced on the linked Jira task.`
      : 'Record the rollout decision and evidence at each stage; verify recovery before closing any rollback.'
  );
  combined.push('Verify full rollout over a normal usage cycle, then schedule cleanup of the flag and legacy paths.');

  return { plans, combined, recommendedId };
}

// ---------------------------------------------------------------------------
// Independent 3-gate engine (merge / deploy / expose)
// ---------------------------------------------------------------------------

const FAILED_CHECK_CONCLUSIONS = new Set([
  'failure',
  'timed_out',
  'cancelled',
  'action_required',
  'startup_failure',
  'stale',
]);

const SEVERITY_BLOCKING = (severity: Severity): boolean => severity === 'critical' || severity === 'high';

function emptyGate(stage: GateDecision['stage']): GateDecision {
  return { stage, status: 'ALLOWED', summary: '', blockers: [] };
}

const NON_MITIGATABLE_FINDING_IDS = new Set([
  'finding-changes-requested',
  'finding-flaky-ci',
]);

function legacyConditionMatchesFinding(condition: ReleaseCondition, finding: Finding): boolean {
  if (condition.origin === 'manual') return false;
  if (condition.blocksStage !== finding.blocksStage) return false;
  const condText = `${condition.title} ${condition.detail}`.toLowerCase();
  if (
    finding.category === 'failure-mode' &&
    /toast|500|stack|dev/.test(condText) &&
    /toast|500|remote/.test(finding.title.toLowerCase())
  ) {
    return true;
  }
  if (finding.category === 'schema-migration' && /migration|backfill|dual-write|column/.test(condText)) {
    return true;
  }
  if (finding.category === 'api-contract' && /migrat|client|field|contract|compat/.test(condText)) {
    return true;
  }
  if (finding.category === 'feature-flag' && /flag|default[- ]?off|kill switch|backfill|migrat/.test(condText)) {
    return true;
  }
  return false;
}

/**
 * Recomputes merge/deploy/expose gates, risk score/tier and the release checklist
 * from the report's findings, conditions, CI state and linked Jira tasks.
 * Call after toggling conditions, adding manual conditions or linking tasks.
 */
export function recomputeGates(report: AnalysisReport): AnalysisReport {
  const findings = report.findings;
  const conditions = report.conditions;
  const { pr } = report;

  // A DEPLOY/EXPOSE finding is mitigated ONLY by a confirmed & satisfied condition
  // explicitly bound to that finding (never critical findings, CHANGES_REQUESTED, or flaky CI).
  const isMitigated = (finding: Finding): boolean => {
    if (finding.blocksStage !== 'DEPLOY' && finding.blocksStage !== 'EXPOSE') return false;
    if (finding.severity === 'critical') return false;
    if (NON_MITIGATABLE_FINDING_IDS.has(finding.id)) return false;
    return conditions.some((condition) => {
      if (condition.postRollout) return false;
      if (!condition.confirmed || !condition.satisfied) return false;
      if (condition.blocksStage !== finding.blocksStage) return false;
      if (Array.isArray(condition.mitigatesFindingIds)) {
        return condition.mitigatesFindingIds.includes(finding.id);
      }
      return legacyConditionMatchesFinding(condition, finding);
    });
  };

  // ----- MERGE -----
  const mergeHard = findings.filter(
    (finding) => finding.blocksStage === 'MERGE' && SEVERITY_BLOCKING(finding.severity)
  );
  const mergeMedium = findings.filter(
    (finding) => finding.blocksStage === 'MERGE' && finding.severity === 'medium'
  );
  const mergeConditionsPending = conditions.filter(
    (condition) => condition.blocksStage === 'MERGE' && (!condition.confirmed || !condition.satisfied)
  );
  const mergeBlockers: string[] = mergeHard.map((finding) => finding.title);
  if (pr.ciStatus === 'failing') {
    const failedChecks = pr.ciChecks
      .filter((check) => FAILED_CHECK_CONCLUSIONS.has(check.conclusion.toLowerCase()))
      .map((check) => check.name);
    mergeBlockers.push(
      failedChecks.length > 0 ? `Failing CI checks: ${failedChecks.join(', ')}` : 'Required CI checks are failing'
    );
  }
  const mergeCoverageOrCiWarnings: string[] = [];
  if (pr.ciStatus === 'pending') {
    mergeCoverageOrCiWarnings.push('CI checks are pending — wait for required checks to finish before merging');
  } else if (pr.ciStatus === 'unknown') {
    mergeCoverageOrCiWarnings.push('CI status is unknown — verify required checks ran and passed before merging');
  }
  if (pr.truncated === true) {
    mergeCoverageOrCiWarnings.push(
      'PR analysis coverage is truncated — some files, reviews, or checks were omitted by GitHub pagination limits'
    );
  }
  if ((pr.missingPatchesCount ?? 0) > 0) {
    mergeCoverageOrCiWarnings.push(
      `PR analysis coverage is incomplete — ${pr.missingPatchesCount} changed file(s) had no diff patch returned`
    );
  }

  let mergeStatus: GateStatus;
  let mergeSummary: string;
  if (mergeBlockers.length > 0) {
    mergeStatus = 'BLOCKED';
    mergeBlockers.push(...mergeCoverageOrCiWarnings);
    mergeSummary = `Merge blocked by ${mergeBlockers.length} required finding(s)/CI failure. Resolve before merging.`;
  } else if (
    mergeMedium.length > 0 ||
    mergeConditionsPending.length > 0 ||
    mergeCoverageOrCiWarnings.length > 0
  ) {
    mergeStatus = 'CONDITIONAL';
    for (const warning of mergeCoverageOrCiWarnings) mergeBlockers.push(warning);
    for (const finding of mergeMedium) mergeBlockers.push(finding.title);
    for (const condition of mergeConditionsPending) {
      mergeBlockers.push(
        `Condition (${condition.confirmed ? 'unsatisfied' : 'unconfirmed'}): ${condition.title}`
      );
    }
    mergeSummary = `Merge is conditional on ${mergeBlockers.length} medium finding, coverage/CI warning, or merge condition(s) being addressed.`;
  } else {
    mergeStatus = 'ALLOWED';
    mergeSummary = `No merge-blocking findings; CI is ${pr.ciStatus} and no merge conditions remain.`;
  }
  const merge: GateDecision = { stage: 'MERGE', status: mergeStatus, summary: mergeSummary, blockers: mergeBlockers };

  // ----- DEPLOY -----
  const deployFindings = findings.filter(
    (finding) =>
      finding.blocksStage === 'DEPLOY' && SEVERITY_BLOCKING(finding.severity) && !isMitigated(finding)
  );
  const deployMedium = findings.filter(
    (finding) =>
      finding.blocksStage === 'DEPLOY' && finding.severity === 'medium' && !isMitigated(finding)
  );
  const deployUnmet = conditions.filter((condition) => condition.blocksStage === 'DEPLOY' && !condition.satisfied);
  const deployConfirmedUnmet = deployUnmet.filter((condition) => condition.confirmed);
  const deployBlockers: string[] = [
    ...deployFindings.map((finding) => finding.title),
    ...deployConfirmedUnmet.map((condition) => `Unsatisfied condition: ${condition.title}`),
  ];
  let deployStatus: GateStatus;
  let deploySummary: string;
  if (deployFindings.length > 0 || deployConfirmedUnmet.length > 0) {
    deployStatus = 'BLOCKED';
    deploySummary = `Deploy blocked: ${deployFindings.length} finding(s) and ${deployConfirmedUnmet.length} confirmed unsatisfied condition(s) prevent this artifact from coexisting safely with live versions.`;
  } else if (deployUnmet.length > 0 || deployMedium.length > 0) {
    deployStatus = 'CONDITIONAL';
    for (const condition of deployUnmet) {
      deployBlockers.push(`Draft condition (unconfirmed): ${condition.title}`);
    }
    for (const finding of deployMedium) deployBlockers.push(finding.title);
    deploySummary = `Deploy is conditional on ${deployBlockers.length} unconfirmed draft condition(s) or medium finding(s) being confirmed and satisfied.`;
  } else {
    deployStatus = 'ALLOWED';
    deploySummary = 'Artifact can coexist with live versions, configuration and data.';
  }
  const deploy: GateDecision = { stage: 'DEPLOY', status: deployStatus, summary: deploySummary, blockers: deployBlockers };

  // ----- EXPOSE -----
  const exposeFindings = findings.filter(
    (finding) =>
      finding.blocksStage === 'EXPOSE' && finding.severity !== 'low' && !isMitigated(finding)
  );
  const exposeUnmet = conditions.filter(
    (condition) => condition.blocksStage === 'EXPOSE' && !condition.satisfied && !condition.postRollout
  );
  const exposeBlockers: string[] = [
    ...exposeFindings.map((finding) => finding.title),
    ...exposeUnmet.map((condition) => `Unsatisfied condition: ${condition.title}`),
  ];
  let exposeStatus: GateStatus;
  let exposeSummary: string;
  if (exposeFindings.length > 0 || exposeUnmet.length > 0) {
    exposeStatus = 'BLOCKED';
    exposeSummary =
      mergeStatus === 'ALLOWED'
        ? `Merge can proceed, but exposure is blocked by ${exposeBlockers.length} unmet release condition(s)/finding(s).`
        : `Exposure is blocked by ${exposeBlockers.length} unmet release condition(s)/finding(s), independent of the merge decision.`;
  } else {
    exposeStatus = 'ALLOWED';
    exposeSummary =
      conditions.length > 0
        ? 'All release conditions are confirmed and satisfied; exposure may expand within the agreed scope.'
        : 'No exposure-blocking findings or conditions remain.';
  }
  const expose: GateDecision = { stage: 'EXPOSE', status: exposeStatus, summary: exposeSummary, blockers: exposeBlockers };

  report.gates = { merge, deploy, expose };

  // ----- Risk score -----
  let riskScore = 12;
  for (const finding of findings) {
    if (isMitigated(finding)) continue;
    riskScore += finding.severity === 'critical' ? 24 : finding.severity === 'high' ? 14 : finding.severity === 'medium' ? 7 : 2;
  }
  if (pr.ciStatus === 'failing') riskScore += 12;
  else if (pr.ciStatus === 'pending') riskScore += 4;
  if (report.reversibility === 'irreversible-data') riskScore += 10;
  else if (report.reversibility === 'dual-write-required') riskScore += 6;
  const pendingExposure = conditions.filter(
    (condition) => condition.blocksStage !== 'MERGE' && !condition.satisfied && !condition.postRollout
  ).length;
  riskScore += Math.min(12, pendingExposure * 3);
  report.riskScore = clamp(riskScore, 0, 100);
  report.riskTier =
    report.riskScore >= 80 ? 'CRITICAL' : report.riskScore >= 60 ? 'HIGH' : report.riskScore >= 35 ? 'MEDIUM' : 'LOW';

  // ----- Release checklist -----
  const checklist: ChecklistItem[] = [];

  const apiFinding = findings.find((finding) => finding.category === 'api-contract');
  checklist.push({
    id: 'api-compatibility',
    label: 'API contract compatibility',
    status: !apiFinding ? 'pass' : SEVERITY_BLOCKING(apiFinding.severity) ? 'fail' : 'warn',
    detail: apiFinding
      ? apiFinding.title
      : 'No removed or renamed response fields detected in the diff.',
  });

  const schemaFinding = findings.find((finding) => finding.category === 'schema-migration');
  const hasDatabaseFiles = report.changedFiles.some((file) => file.category === 'database');
  checklist.push({
    id: 'schema-reversibility',
    label: 'Schema migration reversibility',
    status: !schemaFinding ? 'pass' : schemaFinding.severity === 'critical' ? 'fail' : 'warn',
    detail: schemaFinding
      ? `Reversibility is ${report.reversibility}: ${schemaFinding.title}.`
      : hasDatabaseFiles
        ? 'Schema changes are additive and reversible without data loss.'
        : 'No database schema changes in this PR.',
  });

  const testGapFinding = findings.find((finding) => finding.category === 'test-gap');
  const testFiles = report.changedFiles.filter((file) => file.category === 'test');
  const pricingFiles = report.changedFiles.filter((file) => file.category === 'pricing');
  const flakyChecks = pr.flakyChecks ?? [];
  const skippedChecksCount = pr.skippedChecksCount ?? 0;
  const ciHealthNote = [
    flakyChecks.length > 0 ? `Flaky CI retries: ${flakyChecks.join(', ')}.` : '',
    skippedChecksCount > 0 ? `${skippedChecksCount} skipped check run(s).` : '',
  ]
    .filter(Boolean)
    .join(' ');
  checklist.push({
    id: 'test-coverage',
    label: pricingFiles.length > 0 ? 'Pricing regression coverage' : 'Test coverage on changed code',
    status: testGapFinding ? (SEVERITY_BLOCKING(testGapFinding.severity) ? 'fail' : 'warn') : 'pass',
    detail:
      (testGapFinding
        ? testGapFinding.title
        : pricingFiles.length > 0
          ? `${testFiles.length} test file(s) cover rounding, expired coupons, currency precision, concurrency and the 500 path.`
          : testFiles.length > 0
            ? `${testFiles.length} test file(s) updated alongside the change.`
            : 'No test files changed in this PR.') + (ciHealthNote ? ` ${ciHealthNote}` : ''),
  });

  const flagFinding = findings.find((finding) => finding.category === 'feature-flag');
  const flagStatus: ChecklistItem['status'] = flagFinding
    ? flagFinding.id.includes('off-verified')
      ? 'pass'
      : flagFinding.id.includes('default-on')
        ? 'fail'
        : 'warn'
    : 'warn';
  checklist.push({
    id: 'feature-flag-default-off',
    label: 'Feature flag defaults off',
    status: flagStatus,
    detail: flagFinding
      ? flagFinding.title
      : 'No feature flag detected; deploy and exposure cannot be separated from the artifact.',
  });

  const failedChecks = pr.ciChecks.filter((check) => FAILED_CHECK_CONCLUSIONS.has(check.conclusion.toLowerCase()));
  const ciHasRetryOrSkipWarning = flakyChecks.length > 0 || skippedChecksCount > 0;
  checklist.push({
    id: 'ci-status',
    label: 'CI status',
    status:
      pr.ciStatus === 'failing'
        ? 'fail'
        : pr.ciStatus === 'passing' && !ciHasRetryOrSkipWarning
          ? 'pass'
          : 'warn',
    detail:
      (pr.ciStatus === 'passing'
        ? `${pr.ciChecks.length} reported check(s) passing.`
        : pr.ciStatus === 'failing'
          ? `Failing checks: ${failedChecks.map((check) => check.name).join(', ') || 'see CI log'}.`
          : `CI is ${pr.ciStatus}; treat missing integration data as unknown.`) +
      (ciHealthNote ? ` ${ciHealthNote}` : ''),
  });

  // Post-rollout obligations (feature-flag sunset) are tracked separately from pre-exposure blockers.
  const blockingConditions = conditions.filter((condition) => !condition.postRollout);
  const postRolloutConditions = conditions.filter((condition) => condition.postRollout);
  const satisfiedCount = blockingConditions.filter((condition) => condition.satisfied).length;
  const unsatisfied = blockingConditions.filter((condition) => !condition.satisfied);
  const postRolloutOpen = postRolloutConditions.filter((condition) => !condition.satisfied).length;
  checklist.push({
    id: 'release-conditions',
    label: 'Release conditions confirmed & satisfied',
    status:
      blockingConditions.length === 0
        ? 'pass'
        : satisfiedCount === blockingConditions.length
          ? 'pass'
          : 'fail',
    detail:
      blockingConditions.length === 0
        ? postRolloutConditions.length > 0
          ? `No blocking release conditions outstanding; ${postRolloutOpen} post-rollout cleanup obligation(s) tracked.`
          : 'No conditional release requirements outstanding.'
        : unsatisfied.length === 0
          ? `All ${blockingConditions.length} blocking release condition(s) are satisfied.` +
            (postRolloutOpen > 0 ? ` ${postRolloutOpen} post-rollout cleanup obligation(s) still open.` : '')
          : `${unsatisfied.length} of ${blockingConditions.length} condition(s) unsatisfied (${[...new Set(unsatisfied.map((condition) => condition.blocksStage))].join(', ')}).`,
  });

  const reversibilityCopy: Record<AnalysisReport['reversibility'], { status: ChecklistItem['status']; detail: string }> = {
    'instant-flag': {
      status: 'pass',
      detail: 'A default-off flag restores legacy behaviour without redeploying.',
    },
    'app-revert': {
      status: 'pass',
      detail: 'Reverting the application artifact restores prior behaviour.',
    },
    'dual-write-required': {
      status: 'warn',
      detail: 'Mixed-version readers and writers must coexist; dual-write and backfill are required before cutover.',
    },
    'irreversible-data': {
      status: 'fail',
      detail: 'Dropped data cannot be restored by an application revert; an approved restore or forward-repair plan is required.',
    },
  };
  checklist.push({
    id: 'rollback-plan',
    label: 'Rollback strategy',
    status: reversibilityCopy[report.reversibility].status,
    detail: reversibilityCopy[report.reversibility].detail,
  });

  const liveIncidents = report.incidents.filter((incident) => incident.source === 'jira-live');
  const hasOverlapFinding = findings.some((finding) => finding.category === 'incident-overlap');
  checklist.push({
    id: 'incident-regression-check',
    label: 'Historical incident regression checks',
    status: liveIncidents.length === 0 ? 'unknown' : hasOverlapFinding ? 'warn' : 'pass',
    detail:
      liveIncidents.length === 0
        ? 'No Jira incidents matched yet — click "Seed Demo Incidents" to compare this PR against past failures.'
        : `${liveIncidents.length} historical incident(s) matched: ${liveIncidents.map((incident) => incident.jiraKey).join(', ')}. Required regression checks are attached.`,
  });

  report.checklist = checklist;
  return report;
}

function computeReversibility(
  schema: SchemaReport | null,
  flag: FeatureFlagReport
): AnalysisReport['reversibility'] {
  if (schema?.destructive) return 'irreversible-data';
  if (schema) return 'dual-write-required';
  if (flag.flagKey && flag.defaultOff) return 'instant-flag';
  return 'app-revert';
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Deterministic, pure analysis of a pull request snapshot. No network or Forge
 * APIs are touched, so it runs identically inside Forge, tests and local dev.
 */
export function analyzePullRequest(input: AnalyzeInput): AnalysisReport {
  const snapshot = input.snapshot;
  const now = input.now ?? new Date().toISOString();
  const pr = { ...snapshot.pr };

  // Normalise comments: merge reviews + issue comments, dedupe, flag conditional language.
  const mergedComments = [...snapshot.reviews, ...snapshot.comments];
  const seenComments = new Set<string>();
  const commentsAll: ReviewCommentExcerpt[] = [];
  for (const comment of mergedComments) {
    const key = comment.url || `${comment.author}:${comment.createdAt}:${comment.body.slice(0, 48)}`;
    if (seenComments.has(key)) continue;
    seenComments.add(key);
    commentsAll.push({ ...comment, flaggedAsConditional: isConditionalText(comment.body) });
  }
  commentsAll.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  // Keep empty-body APPROVED reviews in commentsAll for stale/rubber-stamp detection,
  // but do not surface blank entries in the review excerpt list shown by the UI.
  // Bound stored reviewComments & patch previews to stay well under Forge KVS limits.
  const reviewComments = commentsAll
    .filter((comment) => comment.body.trim().length > 0)
    .slice(0, 25)
    .map((comment) => ({
      ...comment,
      body: comment.body.length > 1200 ? `${comment.body.slice(0, 1199).trimEnd()}…` : comment.body,
    }));

  const rawFiles = snapshot.files.map((file) => ({ ...file }));
  const changedFiles: ChangedFileSummary[] = rawFiles.map((file) => ({
    filename: file.filename,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    category: classifyFile(file.filename, file.patch),
    patchPreview: file.patch.slice(0, 1500),
  }));

  const corpusForOwner = `${pr.title} ${pr.body} ${rawFiles.map((file) => file.filename).join(' ')}`;
  const owner = inferOwner(pr.repo, corpusForOwner);

  const manifestClients = snapshot.serviceGraph?.clients ?? [];
  const demoConsumerHay = [
    pr.repo,
    pr.title,
    pr.body,
    ...rawFiles.map((file) => `${file.filename} ${file.patch.slice(0, 600)}`),
    ...commentsAll.map((comment) => comment.body),
  ]
    .join(' ')
    .toLowerCase();
  const isCheckoutMobileContract =
    /\b(checkout|quote|quoteresponse|ghostdeploy-demo-shop)\b/.test(demoConsumerHay) &&
    /\b(android|ios|mobile|quoteresponse|\/quote)\b/.test(demoConsumerHay);
  const inferredClients =
    manifestClients.length > 0
      ? manifestClients.map((client) => `${client.label} ${client.version}`)
      : isCheckoutMobileContract
        ? ['Android v4.2', 'iOS v5.1', 'Partner Checkout API v2']
        : [];

  const pricing = detectPricing(rawFiles);
  const schema = detectSchemaChanges(rawFiles);
  const flag = detectFeatureFlag(rawFiles, commentsAll, pricing);
  const breaking = detectBreakingApiChanges(rawFiles, inferredClients);

  const ctx: AnalysisContext = {
    snapshot,
    pr,
    now,
    owner,
    changedFiles,
    rawFiles,
    pricing,
    schema,
    breaking,
    flag,
    reviewComments,
    commentsAll,
  };

  const findings = buildFindings(ctx);

  // Historical incident matching from Jira context.
  const prCorpus = [
    pr.title,
    pr.body,
    rawFiles.map((file) => file.filename.replace(/[/._-]+/g, ' ')).join(' '),
    breaking?.affectedClients.join(' ') ?? '',
    findings.map((finding) => `${finding.title} ${finding.description} ${finding.recommendation}`).join(' '),
    commentsAll.map((comment) => comment.body).join(' '),
  ].join(' ');
  const incidents = buildIncidents(prCorpus, input.jiraIssues ?? [], pr.url);

  const topLiveIncident = incidents.find((incident) => incident.source === 'jira-live');
  if (topLiveIncident) {
    findings.push({
      id: `finding-incident-${slug(topLiveIncident.jiraKey)}`,
      category: 'incident-overlap',
      severity: 'medium',
      title: `Historical incident overlap: ${topLiveIncident.jiraKey} — ${truncate(topLiveIncident.summary, 72)}`,
      description: `${topLiveIncident.matchedReason} This PR touches the same risk area and needs the regression check evidenced before exposure.`,
      whyItMatters:
        'A similar change previously caused a production incident; the same failure mode is likely unless the historical regression check is replayed.',
      evidence: truncate(`${topLiveIncident.jiraKey} (${topLiveIncident.priority}, ${topLiveIncident.status}) · overlap ${topLiveIncident.overlapScore}/100`, 240),
      blocksStage: 'MERGE',
      owner,
      recommendation: topLiveIncident.requiredRegressionCheck,
      confidence: 'inferred',
      linkedJiraKey: topLiveIncident.jiraKey,
    });
  }

  const conditions = buildConditions(ctx, findings, incidents);
  const blastRadius = buildBlastRadius(ctx, findings);
  if (input.snapshot.callers) blastRadius.callers = input.snapshot.callers;
  const { plans, combined, recommendedId } = buildRolloutPlans(ctx, findings, conditions);

  const selectedPlanId = plans.some((plan) => plan.id === input.selectedRolloutPlanId)
    ? input.selectedRolloutPlanId!
    : recommendedId;

  const report: AnalysisReport = {
    reportId: input.reportId ?? `gd-${pr.owner.toLowerCase()}-${pr.repo.toLowerCase()}-${pr.number}-${stableHash(`${pr.url}:${pr.headSha}`)}`,
    analyzedAt: now,
    jiraContext: input.jiraContext ?? { isProjectPage: false },
    pr,
    gates: {
      merge: emptyGate('MERGE'),
      deploy: emptyGate('DEPLOY'),
      expose: emptyGate('EXPOSE'),
    },
    riskScore: 0,
    riskTier: 'LOW',
    reversibility: computeReversibility(schema, flag),
    checklist: [],
    changedFiles,
    blastRadius,
    findings,
    conditions,
    incidents,
    rolloutPlans: plans,
    combinedRolloutSequence: combined,
    selectedRolloutPlanId: selectedPlanId,
    reviewComments,
    createdTasks: input.createdTasks ? input.createdTasks.map((task) => ({ ...task })) : [],
  };

  return recomputeGates(report);
}

