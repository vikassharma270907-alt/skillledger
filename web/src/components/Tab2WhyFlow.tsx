import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  RefreshCw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { compileRecallPacket } from '../packetCompiler';
import type { PromptPacketFormat, SkillXRayPayload, TaskSubgraphPayload } from '../types';
import type { WorkspaceTabKey } from './CommandPalette';
import { PhenoAttributionGraph } from './PhenoAttributionGraph';
import { CopyButton, PanelSkeleton, StatusDot } from './uiPrimitives';

interface Tab2WhyFlowProps {
  taskQuery: string;
  loading: boolean;
  result: TaskSubgraphPayload | null;
  xray: SkillXRayPayload | null;
  xrayLoading: boolean;
  onRefreshXray: () => void;
  onNavigateTab: (tab: WorkspaceTabKey) => void;
}

const PACKET_FORMATS: Array<{ id: Exclude<PromptPacketFormat, 'steps'>; label: string; desc: string }> = [
  { id: 'toon', label: 'TOON Compact', desc: 'Token-Oriented Object Notation' },
  { id: 'markdown', label: 'Markdown Plan', desc: 'Structured ordered steps' },
  { id: 'wikilinks', label: 'Obsidian Wikilinks', desc: '[[step-id]] graph notation' },
  { id: 'json', label: 'JSON Packet', desc: 'Structured JSON subgraph' },
];

