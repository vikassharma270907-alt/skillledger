import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  Command,
  Compass,
  FileCheck2,
  FilePlus2,
  FlaskConical,
  GitBranch,
  GitCompare,
  Menu,
  RefreshCw,
  Route,
  Server,
  ShieldCheck,
  Terminal,
  TerminalSquare,
  X,
} from 'lucide-react';
import { SkillLedgerApiEngine } from './apiEngine';
import { pushCypherRecord, useCypherRecords } from './cypherStore';
import type { SkillLedgerEngine } from './engineClient';
import { SkillLedgerWasmEngine } from './relateEngine';
import type {
  BitemporalClaimRow,
  DriftAuditPayload,
  EngineStatus,
  JudgeSelfCheckReport,
  LiveCypherRecord,
  RepairPreviewPayload,
  SampleTaskEntry,
  SeedBundle,
  SkillDiffPayload,
  SkillXRayPayload,
  TaskSubgraphPayload,
  WhatIfPayload,
} from './types';
import type { ActiveFlagOption } from './components/Tab3WhatIf';
import type { WorkspaceTabKey } from './components/CommandPalette';
import { ProofModal } from './components/ProofModal';
import { LedgerOverview, type AuditFilter } from './components/LedgerOverview';
import { SiteFooter } from './components/SiteFooter';
import { Tab1TaskSubgraph } from './components/Tab1TaskSubgraph';
import { TOUR_STEPS, TourOverlay } from './components/TourOverlay';
import { CopyButton, PanelSkeleton, StatusDot } from './components/uiPrimitives';

const Tab2WhyFlow = lazy(() =>
  import('./components/Tab2WhyFlow').then((m) => ({ default: m.Tab2WhyFlow }))
);
const Tab2DriftAudit = lazy(() =>
  import('./components/Tab2DriftAudit').then((m) => ({ default: m.Tab2DriftAudit }))
);
const Tab3WhatIf = lazy(() =>
  import('./components/Tab3WhatIf').then((m) => ({ default: m.Tab3WhatIf }))
);
const Tab4ConsoleBitemporal = lazy(() =>
  import('./components/Tab4ConsoleBitemporal').then((m) => ({
    default: m.Tab4ConsoleBitemporal,
  }))
);
const Tab5GraphDiffXRay = lazy(() =>
  import('./components/Tab5GraphDiffXRay').then((m) => ({
    default: m.Tab5GraphDiffXRay,
  }))
);
const LiveCypherDrawer = lazy(() =>
  import('./components/LiveCypherDrawer').then((m) => ({ default: m.LiveCypherDrawer }))
);
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const IngestModal = lazy(() =>
  import('./components/IngestModal').then((m) => ({ default: m.IngestModal }))
);
const JudgeProofModal = lazy(() =>
  import('./components/JudgeProofModal').then((m) => ({ default: m.JudgeProofModal }))
);

interface NavItemMeta {
  key: WorkspaceTabKey;
  label: string;
  subtitle: string;
  shortcut: string;
  icon: typeof GitBranch;
}

const NAV_ITEMS: NavItemMeta[] = [
  {
    key: 'subgraph',
    label: 'Task Recall',
    subtitle: 'Hybrid RRF vector + fulltext recall & Kahn topological DAG',
    shortcut: '1',
    icon: GitBranch,
  },
  {
    key: 'why',
    label: 'Why & Flow',
    subtitle: '4-column causal SVG attribution, TOON/MD packets & Skill X-Ray',
    shortcut: '2',
    icon: Route,
  },
  {
    key: 'audit',
    label: 'Drift & Audit',
    subtitle: 'Flag contracts, PASS→FAIL trace contradictions & conflicts',
    shortcut: '3',
    icon: AlertTriangle,
  },
  {
    key: 'whatif',
    label: 'What-If',
    subtitle: 'Zero-mutation transaction rollback blast-radius simulator',
    shortcut: '4',
    icon: FlaskConical,
  },
  {
    key: 'diff',
    label: 'Diff & X-Ray',
    subtitle: 'Per-skill health X-Ray matrix & non-mutating SKILL.md diff view',
    shortcut: '5',
    icon: GitCompare,
  },
  {
    key: 'console',
    label: 'Console & Time',
    subtitle: '3-stage read-only Cypher 25 console, Plan/Graph & bi-temporal audit',
    shortcut: '6',
    icon: TerminalSquare,
  },
];

