import { useMemo } from 'react';
import { Download } from 'lucide-react';
import { useCypherRecords } from '../cypherStore';
import type { DriftAuditPayload, LiveCypherRecord, SeedBundle, TaskSubgraphPayload, WhatIfPayload } from '../types';
import type { WorkspaceTabKey } from './CommandPalette';
import { CopyButton } from './uiPrimitives';

export type AuditFilter = 'all' | 'drift' | 'undocumented' | 'contradictions' | 'gaps' | 'conflicts';

const LENSES = [
  { label: 'Coding Agent', tab: 'subgraph' },
  { label: 'Skill Maintainer', tab: 'audit' },
  { label: 'Release Lead', tab: 'whatif' },
] as const;

interface LedgerOverviewProps {
  tab: WorkspaceTabKey;
  auditFilter: AuditFilter;
  activeSteps: number | null;
  taskQuery: string;
  selectedFlagId: string;
  loading: boolean;
  sha256: string;
  bundle: SeedBundle;
  recall: TaskSubgraphPayload | null;
  audit: DriftAuditPayload | null;
  simulation: WhatIfPayload | null;
  onNavigate: (tab: WorkspaceTabKey, filter?: AuditFilter) => void;
  onInspect: (record: LiveCypherRecord) => void;
}

function buildBrief({
  sha256, bundle, taskQuery, recall, audit, simulation,
}: Pick<LedgerOverviewProps, 'sha256' | 'bundle' | 'taskQuery' | 'recall' | 'audit' | 'simulation'>): string {
  const sources = new Map(bundle.nodes.skills.map((skill) => [skill.id, skill.source_file]));
  const lines = new Map<string, Set<number>>();
  const traces = new Map<string, Set<string>>();
  for (const edge of bundle.relationships.requires_flag) {
    if (typeof edge.step_id !== 'string' || typeof edge.line_no !== 'number') continue;
    const stepLines = lines.get(edge.step_id) ?? new Set<number>();
    stepLines.add(edge.line_no);
    lines.set(edge.step_id, stepLines);
  }
  for (const edge of bundle.relationships.grounded_in) {
    if (typeof edge.step_id !== 'string' || typeof edge.trace_id !== 'string') continue;
    const stepTraces = traces.get(edge.step_id) ?? new Set<string>();
    stepTraces.add(edge.trace_id);
    traces.set(edge.step_id, stepTraces);
  }
  const source = (skill: string, line?: number | null) =>
    `${sources.get(skill) ?? skill}${line == null ? '' : `:${line}`}`;
  const cli = 'relate --database data/skillledger.rl --read-only --safe --mode envelope';
  return [
    '# SkillLedger Provenance Brief',
    '',
    `Store SHA-256: ${sha256}`,
    '',
    '## Task recall',
    '',
    `Task: ${taskQuery}`,
    '',
    ...(recall?.steps.map((step) => {
      const stepLines = [...(lines.get(step.stepId) ?? [])].sort((a, b) => a - b);
      const refs = stepLines.length ? stepLines.map((line) => source(step.skillId, line)).join(', ') : source(step.skillId);
      return `- ${step.skillId} / ${step.stepId} — ${refs} · traces: ${[...(traces.get(step.stepId) ?? [])].join(', ') || 'none recorded'}`;
    }) ?? []),
    '',
    '## Live audit',
    '',
    ...(audit?.flagDrift.map((row) =>
      `- ${row.kind}: ${row.skillId || 'unassigned skill'} / ${row.stepId || 'undocumented step'} · ${row.flagId}${row.skillId ? ` · ${source(row.skillId, row.lineNo)}` : ''}`
    ) ?? []),
    ...(audit?.contradictions.map((row) =>
      `- ${row.expectStatus} → ${row.observedStatus}: ${row.skillId} / ${row.stepId} · trace ${row.traceId} · ${source(row.skillId)}`
    ) ?? []),
    ...(audit?.coverageAndConflicts.map((row) =>
      `- ${row.kind}: ${row.skillId} / ${row.stepId}${row.otherStepId ? ` → ${row.otherSkillId} / ${row.otherStepId}` : ''}`
    ) ?? []),
    ...(simulation ? [
      '',
      '## Deprecation simulation',
      '',
      `Flag: ${simulation.flagId}. Snapshot digest ${simulation.invarianceVerified ? 'unchanged' : 'changed'} after rollback.`,
      `Before: ${simulation.beforeDigest}`,
      `After: ${simulation.afterDigest}`,
      ...simulation.affected.map((row) =>
        `- ${row.impactScope}: ${row.affectedSkillId} / ${row.affectedStepId} · ${row.hopDistance} hops from ${row.directStepId}`
      ),
    ] : []),
    '',
    '## Reproduce the audit from the repository root (Bash)',
    '',
    '```bash',
    'printf "%s  data/skillledger.rl\\n" "$(tr -d "\\r\\n" < data/MANIFEST.sha256)" | sha256sum -c -',
    `${cli} "$(cat skillledger/queries/q02_flag_drift.cypher)"`,
    `${cli} "$(cat skillledger/queries/q03_contradiction_audit.cypher)"`,
    `${cli} "$(cat skillledger/queries/q04_coverage_gaps.cypher)"`,
    '```',
    '',
  ].join('\n');
}

