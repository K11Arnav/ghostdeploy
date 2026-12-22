import { useState } from 'react';
import type { FormEvent } from 'react';
import type { GateStage, ReleaseCondition } from '../../../../src/shared/types';
import { IconAlert, IconCheck, IconChevron, IconExternal, IconFlag, IconLink, IconPlus, IconQuote } from './icons';
import { OriginBadge, SectionLabel, Spinner, StagePill, cx } from './ui';

export interface NewConditionInput {
  title: string;
  detail: string;
  owner: string;
  blocksStage: GateStage;
  scopeLimit: string;
}

interface Props {
  conditions: ReleaseCondition[];
  pendingKey: string | null;
  taskBusyId: string | null;
  adding: boolean;
  jiraUrlFor: (key: string) => string | undefined;
  onToggle: (conditionId: string, field: 'confirmed' | 'satisfied', value: boolean) => void;
  onCreateTask: (condition: ReleaseCondition) => void;
  onAdd: (input: NewConditionInput) => Promise<boolean>;
  onOpenUrl: (url: string) => void;
}

const STAGES: GateStage[] = ['MERGE', 'DEPLOY', 'EXPOSE'];

export function ConditionsPanel({
  conditions,
  pendingKey,
  taskBusyId,
  adding,
  jiraUrlFor,
  onToggle,
  onCreateTask,
  onAdd,
  onOpenUrl,
}: Props) {
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [owner, setOwner] = useState('');
  const [blocksStage, setBlocksStage] = useState<GateStage>('EXPOSE');
  const [scopeLimit, setScopeLimit] = useState('');

  const total = conditions.length;
  const satisfied = conditions.filter((c) => c.satisfied).length;
  const drafts = conditions.filter((c) => !c.confirmed).length;
  const open = conditions.filter((c) => !c.confirmed || !c.satisfied).length;
  const pct = total === 0 ? 0 : Math.round((satisfied / total) * 100);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || !detail.trim()) return;
    const ok = await onAdd({
      title: title.trim(),
      detail: detail.trim(),
      owner: owner.trim() || 'unassigned',
      blocksStage,
      scopeLimit: scopeLimit.trim() || 'all environments',
    });
    if (ok) {
      setTitle('');
      setDetail('');
      setOwner('');
      setScopeLimit('');
      setBlocksStage('EXPOSE');
      setFormOpen(false);
    }
  }

  return (
    <section className="conditions-panel">
      <div className="conditions-summary card">
        <div className="conditions-summary-text">
          <div className="conditions-summary-title">
            <span className="card-icon card-icon-amber"><IconFlag size={15} /></span>
            <div>
              <h3>Conditional approval tracker</h3>
              <p className="card-sub">
                Review promises become tracked conditions with an owner, a blocking stage and a scope limit.
              </p>
            </div>
          </div>
          <div className="conditions-stats">
            <div className="cond-stat">
              <span className="cond-stat-value cond-stat-ok">{satisfied}<span className="cond-stat-dim">/{total}</span></span>
              <span className="cond-stat-label">Satisfied</span>
            </div>
            <div className="cond-stat">
              <span className="cond-stat-value cond-stat-warn">{drafts}</span>
              <span className="cond-stat-label">Drafts to confirm</span>
            </div>
            <div className="cond-stat">
              <span className="cond-stat-value cond-stat-danger">{open}</span>
              <span className="cond-stat-label">Still open</span>
            </div>
          </div>
        </div>
        <div className="progress-track" aria-label={`${pct}% of conditions satisfied`}>
          <div className={cx('progress-fill', open === 0 && total > 0 ? 'progress-fill-ok' : 'progress-fill-warn')} style={{ width: `${pct}%` }} />
        </div>
      </div>

      {conditions.length === 0 ? (
        <div className="empty-inline card">
          No release conditions yet. Add one manually, or confirm draft conditions inferred from the PR review.
        </div>
      ) : (
        <ul className="condition-list">
          {conditions.map((condition) => {
            const confirmBusy = pendingKey === `${condition.id}:confirmed`;
            const satisfyBusy = pendingKey === `${condition.id}:satisfied`;
            const taskBusy = taskBusyId === condition.id;
            const linkedUrl = condition.linkedJiraKey ? jiraUrlFor(condition.linkedJiraKey) : undefined;
            return (
              <li key={condition.id} className={cx('condition-card', condition.satisfied && 'condition-satisfied', !condition.confirmed && 'condition-draft')}>
                <div className="condition-main">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={condition.satisfied}
                    aria-label={condition.satisfied ? 'Mark condition not satisfied' : 'Mark condition satisfied'}
                    className={cx('satisfy-box', condition.satisfied && 'satisfy-box-on')}
                    disabled={satisfyBusy}
                    onClick={() => onToggle(condition.id, 'satisfied', !condition.satisfied)}
                    title={condition.satisfied ? 'Mark as not satisfied' : 'Mark as satisfied'}
                  >
                    {satisfyBusy ? <Spinner size={12} light={condition.satisfied} /> : condition.satisfied ? <IconCheck size={14} strokeWidth={2.8} /> : null}
                  </button>

                  <div className="condition-body">
                    <div className="condition-title-row">
                      <h4 className="condition-title">{condition.title}</h4>
                      <div className="condition-tags">
                        <OriginBadge origin={condition.origin} />
                        <StagePill stage={condition.blocksStage} />
                        <span className="scope-pill" title="Scope limit">
                          <IconShieldMini /> {condition.scopeLimit}
                        </span>
                      </div>
                    </div>
                    <p className="condition-detail">{condition.detail}</p>

                    {condition.sourceQuote ? (
                      <blockquote className="condition-quote">
                        <span className="quote-icon"><IconQuote size={13} /></span>
                        <div>
                          <p>“{condition.sourceQuote}”</p>
                          <footer>
                            {condition.sourceUrl ? (
                              <button type="button" className="author-link" onClick={() => onOpenUrl(condition.sourceUrl as string)}>
                                @{condition.sourceAuthor ?? 'reviewer'} <IconExternal size={11} />
                              </button>
                            ) : (
                              <span className="author-link-static">@{condition.sourceAuthor ?? 'reviewer'}</span>
                            )}
                            <span className="quote-source">PR review comment</span>
                          </footer>
                        </div>
                      </blockquote>
                    ) : null}

                    <div className="condition-meta-row">
                      <span className="owner-chip">Owner · <strong>{condition.owner}</strong></span>
                      {condition.satisfied ? <span className="cond-state cond-state-ok">Satisfied</span> : <span className="cond-state cond-state-open">Not yet satisfied</span>}
                      {condition.confirmed ? (
                        <span className="cond-state cond-state-neutral">Confirmed</span>
                      ) : (
                        <span className="cond-state cond-state-draft">Draft · needs confirmation</span>
                      )}
                    </div>

                    <div className="condition-actions">
                      {!condition.confirmed ? (
                        <button
                          type="button"
                          className="btn btn-amber btn-sm"
                          disabled={confirmBusy}
                          onClick={() => onToggle(condition.id, 'confirmed', true)}
                        >
                          {confirmBusy ? <Spinner size={12} light /> : <IconCheck size={13} strokeWidth={2.4} />}
                          Confirm Draft
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={cx('btn btn-sm', condition.satisfied ? 'btn-soft' : 'btn-outline')}
                        disabled={satisfyBusy}
                        onClick={() => onToggle(condition.id, 'satisfied', !condition.satisfied)}
                      >
                        {condition.satisfied ? 'Reopen' : 'Mark Satisfied'}
                      </button>

                      <span className="actions-spacer" />

                      {condition.linkedJiraKey ? (
                        <button
                          type="button"
                          className="jira-chip"
                          onClick={() => linkedUrl && onOpenUrl(linkedUrl)}
                          title={`Open ${condition.linkedJiraKey} in Jira`}
                        >
                          <IconLink size={12} />
                          {condition.linkedJiraKey}
                          <IconExternal size={11} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          disabled={taskBusy}
                          onClick={() => onCreateTask(condition)}
                        >
                          {taskBusy ? <Spinner size={12} /> : <IconPlus size={13} strokeWidth={2.2} />}
                          {taskBusy ? 'Creating…' : 'Create Jira Task'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="add-condition-wrap">
        <button
          type="button"
          className="btn btn-outline add-condition-toggle"
          aria-expanded={formOpen}
          onClick={() => setFormOpen((v) => !v)}
        >
          <IconPlus size={14} strokeWidth={2.2} />
          Add Release Condition
          <IconChevron size={14} className={cx('chevron', formOpen && 'chevron-open')} />
        </button>

        {formOpen ? (
          <form className="add-condition-form card" onSubmit={handleSubmit}>
            <SectionLabel>New release condition</SectionLabel>
            <div className="form-grid">
              <label className="field field-span-2">
                <span>Title <em>*</em></span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Verify cache warm-up before exposing to all tenants"
                  required
                />
              </label>
              <label className="field field-span-2">
                <span>Detail <em>*</em></span>
                <textarea
                  rows={2}
                  value={detail}
                  onChange={(e) => setDetail(e.target.value)}
                  placeholder="What evidence proves this condition is satisfied?"
                  required
                />
              </label>
              <label className="field">
                <span>Owner</span>
                <input type="text" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="team or person" />
              </label>
              <label className="field">
                <span>Blocks stage</span>
                <select value={blocksStage} onChange={(e) => setBlocksStage(e.target.value as GateStage)}>
                  {STAGES.map((stage) => (
                    <option key={stage} value={stage}>{stage}</option>
                  ))}
                </select>
              </label>
              <label className="field field-span-2">
                <span>Scope limit</span>
                <input
                  type="text"
                  value={scopeLimit}
                  onChange={(e) => setScopeLimit(e.target.value)}
                  placeholder="e.g. 1 dev stack only, internal tenants, all environments"
                />
              </label>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFormOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={adding || !title.trim() || !detail.trim()}>
                {adding ? <Spinner size={12} light /> : <IconCheck size={13} strokeWidth={2.4} />}
                {adding ? 'Adding…' : 'Add Condition'}
              </button>
            </div>
          </form>
        ) : null}
      </div>

      {drafts > 0 ? (
        <p className="conditions-footnote">
          <IconAlert size={13} />
          Inferred conditions stay drafts until a reviewer confirms them. Only confirmed, satisfied conditions clear a gate.
        </p>
      ) : null}
    </section>
  );
}

function IconShieldMini() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3 19.5 6v5.4c0 4.4-3 8.2-7.5 9.6-4.5-1.4-7.5-5.2-7.5-9.6V6L12 3Z" />
    </svg>
  );
}
