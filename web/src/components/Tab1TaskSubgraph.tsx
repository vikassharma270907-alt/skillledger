import { useState } from 'react';
import { CheckCircle2, Cpu, Play, Search, Sparkles } from 'lucide-react';
import type { SampleTaskEntry, TaskSubgraphPayload } from '../types';
import { CytoscapeGraph } from './CytoscapeGraph';

interface Tab1TaskSubgraphProps {
  sampleTasks: SampleTaskEntry[];
  loading: boolean;
  result: TaskSubgraphPayload | null;
  onRunTask: (task: SampleTaskEntry) => void;
  onRunKeywordSearch: (keyword: string) => void;
}

export function Tab1TaskSubgraph({
  sampleTasks,
  loading,
  result,
  onRunTask,
  onRunKeywordSearch,
}: Tab1TaskSubgraphProps) {
  const [selectedTaskId, setSelectedTaskId] = useState<string>(sampleTasks[0]?.id ?? '');
  const [keyword, setKeyword] = useState<string>('');

  const effectiveTaskId = selectedTaskId || sampleTasks[0]?.id || '';
  const selectedTask = sampleTasks.find((t) => t.id === effectiveTaskId) ?? sampleTasks[0];

  const handleSelectTask = (taskId: string) => {
    setSelectedTaskId(taskId);
    const found = sampleTasks.find((t) => t.id === taskId);
    if (found) onRunTask(found);
  };

  const handleKeywordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = keyword.trim();
    if (trimmed) onRunKeywordSearch(trimmed);
  };

  const subTokens = result?.subgraphTokens ?? 0;
  const flatCorpusTokens = Math.max(1, result?.allCorpusFlatTokens ?? 1);
  const flatSkillTokens = Math.max(1, result?.flatSkillTokens ?? 1);
  const corpusSavedPct = Math.max(0, Math.round((1 - subTokens / flatCorpusTokens) * 100));
  const skillSavedPct = Math.max(0, Math.round((1 - subTokens / flatSkillTokens) * 100));

  return (
    <div className="space-y-4">
      {/* Control Bar */}
      <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800 bg-slate-900/70 p-4 lg:grid-cols-12">
        <div className="lg:col-span-7 flex flex-col gap-1.5">
          <label htmlFor="sample-task-select" className="text-xs font-medium text-slate-300">
            Sample Coding Task (Hybrid RRF Vector + Fulltext + <span className="mono text-sky-400">DEPENDS_ON*0..5</span>)
          </label>
          <div className="flex gap-2">
            <select
              id="sample-task-select"
              value={effectiveTaskId}
              onChange={(e) => handleSelectTask(e.target.value)}
              className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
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
              onClick={() => selectedTask && onRunTask(selectedTask)}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Recall</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleKeywordSubmit} className="lg:col-span-5 flex flex-col gap-1.5">
          <label htmlFor="keyword-search-input" className="text-xs font-medium text-slate-300">
            Custom Keyword Search (Fulltext <span className="mono text-sky-400">SEARCH</span> + Closure)
          </label>
          <div className="flex gap-2">
            <input
              id="keyword-search-input"
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="e.g. wasm RefCell trap, safe mode, pytest markers"
              className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading || !keyword.trim()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-50"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Search</span>
            </button>
          </div>
        </form>
      </div>

      {/* Token Budget Comparison Bar */}
      {result && (
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Sparkles className="h-4 w-4 text-emerald-400" />
              <span>Context Window Token Budget Comparison</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs mono">
              <span className="rounded bg-emerald-950/70 border border-emerald-700/50 px-2.5 py-1 text-emerald-300">
                {corpusSavedPct}% saved vs all-skills markdown
              </span>
              <span className="rounded bg-sky-950/70 border border-sky-700/50 px-2.5 py-1 text-sky-300">
                {skillSavedPct}% saved vs target skill markdown
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
            <div className="space-y-1">
              <div className="flex justify-between text-slate-300">
                <span>SkillLedger Subgraph ({result.steps.length} steps)</span>
                <span className="mono font-semibold text-emerald-400">{subTokens.toLocaleString()} tok</span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{ width: `${Math.min(100, Math.max(4, (subTokens / flatCorpusTokens) * 100))}%` }}
                />
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-slate-300">
                <span>Flat Target Skill(s) Markdown</span>
                <span className="mono font-semibold text-amber-300">{flatSkillTokens.toLocaleString()} tok</span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-amber-500/80 transition-all"
                  style={{ width: `${Math.min(100, Math.max(4, (flatSkillTokens / flatCorpusTokens) * 100))}%` }}
                />
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-slate-300">
                <span>Flat All-Corpus Markdown</span>
                <span className="mono font-semibold text-slate-300">{flatCorpusTokens.toLocaleString()} tok</span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div className="h-full w-full rounded-full bg-slate-500/70" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Split: Cytoscape DAG + Topological Execution Steps */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-7">
          <CytoscapeGraph
            nodes={result?.nodes ?? []}
            edges={result?.edges ?? []}
            layout="breadthfirst"
            heightClass="h-[520px]"
            legendRoles={['skill', 'step', 'tool', 'flag', 'example']}
            emptyMessage="Select a sample task or enter a keyword search to inspect the recalled subgraph."
          />
        </div>

        <div className="xl:col-span-5 flex flex-col rounded-lg border border-slate-800 bg-slate-900/60 overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Cpu className="h-4 w-4 text-sky-400" />
              <span>Topological Execution Order</span>
            </div>
            <span className="mono text-xs text-slate-400">
              {result?.steps.length ?? 0} ordered steps
            </span>
          </div>

          <div className="max-h-[520px] overflow-y-auto divide-y divide-slate-800/80">
            {(!result || result.steps.length === 0) && (
              <div className="p-6 text-center text-sm text-slate-400">
                No recalled steps yet.
              </div>
            )}
            {result?.steps.map((step) => (
              <div key={step.stepId} className="p-3.5 space-y-2 hover:bg-slate-800/30">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-950 border border-sky-700/70 mono text-[11px] font-semibold text-sky-300">
                      {step.topoOrder}
                    </span>
                    <div>
                      <div className="text-sm font-semibold text-slate-100">{step.title}</div>
                      <div className="mono text-[11px] text-slate-400">
                        {step.stepId} · {step.skillId}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {step.isSeed && (
                      <span className="rounded bg-emerald-950 border border-emerald-700/60 px-1.5 py-0.5 mono text-[10px] text-emerald-300">
                        SEED {step.score.toFixed(3)}
                      </span>
                    )}
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 mono text-[10px] text-slate-300">
                      {step.tokenCost} tok
                    </span>
                  </div>
                </div>

                <p className="text-xs text-slate-300 leading-relaxed">{step.instruction}</p>

                <div className="flex items-start gap-1.5 rounded bg-slate-950/80 border border-slate-800 px-2.5 py-1.5 text-[11px] text-slate-300">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>{step.doneCriteria}</span>
                </div>

                {(step.tools.length > 0 || step.flags.length > 0 || step.prereqIds.length > 0) && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {step.tools.map((tool) => (
                      <span
                        key={tool.id}
                        className="rounded bg-indigo-950/70 border border-indigo-700/50 px-2 py-0.5 mono text-[10px] text-indigo-300"
                      >
                        {tool.binary} {tool.subcommand}
                      </span>
                    ))}
                    {step.flags.map((flag) => (
                      <span
                        key={flag.id}
                        className={`rounded border px-2 py-0.5 mono text-[10px] ${
                          flag.live_status === 'active'
                            ? 'bg-amber-950/60 border-amber-700/50 text-amber-300'
                            : 'bg-rose-950/70 border-rose-700/60 text-rose-300'
                        }`}
                      >
                        {flag.name} ({flag.live_status})
                      </span>
                    ))}
                    {step.prereqIds.map((pid) => (
                      <span
                        key={pid}
                        className="rounded bg-slate-800 px-2 py-0.5 mono text-[10px] text-slate-400"
                      >
                        prereq: {pid}
                      </span>
                    ))}
                  </div>
                )}

                {step.examples.length > 0 && (
                  <div className="rounded border border-teal-800/40 bg-teal-950/20 p-2">
                    {step.examples.map((ex) => (
                      <div key={ex.id} className="space-y-1">
                        <div className="text-[11px] font-medium text-teal-300">{ex.title}</div>
                        <pre className="overflow-x-auto mono text-[10px] text-slate-200">{ex.command}</pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
