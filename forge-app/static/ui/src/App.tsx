import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  AnalysisReport,
  DemoPreset,
  Finding,
  JiraContextInfo,
  ReleaseCondition,
  RolloutStrategyId,
  WorkspaceState,
} from '../../../src/shared/types';
import {
  addCondition,
  analyzePr,
  createJiraTask,
  errorMessage,
  getApiMode,
  getWorkspaceState,
  onApiModeChange,
  openExternalUrl,
  seedDemoIncidents,
  selectRolloutPlan,
  toggleCondition,
} from './api';
import type { ApiMode } from './api';
import { BlastRadiusGraph } from './components/BlastRadiusGraph';
import { ConditionsPanel } from './components/ConditionsPanel';
import type { NewConditionInput } from './components/ConditionsPanel';
import { GateBanner } from './components/GateBanner';
import { RolloutPanel } from './components/RolloutPanel';
import { ChecklistCard, DiffTab, FindingsTab, IncidentsTab } from './components/ReportTabs';
import {
  IconAlert,
  IconBranch,
  IconCheck,
  IconDatabase,
  IconExternal,
  IconFlag,
  IconLayers,
  IconRefresh,
  IconSearch,
  IconShield,
  IconSpark,
  IconX,
} from './components/icons';
import { Spinner, cx, formatTimeAgo, originLabel } from './components/ui';

type TabId = 'findings' | 'conditions' | 'incidents' | 'rollout' | 'diff';

interface ToastState {
  id: number;
  tone: 'success' | 'error' | 'info';
  title: string;
  message?: string;
}

function LogoMark() {
  return (
    <span className="logo-mark" aria-hidden="true">
      <svg width="34" height="34" viewBox="0 0 34 34" fill="none">
        <defs>
          <linearGradient id="gd-logo-grad" x1="0" y1="0" x2="34" y2="34" gradientUnits="userSpaceOnUse">
            <stop stopColor="#1D7AFC" />
            <stop offset="1" stopColor="#0C66E4" />
          </linearGradient>
        </defs>
        <rect width="34" height="34" rx="9" fill="url(#gd-logo-grad)" />
        <path d="M9 23V11.5l8 5.6 8-5.6V23" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="17" cy="24.5" r="1.9" fill="#8FD3FF" />
      </svg>
    </span>
  );
}

