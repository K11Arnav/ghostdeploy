import type { ReactElement, ReactNode } from 'react';
import type { AnalysisReport, GateDecision, GateStage } from '../../../../src/shared/types';
import { IconAlert, IconBranch, IconCheck, IconClock, IconDatabase, IconFlag, IconGit, IconLayers, IconShield, IconSpark, IconX } from './icons';
import { GateStatusPill, RiskPill, cx, normalizeRisk } from './ui';

const GATE_META: Record<GateStage, { index: string; question: string; icon: ReactElement }> = {
  MERGE: {
    index: '01',
    question: 'Is this candidate correct enough to enter main?',
    icon: <IconGit size={15} />,
  },
  DEPLOY: {
    index: '02',
    question: 'Can it coexist with live versions, config & data?',
    icon: <IconDatabase size={15} />,
  },
  EXPOSE: {
    index: '03',
    question: 'Which users or tenants may use the new behavior?',
    icon: <IconFlag size={15} />,
  },
};

const REVERSIBILITY: Record<AnalysisReport['reversibility'], { label: string; tone: string; detail: string }> = {
  'instant-flag': { label: 'Instant flag rollback', tone: 'ok', detail: 'Disable the flag to restore the old path immediately.' },
  'app-revert': { label: 'App revert', tone: 'neutral', detail: 'Rollback requires redeploying the previous build.' },
  'dual-write-required': { label: 'Dual-write required', tone: 'warn', detail: 'Schema change needs both representations until backfill completes.' },
  'irreversible-data': { label: 'Irreversible data', tone: 'danger', detail: 'A code revert alone cannot restore deleted data.' },
};

const CI_META: Record<AnalysisReport['pr']['ciStatus'], { label: string; tone: string }> = {
  passing: { label: 'CI passing', tone: 'ok' },
  failing: { label: 'CI failing', tone: 'danger' },
  pending: { label: 'CI pending', tone: 'warn' },
  unknown: { label: 'CI unknown', tone: 'neutral' },
};

function GateCard({ gate }: { gate: GateDecision }) {
  const meta = GATE_META[gate.stage];
  const tone = gate.status.toLowerCase();
  return (
    <article className={cx('gate-card', `gate-${tone}`)}>
      <div className="gate-card-top">
        <div className="gate-stage">
          <span className="gate-index">{meta.index}</span>
          <span className={cx('gate-stage-icon', `gate-icon-${tone}`)}>{meta.icon}</span>
          <span className="gate-stage-name">{gate.stage}</span>
        </div>
        <GateStatusPill status={gate.status} large />
      </div>
      <p className="gate-question">{meta.question}</p>
      <p className="gate-summary">{gate.summary}</p>
      <div className="gate-blockers">
        {gate.blockers.length === 0 ? (
          <div className="gate-clear">
            <span className="check-dot check-dot-pass"><IconCheck size={11} strokeWidth={2.6} /></span>
            No blockers — gate is clear
          </div>
        ) : (
          <>
            <div className="gate-blockers-head">
              <span className={cx('blocker-count', `blocker-count-${tone}`)}>
                {gate.blockers.length} blocker{gate.blockers.length === 1 ? '' : 's'}
              </span>
            </div>
            <ul className="gate-blocker-list">
              {gate.blockers.slice(0, 4).map((blocker) => (
                <li key={blocker}>
                  <span className={cx('blocker-bullet', `blocker-bullet-${tone}`)}>
                    {tone === 'conditional' ? <IconAlert size={10} strokeWidth={2.2} /> : <IconX size={10} strokeWidth={2.6} />}
                  </span>
                  <span>{blocker}</span>
                </li>
              ))}
              {gate.blockers.length > 4 ? <li className="muted">+{gate.blockers.length - 4} more…</li> : null}
            </ul>
          </>
        )}
      </div>
    </article>
  );
}

interface KpiProps {
  icon: ReactElement;
  label: string;
  children: ReactNode;
  tone?: string;
  title?: string;
}

