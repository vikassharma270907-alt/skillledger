import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  FlaskConical,
  GitBranch,
  GitCompare,
  Search,
  ShieldCheck,
  Terminal,
  TerminalSquare,
  X,
} from 'lucide-react';
import type { SampleTaskEntry } from '../types';
import type { ActiveFlagOption } from './Tab3WhatIf';

export type WorkspaceTabKey = 'subgraph' | 'why' | 'audit' | 'whatif' | 'diff' | 'console';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  engineMode?: 'wasm' | 'api';
  sampleTasks: SampleTaskEntry[];
  flagOptions: ActiveFlagOption[];
  onSwitchTab: (tab: WorkspaceTabKey) => void;
  onRunTask: (task: SampleTaskEntry) => void;
  onRunAudit: () => void;
  onRunWhatIf: (flagId: string) => void;
  onRunXRay?: () => void;
  onRunBitemporalPreset: (iso: string) => void;
  onToggleInspector: () => void;
  onOpenJudgeProof?: () => void;
}

interface PaletteCommand {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  shortcut?: string;
  icon: typeof GitBranch;
  run: () => void;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export function CommandPalette({
  open,
  onClose,
  engineMode = 'wasm',
  sampleTasks,
  flagOptions,
  onSwitchTab,
  onRunTask,
  onRunAudit,
  onRunWhatIf,
  onRunXRay,
  onRunBitemporalPreset,
  onToggleInspector,
  onOpenJudgeProof,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const skipRestoreRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    skipRestoreRef.current = false;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery('');
    setActiveIdx(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => {
      window.clearTimeout(id);
      if (!skipRestoreRef.current) {
        previousFocusRef.current?.focus?.();
      }
    };
  }, [open]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const items: PaletteCommand[] = [
      {
        id: 'nav-subgraph',
        group: 'Navigation',
        title: 'Task Subgraph Loader',
        subtitle: 'Hybrid RRF vector + fulltext recall & topological DAG',
        shortcut: 'Alt+1',
        icon: GitBranch,
        run: () => onSwitchTab('subgraph'),
      },
      {
        id: 'nav-why',
        group: 'Navigation',
        title: 'Why & Attribution Flow',
        subtitle: '4-column SVG causal flow, TOON/MD packets & Skill X-Ray',
        shortcut: 'Alt+2',
        icon: GitCompare,
        run: () => onSwitchTab('why'),
      },
      {
        id: 'nav-audit',
        group: 'Navigation',
        title: 'Drift & Contradictions',
        subtitle: 'Inspect q02–q04 flag contracts, trace fails & conflicts',
        shortcut: 'Alt+3',
        icon: AlertTriangle,
        run: () => onSwitchTab('audit'),
      },
      {
        id: 'nav-whatif',
        group: 'Navigation',
        title: 'What-If Simulator',
        subtitle: `Simulate flag removal inside rolled-back ${engineMode === 'api' ? 'FastAPI' : 'WASM'} TX`,
        shortcut: 'Alt+4',
        icon: FlaskConical,
        run: () => onSwitchTab('whatif'),
      },
      {
        id: 'nav-diff',
        group: 'Navigation',
        title: 'Graph Diff & X-Ray',
        subtitle: 'Per-skill health matrix & non-mutating SKILL.md diff',
        shortcut: 'Alt+5',
        icon: GitCompare,
        run: () => onSwitchTab('diff'),
      },
      {
        id: 'nav-console',
        group: 'Navigation',
        title: 'Cypher Console & Time-Travel',
        subtitle: 'Read-only Cypher 25, EXPLAIN/PROFILE & bi-temporal audit',
        shortcut: 'Alt+6',
        icon: TerminalSquare,
        run: () => onSwitchTab('console'),
      },
      ...(onOpenJudgeProof
        ? [
            {
              id: 'act-judge-proof',
              group: 'Actions',
              title: 'Run Judge 60s Live Proof',
              subtitle: 'Execute 5 end-to-end Cypher 25 checks live on active engine',
              icon: ShieldCheck,
              run: () => onOpenJudgeProof(),
            } as PaletteCommand,
          ]
        : []),
      {
        id: 'act-xray',
        group: 'Actions',
        title: 'Refresh Skill X-Ray & Patches',
        subtitle: 'Recompute per-skill health scores and remediation patches',
        icon: GitCompare,
        run: () => {
          onSwitchTab('diff');
          onRunXRay?.();
        },
      },
      {
        id: 'act-inspector',
        group: 'Actions',
        title: 'Toggle Live Cypher Inspector',
        subtitle: 'Inspect executed Cypher 25 queries, $params & timings',
        shortcut: '⌘J',
        icon: Terminal,
        run: () => onToggleInspector(),
      },
      {
        id: 'act-audit',
        group: 'Actions',
        title: 'Re-run Structural Drift Audit (q02–q04)',
        subtitle: 'Execute deterministic contract & trace checks',
        icon: AlertTriangle,
        run: () => {
          onSwitchTab('audit');
          onRunAudit();
        },
      },
      {
        id: 'act-bitemp-stale',
        group: 'Time-Travel',
        title: 'Inspect Bi-Temporal Stale Belief Window (Nov 20)',
        subtitle: 'Compare valid time vs transaction record time at 2026-11-20',
        icon: Clock,
        run: () => {
          onSwitchTab('console');
          onRunBitemporalPreset('2026-11-20T00:00:00Z');
        },
      },
    ];

    for (const task of sampleTasks) {
      items.push({
        id: `task-${task.id}`,
        group: 'Sample Coding Tasks',
        title: `[${task.id}] ${task.query}`,
        subtitle: 'Load minimal topological subgraph via q01',
        icon: GitBranch,
        run: () => {
          onSwitchTab('subgraph');
          onRunTask(task);
        },
      });
    }

    for (const flag of flagOptions.slice(0, 12)) {
      items.push({
        id: `flag-${flag.id}`,
        group: 'What-If Flag Simulations',
        title: `Simulate removing ${flag.name}`,
        subtitle: `${flag.toolId} · ${flag.id} (${flag.liveStatus})`,
        icon: FlaskConical,
        run: () => {
          onSwitchTab('whatif');
          onRunWhatIf(flag.id);
        },
      });
    }

    return items;
  }, [
    engineMode,
    flagOptions,
    onOpenJudgeProof,
    onRunAudit,
    onRunBitemporalPreset,
    onRunTask,
    onRunWhatIf,
    onRunXRay,
    onSwitchTab,
    onToggleInspector,
    sampleTasks,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands.slice(0, 16);
    return commands
      .filter(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          (c.subtitle && c.subtitle.toLowerCase().includes(q)) ||
          c.group.toLowerCase().includes(q)
      )
      .slice(0, 18);
  }, [commands, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, open]);

