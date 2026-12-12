import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Cpu, Play, Search, Sparkles } from 'lucide-react';
import { compileRecallPacket } from '../packetCompiler';
import type {
  GraphNodeData,
  PromptPacketFormat,
  SampleTaskEntry,
  StepRecallRow,
  TaskSubgraphPayload,
} from '../types';
import { CytoscapeGraph } from './CytoscapeGraph';
import { CopyButton, InlineCodeText, PanelSkeleton, StatusDot } from './uiPrimitives';

interface Tab1TaskSubgraphProps {
  sampleTasks: SampleTaskEntry[];
  selectedTaskId?: string;
  onSelectTaskId?: (taskId: string) => void;
  loading: boolean;
  result: TaskSubgraphPayload | null;
  supportsSemanticQuery?: boolean;
  onRunTask: (task: SampleTaskEntry) => void;
  onRunKeywordSearch: (keyword: string) => void;
  onStartAutoDemo?: () => void;
  autoDemoRunning?: boolean;
  onInspectWhyFlow?: () => void;
}

const LEGEND_ROLES = ['skill', 'step', 'tool', 'flag', 'example'] as const;
const QUICK_KEYWORDS = ['RefCell trap', 'safe mode', 'pytest markers', 'cap-drop'];

function stepMatchesNode(step: StepRecallRow, nodeId: string | null): boolean {
  if (!nodeId) return false;
  if (nodeId === step.stepId) return true;
  if (nodeId === `skill:${step.skillId}`) return true;
  if (nodeId.startsWith('tool:')) {
    const tid = nodeId.slice('tool:'.length);
    return step.tools.some((t) => t.id === tid);
  }
  if (nodeId.startsWith('flag:')) {
    const fid = nodeId.slice('flag:'.length);
    return step.flags.some((f) => f.id === fid);
  }
  if (nodeId.startsWith('ex:')) {
    const eid = nodeId.slice('ex:'.length);
    return step.examples.some((ex) => ex.id === eid);
  }
  return false;
}

