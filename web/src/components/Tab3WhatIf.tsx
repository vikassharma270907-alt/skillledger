import { useState } from 'react';
import { FlaskConical, Lock, ShieldCheck } from 'lucide-react';
import type { WhatIfPayload } from '../types';
import { CytoscapeGraph } from './CytoscapeGraph';

export interface ActiveFlagOption {
  id: string;
  toolId: string;
  name: string;
  liveStatus: string;
}

interface Tab3WhatIfProps {
  flagOptions: ActiveFlagOption[];
  loading: boolean;
  result: WhatIfPayload | null;
  onSimulate: (flagId: string) => void;
}

export function Tab3WhatIf({ flagOptions, loading, result, onSimulate }: Tab3WhatIfProps) {
  const [selectedFlagId, setSelectedFlagId] = useState<string>(flagOptions[0]?.id ?? '');
  const effectiveFlagId = selectedFlagId || flagOptions[0]?.id || '';

  return (
    <div className="space-y-4">
      {/* Control Bar */}
      <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800 bg-slate-900/70 p-4 lg:grid-cols-12">
        <div className="lg:col-span-8 flex flex-col gap-1.5">
          <label htmlFor="whatif-flag-select" className="text-xs font-medium text-slate-300">
            Select Active Flag to Simulate Removal Inside Explicit WASM Transaction (<span className="mono text-sky-400">begin → SET → q05 → rollback</span>)
          </label>
          <div className="flex gap-2">
            <select
              id="whatif-flag-select"
              value={effectiveFlagId}
              onChange={(e) => setSelectedFlagId(e.target.value)}
              className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {flagOptions.map((f) => (
                <option key={f.id} value={f.id}>
                  [{f.toolId}] {f.name} ({f.id}) — {f.liveStatus}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={loading || !effectiveFlagId}
              onClick={() => effectiveFlagId && onSimulate(effectiveFlagId)}
              className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-500 disabled:opacity-50"
            >
              <FlaskConical className="h-4 w-4" />
              <span>Simulate Removal</span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-4 flex flex-col justify-center rounded border border-slate-800 bg-slate-950/80 px-3 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
            <Lock className="h-3.5 w-3.5" />
            <span>Zero-Mutation Rollback Guarantee</span>
          </div>
          <p className="mt-1 text-slate-400">
            Mutates <span className="mono text-amber-300">f.live_status = &apos;removed&apos;</span> inside{' '}
            <span className="mono text-slate-200">db.begin()</span>, runs <span className="mono text-sky-300">q05</span>, then calls{' '}
            <span className="mono text-slate-200">db.rollback()</span> in <span className="mono text-slate-200">finally</span>.
          </p>
        </div>
      </div>

      {/* Store Invariance Proof Banner */}
      {result && (
        <div
          className={`rounded-lg border p-4 ${
            result.invarianceVerified
              ? 'border-emerald-700/50 bg-emerald-950/20'
              : 'border-rose-700/60 bg-rose-950/30'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-emerald-200">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              <span>
                {result.invarianceVerified
                  ? 'Store Invariance Verified: Primary WASM Graph Unmutated After Rollback'
                  : 'Store Digest Mismatch Detected!'}
              </span>
            </div>
            <div className="flex items-center gap-2 mono text-xs">
              <span className="rounded bg-slate-900 px-2 py-0.5 text-amber-300">
                in-tx status: {result.liveStatusDuringTx}
              </span>
              <span className="rounded bg-slate-900 px-2 py-0.5 text-emerald-300">
                post-rollback status: {result.liveStatusAfterRollback}
              </span>
            </div>
          </div>

          <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2 mono text-[11px]">
            <div className="rounded border border-slate-800 bg-slate-950/80 px-3 py-1.5 text-slate-300 truncate">
              <span className="text-slate-500">before_sha256: </span>
              {result.beforeDigest}
            </div>
            <div className="rounded border border-slate-800 bg-slate-950/80 px-3 py-1.5 text-slate-300 truncate">
              <span className="text-slate-500">after_sha256:  </span>
              {result.afterDigest}
            </div>
          </div>
        </div>
      )}

      {/* Split Graph + Impact Table */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-6">
          <CytoscapeGraph
            nodes={result?.nodes ?? []}
            edges={result?.edges ?? []}
            layout="breadthfirst"
            heightClass="h-[440px]"
            legendRoles={['flag', 'alert_red', 'alert_amber']}
            emptyMessage="Pick a flag and click 'Simulate Removal' to trace blast radius."
          />
        </div>

        <div className="xl:col-span-6 rounded-lg border border-slate-800 bg-slate-900/60 overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2.5">
            <span className="text-sm font-semibold text-slate-100">
              Blast Radius Dependency Chains ({result?.affected.length ?? 0} impacted step paths)
            </span>
          </div>
          <div className="max-h-[440px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-950 text-slate-400">
                <tr>
                  <th className="px-3 py-2">Impact Scope</th>
                  <th className="px-3 py-2">Affected Step</th>
                  <th className="px-3 py-2">Direct Flag Consumer</th>
                  <th className="px-3 py-2 text-right">Hops</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {result?.affected.map((row, idx) => (
                  <tr key={`${row.affectedStepId}-${row.directStepId}-${idx}`} className="hover:bg-slate-800/30">
                    <td className="px-3 py-2 align-top">
                      <span
                        className={`inline-block rounded px-1.5 py-0.5 mono text-[10px] font-semibold ${
                          row.impactScope === 'DIRECT_PATCH_REQUIRED'
                            ? 'bg-rose-950 border border-rose-700/60 text-rose-300'
                            : 'bg-amber-950 border border-amber-700/60 text-amber-300'
                        }`}
                      >
                        {row.impactScope}
                      </span>
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="font-medium text-slate-100">{row.affectedStepTitle}</div>
                      <div className="mono text-[10px] text-slate-400">
                        {row.affectedStepId} ({row.affectedSkillId})
                        {row.sourceLine != null ? ` · line ${row.sourceLine}` : ''}
                      </div>
                      {row.documentedSyntax && (
                        <div className="mono text-[10px] text-amber-300 mt-0.5">
                          doc: {row.documentedSyntax}
                        </div>
                      )}
                      {row.replacementFlag && (
                        <div className="mono text-[10px] text-emerald-400">
                          replacement: {row.replacementFlag}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 align-top mono text-[11px] text-slate-300">
                      {row.directStepId}
                    </td>
                    <td className="px-3 py-2 align-top text-right mono text-slate-300">
                      {row.hopDistance}
                    </td>
                  </tr>
                ))}
                {(!result || result.affected.length === 0) && (
                  <tr>
                    <td colSpan={4} className="px-3 py-8 text-center text-slate-400">
                      {result
                        ? 'No active steps require this flag (0 downstream impact).'
                        : 'Run a What-If simulation to inspect direct and transitive step impact.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
