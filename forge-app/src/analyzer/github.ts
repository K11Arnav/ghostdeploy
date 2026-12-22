import { readCallers } from './callers';
import type { BlastEdge, BlastNode, PullRequestSummary, ReviewCommentExcerpt } from '../shared/types';
import { getFallbackPrSnapshot, type PrSnapshot, type RawPullRequestFile, type ServiceGraphManifest } from './presets';

export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
  url: string;
}

const GITHUB_HEADERS: Record<string, string> = {
  'User-Agent': 'GhostDeploy-Forge-App',
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
};

const API_BASE = 'https://api.github.com';
const RAW_BASE = 'https://raw.githubusercontent.com';
const GITHUB_API_TIMEOUT_MS = 8000;
const GITHUB_RAW_TIMEOUT_MS = 5000;

const FAILED_CONCLUSIONS = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale']);
const PENDING_CONCLUSIONS = new Set(['', 'pending', 'queued', 'in_progress', 'waiting', 'requested']);

/**
 * Parses either a full GitHub pull request URL (optionally with trailing path/query)
 * or the shorthand `owner/repo#number`.
 */
export function parsePullRequestInput(input: string): PullRequestRef | null {
  const trimmed = (input ?? '').trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i
  );
  if (urlMatch) {
    const owner = urlMatch[1];
    const repo = urlMatch[2];
    const number = Number(urlMatch[3]);
    if (!owner || !repo || !Number.isFinite(number) || number <= 0) return null;
    return {
      owner,
      repo,
      number,
      url: `https://github.com/${owner}/${repo}/pull/${number}`,
    };
  }

  const shortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/);
  if (shortMatch) {
    const owner = shortMatch[1];
    const repo = shortMatch[2];
    const number = Number(shortMatch[3]);
    if (!Number.isFinite(number) || number <= 0) return null;
    return {
      owner,
      repo,
      number,
      url: `https://github.com/${owner}/${repo}/pull/${number}`,
    };
  }

  return null;
}