  if (!open) return null;

  const activeCmd = filtered[activeIdx];
  const activeOptionId = activeCmd ? `palette-opt-${activeCmd.id}` : undefined;

  const handleDialogKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'Tab' && dialogRef.current) {
      const focusable = getFocusableElements(dialogRef.current);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((prev) =>
        filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0
      );
      return;
    }
    if (e.key === 'Enter' && activeCmd) {
      e.preventDefault();
      skipRestoreRef.current = true;
      activeCmd.run();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 px-4 pt-[10vh] backdrop-blur-[2px]"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleDialogKeyDown}
        className="w-full max-w-xl overflow-hidden rounded-[var(--radius-modal)] border border-[var(--line-strong)] bg-[var(--surface-2)] shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--line)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--text-3)]" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={filtered.length > 0}
            aria-controls="palette-listbox"
            aria-activedescendant={activeOptionId}
            aria-label="Filter commands"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Jump to workspace, sample coding task, or flag simulation…"
            className="min-w-0 flex-1 rounded-[var(--radius-input)] bg-transparent px-1 py-0.5 text-sm text-[var(--text-1)] placeholder:text-[var(--text-3)]"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="sr-only" aria-live="polite">
          {filtered.length} command{filtered.length === 1 ? '' : 's'} available
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2 scroll-stable">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-[var(--text-3)]">
              No matching workspaces, tasks, or flags.
            </div>
          ) : (
            <ul
              ref={listRef}
              id="palette-listbox"
              role="listbox"
              aria-label="Available commands"
              className="space-y-1"
            >
              {filtered.map((cmd, idx) => {
                const Icon = cmd.icon;
                const active = idx === activeIdx;
                return (
                  <li
                    key={cmd.id}
                    id={`palette-opt-${cmd.id}`}
                    data-idx={idx}
                    role="option"
                    aria-selected={active}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      skipRestoreRef.current = true;
                      cmd.run();
                      onClose();
                    }}
                    className={`flex cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-input)] px-3 py-2 text-left transition-colors duration-[var(--duration-fast)] ${
                      active
                        ? 'bg-[var(--accent-tint)] text-[var(--text-1)]'
                        : 'text-[var(--text-2)] hover:bg-[var(--surface-3)]/50'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          active ? 'text-[var(--accent)]' : 'text-[var(--text-3)]'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-[var(--text-1)]">
                          {cmd.title}
                        </div>
                        {cmd.subtitle && (
                          <div className="truncate text-xs text-[var(--text-2)]">
                            {cmd.subtitle}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-[11px] text-[var(--text-2)]">{cmd.group}</span>
                      {cmd.shortcut && (
                        <kbd className="rounded border border-[var(--line-strong)] bg-[var(--surface-1)] px-1.5 py-0.5 mono text-[10px] text-[var(--text-2)]">
                          {cmd.shortcut}
                        </kbd>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--line)] bg-[var(--surface-1)] px-4 py-2 text-[11px] text-[var(--text-3)]">
          <span>↑↓ Navigate · Enter Run · Esc Close</span>
          <span className="mono">{filtered.length} commands</span>
        </div>
      </div>
    </div>
  );
}
