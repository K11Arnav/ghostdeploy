import { asUser, route } from '@forge/api';
import type { JiraContextInfo } from '../shared/types';
import type { JiraIncidentInput } from '../analyzer/engine';

interface JiraIssueType {
  id?: string;
  name?: string;
  subtask?: boolean;
  hierarchyLevel?: number;
}

interface JiraRawIssue {
  key: string;
  self?: string;
  fields?: {
    summary?: string;
    status?: { name?: string } | null;
    priority?: { name?: string } | null;
    description?: unknown;
    issuetype?: { name?: string } | null;
    labels?: string[] | null;
    project?: { key?: string } | null;
  };
}

export interface SeededIncidentResult {
  jiraKey: string;
  summary: string;
  url: string;
  created: boolean;
}

export interface SeedDemoIncidentsResult {
  created: number;
  skipped: number;
  incidents: SeededIncidentResult[];
}

const JIRA_JSON_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
};

const issueTypeCache = new Map<string, JiraIssueType[]>();

// ---------------------------------------------------------------------------
// ADF & URL helpers
// ---------------------------------------------------------------------------

function toAdf(text: string): Record<string, unknown> {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  const safeLines = lines.length > 0 ? lines.slice(0, 40) : ['Created by GhostDeploy'];
  return {
    type: 'doc',
    version: 1,
    content: safeLines.map((line) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line.slice(0, 3000) }],
    })),
  };
}

function adfToText(node: unknown): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node !== 'object') return '';
  const typed = node as { text?: string; type?: string; content?: unknown[] };
  if (typeof typed.text === 'string') return typed.text;
  if (Array.isArray(typed.content)) {
    const separator = typed.type === 'doc' ? '\n' : ' ';
    return typed.content
      .map(adfToText)
      .filter((part) => part.trim().length > 0)
      .join(separator);
  }
  return '';
}

function originOf(selfUrl: string | undefined): string | undefined {
  if (!selfUrl) return undefined;
  try {
    return new URL(selfUrl).origin;
  } catch {
    return undefined;
  }
}

function buildBrowseUrl(key: string, selfUrl?: string, siteUrl?: string): string {
  const base = siteUrl?.replace(/\/+$/, '') || originOf(selfUrl);
  return base ? `${base}/browse/${key}` : `https://your-domain.atlassian.net/browse/${key}`;
}

async function safeJson(response: { ok: boolean; status: number; json: () => Promise<unknown> }): Promise<unknown> {
  if (!response.ok) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

function extractContextFields(resolverContext: unknown): {
  issueKey?: string;
  projectKey?: string;
  siteUrl?: string;
} {
  const ctx = (resolverContext ?? {}) as Record<string, any>;
  const ext = (ctx.extension ?? {}) as Record<string, any>;
  const issueKey: string | undefined =
    ext?.issue?.key ?? ext?.issueKey ?? ctx?.issue?.key ?? ctx?.issueKey ?? undefined;
  const explicitProjectKey: string | undefined =
    ext?.project?.key ?? ext?.projectKey ?? ctx?.project?.key ?? ctx?.projectKey ?? undefined;
  const projectKey = explicitProjectKey ?? (typeof issueKey === 'string' ? issueKey.split('-')[0] : undefined);
  const siteUrl: string | undefined =
    (typeof ctx.siteUrl === 'string' && ctx.siteUrl) ||
    (typeof ctx.extension?.siteUrl === 'string' && ctx.extension.siteUrl) ||
    undefined;
  return { issueKey, projectKey, siteUrl };
}

class JiraAuthorizationError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'JiraAuthorizationError';
    this.status = status;
  }
}

/**
 * Verifies that the current Jira user (`asUser()`) has permission to access
 * the requested issue or project before reading or writing workspace state.
 */
