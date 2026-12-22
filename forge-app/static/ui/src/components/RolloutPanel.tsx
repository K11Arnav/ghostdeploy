import { Fragment, useEffect, useState } from 'react';
import type { RolloutPlan, RolloutStrategyId } from '../../../../src/shared/types';
import { IconAlert, IconArrowRight, IconCheck, IconClock, IconFlag, IconLayers, IconPlay, IconRefresh, IconShield, IconSpark, IconX } from './icons';
import { DeltaText, SectionLabel, Spinner, cx, formatNumber } from './ui';

interface Props {
  plans: RolloutPlan[];
  selectedId: RolloutStrategyId;
  combinedSequence: string[];
  selectingId: RolloutStrategyId | null;
  onSelect: (id: RolloutStrategyId) => void;
}

const TOTAL_STEPS = 3;

const DECISION_TONE: Record<string, string> = {
  ADVANCE: 'ok',
  HOLD: 'warn',
  ROLLBACK: 'danger',
};

function ScoreRing({ score }: { score: number }) {
  const radius = 17;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - Math.max(0, Math.min(100, score)) / 100);
  const tone = score >= 85 ? '#1F845A' : score >= 70 ? '#B38600' : '#C9372C';
  return (
    <div className="score-ring" aria-label={`Fit score ${score}%`}>
      <svg width="44" height="44" viewBox="0 0 44 44">
        <circle cx="22" cy="22" r={radius} fill="none" stroke="#EBECF0" strokeWidth="4" />
        <circle
          cx="22"
          cy="22"
          r={radius}
          fill="none"
          stroke={tone}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform="rotate(-90 22 22)"
        />
      </svg>
      <span className="score-ring-text">{score}<span>%</span></span>
    </div>
  );
}

function PlanCard({
  plan,
  selected,
  busy,
  onSelect,
}: {
  plan: RolloutPlan;
  selected: boolean;
  busy: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={cx('plan-card', selected && 'plan-card-selected', plan.recommended && 'plan-card-recommended')}
      aria-pressed={selected}
      onClick={onSelect}
      disabled={busy}
    >
      <div className="plan-card-top">
        <div className="plan-card-badges">
          {plan.recommended ? (
            <span className="rec-badge"><IconSpark size={11} /> Recommended</span>
          ) : (
            <span className="alt-badge">Alternative</span>
          )}
          {selected ? <span className="selected-badge"><IconCheck size={11} strokeWidth={2.6} /> Selected</span> : null}
        </div>
        {busy ? <Spinner size={16} /> : <ScoreRing score={plan.fitScore} />}
      </div>
      <h3 className="plan-name">{plan.name}</h3>
      <p className="plan-tagline">{plan.tagline}</p>
      <div className="plan-card-foot">
        <span className="plan-foot-label">Recovery</span>
        <span className="plan-recovery">{plan.recoveryStrategy}</span>
      </div>
      <div className="plan-card-meta">
        <span><IconClock size={12} /> {plan.stages.length} stages</span>
        <span><IconShield size={12} /> {plan.unitOfRollout}</span>
      </div>
    </button>
  );
}

