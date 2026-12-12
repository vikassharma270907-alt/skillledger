import { useEffect, useRef } from 'react';
import { CheckCircle2, Play, RefreshCw, ShieldCheck, X, XCircle } from 'lucide-react';
import type { JudgeSelfCheckReport } from '../types';
import type { WorkspaceTabKey } from './CommandPalette';
import { CopyButton, StatusDot } from './uiPrimitives';

interface JudgeProofModalProps {
  open: boolean;
  onClose: () => void;
  running: boolean;
  report: JudgeSelfCheckReport | null;
  error: string | null;
  engineMode: 'wasm' | 'api';
  onRunProof: () => void;
  onJumpToTab: (tab: WorkspaceTabKey) => void;
}

const CHECK_TAB_MAP: Record<string, { tab: WorkspaceTabKey; label: string }> = {
  'recall-toon': { tab: 'subgraph', label: 'Open Task Subgraph' },
  'audit-xray': { tab: 'audit', label: 'Open Drift & X-Ray' },
  'whatif-rollback': { tab: 'whatif', label: 'Open What-If TX' },
  'readonly-guard': { tab: 'console', label: 'Open Cypher Console' },
  'bitemporal-gap': { tab: 'console', label: 'Open Time-Travel' },
};

export function JudgeProofModal({
  open,
  onClose,
  running,
  report,
  error,
  engineMode,
  onRunProof,
  onJumpToTab,
}: JudgeProofModalProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Judge 60s Live Proof"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-[var(--radius-modal)] border border-[var(--line-strong)] bg-[var(--surface-1)] shadow-2xl scroll-stable"
      >
        <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-1)]">
                Judge 60s Live Proof Suite
              </h2>
              <p className="text-[11px] text-[var(--text-3)]">
                Executes all 5 deterministic Relate v1.6.0 proofs live on the{' '}
                {engineMode === 'api' ? 'FastAPI' : 'in-browser WASM'} store.
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close Judge 60s Live Proof"
            className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] text-[var(--text-2)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-0)] p-3">
            <div className="flex items-center gap-3">
              {report ? (
                <StatusDot
                  tone={report.allPassed ? 'success' : 'danger'}
                  label={
                    report.allPassed
                      ? `5 / 5 checks verified (${report.totalElapsedMs.toFixed(0)} ms)`
                      : 'Some checks reported issues'
                  }
                  monoLabel
                />
              ) : (
                <StatusDot
                  tone={running ? 'warning' : 'neutral'}
                  label={running ? 'Executing live Cypher 25 checks…' : 'Ready to verify'}
                  monoLabel
                />
              )}
            </div>
            <div className="flex items-center gap-2">
              {report && (
                <CopyButton
                  text={JSON.stringify(report, null, 2)}
                  label="Copy Report"
                />
              )}
              <button
                type="button"
                disabled={running}
                onClick={onRunProof}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--on-accent)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {running ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{running ? 'Verifying…' : report ? 'Re-run Proof' : 'Run Live Proof'}</span>
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-[var(--radius-input)] border border-[var(--danger)]/50 bg-[var(--danger-tint)] p-3 mono text-xs text-[var(--danger)]"
            >
              {error}
            </div>
          )}

          {report && (
            <ol className="space-y-2.5">
              {report.checks.map((chk, idx) => {
                const target = CHECK_TAB_MAP[chk.id];
                return (
                  <li
                    key={chk.id}
                    className={`rounded-[var(--radius-card)] border p-3 text-xs ${
                      chk.passed
                        ? 'border-[var(--success)]/35 bg-[var(--success-tint)]'
                        : 'border-[var(--danger)]/45 bg-[var(--danger-tint)]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-semibold text-[var(--text-1)]">
                        {chk.passed ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" aria-hidden="true" />
                        ) : (
                          <XCircle className="h-4 w-4 shrink-0 text-[var(--danger)]" aria-hidden="true" />
                        )}
                        <span>
                          {idx + 1}. {chk.label}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="mono text-[11px] text-[var(--text-2)] tabular">
                          {chk.elapsedMs.toFixed(1)} ms
                        </span>
                        {target && (
                          <button
                            type="button"
                            onClick={() => {
                              onJumpToTab(target.tab);
                              onClose();
                            }}
                            className="rounded border border-[var(--line-strong)] bg-[var(--surface-1)] px-2 py-0.5 text-[11px] text-[var(--text-1)] hover:border-[var(--accent-border)]"
                          >
                            {target.label}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="mt-1.5 pl-6 mono text-[11px] text-[var(--text-2)]">
                      {chk.evidence}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
