import { AlertTriangle, FileWarning, RefreshCw, ShieldAlert } from 'lucide-react';
import type { DriftAuditPayload } from '../types';
import { CytoscapeGraph } from './CytoscapeGraph';

interface Tab2DriftAuditProps {
  loading: boolean;
  data: DriftAuditPayload | null;
  onRefresh: () => void;
}

export function Tab2DriftAudit({ loading, data, onRefresh }: Tab2DriftAuditProps) {
  const flagDrifts = data?.flagDrift.filter((f) => f.kind === 'FLAG_DRIFT') ?? [];
  const undocRequired = data?.flagDrift.filter((f) => f.kind === 'UNDOCUMENTED_REQUIRED_FLAG') ?? [];
  const contradictions = data?.contradictions ?? [];
  const coverageGaps = data?.coverageAndConflicts.filter((c) => c.kind === 'COVERAGE_GAP') ?? [];
  const conflicts = data?.coverageAndConflicts.filter((c) => c.kind === 'CONFLICTS_WITH') ?? [];

  return (
    <div className="space-y-4">
      {/* Header + KPI Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/70 p-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">
            Live Cypher Drift, Trace Contradiction & Conflict Auditor (<span className="mono text-sky-400">q02 + q03 + q04</span>)
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Executes deterministic structural audits directly against the in-browser Relate WASM store.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Run q02–q04 Audit</span>
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-lg border border-amber-700/40 bg-amber-950/20 p-3">
          <div className="text-xs text-amber-300">Flag Drift</div>
          <div className="mt-1 mono text-2xl font-bold text-amber-200">{flagDrifts.length}</div>
        </div>
        <div className="rounded-lg border border-purple-700/40 bg-purple-950/20 p-3">
          <div className="text-xs text-purple-300">Undocumented Required</div>
          <div className="mt-1 mono text-2xl font-bold text-purple-200">{undocRequired.length}</div>
        </div>
        <div className="rounded-lg border border-rose-700/40 bg-rose-950/20 p-3">
          <div className="text-xs text-rose-300">PASS→FAIL Contradictions</div>
          <div className="mt-1 mono text-2xl font-bold text-rose-200">{contradictions.length}</div>
        </div>
        <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3">
          <div className="text-xs text-slate-300">Coverage Gaps</div>
          <div className="mt-1 mono text-2xl font-bold text-slate-100">{coverageGaps.length}</div>
        </div>
        <div className="rounded-lg border border-rose-700/40 bg-slate-900/60 p-3">
          <div className="text-xs text-rose-300">Cross-Skill Conflicts</div>
          <div className="mt-1 mono text-2xl font-bold text-rose-200">{conflicts.length}</div>
        </div>
      </div>

      {/* Cytoscape Fault Graph */}
      <CytoscapeGraph
        nodes={data?.nodes ?? []}
        edges={data?.edges ?? []}
        layout="cose"
        heightClass="h-[380px]"
        legendRoles={['alert_amber', 'alert_purple', 'alert_red', 'step', 'flag', 'trace']}
        emptyMessage="Click 'Run q02–q04 Audit' to render drift and contradiction subgraphs."
      />

      {/* Detailed Inspectable Tables */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Flag Drift + Undocumented Required Flags */}
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 overflow-hidden">
          <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-amber-200">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
            <span>q02 — Flag Drift & Undocumented Required Flags</span>
          </div>
          <div className="max-h-80 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-950 text-slate-400">
                <tr>
                  <th className="px-3 py-2">Finding</th>
                  <th className="px-3 py-2">Step / Source Line</th>
                  <th className="px-3 py-2">Flag Contract</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {data?.flagDrift.map((row, idx) => (
                  <tr key={`${row.stepId}-${row.flagId}-${idx}`} className="hover:bg-slate-800/30">
                    <td className="px-3 py-2 align-top">
                      <span
                        className={`inline-block rounded px-1.5 py-0.5 mono text-[10px] font-semibold ${
                          row.kind === 'FLAG_DRIFT'
                            ? 'bg-amber-950 border border-amber-700/50 text-amber-300'
                            : 'bg-purple-950 border border-purple-700/50 text-purple-300'
                        }`}
                      >
                        {row.kind}
                      </span>
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="font-medium text-slate-100">{row.stepTitle}</div>
                      <div className="mono text-[10px] text-slate-400">
                        {row.stepId} ({row.skillId})
                        {row.lineNo != null ? ` · line ${row.lineNo}` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2 align-top mono text-[11px]">
                      <div className="text-slate-200">{row.flagName}</div>
                      <div className="text-slate-400">
                        status: <span className="text-amber-300">{row.liveStatus}</span>
                        {row.documentedSyntax ? ` · doc: "${row.documentedSyntax}"` : ''}
                      </div>
                      {row.replacementFlag && (
                        <div className="text-emerald-400">replace → {row.replacementFlag}</div>
                      )}
                      {row.reason && (
                        <div className="mt-0.5 text-slate-400 font-sans text-[11px]">{row.reason}</div>
                      )}
                    </td>
                  </tr>
                ))}
                {(!data || data.flagDrift.length === 0) && (
                  <tr>
                    <td colSpan={3} className="px-3 py-6 text-center text-slate-400">
                      No flag drift findings.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Trace Contradictions */}
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 overflow-hidden">
          <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-rose-200">
            <ShieldAlert className="h-4 w-4 text-rose-400" />
            <span>q03 — PASS→FAIL Contradictions & Impact Chains</span>
          </div>
          <div className="max-h-80 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-950 text-slate-400">
                <tr>
                  <th className="px-3 py-2">Step</th>
                  <th className="px-3 py-2">Trace Evidence</th>
                  <th className="px-3 py-2">Downstream Impact</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {contradictions.map((row) => (
                  <tr key={`${row.stepId}-${row.traceId}`} className="hover:bg-slate-800/30">
                    <td className="px-3 py-2 align-top">
                      <div className="font-medium text-slate-100">{row.stepTitle}</div>
                      <div className="mono text-[10px] text-slate-400">{row.stepId}</div>
                      <div className="mt-1 mono text-[10px]">
                        <span className="text-emerald-400">{row.expectStatus}</span> →{' '}
                        <span className="text-rose-400 font-semibold">{row.observedStatus}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="mono text-[10px] text-rose-300">
                        {row.traceId} · exit {row.exitCode ?? '?'} ({row.errorCode ?? 'ERR'})
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-300">{row.notes}</div>
                    </td>
                    <td className="px-3 py-2 align-top">
                      {row.downstreamSteps.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {row.downstreamSteps.map((ds) => (
                            <span
                              key={ds.id}
                              className="rounded bg-rose-950/60 border border-rose-800/50 px-1.5 py-0.5 mono text-[10px] text-rose-200"
                            >
                              {ds.id}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-500">Leaf step</span>
                      )}
                    </td>
                  </tr>
                ))}
                {contradictions.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-3 py-6 text-center text-slate-400">
                      No trace contradictions found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Coverage Gaps & Cross-Skill Conflicts */}
      <div className="rounded-lg border border-slate-800 bg-slate-900/60 overflow-hidden">
        <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-100">
          <FileWarning className="h-4 w-4 text-purple-400" />
          <span>q04 — Missing Examples/Traces & Cross-Skill CONFLICTS_WITH Edges</span>
        </div>
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-950 text-slate-400">
              <tr>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2">Step</th>
                <th className="px-3 py-2">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {data?.coverageAndConflicts.map((row, idx) => (
                <tr key={`${row.kind}-${row.stepId}-${idx}`} className="hover:bg-slate-800/30">
                  <td className="px-3 py-2 align-top">
                    <span
                      className={`inline-block rounded px-1.5 py-0.5 mono text-[10px] font-semibold ${
                        row.kind === 'CONFLICTS_WITH'
                          ? 'bg-rose-950 border border-rose-700/60 text-rose-300'
                          : 'bg-slate-800 border border-slate-600 text-slate-200'
                      }`}
                    >
                      {row.kind}
                    </span>
                  </td>
                  <td className="px-3 py-2 align-top">
                    <div className="font-medium text-slate-100">{row.stepTitle}</div>
                    <div className="mono text-[10px] text-slate-400">
                      {row.stepId} ({row.skillId})
                    </div>
                  </td>
                  <td className="px-3 py-2 align-top text-slate-300">
                    {row.kind === 'CONFLICTS_WITH' ? (
                      <span>
                        Conflicts with <span className="mono text-rose-300">{row.otherStepId}</span> ({row.severity}):{' '}
                        {row.conflictReason}
                      </span>
                    ) : (
                      <span>{row.gapReason}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
