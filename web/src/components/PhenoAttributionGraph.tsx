import { useMemo, useState } from 'react';
import { CheckCircle2, Sparkles } from 'lucide-react';
import type { StepRecallRow, TaskSubgraphPayload } from '../types';

interface PhenoAttributionGraphProps {
  taskQuery: string;
  result: TaskSubgraphPayload;
  focusedStepId?: string | null;
  onSelectStep?: (stepId: string | null) => void;
}

function truncateText(raw: string, maxLen: number): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

export function PhenoAttributionGraph({
  taskQuery,
  result,
  focusedStepId = null,
  onSelectStep,
}: PhenoAttributionGraphProps) {
  const [hoveredStepId, setHoveredStepId] = useState<string | null>(null);
  const activeStepId = hoveredStepId ?? focusedStepId;

  const {
    lanes,
    skills,
    svgHeight,
    corpusTokens,
    subgraphTokens,
    prunedTokens,
    savedPct,
  } = useMemo(() => {
    const steps = result.steps.slice(0, 8);
    const rowH = 56;
    const topPad = 48;
    const bottomPad = 24;
    const height = Math.max(250, topPad + steps.length * rowH + bottomPad);

    const skillGroups = new Map<string, { id: string; tokens: number; stepCount: number }>();
    for (const st of steps) {
      const prev = skillGroups.get(st.skillId) ?? { id: st.skillId, tokens: 0, stepCount: 0 };
      prev.tokens += st.tokenCost;
      prev.stepCount += 1;
      skillGroups.set(st.skillId, prev);
    }
    const skillList = Array.from(skillGroups.values());

    const maxScore = Math.max(0.01, ...steps.map((s) => (s.isSeed ? s.score : 0.015)));
    const computedLanes = steps.map((st, idx) => {
      const y = topPad + idx * rowH + 22;
      const hasWarningFlag = st.flags.some((f) => f.live_status !== 'active');
      const isDep = !st.isSeed;
      const weight = st.isSeed ? Math.max(1.8, (st.score / maxScore) * 4.5) : 1.5;
      const skillIdx = Math.max(0, skillList.findIndex((sk) => sk.id === st.skillId));
      return {
        step: st,
        y,
        weight,
        isDep,
        hasWarningFlag,
        skillIdx,
      };
    });

    const corpTok = Math.max(1, result.allCorpusFlatTokens);
    const subTok = Math.max(0, result.subgraphTokens);
    const pruned = Math.max(0, corpTok - subTok);
    const pct = Math.max(0, Math.round((1 - subTok / corpTok) * 100));

    return {
      lanes: computedLanes,
      skills: skillList,
      svgHeight: height,
      corpusTokens: corpTok,
      subgraphTokens: subTok,
      prunedTokens: pruned,
      savedPct: pct,
    };
  }, [result]);

  const queryY = svgHeight / 2;
  const col1X = 16;
  const col1W = 176;
  const col2X = 248;
  const col2W = 228;
  const col3X = 532;
  const col3W = 220;
  const col4X = 816;
  const col4W = 188;

  const skillPositions = useMemo(() => {
    const count = Math.max(1, skills.length);
    const usableH = svgHeight - 72;
    return skills.map((sk, idx) => ({
      ...sk,
      y: 48 + ((idx + 0.5) / count) * usableH,
    }));
  }, [skills, svgHeight]);

  return (
    <figure className="noir-card noir-grid-bg overflow-hidden rounded-[var(--radius-card)] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <figcaption className="flex items-center gap-2 text-sm font-semibold text-[var(--text-1)]">
            <Sparkles className="h-4 w-4 text-[var(--text-2)]" aria-hidden="true" />
            <span>Causal Subgraph Attribution Flow</span>
          </figcaption>
          <p className="mt-0.5 text-xs text-[var(--text-3)]">
            Every edge represents a live Relate Cypher 25 traversal: RRF hybrid seed recall →{' '}
            <code className="mono text-[var(--text-2)]">DEPENDS_ON*0..5</code> prerequisite closure → bound tools &amp; flags.
          </p>
        </div>

        {/* PhenoTrace-inspired Legend */}
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-2)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-[3px] w-4 rounded bg-[var(--text-1)]" />
            <span>RRF seed hit</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-[3px] w-4 rounded bg-[#71717a]" />
            <span>Prerequisite closure</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-[3px] w-4 rounded bg-[var(--warning)]" />
            <span>Flag drift / caution</span>
          </span>
        </div>
      </div>

      {/* PhenoTrace Mathematical Token Budget Replay Banner */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-1)]/90 px-3.5 py-2 mono text-xs">
        <div className="flex flex-wrap items-center gap-2 text-[var(--text-2)]">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" aria-hidden="true" />
          <span>
            corpus <strong className="text-[var(--text-1)]">{corpusTokens.toLocaleString()}</strong> tok
          </span>
          <span className="text-[var(--text-3)]">−</span>
          <span>
            pruned <strong className="text-[var(--text-1)]">{prunedTokens.toLocaleString()}</strong> tok
          </span>
          <span className="text-[var(--text-3)]">=</span>
          <span>
            recalled subgraph <strong className="text-[var(--text-1)]">{subgraphTokens.toLocaleString()}</strong> tok
          </span>
        </div>
        <span className="rounded-full border border-[var(--success)]/35 bg-[var(--success-tint)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--success)] tabular">
          {savedPct}% context saved ✓
        </span>
      </div>

      {/* 4-Column Animated SVG Flow Diagram */}
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 1020 ${svgHeight}`}
          className="min-w-[780px] w-full h-auto select-none"
          role="img"
          aria-label={`Attribution flow for ${taskQuery}`}
        >
          {/* Column Headers */}
          <text x={col1X} y={22} className="fill-[#84848e] text-[10px] font-semibold uppercase tracking-[0.08em]">
            1 · Task Query
          </text>
          <text x={col2X} y={22} className="fill-[#84848e] text-[10px] font-semibold uppercase tracking-[0.08em]">
            2 · Recalled Steps (Kahn Order)
          </text>
          <text x={col3X} y={22} className="fill-[#84848e] text-[10px] font-semibold uppercase tracking-[0.08em]">
            3 · Tools &amp; Flag Contracts
          </text>
          <text x={col4X} y={22} className="fill-[#84848e] text-[10px] font-semibold uppercase tracking-[0.08em]">
            4 · Target Skill
          </text>

          {/* Column 1 -> Column 2 Bezier Paths */}
          {lanes.map((lane) => {
            const st: StepRecallRow = lane.step;
            const x1 = col1X + col1W;
            const y1 = queryY;
            const x2 = col2X;
            const y2 = lane.y;
            const cx1 = x1 + (x2 - x1) * 0.45;
            const cx2 = x1 + (x2 - x1) * 0.55;
            const dimmed = Boolean(activeStepId && activeStepId !== st.stepId);
            const stroke = lane.hasWarningFlag
              ? '#fbbf24'
              : st.isSeed
              ? '#f4f4f5'
              : '#52525b';
            return (
              <g key={`e12-${st.stepId}`} style={{ opacity: dimmed ? 0.18 : 0.9, transition: 'opacity 150ms' }}>
                <path
                  d={`M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`}
                  pathLength={1}
                  className="pg-edge"
                  stroke={stroke}
                  strokeWidth={lane.weight}
                  strokeDasharray={lane.isDep ? '5 4' : undefined}
                />
                <text
                  x={x2 - 8}
                  y={y2 - 7}
                  textAnchor="end"
                  className="mono fill-[#a1a1aa] text-[9.5px]"
                  style={{ paintOrder: 'stroke', stroke: '#060607', strokeWidth: 4 }}
                >
                  {st.isSeed ? `rrf ${st.score.toFixed(3)}` : 'prereq'}
                </text>
              </g>
            );
          })}

          {/* Column 2 -> Column 3 Bezier Paths */}
          {lanes.map((lane) => {
            const st = lane.step;
            const x1 = col2X + col2W;
            const x2 = col3X;
            const y = lane.y;
            const dimmed = Boolean(activeStepId && activeStepId !== st.stepId);
            const stroke = lane.hasWarningFlag ? '#fbbf24' : '#71717a';
            return (
              <g key={`e23-${st.stepId}`} style={{ opacity: dimmed ? 0.18 : 0.85, transition: 'opacity 150ms' }}>
                <path
                  d={`M ${x1} ${y} L ${x2} ${y}`}
                  pathLength={1}
                  className="pg-edge"
                  stroke={stroke}
                  strokeWidth={1.6}
                />
              </g>
            );
          })}

          {/* Column 3 -> Column 4 Bezier Paths */}
          {lanes.map((lane) => {
            const st = lane.step;
            const targetSk = skillPositions[lane.skillIdx];
            if (!targetSk) return null;
            const x1 = col3X + col3W;
            const y1 = lane.y;
            const x2 = col4X;
            const y2 = targetSk.y;
            const cx1 = x1 + (x2 - x1) * 0.45;
            const cx2 = x1 + (x2 - x1) * 0.55;
            const dimmed = Boolean(activeStepId && activeStepId !== st.stepId);
            const stroke = lane.hasWarningFlag
              ? '#fbbf24'
              : st.isSeed
              ? '#e4e4e7'
              : '#52525b';
            return (
              <g key={`e34-${st.stepId}`} style={{ opacity: dimmed ? 0.18 : 0.9, transition: 'opacity 150ms' }}>
                <path
                  d={`M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`}
                  pathLength={1}
                  className="pg-edge"
                  stroke={stroke}
                  strokeWidth={Math.max(1.4, lane.weight * 0.85)}
                />
                <text
                  x={x1 + 8}
                  y={y1 - 7}
                  textAnchor="start"
                  className="mono fill-[#a1a1aa] text-[9.5px]"
                  style={{ paintOrder: 'stroke', stroke: '#060607', strokeWidth: 4 }}
                >
                  +{st.tokenCost}t
                </text>
              </g>
            );
          })}

          {/* Column 1 Node: Task Query */}
          <g className="pg-node">
            <rect
              x={col1X}
              y={queryY - 30}
              width={col1W}
              height={60}
              rx={8}
              fill="#16161a"
              stroke="#f4f4f5"
              strokeOpacity={0.5}
              strokeWidth={1.5}
            />
            <text x={col1X + 12} y={queryY - 8} className="fill-[#a1a1aa] text-[10px] mono">
              HYBRID RRF + GRAPH
            </text>
            <text x={col1X + 12} y={queryY + 11} className="fill-[#f4f4f5] text-[12px] font-semibold">
              {truncateText(taskQuery, 22)}
            </text>
          </g>

          {/* Column 2 Nodes: Recalled Steps */}
          {lanes.map((lane) => {
            const st = lane.step;
            const isActive = activeStepId === st.stepId;
            const dimmed = Boolean(activeStepId && !isActive);
            const fill = st.isSeed ? '#1a1a1f' : '#0e0e11';
            const stroke = isActive
              ? '#ffffff'
              : lane.hasWarningFlag
              ? '#fbbf24'
              : st.isSeed
              ? '#d4d4d8'
              : '#3f3f46';

            return (
              <g
                key={`n2-${st.stepId}`}
                className="pg-node cursor-pointer"
                style={{ opacity: dimmed ? 0.3 : 1, transition: 'opacity 150ms' }}
                onMouseEnter={() => setHoveredStepId(st.stepId)}
                onMouseLeave={() => setHoveredStepId(null)}
                onClick={() => onSelectStep?.(focusedStepId === st.stepId ? null : st.stepId)}
              >
                <rect
                  x={col2X}
                  y={lane.y - 20}
                  width={col2W}
                  height={40}
                  rx={6}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={isActive ? 2 : 1.2}
                />
                <text x={col2X + 10} y={lane.y - 3} className="fill-[#f4f4f5] text-[11.5px] font-semibold">
                  #{st.topoOrder} {truncateText(st.title, 24)}
                </text>
                <text x={col2X + 10} y={lane.y + 12} className="mono fill-[#84848e] text-[10px]">
                  {st.stepId} · {st.isSeed ? `seed` : `prereq`}
                </text>
              </g>
            );
          })}

          {/* Column 3 Nodes: Tools & Flags Contract */}
          {lanes.map((lane) => {
            const st = lane.step;
            const isActive = activeStepId === st.stepId;
            const dimmed = Boolean(activeStepId && !isActive);
            const toolLabel = st.tools[0]
              ? `${st.tools[0].binary} ${st.tools[0].subcommand}`.trim()
              : 'No external binary';
            const flagLabel = st.flags[0]
              ? `${st.flags[0].name} (${st.flags[0].live_status})`
              : `${st.flags.length} bound flags`;
            const stroke = lane.hasWarningFlag ? '#fbbf24' : '#3f3f46';
            const fill = lane.hasWarningFlag ? 'rgba(251, 191, 36, 0.08)' : '#121215';

            return (
              <g
                key={`n3-${st.stepId}`}
                className="pg-node cursor-pointer"
                style={{ opacity: dimmed ? 0.3 : 1, transition: 'opacity 150ms' }}
                onMouseEnter={() => setHoveredStepId(st.stepId)}
                onMouseLeave={() => setHoveredStepId(null)}
                onClick={() => onSelectStep?.(focusedStepId === st.stepId ? null : st.stepId)}
              >
                <rect
                  x={col3X}
                  y={lane.y - 20}
                  width={col3W}
                  height={40}
                  rx={6}
                  fill={fill}
                  stroke={stroke}
                  strokeDasharray={lane.hasWarningFlag ? '4 3' : undefined}
                  strokeWidth={1.2}
                />
                <text
                  x={col3X + 10}
                  y={lane.y - 3}
                  className={`mono text-[11px] font-medium ${
                    lane.hasWarningFlag ? 'fill-[#fbbf24]' : 'fill-[#e4e4e7]'
                  }`}
                >
                  {truncateText(toolLabel, 26)}
                </text>
                <text x={col3X + 10} y={lane.y + 12} className="mono fill-[#84848e] text-[10px]">
                  {truncateText(flagLabel, 28)}
                </text>
              </g>
            );
          })}

          {/* Column 4 Nodes: Target Skills */}
          {skillPositions.map((sk) => (
            <g key={`n4-${sk.id}`} className="pg-node">
              <rect
                x={col4X}
                y={sk.y - 26}
                width={col4W}
                height={52}
                rx={8}
                fill="#f4f4f5"
                stroke="#ffffff"
                strokeWidth={1.5}
              />
              <text x={col4X + 12} y={sk.y - 5} className="fill-[#09090b] text-[12px] font-bold">
                {truncateText(sk.id, 21)}
              </text>
              <text x={col4X + 12} y={sk.y + 13} className="mono fill-[#3f3f46] text-[10.5px] font-semibold">
                {sk.stepCount} steps · {sk.tokens} tok
              </text>
            </g>
          ))}
        </svg>
      </div>
    </figure>
  );
}
