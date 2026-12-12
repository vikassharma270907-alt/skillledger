import { Fragment, useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

/**
 * Safely renders inline backtick code spans (e.g. `--read-only`) as styled <code> chips
 * without exposing raw Markdown syntax in the UI.
 */
export function InlineCodeText({ text }: { text: string }) {
  if (!text) return null;
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((part, idx) => {
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return (
            <code
              key={idx}
              className="mx-0.5 rounded bg-[var(--surface-2)] border border-[var(--line)] px-1.5 py-0.5 mono text-[0.88em] text-[var(--text-1)]"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        return <Fragment key={idx}>{part}</Fragment>;
      })}
    </>
  );
}

interface CopyButtonProps {
  text: string;
  label?: string;
  className?: string;
}

export function CopyButton({ text, label = 'Copy', className = '' }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={copied ? `${label} copied` : `${label} to clipboard`}
      className={`relative inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-2)] px-2.5 py-1 text-xs font-medium text-[var(--text-2)] transition-colors duration-[var(--duration-fast)] hover:border-[var(--accent-border)] hover:text-[var(--text-1)] active:scale-[0.98] ${className}`}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span>{copied ? 'Copied' : label}</span>
      <span className="sr-only" aria-live="polite">
        {copied ? 'Copied to clipboard' : ''}
      </span>
    </button>
  );
}

export type SemanticTone = 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'neutral';

const TONE_DOT_COLORS: Record<SemanticTone, string> = {
  accent: 'var(--accent)',
  success: 'var(--success)',
  warning: 'var(--warning)',
  danger: 'var(--danger)',
  info: 'var(--info)',
  neutral: 'var(--text-3)',
};

export function StatusDot({
  tone = 'neutral',
  label,
  monoLabel = false,
}: {
  tone?: SemanticTone;
  label: string;
  monoLabel?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-2)]">
      <span
        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: TONE_DOT_COLORS[tone] }}
        aria-hidden="true"
      />
      <span className={monoLabel ? 'mono' : ''}>{label}</span>
    </span>
  );
}

export function PanelSkeleton({ rows = 5, heightClass = 'h-64' }: { rows?: number; heightClass?: string }) {
  return (
    <div
      className={`noir-card rounded-[var(--radius-card)] p-4 ${heightClass} flex flex-col gap-3`}
      aria-busy="true"
      aria-label="Loading panel"
    >
      <div className="noir-skeleton h-4 w-44 motion-reduce:animate-none" />
      <div className="space-y-2.5 flex-1">
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={idx}
            className="noir-skeleton h-8 motion-reduce:animate-none"
            style={{ width: `${94 - ((idx * 11) % 28)}%` }}
          />
        ))}
      </div>
    </div>
  );
}

interface TimingBreakdownBarProps {
  parseMs?: number;
  planMs?: number;
  executeMs?: number;
  planCache?: string;
}

export function TimingBreakdownBar({
  parseMs,
  planMs,
  executeMs,
  planCache,
}: TimingBreakdownBarProps) {
  const hasTiming =
    typeof parseMs === 'number' || typeof planMs === 'number' || typeof executeMs === 'number';
  if (!hasTiming && !planCache) return null;

  const p = typeof parseMs === 'number' && Number.isFinite(parseMs) ? Math.max(0, parseMs) : 0;
  const pl = typeof planMs === 'number' && Number.isFinite(planMs) ? Math.max(0, planMs) : 0;
  const ex = typeof executeMs === 'number' && Number.isFinite(executeMs) ? Math.max(0, executeMs) : 0;
  const total = p + pl + ex;

  const pPct = total > 0 ? (p / total) * 100 : 0;
  const plPct = total > 0 ? (pl / total) * 100 : 0;
  const exPct = total > 0 ? (ex / total) * 100 : 0;

  return (
    <div className="space-y-1.5 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)]/80 px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2 mono text-[11px] tabular">
        <div className="flex flex-wrap items-center gap-3 text-[var(--text-2)]">
          {typeof parseMs === 'number' && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[var(--info)]" aria-hidden="true" />
              <span>parse {p.toFixed(2)}ms</span>
            </span>
          )}
          {typeof planMs === 'number' && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[var(--warning)]" aria-hidden="true" />
              <span>plan {pl.toFixed(2)}ms</span>
            </span>
          )}
          {typeof executeMs === 'number' && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[var(--accent)]" aria-hidden="true" />
              <span>exec {ex.toFixed(2)}ms</span>
            </span>
          )}
        </div>
        {planCache && (
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
              /hit/i.test(planCache)
                ? 'border-[var(--success)]/40 bg-[var(--success-tint)] text-[var(--success)]'
                : 'border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--text-2)]'
            }`}
          >
            planCache: {planCache}
          </span>
        )}
      </div>
      {total > 0 && (
        <div
          className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]"
          role="img"
          aria-label={`Query timing split: parse ${p.toFixed(2)}ms, plan ${pl.toFixed(2)}ms, execute ${ex.toFixed(2)}ms`}
        >
          {pPct > 0 && (
            <div
              className="h-full bg-[var(--info)]"
              style={{ width: `${Math.max(2, pPct)}%` }}
              title={`Parse: ${p.toFixed(2)} ms`}
            />
          )}
          {plPct > 0 && (
            <div
              className="h-full bg-[var(--warning)]"
              style={{ width: `${Math.max(2, plPct)}%` }}
              title={`Plan: ${pl.toFixed(2)} ms`}
            />
          )}
          {exPct > 0 && (
            <div
              className="h-full bg-[var(--accent)]"
              style={{ width: `${Math.max(2, exPct)}%` }}
              title={`Execute: ${ex.toFixed(2)} ms`}
            />
          )}
        </div>
      )}
    </div>
  );
}
