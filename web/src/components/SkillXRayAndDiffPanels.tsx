import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  FileDiff,
  GitCompare,
  Play,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type {
  GraphNodeData,
  GroundingSummary,
  RemediationPatchRow,
  SkillDiffPayload,
  SkillXRayPayload,
} from '../types';
import { CytoscapeGraph } from './CytoscapeGraph';
import { CopyButton, PanelSkeleton, StatusDot } from './uiPrimitives';

export interface DiffPreset {
  id: string;
  label: string;
  filename: string;
  description: string;
  markdown: string;
}

export const DIFF_PRESETS: DiffPreset[] = [
  {
    id: 'fix-relate-drift',
    label: 'Preview Fix on relate-cypher25-search.md',
    filename: 'relate-cypher25-search.md',
    description:
      'Patch stale --mode=envelope flag syntax and remove deprecated legacy vector index step',
    markdown: `---
id: relate-cypher25-search
name: Relate Cypher 25 Vector & Fulltext Search
version: "2.1"
domain: relate-cli
summary: Safe Cypher 25 vector and fulltext SEARCH patterns for Relate v1.6.0.
status: active
updated_at: "2026-12-12T00:00:00Z"
---

## Step: rcs-01-vector-search
\`\`\`yaml
id: rcs-01-vector-search
title: Query Vector Index with SEARCH clause
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: relate-query
requires_flags:
  - flag_id: relate-query--read-only
    documented_syntax: "--read-only"
  - flag_id: relate-query--safe
    documented_syntax: "--safe"
  - flag_id: relate-query--mode
    documented_syntax: "--mode envelope"
examples:
  - id: ex-rcs-01
    title: Safe envelope vector SEARCH
    command: 'relate --database data/skillledger.rl --read-only --safe --mode envelope "MATCH (st:Step) SEARCH st IN (VECTOR INDEX step_embedding FOR $q_vec LIMIT 5) SCORE AS s RETURN st.id, s"'
    expected_output: '{"columns":["st.id","s"]}'
    exit_code: 0
\`\`\`
### Instruction
Run Cypher 25 native \`SEARCH\` with \`--mode envelope\` (space separator, never \`=\`).

### Done Criteria
Returns JSON envelope with exit code 0 under \`--read-only --safe\`.

## Step: rcs-03-toon-packet
\`\`\`yaml
id: rcs-03-toon-packet
title: Emit Compact TOON Recall Packet
kind: script_backed
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rcs-01-vector-search
    kind: prerequisite
uses_tools:
  - tool_id: relate-query
requires_flags:
  - flag_id: relate-query--mode
    documented_syntax: "--mode toon"
examples:
  - id: ex-rcs-03-new
    title: Export TOON compact table
    command: 'relate --database data/skillledger.rl --read-only --safe --mode toon "MATCH (st:Step) RETURN st.id, st.title LIMIT 5"'
    expected_output: 'rows[5]{st.id,st.title}:'
    exit_code: 0
\`\`\`
### Instruction
Use \`--mode toon\` to reduce prompt serialization overhead when feeding recalled steps into an agent.

### Done Criteria
TOON header \`rows[N]{...}:\` emitted cleanly with exit code 0.
`,
  },
  {
    id: 'contract-regression-probe',
    label: 'Probe Regression (--mode=envelope)',
    filename: 'candidate-regression.md',
    description:
      'Test non-mutating contract gate when a candidate skill reintroduces stale flag syntax',
    markdown: `---
id: relate-cypher25-search
name: Relate Cypher 25 Search (Regression Test)
version: "2.2-rc1"
domain: relate-cli
summary: Candidate skill regression check against live tools.json flags.
status: draft
updated_at: "2026-12-12T00:00:00Z"
---

## Step: rcs-01-vector-search
\`\`\`yaml
id: rcs-01-vector-search
title: Query Vector Index with Stale Flags
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: relate-query
requires_flags:
  - flag_id: relate-query--mode
    documented_syntax: "--mode=envelope"
  - flag_id: docker--build-no-cache
    documented_syntax: "--no-cache"
examples:
  - id: ex-rcs-01
    title: Broken flag syntax
    command: 'relate --database data/skillledger.rl --mode=envelope "MATCH (s:Skill) RETURN s.id LIMIT 3"'
    expected_output: 'error'
    exit_code: 2
\`\`\`
### Instruction
Intentional contract regression check with stale equals syntax.

### Done Criteria
Graph Diff detects edge syntax changes and warns on live contract drift.
`,
  },
];

