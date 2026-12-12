import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FlaskConical,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type { GraphNodeData, RepairPreviewPayload, WhatIfPayload } from '../types';
import { CytoscapeGraph } from './CytoscapeGraph';
import { CopyButton, PanelSkeleton, StatusDot } from './uiPrimitives';

export interface ActiveFlagOption {
  id: string;
  toolId: string;
  name: string;
  liveStatus: string;
}

interface Tab3WhatIfProps {
  flagOptions: ActiveFlagOption[];
  selectedFlagId?: string;
  onSelectFlagId?: (flagId: string) => void;
  engineMode?: 'wasm' | 'api';
  loading: boolean;
  result: WhatIfPayload | null;
  onSimulate: (flagId: string) => void;
  repairLoading?: boolean;
  repairResult?: RepairPreviewPayload | null;
  onPreviewRepair?: (flagId: string) => void;
}

const WHATIF_LEGEND = ['flag', 'alert_red', 'alert_amber'] as const;

export function Tab3WhatIf({
  flagOptions,
  selectedFlagId: controlledFlagId,
  onSelectFlagId,
  engineMode = 'wasm',
  loading,
  result,
  onSimulate,
  repairLoading = false,
  repairResult = null,
  onPreviewRepair,
}: Tab3WhatIfProps) {
  const [internalFlagId, setInternalFlagId] = useState<string>(flagOptions[0]?.id ?? '');
  const selectedFlagId = controlledFlagId || internalFlagId;
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [openPatches, setOpenPatches] = useState<Set<string>>(() => new Set());
  const autoRanRef = useRef(false);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const selectSourceRef = useRef<'graph' | 'table' | null>(null);

  const preferredInitialFlag = useMemo(() => {
    return (
      flagOptions.find((f) => f.id === 'docker--compose-v1') ??
      flagOptions.find((f) => f.id === 'relate-query--mode') ??
      flagOptions[0]
    );
  }, [flagOptions]);

  const resolvedFlag =
    flagOptions.find((f) => f.id === selectedFlagId) ?? preferredInitialFlag;
  const effectiveFlagId = resolvedFlag?.id ?? '';

  useEffect(() => {
    if (result) {
      autoRanRef.current = true;
      return;
    }
    if (!autoRanRef.current && !loading && preferredInitialFlag) {
      autoRanRef.current = true;
      setInternalFlagId(preferredInitialFlag.id);
      onSelectFlagId?.(preferredInitialFlag.id);
      onSimulate(preferredInitialFlag.id);
    }
  }, [loading, onSelectFlagId, onSimulate, preferredInitialFlag, result]);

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

  const togglePatch = (key: string) => {
    setOpenPatches((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const quickFlags = useMemo(() => {
    const preferred = ['docker--compose-v1', 'relate-query--mode', 'docker--cap-drop', 'relate-query--database'];
    const hits = preferred
      .map((id) => flagOptions.find((f) => f.id === id))
      .filter((f): f is ActiveFlagOption => Boolean(f));
    return hits.length > 0 ? hits : flagOptions.slice(0, 3);
  }, [flagOptions]);

  const directCount = useMemo(
    () => result?.affected.filter((a) => a.impactScope === 'DIRECT_PATCH_REQUIRED').length ?? 0,
    [result]
  );
  const transitiveCount = (result?.affected.length ?? 0) - directCount;

  const handleGraphSelect = (node: GraphNodeData | null) => {
    selectSourceRef.current = 'graph';
    setFocusedNodeId(node?.id ?? null);
  };

  return (
    <div className="space-y-4">
      <h2 className="sr-only">What-If Flag Removal Simulator</h2>

      {/* Control Bar */}
      <div className="grid grid-cols-1 gap-4 rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-4 lg:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-1.5 lg:col-span-8">
          <label htmlFor="whatif-flag-select" className="text-xs font-medium text-[var(--text-2)]">
            Select flag to simulate removal inside an explicit{' '}
            {engineMode === 'api' ? 'FastAPI' : 'WASM'} transaction (
            <code className="mono text-[var(--accent)]">begin → SET → q05 → rollback</code>)
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <select
              id="whatif-flag-select"
              value={effectiveFlagId}
              onChange={(e) => {
                setInternalFlagId(e.target.value);
                onSelectFlagId?.(e.target.value);
              }}
              className="min-w-0 w-full truncate rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-3 py-2 text-sm text-[var(--text-1)] sm:flex-1"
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
              onClick={() => {
                setFocusedNodeId(null);
                if (effectiveFlagId) onSimulate(effectiveFlagId);
              }}
              className="inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-input)] bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--accent-hover)] active:scale-[0.98] disabled:opacity-50"
            >
              <FlaskConical className="h-4 w-4" aria-hidden="true" />
              <span>{loading ? 'Simulating…' : 'Simulate Removal'}</span>
            </button>
            {onPreviewRepair && (
              <button
                type="button"
                disabled={repairLoading || !effectiveFlagId}
                onClick={() => {
                  if (effectiveFlagId) onPreviewRepair(effectiveFlagId);
                }}
                className="inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--accent-border)] bg-[var(--accent-tint)] px-3.5 py-2 text-xs font-semibold text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/20 active:scale-[0.98] disabled:opacity-50"
              >
                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{repairLoading ? 'Verifying…' : 'Preview Rolled-Back Repair'}</span>
              </button>
            )}
          </div>
          {quickFlags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] text-[var(--text-3)]">Interactive flag chips:</span>
              {flagOptions.slice(0, 8).map((qf) => {
                const isSelected = effectiveFlagId === qf.id;
                const isDeprecated = qf.liveStatus !== 'active';
                return (
                  <button
                    key={qf.id}
                    type="button"
                    disabled={loading}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setInternalFlagId(qf.id);
                      onSelectFlagId?.(qf.id);
                      setFocusedNodeId(null);
                      onSimulate(qf.id);
                    }}
                    className={`noir-press inline-flex min-h-6 items-center gap-1 rounded-full border px-2.5 py-0.5 mono text-[11px] transition-colors disabled:opacity-50 ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--accent)] font-semibold text-[var(--on-accent)]'
                        : isDeprecated
                        ? 'border-[var(--danger)]/40 bg-[var(--danger-tint)] text-[var(--danger)] hover:border-[var(--danger)]'
                        : 'border-[var(--line)] bg-[var(--surface-0)] text-[var(--text-2)] hover:border-[var(--accent-border)] hover:text-[var(--text-1)]'
                    }`}
                  >
                    <span>{isDeprecated ? '⊘' : '✓'}</span>
                    <span>{qf.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-col justify-center rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] px-3.5 py-2.5 text-xs lg:col-span-4">
          <div className="flex items-center gap-1.5 font-medium text-[var(--success)]">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Zero-mutation rollback guarantee</span>
          </div>
          <p className="mt-1 leading-relaxed text-[var(--text-2)]">
            Mutates <code className="mono text-[var(--warning)]">f.live_status = &apos;removed&apos;</code>{' '}
            inside <code className="mono text-[var(--text-1)]">db.begin()</code>, queries{' '}
            <code className="mono text-[var(--accent)]">q05</code>, and invokes{' '}
            <code className="mono text-[var(--text-1)]">db.rollback()</code> in{' '}
            <code className="mono text-[var(--text-1)]">finally</code>.
          </p>
        </div>
      </div>

      {/* Store Invariance Proof Banner */}
      {loading && !result ? (
        <PanelSkeleton rows={2} heightClass="h-28" />
      ) : result ? (
        <section
          aria-label="Transaction rollback invariance proof"
          className={`rounded-[var(--radius-card)] border p-4 ${
            result.invarianceVerified
              ? 'border-[var(--success)]/40 bg-[var(--success-tint)]'
              : 'border-[var(--danger)]/50 bg-[var(--danger-tint)]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role={result.invarianceVerified ? 'status' : 'alert'}
              aria-live="polite"
              className="flex items-center gap-2 text-sm font-semibold text-[var(--text-1)]"
            >
              {result.invarianceVerified ? (
                <ShieldCheck className="h-4 w-4 text-[var(--success)]" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-4 w-4 text-[var(--danger)]" aria-hidden="true" />
              )}
              <span>
                {result.invarianceVerified
                  ? `Store invariance verified for ${result.flagName}: graph unmutated after rollback`
                  : 'Store digest mismatch detected!'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-4 mono text-xs">
              <StatusDot
                tone="warning"
                label={`in-tx: ${result.liveStatusDuringTx}`}
                monoLabel
              />
              <StatusDot
                tone="success"
                label={`post-rollback: ${result.liveStatusAfterRollback}`}
                monoLabel
              />
              <span className="text-[var(--text-2)] tabular">
                {directCount} direct · {transitiveCount} transitive
              </span>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2 mono text-[11px]">
            <div className="flex items-center justify-between gap-2 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] px-3 py-1.5">
              <div className="min-w-0 truncate text-[var(--text-2)]">
                <span className="text-[var(--text-3)]">before_sha256: </span>
                <span className="text-[var(--text-1)]">{result.beforeDigest}</span>
              </div>
              <CopyButton text={result.beforeDigest} label="Copy" />
            </div>
            <div className="flex items-center justify-between gap-2 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] px-3 py-1.5">
              <div className="min-w-0 truncate text-[var(--text-2)]">
                <span className="text-[var(--text-3)]">after_sha256: </span>
                <span className="text-[var(--text-1)]">{result.afterDigest}</span>
              </div>
              <CopyButton text={result.afterDigest} label="Copy" />
            </div>
          </div>

          {/* 4-Step Transaction Lifecycle Proof Strip */}
          <ol
            aria-label="Transaction rollback lifecycle"
            className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 mono text-[11px]"
          >
            <li className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)]/80 px-2.5 py-1.5">
              <div className="font-semibold text-[var(--text-1)]">1. SHA-256 Before</div>
              <div className="truncate text-[var(--text-3)]">{result.beforeDigest.slice(0, 14)}…</div>
            </li>
            <li className="rounded-[var(--radius-input)] border border-[var(--warning)]/35 bg-[var(--surface-0)]/80 px-2.5 py-1.5">
              <div className="font-semibold text-[var(--warning)]">2. db.begin() + SET</div>
              <div className="truncate text-[var(--text-2)]">
                f.live_status = &apos;{result.liveStatusDuringTx}&apos;
              </div>
            </li>
            <li className="rounded-[var(--radius-input)] border border-[var(--accent-border)] bg-[var(--surface-0)]/80 px-2.5 py-1.5">
              <div className="font-semibold text-[var(--accent)]">3. q05 Blast Radius</div>
              <div className="truncate text-[var(--text-2)] tabular">
                {result.affected.length} impacted ({directCount} direct)
              </div>
            </li>
            <li
              className={`rounded-[var(--radius-input)] border bg-[var(--surface-0)]/80 px-2.5 py-1.5 ${
                result.invarianceVerified ? 'border-[var(--success)]/45' : 'border-[var(--danger)]/50'
              }`}
            >
              <div
                className={`font-semibold ${
                  result.invarianceVerified ? 'text-[var(--success)]' : 'text-[var(--danger)]'
                }`}
              >
                4. db.rollback() + SHA-256 Match
              </div>
              <div className="truncate text-[var(--text-2)]">
                {result.invarianceVerified ? 'exact digest match' : 'digest mismatch'}
              </div>
            </li>
          </ol>
        </section>
      ) : null}

      {/* Rolled-Back Repair Verification Proof */}
      {repairResult && (
        <section
          aria-label="Rolled-back bounded repair verification"
          className={`rounded-[var(--radius-card)] border p-4 space-y-3 ${
            repairResult.sourceSha256Unchanged
              ? 'border-[var(--accent-border)] bg-[var(--surface-1)]'
              : 'border-[var(--danger)]/50 bg-[var(--danger-tint)]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-1)]">
              <Wrench className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <span>
                Rolled-Back Repair Verification ({repairResult.flagName})
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 mono text-xs">
              <span className="rounded border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1 text-[var(--text-1)] tabular">
                Drift Count: <span className="text-[var(--warning)]">{repairResult.beforeDriftCount}</span> →{' '}
                <span className="text-[var(--success)] font-semibold">{repairResult.afterRepairDriftCount}</span>
              </span>
              <StatusDot
                tone={repairResult.sourceSha256Unchanged ? 'success' : 'danger'}
                label={
                  repairResult.sourceSha256Unchanged
                    ? 'SHA-256 unchanged'
                    : 'SHA-256 mismatch'
                }
                monoLabel
              />
              <span className="text-[var(--text-3)] tabular">{repairResult.elapsedMs} ms</span>
            </div>
          </div>
          {repairResult.repairedPatches.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {repairResult.repairedPatches.map((p, idx) => (
                <div
                  key={`${p.stepId}-${idx}`}
                  className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2.5 mono text-[11px]"
                >
                  <div className="flex items-center justify-between text-[var(--text-2)]">
                    <span>
                      {p.stepId} ({p.skillId})
                    </span>
                    <span className="text-[var(--accent)]">{p.action}</span>
                  </div>
                  <div className="mt-1 text-[var(--danger)]">- {p.before}</div>
                  <div className="text-[var(--success)]">+ {p.after}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[var(--text-2)]">
              Flag contract is already clean ({repairResult.repairedStepsCount} patches needed; baseline drift count {repairResult.beforeDriftCount} → {repairResult.afterRepairDriftCount}).
            </p>
          )}
        </section>
      )}

      {/* Split Graph + Impact Table */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-6">
          <CytoscapeGraph
            title="Flag Removal Blast Radius Graph"
            nodes={result?.nodes ?? []}
            edges={result?.edges ?? []}
            layout="breadthfirst"
            heightClass="h-[380px] lg:h-[460px]"
            legendRoles={[...WHATIF_LEGEND]}
            focusedNodeId={focusedNodeId}
            onSelectNode={handleGraphSelect}
            emptyMessage="Pick a flag and click 'Simulate Removal' to trace its direct and transitive blast radius."
          />
        </div>

        <section
          aria-labelledby="heading-blast-radius"
          className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] lg:col-span-6"
        >
          <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
            <h3 id="heading-blast-radius" className="text-sm font-medium text-[var(--text-1)]">
              Blast radius dependency chains
            </h3>
            <span className="mono text-xs text-[var(--text-3)] tabular">
              {result?.affected.length ?? 0} impacted paths
            </span>
          </div>

          <div className="max-h-[504px] overflow-x-auto overflow-y-auto scroll-pt-10 scroll-stable">
            <table className="w-full text-left text-xs">
              <caption className="sr-only">
                Direct and transitive steps affected by simulated flag removal
              </caption>
              <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-2)]">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Impact scope
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Affected step
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Direct consumer
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Hops
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {result?.affected.map((row, idx) => {
                  const selected = focusedNodeId === row.affectedStepId;
                  const isDirect = row.impactScope === 'DIRECT_PATCH_REQUIRED';
                  const patchKey = `${result.flagId}:${row.affectedStepId}:${row.directStepId}:${idx}`;
                  const canPreviewPatch = Boolean(
                    isDirect && row.documentedSyntax && row.replacementFlag
                  );
                  const patchOpen = openPatches.has(patchKey);
                  return (
                    <tr
                      key={patchKey}
                      ref={(el) => {
                        if (el && !rowRefs.current.has(row.affectedStepId)) {
                          rowRefs.current.set(row.affectedStepId, el);
                        }
                      }}
                      className={`transition-colors duration-[80ms] ${
                        selected ? 'bg-[var(--accent-tint)]' : 'hover:bg-[var(--surface-2)]/60'
                      }`}
                    >
                      <td className="px-3 py-2.5 align-top">
                        <StatusDot
                          tone={isDirect ? 'danger' : 'warning'}
                          label={isDirect ? 'Direct patch' : 'Transitive'}
                        />
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            selectSourceRef.current = 'table';
                            setFocusedNodeId((prev) =>
                              prev === row.affectedStepId ? null : row.affectedStepId
                            );
                          }}
                          className="text-left font-medium text-[var(--text-1)] hover:text-[var(--accent)]"
                        >
                          {row.affectedStepTitle}
                        </button>
                        <div className="mono text-[11px] text-[var(--text-3)]">
                          {row.affectedStepId} ({row.affectedSkillId})
                          {row.sourceLine != null ? ` · line ${row.sourceLine}` : ''}
                        </div>
                        {row.documentedSyntax && (
                          <div className="mt-0.5 mono text-[11px] text-[var(--warning)]">
                            doc: {row.documentedSyntax}
                          </div>
                        )}
                        {row.replacementFlag && (
                          <div className="mono text-[11px] text-[var(--success)]">
                            replacement: {row.replacementFlag}
                          </div>
                        )}
                        {canPreviewPatch && (
                          <div className="mt-1.5">
                            <button
                              type="button"
                              aria-expanded={patchOpen}
                              onClick={() => togglePatch(patchKey)}
                              className="inline-flex min-h-6 items-center gap-1 rounded-[4px] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-2)] hover:border-[var(--accent-border)] hover:text-[var(--text-1)]"
                            >
                              {patchOpen ? (
                                <ChevronDown className="h-3 w-3" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>Preview Patch</span>
                            </button>
                            {patchOpen && (
                              <div className="mt-1.5 overflow-x-auto rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2 mono text-[11px]">
                                <div className="mb-1 text-[10px] text-[var(--text-3)]">
                                  {row.affectedSkillId}
                                  {row.sourceLine != null ? ` · line ${row.sourceLine}` : ''}
                                </div>
                                <div className="rounded-sm bg-[var(--danger-tint)] px-1.5 py-0.5 text-[var(--danger)]">
                                  - {row.documentedSyntax}
                                </div>
                                <div className="mt-0.5 rounded-sm bg-[var(--success-tint)] px-1.5 py-0.5 text-[var(--success)]">
                                  + {row.replacementFlag}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 align-top mono text-[11px] text-[var(--text-2)]">
                        {row.directStepId}
                      </td>
                      <td className="px-3 py-2.5 align-top text-right mono text-[var(--text-1)] tabular">
                        {row.hopDistance}
                      </td>
                    </tr>
                  );
                })}
                {(!result || result.affected.length === 0) && (
                  <tr>
                    <td colSpan={4} className="px-3 py-10 text-center text-[var(--text-3)]">
                      {result ? (
                        'No active steps require this flag (0 downstream impact).'
                      ) : (
                        <div className="flex flex-col items-center gap-2">
                          <span>
                            Run a What-If simulation to inspect direct and transitive step impact.
                          </span>
                          {effectiveFlagId && (
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => onSimulate(effectiveFlagId)}
                              className="min-h-6 rounded-[var(--radius-input)] px-2 py-1 text-xs font-medium text-[var(--accent)] hover:underline disabled:opacity-50"
                            >
                              Simulate {effectiveFlagId} now
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