export async function verifyJiraAccess(params: {
  issueKey?: string;
  projectKey?: string;
}): Promise<{ allowed: boolean; status?: number }> {
  const issueKey = params.issueKey?.trim();
  const projectKey = params.projectKey?.trim();
  if (!issueKey && !projectKey) {
    return { allowed: false };
  }

  try {
    const response = issueKey
      ? await asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=key`, {
          headers: { Accept: 'application/json' },
        })
      : await asUser().requestJira(route`/rest/api/3/project/${projectKey!}`, {
          headers: { Accept: 'application/json' },
        });
    return { allowed: response.ok, status: response.status };
  } catch {
    return { allowed: false };
  }
}

/**
 * Extracts Jira identifiers from the Forge resolver context and enriches them
 * with the issue summary when running in an issue panel.
 */
export async function getJiraContext(resolverContext: unknown): Promise<JiraContextInfo> {
  const { issueKey, projectKey, siteUrl } = extractContextFields(resolverContext);
  const isProjectPage = Boolean(projectKey && !issueKey);

  if (issueKey) {
    try {
      const response = await asUser()
        .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description,project`, {
          headers: { Accept: 'application/json' },
        });
      if (response.status === 401 || response.status === 403) {
        throw new JiraAuthorizationError(
          `Access denied: you do not have permission to view Jira issue ${issueKey} (${response.status}).`,
          response.status
        );
      }
      const data = (await safeJson(response)) as
        | { self?: string; fields?: { summary?: string; project?: { key?: string } } }
        | null;
      return {
        issueKey,
        issueSummary: data?.fields?.summary,
        projectKey: data?.fields?.project?.key ?? projectKey,
        siteUrl: siteUrl ?? originOf(data?.self),
        isProjectPage: false,
      };
    } catch (error) {
      if (error instanceof JiraAuthorizationError) throw error;
      return { issueKey, projectKey, siteUrl, isProjectPage: false };
    }
  }

  if (projectKey) {
    try {
      const response = await asUser().requestJira(route`/rest/api/3/project/${projectKey}`, {
        headers: { Accept: 'application/json' },
      });
      if (response.status === 401 || response.status === 403) {
        throw new JiraAuthorizationError(
          `Access denied: you do not have permission to view Jira project ${projectKey} (${response.status}).`,
          response.status
        );
      }
      const data = (await safeJson(response)) as { self?: string; key?: string; name?: string } | null;
      return {
        projectKey: data?.key ?? projectKey,
        ...(data?.name ? { issueSummary: data.name } : {}),
        siteUrl: siteUrl ?? originOf(data?.self),
        isProjectPage: true,
      };
    } catch (error) {
      if (error instanceof JiraAuthorizationError) throw error;
      return { projectKey, siteUrl, isProjectPage: true };
    }
  }

  return { siteUrl, isProjectPage };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

function mapIssue(issue: JiraRawIssue, siteUrl?: string): JiraIncidentInput {
  const description = adfToText(issue.fields?.description);
  return {
    key: issue.key,
    summary: issue.fields?.summary ?? issue.key,
    status: issue.fields?.status?.name ?? 'Unknown',
    priority: issue.fields?.priority?.name ?? 'Medium',
    description,
    issueType: issue.fields?.issuetype?.name,
    labels: issue.fields?.labels ?? [],
    url: buildBrowseUrl(issue.key, issue.self, siteUrl),
  };
}

async function searchIssuesRaw(
  projectKey: string,
  jql: string,
  siteUrl?: string,
  maxResults = 30
): Promise<JiraRawIssue[]> {
  const fields = ['summary', 'status', 'priority', 'description', 'issuetype', 'labels'];
  const body = { jql, maxResults, fields };

  // Primary: Jira Cloud v3 JQL search endpoint.
  try {
    const response = await asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: JIRA_JSON_HEADERS,
      body: JSON.stringify(body),
    });
    const data = (await safeJson(response)) as { issues?: JiraRawIssue[] } | null;
    if (data && Array.isArray(data.issues)) return data.issues;
  } catch {
    // Fall through to the legacy endpoint.
  }

  // Fallback: legacy GET search endpoint (`route` auto-encodes interpolated values).
  try {
    const response = await asUser()
      .requestJira(
        route`/rest/api/3/search?jql=${jql}&maxResults=${maxResults}&fields=summary,status,priority,description,issuetype,labels`,
        { headers: { Accept: 'application/json' } }
      );
    const data = (await safeJson(response)) as { issues?: JiraRawIssue[] } | null;
    if (data && Array.isArray(data.issues)) return data.issues;
  } catch {
    // Ignore: caller treats empty history as unknown.
  }

  void siteUrl;
  return [];
}

function isGhostDeployCreatedTask(incident: JiraIncidentInput): boolean {
  if (incident.summary.trim().startsWith('[GhostDeploy]')) return true;
  if (incident.description.includes('Created by GhostDeploy')) return true;
  return false;
}

/**
 * Searches recent issues in a Jira project and maps them to incident inputs for
 * historical matching. Never throws: returns [] on empty or failed responses.
 */