export function Tab1TaskSubgraph({
  sampleTasks,
  selectedTaskId: controlledTaskId,
  onSelectTaskId,
  loading,
  result,
  supportsSemanticQuery = false,
  onRunTask,
  onRunKeywordSearch,
  onStartAutoDemo,
  autoDemoRunning = false,
  onInspectWhyFlow,
}: Tab1TaskSubgraphProps) {
  const [internalTaskId, setInternalTaskId] = useState<string>(sampleTasks[0]?.id ?? '');
  const selectedTaskId = controlledTaskId ?? internalTaskId;
  const [keyword, setKeyword] = useState<string>('');
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [packetFormat, setPacketFormat] = useState<PromptPacketFormat>('steps');
  const stepCardRefs = useRef<Map<string, HTMLElement>>(new Map());
  const lastSelectSourceRef = useRef<'graph' | 'list' | null>(null);

  const selectedTask =
    sampleTasks.find((t) => t.id === selectedTaskId) ?? sampleTasks[0];
  const effectiveTaskId = selectedTask?.id ?? '';

  const handleSelectTask = (taskId: string) => {
    setInternalTaskId(taskId);
    onSelectTaskId?.(taskId);
    setFocusedNodeId(null);
    const found = sampleTasks.find((t) => t.id === taskId);
    if (found) onRunTask(found);
  };

  const handleKeywordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = keyword.trim();
    if (trimmed) {
      setFocusedNodeId(null);
      onRunKeywordSearch(trimmed);
    }
  };

  const handleGraphSelect = (node: GraphNodeData | null) => {
    lastSelectSourceRef.current = 'graph';
    setFocusedNodeId(node?.id ?? null);
  };

  useEffect(() => {
    if (!focusedNodeId || lastSelectSourceRef.current !== 'graph' || !result) return;
    const firstMatch = result.steps.find((s) => stepMatchesNode(s, focusedNodeId));
    if (!firstMatch) return;
    const el = stepCardRefs.current.get(firstMatch.stepId);
    if (el) {
      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
    }
  }, [focusedNodeId, result]);

  const subTokens = result?.subgraphTokens ?? 0;
  const flatCorpusTokens = Math.max(1, result?.allCorpusFlatTokens ?? 1);
  const flatSkillTokens = Math.max(1, result?.flatSkillTokens ?? 1);
  const corpusSavedPct = Math.max(0, Math.round((1 - subTokens / flatCorpusTokens) * 100));
  const skillSavedPct = Math.max(0, Math.round((1 - subTokens / flatSkillTokens) * 100));

  const { seedCount, flagCount } = useMemo(() => {
    if (!result) return { seedCount: 0, flagCount: 0 };
    let seeds = 0;
    let flags = 0;
    for (const s of result.steps) {
      if (s.isSeed) seeds += 1;
      flags += s.flags.length;
    }
    return { seedCount: seeds, flagCount: flags };
  }, [result]);

  const taskLabel = selectedTask?.query || keyword.trim() || 'SkillLedger Subgraph';

  const toonPacket = useMemo(
    () => (result ? compileRecallPacket(result, 'toon', taskLabel) : null),
    [result, taskLabel]
  );

  const mdPacket = useMemo(
    () => (result ? compileRecallPacket(result, 'markdown', taskLabel) : null),
    [result, taskLabel]
  );

  const compiledPacket = useMemo(() => {
    if (!result || packetFormat === 'steps') return null;
    return compileRecallPacket(result, packetFormat, taskLabel);
  }, [packetFormat, result, taskLabel]);

  return (
    <div className="space-y-4">
      <h2 className="sr-only">Task Subgraph Loader</h2>

      {/* PhenoTrace-inspired Hands-Free Demo + Published Task Profiles */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="noir-card flex flex-col justify-between gap-3 rounded-[var(--radius-card)] p-4 lg:col-span-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-1)]">
                <Sparkles className="h-3.5 w-3.5 text-[var(--text-2)]" aria-hidden="true" />
                <span>See how SkillLedger works</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-2)]">
                Run a hands-free walkthrough on the live Relate graph: hybrid RRF task recall,
                4-column causal attribution, rolled-back What-If simulation, and live Cypher.
              </p>
            </div>
            {onStartAutoDemo && (
              <button
                type="button"
                disabled={autoDemoRunning}
                onClick={onStartAutoDemo}
                className="noir-press inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-[var(--radius-input)] bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--on-accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{autoDemoRunning ? 'Demo running…' : 'Play demo'}</span>
              </button>
            )}
          </div>

          <form onSubmit={handleKeywordSubmit} className="flex min-w-0 flex-col gap-1.5 pt-1">
            <label
              htmlFor="keyword-search-input"
              className="text-xs font-medium text-[var(--text-2)]"
            >
              {supportsSemanticQuery ? (
                <>
                  Live semantic recall (<code className="mono text-[var(--text-1)]">384-d BGE + RRF</code>)
                </>
              ) : (
                <>
                  Keyword fulltext search (<code className="mono text-[var(--text-1)]">SEARCH</code> +
                  prerequisite closure)
                </>
              )}
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="keyword-search-input"
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder={
                  supportsSemanticQuery
                    ? 'Describe any coding task (live 384-d embedding)…'
                    : 'wasm RefCell trap, safe mode, pytest markers…'
                }
                className="min-w-0 w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-3 py-2 text-sm text-[var(--text-1)] placeholder:text-[var(--text-3)] sm:flex-1"
              />
              <button
                type="submit"
                disabled={loading || !keyword.trim()}
                className="noir-press inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-2)] px-3.5 py-2 text-sm font-medium text-[var(--text-1)] hover:border-[var(--accent-border)] hover:bg-[var(--surface-3)] disabled:opacity-50"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{supportsSemanticQuery ? 'Recall' : 'Search'}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-[11px] text-[var(--text-3)]">Try:</span>
              {QUICK_KEYWORDS.map((kw) => (
                <button
                  key={kw}
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setKeyword(kw);
                    setFocusedNodeId(null);
                    onRunKeywordSearch(kw);
                  }}
                  className="noir-press min-h-6 rounded-[4px] border border-[var(--line)] bg-[var(--surface-0)] px-2 py-0.5 mono text-[11px] text-[var(--text-2)] hover:border-[var(--accent-border)] hover:text-[var(--text-1)] disabled:opacity-50"
                >
                  {kw}
                </button>
              ))}
            </div>
          </form>
        </div>

        {/* PhenoTrace-inspired Published Task Profile Cards + Select Fallback */}
        <div className="noir-card flex flex-col justify-between gap-2.5 rounded-[var(--radius-card)] p-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="sample-task-select" className="text-xs font-semibold text-[var(--text-1)]">
              Published coding task profiles ({sampleTasks.length})
            </label>
            <div className="flex items-center gap-2">
              <select
                id="sample-task-select"
                value={effectiveTaskId}
                onChange={(e) => handleSelectTask(e.target.value)}
                className="max-w-[260px] truncate rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1 text-xs text-[var(--text-1)]"
              >
                {sampleTasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    [{t.id}] {t.query}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={loading || !selectedTask}
                onClick={() => {
                  setFocusedNodeId(null);
                  if (selectedTask) onRunTask(selectedTask);
                }}
                className="noir-press inline-flex min-h-7 shrink-0 items-center gap-1 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-2)] px-2.5 py-1 text-xs font-medium text-[var(--text-1)] hover:border-[var(--accent-border)] disabled:opacity-50"
              >
                <Play className="h-3 w-3" aria-hidden="true" />
                <span>{loading ? 'Recalling…' : 'Recall'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {sampleTasks.slice(0, 4).map((t) => {
              const active = effectiveTaskId === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={active}
                  disabled={loading}
                  onClick={() => handleSelectTask(t.id)}
                  className={`noir-press flex min-h-[68px] flex-col justify-between rounded-[var(--radius-input)] border p-2.5 text-left transition-colors ${
                    active
                      ? 'border-[var(--accent-border)] bg-[var(--accent-tint)]'
                      : 'border-[var(--line)] bg-[var(--surface-0)] hover:border-[var(--line-strong)] hover:bg-[var(--surface-2)]/50'
                  }`}
                >
                  <div className="line-clamp-2 text-xs font-medium text-[var(--text-1)]">
                    {t.query}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 mono text-[10px] text-[var(--text-3)]">
                    <span>{t.target_skill_id ?? 'multi-skill'}</span>
                    <span>
                      {t.required_step_ids?.length ?? 1} seed
                      {(t.required_step_ids?.length ?? 1) === 1 ? '' : 's'} · {t.id}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Asymmetric Hero + Supporting Metrics Strip */}
      {loading && !result ? (
        <PanelSkeleton rows={2} heightClass="h-32" />
      ) : result ? (
        <section
          aria-label="Context window token budget comparison"
          className="grid grid-cols-1 gap-3 lg:grid-cols-12"
        >
          {/* Tier 1: Hero Metric */}
          <div className="rounded-[var(--radius-card)] border border-[var(--accent-border)] bg-[var(--accent-tint)] p-4 lg:col-span-5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-2)]">
                Prompt tokens saved vs all-skills markdown
              </span>
              <span className="mono text-xs text-[var(--text-2)]">
                {subTokens.toLocaleString()} / {flatCorpusTokens.toLocaleString()} tok
              </span>
            </div>
            <div className="mt-1 flex items-baseline gap-3">
              <span className="mono text-4xl font-semibold tracking-tight text-[var(--accent)] tabular">
                {corpusSavedPct}%
              </span>
              <span className="text-xs text-[var(--text-2)]">
                {(flatCorpusTokens - subTokens).toLocaleString()} tokens pruned from context
              </span>
            </div>
            <div
              className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-0)]"
              role="progressbar"
              aria-label="Subgraph token share of corpus"
              aria-valuenow={Math.min(100, Math.round((subTokens / flatCorpusTokens) * 100))}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300 ease-out"
                style={{
                  width: `${Math.min(100, Math.max(3, (subTokens / flatCorpusTokens) * 100))}%`,
                }}
              />
            </div>
          </div>

          {/* Tier 2: Supporting Breakdowns (neutral surfaces, smaller type) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-7">
            <div className="rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-4">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-2)]">
                  Saved vs target skill markdown
                </span>
                <span className="mono text-xs text-[var(--text-3)]">
                  {flatSkillTokens.toLocaleString()} tok flat
                </span>
              </div>
              <div className="mt-1 flex items-baseline gap-2.5">
                <span className="mono text-[28px] font-semibold leading-tight tracking-tight text-[var(--text-1)] tabular">
                  {skillSavedPct}%
                </span>
                <span className="text-xs text-[var(--text-3)]">
                  within matched skill scope
                </span>
              </div>
              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-0)]">
                <div
                  className="h-full rounded-full bg-[var(--text-2)]/70 transition-[width] duration-300 ease-out"
                  style={{
                    width: `${Math.min(100, Math.max(4, (flatSkillTokens / flatCorpusTokens) * 100))}%`,
                  }}
                />
              </div>
            </div>

            <div className="rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-4">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-2)]">
                  Topological subgraph closure
                </span>
                <span className="mono text-xs text-[var(--text-3)]">q01 + Kahn DAG</span>
              </div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <span className="whitespace-nowrap mono text-[28px] font-semibold leading-tight tracking-tight text-[var(--text-1)] tabular">
                  {result.steps.length} steps
                </span>
                <span className="text-xs text-[var(--text-2)] tabular">
                  {seedCount} seeds · {flagCount} bound flags
                </span>
              </div>
              <p className="mt-2 flex items-center justify-between gap-2 text-xs text-[var(--text-3)]">
                <span>Click any step card or graph node to inspect.</span>
                {onInspectWhyFlow && (
                  <button
                    type="button"
                    onClick={onInspectWhyFlow}
                    className="inline-flex items-center gap-1 font-medium text-[var(--text-1)] hover:underline"
                  >
                    <span>Why &amp; Flow</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </p>
              <span className="sr-only" role="status" aria-live="polite">
                Loaded {result.steps.length} ordered steps saving {corpusSavedPct}% tokens.
              </span>
            </div>
          </div>
        </section>
      ) : null}

      {/* Main Split: Cytoscape DAG + Topological Execution Steps / Pruned Packet */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-7">
          {loading && !result ? (
            <PanelSkeleton rows={8} heightClass="h-[460px]" />
          ) : (
            <CytoscapeGraph
              title="Task Dependency Subgraph"
              nodes={result?.nodes ?? []}
              edges={result?.edges ?? []}
              layout="breadthfirst"
              heightClass="h-[380px] lg:h-[460px]"
              legendRoles={[...LEGEND_ROLES]}
              focusedNodeId={focusedNodeId}
              onSelectNode={handleGraphSelect}
              emptyMessage="Select a sample task or enter a keyword search to inspect the recalled subgraph."
            />
          )}
        </div>

        <section
          aria-label="Topological execution order and pruned agent prompt packet"
          className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] lg:col-span-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
            <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-1)]">
              <Cpu className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <h3>Pruned Agent Prompt &amp; Order</h3>
            </div>
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Prompt packet format">
              {(
                [
                  { id: 'steps', label: 'Steps' },
                  { id: 'toon', label: 'TOON' },
                  { id: 'wikilinks', label: 'WikiLinks' },
                  { id: 'markdown', label: 'Markdown' },
                  { id: 'json', label: 'JSON' },
                ] as const
              ).map((fmt) => (
                <button
                  key={fmt.id}
                  type="button"
                  aria-pressed={packetFormat === fmt.id}
                  onClick={() => setPacketFormat(fmt.id)}
                  className={`min-h-6 rounded-[4px] border px-2 py-0.5 mono text-[11px] transition-colors ${
                    packetFormat === fmt.id
                      ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] font-semibold text-[var(--accent)]'
                      : 'border-[var(--line)] bg-transparent text-[var(--text-2)] hover:text-[var(--text-1)]'
                  }`}
                >
                  {fmt.label}
                </button>
              ))}
            </div>
          </div>

          {result && toonPacket && mdPacket && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--surface-0)]/80 px-4 py-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2 text-[var(--text-2)]">
                <span className="mono font-semibold text-[var(--accent)]">
                  TOON: ~{toonPacket.tokens} tok
                </span>
                <span className="text-[var(--text-3)]">vs</span>
                <span className="mono text-[var(--text-2)]">
                  Markdown ~{mdPacket.tokens} tok
                </span>
                <span className="rounded border border-[var(--success)]/40 bg-[var(--success-tint)] px-1.5 py-0.5 mono text-[10px] text-[var(--success)] tabular">
                  -{Math.max(0, flatCorpusTokens - toonPacket.tokens).toLocaleString()} tok vs flat ({toonPacket.savingsVsFlatPct}%)
                </span>
              </div>
              <CopyButton text={compiledPacket?.text ?? toonPacket.text} label={compiledPacket ? `Copy ${compiledPacket.format.toUpperCase()}` : 'Copy TOON'} />
            </div>
          )}

          {compiledPacket ? (
            <div className="flex flex-1 flex-col space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[var(--text-2)]">
                  Compiled <code className="mono text-[var(--accent)]">{compiledPacket.format.toUpperCase()}</code> packet ·{' '}
                  <span className="mono font-semibold text-[var(--text-1)] tabular">
                    ~{compiledPacket.tokens.toLocaleString()} tok
                  </span>{' '}
                  <span className="text-[var(--success)]">
                    ({compiledPacket.savingsVsFlatPct}% saved vs {flatCorpusTokens.toLocaleString()} flat)
                  </span>
                </span>
                <CopyButton text={compiledPacket.text} label="Copy packet" />
              </div>
              <pre
                tabIndex={0}
                className="max-h-[500px] flex-1 overflow-auto rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3 mono text-[11px] leading-relaxed text-[var(--text-1)] scroll-stable focus:outline-none"
              >
                {compiledPacket.text}
              </pre>
            </div>
          ) : (
            <div className="max-h-[560px] divide-y divide-[var(--line)] overflow-y-auto scroll-stable">
            {(!result || result.steps.length === 0) && (
              <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
                <p className="text-sm text-[var(--text-2)]">No recalled steps match this query.</p>
                <p className="text-xs text-[var(--text-3)]">
                  Try selecting a sample coding task or searching for a tool keyword.
                </p>
              </div>
            )}
            {result?.steps.map((step) => {
              const isFocused = stepMatchesNode(step, focusedNodeId);
              return (
                <article
                  key={step.stepId}
                  ref={(el) => {
                    if (el) stepCardRefs.current.set(step.stepId, el);
                    else stepCardRefs.current.delete(step.stepId);
                  }}
                  className={`p-3.5 transition-colors duration-[var(--duration-fast)] ${
                    isFocused
                      ? 'border-l-2 border-l-[var(--accent)] bg-[var(--accent-tint)]'
                      : 'hover:bg-[var(--surface-2)]/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        lastSelectSourceRef.current = 'list';
                        setFocusedNodeId((prev) => (prev === step.stepId ? null : step.stepId));
                      }}
                      aria-pressed={focusedNodeId === step.stepId}
                      className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                    >
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] border border-[var(--line-strong)] bg-[var(--surface-2)] mono text-[11px] font-semibold text-[var(--accent)] tabular">
                        {step.topoOrder}
                      </span>
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[var(--text-1)]">{step.title}</div>
                        <div className="truncate mono text-[11px] text-[var(--text-3)]">
                          {step.stepId} · {step.skillId}
                        </div>
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-2">
                      {step.isSeed && (
                        <StatusDot
                          tone="accent"
                          label={`seed ${step.score.toFixed(3)}`}
                          monoLabel
                        />
                      )}
                      <span className="mono text-[11px] text-[var(--text-2)] tabular">
                        {step.tokenCost} tok
                      </span>
                    </div>
                  </div>

                  {step.isSeed && (
                    <div
                      aria-label="Hybrid RRF retrieval signals"
                      className="mt-2 flex flex-wrap items-center gap-1.5 mono text-[10px]"
                    >
                      <span className="rounded border border-[var(--accent-border)] bg-[var(--accent-tint)] px-1.5 py-0.5 font-medium text-[var(--accent)] tabular">
                        rrf {step.score.toFixed(4)}
                      </span>
                      {(step.vecScore != null || step.vecRank != null) && (
                        <span className="rounded border border-[var(--info)]/35 bg-[var(--info-tint)] px-1.5 py-0.5 text-[var(--info)] tabular">
                          vec{step.vecRank != null ? ` #${step.vecRank}` : ''}
                          {step.vecScore != null ? ` · ${step.vecScore.toFixed(3)}` : ''}
                        </span>
                      )}
                      {(step.ftScore != null || step.ftRank != null) && (
                        <span className="rounded border border-[var(--warning)]/35 bg-[var(--warning-tint)] px-1.5 py-0.5 text-[var(--warning)] tabular">
                          ft{step.ftRank != null ? ` #${step.ftRank}` : ''}
                          {step.ftScore != null ? ` · ${step.ftScore.toFixed(3)}` : ''}
                        </span>
                      )}
                    </div>
                  )}

                  <p className="mt-2 text-xs leading-relaxed text-[var(--text-2)]">
                    <InlineCodeText text={step.instruction} />
                  </p>

                  <div className="mt-2 flex items-start gap-1.5 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] px-2.5 py-1.5 text-[11px] text-[var(--text-2)]">
                    <CheckCircle2
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]"
                      aria-hidden="true"
                    />
                    <span>
                      <InlineCodeText text={step.doneCriteria} />
                    </span>
                  </div>

                  {(step.tools.length > 0 || step.flags.length > 0 || step.prereqIds.length > 0) && (
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                      {step.tools.map((tool) => (
                        <StatusDot
                          key={tool.id}
                          tone="info"
                          label={`${tool.binary} ${tool.subcommand}`.trim()}
                          monoLabel
                        />
                      ))}
                      {step.flags.map((flag) => (
                        <StatusDot
                          key={flag.id}
                          tone={flag.live_status === 'active' ? 'warning' : 'danger'}
                          label={`${flag.name} (${flag.live_status})`}
                          monoLabel
                        />
                      ))}
                      {step.prereqIds.map((pid) => (
                        <span key={pid} className="mono text-[11px] text-[var(--text-3)]">
                          after {pid}
                        </span>
                      ))}
                    </div>
                  )}

                  {step.examples.length > 0 && (
                    <div className="mt-2.5 space-y-2 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2.5">
                      {step.examples.map((ex) => (
                        <div key={ex.id} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-[var(--text-2)]">
                              {ex.title}
                            </span>
                            <CopyButton text={ex.command} label="Copy" />
                          </div>
                          <pre className="overflow-x-auto whitespace-pre-wrap break-all mono text-[11px] leading-relaxed text-[var(--text-1)]">
                            {ex.command}
                          </pre>
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
