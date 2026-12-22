import type { ReactNode } from 'react';
import type { GateStage, GateStatus, ReleaseCondition } from '../../../../src/shared/types';
import { IconAlert, IconCheck, IconMinus, IconX } from './icons';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export type RiskLevel = 'critical' | 'high' | 'medium' | 'low';

export function normalizeRisk(value: string): RiskLevel {
  const lower = value.toLowerCase();
  if (lower === 'critical' || lower === 'high' || lower === 'medium' || lower === 'low') return lower;
  return 'low';
}

export function RiskPill({ risk, subtle = false }: { risk: string; subtle?: boolean }) {
  const level = normalizeRisk(risk);
  return (
    <span className={cx('pill', `pill-risk-${level}`, subtle && 'pill-subtle')}>
      <span className="pill-dot" />
      {level.toUpperCase()}
    </span>
  );
}

export function GateStatusPill({ status, large = false }: { status: GateStatus; large?: boolean }) {
  return (
    <span className={cx('gate-status', `gate-status-${status.toLowerCase()}`, large && 'gate-status-lg')}>
      <span className="gate-status-dot" />
      {status}
    </span>
  );
}

export function StagePill({ stage, prefix = 'BLOCKS' }: { stage: GateStage; prefix?: string }) {
  return <span className={cx('stage-pill', `stage-pill-${stage.toLowerCase()}`)}>{prefix} {stage}</span>;
}

const ORIGIN_LABEL: Record<ReleaseCondition['origin'], string> = {
  'inferred-from-review': 'Extracted from PR Review',
  'inferred-from-diff': 'Inferred from Diff',
  manual: 'Manual',
};

export function originLabel(origin: ReleaseCondition['origin']): string {
  return ORIGIN_LABEL[origin] ?? 'Manual';
}

export function OriginBadge({ origin }: { origin: ReleaseCondition['origin'] }) {
  return <span className={cx('origin-badge', `origin-${origin}`)}>{originLabel(origin)}</span>;
}

export function Spinner({ size = 14, light = false }: { size?: number; light?: boolean }) {
  return <span className={cx('spinner', light && 'spinner-light')} style={{ width: size, height: size }} aria-hidden="true" />;
}

export function CheckIcon({ status }: { status: 'pass' | 'warn' | 'fail' | 'unknown' }) {
  if (status === 'pass') return <IconCheck size={13} strokeWidth={2.4} />;
  if (status === 'fail') return <IconX size={13} strokeWidth={2.4} />;
  if (status === 'warn') return <IconAlert size={13} strokeWidth={2.2} />;
  return <IconMinus size={13} strokeWidth={2.2} />;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

export function formatTimeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 'just now';
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="section-label">
      <span>{children}</span>
      {right ? <span className="section-label-right">{right}</span> : null}
    </div>
  );
}

export function DeltaText({ value, suffix = '%' }: { value: number; suffix?: string }) {
  const sign = value > 0 ? '+' : '';
  const tone = value > 0.05 ? 'warn' : value < -0.05 ? 'ok' : 'neutral';
  return (
    <span className={cx('delta', `delta-${tone}`)}>
      {sign}{value.toFixed(2)}{suffix}
    </span>
  );
}