function Pillars({ presets, onPick }: { presets: DemoPreset[]; onPick: (preset: DemoPreset) => void }) {
  const pillars = [
    {
      icon: <IconLayers size={18} />,
      tone: 'blue',
      title: '1 · Blast radius & findings',
      body: 'Maps changed code to every downstream service, client, worker and table, with confirmed vs. inferred edges and diff-backed evidence.',
    },
    {
      icon: <IconShield size={18} />,
      tone: 'amber',
      title: '2 · Conditional approvals',
      body: 'Turns “fix this before rollout” review comments into tracked conditions with an owner, blocking stage and scope limit.',
    },
    {
      icon: <IconFlag size={18} />,
      tone: 'green',
      title: '3 · Rollout rehearsal',
      body: 'Compares canary, shadow and expand-migrate-contract plans, then rehearses telemetry to decide ADVANCE, HOLD or ROLLBACK.',
    },
  ];
  return (
    <section className="empty-state">
      <div className="empty-hero">
        <span className="empty-eyebrow"><IconSpark size={13} /> Pre-merge intelligence for Jira</span>
        <h1>Know what breaks before you merge.</h1>
        <p>
          GhostDeploy checks three decisions independently — <strong>Merge</strong>, <strong>Deploy</strong> and <strong>Expose</strong> — so a
          disabled feature flag never hides a destructive migration or an unconfirmed reviewer condition.
        </p>
      </div>

      <div className="pillar-grid">
        {pillars.map((pillar) => (
          <article key={pillar.title} className="pillar-card">
            <span className={cx('pillar-icon', `pillar-icon-${pillar.tone}`)}>{pillar.icon}</span>
            <h3>{pillar.title}</h3>
            <p>{pillar.body}</p>
          </article>
        ))}
      </div>

      <div className="empty-cta card">
        <div className="empty-cta-head">
          <h3>See it in two seconds — pick a demo PR</h3>
          <p>Each preset runs the full analysis pipeline and populates every tab below.</p>
        </div>
        <div className="preset-cards">
          {presets.map((preset) => (
            <button key={preset.id} type="button" className="preset-card" onClick={() => onPick(preset)}>
              <span className={cx('preset-badge', `preset-badge-${preset.badge.toLowerCase().replace(/[^a-z]+/g, '-')}`)}>{preset.badge}</span>
              <strong>{preset.label}</strong>
              <span className="preset-desc">{preset.description}</span>
              <span className="preset-url">{preset.prUrl.replace(/^https?:\/\/(www\.)?github\.com\//, 'github.com/')}</span>
            </button>
          ))}
        </div>
        <p className="empty-cta-foot">
          …or paste any public GitHub pull request URL in the bar above and press <strong>Analyze PR</strong>.
        </p>
      </div>
    </section>
  );
}

export default function App() {
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [prUrl, setPrUrl] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('findings');

  const [mode, setMode] = useState<ApiMode>(getApiMode());
  const [previewReason, setPreviewReason] = useState('');

  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<number | null>(null);

  const [pendingConditionKey, setPendingConditionKey] = useState<string | null>(null);
  const [taskBusyId, setTaskBusyId] = useState<string | null>(null);
  const [selectingPlanId, setSelectingPlanId] = useState<RolloutStrategyId | null>(null);
  const [addingCondition, setAddingCondition] = useState(false);
  const [seeding, setSeeding] = useState(false);

  const [expandedFindings, setExpandedFindings] = useState<string[]>([]);
  const [expandedFiles, setExpandedFiles] = useState<string[]>([]);
  const reportIdRef = useRef<string | null>(null);

  const showToast = useCallback((tone: ToastState['tone'], title: string, message?: string) => {
    setToast({ id: Date.now(), tone, title, message });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 5600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => onApiModeChange((nextMode, reason) => {
    setMode(nextMode);
    setPreviewReason(reason);
  }), []);

  const applyReport = useCallback((next: AnalysisReport, forceReset = false) => {
    if (forceReset || reportIdRef.current !== next.reportId) {
      reportIdRef.current = next.reportId;
      setExpandedFindings(next.findings.filter((f) => f.severity === 'critical').map((f) => f.id));
      setExpandedFiles(next.changedFiles.length > 0 ? [next.changedFiles[0].filename] : []);
    }
    setReport(next);
  }, []);

  const loadWorkspace = useCallback(async () => {
    setBootError(null);
    try {
      const state = await getWorkspaceState();
      setWorkspace(state);
      if (state.report) {
        applyReport(state.report, true);
        setPrUrl(state.report.pr.url);
        const matched = state.presets.find((preset) => preset.prUrl === state.report?.pr.url);
        if (matched) setActivePresetId(matched.id);
      }
    } catch (error) {
      setBootError(errorMessage(error));
    } finally {
      setBooted(true);
    }
  }, [applyReport]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const presets = workspace?.presets ?? [];
  const jiraContext: JiraContextInfo | null = report?.jiraContext ?? workspace?.jiraContext ?? null;

  const runAnalysis = useCallback(
    async (rawUrl?: string, presetId?: string | null) => {
      const target = (rawUrl ?? prUrl).trim();
      if (!target) {
        showToast('error', 'Pull request URL required', 'Paste a GitHub PR URL or pick one of the demo presets.');
        return;
      }
      if (analyzing) return;
      setAnalyzing(true);
      setPrUrl(target);
      setActivePresetId(presetId ?? null);
      try {
        const next = await analyzePr(target);
        applyReport(next, true);
        setTab('findings');
        showToast(
          'success',
          `Analysis ready · ${next.pr.owner}/${next.pr.repo} #${next.pr.number}`,
          `MERGE ${next.gates.merge.status} · DEPLOY ${next.gates.deploy.status} · EXPOSE ${next.gates.expose.status}`,
        );
      } catch (error) {
        showToast('error', 'Analysis failed', errorMessage(error));
      } finally {
        setAnalyzing(false);
      }
    },
    [prUrl, analyzing, applyReport, showToast],
  );

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void runAnalysis(undefined, null);
  }

  function handlePreset(preset: DemoPreset) {
    void runAnalysis(preset.prUrl, preset.id);
  }

  const handleToggleCondition = useCallback(
    async (conditionId: string, field: 'confirmed' | 'satisfied', value: boolean) => {
      setPendingConditionKey(`${conditionId}:${field}`);
      try {
        const next = await toggleCondition(conditionId, field, value);
        applyReport(next);
        const title =
          field === 'confirmed'
            ? value ? 'Draft condition confirmed' : 'Draft condition reopened'
            : value ? 'Condition marked satisfied' : 'Condition reopened';
        const message =
          field === 'confirmed'
            ? 'The condition now counts toward clearing its blocking gate.'
            : value
              ? 'Gates and readiness checklist updated live.'
              : 'Its blocking gate is now back in play.';
        showToast('success', title, message);
      } catch (error) {
        showToast('error', 'Could not update condition', errorMessage(error));
      } finally {
        setPendingConditionKey(null);
      }
    },
    [applyReport, showToast],
  );

  const handleAddCondition = useCallback(
    async (input: NewConditionInput): Promise<boolean> => {
      setAddingCondition(true);
      try {
        const next = await addCondition(input);
        applyReport(next);
        showToast('success', 'Release condition added', `“${input.title}” now blocks ${input.blocksStage} · ${input.scopeLimit}.`);
        return true;
      } catch (error) {
        showToast('error', 'Could not add condition', errorMessage(error));
        return false;
      } finally {
        setAddingCondition(false);
      }
    },
    [applyReport, showToast],
  );

  const handleSelectPlan = useCallback(
    async (planId: RolloutStrategyId) => {
      if (selectingPlanId === planId || report?.selectedRolloutPlanId === planId) return;
      setSelectingPlanId(planId);
      try {
        const next = await selectRolloutPlan(planId);
        applyReport(next);
        const chosen = next.rolloutPlans.find((p) => p.id === planId);
        if (chosen) showToast('info', `Rollout plan switched · ${chosen.name}`, `Fit score ${chosen.fitScore}% · ${chosen.stages.length} stages · rehearsal ready.`);
      } catch (error) {
        showToast('error', 'Could not select rollout plan', errorMessage(error));
      } finally {
        setSelectingPlanId(null);
      }
    },
    [selectingPlanId, report?.selectedRolloutPlanId, applyReport, showToast],
  );

  const runCreateTask = useCallback(
    async (fromId: string, title: string, description: string) => {
      setTaskBusyId(fromId);
      try {
        const result = await createJiraTask({ fromId, title, description });
        applyReport(result.report);
        showToast('success', `Created ${result.jiraKey} in Jira`, `“${title}” is now tracked with its evidence attached.`);
      } catch (error) {
        showToast('error', 'Could not create Jira task', errorMessage(error));
      } finally {
        setTaskBusyId(null);
      }
    },
    [applyReport, showToast],
  );

  function handleCreateTaskFromFinding(finding: Finding) {
    const description = [
      finding.description,
      '',
      `Why it matters: ${finding.whyItMatters}`,
      '',
      `Evidence (${finding.file ?? 'diff'}):`,
      finding.evidence,
      '',
      `Recommendation: ${finding.recommendation}`,
      '',
      `Blocks stage: ${finding.blocksStage}`,
      `Owner: ${finding.owner}`,
      `Confidence: ${finding.confidence}`,
      'Created by GhostDeploy from PR analysis.',
    ].join('\n');
    void runCreateTask(finding.id, finding.title, description);
  }

  function handleCreateTaskFromCondition(condition: ReleaseCondition) {
    const description = [
      condition.detail,
      '',
      `Blocks stage: ${condition.blocksStage}`,
      `Scope limit: ${condition.scopeLimit}`,
      `Owner: ${condition.owner}`,
      `Origin: ${originLabel(condition.origin)}`,
      condition.sourceQuote
        ? `\nSource: “${condition.sourceQuote}” — @${condition.sourceAuthor ?? 'reviewer'}${condition.sourceUrl ? ` (${condition.sourceUrl})` : ''}`
        : '',
      '',
      'Created by GhostDeploy from a tracked release condition.',
    ].join('\n');
    void runCreateTask(condition.id, condition.title, description);
  }

  const handleSeed = useCallback(async () => {
    if (seeding) return;
    setSeeding(true);
    try {
      const result = await seedDemoIncidents();
      if (result.report) applyReport(result.report);
      const keys = result.createdKeys ?? [];
      if (keys.length > 0) {
        showToast(
          'success',
          `Seeded ${keys.length} demo Jira incident${keys.length === 1 ? '' : 's'}`,
          `${keys.join(', ')} created in Jira and matched against the current analysis.`,
        );
      } else {
        showToast(
          'info',
          'Nothing new to seed',
          result.report ? 'Demo incidents are already present for this workspace.' : 'Run an analysis first so seeded incidents can be matched to a PR.',
        );
      }
    } catch (error) {
      showToast('error', 'Could not seed demo incidents', errorMessage(error));
    } finally {
      setSeeding(false);
    }
  }, [seeding, applyReport, showToast]);

  function jiraUrlFor(key: string): string | undefined {
    const task = report?.createdTasks.find((t) => t.jiraKey === key);
    if (task) return task.url;
    const base = report?.jiraContext.siteUrl ?? workspace?.jiraContext.siteUrl;
    return base ? `${base.replace(/\/+$/, '')}/browse/${key}` : undefined;
  }

  const handleOpenUrl = useCallback((url: string) => {
    void openExternalUrl(url);
  }, []);

  const contextLabel = jiraContext
    ? jiraContext.isProjectPage && jiraContext.projectKey
      ? `Project ${jiraContext.projectKey}`
      : jiraContext.issueKey
        ? `Issue ${jiraContext.issueKey}`
        : jiraContext.projectKey
          ? `Project ${jiraContext.projectKey}`
          : 'Jira workspace'
    : 'Jira workspace';

  const conditions = report?.conditions ?? [];
  const satisfiedConditions = conditions.filter((c) => c.satisfied).length;
  const openConditions = conditions.filter((c) => !c.confirmed || !c.satisfied).length;
  const hasSevereFinding = (report?.findings ?? []).some((f) => f.severity === 'critical' || f.severity === 'high');

  const tabs: Array<{ id: TabId; label: string; badge: string; tone: string }> = report
    ? [
        { id: 'findings', label: 'Findings & Risks', badge: String(report.findings.length), tone: hasSevereFinding ? 'danger' : 'neutral' },
        { id: 'conditions', label: 'Release Conditions', badge: `${satisfiedConditions}/${conditions.length}`, tone: openConditions === 0 ? 'ok' : 'warn' },
        { id: 'incidents', label: 'Historical Incidents', badge: String(report.incidents.length), tone: report.incidents.length > 0 ? 'neutral' : 'muted' },
        { id: 'rollout', label: 'Rollout Plans', badge: String(report.rolloutPlans.length), tone: 'blue' },
        { id: 'diff', label: 'PR Diff & Reviews', badge: String(report.changedFiles.length), tone: 'neutral' },
      ]
    : [];

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <LogoMark />
          <div className="brand-text">
            <span className="brand-name">GhostDeploy</span>
            <span className="brand-tag">Pre-merge intelligence · Merge → Deploy → Expose</span>
          </div>
        </div>
        <div className="header-actions">
          <span className="jira-chip-static" title={jiraContext?.issueSummary ?? jiraContext?.siteUrl ?? 'Jira context'}>
            <IconFlag size={13} />
            {contextLabel}
          </span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => void handleSeed()} disabled={seeding}>
            {seeding ? <Spinner size={12} /> : <IconDatabase size={13} />}
            {seeding ? 'Seeding…' : workspace && workspace.seededIncidentsCount > 0 ? `Seed Demo Incidents (${workspace.seededIncidentsCount})` : 'Seed Demo Jira Incidents'}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void runAnalysis(report?.pr.url, activePresetId)}
            disabled={!report || analyzing}
            title={report ? 'Re-run the analysis on the current pull request' : 'Analyze a PR first'}
          >
            {analyzing && !!report ? <Spinner size={12} light /> : <IconRefresh size={13} />}
            Re-run Analysis
          </button>
        </div>
      </header>

      {mode === 'preview' ? (
        <div className="preview-banner" role="status">
          <span className="preview-tag"><IconSpark size={12} /> Local preview</span>
          <span>
            <code>@forge/bridge</code> invoke isn’t available outside Jira, so GhostDeploy is showing deterministic demo data.
            Inside Jira every action calls the real Forge resolvers.
          </span>
          {previewReason ? <span className="preview-reason" title={previewReason}>bridge: unavailable</span> : null}
        </div>
      ) : null}

      <section className="pr-bar card">
        <form className="pr-form" onSubmit={handleSubmit}>
          <label className="pr-input-wrap">
            <span className="pr-input-icon"><IconBranch size={16} /></span>
            <input
              type="url"
              className="pr-input"
              value={prUrl}
              onChange={(event) => setPrUrl(event.target.value)}
              placeholder="Paste a GitHub pull request URL — https://github.com/owner/repo/pull/123"
              aria-label="GitHub pull request URL"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <button type="submit" className="btn btn-primary btn-analyze" disabled={analyzing}>
            {analyzing ? <Spinner size={14} light /> : <IconSearch size={15} />}
            {analyzing ? 'Analyzing PR…' : 'Analyze PR'}
          </button>
        </form>

        <div className="preset-row">
          <span className="preset-row-label">One-click demos</span>
          <div className="preset-chips">
            {presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={cx('preset-chip', activePresetId === preset.id && 'preset-chip-active')}
                onClick={() => handlePreset(preset)}
                disabled={analyzing}
                title={preset.description}
              >
                <span className={cx('preset-chip-badge', `preset-badge-${preset.badge.toLowerCase().replace(/[^a-z]+/g, '-')}`)}>{preset.badge}</span>
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <main className="app-main">
        {!booted ? (
          <div className="boot-state card">
            <Spinner size={22} />
            <div>
              <strong>Connecting to Jira…</strong>
              <span>Loading workspace state and checking the Forge bridge.</span>
            </div>
          </div>
        ) : bootError ? (
          <div className="boot-state card boot-error">
            <span className="boot-error-icon"><IconAlert size={18} /></span>
            <div>
              <strong>Could not load the GhostDeploy workspace</strong>
              <span>{bootError}</span>
            </div>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => void loadWorkspace()}>
              <IconRefresh size={13} /> Retry
            </button>
          </div>
        ) : report ? (
          <>
            <section className="pr-summary card">
              <div className="pr-summary-main">
                <div className="pr-repo-line">
                  <span className="pr-repo">{report.pr.owner} / {report.pr.repo}</span>
                  <span className="pr-number">#{report.pr.number}</span>
                  <span className={cx('pr-state', report.pr.merged ? 'pr-state-merged' : report.pr.state === 'open' ? 'pr-state-open' : 'pr-state-other')}>
                    {report.pr.merged ? 'MERGED' : report.pr.state.toUpperCase()}
                  </span>
                  <span className="pr-branch"><IconBranch size={12} /> {report.pr.headBranch} → {report.pr.baseBranch}</span>
                  <code className="pr-sha">{report.pr.headSha}</code>
                </div>
                <h1 className="pr-title">{report.pr.title}</h1>
                <p className="pr-byline">
                  by <strong>@{report.pr.author}</strong> · analyzed {formatTimeAgo(report.analyzedAt)} · PR fetched {formatTimeAgo(report.pr.fetchedAt)}
                  {report.pr.body ? <span className="pr-body-snippet"> · {report.pr.body}</span> : null}
                </p>
              </div>
              <div className="pr-summary-side">
                <button type="button" className="btn btn-outline btn-sm" onClick={() => handleOpenUrl(report.pr.url)}>
                  <IconExternal size={13} /> Open PR on GitHub
                </button>
                <span className="report-id">Report {report.reportId}</span>
              </div>
            </section>

            <GateBanner report={report} />

            <div className="main-grid">
              <BlastRadiusGraph graph={report.blastRadius} />
              <ChecklistCard checklist={report.checklist} />
            </div>

            <section className="tabs-section">
              <nav className="tabs-nav" role="tablist" aria-label="Analysis detail tabs">
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.id}
                    className={cx('tab-btn', tab === t.id && 'tab-btn-active')}
                    onClick={() => setTab(t.id)}
                  >
                    <span className="tab-label">{t.label}</span>
                    <span className={cx('tab-badge', `tab-badge-${t.tone}`)}>{t.badge}</span>
                  </button>
                ))}
              </nav>

              <div className="tab-panel" role="tabpanel">
                {tab === 'findings' ? (
                  <FindingsTab
                    findings={report.findings}
                    expanded={expandedFindings}
                    taskBusyId={taskBusyId}
                    jiraUrlFor={jiraUrlFor}
                    onToggleExpand={(id) =>
                      setExpandedFindings((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
                    }
                    onCreateTask={handleCreateTaskFromFinding}
                    onOpenUrl={handleOpenUrl}
                  />
                ) : null}

                {tab === 'conditions' ? (
                  <ConditionsPanel
                    conditions={report.conditions}
                    pendingKey={pendingConditionKey}
                    taskBusyId={taskBusyId}
                    adding={addingCondition}
                    jiraUrlFor={jiraUrlFor}
                    onToggle={(id, field, value) => void handleToggleCondition(id, field, value)}
                    onCreateTask={handleCreateTaskFromCondition}
                    onAdd={handleAddCondition}
                    onOpenUrl={handleOpenUrl}
                  />
                ) : null}

                {tab === 'incidents' ? (
                  <IncidentsTab incidents={report.incidents} seeding={seeding} onSeed={() => void handleSeed()} onOpenUrl={handleOpenUrl} />
                ) : null}

                {tab === 'rollout' ? (
                  <RolloutPanel
                    plans={report.rolloutPlans}
                    selectedId={report.selectedRolloutPlanId}
                    combinedSequence={report.combinedRolloutSequence}
                    selectingId={selectingPlanId}
                    onSelect={(id) => void handleSelectPlan(id)}
                  />
                ) : null}

                {tab === 'diff' ? (
                  <DiffTab
                    pr={report.pr}
                    files={report.changedFiles}
                    comments={report.reviewComments}
                    expandedFiles={expandedFiles}
                    onToggleFile={(filename) =>
                      setExpandedFiles((prev) => (prev.includes(filename) ? prev.filter((x) => x !== filename) : [...prev, filename]))
                    }
                    onOpenUrl={handleOpenUrl}
                  />
                ) : null}
              </div>
            </section>
          </>
        ) : (
          <Pillars presets={presets} onPick={handlePreset} />
        )}
      </main>

      <footer className="app-footer">
        <span><IconCheck size={12} /> Advisory pre-merge gates — reviewers keep the final judgment.</span>
        <span className="footer-sep">·</span>
        <span>GhostDeploy for Jira · Forge Custom UI</span>
      </footer>

      {toast ? (
        <div key={toast.id} className={cx('toast', `toast-${toast.tone}`)} role="status" aria-live="polite">
          <span className="toast-icon">
            {toast.tone === 'success' ? <IconCheck size={15} strokeWidth={2.6} /> : toast.tone === 'error' ? <IconAlert size={15} /> : <IconSpark size={15} />}
          </span>
          <div className="toast-body">
            <strong>{toast.title}</strong>
            {toast.message ? <span>{toast.message}</span> : null}
          </div>
          <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={() => setToast(null)}>
            <IconX size={14} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