function RehearsalCard({ plan }: { plan: RolloutPlan }) {
  const sim = plan.simulation;
  const [step, setStep] = useState(0);

  useEffect(() => {
    setStep(0);
  }, [plan.id]);

  const totalCompared = sim.requestsCompared;
  const compared = step === 0 ? 0 : step === 1 ? Math.round(totalCompared * 0.34) : totalCompared;
  const showMetrics = step >= 2;
  const decided = step >= 3;
  const breakdownTotal = sim.breakdown.reduce((sum, item) => sum + item.count, 0) || 1;
  const maxCount = Math.max(...sim.breakdown.map((item) => item.count), 1);
  const issues = sim.breakdown.filter((item) => item.status !== 'ok').reduce((sum, item) => sum + item.count, 0);

  const decisionLabel = !decided
    ? step === 0
      ? 'NOT STARTED'
      : step === 1
        ? 'COLLECTING'
        : 'EVALUATING'
    : sim.decision;
  const decisionTone = !decided ? 'idle' : DECISION_TONE[sim.decision] ?? 'idle';
  const decisionReason = !decided
    ? step === 0
      ? 'Run the rehearsal to replay paired requests against the candidate before any exposure.'
      : step === 1
        ? `Replaying ${formatNumber(compared)} of ${formatNumber(totalCompared)} paired requests…`
        : 'Sample complete. Comparing error rate, latency and mismatch breakdown against control…'
    : sim.decisionReason;

  function nextStep() {
    setStep((current) => (current >= TOTAL_STEPS ? 0 : current + 1));
  }

  return (
    <div className="rehearsal-card">
      <div className="rehearsal-head">
        <div>
          <div className="rehearsal-title-row">
            <h4>Rehearsal Telemetry</h4>
            <span className="sim-badge"><IconAlert size={11} /> Simulated Rehearsal Telemetry — Not Live Prod Metrics</span>
          </div>
          <p className="rehearsal-sub">{sim.label}</p>
        </div>
        <div className="rehearsal-controls">
          <div className="step-dots" aria-label={`Rehearsal step ${step} of ${TOTAL_STEPS}`}>
            {[1, 2, 3].map((n) => (
              <span key={n} className={cx('step-dot', step >= n && 'step-dot-on')} />
            ))}
            <span className="step-count">Step {step}/{TOTAL_STEPS}</span>
          </div>
          <button type="button" className={cx('btn btn-sm', step >= TOTAL_STEPS ? 'btn-outline' : 'btn-primary')} onClick={nextStep}>
            {step >= TOTAL_STEPS ? <IconRefresh size={13} /> : <IconPlay size={12} />}
            {step >= TOTAL_STEPS ? 'Reset Rehearsal' : step === 0 ? 'Run Rehearsal Step' : 'Run Rehearsal Step'}
          </button>
        </div>
      </div>

      <div className="rehearsal-metrics">
        <div className="metric-tile">
          <span className="metric-label">Requests compared</span>
          <span className="metric-value">
            {step === 0 ? <span className="metric-placeholder">—</span> : formatNumber(compared)}
            {step === 1 ? <span className="metric-of"> / {formatNumber(totalCompared)}</span> : null}
          </span>
          <span className="metric-note">{step === 0 ? 'awaiting replay' : step === 1 ? 'sampling in progress' : 'paired with control'}</span>
        </div>

        {sim.matchRatePercent !== undefined ? (
          <div className="metric-tile">
            <span className="metric-label">Match rate</span>
            <span className="metric-value">
              {showMetrics ? (
                <span className={sim.matchRatePercent >= 99.9 ? 'text-ok' : 'text-warn'}>{sim.matchRatePercent.toFixed(2)}%</span>
              ) : (
                <span className="metric-placeholder">—</span>
              )}
            </span>
            <span className="metric-note">target ≥ 99.90% in minor units</span>
          </div>
        ) : null}

        <div className="metric-tile">
          <span className="metric-label">Error rate delta</span>
          <span className="metric-value">
            {showMetrics ? <DeltaText value={sim.errorRateDeltaPct} suffix=" pp" /> : <span className="metric-placeholder">—</span>}
          </span>
          <span className="metric-note">vs. control cohort</span>
        </div>

        <div className="metric-tile">
          <span className="metric-label">p95 latency delta</span>
          <span className="metric-value">
            {showMetrics ? <DeltaText value={sim.p95LatencyDeltaPct} /> : <span className="metric-placeholder">—</span>}
          </span>
          <span className="metric-note">rollback if &gt; +20% for 2 windows</span>
        </div>
      </div>

      <div className="rehearsal-body">
        <div className="breakdown-panel">
          <SectionLabel right={showMetrics ? `${formatNumber(issues)} mismatch${issues === 1 ? '' : 'es'}` : undefined}>
            Mismatch breakdown
          </SectionLabel>
          {step === 0 ? (
            <div className="rehearsal-empty">
              <IconPlay size={14} />
              No rehearsal data yet. Click <strong>Run Rehearsal Step</strong> to replay paired requests and reveal the breakdown.
            </div>
          ) : (
            <ul className="breakdown-list">
              {sim.breakdown.map((item) => {
                const pct = Math.max(2, Math.round((item.count / maxCount) * 100));
                return (
                  <li key={item.label} className="breakdown-row">
                    <div className="breakdown-row-top">
                      <span className={cx('breakdown-label', `breakdown-${item.status}`)}>
                        <span className={cx('breakdown-dot', `dot-${item.status}`)} />
                        {item.label}
                      </span>
                      <span className="breakdown-count">
                        {formatNumber(item.count)}
                        <span className="breakdown-pct"> · {((item.count / breakdownTotal) * 100).toFixed(1)}%</span>
                      </span>
                    </div>
                    <div className="breakdown-track">
                      <div className={cx('breakdown-bar', `bar-${item.status}`)} style={{ width: `${pct}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className={cx('decision-panel', `decision-${decisionTone}`)}>
          <span className="decision-label">Rehearsal decision</span>
          <div className={cx('decision-chip', `decision-chip-${decisionTone}`)}>
            {decisionTone === 'ok' ? <IconCheck size={16} strokeWidth={2.6} /> : decisionTone === 'danger' ? <IconX size={16} strokeWidth={2.6} /> : decisionTone === 'warn' ? <IconAlert size={16} /> : <IconClock size={16} />}
            {decisionLabel}
          </div>
          <p className="decision-reason">{decisionReason}</p>
          {decided ? (
            <div className="decision-rule">
              <IconShield size={12} /> Decision recorded for this rehearsal · evidence stays attached to the rollout plan.
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function RolloutPanel({ plans, selectedId, combinedSequence, selectingId, onSelect }: Props) {
  const selected = plans.find((p) => p.id === selectedId) ?? plans[0];

  if (!selected) {
    return (
      <div className="empty-inline card">
        No rollout strategies were generated for this change. Re-run the analysis to produce a plan.
      </div>
    );
  }

  return (
    <section className="rollout-panel">
      {combinedSequence.length > 1 ? (
        <div className="sequence-banner">
          <div className="sequence-head">
            <span className="card-icon card-icon-blue"><IconLayers size={14} /></span>
            <div>
              <strong>Combined rollout sequence</strong>
              <span className="sequence-sub">Strategies compose — the order below keeps every step reversible.</span>
            </div>
          </div>
          <ol className="sequence-steps">
            {combinedSequence.map((step, index) => (
              <Fragment key={`${step}-${index}`}>
                <li className="sequence-step">
                  <span className="sequence-num">{index + 1}</span>
                  <span className="sequence-text">{step}</span>
                </li>
                {index < combinedSequence.length - 1 ? <IconArrowRight size={13} className="sequence-arrow" /> : null}
              </Fragment>
            ))}
          </ol>
        </div>
      ) : null}

      <div className="plan-grid">
        {plans.map((plan) => (
          <PlanCard
            key={plan.id}
            plan={plan}
            selected={plan.id === selected.id}
            busy={selectingId === plan.id}
            onSelect={() => onSelect(plan.id)}
          />
        ))}
      </div>

      <div className="plan-detail card">
        <div className="plan-detail-head">
          <div>
            <div className="plan-detail-title-row">
              <h3>{selected.name}</h3>
              {selected.recommended ? <span className="rec-badge"><IconSpark size={11} /> Recommended</span> : null}
              <span className="fit-chip">Fit {selected.fitScore}%</span>
            </div>
            <p className="plan-fit-reason"><strong>Why this fits:</strong> {selected.fitReason}</p>
          </div>
          <div className="plan-detail-meta">
            <span className="meta-chip"><IconFlag size={12} /> Owner · {selected.owner}</span>
            <span className="meta-chip"><IconShield size={12} /> Unit · {selected.unitOfRollout}</span>
          </div>
        </div>

        <div className="recovery-callout">
          <span className="recovery-icon"><IconRefresh size={14} /></span>
          <div>
            <span className="recovery-label">Recovery strategy</span>
            <p>{selected.recoveryStrategy}</p>
          </div>
        </div>

        <div className="stages-wrap">
          <SectionLabel right={`${selected.stages.length} stages · both time and sample size required`}>Stage-by-stage plan</SectionLabel>
          <div className="table-scroll">
            <table className="stages-table">
              <thead>
                <tr>
                  <th className="col-step">Step</th>
                  <th>Exposure</th>
                  <th>Min observation</th>
                  <th>Exit criteria</th>
                  <th>Rollback trigger</th>
                </tr>
              </thead>
              <tbody>
                {selected.stages.map((stage) => (
                  <tr key={stage.step}>
                    <td className="col-step">
                      <span className="step-badge">{stage.step}</span>
                      <strong>{stage.name}</strong>
                    </td>
                    <td>{stage.exposure}</td>
                    <td>{stage.minObservation}</td>
                    <td className="cell-exit">{stage.exitCriteria}</td>
                    <td className="cell-rollback">{stage.rollbackTrigger}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="metrics-watch">
          <span className="metrics-watch-label">Metrics to watch</span>
          <div className="chip-row">
            {selected.metricsToWatch.map((metric) => (
              <span key={metric} className="watch-pill">{metric}</span>
            ))}
          </div>
        </div>

        <RehearsalCard plan={selected} />
      </div>
    </section>
  );
}
