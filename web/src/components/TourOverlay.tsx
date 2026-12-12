import { ArrowLeft, ArrowRight, Compass, Play, X } from 'lucide-react';
import type { WorkspaceTabKey } from './CommandPalette';

export interface TourStep {
  tab: WorkspaceTabKey;
  title: string;
  body: string;
  actionLabel?: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    tab: 'subgraph',
    title: '1 · Hybrid RRF Recall & Task Subgraph',
    body: 'Pick a published coding task or type a keyword. Relate combines 384-d cosine vector search + fulltext SEARCH with Kahn topological ordering to prune up to 80–90% of flat markdown tokens.',
    actionLabel: 'Recall Sample Task',
  },
  {
    tab: 'why',
    title: '2 · Causal Attribution & Prompt Packet',
    body: 'Inspect the 4-column SVG attribution flow from Query → RRF Seeds → Tools/Flags → Target Skill, compile minimal TOON/Markdown/Wikilink packets, and review Skill X-Ray health scores.',
  },
  {
    tab: 'audit',
    title: '3 · Drift, Contradictions & Conflicts',
    body: 'Queries q02–q04 deterministically surface deprecated/removed flag syntax, PASS→FAIL live trace contradictions, coverage gaps, and cross-skill CONFLICTS_WITH edges.',
  },
  {
    tab: 'whatif',
    title: '4 · Zero-Mutation What-If Simulator',
    body: 'Simulate removing any CLI flag inside an explicit Relate transaction (begin → SET → q05 → rollback) and verify before/after store SHA-256 invariance.',
    actionLabel: 'Run Sample Simulation',
  },
  {
    tab: 'console',
    title: '5 · Read-Only Cypher 25 & Time-Travel',
    body: 'Run Cypher 25 queries with EXPLAIN/PROFILE plan trees, Graph/Table views, and Bi-Temporal audit comparing actual valid time vs agent belief before late corrections.',
  },
];

interface TourOverlayProps {
  open: boolean;
  stepIndex: number;
  onStepChange: (nextIdx: number) => void;
  onRunStepAction: (stepIndex: number) => void;
  onStartAutoDemo: () => void;
  autoDemoRunning: boolean;
  onClose: () => void;
}

export function TourOverlay({
  open,
  stepIndex,
  onStepChange,
  onRunStepAction,
  onStartAutoDemo,
  autoDemoRunning,
  onClose,
}: TourOverlayProps) {
  if (!open) return null;

  const step = TOUR_STEPS[stepIndex] ?? TOUR_STEPS[0];
  const progressPct = ((stepIndex + 1) / TOUR_STEPS.length) * 100;

  return (
    <aside
      role="dialog"
      aria-label="Guided workspace tour"
      className="fixed right-4 bottom-4 z-40 w-[348px] max-w-[calc(100vw-2rem)] rounded-[var(--radius-modal)] border border-[var(--line-strong)] bg-[var(--surface-2)] p-4 shadow-2xl"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-1)]">
          <Compass className="h-4 w-4 text-[var(--text-2)]" aria-hidden="true" />
          <span>
            Tour · Step {stepIndex + 1} of {TOUR_STEPS.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close guided tour"
          className="inline-flex min-h-6 min-w-6 items-center justify-center rounded text-[var(--text-3)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Thin progress bar */}
      <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-[var(--surface-0)]">
        <div
          className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <h3 className="mt-3 text-sm font-semibold text-[var(--text-1)]">{step.title}</h3>
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-2)]">{step.body}</p>

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {step.actionLabel && (
            <button
              type="button"
              onClick={() => onRunStepAction(stepIndex)}
              className="noir-press inline-flex min-h-7 items-center gap-1 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-1)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-1)] hover:border-[var(--accent-border)]"
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              <span>{step.actionLabel}</span>
            </button>
          )}
          <button
            type="button"
            disabled={autoDemoRunning}
            onClick={onStartAutoDemo}
            className="noir-press inline-flex min-h-7 items-center gap-1 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] px-2 py-1 text-[11px] text-[var(--text-2)] hover:text-[var(--text-1)] disabled:opacity-50"
          >
            <span>{autoDemoRunning ? 'Demo running…' : 'Auto-demo'}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={stepIndex === 0}
            onClick={() => onStepChange(stepIndex - 1)}
            aria-label="Previous tour step"
            className="noir-press inline-flex min-h-7 items-center gap-1 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)] px-2 py-1 text-xs text-[var(--text-2)] hover:text-[var(--text-1)] disabled:opacity-40"
          >
            <ArrowLeft className="h-3 w-3" aria-hidden="true" />
          </button>
          {stepIndex < TOUR_STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() => onStepChange(stepIndex + 1)}
              className="noir-press inline-flex min-h-7 items-center gap-1 rounded-[var(--radius-input)] bg-[var(--accent)] px-2.5 py-1 text-xs font-semibold text-[var(--on-accent)] hover:bg-[var(--accent-hover)]"
            >
              <span>Next</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="noir-press inline-flex min-h-7 items-center rounded-[var(--radius-input)] bg-[var(--accent)] px-2.5 py-1 text-xs font-semibold text-[var(--on-accent)] hover:bg-[var(--accent-hover)]"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
