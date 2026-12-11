import { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Terminal } from 'lucide-react';
import type { LiveCypherRecord } from '../types';

interface LiveCypherDrawerProps {
  open: boolean;
  onToggle: () => void;
  records: LiveCypherRecord[];
}

export function LiveCypherDrawer({ open, onToggle, records }: LiveCypherDrawerProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copied, setCopied] = useState(false);

  const active = records[selectedIndex] ?? records[0] ?? null;

  const handleCopy = async () => {
    if (!active) return;
    await navigator.clipboard.writeText(active.cypher);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-700/80 bg-slate-950/95 shadow-2xl backdrop-blur">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between px-4 py-2">
        <button
          type="button"
          onClick={onToggle}
          className="flex items-center gap-2.5 text-left text-xs font-medium text-slate-200 hover:text-sky-300"
        >
          <Terminal className="h-4 w-4 text-sky-400" />
          <span>Live Cypher Inspector</span>
          {active ? (
            <span className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-slate-800 px-2 py-0.5 mono text-[11px] text-sky-300">
                {active.queryName}
              </span>
              <span className="rounded bg-slate-800 px-2 py-0.5 mono text-[11px] text-emerald-300">
                {active.rowCount} rows
              </span>
              <span className="rounded bg-slate-800 px-2 py-0.5 mono text-[11px] text-amber-300">
                {active.elapsedMs.toFixed(2)} ms
              </span>
              <span className="hidden text-slate-400 sm:inline">{active.label}</span>
            </span>
          ) : (
            <span className="text-slate-400">Waiting for first query…</span>
          )}
          {open ? (
            <ChevronDown className="h-4 w-4 text-slate-400" />
          ) : (
            <ChevronUp className="h-4 w-4 text-slate-400" />
          )}
        </button>

        <span className="mono text-[11px] text-slate-400">
          {records.length} executed in WASM
        </span>
      </div>

      {open && active && (
        <div className="mx-auto grid max-w-[1440px] grid-cols-1 gap-3 border-t border-slate-800 px-4 py-3 lg:grid-cols-12">
          <div className="lg:col-span-3 flex flex-col gap-1 max-h-56 overflow-y-auto pr-1">
            <div className="text-[11px] font-medium text-slate-400 mb-1">Recent WASM Calls</div>
            {records.map((rec, idx) => (
              <button
                key={rec.id}
                type="button"
                onClick={() => setSelectedIndex(idx)}
                className={`flex items-center justify-between rounded border px-2.5 py-1.5 text-left text-xs transition ${
                  idx === selectedIndex
                    ? 'border-sky-500/60 bg-sky-950/40 text-slate-100'
                    : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <div className="truncate pr-2">
                  <div className="mono text-[11px] font-semibold text-sky-300">{rec.queryName}</div>
                  <div className="truncate text-[11px]">{rec.label}</div>
                </div>
                <div className="text-right mono text-[10px] shrink-0">
                  <div className="text-emerald-400">{rec.rowCount}r</div>
                  <div className="text-amber-400">{rec.elapsedMs.toFixed(1)}ms</div>
                </div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-6 flex flex-col">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[11px] font-medium text-slate-400">
                Executed Cypher 25 ({active.mode})
              </span>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="max-h-48 overflow-auto rounded border border-slate-800 bg-slate-900/90 p-2.5 mono text-[11px] leading-relaxed text-slate-200">
              {active.cypher}
            </pre>
          </div>

          <div className="lg:col-span-3 flex flex-col">
            <div className="mb-1 text-[11px] font-medium text-slate-400">Bound $params & Envelope</div>
            <pre className="max-h-48 overflow-auto rounded border border-slate-800 bg-slate-900/90 p-2.5 mono text-[11px] leading-relaxed text-amber-200">
              {JSON.stringify(
                {
                  params: active.params,
                  row_count: active.rowCount,
                  elapsed_ms: Number(active.elapsedMs.toFixed(2)),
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
      )}
    </section>
  );
}
