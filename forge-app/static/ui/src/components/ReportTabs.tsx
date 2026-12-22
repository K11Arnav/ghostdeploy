import { useState } from 'react';
import type { ChangedFileSummary, ChecklistItem, Finding, HistoricalIncident, PullRequestSummary, ReviewCommentExcerpt, Severity } from '../../../../src/shared/types';
import { IconAlert, IconBranch, IconCheck, IconChevron, IconClock, IconDatabase, IconExternal, IconLink, IconPlus, IconQuote, IconShield, IconSpark, IconX } from './icons';
import { CheckIcon, RiskPill, SectionLabel, Spinner, StagePill, cx, formatTimeAgo } from './ui';

/* ------------------------------------------------------------------ */
/*  Review readiness checklist                                         */
/* ------------------------------------------------------------------ */

export function ChecklistCard({ checklist }: { checklist: ChecklistItem[] }) {
  const passes = checklist.filter((item) => item.status === 'pass').length;
  return (
    <section className="card checklist-card">
      <div className="card-head">
        <div className="card-head-title">
          <span className="card-icon card-icon-green"><IconShield size={15} /></span>
          <div>
            <h2>Review Readiness</h2>
            <p className="card-sub">{passes} of {checklist.length} checks passing</p>
          </div>
        </div>
      </div>
      <ul className="checklist">
        {checklist.map((item) => (
          <li key={item.id} className={cx('checklist-item', `check-${item.status}`)}>
            <span className={cx('check-badge', `check-badge-${item.status}`)}>
              <CheckIcon status={item.status} />
            </span>
            <div className="checklist-text">
              <div className="checklist-label-row">
                <strong>{item.label}</strong>
                <span className={cx('check-status-text', `check-text-${item.status}`)}>{item.status.toUpperCase()}</span>
              </div>
              <p>{item.detail}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="checklist-foot">
        <IconSpark size={12} /> Re-evaluated on every push, condition change and rollout selection.
      </p>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/*  Findings & Risks                                                   */
/* ------------------------------------------------------------------ */

const CATEGORY_LABEL: Record<Finding['category'], string> = {
  'api-contract': 'API Contract',
  'schema-migration': 'Schema Migration',
  'test-gap': 'Test Gap',
  'failure-mode': 'Failure Mode',
  performance: 'Performance',
  'feature-flag': 'Feature Flag',
  'incident-overlap': 'Incident Overlap',
};

const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];

interface FindingsProps {
  findings: Finding[];
  expanded: string[];
  taskBusyId: string | null;
  jiraUrlFor: (key: string) => string | undefined;
  onToggleExpand: (id: string) => void;
  onCreateTask: (finding: Finding) => void;
  onOpenUrl: (url: string) => void;
}

export function FindingsTab({ findings, expanded, taskBusyId, jiraUrlFor, onToggleExpand, onCreateTask, onOpenUrl }: FindingsProps) {
  const [filter, setFilter] = useState<'all' | Severity>('all');
  const counts = SEVERITIES.reduce<Record<Severity, number>>((acc, sev) => {
    acc[sev] = findings.filter((f) => f.severity === sev).length;
    return acc;
  }, { critical: 0, high: 0, medium: 0, low: 0 });

  const visible = filter === 'all' ? findings : findings.filter((f) => f.severity === filter);

  return (
    <div className="findings-tab">
      <div className="filter-row">
        <div className="filter-chips" role="tablist" aria-label="Filter findings by severity">
          <button type="button" className={cx('filter-chip', filter === 'all' && 'filter-chip-on')} onClick={() => setFilter('all')}>
            All <span>{findings.length}</span>
          </button>
          {SEVERITIES.map((sev) => (
            <button
              key={sev}
              type="button"
              className={cx('filter-chip', `filter-chip-${sev}`, filter === sev && 'filter-chip-on')}
              onClick={() => setFilter(sev)}
              disabled={counts[sev] === 0}
            >
              <span className={cx('sev-dot', `sev-dot-${sev}`)} />
              {sev.toUpperCase()} <span>{counts[sev]}</span>
            </button>
          ))}
        </div>
        <span className="filter-hint">Click a card to expand evidence, impact and recommendation.</span>
      </div>

      {visible.length === 0 ? (
        <div className="empty-inline card">No findings at this severity. {filter !== 'all' ? 'Switch back to All to see the rest.' : ''}</div>
      ) : (
        <ul className="finding-list">
          {visible.map((finding) => {
            const open = expanded.includes(finding.id);
            const busy = taskBusyId === finding.id;
            const linkedUrl = finding.linkedJiraKey ? jiraUrlFor(finding.linkedJiraKey) : undefined;
            return (
              <li key={finding.id} className={cx('finding-card card', `finding-${finding.severity}`, open && 'finding-open')}>
                <button
                  type="button"
                  className="finding-head"
                  aria-expanded={open}
                  onClick={() => onToggleExpand(finding.id)}
                >
                  <span className={cx('sev-bar', `sev-bar-${finding.severity}`)} />
                  <span className="finding-head-main">
                    <span className="finding-title-row">
                      <RiskPill risk={finding.severity} />
                      <span className="category-chip">{CATEGORY_LABEL[finding.category] ?? finding.category}</span>
                      <span className="finding-title">{finding.title}</span>
                    </span>
                    <span className="finding-subline">
                      <span>Blocks <strong>{finding.blocksStage}</strong></span>
                      <span className="sep">·</span>
                      <span>Owner <strong>{finding.owner}</strong></span>
                      <span className="sep">·</span>
                      <span>Confidence <strong>{finding.confidence}</strong></span>
                      {finding.file ? (
                        <>
                          <span className="sep">·</span>
                          <code className="inline-file">{finding.file}</code>
                        </>
                      ) : null}
                    </span>
                  </span>
                  <span className="finding-head-right">
                    {finding.linkedJiraKey ? (
                      <span
                        role="button"
                        tabIndex={0}
                        className="jira-chip"
                        onClick={(event) => {
                          event.stopPropagation();
                          if (linkedUrl) onOpenUrl(linkedUrl);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && linkedUrl) {
                            event.stopPropagation();
                            onOpenUrl(linkedUrl);
                          }
                        }}
                      >
                        <IconLink size={12} /> {finding.linkedJiraKey} <IconExternal size={11} />
                      </span>
                    ) : (
                      <span
                        role="button"
                        tabIndex={0}
                        className={cx('btn btn-outline btn-sm', busy && 'btn-busy')}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (!busy) onCreateTask(finding);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            event.stopPropagation();
                            if (!busy) onCreateTask(finding);
                          }
                        }}
                      >
                        {busy ? <Spinner size={12} /> : <IconPlus size={13} strokeWidth={2.2} />}
                        {busy ? 'Creating…' : 'Create Jira Task'}
                      </span>
                    )}
                    <span className={cx('expand-chevron', open && 'expand-chevron-open')}>
                      <IconChevron size={16} />
                    </span>
                  </span>
                </button>

                {open ? (
                  <div className="finding-body">
                    <p className="finding-description">{finding.description}</p>
                    <div className="finding-cols">
                      <div className="finding-why">
                        <SectionLabel>Why it matters</SectionLabel>
                        <p>{finding.whyItMatters}</p>
                      </div>
                      <div className="finding-rec">
                        <SectionLabel>Recommendation</SectionLabel>
                        <p>{finding.recommendation}</p>
                      </div>
                    </div>
                    <div className="evidence-block">
                      <div className="evidence-block-head">
                        <IconBranch size={12} /> Diff evidence {finding.file ? <code>{finding.file}</code> : null}
                      </div>
                      <pre>{finding.evidence}</pre>
                    </div>
                    <div className="finding-foot">
                      <StagePill stage={finding.blocksStage} prefix="MUST CLEAR BEFORE" />
                      <span className="owner-chip">Owner · <strong>{finding.owner}</strong></span>
                      <span className="confidence-chip">Confidence · {finding.confidence}</span>
                    </div>
                  </div>
                ) : (
                  <div className="finding-collapsed-hint">
                    <span>{finding.whyItMatters}</span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Historical incidents                                               */
/* ------------------------------------------------------------------ */

interface IncidentsProps {
  incidents: HistoricalIncident[];
  seeding: boolean;
  onSeed: () => void;
  onOpenUrl: (url: string) => void;
}

export function IncidentsTab({ incidents, seeding, onSeed, onOpenUrl }: IncidentsProps) {
  return (
    <div className="incidents-tab">
      <div className="incident-topline">
        <div>
          <h3 className="block-title">Historical incidents matched to this PR</h3>
          <p className="block-sub">
            Past Jira incidents that touched the same paths, contracts or failure modes — with the regression check each one demands.
          </p>
        </div>
        <button type="button" className="btn btn-outline btn-sm" onClick={onSeed} disabled={seeding}>
          {seeding ? <Spinner size={12} /> : <IconDatabase size={13} />}
          {seeding ? 'Seeding…' : 'Seed Demo Incidents'}
        </button>
      </div>

      {incidents.length === 0 ? (
        <div className="incident-empty card">
          <span className="empty-icon"><IconDatabase size={22} /></span>
          <h4>No historical incidents matched yet</h4>
          <p>
            Seed realistic demo incidents into Jira so GhostDeploy can match them against this change and attach the required
            regression checks.
          </p>
          <button type="button" className="btn btn-primary" onClick={onSeed} disabled={seeding}>
            {seeding ? <Spinner size={13} light /> : <IconDatabase size={14} />}
            {seeding ? 'Seeding demo incidents…' : 'Seed Demo Jira Incidents'}
          </button>
        </div>
      ) : (
        <ul className="incident-list">
          {incidents.map((incident) => (
            <li key={incident.jiraKey} className="incident-card card">
              <div className="incident-head">
                <div className="incident-head-left">
                  <button type="button" className="incident-key" onClick={() => onOpenUrl(incident.url)}>
                    {incident.jiraKey} <IconExternal size={12} />
                  </button>
                  <h4>{incident.summary}</h4>
                </div>
                <div className="incident-head-right">
                  <span className={cx('status-chip', incident.status.toLowerCase() === 'done' ? 'status-done' : 'status-other')}>
                    {incident.status}
                  </span>
                  <span className="priority-chip">{incident.priority}</span>
                  <span className={cx('source-chip', incident.source === 'jira-live' ? 'source-live' : 'source-demo')}>
                    {incident.source === 'jira-live' ? 'Jira live' : 'Demo reference'}
                  </span>
                </div>
              </div>

              <div className="overlap-row">
                <span className="overlap-label">Overlap</span>
                <div className="overlap-track" role="img" aria-label={`${incident.overlapScore}% overlap`}>
                  <div
                    className={cx('overlap-fill', incident.overlapScore >= 80 ? 'overlap-high' : incident.overlapScore >= 55 ? 'overlap-mid' : 'overlap-low')}
                    style={{ width: `${Math.max(4, Math.min(100, incident.overlapScore))}%` }}
                  />
                </div>
                <span className="overlap-score">{incident.overlapScore}%</span>
              </div>

              <p className="incident-reason"><strong>Why it matched:</strong> {incident.matchedReason}</p>

              <div className="regression-box">
                <span className="regression-icon"><IconCheck size={13} strokeWidth={2.4} /></span>
                <div>
                  <span className="regression-label">Required regression check</span>
                  <p>{incident.requiredRegressionCheck}</p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  PR Diff & Reviews                                                  */
/* ------------------------------------------------------------------ */

const FILE_STATUS_LABEL: Record<string, string> = {
  added: 'A',
  modified: 'M',
  removed: 'D',
  renamed: 'R',
  copied: 'C',
};

const CI_ICON: Record<string, 'pass' | 'fail' | 'warn' | 'unknown'> = {
  success: 'pass',
  neutral: 'pass',
  skipped: 'unknown',
  failure: 'fail',
  cancelled: 'fail',
  timed_out: 'fail',
  action_required: 'fail',
  pending: 'warn',
  queued: 'warn',
  in_progress: 'warn',
};

interface DiffProps {
  pr: PullRequestSummary;
  files: ChangedFileSummary[];
  comments: ReviewCommentExcerpt[];
  expandedFiles: string[];
  onToggleFile: (filename: string) => void;
  onOpenUrl: (url: string) => void;
}

export function DiffTab({ pr, files, comments, expandedFiles, onToggleFile, onOpenUrl }: DiffProps) {
  return (
    <div className="diff-tab">
      <div className="diff-grid">
        <section className="card diff-files-card">
          <div className="card-head">
            <div className="card-head-title">
              <span className="card-icon card-icon-blue"><IconBranch size={15} /></span>
              <div>
                <h2>Changed Files</h2>
                <p className="card-sub">
                  {pr.changedFilesCount} files · <span className="text-ok">+{pr.additions}</span> / <span className="text-danger">−{pr.deletions}</span> · head {pr.headSha}
                </p>
              </div>
            </div>
          </div>
          {files.length === 0 ? (
            <div className="empty-inline">No file patches were captured for this snapshot.</div>
          ) : (
            <ul className="file-list">
              {files.map((file) => {
                const open = expandedFiles.includes(file.filename);
                return (
                  <li key={file.filename} className={cx('file-row', open && 'file-row-open')}>
                    <button type="button" className="file-row-head" aria-expanded={open} onClick={() => onToggleFile(file.filename)}>
                      <span className={cx('file-status', `file-status-${file.status}`)}>{FILE_STATUS_LABEL[file.status] ?? 'M'}</span>
                      <code className="file-name">{file.filename}</code>
                      <span className={cx('category-pill', `category-${file.category}`)}>{file.category}</span>
                      <span className="file-stat">
                        <span className="text-ok">+{file.additions}</span>
                        <span className="text-danger">−{file.deletions}</span>
                      </span>
                      <IconChevron size={14} className={cx('chevron', open && 'chevron-open')} />
                    </button>
                    {open ? (
                      <pre className="patch-block">
                        {file.patchPreview.split('\n').map((line, i) => (
                          <span
                            key={i}
                            className={cx(
                              'patch-line',
                              line.startsWith('+') && !line.startsWith('+++') && 'patch-add',
                              line.startsWith('-') && !line.startsWith('---') && 'patch-del',
                              (line.startsWith('@@') || line.startsWith('+++') || line.startsWith('---')) && 'patch-meta',
                            )}
                          >
                            {line || ' '}
                            {'\n'}
                          </span>
                        ))}
                      </pre>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="diff-side">
          <section className="card ci-card">
            <div className="card-head">
              <div className="card-head-title">
                <span className={cx('card-icon', pr.ciStatus === 'passing' ? 'card-icon-green' : pr.ciStatus === 'failing' ? 'card-icon-red' : 'card-icon-amber')}>
                  {pr.ciStatus === 'failing' ? <IconX size={15} /> : pr.ciStatus === 'passing' ? <IconCheck size={15} /> : <IconClock size={15} />}
                </span>
                <div>
                  <h2>CI Checks</h2>
                  <p className="card-sub">Status: {pr.ciStatus}</p>
                </div>
              </div>
            </div>
            {pr.ciChecks.length === 0 ? (
              <div className="empty-inline">No check runs were reported.</div>
            ) : (
              <ul className="ci-list">
                {pr.ciChecks.map((check) => {
                  const tone = CI_ICON[check.conclusion] ?? 'unknown';
                  return (
                    <li key={check.name} className="ci-row">
                      <span className={cx('check-badge', `check-badge-${tone}`)}>
                        <CheckIcon status={tone} />
                      </span>
                      <span className="ci-name">{check.name}</span>
                      <span className={cx('ci-conclusion', `check-text-${tone}`)}>{check.conclusion.replace(/_/g, ' ')}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="card reviews-card">
            <div className="card-head">
              <div className="card-head-title">
                <span className="card-icon card-icon-amber"><IconQuote size={15} /></span>
                <div>
                  <h2>PR Reviews</h2>
                  <p className="card-sub">{comments.length} comment{comments.length === 1 ? '' : 's'} · conditional signals highlighted</p>
                </div>
              </div>
            </div>
            {comments.length === 0 ? (
              <div className="empty-inline">No review comments were found on this PR.</div>
            ) : (
              <ul className="review-list">
                {comments.map((comment, index) => (
                  <li key={`${comment.author}-${index}`} className={cx('review-card', comment.flaggedAsConditional && 'review-conditional')}>
                    <div className="review-head">
                      <span className="avatar">{comment.author.slice(0, 2).toUpperCase()}</span>
                      <div className="review-author-block">
                        <strong>@{comment.author}</strong>
                        <span className="review-time">{formatTimeAgo(comment.createdAt)}</span>
                      </div>
                      <span className={cx('review-state', `review-state-${comment.state.toLowerCase()}`)}>{comment.state}</span>
                      {comment.flaggedAsConditional ? (
                        <span className="conditional-flag"><IconAlert size={11} /> Conditional signal</span>
                      ) : null}
                    </div>
                    <p className="review-body">{comment.body}</p>
                    <div className="review-foot">
                      <button type="button" className="link-btn" onClick={() => onOpenUrl(comment.url)}>
                        <IconLink size={12} /> View on GitHub <IconExternal size={11} />
                      </button>
                      {comment.flaggedAsConditional ? <span className="review-foot-note">Turned into a tracked condition below</span> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
