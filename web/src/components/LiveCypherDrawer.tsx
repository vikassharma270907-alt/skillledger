import { useEffect, useRef, useState } from 'react';
import { Terminal, TerminalSquare, Trash2, X } from 'lucide-react';
import { clearCypherRecords, useCypherRecords } from '../cypherStore';
import { CopyButton, StatusDot, TimingBreakdownBar } from './uiPrimitives';

interface LiveCypherDrawerProps {
  open: boolean;
  initialRecordId?: string;
  onClose: () => void;
  engineMode?: 'wasm' | 'api';
  onOpenInConsole?: (cypher: string, paramsJson: string) => void;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export function LiveCypherDrawer({
  open,
  initialRecordId,
  onClose,
  engineMode = 'wasm',
  onOpenInConsole,
}: LiveCypherDrawerProps) {
  const records = useCypherRecords();
  const [selectedId, setSelectedId] = useState(initialRecordId);
  const drawerRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const active =
    (selectedId ? records.find((r) => r.id === selectedId) : undefined) ?? records[0] ?? null;

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const tid = window.setTimeout(() => closeBtnRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(tid);
      previousFocusRef.current?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'Tab' && drawerRef.current) {
      const focusable = getFocusableElements(drawerRef.current);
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

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[1px]"
      onClick={onClose}
      role="presentation"
    >
      <aside
        ref={drawerRef}
        id="live-cypher-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Live Cypher Inspector"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="flex h-full w-full max-w-2xl flex-col border-l border-[var(--line)] bg-[var(--surface-1)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Terminal className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[var(--text-1)]">Live Cypher Inspector</h2>
            <span className="rounded border border-[var(--line)] bg-[var(--surface-2)] px-2 py-0.5 mono text-[11px] text-[var(--text-2)]">
              {records.length} {engineMode === 'api' ? 'API' : 'WASM'} calls
            </span>
          </div>

          <div className="flex items-center gap-2">
            {records.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearCypherRecords();
                  setSelectedId(undefined);
                }}
                aria-label="Clear query history"
                className="inline-flex min-h-7 items-center gap-1 rounded-[var(--radius-input)] border border-[var(--line)] px-2.5 py-1 text-xs text-[var(--text-2)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clear</span>
              </button>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="Close Live Cypher Inspector"
              className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] border border-[var(--line)] text-[var(--text-2)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        {records.length === 0 || !active ? (
          <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-[var(--text-3)]">
            Run any recall, audit, simulation, or console query to inspect live Cypher 25 statements
            and bound parameters.
          </div>
        ) : (
          <div className="flex flex-1 flex-col overflow-hidden">
            {/* Query history strip */}
            <div className="border-b border-[var(--line)] bg-[var(--surface-0)]/60 p-3">
              <div className="mb-2 text-xs font-medium text-[var(--text-2)]">
                Recent executions
              </div>
              <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto pr-1 scroll-stable">
                {records.map((rec) => {
                  const selected = rec.id === active.id;
                  return (
                    <button
                      key={rec.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setSelectedId(rec.id)}
                      className={`flex items-center justify-between gap-3 rounded-[var(--radius-input)] border px-3 py-2 text-left transition-colors duration-[var(--duration-fast)] ${
                        selected
                          ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] text-[var(--text-1)]'
                          : 'border-[var(--line)] bg-[var(--surface-1)] text-[var(--text-2)] hover:bg-[var(--surface-2)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="mono text-xs font-medium text-[var(--accent)]">
                            {rec.queryName}
                          </span>
                          <span className="mono text-[10px] text-[var(--text-2)]">{rec.mode}</span>
                        </div>
                        <div className="truncate text-xs text-[var(--text-2)]">{rec.label}</div>
                      </div>
                      <div className="shrink-0 text-right mono text-[11px]">
                        <div className="text-[var(--text-1)]">{rec.rowCount} rows</div>
                        <div className="text-[var(--text-2)]">{rec.elapsedMs.toFixed(1)} ms</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active Query Details */}
            <div className="flex-1 space-y-4 overflow-y-auto p-4 scroll-stable">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3">
                  <StatusDot
                    tone={active.error ? 'danger' : 'success'}
                    label={active.error ? 'Blocked / Error' : `${active.mode} OK`}
                  />
                  <span className="mono text-xs text-[var(--text-2)]">
                    {active.rowCount} rows · {active.elapsedMs.toFixed(2)} ms
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {onOpenInConsole && (
                    <button
                      type="button"
                      onClick={() => {
                        const cleaned = active.cypher
                          .replace(/^(?:(?:EXPLAIN|PROFILE)\s+)+/i, '')
                          .trim();
                        const pJson = JSON.stringify(active.params ?? {}, null, 2);
                        onOpenInConsole(cleaned, pJson);
                        onClose();
                      }}
                      className="inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--accent-border)] bg-[var(--accent-tint)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/20"
                    >
                      <TerminalSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Open in Console</span>
                    </button>
                  )}
                  <CopyButton text={active.cypher} label="Copy Cypher" />
                </div>
              </div>

              <TimingBreakdownBar
                parseMs={active.parseMs}
                planMs={active.planMs}
                executeMs={active.executeMs}
                planCache={active.planCache}
              />

              <div>
                <div className="mb-1.5 text-xs font-medium text-[var(--text-2)]">
                  Executed Cypher 25 Statement
                </div>
                <pre
                  tabIndex={0}
                  role="region"
                  aria-label="Executed Cypher 25 statement"
                  className="max-h-60 overflow-auto rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3 mono text-xs leading-relaxed text-[var(--text-1)]"
                >
                  {active.cypher}
                </pre>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-medium text-[var(--text-2)]">
                    Bound $params &amp; Wire Envelope
                  </span>
                </div>
                <pre
                  tabIndex={0}
                  role="region"
                  aria-label="Bound parameters and wire envelope"
                  className="max-h-56 overflow-auto rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3 mono text-xs leading-relaxed text-[var(--text-2)]"
                >
                  {JSON.stringify(
                    {
                      params: active.params,
                      row_count: active.rowCount,
                      elapsed_ms: Number(active.elapsedMs.toFixed(2)),
                      ...(typeof active.parseMs === 'number'
                        ? { parse_ms: Number(active.parseMs.toFixed(2)) }
                        : {}),
                      ...(typeof active.planMs === 'number'
                        ? { plan_ms: Number(active.planMs.toFixed(2)) }
                        : {}),
                      ...(typeof active.executeMs === 'number'
                        ? { execute_ms: Number(active.executeMs.toFixed(2)) }
                        : {}),
                      ...(active.planCache ? { planCache: active.planCache } : {}),
                      error: active.error ?? null,
                    },
                    (_key, val) =>
                      Array.isArray(val) && val.length > 12 && typeof val[0] === 'number'
                        ? `[Float32 x ${val.length}: ${val.slice(0, 4).join(', ')}, ...]`
                        : typeof val === 'bigint'
                        ? val.toString()
                        : val,
                    2
                  )}
                </pre>
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