class GitHubFetchError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly rateLimited: boolean,
    readonly timedOut = false
  ) {
    super(message);
    this.name = 'GitHubFetchError';
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function githubGetJson<T>(path: string, allowNotFound = false): Promise<T | null> {
  let response: Response;
  try {
    response = await fetchWithTimeout(`${API_BASE}${path}`, { headers: GITHUB_HEADERS }, GITHUB_API_TIMEOUT_MS);
  } catch (error) {
    const err = error as { name?: string; message?: string };
    const timedOut = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    const message = timedOut
      ? `GitHub API request timed out after ${GITHUB_API_TIMEOUT_MS}ms for ${path}`
      : `GitHub request failed: ${err?.message ?? String(error)}`;
    throw new GitHubFetchError(message, 0, false, timedOut);
  }

  if (response.status === 404 && allowNotFound) {
    return null;
  }

  if (!response.ok) {
    const remaining = response.headers.get('x-ratelimit-remaining');
    let detail = '';
    try {
      const body = (await response.json()) as { message?: string };
      detail = body?.message ? ` (${body.message})` : '';
    } catch {
      // Ignore non-JSON error bodies.
    }
    const rateLimited =
      response.status === 429 ||
      (response.status === 403 &&
        (remaining === '0' || response.headers.has('retry-after') || /rate limit/i.test(detail)));
    throw new GitHubFetchError(`GitHub API ${response.status} for ${path}${detail}`, response.status, rateLimited);
  }

  return (await response.json()) as T;
}

interface GhUser {
  login?: string;
}

interface GhPullRequest {
  html_url?: string;
  number?: number;
  title?: string;
  body?: string | null;
  state?: string;
  merged?: boolean;
  merged_at?: string | null;
  user?: GhUser;
  head?: { sha?: string; ref?: string };
  base?: { ref?: string };
  changed_files?: number;
  additions?: number;
  deletions?: number;
}

interface GhFile {
  filename?: string;
  status?: string;
  additions?: number;
  deletions?: number;
  patch?: string;
}

interface GhReview {
  user?: GhUser;
  state?: string;
  body?: string | null;
  html_url?: string;
  submitted_at?: string;
  commit_id?: string;
}

interface GhIssueComment {
  user?: GhUser;
  body?: string | null;
  html_url?: string;
  created_at?: string;
}

interface GhCheckRun {
  head_sha?: string;
  app?: { slug?: string };
  output?: { annotations_count?: number };
  id?: number;
  name?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string;
  started_at?: string | null;
  completed_at?: string | null;
}

interface GhCheckRunsResponse {
  total_count?: number;
  check_runs?: GhCheckRun[];
}

const FLAKY_FAILURE_CONCLUSIONS = new Set(['failure', 'timed_out', 'cancelled']);

function summarizeChecks(runs: GhCheckRun[]): {
  ciStatus: PullRequestSummary['ciStatus'];
  ciChecks: PullRequestSummary['ciChecks'];
  flakyChecks: string[];
  skippedChecksCount: number;
} {
  const normalized = runs.map((run) => ({
    id: typeof run.id === 'number' ? run.id : -1,
    name: run.name ?? 'check',
    conclusion: (run.conclusion ?? run.status ?? 'unknown').toLowerCase(),
    url: run.html_url,
    timestamp: run.completed_at ?? run.started_at ?? '',
  }));

  // Detect retried checks across ALL runs returned by `filter=all`: a single check
  // name appears in multiple runs where at least one attempt failed/timed out/cancelled
  // and another succeeded.
  const conclusionsByName = new Map<string, Set<string>>();
  const latestByName = new Map<string, (typeof normalized)[number]>();
  for (const check of normalized) {
    const bucket = conclusionsByName.get(check.name) ?? new Set<string>();
    bucket.add(check.conclusion);
    conclusionsByName.set(check.name, bucket);

    const existing = latestByName.get(check.name);
    if (!existing) {
      latestByName.set(check.name, check);
    } else if (check.timestamp && existing.timestamp && check.timestamp !== existing.timestamp) {
      if (check.timestamp > existing.timestamp) latestByName.set(check.name, check);
    } else if (check.id >= 0 && existing.id >= 0 && check.id !== existing.id) {
      if (check.id > existing.id) latestByName.set(check.name, check);
    } else {
      latestByName.set(check.name, check);
    }
  }

  const flakyChecks: string[] = [];
  for (const [name, conclusions] of conclusionsByName) {
    const hadFailure = [...conclusions].some((conclusion) => FLAKY_FAILURE_CONCLUSIONS.has(conclusion));
    const hadSuccess = conclusions.has('success');
    if (hadFailure && hadSuccess) flakyChecks.push(name);
  }

  // Compute overall CI status and displayed check list from the latest run per check name
  // so a retried check that subsequently passed does not falsely report CI as failing.
  const latestRuns = [...latestByName.values()].map(({ name, conclusion, url }) => ({ name, conclusion, url }));

  const hasFailure = latestRuns.some((c) => FAILED_CONCLUSIONS.has(c.conclusion));
  const hasPending = latestRuns.some((c) => PENDING_CONCLUSIONS.has(c.conclusion));
  const hasSuccess = latestRuns.some((c) => c.conclusion === 'success' || c.conclusion === 'neutral');

  let ciStatus: PullRequestSummary['ciStatus'] = 'unknown';
  if (hasFailure) ciStatus = 'failing';
  else if (hasPending) ciStatus = 'pending';
  else if (hasSuccess) ciStatus = 'passing';

  const skippedChecksCount = latestRuns.filter((c) => c.conclusion === 'skipped').length;

  const meaningful = latestRuns.filter((c) => c.conclusion !== 'skipped');
  const ciChecks = (meaningful.length > 0 ? meaningful : latestRuns).slice(0, 12);

  return { ciStatus, ciChecks, flakyChecks, skippedChecksCount };
}

function toReviewExcerpt(review: GhReview): ReviewCommentExcerpt | null {
  const body = (review.body ?? '').trim();
  const state = (review.state ?? 'COMMENTED').toUpperCase();
  // Keep empty-body approvals so stale-approval and rubber-stamp checks can see them.
  if (!body && state !== 'APPROVED') return null;
  return {
    author: review.user?.login ?? 'unknown',
    state,
    body,
    url: review.html_url ?? '',
    createdAt: review.submitted_at ?? new Date().toISOString(),
    flaggedAsConditional: false,
    ...(review.commit_id ? { commitId: review.commit_id } : {}),
  };
}

function toIssueCommentExcerpt(comment: GhIssueComment): ReviewCommentExcerpt | null {
  const body = (comment.body ?? '').trim();
  if (!body) return null;
  return {
    author: comment.user?.login ?? 'unknown',
    state: 'COMMENTED',
    body,
    url: comment.html_url ?? '',
    createdAt: comment.created_at ?? new Date().toISOString(),
    flaggedAsConditional: false,
  };
}

interface RawRepoConsumerEntry {
  id?: string;
  label?: string;
  kind?: 'service' | 'client' | 'database' | 'worker';
  owner?: string;
  version?: string;
  dependsOn?: string[];
  paths?: string[];
  affectedFiles?: string[];
  evidence?: string;
  source?: string;
  reason?: string;
}

interface RawRepoServiceEntry {
  id: string;
  label?: string;
  kind?: 'changed' | 'service' | 'client' | 'database' | 'worker';
  owner?: string;
  paths?: string[];
  affectedFiles?: string[];
  reason?: string;
  consumers?: Array<string | RawRepoConsumerEntry>;
}

function normalizeManifestPaths(...lists: Array<unknown>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const cleaned = item.trim().replace(/^\.\/+/, '').replace(/^\/+/, '');
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
}

function formatManifestLabel(id: string): string {
  return id
    .split(/[/._-]+/)
    .filter(Boolean)
    .map((part) => (part === 'api' || part === 'db' || part === 'etl' ? part.toUpperCase() : part[0]?.toUpperCase() + part.slice(1)))
    .join(' ');
}

function isClientLike(id: string): boolean {
  return /android|ios|mobile|web|frontend|client|toolbar|browser/i.test(id);
}

function isWorkerLike(id: string): boolean {
  return /worker|job|etl|renewal|cron|batch/i.test(id);
}

function normalizeServiceGraphManifest(raw: Record<string, unknown>): ServiceGraphManifest {
  if (Array.isArray(raw.nodes) || Array.isArray(raw.edges) || Array.isArray(raw.clients)) {
    const manifest = raw as ServiceGraphManifest;
    if (Array.isArray(raw.nodes)) {
      const normalizedNodes = (raw.nodes as Array<BlastNode & { paths?: string[] }>).map((node) => {
        const mergedPaths = normalizeManifestPaths(node.affectedFiles, node.paths);
        return mergedPaths.length > 0 ? { ...node, affectedFiles: mergedPaths } : { ...node };
      });
      return { ...manifest, nodes: normalizedNodes };
    }
    return manifest;
  }
  const services = Array.isArray(raw.services) ? (raw.services as RawRepoServiceEntry[]) : [];
  const topConsumers = Array.isArray(raw.consumers)
    ? (raw.consumers as Array<string | RawRepoConsumerEntry>)
    : [];
  if (services.length === 0 && topConsumers.length === 0) return raw as ServiceGraphManifest;

  const autoGenerated = raw.autoGenerated === true;
  const edgeConfidence: BlastEdge['confidence'] = autoGenerated ? 'inferred' : 'confirmed';
  const serviceById = new Map<string, RawRepoServiceEntry>();
  for (const svc of services) {
    if (svc && typeof svc.id === 'string') serviceById.set(svc.id, svc);
  }

  const nodes: BlastNode[] = [];
  const edges: BlastEdge[] = [];
  const clients: NonNullable<ServiceGraphManifest['clients']> = [];
  const seenNodes = new Set<string>();
  const seenEdges = new Set<string>();

  // Pre-create all declared services so consumer references to declared services
  // never produce duplicate or mis-tiered nodes.
  for (const svc of services) {
    if (!svc || typeof svc.id !== 'string' || seenNodes.has(svc.id)) continue;
    seenNodes.add(svc.id);
    const kind: BlastNode['kind'] =
      svc.kind === 'database' || svc.kind === 'service' || svc.kind === 'client' || svc.kind === 'worker'
        ? svc.kind
        : /db|database|sql/i.test(svc.id)
          ? 'database'
          : 'changed';
    const svcPaths = normalizeManifestPaths(svc.affectedFiles, svc.paths);
    nodes.push({
      id: svc.id,
      label: svc.label ?? formatManifestLabel(svc.id),
      kind,
      owner: svc.owner ?? 'Engineering',
      risk: svc.kind === 'client' ? 'critical' : 'high',
      tier: 0,
      reason: svc.reason ?? `Declared in .ghostdeploy.json (${svcPaths.join(', ') || svc.id})`,
      affectedFiles: svcPaths,
    });
  }

  const normalizeConsumer = (consumer: string | RawRepoConsumerEntry, fallbackSvcId?: string): RawRepoConsumerEntry => {
    if (typeof consumer === 'string') {
      return { id: consumer, dependsOn: fallbackSvcId ? [fallbackSvcId] : [] };
    }
    return {
      ...consumer,
      dependsOn: consumer.dependsOn && consumer.dependsOn.length > 0 ? consumer.dependsOn : fallbackSvcId ? [fallbackSvcId] : [],
    };
  };

  const ensureConsumerNode = (entry: RawRepoConsumerEntry, ownerFallback: string): void => {
    const id = entry.id;
    if (!id) return;
    const kind: BlastNode['kind'] =
      entry.kind === 'database'
        ? 'database'
        : entry.kind === 'client'
          ? 'client'
          : entry.kind === 'worker'
            ? 'worker'
            : isClientLike(id) && !isWorkerLike(id)
              ? 'client'
              : isWorkerLike(id)
                ? 'worker'
                : 'service';
    const consumerPaths = normalizeManifestPaths(entry.affectedFiles, entry.paths);
    if (!seenNodes.has(id)) {
      seenNodes.add(id);
      nodes.push({
        id,
        label: entry.label ?? formatManifestLabel(id),
        kind,
        owner: entry.owner ?? ownerFallback,
        risk: kind === 'client' ? 'critical' : kind === 'worker' ? 'medium' : 'high',
        tier: serviceById.has(id) ? 1 : kind === 'client' || kind === 'worker' ? 2 : 1,
        reason:
          entry.reason ??
          entry.evidence ??
          `Consumes ${formatManifestLabel(entry.dependsOn?.[0] ?? 'service')} per .ghostdeploy.json`,
        ...(consumerPaths.length > 0 ? { affectedFiles: consumerPaths } : {}),
      });
    } else if (consumerPaths.length > 0) {
      const existingNode = nodes.find((node) => node.id === id);
      if (existingNode) {
        existingNode.affectedFiles = normalizeManifestPaths(existingNode.affectedFiles, consumerPaths);
      }
    }
    if (kind === 'client') {
      const existing = clients.find((client) => client.id === id);
      if (existing) {
        for (const dep of entry.dependsOn ?? []) {
          if (!existing.dependsOn) existing.dependsOn = [];
          if (!existing.dependsOn.includes(dep)) existing.dependsOn.push(dep);
        }
      } else {
        const verMatch = id.match(/v\d+(?:\.\d+)*/i);
        clients.push({
          id,
          label: entry.label ?? formatManifestLabel(id),
          owner: entry.owner ?? ownerFallback,
          version: entry.version ?? (verMatch ? verMatch[0] : 'live'),
          dependsOn: [...(entry.dependsOn ?? [])],
        });
      }
    }
  };

  const addConsumerEdges = (entry: RawRepoConsumerEntry): void => {
    if (!entry.id) return;
    for (const dep of entry.dependsOn ?? []) {
      const key = `${dep}->${entry.id}`;
      if (dep === entry.id || seenEdges.has(key)) continue;
      seenEdges.add(key);
      edges.push({
        from: dep,
        to: entry.id,
        label: entry.kind === 'client' ? 'API contract' : 'depends on',
        confidence: edgeConfidence,
        source: entry.source ?? entry.evidence ?? '.ghostdeploy.json',
      });
    }
  };

  for (const svc of services) {
    if (!svc || typeof svc.id !== 'string') continue;
    for (const rawConsumer of svc.consumers ?? []) {
      const entry = normalizeConsumer(rawConsumer, svc.id);
      if (!entry.id) continue;
      ensureConsumerNode(entry, serviceById.get(entry.id)?.owner ?? 'Downstream Owner');
      addConsumerEdges(entry);
    }
  }

  for (const rawConsumer of topConsumers) {
    const entry = normalizeConsumer(rawConsumer);
    if (!entry.id) continue;
    ensureConsumerNode(entry, serviceById.get(entry.id)?.owner ?? 'Downstream Owner');
    addConsumerEdges(entry);
  }

  return {
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : autoGenerated ? undefined : new Date().toISOString().slice(0, 10),
    nodes,
    edges,
    clients,
    autoDiscovered: autoGenerated ? true : undefined,
    provenance: typeof raw.provenance === 'string' ? raw.provenance : undefined,
  };
}

// ---------------------------------------------------------------------------
// Zero-rate-limit repo topology discovery (raw.githubusercontent.com)
// ---------------------------------------------------------------------------

export interface RepoMetadataFiles {
  codeowners?: string | null;
  codeownersPath?: string;
  packageJson?: string | null;
  pnpmWorkspace?: string | null;
  dockerCompose?: string | null;
  composePath?: string;
  goMod?: string | null;
}

export interface PortableGhostDeployConsumer {
  id: string;
  label: string;
  kind: 'service' | 'client' | 'worker';
  owner: string;
  dependsOn: string[];
  evidence: string;
}

export interface PortableGhostDeployManifest {
  repo: string;
  autoGenerated: boolean;
  discoveredFrom: string[];
  services: Array<{
    id: string;
    label: string;
    owner: string;
    paths: string[];
    consumers: string[];
  }>;
  owners: Record<string, string>;
  consumers: PortableGhostDeployConsumer[];
}

export interface SynthesizeRepoManifestInput {
  owner: string;
  repo: string;
  headSha: string;
  files: RawPullRequestFile[];
  rawMetadata: RepoMetadataFiles;
}

interface CodeOwnerRule {
  pattern: string;
  regex: RegExp;
  owners: string[];
}

function escapeRegexChar(char: string): string {
  return /[.*+?^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

function codeownersPatternToRegex(pattern: string): RegExp | null {
  let p = pattern.trim();
  if (!p || p.startsWith('[') || p.startsWith('!')) return null;
  if (p === '*') return /.*/;
  const anchored = p.startsWith('/');
  if (anchored) p = p.slice(1);
  const dirOnly = p.endsWith('/');
  if (dirOnly) p = p.replace(/\/+$/, '');
  if (!p) return null;

  let body = '';
  for (let i = 0; i < p.length; i += 1) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        body += '.*';
        i += 1;
        if (p[i + 1] === '/') i += 1;
      } else {
        body += '[^/]*';
      }
    } else if (ch === '?') {
      body += '[^/]';
    } else {
      body += escapeRegexChar(ch);
    }
  }
  const directoryLike = dirOnly || (!p.includes('.') && !p.includes('*') && !p.includes('?'));
  if (directoryLike) body += '(?:/.*)?';
  const prefix = anchored || p.includes('/') ? '^' : '(?:^|/)';
  try {
    return new RegExp(`${prefix}${body}$`);
  } catch {
    return null;
  }
}

