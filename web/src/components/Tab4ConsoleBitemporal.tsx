import { useState } from 'react';
import { Clock, Play, ShieldAlert, ShieldCheck, TerminalSquare, Trees } from 'lucide-react';
import type { BitemporalClaimRow, WireEnvelope } from '../types';

export interface ConsolePreset {
  id: string;
  label: string;
  cypher: string;
  paramsJson: string;
}

interface Tab4ConsoleBitemporalProps {
  presets: ConsolePreset[];
  scopes: string[];
  onExecuteConsole: (
    cypher: string,
    paramsJson: string,
    mode: 'RUN' | 'EXPLAIN' | 'PROFILE'
  ) => Promise<{ envelope: WireEnvelope; guardBlocked?: string }>;
  bitemporalRows: BitemporalClaimRow[];
  bitemporalLoading: boolean;
  onRunBitemporal: (scope: string, targetDateIso: string) => void;
}

function PlanTreeNode({ node, depth = 0 }: { node: unknown; depth?: number }) {
  if (!node || typeof node !== 'object') {
    return <span className="mono text-xs text-slate-300">{String(node)}</span>;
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
    <div className={depth > 0 ? 'ml-4 border-l border-slate-700 pl-3 mt-1.5' : ''}>
      <div className="flex flex-wrap items-center gap-2 rounded border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 text-xs">
        <span className="mono font-semibold text-sky-300">{op}</span>
        {details && <span className="mono text-[11px] text-slate-300">{details}</span>}
        {rows !== undefined && rows !== null && (
          <span className="mono text-[11px] text-emerald-300">rows={String(rows)}</span>
        )}
        {dbHits !== undefined && dbHits !== null && (
          <span className="mono text-[11px] text-amber-300">dbHits={String(dbHits)}</span>
        )}
        {Array.isArray(obj.identifiers) && obj.identifiers.length > 0 && (
          <span className="mono text-[10px] text-slate-400">
            vars={obj.identifiers.join(', ')}
          </span>
        )}
      </div>
      {children.map((child, idx) => (
        <PlanTreeNode key={idx} node={child} depth={depth + 1} />
      ))}
    </div>
  );
}

