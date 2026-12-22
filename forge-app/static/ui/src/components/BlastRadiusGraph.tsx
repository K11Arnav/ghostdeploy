import { useMemo, useState } from 'react';
import type { BlastEdge, BlastNode, BlastRadiusGraph } from '../../../../src/shared/types';
import {
  IconAlert,
  IconBranch,
  IconCheck,
  IconClock,
  IconCode,
  IconCopy,
  IconDatabase,
  IconLayers,
  IconMonitor,
  IconServer,
  IconWorker,
} from './icons';
import { RiskPill, cx, normalizeRisk } from './ui';

const VIEW_W = 1000;
const VIEW_H = 540;
const CARD_H = 74;

const COLUMNS = [
  { tier: 0 as const, x: 12, w: 250, title: 'CHANGED CODE' },
  { tier: 1 as const, x: 362, w: 244, title: 'DIRECT SERVICES' },
  { tier: 2 as const, x: 718, w: 270, title: 'DOWNSTREAM CLIENTS · WORKERS · DATA' },
];

const RISK_HEX: Record<string, string> = {
  critical: '#C9372C',
  high: '#E56910',
  medium: '#B38600',
  low: '#1F845A',
};

const RISK_TINT: Record<string, string> = {
  critical: '#FFECEB',
  high: '#FFF3E8',
  medium: '#FFF7D6',
  low: '#E6F7EE',
};

const KIND_LABEL: Record<BlastNode['kind'], string> = {
  changed: 'CHANGED',
  service: 'SERVICE',
  client: 'CLIENT',
  database: 'DATABASE',
  worker: 'WORKER',
};

