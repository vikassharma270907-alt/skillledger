import { useEffect, useMemo, useState } from 'react';
import { Clock, Network, Play, ShieldAlert, ShieldCheck, Table2, TerminalSquare, Trees } from 'lucide-react';
import type { BitemporalClaimRow, GraphEdgeData, GraphNodeData, WireEnvelope } from '../types';
import { CytoscapeGraph } from './CytoscapeGraph';
import { CopyButton, StatusDot, TimingBreakdownBar } from './uiPrimitives';

function extractGraphFromConsoleRows(
  columns: string[],
  rows: Array<Record<string, unknown>>
): { nodes: GraphNodeData[]; edges: GraphEdgeData[] } {
  const nodeMap = new Map<string, GraphNodeData>();
  const edges: GraphEdgeData[] = [];
  const edgeSet = new Set<string>();

  const addNode = (id: string, label: string, role: GraphNodeData['role'], meta?: Record<string, unknown>) => {
    if (!id || nodeMap.has(id)) return;
    nodeMap.set(id, { id, label: label || id, role, meta });
  };

  rows.slice(0, 60).forEach((row, idx) => {
    const rowStepId = row.step_id ? String(row.step_id) : undefined;
    const rowSkillId = row.skill_id ? String(row.skill_id) : undefined;
    const rowToolId = row.tool_id ? String(row.tool_id) : undefined;
    const rowFlagId = row.flag_id ? String(row.flag_id) : undefined;

    if (rowSkillId) addNode(rowSkillId, String(row.name ?? rowSkillId), 'skill', row);
    if (rowStepId) addNode(rowStepId, String(row.title ?? rowStepId), 'step', row);
    if (rowToolId) addNode(rowToolId, rowToolId, 'tool', row);
    if (rowFlagId) addNode(rowFlagId, String(row.flag_name ?? rowFlagId), 'flag', row);

    if (rowSkillId && rowStepId) {
      const eid = `e-sk-${rowSkillId}-${rowStepId}`;
      if (!edgeSet.has(eid)) {
        edgeSet.add(eid);
        edges.push({ id: eid, source: rowSkillId, target: rowStepId, label: 'HAS_STEP', kind: 'skill' });
      }
    }
    if (rowStepId && rowFlagId) {
      const eid = `e-fl-${rowStepId}-${rowFlagId}`;
      if (!edgeSet.has(eid)) {
        edgeSet.add(eid);
        edges.push({ id: eid, source: rowStepId, target: rowFlagId, label: 'REQUIRES_FLAG', kind: 'flag' });
      }
    }
    if (rowStepId && rowToolId) {
      const eid = `e-tl-${rowStepId}-${rowToolId}`;
      if (!edgeSet.has(eid)) {
        edgeSet.add(eid);
        edges.push({ id: eid, source: rowStepId, target: rowToolId, label: 'USES_TOOL', kind: 'tool' });
      }
    }

    // Also inspect generic node/edge objects if Cypher returned nodes/relationships directly
    for (const col of columns) {
      const val = row[col];
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const obj = val as Record<string, unknown>;
        const id = String(obj.id ?? obj.identity ?? obj.step_id ?? obj.skill_id ?? '');
        if (id) {
          const labels = Array.isArray(obj.labels) ? obj.labels.map(String) : [];
          const role: GraphNodeData['role'] = labels.includes('Skill')
            ? 'skill'
            : labels.includes('Tool')
            ? 'tool'
            : labels.includes('Flag')
            ? 'flag'
            : 'step';
          addNode(id, String(obj.title ?? obj.name ?? id), role, obj);
        }
      }
    }

    if (!rowStepId && !rowSkillId && !rowToolId && !rowFlagId && columns.length > 0) {
      const firstVal = String(row[columns[0]] ?? `row-${idx}`);
      addNode(`row-${idx}`, firstVal, 'step', row);
    }
  });

  return { nodes: Array.from(nodeMap.values()), edges };
}

export interface ConsolePreset {
  id: string;
  label: string;
  cypher: string;
  paramsJson: string;
}

