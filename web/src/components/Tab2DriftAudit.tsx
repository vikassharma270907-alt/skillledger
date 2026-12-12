import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, FileWarning, RefreshCw, ShieldAlert, Wrench } from 'lucide-react';
import { computeClientRemediationPatches } from '../packetCompiler';
import type { DriftAuditPayload, GraphNodeData, SkillDiffPayload, SkillXRayPayload } from '../types';
import type { AuditFilter } from './LedgerOverview';
import { CytoscapeGraph } from './CytoscapeGraph';
import { SkillGraphDiffPanel, SkillXRayMatrixPanel } from './SkillXRayAndDiffPanels';
import { CopyButton, PanelSkeleton, StatusDot } from './uiPrimitives';

interface Tab2DriftAuditProps {
  loading: boolean;
  data: DriftAuditPayload | null;
  filter: AuditFilter;
  onFilterChange: (filter: AuditFilter) => void;
  engineMode?: 'wasm' | 'api';
  onRefresh: () => void;
  xrayLoading?: boolean;
  xrayData?: SkillXRayPayload | null;
  diffLoading?: boolean;
  diffResult?: SkillDiffPayload | null;
  onRefreshXRay?: () => void;
  onRunDiff?: (filename: string, markdown: string) => void;
}

const AUDIT_LEGEND = ['alert_red', 'alert_amber', 'alert_purple', 'flag', 'trace'] as const;