export async function searchProjectIncidents(projectKey: string, siteUrl?: string): Promise<JiraIncidentInput[]> {
  if (!projectKey) return [];
  try {
    const jql = `project = "${projectKey.replace(/"/g, '')}" ORDER BY created DESC`;
    const issues = await searchIssuesRaw(projectKey, jql, siteUrl);
    return issues
      .map((issue) => mapIssue(issue, siteUrl))
      .filter((incident) => !isGhostDeployCreatedTask(incident));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Issue type discovery & issue creation
// ---------------------------------------------------------------------------

async function discoverIssueTypes(projectKey: string): Promise<JiraIssueType[]> {
  const cached = issueTypeCache.get(projectKey);
  if (cached) return cached;
  try {
    const response = await asUser()
      .requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`, {
        headers: { Accept: 'application/json' },
      });
    const data = (await safeJson(response)) as
      | { issueTypes?: JiraIssueType[]; values?: JiraIssueType[] }
      | JiraIssueType[]
      | null;
    const list = Array.isArray(data)
      ? data
      : data?.issueTypes ?? data?.values ?? [];
    const usable = (Array.isArray(list) ? list : []).filter((type) => type && type.name && !type.subtask);
    if (usable.length > 0) {
      issueTypeCache.set(projectKey, usable);
      return usable;
    }
  } catch {
    // Fall back to defaults.
  }
  return [];
}

function pickIssueType(types: JiraIssueType[], preferred: string[]): string {
  const names = types.map((type) => type.name ?? '');
  for (const candidate of preferred) {
    const match = names.find((name) => name.toLowerCase() === candidate.toLowerCase());
    if (match) return match;
  }
  return names.find((name) => /task/i.test(name)) ?? names[0] ?? preferred[preferred.length - 1] ?? 'Task';
}

async function createIssue(params: {
  projectKey: string;
  summary: string;
  description: string;
  preferredTypes: string[];
}): Promise<{ jiraKey: string; url: string; self?: string }> {
  const types = await discoverIssueTypes(params.projectKey);
  const candidates: string[] = [];
  const primary = pickIssueType(types, params.preferredTypes);
  candidates.push(primary);
  for (const fallback of ['Task', 'Bug', 'Story', ...types.map((type) => type.name ?? '')]) {
    if (fallback && !candidates.includes(fallback)) candidates.push(fallback);
  }

  let lastError = '';
  for (const issueTypeName of candidates) {
    const response = await asUser().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: JIRA_JSON_HEADERS,
      body: JSON.stringify({
        fields: {
          project: { key: params.projectKey },
          summary: params.summary,
          description: toAdf(params.description),
          issuetype: { name: issueTypeName },
        },
      }),
    });
    if (!response.ok) {
      if (response.status === 400) {
        lastError = `issue type ${issueTypeName} rejected (400)`;
        continue;
      }
      throw new Error(
        `Could not create Jira issue in ${params.projectKey}: Jira returned ${response.status} for issue type ${issueTypeName}`
      );
    }
    const data = (await response.json()) as { key?: string; self?: string };
    if (!data?.key) {
      throw new Error(`Could not create Jira issue in ${params.projectKey}: Jira returned no issue key`);
    }
    return {
      jiraKey: data.key,
      self: data.self,
      url: buildBrowseUrl(data.key, data.self),
    };
  }
  throw new Error(`Could not create Jira issue in ${params.projectKey}: ${lastError || 'all issue types were rejected'}`);
}

async function linkIssues(parentIssueKey: string, childIssueKey: string): Promise<boolean> {
  try {
    const response = await asUser().requestJira(route`/rest/api/3/issueLink`, {
      method: 'POST',
      headers: JIRA_JSON_HEADERS,
      body: JSON.stringify({
        type: { name: 'Relates' },
        inwardIssue: { key: parentIssueKey },
        outwardIssue: { key: childIssueKey },
      }),
    });
    return response.ok;
  } catch {
    // Linking is best-effort; the created issue still exists.
    return false;
  }
}

/**
 * Creates a remediation / follow-up task in the Jira project and optionally
 * links it to the originating issue.
 */
export async function createRemediationIssue(params: {
  projectKey: string;
  parentIssueKey?: string;
  title: string;
  description: string;
}): Promise<{ jiraKey: string; url: string; linked: boolean }> {
  const created = await createIssue({
    projectKey: params.projectKey,
    summary: params.title,
    description: params.description,
    preferredTypes: ['Task', 'Story'],
  });
  const linked = params.parentIssueKey ? await linkIssues(params.parentIssueKey, created.jiraKey) : false;
  return { jiraKey: created.jiraKey, url: created.url, linked };
}

// ---------------------------------------------------------------------------
// Demo incident seeding
// ---------------------------------------------------------------------------

const DEMO_INCIDENTS: Array<{ title: string; description: string }> = [
  {
    title: '[INC-291] Incorrect subscription renewal totals after discount rounding change',
    description: [
      'Seeded historical incident for GhostDeploy demos.',
      '',
      'Summary: After switching subscription renewal pricing from banker\'s rounding to truncation, annual plans with percentage discounts produced totals one cent lower than invoiced. Finance reconciliation flagged 412 mismatched renewals in one billing cycle.',
      '',
      'Risk terms: pricing, subscription, renewal, totals, discount, rounding, currency.',
      'Regression check: Replay pricing fixtures including expired coupons and currency precision; compare totals in integer minor units.',
    ].join('\n'),
  },
  {
    title: '[INC-314] Android v4.2 checkout crash when price field omitted from quote API',
    description: [
      'Seeded historical incident for GhostDeploy demos.',
      '',
      'Summary: A quote API refactor renamed the price field without a compatibility window. Android v4.2 and iOS v5.1 clients parsed a missing price field as undefined and crashed at checkout for 18% of mobile sessions until a hotfix restored the old field.',
      '',
      'Risk terms: Android, iOS, mobile, checkout, quote, contract, price, crash.',
      'Regression check: Run contract tests with Android v4.2 and iOS v5.1 payloads and verify the legacy price field is still returned.',
    ].join('\n'),
  },
  {
    title: '[INC-328] Dashboard 500 error toast storm after public badge API lookup',
    description: [
      'Seeded historical incident for GhostDeploy demos.',
      '',
      'Summary: With a dashboard feature flag enabled, the toolbar public badge queried the public dashboards API on every dashboard open. A 500 from the API triggered a shared onQueryStarted toast, causing a toast storm across public dashboards until the flag was disabled.',
      '',
      'Risk terms: dashboard, public, badge, toast, 500, API, timeout, sharing.',
      'Regression check: Force a 500 on the public badge API and confirm ordinary dashboard opens stay quiet while the sharing drawer still reports the failure.',
    ].join('\n'),
  },
];

/**
 * Creates the 3 demo historical incidents in the Jira project, skipping any
 * whose title already exists. Returns what was created and what was skipped.
 */
export async function seedDemoIncidents(projectKey: string, siteUrl?: string): Promise<SeedDemoIncidentsResult> {
  if (!projectKey) {
    throw new Error('GhostDeploy needs a Jira project context to seed demo incidents.');
  }
  const existing = await searchProjectIncidents(projectKey, siteUrl);
  const existingByKey = new Map(existing.map((issue) => [issue.key, issue]));
  // Broader lookup so demo incidents older than the 30 most recent issues still dedupe.
  try {
    const rawIncidents = await searchIssuesRaw(
      projectKey,
      `project = "${projectKey.replace(/"/g, '')}" AND summary ~ "INC" ORDER BY created DESC`,
      siteUrl,
      100
    );
    for (const raw of rawIncidents) {
      existingByKey.set(raw.key, mapIssue(raw, siteUrl));
    }
  } catch {
    // Best-effort dedupe only.
  }
  const existingAll = [...existingByKey.values()];
  const existingTitles = new Set(existingAll.map((issue) => issue.summary.trim().toLowerCase()));

  const types = await discoverIssueTypes(projectKey);
  const preferredType = pickIssueType(types, ['Bug', 'Task']);
  const results: SeededIncidentResult[] = [];

  for (const incident of DEMO_INCIDENTS) {
    if (existingTitles.has(incident.title.toLowerCase())) {
      const existingIssue = existingAll.find((issue) => issue.summary.trim().toLowerCase() === incident.title.toLowerCase());
      results.push({
        jiraKey: existingIssue?.key ?? '',
        summary: incident.title,
        url: existingIssue?.url ?? '',
        created: false,
      });
      continue;
    }
    const created = await createIssue({
      projectKey,
      summary: incident.title,
      description: incident.description,
      preferredTypes: [preferredType, 'Task'],
    });
    // Patch the browse URL with the known site URL when available.
    const url = siteUrl ? buildBrowseUrl(created.jiraKey, undefined, siteUrl) : created.url;
    existingTitles.add(incident.title.toLowerCase());
    results.push({ jiraKey: created.jiraKey, summary: incident.title, url, created: true });
  }

  return {
    created: results.filter((item) => item.created).length,
    skipped: results.filter((item) => !item.created).length,
    incidents: results,
  };
}