export function Tab2WhyFlow({
  taskQuery,
  loading,
  result,
  xray,
  xrayLoading,
  onRefreshXray,
  onNavigateTab,
}: Tab2WhyFlowProps) {
  const [focusedStepId, setFocusedStepId] = useState<string | null>(null);
  const [packetFormat, setPacketFormat] = useState<Exclude<PromptPacketFormat, 'steps'>>('toon');
  const [openPatches, setOpenPatches] = useState<Set<string>>(() => new Set());

  const rankedSteps = useMemo(() => {
    if (!result) return [];
    return [...result.steps].sort((a, b) => {
      if (a.isSeed !== b.isSeed) return a.isSeed ? -1 : 1;
      return b.score - a.score || a.topoOrder - b.topoOrder;
    });
  }, [result]);

  const maxScore = useMemo(() => {
    if (rankedSteps.length === 0) return 1;
    return Math.max(0.01, ...rankedSteps.map((s) => (s.isSeed ? s.score : 0.01)));
  }, [rankedSteps]);

  const compiledPacket = useMemo(() => {
    if (!result || result.steps.length === 0) return null;
    return compileRecallPacket(result.steps, packetFormat, taskQuery || 'Task Subgraph');
  }, [packetFormat, result, taskQuery]);

  const togglePatch = (key: string) => {
    setOpenPatches((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const focusedStep = useMemo(
    () => result?.steps.find((s) => s.stepId === focusedStepId) ?? null,
    [focusedStepId, result]
  );

  return (
    <div className="space-y-5">
      <h2 className="sr-only">Causal Attribution Flow, Prompt Packet &amp; Skill X-Ray</h2>

      {/* 1. PhenoTrace-style 4-Column SVG Attribution Flow */}
      {loading && !result ? (
        <PanelSkeleton rows={6} heightClass="h-80" />
      ) : result && result.steps.length > 0 ? (
        <PhenoAttributionGraph
          taskQuery={taskQuery || 'Recalled Subgraph'}
          result={result}
          focusedStepId={focusedStepId}
          onSelectStep={setFocusedStepId}
        />
      ) : (
        <div className="noir-card rounded-[var(--radius-card)] p-8 text-center text-sm text-[var(--text-3)]">
          Recall a coding task in step <strong>1 · Task Recall</strong> to trace its RRF + dependency attribution paths.
        </div>
      )}

      {/* 2. Split: PhenoTrace Ranked Lanes + Prompt Packet Compiler */}
      {result && result.steps.length > 0 && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* PhenoTrace-style Ranked Contribution Rows */}
          <section
            aria-label="Ranked step attribution lanes"
            className="noir-card flex flex-col overflow-hidden rounded-[var(--radius-card)] lg:col-span-6"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
              <div>
                <h3 className="text-sm font-medium text-[var(--text-1)]">
                  Ranked Step Contributions
                </h3>
                <p className="text-[11px] text-[var(--text-3)]">
                  Click any row to isolate its lane in the attribution graph above
                </p>
              </div>
              <span className="mono text-xs text-[var(--text-3)] tabular">
                {rankedSteps.length} steps
              </span>
            </div>

            <div className="max-h-[420px] divide-y divide-[var(--line)] overflow-y-auto scroll-stable">
              {rankedSteps.map((step, idx) => {
                const isSelected = focusedStepId === step.stepId;
                const barPct = step.isSeed
                  ? Math.max(12, Math.min(100, (step.score / maxScore) * 100))
                  : 10;
                return (
                  <button
                    key={step.stepId}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() =>
                      setFocusedStepId((prev) => (prev === step.stepId ? null : step.stepId))
                    }
                    className={`noir-nudge grid w-full grid-cols-[44px_1fr_76px] items-center gap-3 px-4 py-3 text-left transition-colors ${
                      isSelected
                        ? 'bg-[var(--accent-tint)] border-l-2 border-l-[var(--accent)]'
                        : 'hover:bg-[var(--surface-2)]/60'
                    }`}
                  >
                    <div className="mono text-sm font-bold text-[var(--text-1)] tabular">
                      #{idx + 1}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-semibold text-[var(--text-1)]">
                          {step.title}
                        </span>
                        <span className="shrink-0 rounded border border-[var(--line)] bg-[var(--surface-0)] px-1.5 py-0.5 mono text-[10px] text-[var(--text-3)]">
                          topo {step.topoOrder}
                        </span>
                      </div>
                      <div className="my-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
                        <div
                          className={`h-full rounded-full transition-[width] duration-300 ${
                            step.isSeed ? 'bg-[var(--accent)]' : 'bg-[var(--text-3)]'
                          }`}
                          style={{ width: `${barPct}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mono text-[10.5px] text-[var(--text-3)]">
                        <span>{step.skillId}</span>
                        <span>·</span>
                        <span>{step.isSeed ? 'RRF seed' : 'Prerequisite closure'}</span>
                        {step.vecRank != null && <span>· vec #{step.vecRank}</span>}
                        {step.ftRank != null && <span>· ft #{step.ftRank}</span>}
                      </div>
                    </div>
                    <div className="text-right mono">
                      <div className="text-xs font-semibold text-[var(--text-1)] tabular">
                        {step.isSeed ? step.score.toFixed(4) : 'prereq'}
                      </div>
                      <div className="text-[11px] text-[var(--text-3)] tabular">
                        {step.tokenCost} tok
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {focusedStep && (
              <div className="border-t border-[var(--line)] bg-[var(--surface-0)]/80 px-4 py-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="mono font-semibold text-[var(--text-1)]">
                    {focusedStep.stepId}
                  </span>
                  <span className="mono text-[11px] text-[var(--success)]">
                    expect {focusedStep.expectStatus}
                  </span>
                </div>
                <p className="mt-1 text-[var(--text-2)]">{focusedStep.doneCriteria}</p>
              </div>
            )}
          </section>

          {/* Compiled Prompt Packet Studio */}
          <section
            aria-label="Compiled prompt packet studio"
            className="noir-card flex flex-col overflow-hidden rounded-[var(--radius-card)] lg:col-span-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <FileCode2 className="h-4 w-4 text-[var(--text-2)]" aria-hidden="true" />
                <h3 className="text-sm font-medium text-[var(--text-1)]">
                  Compiled Prompt Packet
                </h3>
              </div>

              <div className="flex items-center gap-2">
                {compiledPacket && (
                  <span className="mono text-[11px] text-[var(--success)] tabular">
                    {compiledPacket.tokens} tok vs {result.allCorpusFlatTokens.toLocaleString()} flat
                  </span>
                )}
                {compiledPacket && <CopyButton text={compiledPacket.text} label="Copy Packet" />}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--line)] bg-[var(--surface-0)]/60 px-4 py-2">
              {PACKET_FORMATS.map((fmt) => {
                const active = packetFormat === fmt.id;
                return (
                  <button
                    key={fmt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPacketFormat(fmt.id)}
                    className={`noir-press rounded-[var(--radius-input)] border px-2.5 py-1 text-xs transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent)] font-semibold text-[var(--on-accent)]'
                        : 'border-[var(--line)] bg-[var(--surface-1)] text-[var(--text-2)] hover:text-[var(--text-1)]'
                    }`}
                  >
                    {fmt.label}
                  </button>
                );
              })}
              <span className="ml-auto text-[11px] text-[var(--text-3)]">
                {PACKET_FORMATS.find((f) => f.id === packetFormat)?.desc}
              </span>
            </div>

            <pre
              tabIndex={0}
              aria-label="Compiled prompt packet output"
              className="max-h-[360px] flex-1 overflow-auto bg-[var(--surface-0)] p-4 mono text-[11.5px] leading-relaxed text-[var(--text-2)] scroll-stable"
            >
              {compiledPacket?.text ?? ''}
            </pre>
          </section>
        </div>
      )}

      {/* 3. Skill X-Ray Health Matrix & Remediation Patches */}
      <section
        aria-labelledby="heading-skill-xray"
        className="noir-card overflow-hidden rounded-[var(--radius-card)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-3">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[var(--text-2)]" aria-hidden="true" />
            <div>
              <h3 id="heading-skill-xray" className="text-sm font-semibold text-[var(--text-1)]">
                Skill X-Ray Health &amp; Auto-Remediation Patches
              </h3>
              <p className="text-[11px] text-[var(--text-3)]">
                Graph-wide health score across trace pass rates, flag contract drift, contradictions &amp; coverage gaps
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigateTab('audit')}
              className="noir-press inline-flex min-h-8 items-center gap-1 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-1)] px-2.5 py-1 text-xs text-[var(--text-2)] hover:text-[var(--text-1)]"
            >
              <span>Open Fault Graph</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={xrayLoading}
              onClick={onRefreshXray}
              className="noir-press inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-[var(--on-accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${xrayLoading ? 'animate-spin motion-reduce:animate-none' : ''}`}
                aria-hidden="true"
              />
              <span>{xrayLoading ? 'Scanning…' : 'Refresh X-Ray'}</span>
            </button>
          </div>
        </div>

        {xrayLoading && !xray ? (
          <div className="p-4">
            <PanelSkeleton rows={4} heightClass="h-48" />
          </div>
        ) : xray ? (
          <div className="grid grid-cols-1 divide-y divide-[var(--line)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            {/* Left: Skill Health Table */}
            <div className="lg:col-span-7 p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <StatusDot tone="danger" label={`${xray.summary.criticalSkills} critical`} monoLabel />
                <StatusDot tone="warning" label={`${xray.summary.attentionSkills} attention`} monoLabel />
                <StatusDot tone="success" label={`${xray.summary.healthySkills} healthy`} monoLabel />
                <span className="ml-auto mono text-[11px] text-[var(--text-3)] tabular">
                  avg health {xray.summary.avgHealthScore}/100 · {xray.elapsedMs}ms
                </span>
              </div>

              <div className="space-y-2 max-h-80 overflow-y-auto pr-1 scroll-stable">
                {xray.skills.map((sk) => {
                  const tierTone =
                    sk.riskTier === 'critical'
                      ? 'text-[var(--danger)]'
                      : sk.riskTier === 'attention'
                      ? 'text-[var(--warning)]'
                      : 'text-[var(--success)]';
                  const barBg =
                    sk.riskTier === 'critical'
                      ? 'bg-[var(--danger)]'
                      : sk.riskTier === 'attention'
                      ? 'bg-[var(--warning)]'
                      : 'bg-[var(--success)]';
                  return (
                    <div
                      key={sk.skillId}
                      className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[var(--text-1)]">
                            {sk.name}{' '}
                            <span className="mono font-normal text-[var(--text-3)]">({sk.skillId})</span>
                          </div>
                          <div className="mono text-[10.5px] text-[var(--text-3)]">
                            {sk.stepCount} steps · {sk.flatTokens.toLocaleString()} flat tok · pass{' '}
                            {sk.tracePassRatePct}%
                          </div>
                        </div>
                        <div className={`mono text-sm font-bold tabular ${tierTone}`}>
                          {sk.healthScore}
                        </div>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
                        <div
                          className={`h-full rounded-full ${barBg}`}
                          style={{ width: `${Math.max(4, sk.healthScore)}%` }}
                        />
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2 mono text-[10px] text-[var(--text-3)]">
                        {sk.contradictionCount > 0 && (
                          <span className="text-[var(--danger)]">
                            {sk.contradictionCount} contradictions
                          </span>
                        )}
                        {sk.flagDriftCount > 0 && (
                          <span className="text-[var(--warning)]">{sk.flagDriftCount} flag drift</span>
                        )}
                        {sk.undocumentedFlagCount > 0 && (
                          <span className="text-[var(--text-2)]">
                            {sk.undocumentedFlagCount} undoc req
                          </span>
                        )}
                        {sk.coverageGapCount > 0 && <span>{sk.coverageGapCount} gaps</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right: Actionable Remediation Patches */}
            <div className="lg:col-span-5 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-2)]">
                  <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Suggested Graph Patches</span>
                </div>
                <span className="mono text-[11px] text-[var(--text-3)] tabular">
                  {xray.patches.length} patches
                </span>
              </div>

              <div className="space-y-2 max-h-80 overflow-y-auto pr-1 scroll-stable">
                {xray.patches.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-4 text-xs text-[var(--success)]">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>All skill flag contracts and traces are clean.</span>
                  </div>
                ) : (
                  xray.patches.map((patch, idx) => {
                    const key = `${patch.stepId}-${patch.kind}-${idx}`;
                    const expanded = openPatches.has(key);
                    return (
                      <div
                        key={key}
                        className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2.5 text-xs"
                      >
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => togglePatch(key)}
                          className="flex w-full items-start justify-between gap-2 text-left"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <ShieldAlert
                                className={`h-3.5 w-3.5 shrink-0 ${
                                  patch.severity === 'critical'
                                    ? 'text-[var(--danger)]'
                                    : 'text-[var(--warning)]'
                                }`}
                                aria-hidden="true"
                              />
                              <span className="truncate font-medium text-[var(--text-1)]">
                                {patch.stepTitle}
                              </span>
                            </div>
                            <div className="mt-0.5 mono text-[10.5px] text-[var(--text-3)]">
                              {patch.kind} · {patch.skillId}
                              {patch.lineNo != null ? ` · L${patch.lineNo}` : ''}
                            </div>
                          </div>
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />
                          )}
                        </button>

                        {expanded && (
                          <div className="mt-2 space-y-1.5 border-t border-[var(--line)] pt-2">
                            <p className="text-[11px] text-[var(--text-2)]">{patch.reason}</p>
                            <div className="rounded bg-[var(--danger-tint)] px-2 py-1 mono text-[11px] text-[var(--danger)]">
                              - {patch.before}
                            </div>
                            <div className="rounded bg-[var(--success-tint)] px-2 py-1 mono text-[11px] text-[var(--success)]">
                              + {patch.after}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