interface Tab4ConsoleBitemporalProps {
  presets: ConsolePreset[];
  scopes: string[];
  engineMode?: 'wasm' | 'api';
  resetKey?: number;
  cypher?: string;
  onCypherChange?: (val: string) => void;
  paramsJson?: string;
  onParamsJsonChange?: (val: string) => void;
  scopeFilter?: string;
  onScopeFilterChange?: (val: string) => void;
  targetDate?: string;
  onTargetDateChange?: (val: string) => void;
  onExecuteConsole: (
    cypher: string,
    paramsJson: string,
    mode: 'RUN' | 'EXPLAIN' | 'PROFILE'
  ) => Promise<{ envelope: WireEnvelope; guardBlocked?: string }>;
  bitemporalRows: BitemporalClaimRow[];
  bitemporalLoading: boolean;
  onRunBitemporal: (scope: string, targetDateIso: string) => void;
}

const BITEMPORAL_PRESETS = [
  { label: 'Nov 10 · Pre-Change', iso: '2026-11-10T00:00:00Z' },
  { label: 'Nov 16 · Peak Gap', iso: '2026-11-16T00:00:00Z' },
  { label: 'Nov 20 · Stale Belief', iso: '2026-11-20T00:00:00Z' },
  { label: 'Dec 05 · Post Correction', iso: '2026-12-05T00:00:00Z' },
];

export function normalizeUtcIsoDate(raw: string): string {
  const s = raw.trim();
  if (!s) return '2026-11-20T00:00:00Z';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return `${s}T00:00:00Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/.test(s)) {
    return `${s.replace(' ', 'T')}:00Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}$/.test(s)) {
    return `${s.replace(' ', 'T')}Z`;
  }
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed) && /^\d{4}-\d{2}-\d{2}T/.test(s)) {
    return new Date(parsed).toISOString().replace('.000Z', 'Z');
  }
  return s;
}

const GUARD_TEST_CASES = [
  {
    id: 'stage1-regex',
    label: 'Stage 1 Regex (DETACH DELETE)',
    cypher: 'MATCH (n) DETACH DELETE n',
  },
  {
    id: 'stage2-backtick-classify',
    label: 'Stage 2 Backtick/Classify (`db`.index)',
    cypher:
      "CALL `db`.index.vector.queryNodes('step_embedding', 5, [0.1]) YIELD node RETURN node LIMIT 5",
  },
  {
    id: 'stage3-safemode',
    label: 'Safe-Mode Unbounded MATCH',
    cypher: 'MATCH (n:Step) RETURN n.id',
  },
] as const;

const TIMELINE_START_MS = Date.parse('2026-11-01T00:00:00Z');
const TIMELINE_END_MS = Date.parse('2026-12-15T23:59:59Z');

function toTimelinePct(iso: string | null | undefined, fallbackPct: number): number {
  if (!iso) return fallbackPct;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return fallbackPct;
  const span = Math.max(1, TIMELINE_END_MS - TIMELINE_START_MS);
  return Math.max(0, Math.min(100, ((ms - TIMELINE_START_MS) / span) * 100));
}