const DIFF_LEGEND = ['step', 'alert_amber', 'alert_red', 'claim', 'flag'] as const;

export function SkillXRayMatrixPanel({
  xrayLoading,
  xrayData,
  groundingSummary,
  selectedSkillId,
  onSelectSkillId,
  onRefreshXRay,
  compact = false,
}: {
  xrayLoading: boolean;
  xrayData: SkillXRayPayload | null;
  groundingSummary?: GroundingSummary;
  selectedSkillId: string | null;
  onSelectSkillId: (skillId: string | null) => void;
  onRefreshXRay?: () => void;
  compact?: boolean;
}) {
  const visiblePatches: RemediationPatchRow[] = useMemo(() => {
    const all = xrayData?.patches ?? [];
    if (!selectedSkillId) return all.slice(0, compact ? 6 : 12);
    return all.filter((p) => p.skillId === selectedSkillId);
  }, [compact, selectedSkillId, xrayData]);

  return (
    <section aria-labelledby="heading-xray" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-4">
        <div>
          <h3 id="heading-xray" className="text-sm font-semibold text-[var(--text-1)]">
            Software Design X-Ray Matrix (
            <code className="mono text-[var(--accent)]">compute_skill_xray</code>)
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-2)]">
            Per-skill health scores (0–100), risk tiers, trace pass rates, and Judgment Ledger confidence from{' '}
            <code className="mono">TraceRun.weight</code> &amp; <code className="mono">Claim.grounding_score</code>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {groundingSummary && (
            <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] px-3 py-1.5 mono text-[11px] text-[var(--text-2)]">
              <StatusDot
                tone={groundingSummary.lowConfidenceCount > 0 ? 'warning' : 'success'}
                label={`Ledger avg weight ${groundingSummary.avgWeight.toFixed(2)}`}
                monoLabel
              />
              <span className="text-[var(--text-3)]">·</span>
              <span>{groundingSummary.lowConfidenceCount} low-conf (&lt;0.7)</span>
              {groundingSummary.avgClaimGrounding != null && (
                <>
                  <span className="text-[var(--text-3)]">·</span>
                  <span>claim grounding {Math.round(groundingSummary.avgClaimGrounding * 100)}%</span>
                </>
              )}
            </div>
          )}
          {onRefreshXRay && (
            <button
              type="button"
              disabled={xrayLoading}
              onClick={onRefreshXRay}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--text-1)] transition-colors hover:border-[var(--accent-border)] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${xrayLoading ? 'animate-spin motion-reduce:animate-none' : ''}`}
                aria-hidden="true"
              />
              <span>{xrayLoading ? 'Scanning…' : 'Refresh X-Ray'}</span>
            </button>
          )}
        </div>
      </div>

      {xrayLoading && !xrayData ? (
        <PanelSkeleton rows={3} heightClass="h-28" />
      ) : xrayData ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-[var(--radius-card)] border border-[var(--accent-border)] bg-[var(--accent-tint)] p-3.5">
              <div className="text-xs font-medium text-[var(--text-2)]">Avg Corpus Health</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="mono text-3xl font-semibold text-[var(--accent)] tabular">
                  {xrayData.summary.avgHealthScore}
                </span>
                <span className="mono text-xs text-[var(--text-2)]">/ 100</span>
              </div>
            </div>
            <div className="rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-3.5">
              <div className="text-xs font-medium text-[var(--text-2)]">Critical Skills</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="mono text-3xl font-semibold text-[var(--danger)] tabular">
                  {xrayData.summary.criticalSkills}
                </span>
                <span className="text-xs text-[var(--text-3)]">
                  of {xrayData.summary.totalSkills} compiled
                </span>
              </div>
            </div>
            <div className="rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-3.5">
              <div className="text-xs font-medium text-[var(--text-2)]">Healthy Skills</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="mono text-3xl font-semibold text-[var(--success)] tabular">
                  {xrayData.summary.healthySkills}
                </span>
                <span className="text-xs text-[var(--text-3)]">
                  {xrayData.summary.attentionSkills} attention
                </span>
              </div>
            </div>
            <div className="rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-3.5">
              <div className="text-xs font-medium text-[var(--text-2)]">Remediation Patches</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="mono text-3xl font-semibold text-[var(--text-1)] tabular">
                  {xrayData.summary.totalPatches}
                </span>
                <span className="mono text-xs text-[var(--text-3)]">
                  {xrayData.elapsedMs} ms
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] lg:col-span-7">
              <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
                <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-1)]">
                  <Activity className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                  <span>Skill Health Matrix</span>
                </div>
                {selectedSkillId && (
                  <button
                    type="button"
                    onClick={() => onSelectSkillId(null)}
                    className="text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    Show all patches
                  </button>
                )}
              </div>

              <div
                tabIndex={0}
                className="max-h-80 overflow-x-auto overflow-y-auto scroll-pt-10 scroll-stable focus:outline-none"
              >
                <table className="w-full min-w-[660px] text-left text-xs">
                  <caption className="sr-only">
                    Per-skill health matrix across compiled SKILL.md modules
                  </caption>
                  <thead className="sticky top-0 z-10 bg-[var(--surface-2)] text-[var(--text-2)]">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Skill
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Health
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Tier
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Pass Rate
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Confidence
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Faults
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--line)]">
                    {xrayData.skills.map((sk) => {
                      const active = selectedSkillId === sk.skillId;
                      const faults =
                        sk.flagDriftCount +
                        sk.undocumentedFlagCount +
                        sk.contradictionCount +
                        sk.coverageGapCount +
                        sk.conflictCount;
                      return (
                        <tr
                          key={sk.skillId}
                          className={`transition-colors duration-[80ms] ${
                            active ? 'bg-[var(--accent-tint)]' : 'hover:bg-[var(--surface-2)]/60'
                          }`}
                        >
                          <td className="px-3 py-2.5 align-top">
                            <button
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                onSelectSkillId(active ? null : sk.skillId)
                              }
                              className="text-left font-medium text-[var(--text-1)] hover:text-[var(--accent)]"
                            >
                              {sk.name}
                            </button>
                            <div className="mono text-[11px] text-[var(--text-3)]">
                              {sk.skillId} · {sk.stepCount} steps · {sk.flatTokens} tok
                            </div>
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <span className="mono font-semibold text-[var(--text-1)] tabular">
                              {sk.healthScore}/100
                            </span>
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <StatusDot
                              tone={
                                sk.riskTier === 'critical'
                                  ? 'danger'
                                  : sk.riskTier === 'attention'
                                  ? 'warning'
                                  : 'success'
                              }
                              label={sk.riskTier}
                              monoLabel
                            />
                          </td>
                          <td className="px-3 py-2.5 align-top mono text-[var(--text-2)] tabular">
                            {sk.tracePassRatePct}%
                          </td>
                          <td className="px-3 py-2.5 align-top mono text-[var(--text-2)] tabular">
                            {sk.groundingConfidencePct != null
                              ? `${sk.groundingConfidencePct}%`
                              : '—'}
                          </td>
                          <td className="px-3 py-2.5 align-top mono text-[var(--text-2)] tabular">
                            {faults} ({sk.flagDriftCount}d / {sk.contradictionCount}c / {sk.coverageGapCount}g)
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] lg:col-span-5">
              <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-4 py-2.5">
                <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-1)]">
                  <Wrench className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                  <span>
                    {selectedSkillId ? `Patches · ${selectedSkillId}` : 'Inline Remediation Patches'}
                  </span>
                </div>
                <span className="mono text-xs text-[var(--text-3)] tabular">
                  {visiblePatches.length} shown
                </span>
              </div>
              <div
                tabIndex={0}
                className="max-h-80 divide-y divide-[var(--line)] overflow-y-auto scroll-stable focus:outline-none"
              >
                {visiblePatches.length === 0 ? (
                  <div className="flex items-center gap-2 p-6 text-xs text-[var(--success)]">
                    <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>No remediation patches required for this selection.</span>
                  </div>
                ) : (
                  visiblePatches.map((patch, idx) => (
                    <div key={`${patch.stepId}-${patch.kind}-${idx}`} className="space-y-1.5 p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <StatusDot
                          tone={
                            patch.severity === 'critical'
                              ? 'danger'
                              : patch.severity === 'high'
                              ? 'warning'
                              : 'info'
                          }
                          label={patch.kind}
                          monoLabel
                        />
                        <CopyButton text={patch.after} label="Copy fix" />
                      </div>
                      <div className="mono text-[11px] text-[var(--text-3)]">
                        {patch.stepId}
                        {patch.lineNo ? ` · line ${patch.lineNo}` : ''}
                      </div>
                      <div className="space-y-1 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2 mono text-[11px]">
                        <div className="text-[var(--danger)]">- {patch.before}</div>
                        <div className="text-[var(--success)]">+ {patch.after}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

export function SkillGraphDiffPanel({
  diffLoading,
  diffResult,
  onRunDiff,
}: {
  diffLoading: boolean;
  diffResult: SkillDiffPayload | null;
  onRunDiff: (filename: string, markdown: string) => void;
}) {
  const [presetId, setPresetId] = useState<string>(DIFF_PRESETS[0].id);
  const [filename, setFilename] = useState<string>(DIFF_PRESETS[0].filename);
  const [markdown, setMarkdown] = useState<string>(DIFF_PRESETS[0].markdown);
  const [focusedDiffNode, setFocusedDiffNode] = useState<string | null>(null);

  const handleSelectPreset = (id: string) => {
    const preset = DIFF_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPresetId(preset.id);
    setFilename(preset.filename);
    setMarkdown(preset.markdown);
    setFocusedDiffNode(null);
    onRunDiff(preset.filename, preset.markdown);
  };

  return (
    <section aria-labelledby="heading-graph-diff" className="space-y-4">
      <div className="space-y-3 rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-1)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3
              id="heading-graph-diff"
              className="flex items-center gap-2 text-sm font-semibold text-[var(--text-1)]"
            >
              <GitCompare className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <span>
                Candidate SKILL.md Graph Diff (
                <code className="mono text-[var(--accent)]">:Added / :Removed / :Changed</code>)
              </span>
            </h3>
            <p className="mt-0.5 text-xs text-[var(--text-2)]">
              Diff any candidate <code className="mono">SKILL.md</code> against the live Relate store without mutating it.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {DIFF_PRESETS.map((preset) => {
              const active = presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`min-h-8 rounded-[var(--radius-input)] border px-3 py-1 text-xs transition-colors ${
                    active
                      ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] font-medium text-[var(--accent)]'
                      : 'border-[var(--line)] bg-transparent text-[var(--text-2)] hover:text-[var(--text-1)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="space-y-2 lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="diff-filename" className="text-xs font-medium text-[var(--text-2)]">
                Candidate SKILL.md
              </label>
              <input
                id="diff-filename"
                type="text"
                value={filename}
                onChange={(e) => setFilename(e.target.value)}
                className="min-w-0 max-w-[220px] rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1 mono text-xs text-[var(--text-1)]"
              />
            </div>
            <textarea
              aria-label="Candidate SKILL.md markdown"
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              rows={12}
              spellCheck={false}
              className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] p-3 mono text-xs leading-relaxed text-[var(--text-1)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              disabled={diffLoading || !markdown.trim()}
              onClick={() => {
                setFocusedDiffNode(null);
                onRunDiff(filename || 'candidate-skill.md', markdown);
              }}
              className="inline-flex min-h-9 w-full items-center justify-center gap-2 rounded-[var(--radius-input)] bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{diffLoading ? 'Computing Graph Diff…' : 'Compute Non-Mutating Graph Diff'}</span>
            </button>
          </div>

          <div className="space-y-3 lg:col-span-7">
            {diffResult ? (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2.5">
                    <div className="text-[11px] text-[var(--text-3)]">+ Added</div>
                    <div className="mono text-lg font-semibold text-[var(--accent)] tabular">
                      {diffResult.summary.nodesAdded}
                    </div>
                  </div>
                  <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2.5">
                    <div className="text-[11px] text-[var(--text-3)]">- Removed</div>
                    <div className="mono text-lg font-semibold text-[var(--danger)] tabular">
                      {diffResult.summary.nodesRemoved}
                    </div>
                  </div>
                  <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2.5">
                    <div className="text-[11px] text-[var(--text-3)]">~ Changed</div>
                    <div className="mono text-lg font-semibold text-[var(--warning)] tabular">
                      {diffResult.summary.nodesChanged}
                    </div>
                  </div>
                  <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2.5">
                    <div className="text-[11px] text-[var(--text-3)]">Token Delta</div>
                    <div className="mono text-lg font-semibold text-[var(--text-1)] tabular">
                      {diffResult.summary.tokenDelta >= 0
                        ? `+${diffResult.summary.tokenDelta}`
                        : diffResult.summary.tokenDelta}
                    </div>
                  </div>
                  <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2.5">
                    <div className="text-[11px] text-[var(--text-3)]">Warnings</div>
                    <div
                      className={`mono text-lg font-semibold tabular ${
                        diffResult.summary.contractWarnings > 0
                          ? 'text-[var(--danger)]'
                          : 'text-[var(--success)]'
                      }`}
                    >
                      {diffResult.summary.contractWarnings}
                    </div>
                  </div>
                </div>

                {diffResult.contractWarnings.length > 0 && (
                  <div
                    role="status"
                    className="space-y-1 rounded-[var(--radius-input)] border border-[var(--danger)]/40 bg-[var(--danger-tint)] p-3 text-xs text-[var(--text-1)]"
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--danger)]">
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Live Contract Warnings Detected Pre-Ingest</span>
                    </div>
                    {diffResult.contractWarnings.map((w, i) => (
                      <div key={`${w.stepId}-${w.flagId}-${i}`} className="mono text-[11px]">
                        [{w.severity}] {w.stepId} · {w.flagId}: {w.message}
                      </div>
                    ))}
                  </div>
                )}

                <CytoscapeGraph
                  title={`Graph Checkpoint Diff · ${diffResult.skillId}`}
                  nodes={diffResult.nodes}
                  edges={diffResult.edges}
                  layout="cose"
                  heightClass="h-[300px]"
                  legendRoles={[...DIFF_LEGEND]}
                  focusedNodeId={focusedDiffNode}
                  onSelectNode={(n: GraphNodeData | null) => setFocusedDiffNode(n?.id ?? null)}
                  emptyMessage="Run Graph Diff to visualize :Added, :Removed, and :Changed nodes."
                />
              </>
            ) : (
              <div className="flex h-full min-h-[300px] flex-col items-center justify-center gap-2 rounded-[var(--radius-card)] border border-dashed border-[var(--line-strong)] bg-[var(--surface-0)] p-6 text-center">
                <FileDiff className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />
                <p className="text-xs font-medium text-[var(--text-1)]">
                  Click &quot;Preview Fix on relate-cypher25-search.md&quot; or edit markdown to run Graph Diff
                </p>
                <p className="text-xs text-[var(--text-3)]">
                  Inspects step &amp; edge deltas plus live Flag contracts with zero store writes.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
