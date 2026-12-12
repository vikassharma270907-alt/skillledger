import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, FilePlus2, Lock, X } from 'lucide-react';

interface IngestModalProps {
  open: boolean;
  targetOrigin: string;
  onClose: () => void;
  onIngestTrace: (
    payload: {
      id: string;
      step_id: string;
      observed_status: 'PASS' | 'FAIL' | 'SKIP' | 'ERROR';
      command: string;
      notes: string;
      exit_code: number;
    },
    adminToken: string
  ) => Promise<{ trace_id: string; sha256: string }>;
  onIngestSkill: (
    filename: string,
    markdown: string,
    adminToken: string
  ) => Promise<{ skill_id: string; step_count: number; sha256: string }>;
}

const SAMPLE_SKILL_TEMPLATE = `---
id: custom-live-skill
name: Custom Live Skill
version: "1.0"
domain: custom
summary: Live-ingested skill compiled into Relate .rl graph.
status: active
updated_at: "2026-12-12T00:00:00Z"
---

## Step: custom-01-check
\`\`\`yaml
id: custom-01-check
title: Verify live SkillLedger health endpoint
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools: []
requires_flags: []
examples:
  - id: ex-custom-01
    title: Check API health
    command: "curl http://127.0.0.1:8000/api/health"
    expected_output: "ready"
    exit_code: 0
claims: []
conflicts_with: []
\`\`\`
### Instruction
Query the FastAPI health endpoint to confirm Relate store parity and 384-d embeddings.

### Done Criteria
Health returns HTTP 200 with status ready.
`;

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export function IngestModal({ open, targetOrigin, onClose, onIngestTrace, onIngestSkill }: IngestModalProps) {
  const [kind, setKind] = useState<'trace' | 'skill'>('trace');
  const [adminToken, setAdminToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [traceId, setTraceId] = useState(() => `tr-live-${Date.now().toString().slice(-6)}`);
  const [stepId, setStepId] = useState('rc25-01-open-store');
  const [observedStatus, setObservedStatus] = useState<'PASS' | 'FAIL' | 'SKIP' | 'ERROR'>('PASS');
  const [exitCode, setExitCode] = useState(0);
  const [command, setCommand] = useState('relate info --database data/skillledger.rl --json');
  const [notes, setNotes] = useState('Live trace submitted from SkillLedger Web UI.');

  const [filename, setFilename] = useState('custom-live-skill.md');
  const [markdown, setMarkdown] = useState(SAMPLE_SKILL_TEMPLATE);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const tokenInputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setTraceId(`tr-live-${Date.now().toString().slice(-6)}`);
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const tid = window.setTimeout(() => tokenInputRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(tid);
      setAdminToken('');
      setError(null);
      setSuccessMsg(null);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      if (kind === 'trace') {
        const res = await onIngestTrace(
          {
            id: traceId.trim(),
            step_id: stepId.trim(),
            observed_status: observedStatus,
            command,
            notes,
            exit_code: Number(exitCode),
          },
          adminToken.trim()
        );
        setSuccessMsg(
          `Ingested trace ${res.trace_id} · compacted SHA-256: ${res.sha256.slice(0, 12)}…`
        );
      } else {
        const res = await onIngestSkill(filename.trim(), markdown, adminToken.trim());
        setSuccessMsg(
          `Ingested skill ${res.skill_id} (${res.step_count} steps) · SHA-256: ${res.sha256.slice(0, 12)}…`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Live Relate Store Ingestion"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-[var(--radius-modal)] border border-[var(--line-strong)] bg-[var(--surface-1)] shadow-2xl scroll-stable"
      >
        <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-1)]">
            <FilePlus2 className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <h2>Live Relate Store Ingestion &amp; Compaction</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ingestion modal"
            className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] text-[var(--text-2)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-4 text-xs">
          <div className="flex items-center gap-2" role="group" aria-label="Ingestion payload type">
            <button
              type="button"
              aria-pressed={kind === 'trace'}
              onClick={() => setKind('trace')}
              className={`min-h-8 rounded-[var(--radius-input)] border px-3 py-1.5 font-medium transition-colors ${
                kind === 'trace'
                  ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] text-[var(--accent)]'
                  : 'border-[var(--line)] bg-[var(--surface-2)] text-[var(--text-2)]'
              }`}
            >
              Ingest TraceRun
            </button>
            <button
              type="button"
              aria-pressed={kind === 'skill'}
              onClick={() => setKind('skill')}
              className={`min-h-8 rounded-[var(--radius-input)] border px-3 py-1.5 font-medium transition-colors ${
                kind === 'skill'
                  ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] text-[var(--accent)]'
                  : 'border-[var(--line)] bg-[var(--surface-2)] text-[var(--text-2)]'
              }`}
            >
              Ingest Skill Markdown
            </button>
          </div>

          <div>
            <label
              htmlFor="ingest-admin-token"
              className="mb-1 flex items-center justify-between gap-1.5 text-[var(--text-2)]"
            >
              <span className="flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-[var(--warning)]" aria-hidden="true" />
                <span>Admin Bearer Token (</span>
                <code className="mono text-[var(--accent)]">SKILLLEDGER_ADMIN_TOKEN</code>
                <span>)</span>
              </span>
              <span className="mono text-[10px] text-[var(--text-3)]">Target: {targetOrigin}</span>
            </label>
            <input
              ref={tokenInputRef}
              id="ingest-admin-token"
              type="password"
              required
              autoComplete="off"
              value={adminToken}
              onChange={(e) => setAdminToken(e.target.value)}
              placeholder="Enter backend admin token"
              className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-3 py-2 mono text-[var(--text-1)]"
            />
          </div>

          {kind === 'trace' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="ingest-trace-id" className="mb-1 block text-[var(--text-2)]">
                  Trace ID
                </label>
                <input
                  id="ingest-trace-id"
                  type="text"
                  required
                  value={traceId}
                  onChange={(e) => setTraceId(e.target.value)}
                  className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1.5 mono text-[var(--text-1)]"
                />
              </div>
              <div>
                <label htmlFor="ingest-step-id" className="mb-1 block text-[var(--text-2)]">
                  Target Step ID
                </label>
                <input
                  id="ingest-step-id"
                  type="text"
                  required
                  value={stepId}
                  onChange={(e) => setStepId(e.target.value)}
                  className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1.5 mono text-[var(--text-1)]"
                />
              </div>
              <div>
                <label htmlFor="ingest-observed-status" className="mb-1 block text-[var(--text-2)]">
                  Observed Status
                </label>
                <select
                  id="ingest-observed-status"
                  value={observedStatus}
                  onChange={(e) =>
                    setObservedStatus(e.target.value as 'PASS' | 'FAIL' | 'SKIP' | 'ERROR')
                  }
                  className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1.5 mono text-[var(--text-1)]"
                >
                  <option value="PASS">PASS</option>
                  <option value="FAIL">FAIL</option>
                  <option value="SKIP">SKIP</option>
                  <option value="ERROR">ERROR</option>
                </select>
              </div>
              <div>
                <label htmlFor="ingest-exit-code" className="mb-1 block text-[var(--text-2)]">
                  Exit Code
                </label>
                <input
                  id="ingest-exit-code"
                  type="number"
                  min={-255}
                  max={65535}
                  value={Number.isFinite(exitCode) ? exitCode : 0}
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    setExitCode(Number.isNaN(parsed) ? 0 : Math.max(-255, Math.min(65535, parsed)));
                  }}
                  className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1.5 mono text-[var(--text-1)]"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="ingest-command" className="mb-1 block text-[var(--text-2)]">
                  Command
                </label>
                <input
                  id="ingest-command"
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1.5 mono text-[var(--text-1)]"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="ingest-notes" className="mb-1 block text-[var(--text-2)]">
                  Notes
                </label>
                <input
                  id="ingest-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1.5 text-[var(--text-1)]"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label htmlFor="ingest-skill-filename" className="mb-1 block text-[var(--text-2)]">
                  Skill Filename (slug .md)
                </label>
                <input
                  id="ingest-skill-filename"
                  type="text"
                  required
                  value={filename}
                  onChange={(e) => setFilename(e.target.value)}
                  className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1.5 mono text-[var(--text-1)]"
                />
              </div>
              <div>
                <label htmlFor="ingest-skill-markdown" className="mb-1 block text-[var(--text-2)]">
                  Skill Markdown (YAML frontmatter + ## Step:)
                </label>
                <textarea
                  id="ingest-skill-markdown"
                  rows={10}
                  required
                  value={markdown}
                  onChange={(e) => setMarkdown(e.target.value)}
                  className="w-full rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] p-2.5 mono text-[11px] text-[var(--text-1)]"
                />
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-[var(--radius-input)] border border-[var(--danger)]/40 bg-[var(--danger-tint)] px-3 py-2 mono text-[var(--danger)]"
            >
              {error}
            </div>
          )}
          {successMsg && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 rounded-[var(--radius-input)] border border-[var(--success)]/40 bg-[var(--success-tint)] px-3 py-2 mono text-[var(--success)]"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{successMsg}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-8 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-[var(--text-2)] hover:text-[var(--text-1)]"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={submitting || !adminToken.trim()}
              className="min-h-8 rounded-[var(--radius-input)] bg-[var(--accent)] px-4 py-1.5 font-semibold text-[var(--on-accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {submitting ? 'Rebuilding & Swapping…' : 'Ingest & Compact .rl'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