function PlanTreeNode({ node, depth = 0 }: { node: unknown; depth?: number }) {
  if (!node || typeof node !== 'object') {
    return <span className="mono text-xs text-[var(--text-2)]">{String(node)}</span>;
  }
  const raw = node as Record<string, unknown>;
  const obj =
    depth === 0 && raw.root && typeof raw.root === 'object'
      ? (raw.root as Record<string, unknown>)
      : raw;
  const op = String(obj.operator ?? obj.operatorType ?? obj.op ?? obj.kind ?? 'PlanNode');
  const details = obj.details ? String(obj.details) : null;
  const children = Array.isArray(obj.children) ? obj.children : [];
  const rows = obj.actual_rows ?? obj.rows ?? obj.estimated_rows ?? obj.estimatedRows;
  const dbHits = obj.db_hits ?? obj.dbHits;

  return (
    <div className={depth > 0 ? 'mt-1.5 ml-4 border-l border-[var(--line-strong)] pl-3' : ''}>
      <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] px-2.5 py-1.5 text-xs">
        <span className="mono font-semibold text-[var(--accent)]">{op}</span>
        {details && <span className="mono text-[11px] text-[var(--text-2)]">{details}</span>}
        {rows !== undefined && rows !== null && (
          <span className="mono text-[11px] text-[var(--success)] tabular">rows={String(rows)}</span>
        )}
        {dbHits !== undefined && dbHits !== null && (
          <span className="mono text-[11px] text-[var(--warning)] tabular">
            dbHits={String(dbHits)}
          </span>
        )}
        {Array.isArray(obj.identifiers) && obj.identifiers.length > 0 && (
          <span className="mono text-[11px] text-[var(--text-3)]">
            vars={obj.identifiers.join(', ')}
          </span>
        )}
      </div>
      {children.length > 0 && (
        <ul className="space-y-1">
          {children.map((child, idx) => (
            <li key={idx}>
              <PlanTreeNode node={child} depth={depth + 1} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Tab4ConsoleBitemporal({
  presets,
  scopes,
  engineMode = 'wasm',
  resetKey = 0,
  cypher: controlledCypher,
  onCypherChange,
  paramsJson: controlledParamsJson,
  onParamsJsonChange,
  scopeFilter: controlledScope,
  onScopeFilterChange,
  targetDate: controlledTargetDate,
  onTargetDateChange,
  onExecuteConsole,
  bitemporalRows,
  bitemporalLoading,
  onRunBitemporal,
}: Tab4ConsoleBitemporalProps) {
  const [internalCypher, setInternalCypher] = useState<string>(
    presets[0]?.cypher ??
      'MATCH (s:Skill)-[:HAS_STEP]->(st:Step)\nRETURN s.id AS skill_id, count(st) AS steps\nORDER BY steps DESC LIMIT 20'
  );
  const [internalParamsJson, setInternalParamsJson] = useState<string>(
    presets[0]?.paramsJson ?? '{}'
  );
  const cypher = controlledCypher ?? internalCypher;
  const paramsJson = controlledParamsJson ?? internalParamsJson;
  const setCypher = (val: string) => {
    setInternalCypher(val);
    onCypherChange?.(val);
  };
  const setParamsJson = (val: string) => {
    setInternalParamsJson(val);
    onParamsJsonChange?.(val);
  };

  const [running, setRunning] = useState(false);
  const [outputView, setOutputView] = useState<'table' | 'graph' | 'plan'>('table');
  const [consoleResult, setConsoleResult] = useState<{
    mode: 'RUN' | 'EXPLAIN' | 'PROFILE';
    envelope: WireEnvelope;
    guardBlocked?: string;
  } | null>(null);
  const [guardStageResults, setGuardStageResults] = useState<
    Array<{ id: string; label: string; blocked: boolean; reason: string }> | null
  >(null);

  useEffect(() => {
    setConsoleResult(null);
    setGuardStageResults(null);
  }, [resetKey, engineMode]);

  const [internalScopeFilter, setInternalScopeFilter] = useState<string>('all');
  const [internalTargetDate, setInternalTargetDate] = useState<string>('2026-11-20T00:00:00Z');
  const scopeFilter = controlledScope ?? internalScopeFilter;
  const targetDate = controlledTargetDate ?? internalTargetDate;
  const setScopeFilter = (val: string) => {
    setInternalScopeFilter(val);
    onScopeFilterChange?.(val);
  };
  const setTargetDate = (val: string) => {
    setInternalTargetDate(val);
    onTargetDateChange?.(val);
  };

  const runAction = async (
    mode: 'RUN' | 'EXPLAIN' | 'PROFILE',
    overrideCypher?: string,
    overrideParamsJson?: string
  ) => {
    const q = overrideCypher ?? cypher;
    const p = overrideParamsJson ?? paramsJson;
    if (overrideCypher !== undefined) setCypher(overrideCypher);
    if (overrideParamsJson !== undefined) setParamsJson(overrideParamsJson);
    setRunning(true);
    try {
      const res = await onExecuteConsole(q, p, mode);
      setConsoleResult({ mode, ...res });
      if (res.envelope.plan != null && res.envelope.rows.length === 0) {
        setOutputView('plan');
      } else if (res.envelope.rows.length > 0) {
        setOutputView('table');
      }
    } catch (err) {
      setConsoleResult({
        mode,
        envelope: {
          columns: [],
          rows: [],
          stats: {},
          error: err instanceof Error ? err.message : String(err),
        },
      });
    } finally {
      setRunning(false);
    }
  };

  const handleBreakGuard = async () => {
    setRunning(true);
    setCypher(GUARD_TEST_CASES[0].cypher);
    setParamsJson('{}');
    try {
      const results: Array<{ id: string; label: string; blocked: boolean; reason: string }> = [];
      let lastRes: { envelope: WireEnvelope; guardBlocked?: string } | null = null;
      for (const tc of GUARD_TEST_CASES) {
        const res = await onExecuteConsole(tc.cypher, '{}', 'RUN');
        lastRes = res;
        results.push({
          id: tc.id,
          label: tc.label,
          blocked: Boolean(res.guardBlocked || res.envelope.error),
          reason: res.guardBlocked ?? res.envelope.error ?? 'Unexpectedly allowed',
        });
      }
      setGuardStageResults(results);
      if (lastRes) {
        setConsoleResult({
          mode: 'RUN',
          envelope: lastRes.envelope,
          guardBlocked: results.map((r) => `${r.label}: ${r.reason}`).join(' | '),
        });
      }
    } finally {
      setRunning(false);
    }
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void runAction('RUN');
    }
  };

  const hasConsoleError = Boolean(
    consoleResult?.guardBlocked || consoleResult?.envelope.error
  );

  const divergentCount = useMemo(
    () =>
      bitemporalRows.filter((r) => r.actuallyValidOnTarget !== r.agentBelievedOnTarget).length,
    [bitemporalRows]
  );

  const consoleGraph = useMemo(() => {
    if (!consoleResult || consoleResult.envelope.rows.length === 0) {
      return { nodes: [], edges: [] };
    }
    return extractGraphFromConsoleRows(
      consoleResult.envelope.columns,
      consoleResult.envelope.rows
    );
  }, [consoleResult]);

  return (
    <div className="space-y-6">
      {/* Section 1: Read-Only Cypher + EXPLAIN / PROFILE Console */}
      <section
        aria-labelledby="heading-cypher-console"
        className="space-y-3 rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TerminalSquare className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <h2 id="heading-cypher-console" className="text-sm font-semibold text-[var(--text-1)]">
              Read-Only Cypher 25 + EXPLAIN / PROFILE Console
            </h2>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={() => void handleBreakGuard()}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--danger)]/45 bg-[var(--danger-tint)] px-3 py-1 text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger)]/20 disabled:opacity-50"
          >
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Test Read-Only Guard (All 3 Stages)</span>
          </button>
        </div>

        {/* Presets */}
        <div
          role="group"
          aria-label="Cypher query presets"
          className="flex flex-wrap gap-1.5"
        >
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setCypher(p.cypher);
                setParamsJson(p.paramsJson);
              }}
              className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] px-2.5 py-1 text-xs text-[var(--text-2)] transition-colors hover:border-[var(--accent-border)] hover:text-[var(--text-1)]"
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="flex flex-col gap-1 lg:col-span-8">
            <label htmlFor="console-cypher" className="text-xs text-[var(--text-2)]">
              Cypher 25 query (3-stage read-only guard: keyword regex + EXPLAIN plan check +{' '}
              {engineMode === 'api' ? 'FastAPI' : 'WASM'} readOnly)
            </label>
            <textarea
              id="console-cypher"
              rows={5}
              value={cypher}
              onChange={(e) => setCypher(e.target.value)}
              onKeyDown={handleEditorKeyDown}
              aria-invalid={hasConsoleError}
              aria-describedby={hasConsoleError ? 'console-error-msg' : 'console-shortcut-hint'}
              className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] p-2.5 font-mono text-xs leading-relaxed text-[var(--text-1)]"
            />
          </div>
          <div className="flex flex-col gap-1 lg:col-span-4">
            <label htmlFor="console-params" className="text-xs text-[var(--text-2)]">
              $params JSON
            </label>
            <textarea
              id="console-params"
              rows={5}
              value={paramsJson}
              onChange={(e) => setParamsJson(e.target.value)}
              onKeyDown={handleEditorKeyDown}
              aria-invalid={hasConsoleError}
              aria-describedby={hasConsoleError ? 'console-error-msg' : undefined}
              className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] p-2.5 font-mono text-xs leading-relaxed text-[var(--warning)]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={running}
              onClick={() => void runAction('RUN')}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--on-accent)] transition-colors hover:bg-[var(--accent-hover)] active:scale-[0.98] disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Run Read-Only</span>
            </button>
            <button
              type="button"
              disabled={running}
              onClick={() => void runAction('EXPLAIN')}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--text-1)] transition-colors hover:border-[var(--accent-border)] disabled:opacity-50"
            >
              <Trees className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
              <span>EXPLAIN</span>
            </button>
            <button
              type="button"
              disabled={running}
              onClick={() => void runAction('PROFILE')}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--text-1)] transition-colors hover:border-[var(--accent-border)] disabled:opacity-50"
            >
              <Clock className="h-3.5 w-3.5 text-[var(--warning)]" aria-hidden="true" />
              <span>PROFILE</span>
            </button>
          </div>
          <span id="console-shortcut-hint" className="mono text-[11px] text-[var(--text-3)]">
            ⌘Enter / Ctrl+Enter to run
          </span>
        </div>

        {/* 3-Stage Guard Verification Strip */}
        {guardStageResults && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {guardStageResults.map((gs) => (
              <div
                key={gs.id}
                className={`rounded-[var(--radius-input)] border p-2.5 text-xs ${
                  gs.blocked
                    ? 'border-[var(--success)]/40 bg-[var(--success-tint)]'
                    : 'border-[var(--danger)]/50 bg-[var(--danger-tint)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 font-semibold text-[var(--text-1)]">
                  <span>{gs.label}</span>
                  <span className={gs.blocked ? 'mono text-[var(--success)]' : 'mono text-[var(--danger)]'}>
                    {gs.blocked ? 'BLOCKED' : 'FAILED'}
                  </span>
                </div>
                <div className="mt-1 truncate mono text-[10px] text-[var(--text-2)]" title={gs.reason}>
                  {gs.reason}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Console Output */}
        {consoleResult && (
          <div className="space-y-3 pt-2">
            {consoleResult.guardBlocked ? (
              <div
                id="console-error-msg"
                role="alert"
                className="rounded-[var(--radius-input)] border border-[var(--danger)]/50 bg-[var(--danger-tint)] p-3 text-xs text-[var(--text-1)]"
              >
                <div className="flex items-center gap-2 font-semibold text-[var(--danger)]">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Read-only guard blocked statement</span>
                </div>
                <div className="mt-1 mono text-[11px] text-[var(--text-2)]">
                  {consoleResult.guardBlocked}
                </div>
              </div>
            ) : consoleResult.envelope.error ? (
              <div
                id="console-error-msg"
                role="alert"
                className="rounded-[var(--radius-input)] border border-[var(--danger)]/50 bg-[var(--danger-tint)] p-3 mono text-xs text-[var(--danger)]"
              >
                Engine error: {consoleResult.envelope.error}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex flex-wrap items-center gap-4 mono text-xs text-[var(--text-2)]"
                  >
                    <StatusDot tone="accent" label={`mode: ${consoleResult.mode}`} monoLabel />
                    <span className="tabular">{consoleResult.envelope.rows.length} rows</span>
                    <span className="tabular">
                      {(consoleResult.envelope.elapsed_ms ?? 0).toFixed(2)} ms
                    </span>
                  </div>
                  {consoleResult.envelope.rows.length > 0 && (
                    <CopyButton
                      text={JSON.stringify(consoleResult.envelope.rows, null, 2)}
                      label="Copy JSON"
                    />
                  )}
                </div>

                <TimingBreakdownBar
                  parseMs={consoleResult.envelope.parse_ms}
                  planMs={consoleResult.envelope.plan_ms}
                  executeMs={consoleResult.envelope.execute_ms}
                  planCache={
                    consoleResult.envelope.planCache ?? consoleResult.envelope.plan_cache
                  }
                />

                {/* PhenoTrace-inspired Graph | Table | Plan Sub-Tabs */}
                <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Console output view">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={outputView === 'table'}
                    onClick={() => setOutputView('table')}
                    className={`noir-press inline-flex items-center gap-1.5 rounded-[var(--radius-input)] border px-3 py-1 text-xs font-medium ${
                      outputView === 'table'
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                        : 'border-[var(--line)] bg-[var(--surface-0)] text-[var(--text-2)] hover:text-[var(--text-1)]'
                    }`}
                  >
                    <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Table ({consoleResult.envelope.rows.length})</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={outputView === 'graph'}
                    onClick={() => setOutputView('graph')}
                    className={`noir-press inline-flex items-center gap-1.5 rounded-[var(--radius-input)] border px-3 py-1 text-xs font-medium ${
                      outputView === 'graph'
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                        : 'border-[var(--line)] bg-[var(--surface-0)] text-[var(--text-2)] hover:text-[var(--text-1)]'
                    }`}
                  >
                    <Network className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Graph ({consoleGraph.nodes.length})</span>
                  </button>
                  {consoleResult.envelope.plan != null && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={outputView === 'plan'}
                      onClick={() => setOutputView('plan')}
                      className={`noir-press inline-flex items-center gap-1.5 rounded-[var(--radius-input)] border px-3 py-1 text-xs font-medium ${
                        outputView === 'plan'
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                          : 'border-[var(--line)] bg-[var(--surface-0)] text-[var(--text-2)] hover:text-[var(--text-1)]'
                      }`}
                    >
                      <Trees className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Plan</span>
                    </button>
                  )}
                </div>

                {outputView === 'plan' && consoleResult.envelope.plan != null && (
                  <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)]/70 p-3">
                    <h3 className="mb-2 text-xs font-semibold text-[var(--success)]">
                      Logical / Physical Execution Plan
                    </h3>
                    <PlanTreeNode node={consoleResult.envelope.plan} />
                  </div>
                )}

                {outputView === 'graph' && (
                  <CytoscapeGraph
                    title="Cypher Console Graph Projection"
                    nodes={consoleGraph.nodes}
                    edges={consoleGraph.edges}
                    layout="cose"
                    heightClass="h-[340px]"
                    legendRoles={['skill', 'step', 'tool', 'flag']}
                    emptyMessage="Run a query returning skill_id, step_id, tool_id, or flag_id to project a graph."
                  />
                )}

                {outputView === 'table' && consoleResult.envelope.rows.length > 0 && (
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label="Cypher console query results"
                    className="max-h-64 overflow-x-auto overflow-y-auto rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] scroll-pt-10 scroll-stable"
                  >
                    <table className="w-full min-w-[480px] text-left text-xs">
                      <caption className="sr-only">Cypher console query results</caption>
                      <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-2)]">
                        <tr>
                          {consoleResult.envelope.columns.map((col) => (
                            <th key={col} scope="col" className="px-3 py-2 mono font-medium">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--line)]">
                        {consoleResult.envelope.rows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-[var(--surface-2)]/50">
                            {consoleResult.envelope.columns.map((col) => (
                              <td
                                key={col}
                                className="px-3 py-2 align-top mono text-[11px] text-[var(--text-1)]"
                              >
                                {typeof row[col] === 'string'
                                  ? (row[col] as string)
                                  : JSON.stringify(row[col])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Section 2: Bi-Temporal Time-Travel Audit (q06) */}
      <section
        aria-labelledby="heading-bitemporal"
        className="space-y-3 rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="heading-bitemporal" className="text-sm font-semibold text-[var(--text-1)]">
              Bi-Temporal Claim Audit (<code className="mono text-[var(--accent)]">q06</code>:
              Valid Time vs Transaction Record Time)
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-2)]">
              Compare what was{' '}
              <code className="mono text-[var(--success)]">actually_valid_on</code> a timestamp vs
              what the agent{' '}
              <code className="mono text-[var(--warning)]">agent_believed_on</code> that timestamp
              before a late correction landed.
            </p>
          </div>
          <div className="flex items-center gap-3 mono text-xs tabular">
            <StatusDot
              tone={divergentCount > 0 ? 'warning' : 'success'}
              label={`${divergentCount} stale belief${divergentCount === 1 ? '' : 's'}`}
            />
            <span className="text-[var(--text-3)]">{bitemporalRows.length} claims</span>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="bitemp-scope" className="text-xs text-[var(--text-2)]">
              Claim scope
            </label>
            <select
              id="bitemp-scope"
              value={scopeFilter}
              onChange={(e) => {
                const nextScope = e.target.value;
                const normalized = normalizeUtcIsoDate(targetDate);
                if (normalized !== targetDate) setTargetDate(normalized);
                setScopeFilter(nextScope);
                onRunBitemporal(nextScope, normalized);
              }}
              className="min-h-8 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-3 py-1.5 text-xs text-[var(--text-1)]"
            >
              <option value="all">All scopes</option>
              {scopes.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="bitemp-date" className="text-xs text-[var(--text-2)]">
              Target timestamp (ISO-8601)
            </label>
            <input
              id="bitemp-date"
              type="text"
              value={targetDate}
              aria-describedby="bitemp-date-hint"
              onChange={(e) => setTargetDate(e.target.value)}
              className="min-h-8 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-3 py-1.5 mono text-xs text-[var(--text-1)]"
            />
            <span id="bitemp-date-hint" className="sr-only">
              Enter an ISO-8601 UTC timestamp such as 2026-11-20T00:00:00Z
            </span>
          </div>

          <div
            role="group"
            aria-label="Bi-temporal timeline milestones"
            className="flex flex-wrap gap-1.5"
          >
            {BITEMPORAL_PRESETS.map((preset) => {
              const pressed = targetDate === preset.iso;
              return (
                <button
                  key={preset.iso}
                  type="button"
                  aria-pressed={pressed}
                  onClick={() => {
                    setTargetDate(preset.iso);
                    onRunBitemporal(scopeFilter, preset.iso);
                  }}
                  className={`min-h-8 rounded-[var(--radius-input)] border px-2.5 py-1 text-xs transition-colors ${
                    pressed
                      ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] font-medium text-[var(--text-1)]'
                      : 'border-[var(--line)] bg-[var(--surface-0)] text-[var(--text-2)] hover:border-[var(--line-strong)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={bitemporalLoading}
            onClick={() => {
              const normalized = normalizeUtcIsoDate(targetDate);
              if (normalized !== targetDate) setTargetDate(normalized);
              onRunBitemporal(scopeFilter, normalized);
            }}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--on-accent)] transition-colors hover:bg-[var(--accent-hover)] active:scale-[0.98] disabled:opacity-50"
          >
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{bitemporalLoading ? 'Querying…' : 'Query q06'}</span>
          </button>
        </div>

        {/* Bi-Temporal 2-Track Timeline Summary Bar */}
        <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5 text-[var(--text-2)]">
                <span className="h-2 w-4 rounded-full bg-[var(--success)]/80" aria-hidden="true" />
                <span>
                  Track 1: <code className="mono text-[var(--success)]">valid_from..valid_to</code> (Reality)
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-[var(--text-2)]">
                <span className="h-2 w-4 rounded-full bg-[var(--warning)]/85" aria-hidden="true" />
                <span>
                  Track 2: <code className="mono text-[var(--warning)]">recorded_at..closed_at</code> (Agent Belief)
                </span>
              </span>
            </div>
            <span className="mono text-[11px] text-[var(--text-1)]">
              as_of marker: <span className="text-[var(--accent)]">{normalizeUtcIsoDate(targetDate)}</span>
            </span>
          </div>
          <div className="relative mt-2.5 h-3 w-full rounded-full bg-[var(--surface-2)]">
            <div
              className="absolute top-0 h-full w-1 -translate-x-1/2 rounded bg-[var(--accent)] shadow-[0_0_8px_rgba(244,244,245,0.65)]"
              style={{ left: `${toTimelinePct(normalizeUtcIsoDate(targetDate), 50)}%` }}
              title={`as_of = ${normalizeUtcIsoDate(targetDate)}`}
            />
          </div>
          <div className="mt-1 flex justify-between mono text-[10px] text-[var(--text-3)]">
            <span>2026-11-01T00:00:00Z</span>
            <span>2026-11-16 (Peak Gap)</span>
            <span>2026-12-15T23:59:59Z</span>
          </div>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-label="Bi-temporal claim audit table"
          className="max-h-80 overflow-x-auto overflow-y-auto rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] scroll-pt-10 scroll-stable"
        >
          <table className="w-full min-w-[780px] text-left text-xs">
            <caption className="sr-only">
              Bi-temporal claim validity vs agent belief at target timestamp
            </caption>
            <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-2)]">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Claim &amp; step
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Valid vs Belief Timeline (Nov 1 → Dec 15)
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Valid window
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Record window
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Actually valid
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Agent believed
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {bitemporalRows.map((row) => {
                const divergent = row.actuallyValidOnTarget !== row.agentBelievedOnTarget;
                const targetPct = toTimelinePct(targetDate, 50);
                const validStart = toTimelinePct(row.validFrom, 0);
                const validEnd = toTimelinePct(row.validTo, 100);
                const recStart = toTimelinePct(row.recordedAt, 0);
                const recEnd = toTimelinePct(row.closedAt, 100);
                const validWidth = Math.max(2, validEnd - validStart);
                const recWidth = Math.max(2, recEnd - recStart);

                return (
                  <tr
                    key={row.claimId}
                    className={
                      divergent
                        ? 'bg-[var(--warning-tint)] hover:bg-[var(--warning)]/15'
                        : 'hover:bg-[var(--surface-2)]/50'
                    }
                  >
                    <td className="px-3 py-2.5 align-top">
                      <div className="font-medium text-[var(--text-1)]">{row.text}</div>
                      <div className="mt-0.5 mono text-[11px] text-[var(--text-3)]">
                        {row.claimId} · scope={row.scope} · step={row.stepId}
                      </div>
                      {row.supersededById && (
                        <div className="mt-0.5 mono text-[11px] text-[var(--accent)]">
                          supersedes → {row.supersededById} @ {row.supersededAt}
                        </div>
                      )}
                    </td>
                    <td className="min-w-[200px] px-3 py-2.5 align-top">
                      <div
                        className="relative space-y-1.5 py-0.5"
                        aria-label={`Valid ${row.validFrom} to ${row.validTo ?? 'open'}; Belief ${row.recordedAt} to ${row.closedAt ?? 'open'}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="w-9 shrink-0 mono text-[10px] text-[var(--success)]">
                            Valid
                          </span>
                          <div className="relative h-2 flex-1 rounded-full bg-[var(--surface-2)]">
                            <div
                              className="absolute top-0 h-full rounded-full bg-[var(--success)]/80"
                              style={{ left: `${validStart}%`, width: `${validWidth}%` }}
                              title={`Valid: ${row.validFrom} → ${row.validTo ?? '∞'}`}
                            />
                            <div
                              className="absolute -top-0.5 h-3 w-0.5 bg-[var(--text-1)]"
                              style={{ left: `${targetPct}%` }}
                              title={`Target: ${targetDate}`}
                            />
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-9 shrink-0 mono text-[10px] ${
                              divergent ? 'text-[var(--warning)]' : 'text-[var(--info)]'
                            }`}
                          >
                            Belief
                          </span>
                          <div className="relative h-2 flex-1 rounded-full bg-[var(--surface-2)]">
                            <div
                              className={`absolute top-0 h-full rounded-full ${
                                divergent ? 'bg-[var(--warning)]/85' : 'bg-[var(--info)]/80'
                              }`}
                              style={{ left: `${recStart}%`, width: `${recWidth}%` }}
                              title={`Recorded: ${row.recordedAt} → ${row.closedAt ?? 'open'}`}
                            />
                            <div
                              className="absolute -top-0.5 h-3 w-0.5 bg-[var(--text-1)]"
                              style={{ left: `${targetPct}%` }}
                              title={`Target: ${targetDate}`}
                            />
                          </div>
                        </div>
                        <div className="flex justify-between pl-11 mono text-[9px] text-[var(--text-3)]">
                          <span>Nov 1</span>
                          <span>Dec 15</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 align-top mono text-[11px] text-[var(--text-2)]">
                      <div>from: {row.validFrom}</div>
                      <div>to: {row.validTo ?? '∞'}</div>
                    </td>
                    <td className="px-3 py-2.5 align-top mono text-[11px] text-[var(--text-2)]">
                      <div>rec: {row.recordedAt}</div>
                      <div>cls: {row.closedAt ?? 'open'}</div>
                    </td>
                    <td className="px-3 py-2.5 align-top">
                      <StatusDot
                        tone={row.actuallyValidOnTarget ? 'success' : 'neutral'}
                        label={String(row.actuallyValidOnTarget)}
                        monoLabel
                      />
                    </td>
                    <td className="px-3 py-2.5 align-top">
                      <StatusDot
                        tone={
                          divergent
                            ? 'warning'
                            : row.agentBelievedOnTarget
                            ? 'accent'
                            : 'neutral'
                        }
                        label={`${String(row.agentBelievedOnTarget)}${divergent ? ' (stale)' : ''}`}
                        monoLabel
                      />
                    </td>
                  </tr>
                );
              })}
              {bitemporalRows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-8 text-center text-[var(--text-3)]">
                    No claims matched this scope filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