function KindIcon({ kind, size = 14 }: { kind: BlastNode['kind']; size?: number }) {
  if (kind === 'database') return <IconDatabase size={size} />;
  if (kind === 'service') return <IconServer size={size} />;
  if (kind === 'client') return <IconMonitor size={size} />;
  if (kind === 'worker') return <IconWorker size={size} />;
  return <IconCode size={size} />;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

interface PositionedNode {
  node: BlastNode;
  x: number;
  y: number;
  w: number;
}

function layoutNodes(nodes: BlastNode[]): PositionedNode[] {
  const placed: PositionedNode[] = [];
  for (const col of COLUMNS) {
    const items = nodes.filter((n) => n.tier === col.tier);
    if (items.length === 0) continue;
    const gap = 16;
    const total = items.length * CARD_H + (items.length - 1) * gap;
    const top = 58 + Math.max(0, (VIEW_H - 74 - total) / 2);
    items.forEach((node, index) => {
      placed.push({ node, x: col.x, y: top + index * (CARD_H + gap), w: col.w });
    });
  }
  return placed;
}

function curvePath(x1: number, y1: number, x2: number, y2: number): string {
  const bend = Math.max(46, Math.abs(x2 - x1) * 0.46);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

export function BlastRadiusGraph({ graph }: { graph: BlastRadiusGraph }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<number | null>(null);
  const [showManifest, setShowManifest] = useState(false);
  const [copiedManifest, setCopiedManifest] = useState(false);

  const positioned = useMemo(() => layoutNodes(graph.nodes), [graph.nodes]);
  const byId = useMemo(() => new Map(positioned.map((p) => [p.node.id, p])), [positioned]);

  const selected = selectedId ? graph.nodes.find((n) => n.id === selectedId) ?? null : null;
  const selectedEdges = useMemo(() => {
    if (!selectedId) return [] as BlastEdge[];
    return graph.edges.filter((e) => e.from === selectedId || e.to === selectedId);
  }, [graph.edges, selectedId]);

  const connectedIds = useMemo(() => {
    if (!selectedId) return null;
    const ids = new Set<string>([selectedId]);
    selectedEdges.forEach((e) => {
      ids.add(e.from);
      ids.add(e.to);
    });
    return ids;
  }, [selectedEdges, selectedId]);

  const manifestJson = graph.generatedManifestJson ?? '';
  const sourceMeta =
    graph.graphSource === 'repo-manifest'
      ? { label: 'Repo .ghostdeploy.json', tone: 'meta-badge-green' }
      : graph.graphSource === 'auto-discovered'
        ? { label: 'Auto-generated .ghostdeploy.json', tone: 'meta-badge-blue' }
        : { label: 'Static inference', tone: 'meta-badge-amber' };

  const handleCopyManifest = async (): Promise<void> => {
    if (!manifestJson) return;
    let ok = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText && window.isSecureContext) {
        await navigator.clipboard.writeText(manifestJson);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      // Fallback for iframe / Jira clipboard permission restrictions.
      try {
        const textarea = document.createElement('textarea');
        textarea.value = manifestJson;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.top = '-9999px';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        ok = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopiedManifest(true);
      window.setTimeout(() => setCopiedManifest(false), 2000);
    }
  };

  return (
    <section className="card blast-card">
      <div className="card-head">
        <div className="card-head-title">
          <span className="card-icon card-icon-blue"><IconLayers size={15} /></span>
          <div>
            <h2>Blast Radius</h2>
            <p className="card-sub">
              {graph.impactedServicesCount} impacted service{graph.impactedServicesCount === 1 ? '' : 's'} ·{' '}
              {graph.impactedTeams.length} team{graph.impactedTeams.length === 1 ? '' : 's'}
            </p>
            {graph.manifestProvenance ? (
              <p className="blast-provenance" title={graph.manifestProvenance}>
                {graph.manifestProvenance}
              </p>
            ) : null}
          </div>
        </div>
        <div className="blast-badges">
          <span className={cx('meta-badge', sourceMeta.tone)}>
            <IconBranch size={12} />
            {sourceMeta.label}
          </span>
          <span className="meta-badge meta-badge-neutral">
            <IconClock size={12} />
            {graph.freshness}
          </span>
          {manifestJson ? (
            <button
              type="button"
              className={cx('btn-ghost', 'btn-xs', 'manifest-toggle', showManifest && 'manifest-toggle-active')}
              onClick={() => setShowManifest((prev) => !prev)}
              aria-expanded={showManifest}
              aria-label="View .ghostdeploy.json"
            >
              <IconCode size={12} />
              {showManifest ? 'Hide' : 'View'} <code>.ghostdeploy.json</code>
            </button>
          ) : null}
        </div>
      </div>

      {graph.callers && (
        <details className="caller-paths">
          <summary>TypeScript caller paths · {graph.callers.paths.length}{graph.callers.truncated ? '+' : ''}</summary>
          <p>Functions in changed service files and their possible callers, up to three hops. Static analysis from PR CI.</p>
          <ol>
            {graph.callers.paths.map((path, i) => (
              <li key={i}>
                {path.map(({ name, file, line }, j) => (
                  <span key={j}>{j > 0 && ' ← '}<strong>{name}</strong> <code>{file}:{line}</code></span>
                ))}
              </li>
            ))}
          </ol>
        </details>
      )}
      {showManifest && manifestJson ? (
        <div className="manifest-drawer" role="region" aria-label="Generated .ghostdeploy.json manifest">
          <div className="manifest-drawer-head">
            <div>
              <span className="manifest-drawer-title">
                <IconCode size={13} /> .ghostdeploy.json
              </span>
              <span className="manifest-drawer-sub">
                Ready to commit at the repo root to pin this service graph
              </span>
            </div>
            <button
              type="button"
              className={cx('manifest-copy-btn', copiedManifest && 'manifest-copy-btn-copied')}
              onClick={() => void handleCopyManifest()}
            >
              {copiedManifest ? <IconCheck size={12} /> : <IconCopy size={12} />}
              {copiedManifest ? 'Copied!' : 'Copy .ghostdeploy.json'}
            </button>
          </div>
          <pre className="manifest-code"><code>{manifestJson}</code></pre>
        </div>
      ) : null}

      <div className="blast-canvas-wrap">
        {graph.nodes.length === 0 ? (
          <div className="empty-inline">No dependency nodes were mapped for this change.</div>
        ) : (
          <svg
            className="blast-svg"
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            role="img"
            aria-label="Blast radius dependency graph"
            onClick={() => setSelectedId(null)}
          >
            <defs>
              <marker id="arrow-idle" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 1 L 9 5 L 0 9 z" fill="#8993A4" />
              </marker>
              <marker id="arrow-active" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 1 L 9 5 L 0 9 z" fill="#0C66E4" />
              </marker>
              <marker id="arrow-faded" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 1 L 9 5 L 0 9 z" fill="#C1C7D0" />
              </marker>
              <filter id="node-shadow" x="-20%" y="-20%" width="140%" height="150%">
                <feDropShadow dx="0" dy="3" stdDeviation="4" floodColor="#091E42" floodOpacity="0.14" />
              </filter>
            </defs>

            {COLUMNS.map((col) => (
              <g key={col.tier}>
                <rect x={col.x - 6} y={36} width={col.w + 12} height={VIEW_H - 44} rx={14} fill="#F7F8F9" stroke="#EBECF0" strokeWidth={1} />
                <text x={col.x + 6} y={24} className="svg-tier-label">
                  {col.tier} · {col.title}
                </text>
              </g>
            ))}

            {/* Edges under nodes */}
            <g>
              {graph.edges.map((edge, index) => {
                const from = byId.get(edge.from);
                const to = byId.get(edge.to);
                if (!from || !to) return null;
                const x1 = from.x + from.w;
                const y1 = from.y + CARD_H / 2;
                const x2 = to.x - 3;
                const y2 = to.y + CARD_H / 2;
                const isConnected = !!selectedId && (edge.from === selectedId || edge.to === selectedId);
                const isFaded = !!selectedId && !isConnected;
                const isHovered = hoveredEdge === index;
                const active = isConnected || isHovered;
                const d = curvePath(x1, y1, x2, y2);
                const midX = (x1 + x2) / 2;
                const midY = (y1 + y2) / 2;
                return (
                  <g
                    key={`${edge.from}-${edge.to}-${index}`}
                    className="svg-edge"
                    onMouseEnter={() => setHoveredEdge(index)}
                    onMouseLeave={() => setHoveredEdge(null)}
                  >
                    <path d={d} fill="none" stroke="transparent" strokeWidth={14} />
                    <path
                      d={d}
                      fill="none"
                      stroke={active ? '#0C66E4' : isFaded ? '#C1C7D0' : '#8993A4'}
                      strokeWidth={active ? 2.4 : 1.6}
                      strokeDasharray={edge.confidence === 'inferred' ? '6 5' : undefined}
                      markerEnd={active ? 'url(#arrow-active)' : isFaded ? 'url(#arrow-faded)' : 'url(#arrow-idle)'}
                      opacity={isFaded ? 0.45 : 1}
                    />
                    {active || graph.edges.length <= 6 ? (
                      <text
                        x={midX}
                        y={midY - 5}
                        textAnchor="middle"
                        className={cx('svg-edge-label', active && 'svg-edge-label-active')}
                        opacity={isFaded ? 0.35 : 1}
                      >
                        {truncate(edge.label, 22)}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </g>

            {/* Nodes */}
            {positioned.map(({ node, x, y, w }) => {
              const risk = normalizeRisk(node.risk);
              const hex = RISK_HEX[risk];
              const isSelected = selectedId === node.id;
              const isDimmed = !!connectedIds && !connectedIds.has(node.id);
              return (
                <g
                  key={node.id}
                  className="svg-node"
                  role="button"
                  tabIndex={0}
                  aria-label={`${node.label}, ${risk} risk, owned by ${node.owner}`}
                  aria-pressed={isSelected}
                  transform={`translate(${x}, ${y})`}
                  opacity={isDimmed ? 0.38 : 1}
                  filter={isSelected ? 'url(#node-shadow)' : undefined}
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedId(isSelected ? null : node.id);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedId(isSelected ? null : node.id);
                    }
                  }}
                >
                  <title>{`${node.label} — ${node.reason}`}</title>
                  <rect
                    width={w}
                    height={CARD_H}
                    rx={11}
                    fill="#FFFFFF"
                    stroke={isSelected ? '#0C66E4' : '#DFE1E6'}
                    strokeWidth={isSelected ? 2.2 : 1}
                  />
                  <rect x={0} y={8} width={4.5} height={CARD_H - 16} rx={2.25} fill={hex} />
                  <rect x={14} y={11} width={26} height={26} rx={7} fill={RISK_TINT[risk]} />
                  <g transform="translate(20, 17)" color={hex}>
                    <KindIcon kind={node.kind} size={14} />
                  </g>
                  <text x={48} y={27} className="svg-node-title">
                    {truncate(node.label, node.tier === 0 ? 24 : 25)}
                  </text>
                  <text x={48} y={42} className="svg-node-owner">
                    {truncate(node.owner, 26)}
                  </text>
                  <rect x={14} y={48} width={58} height={17} rx={8.5} fill={RISK_TINT[risk]} />
                  <circle cx={23} cy={56.5} r={3} fill={hex} />
                  <text x={29} y={59.6} className="svg-risk-text" fill={hex}>
                    {risk.toUpperCase()}
                  </text>
                  <text x={w - 12} y={60} textAnchor="end" className="svg-kind-text">
                    {KIND_LABEL[node.kind]}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>

      <div className="blast-legend">
        <span className="legend-item"><span className="legend-line" /> confirmed dependency</span>
        <span className="legend-item"><span className="legend-line legend-dashed" /> inferred dependency</span>
        <span className="legend-hint">Click any node to inspect its evidence</span>
      </div>

      {selected ? (
        <div className="evidence-bar">
          <div className="evidence-top">
            <div className="evidence-title-row">
              <span className={cx('evidence-kind-icon', `risk-bg-${normalizeRisk(selected.risk)}`)}>
                <KindIcon kind={selected.kind} size={14} />
              </span>
              <strong>{selected.label}</strong>
              <span className="kind-chip">{KIND_LABEL[selected.kind]}</span>
              <RiskPill risk={selected.risk} />
              <span className="evidence-owner">Owner · {selected.owner}</span>
              <button type="button" className="btn-ghost btn-xs evidence-close" onClick={() => setSelectedId(null)}>
                Clear
              </button>
            </div>
            <p className="evidence-reason">{selected.reason}</p>
          </div>
          <div className="evidence-grid">
            <div>
              <div className="evidence-label">Affected files</div>
              {selected.affectedFiles && selected.affectedFiles.length > 0 ? (
                <div className="chip-row">
                  {selected.affectedFiles.map((file) => (
                    <code key={file} className="file-chip">{file}</code>
                  ))}
                </div>
              ) : (
                <span className="muted">No direct file mapping — reachability inferred from service graph.</span>
              )}
            </div>
            <div>
              <div className="evidence-label">Connected edges ({selectedEdges.length})</div>
              {selectedEdges.length === 0 ? (
                <span className="muted">No edges recorded for this node.</span>
              ) : (
                <ul className="edge-list">
                  {selectedEdges.map((e, i) => {
                    const outgoing = e.from === selected.id;
                    const otherId = outgoing ? e.to : e.from;
                    const other = graph.nodes.find((n) => n.id === otherId);
                    return (
                      <li key={`${e.from}-${e.to}-${i}`}>
                        <span className={cx('edge-conf', `edge-conf-${e.confidence}`)}>{e.confidence}</span>
                        <span className="edge-dir">{outgoing ? '→' : '←'} {other?.label ?? otherId}</span>
                        <span className="edge-label-text">“{e.label}”</span>
                        <span className="edge-source">{e.source}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="evidence-hint">
          <IconAlert size={13} />
          Select a node above to see why it is impacted, its owner, risk level, files, and edge evidence.
        </div>
      )}
    </section>
  );
}