export function Tab2DriftAudit({
  loading,
  data,
  filter,
  onFilterChange: setFilter,
  engineMode = 'wasm',
  onRefresh,
  xrayLoading = false,
  xrayData = null,
  diffLoading = false,
  diffResult = null,
  onRefreshXRay,
  onRunDiff,
}: Tab2DriftAuditProps) {
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [selectedXraySkill, setSelectedXraySkill] = useState<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const selectSourceRef = useRef<'graph' | 'table' | null>(null);

  useEffect(() => {
    if (!focusedNodeId || selectSourceRef.current !== 'graph') return;
    const rowEl = rowRefs.current.get(focusedNodeId);
    if (rowEl) {
      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      rowEl.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
    }
  }, [focusedNodeId]);

  const flagDrifts = useMemo(
    () => data?.flagDrift.filter((f) => f.kind === 'FLAG_DRIFT') ?? [],
    [data]
  );
  const undocRequired = useMemo(
    () => data?.flagDrift.filter((f) => f.kind === 'UNDOCUMENTED_REQUIRED_FLAG') ?? [],
    [data]
  );
  const contradictions = data?.contradictions ?? [];
  const coverageGaps = useMemo(
    () => data?.coverageAndConflicts.filter((c) => c.kind === 'COVERAGE_GAP') ?? [],
    [data]
  );
  const conflicts = useMemo(
    () => data?.coverageAndConflicts.filter((c) => c.kind === 'CONFLICTS_WITH') ?? [],
    [data]
  );

  const filteredFlagRows = useMemo(() => {
    if (!data) return [];
    if (filter === 'drift') return flagDrifts;
    if (filter === 'undocumented') return undocRequired;
    if (filter === 'all') return data.flagDrift;
    return [];
  }, [data, filter, flagDrifts, undocRequired]);

  const filteredContradictions = useMemo(() => {
    if (filter === 'all' || filter === 'contradictions') return contradictions;
    return [];
  }, [contradictions, filter]);

  const filteredCoverageAndConflicts = useMemo(() => {
    if (!data) return [];
    if (filter === 'gaps') return coverageGaps;
    if (filter === 'conflicts') return conflicts;
    if (filter === 'all') return data.coverageAndConflicts;
    return [];
  }, [conflicts, coverageGaps, data, filter]);

  const filteredGraph = useMemo(() => {
    if (!data || filter === 'all') return data;
    const nodeIds = new Set([
      ...filteredFlagRows.flatMap((row) => [row.stepId, `flag:${row.flagId}`]),
      ...filteredContradictions.flatMap((row) => [row.stepId, `trace:${row.traceId}`, ...row.downstreamSteps.map((step) => step.id)]),
      ...filteredCoverageAndConflicts.flatMap((row) => [row.stepId, row.otherStepId]),
    ]);
    return {
      nodes: data.nodes.filter((node) => nodeIds.has(node.id)),
      edges: data.edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target)),
    };
  }, [data, filter, filteredFlagRows, filteredContradictions, filteredCoverageAndConflicts]);

  const totalFindings =
    flagDrifts.length +
    undocRequired.length +
    contradictions.length +
    coverageGaps.length +
    conflicts.length;

  const patches = useMemo(
    () => (data ? computeClientRemediationPatches(data) : []),
    [data]
  );

  const visibleFindingsCount =
    filteredFlagRows.length + filteredContradictions.length + filteredCoverageAndConflicts.length;

  const exportFindings = () => {
    if (!data) return;
    const payload = {
      filter,
      exported_at: new Date().toISOString(),
      flagDrift: filteredFlagRows,
      contradictions: filteredContradictions,
      coverageAndConflicts: filteredCoverageAndConflicts,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `skillledger-audit-${filter}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleGraphSelect = (node: GraphNodeData | null) => {
    selectSourceRef.current = 'graph';
    setFocusedNodeId(node?.id ?? null);
  };

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-4">
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-1)]">
            Drift, Trace Contradiction &amp; Conflict Auditor (
            <code className="mono text-[var(--accent)]">q02–q04</code>)
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-2)]">
            Deterministic structural checks executed directly against the{' '}
            {engineMode === 'api' ? 'FastAPI Relate' : 'in-browser Relate WASM'} store.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!data || visibleFindingsCount === 0}
            onClick={exportFindings}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--text-1)] transition-colors hover:border-[var(--accent-border)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="tabular">Export {visibleFindingsCount} findings</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-[var(--radius-input)] bg-[var(--accent)] px-4 py-1.5 text-sm font-semibold text-[var(--on-accent)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--accent-hover)] active:scale-[0.98] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`}
              aria-hidden="true"
            />
            <span>{loading ? 'Auditing…' : 'Run q02–q04 Audit'}</span>
          </button>
        </div>
      </div>

      {/* Asymmetric Hero Metric + Severity Filter Strip */}
      {loading && !data ? (
        <PanelSkeleton rows={2} heightClass="h-28" />
      ) : (
        <section
          aria-label="Audit severity summary and filters"
          className="grid grid-cols-1 gap-3 lg:grid-cols-12"
        >
          {/* Tier 1: Hero Critical Metric */}
          <div
            className={`rounded-[var(--radius-card)] border p-4 lg:col-span-4 ${
              contradictions.length > 0
                ? 'border-[var(--danger)]/40 bg-[var(--danger-tint)]'
                : 'border-[var(--accent-border)] bg-[var(--accent-tint)]'
            }`}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-2)]">
                PASS → FAIL trace contradictions
              </span>
              <span className="mono text-xs text-[var(--text-2)] tabular">
                {totalFindings} total findings
              </span>
            </div>
            <div className="mt-1 flex items-baseline gap-3">
              <span
                className={`mono text-4xl font-semibold tracking-tight tabular ${
                  contradictions.length > 0 ? 'text-[var(--danger)]' : 'text-[var(--accent)]'
                }`}
              >
                {contradictions.length}
              </span>
              <span className="text-xs text-[var(--text-2)]">
                documented PASS steps failing live traces
              </span>
            </div>
          </div>

          {/* Tier 2: Interactive Filter Breakdown */}
          <div className="flex flex-col justify-between rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-4 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-2)]">
                Filter audit queue by contract category
              </span>
              {filter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setFilter('all')}
                  className="min-h-6 rounded-[var(--radius-input)] px-2 py-1 text-xs font-medium text-[var(--accent)] hover:underline"
                >
                  Reset filter
                </button>
              )}
            </div>

            <div
              role="group"
              aria-label="Filter findings by category"
              className="mt-3 flex flex-wrap gap-2"
            >
              {(
                [
                  { id: 'all', label: 'All findings', count: totalFindings, tone: 'neutral' },
                  { id: 'contradictions', label: 'Contradictions', count: contradictions.length, tone: 'danger' },
                  { id: 'drift', label: 'Flag drift', count: flagDrifts.length, tone: 'warning' },
                  { id: 'undocumented', label: 'Undocumented req', count: undocRequired.length, tone: 'info' },
                  { id: 'gaps', label: 'Coverage gaps', count: coverageGaps.length, tone: 'neutral' },
                  { id: 'conflicts', label: 'Cross-skill conflicts', count: conflicts.length, tone: 'danger' },
                ] as const
              ).map((item) => {
                const active = filter === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilter(item.id)}
                    className={`inline-flex min-h-8 items-center gap-2 rounded-[var(--radius-input)] border px-3 py-1 text-xs transition-colors duration-[var(--duration-fast)] ${
                      active
                        ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] font-medium text-[var(--text-1)]'
                        : 'border-[var(--line)] bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-2)]'
                    }`}
                  >
                    <StatusDot tone={item.tone} label={item.label} />
                    <span className="mono text-xs font-semibold text-[var(--text-1)] tabular">
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* Cytoscape Fault Graph */}
      <CytoscapeGraph
        title="Drift and Contradiction Fault Graph"
        nodes={filteredGraph?.nodes ?? []}
        edges={filteredGraph?.edges ?? []}
        layout="cose"
        heightClass="h-[360px] lg:h-[400px]"
        legendRoles={[...AUDIT_LEGEND]}
        focusedNodeId={focusedNodeId}
        onSelectNode={handleGraphSelect}
        emptyMessage="Click 'Run q02–q04 Audit' to render drift and contradiction subgraphs."
      />

      {/* Detailed Inspectable Tables */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Flag Drift + Undocumented Required Flags */}
        {(filter === 'all' || filter === 'drift' || filter === 'undocumented') && (
          <section
            aria-labelledby="heading-q02"
            className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-[var(--warning)]" aria-hidden="true" />
                <h3 id="heading-q02" className="text-sm font-medium text-[var(--text-1)]">
                  q02 — Flag drift &amp; undocumented required flags
                </h3>
              </div>
              <span className="mono text-xs text-[var(--text-3)] tabular">
                {filteredFlagRows.length}
              </span>
            </div>

            <div className="max-h-80 overflow-x-auto overflow-y-auto scroll-pt-10 scroll-stable">
              <table className="w-full min-w-[520px] text-left text-xs">
                <caption className="sr-only">
                  Flag contract drift and undocumented required flag findings
                </caption>
                <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-2)]">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Finding
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Step &amp; source line
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Flag contract
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {filteredFlagRows.map((row, idx) => {
                    const selected = focusedNodeId === row.stepId;
                    return (
                      <tr
                        key={`${row.stepId}-${row.flagId}-${idx}`}
                        ref={(el) => {
                          if (el && !rowRefs.current.has(row.stepId)) rowRefs.current.set(row.stepId, el);
                        }}
                        className={`transition-colors duration-[80ms] ${
                          selected
                            ? 'bg-[var(--accent-tint)]'
                            : 'hover:bg-[var(--surface-2)]/60'
                        }`}
                      >
                        <td className="px-3 py-2.5 align-top">
                          <StatusDot
                            tone={row.kind === 'FLAG_DRIFT' ? 'warning' : 'info'}
                            label={
                              row.kind === 'FLAG_DRIFT' ? 'Flag drift' : 'Undocumented required'
                            }
                          />
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <button
                            type="button"
                            aria-pressed={selected}
                            onClick={() => {
                              selectSourceRef.current = 'table';
                              setFocusedNodeId((prev) => (prev === row.stepId ? null : row.stepId));
                            }}
                            className="text-left font-medium text-[var(--text-1)] hover:text-[var(--accent)]"
                          >
                            {row.stepTitle}
                          </button>
                          <div className="mono text-[11px] text-[var(--text-3)]">
                            {row.stepId} ({row.skillId})
                            {row.lineNo != null ? ` · line ${row.lineNo}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 align-top mono text-[11px]">
                          <div className="text-[var(--text-1)]">{row.flagName}</div>
                          <div className="text-[var(--text-3)]">
                            status: <span className="text-[var(--warning)]">{row.liveStatus}</span>
                            {row.documentedSyntax ? ` · doc: "${row.documentedSyntax}"` : ''}
                          </div>
                          {row.replacementFlag && (
                            <div className="text-[var(--success)]">
                              replace → {row.replacementFlag}
                            </div>
                          )}
                          {row.reason && (
                            <div className="mt-0.5 font-sans text-[11px] text-[var(--text-2)]">
                              {row.reason}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredFlagRows.length === 0 && (
                    <tr>
                      <td colSpan={3} className="px-3 py-8 text-center text-[var(--text-3)]">
                        No flag drift findings in current filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Trace Contradictions */}
        {(filter === 'all' || filter === 'contradictions') && (
          <section
            aria-labelledby="heading-q03"
            className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-[var(--danger)]" aria-hidden="true" />
                <h3 id="heading-q03" className="text-sm font-medium text-[var(--text-1)]">
                  q03 — PASS→FAIL contradictions &amp; impact chains
                </h3>
              </div>
              <span className="mono text-xs text-[var(--text-3)] tabular">
                {filteredContradictions.length}
              </span>
            </div>

            <div className="max-h-80 overflow-x-auto overflow-y-auto scroll-pt-10 scroll-stable">
              <table className="w-full min-w-[520px] text-left text-xs">
                <caption className="sr-only">
                  Execution trace contradictions and impacted downstream steps
                </caption>
                <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-2)]">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Step
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Trace evidence
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Downstream impact
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {filteredContradictions.map((row) => {
                    const selected = focusedNodeId === row.stepId;
                    return (
                      <tr
                        key={`${row.stepId}-${row.traceId}`}
                        ref={(el) => {
                          if (el && !rowRefs.current.has(row.stepId)) rowRefs.current.set(row.stepId, el);
                        }}
                        className={`transition-colors duration-[80ms] ${
                          selected
                            ? 'bg-[var(--accent-tint)]'
                            : 'hover:bg-[var(--surface-2)]/60'
                        }`}
                      >
                        <td className="px-3 py-2.5 align-top">
                          <button
                            type="button"
                            aria-pressed={selected}
                            onClick={() => {
                              selectSourceRef.current = 'table';
                              setFocusedNodeId((prev) => (prev === row.stepId ? null : row.stepId));
                            }}
                            className="text-left font-medium text-[var(--text-1)] hover:text-[var(--accent)]"
                          >
                            {row.stepTitle}
                          </button>
                          <div className="mono text-[11px] text-[var(--text-3)]">{row.stepId}</div>
                          <div className="mt-1 mono text-[11px]">
                            <span className="text-[var(--success)]">{row.expectStatus}</span> →{' '}
                            <span className="font-semibold text-[var(--danger)]">
                              {row.observedStatus}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="mono text-[11px] text-[var(--danger)]">
                            {row.traceId} · exit {row.exitCode ?? '—'} ({row.errorCode ?? 'ERR'})
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--text-2)]">{row.notes}</div>
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          {row.downstreamSteps.length > 0 ? (
                            <div className="flex flex-col gap-1">
                              {row.downstreamSteps.map((ds) => (
                                <span key={ds.id} className="mono text-[11px] text-[var(--text-2)]">
                                  • {ds.id}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[var(--text-3)]">Leaf step</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredContradictions.length === 0 && (
                    <tr>
                      <td colSpan={3} className="px-3 py-8 text-center text-[var(--text-3)]">
                        No trace contradictions in current filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>

      {/* Coverage Gaps & Cross-Skill Conflicts */}
      {(filter === 'all' || filter === 'gaps' || filter === 'conflicts') && (
        <section
          aria-labelledby="heading-q04"
          className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <FileWarning className="h-4 w-4 text-[var(--info)]" aria-hidden="true" />
              <h3 id="heading-q04" className="text-sm font-medium text-[var(--text-1)]">
                q04 — Missing examples/traces &amp; cross-skill CONFLICTS_WITH edges
              </h3>
            </div>
            <span className="mono text-xs text-[var(--text-3)] tabular">
              {filteredCoverageAndConflicts.length}
            </span>
          </div>

          <div className="max-h-72 overflow-x-auto overflow-y-auto scroll-pt-10 scroll-stable">
            <table className="w-full min-w-[600px] text-left text-xs">
              <caption className="sr-only">
                Coverage gaps and cross-skill conflict findings
              </caption>
              <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-2)]">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Type
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Step
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Detail
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {filteredCoverageAndConflicts.map((row, idx) => {
                  const selected = focusedNodeId === row.stepId;
                  return (
                    <tr
                      key={`${row.kind}-${row.stepId}-${idx}`}
                      className={`transition-colors duration-[80ms] ${
                        selected ? 'bg-[var(--accent-tint)]' : 'hover:bg-[var(--surface-2)]/60'
                      }`}
                    >
                      <td className="px-3 py-2.5 align-top">
                        <StatusDot
                          tone={row.kind === 'CONFLICTS_WITH' ? 'danger' : 'neutral'}
                          label={row.kind === 'CONFLICTS_WITH' ? 'Conflict' : 'Coverage gap'}
                        />
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() =>
                            setFocusedNodeId((prev) => (prev === row.stepId ? null : row.stepId))
                          }
                          className="text-left font-medium text-[var(--text-1)] hover:text-[var(--accent)]"
                        >
                          {row.stepTitle}
                        </button>
                        <div className="mono text-[11px] text-[var(--text-3)]">
                          {row.stepId} ({row.skillId})
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top text-[var(--text-2)]">
                        {row.kind === 'CONFLICTS_WITH' ? (
                          <span>
                            Conflicts with{' '}
                            <span className="mono text-[var(--danger)]">{row.otherStepId}</span> (
                            {row.severity}): {row.conflictReason}
                          </span>
                        ) : (
                          <span>{row.gapReason}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredCoverageAndConflicts.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-3 py-8 text-center text-[var(--text-3)]">
                      No coverage gaps or conflicts in current filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Skill X-Ray Health Matrix + Inline Copyable Patch Cards */}
      {(xrayData || xrayLoading) && (
        <SkillXRayMatrixPanel
          xrayLoading={xrayLoading}
          xrayData={xrayData}
          groundingSummary={data?.groundingSummary}
          selectedSkillId={selectedXraySkill}
          onSelectSkillId={setSelectedXraySkill}
          onRefreshXRay={onRefreshXRay}
          compact
        />
      )}

      {/* Candidate SKILL.md Graph Diff Panel */}
      {onRunDiff && (
        <SkillGraphDiffPanel
          diffLoading={diffLoading}
          diffResult={diffResult}
          onRunDiff={onRunDiff}
        />
      )}

      {/* Deterministic CLI & YAML Remediation Patches */}
      {patches.length > 0 && (
        <section
          aria-labelledby="heading-remediation-patches"
          className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <h3 id="heading-remediation-patches" className="text-sm font-medium text-[var(--text-1)]">
                Deterministic CLI &amp; YAML Remediation Patches
              </h3>
            </div>
            <span className="mono text-xs text-[var(--text-3)] tabular">
              {patches.length} actionable fixes
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2">
            {patches.map((patch, idx) => (
              <div
                key={`${patch.stepId}-${patch.kind}-${idx}`}
                className="space-y-1.5 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <StatusDot
                    tone={
                      patch.severity === 'critical'
                        ? 'danger'
                        : patch.severity === 'high'
                        ? 'warning'
                        : 'info'
                    }
                    label={`${patch.kind}${patch.lineNo ? ` · L${patch.lineNo}` : ''}`}
                    monoLabel
                  />
                  <CopyButton text={patch.after} label="Copy fix" />
                </div>
                <div className="font-medium text-[var(--text-1)]">
                  {patch.stepTitle}{' '}
                  <span className="mono text-[11px] font-normal text-[var(--text-3)]">
                    ({patch.skillId} / {patch.stepId})
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-2)]">{patch.reason}</p>
                <div className="space-y-0.5 rounded bg-[var(--surface-1)] p-2 mono text-[11px]">
                  <div className="text-[var(--danger)]">- {patch.before}</div>
                  <div className="text-[var(--success)]">+ {patch.after}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