export function Tab4ConsoleBitemporal({
  presets,
  scopes,
  onExecuteConsole,
  bitemporalRows,
  bitemporalLoading,
  onRunBitemporal,
}: Tab4ConsoleBitemporalProps) {
  const [cypher, setCypher] = useState<string>(
    presets[0]?.cypher ??
      'MATCH (s:Skill)-[:HAS_STEP]->(st:Step)\nRETURN s.id AS skill_id, count(st) AS steps\nORDER BY steps DESC LIMIT 20'
  );
  const [paramsJson, setParamsJson] = useState<string>(presets[0]?.paramsJson ?? '{}');
  const [running, setRunning] = useState(false);
  const [consoleResult, setConsoleResult] = useState<{
    mode: 'RUN' | 'EXPLAIN' | 'PROFILE';
    envelope: WireEnvelope;
    guardBlocked?: string;
  } | null>(null);

  const [scopeFilter, setScopeFilter] = useState<string>(scopes[0] ?? 'all');
  const [targetDate, setTargetDate] = useState<string>('2026-11-20T00:00:00Z');

  const runAction = async (mode: 'RUN' | 'EXPLAIN' | 'PROFILE', overrideCypher?: string) => {
    const q = overrideCypher ?? cypher;
    if (overrideCypher) setCypher(overrideCypher);
    setRunning(true);
    try {
      const res = await onExecuteConsole(q, paramsJson, mode);
      setConsoleResult({ mode, ...res });
    } finally {
      setRunning(false);
    }
  };

  const handleBreakGuard = () => {
    const destructive = 'MATCH (n) DETACH DELETE n';
    setParamsJson('{}');
    void runAction('RUN', destructive);
  };

  return (
    <div className="space-y-6">
      {/* Section 1: Read-Only Cypher + EXPLAIN / PROFILE Console */}
      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <TerminalSquare className="h-4 w-4 text-sky-400" />
            <span>Read-Only Cypher 25 + EXPLAIN / PROFILE Console</span>
          </div>
          <button
            type="button"
            onClick={handleBreakGuard}
            className="inline-flex items-center gap-1.5 rounded border border-rose-700/70 bg-rose-950/60 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-900/70"
          >
            <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
            <span>Try Breaking Read-Only Guard</span>
          </button>
        </div>

        {/* Presets */}
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setCypher(p.cypher);
                setParamsJson(p.paramsJson);
              }}
              className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-sky-500 hover:text-sky-300"
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="lg:col-span-8 flex flex-col gap-1">
            <label htmlFor="console-cypher" className="text-[11px] text-slate-400">
              Cypher 25 Query (two-stage read-only guard: write-keyword regex + EXPLAIN plan check + WASM readOnly mode)
            </label>
            <textarea
              id="console-cypher"
              rows={5}
              value={cypher}
              onChange={(e) => setCypher(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-slate-950 p-2.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="lg:col-span-4 flex flex-col gap-1">
            <label htmlFor="console-params" className="text-[11px] text-slate-400">
              $params JSON
            </label>
            <textarea
              id="console-params"
              rows={5}
              value={paramsJson}
              onChange={(e) => setParamsJson(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-slate-950 p-2.5 font-mono text-xs text-amber-200 focus:border-sky-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={running}
            onClick={() => void runAction('RUN')}
            className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            <span>Run Read-Only</span>
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void runAction('EXPLAIN')}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <Trees className="h-3.5 w-3.5 text-emerald-400" />
            <span>EXPLAIN</span>
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void runAction('PROFILE')}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <Clock className="h-3.5 w-3.5 text-amber-400" />
            <span>PROFILE</span>
          </button>
        </div>

        {/* Console Output */}
        {consoleResult && (
          <div className="space-y-3 pt-2">
            {consoleResult.guardBlocked ? (
              <div className="rounded-md border border-rose-700/70 bg-rose-950/40 p-3 text-xs text-rose-200">
                <div className="flex items-center gap-2 font-semibold text-rose-300">
                  <ShieldCheck className="h-4 w-4" />
                  <span>Read-Only Guard Blocked Statement</span>
                </div>
                <div className="mt-1 mono text-[11px]">{consoleResult.guardBlocked}</div>
              </div>
            ) : consoleResult.envelope.error ? (
              <div className="rounded-md border border-rose-700/70 bg-rose-950/30 p-3 mono text-xs text-rose-300">
                Engine error: {consoleResult.envelope.error}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-3 mono text-xs text-slate-300">
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-sky-300">
                    mode: {consoleResult.mode}
                  </span>
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-emerald-300">
                    rows: {consoleResult.envelope.rows.length}
                  </span>
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-amber-300">
                    elapsed_ms: {(consoleResult.envelope.elapsed_ms ?? 0).toFixed(2)}
                  </span>
                </div>

                {consoleResult.envelope.plan != null && (
                  <div className="rounded border border-slate-800 bg-slate-950/70 p-3">
                    <div className="mb-2 text-xs font-semibold text-emerald-300">
                      Logical / Physical Execution Plan
                    </div>
                    <PlanTreeNode node={consoleResult.envelope.plan} />
                  </div>
                )}

                {consoleResult.envelope.rows.length > 0 && (
                  <div className="max-h-64 overflow-auto rounded border border-slate-800 bg-slate-950">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-slate-900 text-slate-400">
                        <tr>
                          {consoleResult.envelope.columns.map((col) => (
                            <th key={col} className="px-3 py-2 mono font-medium">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80">
                        {consoleResult.envelope.rows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-900/60">
                            {consoleResult.envelope.columns.map((col) => (
                              <td key={col} className="px-3 py-2 mono text-[11px] text-slate-200 align-top">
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
      </div>

      {/* Section 2: Bi-Temporal Time-Travel Audit (q06) */}
      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Bi-Temporal Claim Audit (<span className="mono text-sky-400">q06</span>: Valid Time vs Transaction Record Time)
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              Compare what was <span className="text-emerald-300">actually_valid_on</span> a date vs what the agent{' '}
              <span className="text-amber-300">agent_believed_on</span> that date before a late correction was recorded.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="bitemp-scope" className="text-xs text-slate-300">
              Claim Scope
            </label>
            <select
              id="bitemp-scope"
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value)}
              className="rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              <option value="all">All Scopes</option>
              {scopes.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="bitemp-date" className="text-xs text-slate-300">
              Target Timestamp (ISO-8601)
            </label>
            <input
              id="bitemp-date"
              type="text"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {[
              { label: 'Nov 10 (Before Change)', iso: '2026-11-10T00:00:00Z' },
              { label: 'Nov 20 (Stale Belief Window)', iso: '2026-11-20T00:00:00Z' },
              { label: 'Dec 05 (Post Correction)', iso: '2026-12-05T00:00:00Z' },
            ].map((preset) => (
              <button
                key={preset.iso}
                type="button"
                onClick={() => {
                  setTargetDate(preset.iso);
                  onRunBitemporal(scopeFilter, preset.iso);
                }}
                className={`rounded border px-2.5 py-1.5 text-xs ${
                  targetDate === preset.iso
                    ? 'border-sky-500 bg-sky-950/60 text-sky-200'
                    : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={bitemporalLoading}
            onClick={() => onRunBitemporal(scopeFilter, targetDate)}
            className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            <Clock className="h-3.5 w-3.5" />
            <span>Query q06</span>
          </button>
        </div>

        <div className="max-h-80 overflow-auto rounded border border-slate-800 bg-slate-950">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-900 text-slate-400">
              <tr>
                <th className="px-3 py-2">Claim & Step</th>
                <th className="px-3 py-2">Valid Window</th>
                <th className="px-3 py-2">Record Window</th>
                <th className="px-3 py-2 text-center">actually_valid_on</th>
                <th className="px-3 py-2 text-center">agent_believed_on</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {bitemporalRows.map((row) => {
                const divergent = row.actuallyValidOnTarget !== row.agentBelievedOnTarget;
                return (
                  <tr
                    key={row.claimId}
                    className={divergent ? 'bg-amber-950/20 hover:bg-amber-950/30' : 'hover:bg-slate-900/60'}
                  >
                    <td className="px-3 py-2 align-top">
                      <div className="font-medium text-slate-100">{row.text}</div>
                      <div className="mono text-[10px] text-slate-400 mt-0.5">
                        {row.claimId} · scope={row.scope} · step={row.stepId}
                      </div>
                      {row.supersededById && (
                        <div className="mono text-[10px] text-sky-400 mt-0.5">
                          supersedes → {row.supersededById} @ {row.supersededAt}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 align-top mono text-[10px] text-slate-300">
                      <div>from: {row.validFrom}</div>
                      <div>to: {row.validTo ?? '∞'}</div>
                    </td>
                    <td className="px-3 py-2 align-top mono text-[10px] text-slate-300">
                      <div>rec: {row.recordedAt}</div>
                      <div>cls: {row.closedAt ?? 'open'}</div>
                    </td>
                    <td className="px-3 py-2 align-top text-center">
                      <span
                        className={`inline-block rounded px-2 py-0.5 mono text-[10px] font-semibold ${
                          row.actuallyValidOnTarget
                            ? 'bg-emerald-950 border border-emerald-700/60 text-emerald-300'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {String(row.actuallyValidOnTarget)}
                      </span>
                    </td>
                    <td className="px-3 py-2 align-top text-center">
                      <span
                        className={`inline-block rounded px-2 py-0.5 mono text-[10px] font-semibold ${
                          divergent
                            ? 'bg-amber-950 border border-amber-600 text-amber-300'
                            : row.agentBelievedOnTarget
                            ? 'bg-sky-950 border border-sky-700/60 text-sky-300'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {String(row.agentBelievedOnTarget)}
                        {divergent ? ' (STALE)' : ''}
                      </span>
                    </td>
                  </tr>
                );
              })}
              {bitemporalRows.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-slate-400">
                    No claims matched this scope filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
