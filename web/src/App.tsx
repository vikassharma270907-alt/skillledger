import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Database,
  FlaskConical,
  GitBranch,
  TerminalSquare,
} from 'lucide-react';
import { SkillLedgerWasmEngine } from './relateEngine';
import type {
  BitemporalClaimRow,
  DriftAuditPayload,
  EngineStatus,
  LiveCypherRecord,
  SampleTaskEntry,
  SeedBundle,
  TaskSubgraphPayload,
  WhatIfPayload,
} from './types';
import { Tab1TaskSubgraph } from './components/Tab1TaskSubgraph';
import { Tab2DriftAudit } from './components/Tab2DriftAudit';
import { Tab3WhatIf, type ActiveFlagOption } from './components/Tab3WhatIf';
import { Tab4ConsoleBitemporal } from './components/Tab4ConsoleBitemporal';
import { LiveCypherDrawer } from './components/LiveCypherDrawer';

type TabKey = 'subgraph' | 'audit' | 'whatif' | 'console';

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('subgraph');
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [cypherRecords, setCypherRecords] = useState<LiveCypherRecord[]>([]);

  const [status, setStatus] = useState<EngineStatus>({
    state: 'booting',
    hydrationMs: 0,
    nodeCount: 0,
    relCount: 0,
    storeSha256: '',
    corpusSha256: '',
    bundleSource: './seed_bundle.json',
  });
  const [bundle, setBundle] = useState<SeedBundle | null>(null);

  const [tab1Loading, setTab1Loading] = useState(false);
  const [tab1Data, setTab1Data] = useState<TaskSubgraphPayload | null>(null);

  const [tab2Loading, setTab2Loading] = useState(false);
  const [tab2Data, setTab2Data] = useState<DriftAuditPayload | null>(null);

  const [flagOptions, setFlagOptions] = useState<ActiveFlagOption[]>([]);
  const [tab3Loading, setTab3Loading] = useState(false);
  const [tab3Data, setTab3Data] = useState<WhatIfPayload | null>(null);

  const [scopes, setScopes] = useState<string[]>([]);
  const [bitemporalLoading, setBitemporalLoading] = useState(false);
  const [bitemporalRows, setBitemporalRows] = useState<BitemporalClaimRow[]>([]);

  const [uiError, setUiError] = useState<string | null>(null);

  const engineRef = useRef<SkillLedgerWasmEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new SkillLedgerWasmEngine((rec) => {
      setCypherRecords((prev) => [rec, ...prev].slice(0, 30));
    });
  }

  const runTask = useCallback(async (task: SampleTaskEntry) => {
    if (!engineRef.current) return;
    setTab1Loading(true);
    setUiError(null);
    try {
      const res = await engineRef.current.runTaskSubgraph(task);
      setTab1Data(res);
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    } finally {
      setTab1Loading(false);
    }
  }, []);

  const runKeyword = useCallback(async (keyword: string) => {
    if (!engineRef.current) return;
    setTab1Loading(true);
    setUiError(null);
    try {
      const res = await engineRef.current.runKeywordSearch(keyword);
      setTab1Data(res);
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    } finally {
      setTab1Loading(false);
    }
  }, []);

  const runAudit = useCallback(async () => {
    if (!engineRef.current) return;
    setTab2Loading(true);
    setUiError(null);
    try {
      const res = await engineRef.current.runDriftAudit();
      setTab2Data(res);
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    } finally {
      setTab2Loading(false);
    }
  }, []);

  const runWhatIf = useCallback(async (flagId: string) => {
    if (!engineRef.current) return;
    setTab3Loading(true);
    setUiError(null);
    try {
      const res = await engineRef.current.runWhatIfSimulation(flagId);
      setTab3Data(res);
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    } finally {
      setTab3Loading(false);
    }
  }, []);

  const runBitemporal = useCallback(async (scope: string, targetDateIso: string) => {
    if (!engineRef.current) return;
    setBitemporalLoading(true);
    setUiError(null);
    try {
      const rows = await engineRef.current.runBitemporalAudit(scope, targetDateIso);
      setBitemporalRows(rows);
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    } finally {
      setBitemporalLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function bootAll() {
      if (!engineRef.current) return;
      try {
        const { status: st, bundle: b } = await engineRef.current.boot();
        if (cancelled) return;
        setStatus(st);
        setBundle(b);

        const [flags, claimScopes] = await Promise.all([
          engineRef.current.getActiveFlagOptions(),
          engineRef.current.getClaimScopes(),
        ]);
        if (cancelled) return;
        setFlagOptions(flags);
        setScopes(claimScopes);

        if (b.sample_tasks.length > 0) {
          const first = await engineRef.current.runTaskSubgraph(b.sample_tasks[0]);
          if (!cancelled) setTab1Data(first);
        }

        const audit = await engineRef.current.runDriftAudit();
        if (!cancelled) setTab2Data(audit);

        const bitemp = await engineRef.current.runBitemporalAudit('all', '2026-11-20T00:00:00Z');
        if (!cancelled) setBitemporalRows(bitemp);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setStatus((prev) => ({ ...prev, state: 'error', errorMessage: msg }));
        setUiError(msg);
      }
    }
    void bootAll();
    return () => {
      cancelled = true;
    };
  }, []);

  const consolePresets = useMemo(() => {
    if (!bundle || !engineRef.current) return [];
    return engineRef.current.getConsolePresets(bundle);
  }, [bundle]);

  const tabs: Array<{ key: TabKey; label: string; icon: typeof GitBranch }> = [
    { key: 'subgraph', label: '1. Task Subgraph Loader', icon: GitBranch },
    { key: 'audit', label: '2. Drift & Contradictions', icon: AlertTriangle },
    { key: 'whatif', label: '3. What-If Simulator', icon: FlaskConical },
    { key: 'console', label: '4. Cypher Console & Time-Travel', icon: TerminalSquare },
  ];

  return (
    <div className="min-h-screen bg-[#0b101b] text-slate-100 pb-16">
      {/* Top Status Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-950/60 text-sky-400">
              <Database className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-slate-100">SkillLedger</h1>
                <span className="rounded bg-sky-950 border border-sky-700/50 px-2 py-0.5 mono text-[10px] text-sky-300">
                  @relate/relate-wasm v1.6.0
                </span>
              </div>
              <p className="text-xs text-slate-400">
                In-Browser Cypher 25 Procedural Memory &amp; Drift Auditor
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs mono">
            <span
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 ${
                status.state === 'ready'
                  ? 'border-emerald-700/50 bg-emerald-950/40 text-emerald-300'
                  : status.state === 'error'
                  ? 'border-rose-700/50 bg-rose-950/40 text-rose-300'
                  : 'border-amber-700/50 bg-amber-950/40 text-amber-300'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              <span>
                {status.state === 'ready'
                  ? `WASM Ready (${status.hydrationMs.toFixed(0)} ms)`
                  : status.state === 'booting'
                  ? 'Hydrating WASM…'
                  : 'Engine Error'}
              </span>
            </span>

            {status.state === 'ready' && (
              <>
                <span className="rounded border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-300">
                  {status.nodeCount} nodes · {status.relCount} rels
                </span>
                <span
                  className="hidden md:inline rounded border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-400"
                  title={status.storeSha256}
                >
                  sha256:{status.storeSha256.slice(0, 12)}…
                </span>
              </>
            )}

            <button
              type="button"
              onClick={() => setDrawerOpen((o) => !o)}
              className="rounded border border-sky-600/50 bg-sky-950/50 px-2.5 py-1 text-sky-300 hover:bg-sky-900/60"
            >
              {drawerOpen ? 'Hide Live Cypher' : 'Show Live Cypher'}
            </button>
          </div>
        </div>

        {/* Tab Bar */}
        <nav className="mx-auto flex max-w-[1440px] gap-1 overflow-x-auto px-4 pb-2">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`inline-flex shrink-0 items-center gap-2 rounded-md px-3.5 py-2 text-xs font-medium transition ${
                  active
                    ? 'bg-sky-600/20 text-sky-300 border border-sky-500/40'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200 border border-transparent'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-[1440px] px-4 py-5">
        {uiError && (
          <div className="mb-4 rounded-lg border border-rose-700/60 bg-rose-950/30 px-4 py-3 text-xs text-rose-200 mono">
            {uiError}
          </div>
        )}

        {status.state === 'booting' && !bundle ? (
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-12 text-center text-sm text-slate-300">
            Loading <span className="mono text-sky-400">./seed_bundle.json</span> and hydrating{' '}
            <span className="mono text-emerald-400">@relate/relate-wasm</span>…
          </div>
        ) : (
          <>
            {activeTab === 'subgraph' && (
              <Tab1TaskSubgraph
                sampleTasks={bundle?.sample_tasks ?? []}
                loading={tab1Loading}
                result={tab1Data}
                onRunTask={(t) => void runTask(t)}
                onRunKeywordSearch={(kw) => void runKeyword(kw)}
              />
            )}

            {activeTab === 'audit' && (
              <Tab2DriftAudit
                loading={tab2Loading}
                data={tab2Data}
                onRefresh={() => void runAudit()}
              />
            )}

            {activeTab === 'whatif' && (
              <Tab3WhatIf
                flagOptions={flagOptions}
                loading={tab3Loading}
                result={tab3Data}
                onSimulate={(fid) => void runWhatIf(fid)}
              />
            )}

            {activeTab === 'console' && (
              <Tab4ConsoleBitemporal
                presets={consolePresets}
                scopes={scopes}
                onExecuteConsole={(c, p, m) => engineRef.current!.runReadOnlyConsole(c, p, m)}
                bitemporalRows={bitemporalRows}
                bitemporalLoading={bitemporalLoading}
                onRunBitemporal={(sc, dt) => void runBitemporal(sc, dt)}
              />
            )}
          </>
        )}
      </main>

      <LiveCypherDrawer
        open={drawerOpen}
        onToggle={() => setDrawerOpen((o) => !o)}
        records={cypherRecords}
      />
    </div>
  );
}
export default App;