function parseCodeowners(raw: string): CodeOwnerRule[] {
  const rules: CodeOwnerRule[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line || line.startsWith('[')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const pattern = parts[0];
    const owners = parts.slice(1).filter((token) => token.length > 0 && !token.startsWith('['));
    if (owners.length === 0) continue;
    const regex = codeownersPatternToRegex(pattern);
    if (regex) rules.push({ pattern, regex, owners });
  }
  return rules;
}

function matchCodeowners(filePath: string, rules: CodeOwnerRule[]): string[] {
  const normalized = filePath.replace(/^\/+/, '');
  let matched: string[] = [];
  for (const rule of rules) {
    if (rule.regex.test(normalized)) matched = rule.owners;
  }
  return matched;
}

function fallbackDomainOwner(text: string): string {
  const lower = text.toLowerCase();
  if (/pricing|billing|invoice|payment|checkout|quote|cart|order|discount|tax|currency/.test(lower)) return 'checkout-platform';
  if (/(^|\/)(migrations?|database|db|schema|sql)(\/|$)|\.sql$/.test(lower)) return 'data-platform';
  if (/feature[-_]?flag|featuremgmt|openfeature|toggle|flags?/.test(lower)) return 'platform-config';
  if (/dashboard|publicdash|sharing|share/.test(lower)) return 'dashboards-squad';
  if (/(^|\/)(public\/app|ui|web|frontend|apps\/web|apps\/mobile|components?)(\/|$)|\.(tsx|jsx|vue|svelte)$/.test(lower)) return 'web-frontend';
  if (/(^|\/)(api|routes?|controllers?|handlers?|contracts?|openapi|graphql)(\/|$)/.test(lower)) return 'api-platform';
  if (/(^|\/)(infra|ops|deploy|docker|k8s|terraform|\.github)(\/|$)/.test(lower)) return 'platform-infra';
  if (/(^|\/)(docs?|readme|mkdocs)(\/|$)|\.md$/.test(lower)) return 'docs-team';
  return 'service-owners';
}

function resolveOwnerForModule(
  modulePath: string,
  files: string[],
  rules: CodeOwnerRule[],
  repo: string
): { owner: string; fromCodeowners: boolean } {
  if (rules.length > 0) {
    const counts = new Map<string, number>();
    const order: string[] = [];
    for (const file of [...files, modulePath]) {
      const owners = matchCodeowners(file, rules);
      if (owners.length === 0) continue;
      const primary = owners.find((owner) => owner.startsWith('@')) ?? owners[0];
      if (!counts.has(primary)) order.push(primary);
      counts.set(primary, (counts.get(primary) ?? 0) + 1);
    }
    if (order.length > 0) {
      let best = order[0];
      let bestCount = counts.get(best) ?? 0;
      for (const candidate of order) {
        const count = counts.get(candidate) ?? 0;
        if (count > bestCount) {
          best = candidate;
          bestCount = count;
        }
      }
      return { owner: best, fromCodeowners: true };
    }
  }
  return {
    owner: fallbackDomainOwner(`${modulePath} ${files.join(' ')} ${repo}`),
    fromCodeowners: false,
  };
}

interface ParsedPackageJson {
  name?: string;
  workspaces: string[];
  dependencies: string[];
  frameworks: string[];
}

function parsePackageJson(raw?: string | null): ParsedPackageJson | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const workspacesRaw = Array.isArray(parsed.workspaces)
      ? parsed.workspaces
      : parsed.workspaces && typeof parsed.workspaces === 'object' && Array.isArray((parsed.workspaces as { packages?: unknown }).packages)
        ? (parsed.workspaces as { packages: unknown[] }).packages
        : [];
    const workspaces = workspacesRaw.filter((item): item is string => typeof item === 'string');
    const deps = new Set<string>();
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const block = parsed[key];
      if (block && typeof block === 'object' && !Array.isArray(block)) {
        for (const dep of Object.keys(block as Record<string, unknown>)) deps.add(dep);
      }
    }
    return {
      name: typeof parsed.name === 'string' ? parsed.name : undefined,
      workspaces,
      dependencies: [...deps],
      frameworks: [...deps].filter((dep) =>
        /^(react|next|vue|nuxt|svelte|express|fastify|koa|@nestjs\/|@grafana\/)/i.test(dep)
      ),
    };
  } catch {
    return null;
  }
}