function resolveDefaultEngineMode(): { mode: 'wasm' | 'api'; baseUrl: string } {
  const envApi = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
  if (envApi) {
    return { mode: 'api', baseUrl: envApi };
  }
  const defaultEngine = (import.meta.env.VITE_DEFAULT_ENGINE as string | undefined)?.trim().toLowerCase();
  if (defaultEngine === 'api') {
    return { mode: 'api', baseUrl: '' };
  }
  return { mode: 'wasm', baseUrl: '' };
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/**
 * Leaf subscriber component so Cypher telemetry updates never re-render App or active tab trees.
 */
function LiveCypherTrigger({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  const records = useCypherRecords();
  const latest = records[0];

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls="live-cypher-panel"
      className={`inline-flex min-h-8 items-center gap-2 rounded-[var(--radius-input)] border px-2.5 py-1 text-xs transition-colors duration-[var(--duration-fast)] ${
        open
          ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] text-[var(--text-1)]'
          : 'border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--text-2)] hover:border-[var(--accent-border)] hover:text-[var(--text-1)]'
      }`}
    >
      <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
      <span>Cypher</span>
      {latest ? (
        <span className="hidden 2xl:inline max-w-[110px] truncate mono text-[11px] text-[var(--text-3)] tabular">
          {latest.elapsedMs.toFixed(1)}ms
        </span>
      ) : null}
      <span className="rounded bg-[var(--surface-0)] px-1.5 py-0.5 mono text-[10px] text-[var(--text-2)] tabular">
        {records.length}
      </span>
    </button>
  );
}

export function App() {
  const initialConfig = useMemo(() => resolveDefaultEngineMode(), []);
  const [enginePreference, setEnginePreference] = useState<'wasm' | 'api'>(initialConfig.mode);
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(initialConfig.baseUrl);

  const [activeTab, setActiveTab] = useState<WorkspaceTabKey>('subgraph');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerRecordId, setDrawerRecordId] = useState<string>();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [proofOpen, setProofOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourStep, setTourStep] = useState(0);
  const [autoDemoRunning, setAutoDemoRunning] = useState(false);
  const [activeQueryLabel, setActiveQueryLabel] = useState<string>('');
  const [netSinceReady, setNetSinceReady] = useState<number>(0);
  const readyPerfCountRef = useRef<number | null>(null);
  const demoTimersRef = useRef<number[]>([]);

  const [status, setStatus] = useState<EngineStatus>({
    state: 'booting',
    mode: initialConfig.mode,
    hydrationMs: 0,
    nodeCount: 0,
    relCount: 0,
    storeSha256: '',
    corpusSha256: '',
    bundleSource: initialConfig.mode === 'api' ? `${initialConfig.baseUrl}/api/health` : './seed_bundle.json',
  });
  const [bundle, setBundle] = useState<SeedBundle | null>(null);
  const [activeApiEngine, setActiveApiEngine] = useState<SkillLedgerApiEngine | null>(null);

  const [tab1Loading, setTab1Loading] = useState(true);
  const [tab1Data, setTab1Data] = useState<TaskSubgraphPayload | null>(null);

  const [tab2Loading, setTab2Loading] = useState(false);
  const [tab2Data, setTab2Data] = useState<DriftAuditPayload | null>(null);
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('all');
  const [activeStepCount, setActiveStepCount] = useState<number | null>(null);

  const [flagOptions, setFlagOptions] = useState<ActiveFlagOption[]>([]);
  const [tab3Loading, setTab3Loading] = useState(false);
  const [tab3Data, setTab3Data] = useState<WhatIfPayload | null>(null);

  const [scopes, setScopes] = useState<string[]>([]);
  const [bitemporalLoading, setBitemporalLoading] = useState(false);
  const [bitemporalRows, setBitemporalRows] = useState<BitemporalClaimRow[]>([]);

  const [xrayLoading, setXrayLoading] = useState(false);
  const [xrayData, setXrayData] = useState<SkillXRayPayload | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffResult, setDiffResult] = useState<SkillDiffPayload | null>(null);
  const [repairLoading, setRepairLoading] = useState(false);
  const [repairData, setRepairData] = useState<RepairPreviewPayload | null>(null);
  const [consoleResetKey, setConsoleResetKey] = useState(0);

  const [judgeProofOpen, setJudgeProofOpen] = useState(false);
  const [judgeProofRunning, setJudgeProofRunning] = useState(false);
  const [judgeProofReport, setJudgeProofReport] = useState<JudgeSelfCheckReport | null>(null);
  const [judgeProofError, setJudgeProofError] = useState<string | null>(null);

  const [apiPromptOpen, setApiPromptOpen] = useState(false);
  const [apiUrlInput, setApiUrlInput] = useState<string>(initialConfig.baseUrl || 'http://127.0.0.1:8000');

  const [uiError, setUiError] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);

  const [selectedTaskId, setSelectedTaskId] = useState<string>('');
  const [selectedFlagId, setSelectedFlagId] = useState<string>('');
  const [bitemporalScope, setBitemporalScope] = useState<string>('all');
  const [bitemporalDate, setBitemporalDate] = useState<string>('2026-11-20T00:00:00Z');
  const [consoleCypher, setConsoleCypher] = useState<string>(
    'CALL db.schema.nodeTypeProperties()'
  );
  const [consoleParamsJson, setConsoleParamsJson] = useState<string>('{}');
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const engineRef = useRef<SkillLedgerEngine | null>(null);
  const mobileDrawerRef = useRef<HTMLElement | null>(null);
  const mobileMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const mobileTabRefs = useRef<Record<WorkspaceTabKey, HTMLButtonElement | null>>({
    subgraph: null,
    why: null,
    audit: null,
    whatif: null,
    diff: null,
    console: null,
  });

  // Request sequence counters prevent out-of-order async updates
  const reqSeqRef = useRef({
    tab1: 0,
    tab2: 0,
    tab3: 0,
    repair: 0,
    bitemp: 0,
    xray: 0,
    diff: 0,
  });

  const handleEngineQueryError = useCallback((err: unknown): string => {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      engineRef.current instanceof SkillLedgerWasmEngine &&
      /not initialized|trapped|unreachable|Relate WASM/i.test(msg)
    ) {
      setStatus((prev) => ({ ...prev, state: 'trapped', errorMessage: msg }));
    }
    return msg;
  }, []);

  const bootEngine = useCallback(
    async (
      mode: 'wasm' | 'api',
      targetApiUrl: string,
      forceWasm = false,
      isCancelled?: () => boolean
    ) => {
      setUiError(null);
      setActiveStepCount(null);
      setTab2Data(null);
      setTab3Data(null);
      setRepairData(null);
      setDiffResult(null);
      setConsoleResetKey((k) => k + 1);
      setStatus((prev) => ({ ...prev, state: 'booting', mode, errorMessage: undefined }));
      setTab1Loading(true);

      let activeEngine: SkillLedgerEngine;
      if (mode === 'api') {
        const apiEng = new SkillLedgerApiEngine(targetApiUrl, pushCypherRecord);
        setActiveApiEngine(apiEng);
        activeEngine = apiEng;
        setFallbackNotice(null);
      } else {
        setActiveApiEngine(null);
        activeEngine = new SkillLedgerWasmEngine(pushCypherRecord, (trapMsg) => {
          if (isCancelled?.()) return;
          setStatus((prev) => ({
            ...prev,
            state: 'trapped',
            errorMessage: trapMsg,
          }));
          setUiError(`WASM engine trapped (${trapMsg}). Reinitialize the WASM engine to recover.`);
        });
      }
      engineRef.current = activeEngine;

      const hydrateWorkspace = async (eng: SkillLedgerEngine) => {
        const bootRes =
          eng instanceof SkillLedgerWasmEngine ? await eng.boot(forceWasm) : await eng.boot();
        if (isCancelled?.()) return;
        setStatus(bootRes.status);
        setBundle(bootRes.bundle);

        if (bootRes.bundle.sample_tasks.length > 0) {
          const firstTask = bootRes.bundle.sample_tasks[0];
          setSelectedTaskId(firstTask.id);
          setActiveQueryLabel(firstTask.query);
          const seq = ++reqSeqRef.current.tab1;
          const first = await eng.runTaskSubgraph(firstTask);
          if (!isCancelled?.() && seq === reqSeqRef.current.tab1) {
            setTab1Data(first);
          }
        }
        if (!isCancelled?.()) {
          setTab1Loading(false);
          if (typeof performance !== 'undefined') {
            const apiEntries = performance.getEntriesByType('resource').filter((r) => {
              const rt = (r as PerformanceResourceTiming).initiatorType;
              return rt === 'fetch' || rt === 'xmlhttprequest';
            });
            readyPerfCountRef.current = apiEntries.length;
            setNetSinceReady(0);
          }
        }

        setTab2Loading(true);
        setBitemporalLoading(true);

        const [flags, claimScopes, activeSteps] = await Promise.all([
          eng.getActiveFlagOptions(),
          eng.getClaimScopes(),
          eng.runReadOnlyConsole(
            'MATCH (st:Step) WHERE st.deprecated = false RETURN count(st) AS active_steps LIMIT 1',
            '{}',
            'RUN'
          ),
        ]);
        if (isCancelled?.()) return;
        const count = activeSteps.envelope.rows[0]?.active_steps;
        setActiveStepCount(typeof count === 'number' ? count : null);
        setFlagOptions(flags);
        setSelectedFlagId((prev) =>
          prev && flags.some((f) => f.id === prev) ? prev : flags[0]?.id ?? ''
        );
        setScopes(claimScopes);

        const auditSeq = ++reqSeqRef.current.tab2;
        const audit = await eng.runDriftAudit();
        if (!isCancelled?.() && auditSeq === reqSeqRef.current.tab2) {
          setTab2Data(audit);
          setTab2Loading(false);
        }

        const btSeq = ++reqSeqRef.current.bitemp;
        const bitemp = await eng.runBitemporalAudit('all', '2026-11-20T00:00:00Z');
        if (!isCancelled?.() && btSeq === reqSeqRef.current.bitemp) {
          setBitemporalRows(bitemp);
          setBitemporalLoading(false);
        }

        setXrayLoading(true);
        const xrSeq = ++reqSeqRef.current.xray;
        const xray = await eng.getXray();
        if (!isCancelled?.() && xrSeq === reqSeqRef.current.xray) {
          setXrayData(xray);
          setXrayLoading(false);
        }
      };

      try {
        await hydrateWorkspace(activeEngine);
      } catch (err) {
        if (isCancelled?.()) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (mode === 'api') {
          setFallbackNotice(`FastAPI backend unreachable (${msg}); running in offline WASM mode.`);
          setEnginePreference('wasm');
          return;
        }
        setStatus((prev) => ({ ...prev, state: 'error', errorMessage: msg }));
        setUiError(msg);
        setTab1Loading(false);
        setTab2Loading(false);
        setBitemporalLoading(false);
        setXrayLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    void bootEngine(enginePreference, apiBaseUrl, false, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [enginePreference, apiBaseUrl, bootEngine]);

  // Global keyboard shortcuts: Cmd/Ctrl+K, Cmd/Ctrl+J, Alt+1..4
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setDrawerOpen((prev) => !prev);
        return;
      }
      if (paletteOpen || drawerOpen || mobileNavOpen || ingestOpen) return;
      if (e.altKey && !e.metaKey && !e.ctrlKey) {
        const match = NAV_ITEMS.find((n) => n.shortcut === e.key);
        if (match) {
          e.preventDefault();
          setActiveTab(match.key);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, ingestOpen, mobileNavOpen, paletteOpen]);

  // Focus restoration for mobile drawer
  useEffect(() => {
    if (!mobileNavOpen) return;
    const prev = document.activeElement as HTMLElement | null;
    const tid = window.setTimeout(() => {
      const focusable = mobileDrawerRef.current
        ? getFocusableElements(mobileDrawerRef.current)
        : [];
      focusable[0]?.focus();
    }, 20);
    return () => {
      window.clearTimeout(tid);
      (prev ?? mobileMenuBtnRef.current)?.focus?.();
    };
  }, [mobileNavOpen]);

  useEffect(() => {
    if (status.state !== 'ready' || typeof performance === 'undefined') return;
    const id = window.setInterval(() => {
      if (readyPerfCountRef.current === null) return;
      const nowCount = performance.getEntriesByType('resource').filter((r) => {
        const rt = (r as PerformanceResourceTiming).initiatorType;
        return rt === 'fetch' || rt === 'xmlhttprequest';
      }).length;
      setNetSinceReady(Math.max(0, nowCount - readyPerfCountRef.current));
    }, 2500);
    return () => window.clearInterval(id);
  }, [status.state]);

  useEffect(() => {
    return () => {
      demoTimersRef.current.forEach((id) => window.clearTimeout(id));
      demoTimersRef.current = [];
    };
  }, []);

  const runTask = useCallback(async (task: SampleTaskEntry) => {
    setSelectedTaskId(task.id);
    setActiveQueryLabel(task.query);
    const eng = engineRef.current;
    if (!eng) return;
    const seq = ++reqSeqRef.current.tab1;
    setTab1Loading(true);
    setUiError(null);
    try {
      const res = await eng.runTaskSubgraph(task);
      if (seq === reqSeqRef.current.tab1) setTab1Data(res);
    } catch (err) {
      if (seq === reqSeqRef.current.tab1) {
        setUiError(handleEngineQueryError(err));
      }
    } finally {
      if (seq === reqSeqRef.current.tab1) setTab1Loading(false);
    }
  }, []);

  const runKeyword = useCallback(async (keyword: string) => {
    setActiveQueryLabel(keyword);
    const eng = engineRef.current;
    if (!eng) return;
    const seq = ++reqSeqRef.current.tab1;
    setTab1Loading(true);
    setUiError(null);
    try {
      const res = await eng.runKeywordSearch(keyword);
      if (seq === reqSeqRef.current.tab1) setTab1Data(res);
    } catch (err) {
      if (seq === reqSeqRef.current.tab1) {
        setUiError(handleEngineQueryError(err));
      }
    } finally {
      if (seq === reqSeqRef.current.tab1) setTab1Loading(false);
    }
  }, []);

  const runAudit = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng) return;
    const seq = ++reqSeqRef.current.tab2;
    setTab2Loading(true);
    setUiError(null);
    try {
      const res = await eng.runDriftAudit();
      if (seq === reqSeqRef.current.tab2) setTab2Data(res);
    } catch (err) {
      if (seq === reqSeqRef.current.tab2) {
        setUiError(handleEngineQueryError(err));
      }
    } finally {
      if (seq === reqSeqRef.current.tab2) setTab2Loading(false);
    }
  }, []);

  const runWhatIf = useCallback(async (flagId: string) => {
    setSelectedFlagId(flagId);
    const eng = engineRef.current;
    if (!eng) return;
    const seq = ++reqSeqRef.current.tab3;
    setTab3Loading(true);
    setUiError(null);
    try {
      const res = await eng.runWhatIfSimulation(flagId);
      if (seq === reqSeqRef.current.tab3) setTab3Data(res);
    } catch (err) {
      if (seq === reqSeqRef.current.tab3) {
        setUiError(handleEngineQueryError(err));
      }
    } finally {
      if (seq === reqSeqRef.current.tab3) setTab3Loading(false);
    }
  }, [handleEngineQueryError]);

  function navigateLens(tab: WorkspaceTabKey, filter: AuditFilter = 'all') {
    setActiveTab(tab);
    if (tab === 'audit') setAuditFilter(filter);
    if (tab === 'whatif' && selectedFlagId && !tab3Data && !tab3Loading) {
      void runWhatIf(selectedFlagId);
    }
  }

  function inspectQuery(record: LiveCypherRecord) {
    setDrawerRecordId(record.id);
    setDrawerOpen(true);
  }

  const runPreviewRepair = useCallback(
    async (flagId: string) => {
      const eng = engineRef.current;
      if (!eng) return;
      const seq = ++reqSeqRef.current.repair;
      setRepairLoading(true);
      setUiError(null);
      try {
        const res = await eng.previewRepair(flagId);
        if (seq === reqSeqRef.current.repair) setRepairData(res);
      } catch (err) {
        if (seq === reqSeqRef.current.repair) {
          setUiError(handleEngineQueryError(err));
        }
      } finally {
        if (seq === reqSeqRef.current.repair) setRepairLoading(false);
      }
    },
    [handleEngineQueryError]
  );

  const runBitemporal = useCallback(
    async (scope: string, targetDateIso: string) => {
      setBitemporalScope(scope);
      setBitemporalDate(targetDateIso);
      const eng = engineRef.current;
      if (!eng) return;
      const seq = ++reqSeqRef.current.bitemp;
      setBitemporalLoading(true);
      setUiError(null);
      try {
        const rows = await eng.runBitemporalAudit(scope, targetDateIso);
        if (seq === reqSeqRef.current.bitemp) setBitemporalRows(rows);
      } catch (err) {
        if (seq === reqSeqRef.current.bitemp) {
          setUiError(handleEngineQueryError(err));
        }
      } finally {
        if (seq === reqSeqRef.current.bitemp) setBitemporalLoading(false);
      }
    },
    [handleEngineQueryError]
  );

  const runXRay = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng) return;
    const seq = ++reqSeqRef.current.xray;
    setXrayLoading(true);
    setUiError(null);
    try {
      const res = await eng.getXray();
      if (seq === reqSeqRef.current.xray) setXrayData(res);
    } catch (err) {
      if (seq === reqSeqRef.current.xray) {
        setUiError(handleEngineQueryError(err));
      }
    } finally {
      if (seq === reqSeqRef.current.xray) setXrayLoading(false);
    }
  }, [handleEngineQueryError]);

  const runDiff = useCallback(
    async (filename: string, markdown: string) => {
      const eng = engineRef.current;
      if (!eng) return;
      const seq = ++reqSeqRef.current.diff;
      setDiffLoading(true);
      setUiError(null);
      try {
        const res = await eng.diffSkill(markdown, filename);
        if (seq === reqSeqRef.current.diff) setDiffResult(res);
      } catch (err) {
        if (seq === reqSeqRef.current.diff) {
          setUiError(handleEngineQueryError(err));
        }
      } finally {
        if (seq === reqSeqRef.current.diff) setDiffLoading(false);
      }
    },
    [handleEngineQueryError]
  );

  const runJudgeProof = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng) return;
    setJudgeProofRunning(true);
    setJudgeProofError(null);
    try {
      const report = await eng.runJudgeSelfCheck();
      setJudgeProofReport(report);
    } catch (err) {
      setJudgeProofError(handleEngineQueryError(err));
    } finally {
      setJudgeProofRunning(false);
    }
  }, [handleEngineQueryError]);

  const openAndRunJudgeProof = useCallback(() => {
    setJudgeProofOpen(true);
    void runJudgeProof();
  }, [runJudgeProof]);

  const executeConsole = useCallback(
    async (cypher: string, paramsJson: string, mode: 'RUN' | 'EXPLAIN' | 'PROFILE') => {
      const eng = engineRef.current;
      if (!eng) {
        return {
          envelope: {
            columns: [],
            rows: [],
            stats: {},
            error: 'Engine is not initialized yet. Wait for boot or retry hydration.',
          },
        };
      }
      return eng.runReadOnlyConsole(cypher, paramsJson, mode);
    },
    []
  );

  const handleToggleEngineMode = () => {
    if (enginePreference === 'wasm') {
      const isLocal =
        typeof window !== 'undefined' &&
        (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
      if (!initialConfig.baseUrl && !isLocal) {
        setApiPromptOpen((prev) => !prev);
        setFallbackNotice(
          'VITE_API_BASE_URL is not set on this static deployment. Enter a running FastAPI URL below or continue in Offline WASM mode.'
        );
        return;
      }
      setApiBaseUrl(initialConfig.baseUrl);
      setEnginePreference('api');
    } else {
      setApiPromptOpen(false);
      setFallbackNotice(null);
      setEnginePreference('wasm');
    }
  };

  const consolePresets = useMemo(() => {
    if (!bundle || !engineRef.current) return [];
    return engineRef.current.getConsolePresets(bundle);
  }, [enginePreference, status.mode, bundle]);

  const activeMeta = NAV_ITEMS.find((n) => n.key === activeTab) ?? NAV_ITEMS[0];

  const startAutoDemo = useCallback(() => {
    demoTimersRef.current.forEach((id) => window.clearTimeout(id));
    demoTimersRef.current = [];
    setAutoDemoRunning(true);
    setTourOpen(true);
    setTourStep(0);
    setActiveTab('subgraph');
    if (bundle?.sample_tasks[1]) {
      void runTask(bundle.sample_tasks[1]);
    } else if (bundle?.sample_tasks[0]) {
      void runTask(bundle.sample_tasks[0]);
    }

    const t1 = window.setTimeout(() => {
      setTourStep(1);
      setActiveTab('why');
    }, 3200);
    const t2 = window.setTimeout(() => {
      setTourStep(2);
      setActiveTab('audit');
    }, 6800);
    const t3 = window.setTimeout(() => {
      setTourStep(3);
      setActiveTab('whatif');
      const simFlag = flagOptions[0]?.id;
      if (simFlag) void runWhatIf(simFlag);
    }, 10200);
    const t4 = window.setTimeout(() => {
      setTourStep(4);
      setActiveTab('console');
      setDrawerOpen(true);
    }, 14200);
    const t5 = window.setTimeout(() => {
      setAutoDemoRunning(false);
    }, 16800);
    demoTimersRef.current = [t1, t2, t3, t4, t5];
  }, [bundle, flagOptions, runTask, runWhatIf]);

  const handleTourStepChange = useCallback((nextIdx: number) => {
    const clamped = Math.max(0, Math.min(TOUR_STEPS.length - 1, nextIdx));
    setTourStep(clamped);
    setActiveTab(TOUR_STEPS[clamped].tab);
  }, []);

  const handleTourStepAction = useCallback(
    (idx: number) => {
      if (idx === 0 && bundle?.sample_tasks[0]) {
        void runTask(bundle.sample_tasks[0]);
      } else if (idx === 3 && flagOptions[0]?.id) {
        void runWhatIf(flagOptions[0].id);
      }
    },
    [bundle, flagOptions, runTask, runWhatIf]
  );

  const savedPctSummary = useMemo(() => {
    if (!tab1Data || tab1Data.allCorpusFlatTokens <= 0) return 0;
    return Math.max(
      0,
      Math.round((1 - tab1Data.subgraphTokens / tab1Data.allCorpusFlatTokens) * 100)
    );
  }, [tab1Data]);

  const auditAlertCount = useMemo(() => {
    if (!tab2Data) return 0;
    return (
      tab2Data.flagDrift.length +
      tab2Data.contradictions.length +
      tab2Data.coverageAndConflicts.length
    );
  }, [tab2Data]);

  const handleSelectTab = (key: WorkspaceTabKey) => {
    setActiveTab(key);
    setMobileNavOpen(false);
  };

  const handleMobileDrawerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setMobileNavOpen(false);
      return;
    }
    if (e.key === 'Tab' && mobileDrawerRef.current) {
      const focusable = getFocusableElements(mobileDrawerRef.current);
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

  const handleMobileTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx = idx;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % NAV_ITEMS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + NAV_ITEMS.length) % NAV_ITEMS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = NAV_ITEMS.length - 1;
    else return;

    e.preventDefault();
    const nextItem = NAV_ITEMS[nextIdx];
    setActiveTab(nextItem.key);
    mobileTabRefs.current[nextItem.key]?.focus();
  };

  const renderSidebarContent = (isMobile = false) => (
    <div>
      <div>
        {/* Brand */}
        <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-input)] border border-[var(--accent-border)] bg-[var(--accent-tint)]">
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4 text-[var(--accent)]"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 7h5m2 10h7M10 7l3 5-3 5M13 12h6" />
                <circle cx="5" cy="7" r="1.5" fill="currentColor" />
                <circle cx="10" cy="7" r="1.5" fill="currentColor" />
                <circle cx="13" cy="12" r="1.5" fill="currentColor" />
                <circle cx="10" cy="17" r="1.5" fill="currentColor" />
                <circle cx="19" cy="17" r="1.5" fill="currentColor" />
              </svg>
            </div>
            <div>
              <div className="text-sm font-semibold tracking-tight text-[var(--text-1)]">
                SkillLedger
              </div>
              <div className="mono text-[10px] text-[var(--text-3)]">
                {status.mode === 'api' ? 'FastAPI + relate-db' : '@relate/relate-wasm v1.6.0'}
              </div>
            </div>
          </div>
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation menu"
              className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[var(--radius-input)] text-[var(--text-2)] hover:bg-[var(--surface-2)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Navigation Spine (PhenoTrace-inspired numbered step rail) */}
        <nav aria-label={isMobile ? 'Mobile navigation' : 'Main navigation'} className="p-2.5">
          <div className="px-2.5 pb-1.5 text-[11px] font-medium text-[var(--text-3)]">
            Workflow Steps
          </div>
          <ul className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.key;
              return (
                <li key={item.key}>
                  <button
                    id={!isMobile ? `desktop-tab-${item.key}` : undefined}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    aria-controls={!isMobile ? `workspace-panel-${item.key}` : undefined}
                    onClick={() => handleSelectTab(item.key)}
                    className={`noir-press flex w-full items-center justify-between gap-2 rounded-[var(--radius-input)] border px-2.5 py-2 text-left text-xs transition-colors duration-[var(--duration-fast)] ${
                      active
                        ? 'border-[var(--line-strong)] bg-[var(--surface-0)] font-semibold text-[var(--text-1)] shadow-sm'
                        : 'border-transparent text-[var(--text-2)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full mono text-[11px] font-bold ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                            : 'bg-[var(--surface-2)] text-[var(--text-2)]'
                        }`}
                        aria-hidden="true"
                      >
                        {item.shortcut}
                      </span>
                      <Icon
                        className={`h-3.5 w-3.5 shrink-0 ${
                          active ? 'text-[var(--text-1)]' : 'text-[var(--text-3)]'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    <kbd className="rounded border border-[var(--line)] bg-[var(--surface-1)] px-1 py-0.5 mono text-[9.5px] text-[var(--text-3)]">
                      ⌥{item.shortcut}
                    </kbd>
                  </button>
                </li>
              );
            })}
          </ul>

          {/* PhenoTrace-inspired Active Context Summary */}
          <div className="mt-4 border-t border-[var(--line)] px-2 pt-3 text-[11px]">
            <div className="font-semibold text-[var(--text-1)]">Current ledger context</div>
            <div className="mt-0.5 truncate text-[var(--text-3)]" title={activeQueryLabel}>
              {activeQueryLabel || 'No task recalled yet'}
            </div>
            <div className="mt-1 flex items-center justify-between mono text-[10.5px] text-[var(--text-2)] tabular">
              <span>{tab1Data?.steps.length ?? 0} steps · {savedPctSummary}% saved</span>
              <span>{auditAlertCount} alerts</span>
            </div>
          </div>
        </nav>
      </div>

      {/* Store Telemetry & Backend Switch Footer */}
      <div className="space-y-2.5 border-t border-[var(--line)] p-3.5 text-xs">
        <div role="status" aria-live="polite" className="flex items-center justify-between gap-2">
          <StatusDot
            tone={
              status.state === 'ready'
                ? 'success'
                : status.state === 'error' || status.state === 'trapped'
                ? 'danger'
                : 'warning'
            }
            label={
              status.state === 'ready'
                ? `${status.mode === 'api' ? 'API' : 'WASM'} ready (${status.hydrationMs.toFixed(0)} ms)`
                : status.state === 'booting'
                ? status.mode === 'api'
                  ? 'Connecting API…'
                  : 'Hydrating WASM…'
                : status.state === 'trapped'
                ? 'WASM trapped'
                : 'Engine error'
            }
            monoLabel
          />
        </div>

        {status.state === 'ready' && (
          <div className="space-y-1.5 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-0)] p-2.5">
            <div className="flex items-center justify-between mono text-[11px] text-[var(--text-2)] tabular">
              <span>{status.nodeCount} nodes</span>
              <span>{status.relCount} rels</span>
            </div>
            <div className="flex items-center justify-between gap-1.5">
              <span
                className="truncate mono text-[10px] text-[var(--text-3)]"
                title={status.storeSha256}
              >
                sha256:{status.storeSha256.slice(0, 12)}…
              </span>
              <CopyButton
                text={status.storeSha256}
                label="SHA"
                className="!min-h-6 !px-1.5 !py-0.5 !text-[10px]"
              />
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={handleToggleEngineMode}
          className={`flex min-h-8 w-full items-center justify-center gap-1.5 rounded-[var(--radius-input)] border px-2.5 py-1 mono text-[11px] transition-colors ${
            enginePreference === 'api'
              ? 'border-[var(--accent-border)] bg-[var(--accent-tint)] text-[var(--accent)]'
              : 'border-[var(--line)] bg-[var(--surface-0)] text-[var(--text-2)] hover:border-[var(--line-strong)] hover:text-[var(--text-1)]'
          }`}
        >
          <Server className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{enginePreference === 'api' ? 'Switch to Offline WASM' : 'Connect Live API'}</span>
        </button>

        {status.mode === 'api' && activeApiEngine && (
          <button
            type="button"
            onClick={() => {
              setMobileNavOpen(false);
              setIngestOpen(true);
            }}
            className="flex min-h-8 w-full items-center justify-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--accent-border)] bg-[var(--accent-tint)] px-2.5 py-1 mono text-[11px] text-[var(--accent)] hover:bg-[var(--accent)]/20"
          >
            <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Ingest Skill / Trace</span>
          </button>
        )}

        <div className="flex items-center justify-between text-[11px] text-[var(--text-3)]">
          <span>Command palette</span>
          <kbd className="rounded border border-[var(--line)] bg-[var(--surface-0)] px-1.5 py-0.5 mono text-[10px] text-[var(--text-2)]">
            ⌘K
          </kbd>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-dvh bg-[var(--surface-0)] text-[var(--text-1)]">
      {/* Skip to Main Content */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-[var(--radius-input)] focus:bg-[var(--accent)] focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-[var(--on-accent)]"
      >
        Skip to main content
      </a>

      {/* Desktop Tinted Sidebar */}
      <aside className="hidden w-60 shrink-0 border-r border-[var(--line)] bg-[var(--surface-1)] lg:sticky lg:top-0 lg:block lg:h-dvh lg:overflow-y-auto">
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile / Tablet Off-Canvas Sidebar */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 flex bg-black/60 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
          role="presentation"
        >
          <aside
            ref={mobileDrawerRef}
            id="mobile-nav-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Mobile navigation"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleMobileDrawerKeyDown}
            className="h-full w-64 overflow-y-auto border-r border-[var(--line)] bg-[var(--surface-1)] shadow-2xl"
          >
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <header className="sticky top-0 z-30 flex min-h-14 items-center justify-between gap-3 border-b border-[var(--line)] bg-[var(--surface-0)]/95 px-4 py-2 backdrop-blur lg:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <button
              ref={mobileMenuBtnRef}
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-expanded={mobileNavOpen}
              aria-controls="mobile-nav-drawer"
              aria-label="Open navigation menu"
              className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)] text-[var(--text-2)] hover:text-[var(--text-1)] lg:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold text-[var(--text-1)]">
                {activeMeta.label}
              </h1>
              <div className="hidden truncate text-xs text-[var(--text-3)] xl:block">
                {activeMeta.subtitle}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span
              title="External fetch/API requests since graph became ready"
              className="noir-pill hidden xl:inline-flex mono text-[11px] text-[var(--text-2)] tabular"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  status.state === 'ready' ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'
                }`}
                aria-hidden="true"
              />
              <span>
                {status.mode === 'wasm'
                  ? `Net calls: ${netSinceReady}`
                  : `API · ${status.nodeCount} nodes`}
              </span>
            </span>

            {status.mode === 'api' && activeApiEngine && (
              <button
                type="button"
                onClick={() => setIngestOpen(true)}
                className="noir-press inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--accent-border)] bg-[var(--accent-tint)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent)]/15"
              >
                <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Ingest</span>
              </button>
            )}

            <button
              type="button"
              onClick={openAndRunJudgeProof}
              aria-label="Run Judge 60s Live Proof"
              className="noir-press inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--accent-border)] bg-[var(--accent-tint)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent)]/15"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">60s Proof</span>
            </button>

            <button
              type="button"
              onClick={() => setProofOpen(true)}
              aria-label="Open verification proof"
              className="noir-press inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)] px-2.5 py-1 text-xs text-[var(--text-2)] hover:border-[var(--line-strong)] hover:text-[var(--text-1)]"
            >
              <FileCheck2 className="h-3.5 w-3.5 text-[var(--text-2)]" aria-hidden="true" />
              <span className="hidden sm:inline">Proof</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setTourOpen((prev) => !prev);
                if (!tourOpen) setActiveTab(TOUR_STEPS[tourStep]?.tab ?? 'subgraph');
              }}
              aria-pressed={tourOpen}
              aria-label="Toggle guided tour"
              className={`noir-press inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] border px-2.5 py-1 text-xs transition-colors ${
                tourOpen
                  ? 'border-[var(--accent)] bg-[var(--accent)] font-semibold text-[var(--on-accent)]'
                  : 'border-[var(--line)] bg-[var(--surface-1)] text-[var(--text-2)] hover:border-[var(--line-strong)] hover:text-[var(--text-1)]'
              }`}
            >
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Tour</span>
            </button>

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
              className="noir-press inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--line)] bg-[var(--surface-1)] px-2 py-1 text-xs text-[var(--text-2)] hover:border-[var(--line-strong)] hover:text-[var(--text-1)]"
            >
              <Command className="h-3.5 w-3.5 text-[var(--text-3)]" aria-hidden="true" />
              <kbd className="rounded border border-[var(--line)] bg-[var(--surface-0)] px-1 py-0.5 mono text-[10px] text-[var(--text-3)]">
                ⌘K
              </kbd>
            </button>

            <LiveCypherTrigger open={drawerOpen} onToggle={() => setDrawerOpen((o) => !o)} />
          </div>
        </header>

        {/* Mobile Tab Strip (visible below lg for instant 1-tap switching) */}
        <div
          role="tablist"
          aria-label="Workspaces"
          className="flex gap-1 overflow-x-auto border-b border-[var(--line)] bg-[var(--surface-1)]/60 px-4 py-1.5 lg:hidden"
        >
          {NAV_ITEMS.map((item, idx) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                ref={(el) => {
                  mobileTabRefs.current[item.key] = el;
                }}
                id={`mobile-tab-${item.key}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`workspace-panel-${item.key}`}
                tabIndex={active ? 0 : -1}
                onKeyDown={(e) => handleMobileTabKeyDown(e, idx)}
                onClick={() => setActiveTab(item.key)}
                className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-[var(--radius-input)] px-2.5 py-1.5 text-xs transition-colors ${
                  active
                    ? 'bg-[var(--accent-tint)] font-medium text-[var(--accent)]'
                    : 'text-[var(--text-2)] hover:text-[var(--text-1)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Workspace Content */}
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1440px] px-4 pt-5 pb-3 focus:outline-none lg:px-6"
        >
          {apiPromptOpen && enginePreference === 'wasm' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleaned = apiUrlInput.trim().replace(/\/+$/, '');
                if (!cleaned) return;
                setApiPromptOpen(false);
                setFallbackNotice(null);
                setApiBaseUrl(cleaned);
                setEnginePreference('api');
              }}
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--line-strong)] bg-[var(--surface-1)] px-4 py-3 text-xs"
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <label htmlFor="live-api-url-input" className="font-medium text-[var(--text-1)]">
                  FastAPI Base URL:
                </label>
                <input
                  id="live-api-url-input"
                  type="url"
                  required
                  value={apiUrlInput}
                  onChange={(e) => setApiUrlInput(e.target.value)}
                  placeholder="http://127.0.0.1:8000"
                  className="min-w-[220px] flex-1 rounded-[var(--radius-input)] border border-[var(--line-strong)] bg-[var(--surface-0)] px-2.5 py-1 mono text-xs text-[var(--text-1)]"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="inline-flex min-h-7 items-center rounded-[var(--radius-input)] bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-[var(--on-accent)] hover:bg-[var(--accent-hover)]"
                >
                  Connect
                </button>
                <button
                  type="button"
                  onClick={() => setApiPromptOpen(false)}
                  className="inline-flex min-h-7 items-center rounded-[var(--radius-input)] border border-[var(--line)] px-2.5 py-1 text-xs text-[var(--text-2)] hover:text-[var(--text-1)]"
                >
                  Stay Offline
                </button>
              </div>
            </form>
          )}

          {fallbackNotice && (
            <div
              role="status"
              aria-live="polite"
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--warning)]/50 bg-[var(--warning-tint)] px-4 py-2.5 text-xs text-[var(--text-1)]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--warning)]" aria-hidden="true" />
                <span className="mono">{fallbackNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setFallbackNotice(null)}
                aria-label="Dismiss fallback notice"
                className="inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center rounded-[var(--radius-input)] text-[var(--text-2)] hover:bg-[var(--surface-2)] hover:text-[var(--text-1)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {(uiError || status.state === 'trapped' || status.state === 'error') && (
            <div
              role="alert"
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--danger)]/50 bg-[var(--danger-tint)] px-4 py-3 text-xs text-[var(--text-1)]"
            >
              <span className="mono">
                {uiError ??
                  status.errorMessage ??
                  (status.state === 'trapped'
                    ? 'WASM runtime trapped. Reinitialize the engine to restore state.'
                    : 'SkillLedger engine encountered an error.')}
              </span>
              {(status.state === 'trapped' || status.state === 'error') && (
                <button
                  type="button"
                  onClick={() => void bootEngine(enginePreference, apiBaseUrl, true)}
                  className="inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--danger)]/60 bg-[var(--surface-1)] px-2.5 py-1 text-xs font-medium text-[var(--text-1)] hover:bg-[var(--surface-2)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {status.mode === 'wasm' || status.state === 'trapped'
                      ? 'Reinitialize WASM Engine'
                      : 'Retry Hydration'}
                  </span>
                </button>
              )}
            </div>
          )}

          {status.state === 'ready' && bundle && (
            <div className="noir-card mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-input)] px-3.5 py-2 text-xs text-[var(--text-2)]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-[var(--success)]" aria-hidden="true" />
                <span>
                  Ready. <strong className="text-[var(--text-1)]">{status.nodeCount}</strong> nodes and{' '}
                  <strong className="text-[var(--text-1)]">{status.relCount}</strong> relationships loaded into{' '}
                  <code className="mono text-[var(--text-1)]">
                    {status.mode === 'api' ? 'Relate API' : 'Relate (WebAssembly)'}
                  </code>
                  {status.mode === 'wasm' ? ' in this tab. Zero server calls.' : '.'}
                </span>
              </div>
              <span className="mono text-[11px] text-[var(--text-3)] tabular">
                {status.hydrationMs.toFixed(0)} ms boot · {bundle.sample_tasks.length} tasks · 384-d cosine
              </span>
            </div>
          )}

          {status.state === 'ready' && bundle && (
            <LedgerOverview
              tab={activeTab}
              auditFilter={auditFilter}
              activeSteps={activeStepCount}
              taskQuery={activeQueryLabel}
              selectedFlagId={selectedFlagId}
              loading={activeTab === 'audit' ? tab2Loading : activeTab === 'whatif' ? tab3Loading : tab1Loading}
              sha256={status.storeSha256}
              bundle={bundle}
              recall={tab1Data}
              audit={tab2Data}
              simulation={tab3Data}
              onNavigate={navigateLens}
              onInspect={inspectQuery}
            />
          )}

          {status.state === 'booting' && !bundle ? (
            <div className="space-y-4" aria-live="polite" aria-busy="true">
              <div className="noir-card space-y-2 rounded-[var(--radius-card)] px-4 py-3 text-xs text-[var(--text-2)]">
                <div className="flex items-center justify-between gap-2">
                  <span>
                    {status.mode === 'api' ? (
                      <>
                        Connecting to <code className="mono text-[var(--accent)]">FastAPI + relate-db</code>…
                      </>
                    ) : (
                      <>
                        Loading the coding skill graph into{' '}
                        <code className="mono text-[var(--accent)]">Relate (WebAssembly)</code> in this browser — no server
                      </>
                    )}
                  </span>
                  <span className="mono text-[var(--text-3)]">384-d cosine + fulltext</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-0)]">
                  <div className="noir-skeleton h-full w-2/3 rounded-full bg-[var(--accent)]" />
                </div>
              </div>
              <PanelSkeleton rows={2} heightClass="h-28" />
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="lg:col-span-7">
                  <PanelSkeleton rows={7} heightClass="h-[440px]" />
                </div>
                <div className="lg:col-span-5">
                  <PanelSkeleton rows={7} heightClass="h-[440px]" />
                </div>
              </div>
            </div>
          ) : status.state === 'error' && !bundle ? (
            <div className="rounded-[var(--radius-card)] border border-[var(--danger)]/50 bg-[var(--surface-1)] p-8 text-center">
              <p className="text-sm font-semibold text-[var(--text-1)]">
                Unable to initialize SkillLedger engine
              </p>
              <p className="mt-1 mono text-xs text-[var(--text-3)]">
                {status.errorMessage ?? 'Unknown engine initialization failure'}
              </p>
              <button
                type="button"
                onClick={() => void bootEngine(enginePreference, apiBaseUrl, true)}
                className="mt-4 inline-flex min-h-9 items-center gap-2 rounded-[var(--radius-input)] bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--on-accent)] hover:bg-[var(--accent-hover)]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry Hydration</span>
              </button>
            </div>
          ) : (
            <div
              id={`workspace-panel-${activeTab}`}
              role="tabpanel"
              aria-labelledby={isDesktop ? `desktop-tab-${activeTab}` : `mobile-tab-${activeTab}`}
            >
              {activeTab === 'subgraph' && (
                <Tab1TaskSubgraph
                  sampleTasks={bundle?.sample_tasks ?? []}
                  selectedTaskId={selectedTaskId}
                  onSelectTaskId={setSelectedTaskId}
                  loading={tab1Loading}
                  result={tab1Data}
                  supportsSemanticQuery={Boolean(status.supportsSemanticQuery)}
                  onRunTask={(t) => void runTask(t)}
                  onRunKeywordSearch={(kw) => void runKeyword(kw)}
                  onStartAutoDemo={startAutoDemo}
                  autoDemoRunning={autoDemoRunning}
                  onInspectWhyFlow={() => setActiveTab('why')}
                />
              )}

              {activeTab === 'why' && (
                <Suspense fallback={<PanelSkeleton rows={8} heightClass="h-[520px]" />}>
                  <Tab2WhyFlow
                    taskQuery={activeQueryLabel}
                    loading={tab1Loading}
                    result={tab1Data}
                    xray={xrayData}
                    xrayLoading={xrayLoading}
                    onRefreshXray={() => void runXRay()}
                    onNavigateTab={setActiveTab}
                  />
                </Suspense>
              )}

              {activeTab === 'audit' && (
                <Suspense fallback={<PanelSkeleton rows={8} heightClass="h-[520px]" />}>
                  <Tab2DriftAudit
                    loading={tab2Loading}
                    data={tab2Data}
                    filter={auditFilter}
                    onFilterChange={setAuditFilter}
                    engineMode={status.mode}
                    onRefresh={() => void runAudit()}
                    xrayLoading={xrayLoading}
                    xrayData={xrayData}
                    diffLoading={diffLoading}
                    diffResult={diffResult}
                    onRefreshXRay={() => void runXRay()}
                    onRunDiff={(fn, md) => void runDiff(fn, md)}
                  />
                </Suspense>
              )}

              {activeTab === 'whatif' && (
                <Suspense fallback={<PanelSkeleton rows={8} heightClass="h-[520px]" />}>
                  <Tab3WhatIf
                    flagOptions={flagOptions}
                    selectedFlagId={selectedFlagId}
                    onSelectFlagId={setSelectedFlagId}
                    engineMode={status.mode}
                    loading={tab3Loading}
                    result={tab3Data}
                    onSimulate={(fid) => void runWhatIf(fid)}
                    repairLoading={repairLoading}
                    repairResult={repairData}
                    onPreviewRepair={(fid) => void runPreviewRepair(fid)}
                  />
                </Suspense>
              )}

              {activeTab === 'diff' && (
                <Suspense fallback={<PanelSkeleton rows={8} heightClass="h-[520px]" />}>
                  <Tab5GraphDiffXRay
                    xrayLoading={xrayLoading}
                    xrayData={xrayData}
                    diffLoading={diffLoading}
                    diffResult={diffResult}
                    onRefreshXRay={() => void runXRay()}
                    onRunDiff={(fn, md) => void runDiff(fn, md)}
                  />
                </Suspense>
              )}

              {activeTab === 'console' && (
                <Suspense fallback={<PanelSkeleton rows={8} heightClass="h-[520px]" />}>
                  <Tab4ConsoleBitemporal
                    presets={consolePresets}
                    scopes={scopes}
                    engineMode={status.mode}
                    resetKey={consoleResetKey}
                    cypher={consoleCypher}
                    onCypherChange={setConsoleCypher}
                    paramsJson={consoleParamsJson}
                    onParamsJsonChange={setConsoleParamsJson}
                    scopeFilter={bitemporalScope}
                    onScopeFilterChange={setBitemporalScope}
                    targetDate={bitemporalDate}
                    onTargetDateChange={setBitemporalDate}
                    onExecuteConsole={executeConsole}
                    bitemporalRows={bitemporalRows}
                    bitemporalLoading={bitemporalLoading}
                    onRunBitemporal={(sc, dt) => void runBitemporal(sc, dt)}
                  />
                </Suspense>
              )}
            </div>
          )}
        </main>
        <SiteFooter />
      </div>

      {/* Lazy Overlays */}
      {drawerOpen && (
        <Suspense fallback={null}>
          <LiveCypherDrawer
            open={drawerOpen}
            initialRecordId={drawerRecordId}
            onClose={() => {
              setDrawerOpen(false);
              setDrawerRecordId(undefined);
            }}
            engineMode={status.mode}
            onOpenInConsole={(c, p) => {
              setConsoleCypher(c);
              setConsoleParamsJson(p);
              setActiveTab('console');
            }}
          />
        </Suspense>
      )}

      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            engineMode={status.mode}
            sampleTasks={bundle?.sample_tasks ?? []}
            flagOptions={flagOptions}
            onSwitchTab={setActiveTab}
            onRunTask={(t) => void runTask(t)}
            onRunAudit={() => void runAudit()}
            onRunWhatIf={(fid) => void runWhatIf(fid)}
            onRunXRay={() => void runXRay()}
            onRunBitemporalPreset={(iso) => void runBitemporal('all', iso)}
            onToggleInspector={() => setDrawerOpen((o) => !o)}
            onOpenJudgeProof={openAndRunJudgeProof}
          />
        </Suspense>
      )}

      {activeApiEngine && ingestOpen && (
        <Suspense fallback={null}>
          <IngestModal
            open={ingestOpen}
            targetOrigin={status.apiBaseUrl ?? window.location.origin}
            onClose={() => setIngestOpen(false)}
            onIngestTrace={async (payload, token) => {
              const res = await activeApiEngine.ingestTrace(payload, token);
              await bootEngine('api', apiBaseUrl);
              return res;
            }}
            onIngestSkill={async (filename, markdown, token) => {
              const res = await activeApiEngine.ingestSkill(filename, markdown, token);
              await bootEngine('api', apiBaseUrl);
              return res;
            }}
          />
        </Suspense>
      )}
      {judgeProofOpen && (
        <Suspense fallback={null}>
          <JudgeProofModal
            open={judgeProofOpen}
            onClose={() => setJudgeProofOpen(false)}
            running={judgeProofRunning}
            report={judgeProofReport}
            error={judgeProofError}
            engineMode={status.mode}
            onRunProof={() => void runJudgeProof()}
            onJumpToTab={setActiveTab}
          />
        </Suspense>
      )}

      <ProofModal
        open={proofOpen}
        onClose={() => setProofOpen(false)}
        status={status}
        bundle={bundle}
        networkRequestsSinceReady={netSinceReady}
      />

      <TourOverlay
        open={tourOpen}
        stepIndex={tourStep}
        onStepChange={handleTourStepChange}
        onRunStepAction={handleTourStepAction}
        onStartAutoDemo={startAutoDemo}
        autoDemoRunning={autoDemoRunning}
        onClose={() => {
          setTourOpen(false);
          setAutoDemoRunning(false);
          demoTimersRef.current.forEach((id) => window.clearTimeout(id));
          demoTimersRef.current = [];
        }}
      />
    </div>
  );
}

export default App;