function Kpi({ icon, label, children, tone = 'neutral', title }: KpiProps) {
  return (
    <div className={cx('kpi-pill', `kpi-${tone}`)} title={title}>
      <span className="kpi-icon">{icon}</span>
      <span className="kpi-text">
        <span className="kpi-label">{label}</span>
        <span className="kpi-value">{children}</span>
      </span>
    </div>
  );
}

export function GateBanner({ report }: { report: AnalysisReport }) {
  const { gates, pr, blastRadius, conditions, riskScore, riskTier, reversibility } = report;
  const rev = REVERSIBILITY[reversibility] ?? REVERSIBILITY['app-revert'];
  const ci = CI_META[pr.ciStatus] ?? CI_META.unknown;
  const totalConditions = conditions.length;
  const satisfiedConditions = conditions.filter((c) => c.satisfied).length;
  const openConditions = conditions.filter((c) => !c.confirmed || !c.satisfied).length;
  const risk = normalizeRisk(riskTier);
  const live = pr.dataSource === 'live-github';
  const pendingChecks = pr.ciChecks.filter((c) => c.conclusion === 'pending' || c.conclusion === 'queued' || c.conclusion === 'in_progress').length;

  return (
    <section className="gate-banner">
      <div className="gate-grid">
        <GateCard gate={gates.merge} />
        <GateCard gate={gates.deploy} />
        <GateCard gate={gates.expose} />
      </div>

      <div className="kpi-strip">
        <Kpi
          icon={<IconShield size={15} />}
          label="Risk Score"
          tone={risk === 'critical' || risk === 'high' ? 'danger' : risk === 'medium' ? 'warn' : 'ok'}
          title="Composite score from contract, schema, test and incident signals"
        >
          <span className="kpi-strong">{riskScore}<span className="kpi-dim">/100</span></span>
          <RiskPill risk={riskTier} subtle />
        </Kpi>

        <Kpi
          icon={<IconSpark size={15} />}
          label="Reversibility"
          tone={rev.tone}
          title={rev.detail}
        >
          {rev.label}
        </Kpi>

        <Kpi icon={<IconBranch size={15} />} label="Files Changed" tone="neutral">
          {pr.changedFilesCount} files
          <span className="kpi-delta-add"> +{pr.additions}</span>
          <span className="kpi-delta-del"> −{pr.deletions}</span>
        </Kpi>

        <Kpi icon={<IconLayers size={15} />} label="Impacted Services" tone={blastRadius.impactedServicesCount > 4 ? 'warn' : 'neutral'}>
          {blastRadius.impactedServicesCount} service{blastRadius.impactedServicesCount === 1 ? '' : 's'}
        </Kpi>

        <Kpi
          icon={<IconFlag size={15} />}
          label="Open Conditions"
          tone={openConditions === 0 ? 'ok' : 'warn'}
          title="Confirmed and satisfied release conditions"
        >
          {satisfiedConditions}<span className="kpi-dim"> / {totalConditions}</span> satisfied
          {openConditions > 0 ? <span className="kpi-sub"> · {openConditions} open</span> : null}
        </Kpi>

        <Kpi
          icon={pr.ciStatus === 'passing' ? <IconCheck size={15} /> : pr.ciStatus === 'failing' ? <IconX size={15} /> : <IconClock size={15} />}
          label="CI Status"
          tone={ci.tone}
          title={pr.ciChecks.map((c) => `${c.name}: ${c.conclusion}`).join('\n')}
        >
          {ci.label}
          {pendingChecks > 0 ? <span className="kpi-sub"> · {pendingChecks} running</span> : null}
        </Kpi>

        <Kpi
          icon={live ? <IconCheck size={15} /> : <IconDatabase size={15} />}
          label="Data Source"
          tone={live ? 'ok' : 'warn'}
          title={live ? 'Fetched live from the GitHub API' : 'GitHub was unavailable — using a cached snapshot'}
        >
          {live ? 'Live GitHub' : 'Cached Snapshot'}
        </Kpi>
      </div>
    </section>
  );
}