function downloadBrief(markdown: string) {
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'skillledger-provenance-brief.md';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LedgerOverview(props: LedgerOverviewProps) {
  const { tab, auditFilter, activeSteps, taskQuery, selectedFlagId, loading, audit, recall, simulation, bundle, sha256, onNavigate, onInspect } = props;
  const records = useCypherRecords();
  const inRecall = tab === 'subgraph' || tab === 'why';
  const inAudit = tab === 'audit';
  const inSimulation = tab === 'whatif';
  const record = records.find((entry) => !entry.error && (
    (inRecall && entry.queryName.startsWith('q01')) ||
    (inAudit && entry.queryName.startsWith(auditFilter === 'contradictions' ? 'q03' : auditFilter === 'gaps' || auditFilter === 'conflicts' ? 'q04' : 'q02')) ||
    (inSimulation && entry.queryName.startsWith('q05') && entry.params.flag_id === simulation?.flagId)
  ));
  const traceIds = audit?.contradictions.map((row) => row.traceId).slice(0, 3).join(', ');
  const recalledIds = new Set(recall?.steps.map((step) => step.stepId));
  const recallTraces = new Set(bundle.relationships.grounded_in
    .filter((edge) => typeof edge.step_id === 'string' && recalledIds.has(edge.step_id))
    .map((edge) => edge.trace_id));
  const citedLines = new Set(bundle.relationships.requires_flag
    .filter((edge) => typeof edge.step_id === 'string' && recalledIds.has(edge.step_id) && edge.line_no != null)
    .map((edge) => `${edge.step_id}:${edge.line_no}`));
  const traversal = record?.cypher.match(/\[:DEPENDS_ON\*[\d.]+\]/)?.[0];
  const evidence = inRecall
    ? `${citedLines.size} source lines · ${recallTraces.size} traces`
    : inAudit
      ? traceIds ? `Failing traces: ${traceIds}` : 'No failed traces returned'
      : simulation?.invarianceVerified ? 'Snapshot digest unchanged after rollback' : 'Run a simulation to verify rollback';
  const kpis = [
    { label: 'Active Steps', count: activeSteps, filter: null },
    { label: 'Flag Drift', count: audit?.flagDrift.filter((row) => row.kind === 'FLAG_DRIFT').length, filter: 'drift' },
    { label: 'Contradictions', count: audit?.contradictions.length, filter: 'contradictions' },
    { label: 'Coverage Gaps', count: audit?.coverageAndConflicts.filter((row) => row.kind === 'COVERAGE_GAP').length, filter: 'gaps' },
    { label: 'Cross-Skill Conflicts', count: audit?.coverageAndConflicts.filter((row) => row.kind === 'CONFLICTS_WITH').length, filter: 'conflicts' },
  ] as const;
  const markdown = useMemo(
    () => buildBrief({ sha256, bundle, taskQuery, recall, audit, simulation }),
    [sha256, bundle, taskQuery, recall, audit, simulation]
  );

  return (
    <section aria-label="Ledger overview" className="mb-4 space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div role="group" aria-label="Role lenses" className="flex flex-wrap gap-1">
          {LENSES.map((lens) => (
            <button
              key={lens.tab}
              type="button"
              aria-pressed={tab === lens.tab || (tab === 'why' && lens.tab === 'subgraph')}
              onClick={() => onNavigate(lens.tab)}
              className="min-h-8 rounded border border-[var(--line)] px-2.5 py-1 text-xs text-[var(--text-2)] hover:text-[var(--text-1)] aria-pressed:border-[var(--accent-border)] aria-pressed:bg-[var(--accent-tint)] aria-pressed:text-[var(--accent)]"
            >
              {lens.label}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            disabled={!audit || !recall}
            onClick={() => downloadBrief(markdown)}
            className="inline-flex min-h-8 items-center gap-1.5 rounded border border-[var(--line)] px-2.5 py-1 text-xs text-[var(--text-2)] hover:text-[var(--text-1)] disabled:opacity-50"
          >
            <Download size={14} aria-hidden="true" />
            Export Provenance Brief (.md)
          </button>
          {audit && recall && <CopyButton text={markdown} label="Copy brief" />}
        </div>
      </div>
      <div role="group" aria-label="Live health metrics" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {kpis.map(({ label, count, filter }) => (
          <button
            key={label}
            type="button"
            onClick={() => onNavigate(filter ? 'audit' : 'subgraph', filter ?? undefined)}
            className="noir-card min-h-14 rounded-[var(--radius-input)] px-3 py-2 text-left hover:border-[var(--accent-border)]"
          >
            <span className="block text-xs text-[var(--text-2)]">{label}</span>
            <span className="mono block text-base font-semibold tabular">{count ?? '…'}</span>
          </button>
        ))}
      </div>
      {(inRecall || inAudit || inSimulation) && (
        <div className="noir-card grid gap-3 rounded-[var(--radius-input)] px-3 py-2.5 text-xs sm:grid-cols-3">
          <div className="min-w-0">
            <strong className="block text-[var(--text-1)]">Ask</strong>
            <span className="break-words text-[var(--text-2)]">
              {inRecall ? taskQuery : inAudit ? 'Audit flag contracts, traces and coverage' : selectedFlagId}
            </span>
          </div>
          <div className="min-w-0">
            <strong className="block text-[var(--text-1)]">Walk</strong>
            <span className="break-words text-[var(--text-2)]">
              {loading ? 'Executing in Relate…' : record ? (
                <>
                  {record.queryName} · {record.rowCount} rows · {record.elapsedMs.toFixed(1)} ms
                  {traversal && <code className="mono block">{traversal}</code>}
                </>
              ) : 'Awaiting a query'}
            </span>
          </div>
          <div className="min-w-0">
            <strong className="block text-[var(--text-1)]">Prove</strong>
            <span className="text-[var(--text-2)]">{loading ? 'Collecting evidence…' : evidence}</span>
            {record && !loading && (
              <button
                type="button"
                className="block min-h-6 text-[var(--accent)] hover:underline"
                onClick={() => onInspect(record)}
              >
                Inspect Cypher and PROFILE
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