function parseWorkspacePatterns(raw: string): string[] {
  const patterns: string[] = [];
  let inPackages = false;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^packages\s*:/.test(trimmed)) {
      const inline = trimmed.match(/^packages\s*:\s*\[(.*)\]\s*$/);
      if (inline) {
        for (const match of inline[1].matchAll(/['"]([^'"]+)['"]/g)) patterns.push(match[1]);
        inPackages = false;
      } else {
        inPackages = true;
      }
      continue;
    }
    if (inPackages) {
      if (!/^\s/.test(line) && !trimmed.startsWith('-')) {
        inPackages = false;
        continue;
      }
      const item = trimmed.match(/^-\s*['"]?([^'"\s#]+)['"]?/);
      if (item) patterns.push(item[1]);
    }
  }
  return patterns;
}

interface ComposeServiceInfo {
  name: string;
  dependsOn: string[];
  image?: string;
}

function parseDockerCompose(raw?: string | null): ComposeServiceInfo[] {
  if (!raw) return [];
  const services: ComposeServiceInfo[] = [];
  const lines = raw.split(/\r?\n/);
  let inServices = false;
  let servicesIndent = 0;
  let serviceIndent = -1;
  let current: ComposeServiceInfo | null = null;
  let dependsMode: 'none' | 'list' | 'map' | 'detect' = 'none';
  let dependsIndent = -1;
  let dependsEntryIndent = -1;

  const finishDepends = (): void => {
    dependsMode = 'none';
    dependsIndent = -1;
    dependsEntryIndent = -1;
  };

  for (const rawLine of lines) {
    const expanded = rawLine.replace(/\t/g, '  ');
    const trimmed = expanded.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = expanded.length - expanded.trimStart().length;

    if (!inServices) {
      if (/^services\s*:\s*(?:#.*)?$/.test(trimmed)) {
        inServices = true;
        servicesIndent = indent;
        serviceIndent = -1;
        current = null;
        finishDepends();
      }
      continue;
    }

    if (indent <= servicesIndent) {
      inServices = false;
      current = null;
      finishDepends();
      continue;
    }

    if (serviceIndent === -1) serviceIndent = indent;

    if (dependsMode !== 'none') {
      if (indent <= dependsIndent) {
        finishDepends();
      } else {
        if (dependsMode === 'detect') {
          if (trimmed.startsWith('-')) {
            dependsMode = 'list';
            const listItem = trimmed.match(/^-\s*['"]?([A-Za-z0-9_.-]+)['"]?/);
            if (listItem && current) current.dependsOn.push(listItem[1]);
          } else {
            dependsMode = 'map';
            dependsEntryIndent = indent;
            const keyMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*(?:#.*)?$/);
            if (keyMatch && current) current.dependsOn.push(keyMatch[1]);
          }
        } else if (dependsMode === 'list') {
          const listItem = trimmed.match(/^-\s*['"]?([A-Za-z0-9_.-]+)['"]?/);
          if (listItem && current) current.dependsOn.push(listItem[1]);
        } else if (dependsMode === 'map' && indent === dependsEntryIndent) {
          const keyMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*(?:#.*)?$/);
          if (keyMatch && current) current.dependsOn.push(keyMatch[1]);
        }
        continue;
      }
    }

    if (indent === serviceIndent) {
      const nameMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*(?:#.*)?$/);
      if (nameMatch) {
        current = { name: nameMatch[1], dependsOn: [] };
        services.push(current);
      } else {
        current = null;
      }
      continue;
    }

    if (current && indent > serviceIndent) {
      const inlineDepends = trimmed.match(/^depends_on\s*:\s*\[(.*)\]\s*$/);
      if (inlineDepends) {
        for (const match of inlineDepends[1].matchAll(/['"]?([A-Za-z0-9_.-]+)['"]?/g)) {
          if (match[1]) current.dependsOn.push(match[1]);
        }
        continue;
      }
      if (/^depends_on\s*:\s*(?:#.*)?$/.test(trimmed)) {
        dependsMode = 'detect';
        dependsIndent = indent;
        dependsEntryIndent = -1;
        continue;
      }
      const imageMatch = trimmed.match(/^image\s*:\s*['"]?([^'"\s#]+)['"]?/);
      if (imageMatch) current.image = imageMatch[1];
    }
  }
  return services.filter((svc) => svc.name.length > 0);
}

function parseGoModule(raw?: string | null): string | null {
  if (!raw) return null;
  const match = raw.match(/^\s*module\s+(\S+)\s*$/m);
  return match?.[1] ?? null;
}

function isTestFile(filename: string): boolean {
  const path = filename.toLowerCase();
  return (
    /(^|\/)(__tests__|tests?|spec|specs)\//.test(path) ||
    /\.(test|spec)\.[a-z0-9]+$/.test(path) ||
    /(^|\/)test_[^/]+$/.test(path)
  );
}

function isRootConfigFile(filename: string): boolean {
  const clean = filename.replace(/^\/+/, '');
  if (!clean.includes('/')) {
    return /^(package(-lock)?\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|go\.mod|go\.sum|docker-compose\.ya?ml|readme(\.[a-z]+)?|codeowners|license(\.md)?|makefile|tsconfig[^/]*\.json|\.gitignore|\.ghostdeploy\.json)$/i.test(
      clean
    );
  }
  return /^\.github\//i.test(clean);
}

function deriveModulePath(filename: string): string {
  const segs = filename.replace(/^\/+/, '').split('/').filter(Boolean);
  if (segs.length <= 1) return 'root';
  const first = segs[0];
  const lowerFirst = first.toLowerCase();
  if (first === 'pkg' && segs[1] === 'services' && segs[2]) return segs.slice(0, 3).join('/');
  if (['packages', 'services', 'apps', 'libs', 'modules', 'plugins', 'crates', 'charts'].includes(lowerFirst)) {
    return segs.slice(0, 2).join('/');
  }
  if (lowerFirst === 'pkg' && segs[1]) return segs.slice(0, 2).join('/');
  if (first === 'public' && segs[1] === 'app' && segs[2] === 'features' && segs[3]) return segs.slice(0, 4).join('/');
  if (first === 'public' && segs[1] === 'app' && segs[2]) return segs.slice(0, 3).join('/');
  if (['src', 'app', 'internal', 'cmd', 'web', 'ui', 'client', 'server', 'api'].includes(lowerFirst)) {
    if (lowerFirst === 'cmd' && segs[1]) return segs.slice(0, 2).join('/');
    return segs.length >= 3 ? segs.slice(0, 2).join('/') : segs[0];
  }
  if (first === 'migrations') return 'migrations';
  if (first === 'docs') return 'docs';
  if (first === '.github') return '.github';
  return first;
}

function moduleLabel(modulePath: string): string {
  const leaf = modulePath.split('/').filter(Boolean).pop() ?? modulePath;
  return leaf
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === 'api' || lower === 'ui' || lower === 'db' || lower === 'etl' || lower === 'sdk' || lower === 'css') {
        return lower.toUpperCase();
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

function uniqueModuleId(modulePath: string, used: Set<string>): string {
  const base = modulePath.split('/').filter(Boolean).pop() ?? modulePath;
  let slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'module';
  if (used.has(slug)) {
    const full = modulePath.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (full && !used.has(full)) slug = full;
  }
  let candidate = slug;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${slug}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function workspaceGlobToRegex(pattern: string): RegExp {
  const normalized = pattern.trim().replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  let body = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        body += '.*';
        i += 1;
      } else {
        body += '[^/]*';
      }
    } else if (ch === '?') {
      body += '[^/]';
    } else {
      body += escapeRegexChar(ch);
    }
  }
  return new RegExp(`^${body}$`);
}

interface ExtractedImport {
  specifier: string;
  kind: 'js' | 'go' | 'python';
}

function extractImports(filename: string, patch: string): ExtractedImport[] {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  const imports: ExtractedImport[] = [];
  const seen = new Set<string>();
  const add = (specifier: string, kind: ExtractedImport['kind']): void => {
    const spec = specifier.trim();
    if (!spec || spec.startsWith('node:')) return;
    const key = `${kind}:${spec}`;
    if (seen.has(key)) return;
    seen.add(key);
    imports.push({ specifier: spec, kind });
  };
  if (!patch) return imports;

  const lines = patch
    .split('\n')
    .filter((line) => !line.startsWith('-') && !line.startsWith('+++') && !line.startsWith('---'))
    .map((line) => (line.startsWith('+') || line.startsWith(' ') ? line.slice(1) : line));

  const isJsTs = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte'].includes(ext);
  for (const line of lines) {
    if (isJsTs) {
      for (const match of line.matchAll(/\b(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
        add(match[1], 'js');
      }
      for (const match of line.matchAll(/\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        add(match[1], 'js');
      }
    }
    if (ext === 'go') {
      const importLine = line.match(/^\s*(?:import\s+)?(?:[A-Za-z_][\w.]*\s+)?"([^"]+)"\s*$/);
      if (importLine) add(importLine[1], 'go');
      const inlineImport = line.match(/^\s*import\s+(?:[A-Za-z_][\w.]*\s+)?"([^"]+)"/);
      if (inlineImport) add(inlineImport[1], 'go');
    }
    if (ext === 'py') {
      const fromMatch = line.match(/^\s*from\s+(\.*[\w.]+)\s+import\b/);
      if (fromMatch) add(fromMatch[1], 'python');
      const importMatch = line.match(/^\s*import\s+([\w.]+)/);
      if (importMatch) add(importMatch[1], 'python');
    }
  }
  return imports;
}

function packageNameFromSpecifier(spec: string): string {
  if (spec.startsWith('@')) {
    const parts = spec.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  return spec.split('/')[0];
}

function resolveRelativePath(fromFile: string, spec: string): string {
  const parts = fromFile.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

function inferConsumerKind(text: string): 'service' | 'client' | 'worker' {
  const lower = text.toLowerCase();
  if (/worker|job|etl|cron|reconcil|batch|consumer/.test(lower)) return 'worker';
  if (/(^|[/._-])(web|frontend|ui|client|dashboard|toolbar|mobile|android|ios|browser)([/._-]|$)/.test(lower)) {
    return 'client';
  }
  return 'service';
}

interface ModuleInfo {
  id: string;
  path: string;
  label: string;
  owner: string;
  ownerFromCodeowners: boolean;
  files: string[];
  risk: BlastNode['risk'];
  workspace: boolean;
}

function resolveImportTargets(
  imp: ExtractedImport,
  fromFile: string,
  modules: ModuleInfo[],
  moduleCandidates: Map<string, ModuleInfo>,
  goModule: string | null
): ModuleInfo[] {
  const matches: ModuleInfo[] = [];
  const add = (mod: ModuleInfo | undefined): void => {
    if (mod && !matches.some((match) => match.id === mod.id)) matches.push(mod);
  };

  if (imp.kind === 'js') {
    const spec = imp.specifier;
    if (spec.startsWith('.')) {
      const resolved = resolveRelativePath(fromFile, spec);
      const exact = modules.find((mod) => resolved === mod.path || resolved.startsWith(`${mod.path}/`));
      if (exact) add(exact);
      else add(modules.find((mod) => mod.path === deriveModulePath(resolved)));
      return matches;
    }
    const pkgName = packageNameFromSpecifier(spec);
    add(moduleCandidates.get(pkgName.toLowerCase()));
    if (matches.length === 0) {
      const unscoped = pkgName.split('/').pop()?.toLowerCase() ?? '';
      if (unscoped) {
        add(
          modules.find((mod) => {
            const base = (mod.path.split('/').filter(Boolean).pop() ?? '').toLowerCase();
            return base === unscoped || base.endsWith(`-${unscoped}`) || base.startsWith(`${unscoped}-`);
          })
        );
      }
    }
    if (matches.length === 0) {
      const normalizedSpec = `/${spec.replace(/^@[^/]+\//, '').toLowerCase()}`;
      add(modules.find((mod) => normalizedSpec.endsWith(`/${mod.path.toLowerCase()}`)));
    }
    return matches;
  }

  if (imp.kind === 'go') {
    const stripped =
      goModule && imp.specifier.startsWith(`${goModule}/`) ? imp.specifier.slice(goModule.length + 1) : imp.specifier;
    const candidates = modules.filter(
      (mod) =>
        stripped === mod.path ||
        stripped.startsWith(`${mod.path}/`) ||
        imp.specifier.endsWith(`/${mod.path}`) ||
        imp.specifier.includes(`/${mod.path}/`)
    );
    candidates.sort((a, b) => b.path.length - a.path.length);
    if (candidates[0]) add(candidates[0]);
    return matches;
  }

  if (imp.kind === 'python') {
    const dotted = imp.specifier.replace(/^\.+/, '').replace(/\./g, '/').toLowerCase();
    if (!dotted) return matches;
    const candidates = modules.filter((mod) => {
      const p = mod.path.toLowerCase();
      return dotted === p || dotted.endsWith(`/${p}`) || p.endsWith(`/${dotted}`);
    });
    candidates.sort((a, b) => b.path.length - a.path.length);
    if (candidates[0]) add(candidates[0]);
    return matches;
  }

  return matches;
}

/**
 * Synthesizes a portable `.ghostdeploy.json` manifest (and its graph
 * representation) from lightweight repository metadata (CODEOWNERS, package.json,
 * pnpm-workspace.yaml, docker-compose, go.mod) plus the PR diff's imports.
 *
 * Every edge is marked `confidence: 'inferred'` with an explicit source so
 * callers can distinguish synthesized topology from committed declarations.
 */
export function synthesizeRepoManifest(input: SynthesizeRepoManifestInput): ServiceGraphManifest | null {
  const { owner, repo, headSha, files, rawMetadata } = input;
  const repoSlug = `${owner}/${repo}`;
  const codeownersPath = rawMetadata.codeownersPath ?? 'CODEOWNERS';
  const composePath = rawMetadata.composePath ?? 'docker-compose.yml';
  const codeownerRules = rawMetadata.codeowners ? parseCodeowners(rawMetadata.codeowners) : [];
  const packageInfo = parsePackageJson(rawMetadata.packageJson);
  const pnpmPatterns = rawMetadata.pnpmWorkspace ? parseWorkspacePatterns(rawMetadata.pnpmWorkspace) : [];
  const workspacePatterns = [...new Set([...(packageInfo?.workspaces ?? []), ...pnpmPatterns])];
  const composeServices = parseDockerCompose(rawMetadata.dockerCompose);
  const goModule = parseGoModule(rawMetadata.goMod);

  const codeFiles = files.filter(
    (file) => !isTestFile(file.filename) && !isRootConfigFile(file.filename) && deriveModulePath(file.filename) !== 'docs'
  );
  const effectiveFiles = codeFiles.length > 0 ? codeFiles : files.filter((file) => !isTestFile(file.filename));
  if (effectiveFiles.length === 0) return null;

  const moduleBuckets = new Map<string, { path: string; files: string[] }>();
  for (const file of effectiveFiles) {
    const modulePath = deriveModulePath(file.filename);
    const bucket = moduleBuckets.get(modulePath) ?? { path: modulePath, files: [] };
    bucket.files.push(file.filename);
    moduleBuckets.set(modulePath, bucket);
  }

  const usedIds = new Set<string>();
  const modules: ModuleInfo[] = [];
  for (const bucket of moduleBuckets.values()) {
    const ownerInfo = resolveOwnerForModule(bucket.path, bucket.files, codeownerRules, repo);
    const workspace = workspacePatterns.some((pattern) => {
      try {
        return workspaceGlobToRegex(pattern).test(bucket.path);
      } catch {
        return false;
      }
    });
    const risk: BlastNode['risk'] =
      bucket.files.some((file) =>
        /\.sql$|migrations?\/|routes?\/|controllers?\/|api\/|contracts?\/|openapi|\.proto$|flags?|toggles?|featuremgmt/i.test(file)
      ) || /pricing|checkout|payment|auth|billing/i.test(bucket.path)
        ? 'high'
        : bucket.files.some((file) => /\.(ts|tsx|js|jsx|go|py|java|rb|rs|cs|php)$/i.test(file))
          ? 'medium'
          : 'low';
    modules.push({
      id: uniqueModuleId(bucket.path, usedIds),
      path: bucket.path,
      label: moduleLabel(bucket.path),
      owner: ownerInfo.owner,
      ownerFromCodeowners: ownerInfo.fromCodeowners,
      files: bucket.files,
      risk,
      workspace,
    });
  }
  if (modules.length === 0) return null;

  const fileToModule = new Map<string, ModuleInfo>();
  for (const mod of modules) for (const file of mod.files) fileToModule.set(file, mod);

  const scopeLower = owner.toLowerCase();
  const packageNameForModule = (mod: ModuleInfo): string => {
    const base = mod.path.split('/').filter(Boolean).pop() ?? mod.id;
    if (mod.path.startsWith('packages/') && base.toLowerCase().startsWith(`${scopeLower}-`)) {
      return `@${scopeLower}/${base.slice(scopeLower.length + 1)}`;
    }
    return `@${scopeLower}/${base}`;
  };

  const moduleCandidates = new Map<string, ModuleInfo>();
  for (const mod of modules) {
    const base = mod.path.split('/').filter(Boolean).pop() ?? mod.id;
    const candidates = new Set<string>([mod.id, base, base.toLowerCase(), packageNameForModule(mod)]);
    if (goModule) candidates.add(`${goModule}/${mod.path}`);
    for (const candidate of candidates) {
      const key = candidate.toLowerCase();
      if (!moduleCandidates.has(key)) moduleCandidates.set(key, mod);
    }
  }

  interface ConsumerRecord {
    id: string;
    label: string;
    kind: 'service' | 'client' | 'worker';
    owner: string;
    ownerFromCodeowners: boolean;
    dependsOn: Set<string>;
    evidence: Set<string>;
    sources: Set<string>;
  }
  const consumers = new Map<string, ConsumerRecord>();

  const ensureConsumer = (params: {
    id: string;
    label: string;
    kind: 'service' | 'client' | 'worker';
    owner: string;
    ownerFromCodeowners: boolean;
    source: string;
    evidence: string;
    dependsOn: string;
  }): void => {
    const existing = consumers.get(params.id);
    if (existing) {
      existing.dependsOn.add(params.dependsOn);
      if (existing.evidence.size < 4) existing.evidence.add(params.evidence);
      existing.sources.add(params.source);
      return;
    }
    consumers.set(params.id, {
      id: params.id,
      label: params.label,
      kind: params.kind,
      owner: params.owner,
      ownerFromCodeowners: params.ownerFromCodeowners,
      dependsOn: new Set([params.dependsOn]),
      evidence: new Set([params.evidence]),
      sources: new Set([params.source]),
    });
  };

  const discovered = new Set<string>();
  if (rawMetadata.codeowners) discovered.add(codeownersPath);
  if (packageInfo) discovered.add('package.json');
  if (pnpmPatterns.length > 0) discovered.add('pnpm-workspace.yaml');
  if (composeServices.length > 0) discovered.add(composePath);
  if (goModule) discovered.add('go.mod');

  // 1. PR diff imports: a changed module that imports another module consumes it.
  let foundImports = false;
  for (const file of effectiveFiles) {
    const sourceModule = fileToModule.get(file.filename);
    if (!sourceModule) continue;
    for (const imp of extractImports(file.filename, file.patch)) {
      const targets = resolveImportTargets(imp, file.filename, modules, moduleCandidates, goModule);
      for (const target of targets) {
        if (target.id === sourceModule.id) continue;
        foundImports = true;
        ensureConsumer({
          id: sourceModule.id,
          label: sourceModule.label,
          kind: inferConsumerKind(sourceModule.path),
          owner: sourceModule.owner,
          ownerFromCodeowners: sourceModule.ownerFromCodeowners,
          source: 'PR imports',
          evidence: `${file.filename} imports ${imp.specifier}`,
          dependsOn: target.id,
        });
      }
    }
  }
  if (foundImports) discovered.add('PR imports');

  // 2. Root package.json dependencies on changed workspace packages.
  if (packageInfo) {
    const rootOwnerInfo = resolveOwnerForModule('package.json', ['package.json'], codeownerRules, repo);
    const rootId = modules.some((mod) => mod.id === 'root-app') ? 'workspace-root' : 'root-app';
    for (const dep of packageInfo.dependencies) {
      const target = moduleCandidates.get(dep.toLowerCase());
      if (!target) continue;
      ensureConsumer({
        id: rootId,
        label: packageInfo.name ? `${packageInfo.name} (root)` : `${repo} root`,
        kind: inferConsumerKind(packageInfo.name ?? repo),
        owner: rootOwnerInfo.owner,
        ownerFromCodeowners: rootOwnerInfo.fromCodeowners,
        source: target.workspace ? 'package.json workspaces' : 'package.json dependencies',
        evidence: `package.json dependency ${dep} → ${target.path}`,
        dependsOn: target.id,
      });
    }
  }

  // 3. docker-compose dependencies: `consumer depends_on provider` makes the
  // consumer a downstream dependent of the changed provider module.
  if (composeServices.length > 0) {
    const findModuleForName = (name: string): ModuleInfo | undefined => {
      const lower = name.toLowerCase();
      return modules.find((mod) => {
        const base = (mod.path.split('/').filter(Boolean).pop() ?? '').toLowerCase();
        return mod.id.toLowerCase() === lower || base === lower || mod.path.toLowerCase().endsWith(`/${lower}`);
      });
    };
    for (const svc of composeServices) {
      for (const dependency of svc.dependsOn) {
        const providerMod = findModuleForName(dependency);
        if (!providerMod) continue;
        const consumerMod = findModuleForName(svc.name);
        if (consumerMod && consumerMod.id === providerMod.id) continue;
        const consumerId = consumerMod?.id ?? `compose-${svc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
        const ownerInfo = consumerMod
          ? { owner: consumerMod.owner, fromCodeowners: consumerMod.ownerFromCodeowners }
          : resolveOwnerForModule(svc.name, [], codeownerRules, repo);
        ensureConsumer({
          id: consumerId,
          label: consumerMod?.label ?? moduleLabel(svc.name),
          kind: inferConsumerKind(svc.name),
          owner: ownerInfo.owner,
          ownerFromCodeowners: ownerInfo.fromCodeowners,
          source: 'docker-compose depends_on',
          evidence: `${composePath}: ${svc.name} depends_on ${dependency}`,
          dependsOn: providerMod.id,
        });
      }
    }
  }

  if (discovered.size === 0) discovered.add('PR diff paths');
  const discoveredFrom = [...discovered];

  const services = modules.map((mod) => ({
    id: mod.id,
    label: mod.label,
    owner: mod.owner,
    paths: mod.files,
    consumers: [] as string[],
  }));
  const serviceById = new Map(services.map((svc) => [svc.id, svc]));
  const owners: Record<string, string> = {};
  for (const mod of modules) owners[mod.path] = mod.owner;

  const consumerList: PortableGhostDeployConsumer[] = [];
  for (const record of consumers.values()) {
    for (const providerId of record.dependsOn) {
      const provider = serviceById.get(providerId);
      if (provider && !provider.consumers.includes(record.id)) provider.consumers.push(record.id);
    }
    owners[record.id] = record.owner;
    consumerList.push({
      id: record.id,
      label: record.label,
      kind: record.kind,
      owner: record.owner,
      dependsOn: [...record.dependsOn],
      evidence: [...record.evidence].join(' · ') || 'inferred from repository metadata',
    });
  }

  const portable: PortableGhostDeployManifest = {
    repo: repoSlug,
    autoGenerated: true,
    discoveredFrom,
    services,
    owners,
    consumers: consumerList,
  };

  // Convert the portable manifest into the graph representation used by the app.
  const nodes: BlastNode[] = modules.map((mod) => ({
    id: mod.id,
    label: mod.label,
    kind: /\.sql$|(^|\/)migrations?(\/|$)/i.test(mod.files.join(' ')) ? 'database' : 'changed',
    owner: mod.owner,
    risk: mod.risk,
    tier: 0,
    reason:
      `Changed ${mod.files.length} file(s) in ${mod.path} · ` +
      `${mod.ownerFromCodeowners ? 'owner from CODEOWNERS' : 'domain fallback owner'}` +
      `${mod.workspace ? ' · workspace package' : ''}`,
    affectedFiles: mod.files,
  }));
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges: BlastEdge[] = [];
  const clients: NonNullable<ServiceGraphManifest['clients']> = [];
  const seenEdgeKeys = new Set<string>();

  for (const record of consumers.values()) {
    const consumerMod = modules.find((mod) => mod.id === record.id);
    if (!nodeIds.has(record.id)) {
      nodes.push({
        id: record.id,
        label: record.label,
        kind: record.kind === 'client' ? 'client' : record.kind === 'worker' ? 'worker' : 'service',
        owner: record.owner,
        risk: record.kind === 'client' ? 'critical' : record.kind === 'worker' ? 'medium' : 'high',
        tier: record.kind === 'client' || record.kind === 'worker' ? 2 : 1,
        reason:
          `${[...record.evidence].slice(0, 2).join(' · ')} · ` +
          `${record.ownerFromCodeowners ? 'owner from CODEOWNERS' : 'domain fallback owner'}`,
      });
      nodeIds.add(record.id);
    }
    if (record.kind === 'client') {
      clients.push({
        id: record.id,
        label: record.label,
        owner: record.owner,
        version: 'live',
        dependsOn: [...record.dependsOn],
      });
    }
    for (const providerId of record.dependsOn) {
      if (!nodeIds.has(providerId) || providerId === record.id) continue;
      const key = `${providerId}->${record.id}`;
      if (seenEdgeKeys.has(key)) continue;
      seenEdgeKeys.add(key);
      const provider = modules.find((mod) => mod.id === providerId);
      const fromCodeowners = Boolean(
        provider?.ownerFromCodeowners || consumerMod?.ownerFromCodeowners || record.ownerFromCodeowners
      );
      const sourceKinds = [...record.sources];
      edges.push({
        from: providerId,
        to: record.id,
        label: record.kind === 'client' ? 'API contract / import' : record.kind === 'worker' ? 'read in batch job' : 'depends on',
        confidence: 'inferred',
        source: `${fromCodeowners ? 'CODEOWNERS + ' : ''}${sourceKinds.join(' + ') || 'repo metadata'}`,
      });
    }
  }

  const shortSha = (headSha || 'local').slice(0, 7);
  return {
    nodes,
    edges,
    clients,
    autoDiscovered: true,
    provenance: `Auto-synthesized from ${discoveredFrom.join(' + ')} at commit ${shortSha}`,
    generatedManifestJson: JSON.stringify(portable, null, 2),
  };
}

async function fetchRawFile(owner: string, repo: string, headSha: string, path: string): Promise<string | null> {
  if (!headSha) return null;
  try {
    const response = await fetchWithTimeout(
      `${RAW_BASE}/${owner}/${repo}/${headSha}/${path}`,
      { headers: { 'User-Agent': GITHUB_HEADERS['User-Agent'] } },
      GITHUB_RAW_TIMEOUT_MS
    );
    if (response.status !== 200) return null;
    return await response.text();
  } catch {
    return null;
  }
}

/** Fetches lightweight repo metadata files in parallel (0 GitHub API rate-limit cost). */
export async function fetchRepoMetadata(owner: string, repo: string, headSha: string): Promise<RepoMetadataFiles> {
  if (!headSha) return {};
  const [ghCodeowners, rootCodeowners, packageJson, pnpmWorkspace, composeYml, composeYaml, goMod] = await Promise.all([
    fetchRawFile(owner, repo, headSha, '.github/CODEOWNERS'),
    fetchRawFile(owner, repo, headSha, 'CODEOWNERS'),
    fetchRawFile(owner, repo, headSha, 'package.json'),
    fetchRawFile(owner, repo, headSha, 'pnpm-workspace.yaml'),
    fetchRawFile(owner, repo, headSha, 'docker-compose.yml'),
    fetchRawFile(owner, repo, headSha, 'docker-compose.yaml'),
    fetchRawFile(owner, repo, headSha, 'go.mod'),
  ]);
  return {
    codeowners: ghCodeowners ?? rootCodeowners,
    codeownersPath: ghCodeowners ? '.github/CODEOWNERS' : rootCodeowners ? 'CODEOWNERS' : undefined,
    packageJson,
    pnpmWorkspace,
    dockerCompose: composeYml ?? composeYaml,
    composePath: composeYml ? 'docker-compose.yml' : composeYaml ? 'docker-compose.yaml' : undefined,
    goMod,
  };
}

const TOPOLOGY_CONFIG_FILENAMES = new Set([
  '.ghostdeploy.json',
  'codeowners',
  'package.json',
  'pnpm-workspace.yaml',
  'docker-compose.yml',
  'docker-compose.yaml',
  'go.mod',
  'cargo.toml',
]);

function touchesTopologyConfig(files: RawPullRequestFile[]): boolean {
  return files.some((file) => {
    const normalized = file.filename.replace(/^\/+/, '').toLowerCase();
    const base = normalized.split('/').pop() ?? normalized;
    return (
      normalized === '.github/codeowners' ||
      TOPOLOGY_CONFIG_FILENAMES.has(normalized) ||
      TOPOLOGY_CONFIG_FILENAMES.has(base)
    );
  });
}

function manifestCoversFiles(manifest: ServiceGraphManifest, files: RawPullRequestFile[]): boolean {
  if (touchesTopologyConfig(files)) return false;
  const coveredFiles = new Set<string>();
  const coveredModules = new Set<string>();
  for (const node of manifest.nodes ?? []) {
    for (const file of node.affectedFiles ?? []) {
      coveredFiles.add(file);
      coveredModules.add(deriveModulePath(file));
    }
  }
  if (coveredModules.size === 0) return false;
  const relevant = files.filter(
    (file) => !isTestFile(file.filename) && !isRootConfigFile(file.filename) && deriveModulePath(file.filename) !== 'docs'
  );
  if (relevant.length === 0) return true;
  return relevant.every(
    (file) => coveredFiles.has(file.filename) || coveredModules.has(deriveModulePath(file.filename))
  );
}

/**
 * Reads a committed `.ghostdeploy.json` from the analysed commit. When it is
 * absent (and `files` are provided), falls back to zero-rate-limit repo metadata
 * discovery + `synthesizeRepoManifest`.
 */
export async function fetchServiceGraphManifest(
  owner: string,
  repo: string,
  headSha: string,
  files?: RawPullRequestFile[]
): Promise<ServiceGraphManifest | undefined> {
  if (!headSha) return undefined;
  const rawText = await fetchRawFile(owner, repo, headSha, '.ghostdeploy.json');
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const normalized = normalizeServiceGraphManifest(parsed as Record<string, unknown>);
        return {
          ...normalized,
          autoDiscovered: false,
          provenance: normalized.provenance ?? `Committed .ghostdeploy.json at ${headSha.slice(0, 7)}`,
          generatedManifestJson: normalized.generatedManifestJson ?? JSON.stringify(parsed, null, 2),
        };
      }
    } catch {
      // Malformed committed manifest — fall through to auto-discovery.
    }
  }
  if (!files || files.length === 0) return undefined;
  const rawMetadata = await fetchRepoMetadata(owner, repo, headSha);
  return synthesizeRepoManifest({ owner, repo, headSha, files, rawMetadata }) ?? undefined;
}

async function fetchCallers(owner: string, repo: string, sha: string, runs: GhCheckRun[], files: RawPullRequestFile[]) {
  const job = runs.filter(run => run.name === 'GhostDeploy TypeScript callers' &&
    run.head_sha === sha && run.app?.slug === 'github-actions')
    .sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
  if (!job?.id || job.conclusion !== 'success' || !job.output?.annotations_count) return;
  try {
    const notes = await githubGetJson<Array<{message: string}>>(
      `/repos/${owner}/${repo}/check-runs/${job.id}/annotations?per_page=50`
    );
    const changed = new Set(files.map(file => file.filename));
    for (const note of notes ?? []) {
      const callers = readCallers(note.message, sha, changed);
      if (callers) return callers;
    }
  } catch {
    // Optional CI evidence must never turn a live report into a demo snapshot.
  }
}

function buildLiveUrl(owner: string, repo: string, number: number): string {
  return `https://github.com/${owner}/${repo}/pull/${number}`;
}

/**
 * Fetches a pull request snapshot live from GitHub. If the live fetch fails
 * (rate limit, 404 because a demo repo is not pushed yet, or network error) it
 * falls back to the bundled snapshot for known presets.
 */
export async function fetchPrSnapshot(
  ref: PullRequestRef,
  cachedManifest?: ServiceGraphManifest | null
): Promise<PrSnapshot> {
  const { owner, repo, number } = ref;
  try {
    const pr = await githubGetJson<GhPullRequest>(`/repos/${owner}/${repo}/pulls/${number}`);
    if (!pr) throw new GitHubFetchError('Pull request not found', 404, false);

    const headSha = pr.head?.sha ?? '';
    const [files, reviews, comments, checkRuns, committedGraph] = await Promise.all([
      githubGetJson<GhFile[]>(`/repos/${owner}/${repo}/pulls/${number}/files?per_page=50`),
      githubGetJson<GhReview[]>(`/repos/${owner}/${repo}/pulls/${number}/reviews?per_page=30`),
      githubGetJson<GhIssueComment[]>(`/repos/${owner}/${repo}/issues/${number}/comments?per_page=30`),
      headSha
        ? githubGetJson<GhCheckRunsResponse>(
            `/repos/${owner}/${repo}/commits/${headSha}/check-runs?filter=all&per_page=50`
          ).catch(() => null)
        : Promise.resolve(null),
      fetchServiceGraphManifest(owner, repo, headSha),
    ]);

    if (!Array.isArray(files)) {
      throw new GitHubFetchError('GitHub returned no changed files for this pull request', 502, false);
    }

    const normalizedFiles: RawPullRequestFile[] = files.map((file) => ({
      filename: file.filename ?? 'unknown',
      status: file.status ?? 'modified',
      additions: file.additions ?? 0,
      deletions: file.deletions ?? 0,
      patch: file.patch ?? '',
    }));

    // Committed `.ghostdeploy.json` always wins. Otherwise reuse a cached
    // auto-discovered manifest when it still covers every changed module and
    // the PR itself does not modify topology/manifest/dependency config files;
    // otherwise refresh from lightweight repo metadata at the PR's head SHA.
    const topologyChanged = touchesTopologyConfig(normalizedFiles);
    let serviceGraph = committedGraph;
    if (!serviceGraph && headSha && normalizedFiles.length > 0) {
      if (!topologyChanged && cachedManifest?.autoDiscovered && manifestCoversFiles(cachedManifest, normalizedFiles)) {
        serviceGraph = cachedManifest;
      } else {
        const rawMetadata = await fetchRepoMetadata(owner, repo, headSha);
        const synthesized = synthesizeRepoManifest({ owner, repo, headSha, files: normalizedFiles, rawMetadata });
        serviceGraph = synthesized ?? (topologyChanged ? undefined : cachedManifest ?? undefined);
      }
    } else if (!serviceGraph && cachedManifest && !topologyChanged) {
      serviceGraph = cachedManifest;
    }

    const reviewList = Array.isArray(reviews) ? reviews : [];
    const commentList = Array.isArray(comments) ? comments : [];
    const checkRunList = checkRuns?.check_runs ?? [];
    const totalCheckRuns = checkRuns?.total_count ?? checkRunList.length;

    const truncated =
      (pr.changed_files ?? 0) > files.length ||
      files.length >= 50 ||
      reviewList.length >= 30 ||
      commentList.length >= 30 ||
      checkRunList.length >= 50 ||
      totalCheckRuns > checkRunList.length;

    const missingPatchesCount = normalizedFiles.filter(
      (file) => (!file.patch || file.patch.trim().length === 0) && file.additions + file.deletions > 0
    ).length;

    const { ciStatus, ciChecks, flakyChecks, skippedChecksCount } = summarizeChecks(checkRunList);

    const summary: PullRequestSummary = {
      url: pr.html_url ?? buildLiveUrl(owner, repo, number),
      owner,
      repo,
      number: pr.number ?? number,
      title: pr.title ?? `${owner}/${repo}#${number}`,
      body: pr.body ?? '',
      state: pr.state ?? 'open',
      merged: Boolean(pr.merged ?? pr.merged_at),
      author: pr.user?.login ?? 'unknown',
      headSha,
      baseBranch: pr.base?.ref ?? 'main',
      headBranch: pr.head?.ref ?? 'unknown',
      changedFilesCount: pr.changed_files ?? normalizedFiles.length,
      additions: pr.additions ?? normalizedFiles.reduce((sum, file) => sum + file.additions, 0),
      deletions: pr.deletions ?? normalizedFiles.reduce((sum, file) => sum + file.deletions, 0),
      ciStatus,
      ciChecks,
      ...(flakyChecks.length > 0 ? { flakyChecks } : {}),
      ...(skippedChecksCount > 0 ? { skippedChecksCount } : {}),
      truncated,
      missingPatchesCount,
      dataSource: 'live-github',
      fetchedAt: new Date().toISOString(),
    };

    return {
      pr: summary,
      callers: await fetchCallers(owner, repo, headSha, checkRunList, normalizedFiles),
      files: normalizedFiles,
      reviews: reviewList
        .map(toReviewExcerpt)
        .filter((item): item is ReviewCommentExcerpt => item !== null),
      comments: commentList
        .map(toIssueCommentExcerpt)
        .filter((item): item is ReviewCommentExcerpt => item !== null),
      serviceGraph,
    };
  } catch (error) {
    const fallback = getFallbackPrSnapshot(owner, repo, number);
    if (fallback) {
      if (!fallback.serviceGraph && cachedManifest) fallback.serviceGraph = cachedManifest;
      return fallback;
    }

    const ghError = error instanceof GitHubFetchError ? error : null;
    if (ghError?.timedOut) {
      throw new Error(
        `GitHub timed out while fetching ${owner}/${repo}#${number}. Try again shortly or use a bundled demo preset.`
      );
    }
    if (ghError?.rateLimited) {
      throw new Error(
        `GitHub API rate limit reached while fetching ${owner}/${repo}#${number}. Wait a few minutes or use one of the bundled demo presets.`
      );
    }
    if (ghError?.status === 404) {
      throw new Error(
        `Pull request ${owner}/${repo}#${number} was not found on GitHub (it may be private, deleted, or the demo repo has not been pushed yet). Try a bundled demo preset instead.`
      );
    }
    if (ghError && ghError.status > 0) {
      throw new Error(
        `GitHub returned an error (${ghError.status}) while reading ${owner}/${repo}#${number}. Check the PR URL or try again shortly.`
      );
    }
    throw new Error(
      `Could not reach GitHub to analyse ${owner}/${repo}#${number}. Check the PR URL and network access, or use a bundled demo preset.`
    );
  }
}

/** Parses user input, fetches live with fallback, and returns a normalised snapshot. */
export async function resolvePullRequestSnapshot(
  input: string,
  cachedManifest?: ServiceGraphManifest | null
): Promise<PrSnapshot> {
  const ref = parsePullRequestInput(input);
  if (!ref) {
    throw new Error(
      'Enter a GitHub pull request URL like https://github.com/owner/repo/pull/123 (or owner/repo#123).'
    );
  }
  return fetchPrSnapshot(ref, cachedManifest);
}
