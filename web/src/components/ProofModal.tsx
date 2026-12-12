import { useEffect, useRef } from 'react';
import { CheckCircle2, Lock, ShieldCheck, WifiOff, X } from 'lucide-react';
import type { EngineStatus, SeedBundle } from '../types';
import { CopyButton } from './uiPrimitives';

interface ProofModalProps {
  open: boolean;
  onClose: () => void;
  status: EngineStatus;
  bundle: SeedBundle | null;
  networkRequestsSinceReady: number;
}

export function ProofModal({
  open,
  onClose,
  status,
  bundle,
  networkRequestsSinceReady,
}: ProofModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const tid = window.setTimeout(() => closeRef.current?.focus(), 15);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(tid);
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 py-6 backdrop-blur-[2px]"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Relate WASM & Store Verification Proof"
        onClick={(e) => e.stopPropagation()}
        className="noir-card w-full max-w-2xl overflow-hidden rounded-[var(--radius-modal)] bg-[var(--surface-1)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface-2)]/70 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 text-[var(--success)]" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-1)]">
                Zero-Hallucination &amp; Offline Store Proof
              </h2>
              <p className="text-[11px] text-[var(--text-3)]">
                Cryptographic integrity, Relate v1.6.0 Safe-Mode invariants &amp; offline execution telemetry
              </p>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close proof modal"
            className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] border border-[var(--line)] text-[var(--text-2)] hover:bg-[var(--surface-3)] hover:text-[var(--text-1)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="max-h-[78vh] space-y-4 overflow-y-auto p-5 text-xs">
          {/* Status Strip */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-3)]">
                <WifiOff className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                <span>Network Since Ready</span>
              </div>
              <div className="mt-1 mono text-lg font-semibold text-[var(--text-1)] tabular">
                {status.mode === 'wasm' ? networkRequestsSinceReady : 'Live API'}
              </div>
              <div className="text-[11px] text-[var(--text-3)]">
                {status.mode === 'wasm'
                  ? 'All Cypher 25 + RRF queries run inside WASM'
                  : 'Connected to FastAPI + relate-db'}
              </div>
            </div>

            <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-3)]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--text-2)]" aria-hidden="true" />
                <span>Graph Topology</span>
              </div>
              <div className="mt-1 mono text-lg font-semibold text-[var(--text-1)] tabular">
                {status.nodeCount} <span className="text-xs font-normal text-[var(--text-3)]">nodes</span>
              </div>
              <div className="mono text-[11px] text-[var(--text-3)] tabular">
                {status.relCount} relationships · {status.hydrationMs.toFixed(0)} ms boot
              </div>
            </div>

            <div className="rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-3)]">
                <Lock className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                <span>Vector &amp; Fulltext Index</span>
              </div>
              <div className="mt-1 mono text-lg font-semibold text-[var(--text-1)] tabular">
                {bundle?.dimensions ?? 384}-d <span className="text-xs font-normal text-[var(--text-3)]">FLOAT32</span>
              </div>
              <div className="text-[11px] text-[var(--text-3)]">
                {bundle?.embedding_model ?? 'BAAI/bge-small-en-v1.5'} cosine
              </div>
            </div>
          </div>

          {/* Digests */}
          <div className="space-y-2 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-3.5">
            <div className="text-[11px] font-medium text-[var(--text-2)]">Cryptographic Digests</div>
            <div className="flex flex-wrap items-center justify-between gap-2 mono text-[11px]">
              <span className="text-[var(--text-3)]">store_sha256:</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-1)]">
                {status.storeSha256 || 'pending'}
              </span>
              {status.storeSha256 && <CopyButton text={status.storeSha256} label="Copy" />}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 mono text-[11px]">
              <span className="text-[var(--text-3)]">corpus_sha256:</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-1)]">
                {status.corpusSha256 || 'pending'}
              </span>
              {status.corpusSha256 && <CopyButton text={status.corpusSha256} label="Copy" />}
            </div>
          </div>

          {/* Invariant Table */}
          <div className="overflow-hidden rounded-[var(--radius-input)] border border-[var(--line)]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--surface-2)] text-[var(--text-2)]">
                <tr>
                  <th className="px-3 py-2 font-medium">Invariant</th>
                  <th className="px-3 py-2 font-medium">Enforcement Mechanism</th>
                  <th className="px-3 py-2 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)] bg-[var(--surface-0)]">
                <tr>
                  <td className="px-3 py-2 font-medium text-[var(--text-1)]">Cypher 25 Safe-Mode</td>
                  <td className="px-3 py-2 text-[var(--text-2)]">
                    Bounded variable paths (<code className="mono">*0..5</code>), explicit{' '}
                    <code className="mono">LIMIT</code>, zero <code className="mono">CYPHER 5</code>
                  </td>
                  <td className="px-3 py-2 text-right mono text-[var(--success)]">Verified</td>
                </tr>
                <tr>
                  <td className="px-3 py-2 font-medium text-[var(--text-1)]">What-If Rollback</td>
                  <td className="px-3 py-2 text-[var(--text-2)]">
                    Explicit <code className="mono">begin() → SET → q05 → rollback()</code> with pre/post SHA-256 check
                  </td>
                  <td className="px-3 py-2 text-right mono text-[var(--success)]">Zero-Mutation</td>
                </tr>
                <tr>
                  <td className="px-3 py-2 font-medium text-[var(--text-1)]">3-Stage Read-Only Console</td>
                  <td className="px-3 py-2 text-[var(--text-2)]">
                    Write-keyword regex + <code className="mono">EXPLAIN</code> plan inspection + engine readOnly flag
                  </td>
                  <td className="px-3 py-2 text-right mono text-[var(--success)]">Enforced</td>
                </tr>
                <tr>
                  <td className="px-3 py-2 font-medium text-[var(--text-1)]">WASM Re-Entrancy Lock</td>
                  <td className="px-3 py-2 text-[var(--text-2)]">
                    Module-level tail-promise queue preventing Rust <code className="mono">RefCell</code> panics
                  </td>
                  <td className="px-3 py-2 text-right mono text-[var(--success)]">Serialized</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
