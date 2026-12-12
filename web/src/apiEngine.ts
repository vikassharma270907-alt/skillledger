import type { SkillLedgerEngine } from './engineClient';
import type { ActiveFlagOption } from './components/Tab3WhatIf';
import type { ConsolePreset } from './components/Tab4ConsoleBitemporal';
import type {
  BitemporalClaimRow,
  DriftAuditPayload,
  EngineStatus,
  GroundingSummary,
  JudgeSelfCheckReport,
  LiveCypherRecord,
  RepairPreviewPayload,
  SampleTaskEntry,
  SeedBundle,
  SkillDiffPayload,
  SkillXRayPayload,
  TaskSubgraphPayload,
  WhatIfPayload,
  WireEnvelope,
} from './types';
import { executeJudgeSelfCheck } from './judgeSelfCheck';

function normalizeCanonicalIso(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
    const withT = trimmed.replace(' ', 'T');
    return withT.length === 16 ? `${withT}:00Z` : `${withT}Z`;
  }
  return trimmed;
}

function mapGroundingSummary(raw: Record<string, unknown> | undefined | null): GroundingSummary | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const traceCount = Number(raw.traceCount ?? raw.trace_count ?? 0);
  const passCount = Number(raw.passCount ?? raw.pass_count ?? 0);
  const passRatePct =
    raw.passRatePct != null || raw.pass_rate_pct != null
      ? Number(raw.passRatePct ?? raw.pass_rate_pct)
      : traceCount > 0
      ? Number(((passCount / traceCount) * 100).toFixed(1))
      : 0;
  return {
    traceCount,
    avgWeight: Number(raw.avgWeight ?? raw.avg_weight ?? 1),
    lowConfidenceCount: Number(raw.lowConfidenceCount ?? raw.low_confidence_count ?? 0),
    passRatePct,
    avgClaimGrounding:
      raw.avgClaimGrounding != null || raw.avg_claim_grounding != null
        ? Number(raw.avgClaimGrounding ?? raw.avg_claim_grounding)
        : undefined,
  };
}

interface ApiHealthResponse {
  status: string;
  mode: 'api';
  engine: string;
  embedding_model: string;
  dimensions: number;
  sha256: string;
  manifest_sha256?: string | null;
  manifest_match?: boolean | null;
  node_count: number;
  rel_count: number;
  total_flat_tokens: number;
}

interface ApiMetaResponse {
  flags: ActiveFlagOption[];
  scopes: string[];
  sample_tasks: Array<Omit<SampleTaskEntry, 'embedding'>>;
  queries: Record<string, string>;
}

export class SkillLedgerApiEngine implements SkillLedgerEngine {
  private readonly baseUrl: string;
  private onCypherRecord?: (rec: LiveCypherRecord) => void;
  private cachedFlags: ActiveFlagOption[] = [];
  private cachedScopes: string[] = [];
  private cachedBundle: SeedBundle | null = null;

  constructor(baseUrl: string, onCypherRecord?: (rec: LiveCypherRecord) => void) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.onCypherRecord = onCypherRecord;
  }

  private url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private emitTrace(trace?: LiveCypherRecord | null): void {
    if (trace && this.onCypherRecord) {
      this.onCypherRecord(trace);
    }
  }

  private async requestJson<T>(
    path: string,
    init?: RequestInit,
    timeoutMs = 15000
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(this.url(path), {
        ...init,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(init?.headers ?? {}),
        },
      });
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try {
          const errBody = (await resp.json()) as { detail?: unknown };
          if (errBody?.detail) {
            detail = typeof errBody.detail === 'string' ? errBody.detail : JSON.stringify(errBody.detail);
          }
        } catch {
          // ignore non-json errors
        }
        throw new Error(detail);
      }
      const contentType = resp.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        throw new Error(
          `Expected JSON from ${this.url(path)} but received '${contentType || 'non-JSON'}'. Configure VITE_API_BASE_URL or start FastAPI.`
        );
      }
      return (await resp.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async boot(): Promise<{ status: EngineStatus; bundle: SeedBundle }> {
    const t0 = performance.now();
    const health = await this.requestJson<ApiHealthResponse>('/api/health', undefined, 10000);
    const meta = await this.requestJson<ApiMetaResponse>('/api/meta', undefined, 10000);
    const hydrationMs = performance.now() - t0;

    this.cachedFlags = meta.flags;
    this.cachedScopes = meta.scopes;

    const status: EngineStatus = {
      state: 'ready',
      mode: 'api',
      supportsSemanticQuery: true,
      apiBaseUrl: this.baseUrl || window.location.origin,
      hydrationMs,
      nodeCount: health.node_count,
      relCount: health.rel_count,
      storeSha256: health.sha256,
      corpusSha256: health.manifest_sha256 ?? health.sha256,
      bundleSource: this.url('/api/health'),
    };

    const syntheticBundle: SeedBundle = {
      version: 'api-live',
      embedding_model: health.embedding_model,
      dimensions: health.dimensions,
      corpus_sha256: health.sha256,
      schema_ddl: [],
      queries: meta.queries,
      sample_tasks: meta.sample_tasks.map((t) => ({ ...t, embedding: [] })),
      nodes: {
        skills: [],
        steps: [],
        tools: [],
        flags: meta.flags.map((f) => ({ id: f.id, tool_id: f.toolId, name: f.name, live_status: f.liveStatus })),
        examples: [],
        claims: [],
        traces: [],
      },
      relationships: {
        has_step: [],
        depends_on: [],
        uses_tool: [],
        requires_flag: [],
        has_flag: [],
        exemplified_by: [],
        grounded_in: [],
        asserts: [],
        supersedes: [],
        conflicts_with: [],
      },
      stats: {
        total_nodes: health.node_count,
        total_relationships: health.rel_count,
        total_flat_tokens: health.total_flat_tokens,
      },
    };

    this.cachedBundle = syntheticBundle;
    return { status, bundle: syntheticBundle };
  }

  async getActiveFlagOptions(): Promise<ActiveFlagOption[]> {
    if (this.cachedFlags.length > 0) return this.cachedFlags;
    const meta = await this.requestJson<ApiMetaResponse>('/api/meta');
    this.cachedFlags = meta.flags;
    return meta.flags;
  }

  async getClaimScopes(): Promise<string[]> {
    if (this.cachedScopes.length > 0) return this.cachedScopes;
    const meta = await this.requestJson<ApiMetaResponse>('/api/meta');
    this.cachedScopes = meta.scopes;
    return meta.scopes;
  }

  async runTaskSubgraph(task: SampleTaskEntry): Promise<TaskSubgraphPayload> {
    const res = await this.requestJson<{
      payload: TaskSubgraphPayload;
      grounding_summary?: Record<string, unknown>;
      cypher_trace: LiveCypherRecord;
    }>('/api/recall', {
      method: 'POST',
      body: JSON.stringify({ task: task.query, k: 6, top_seeds: 4, mode: 'hybrid' }),
    });
    this.emitTrace(res.cypher_trace);
    return {
      ...res.payload,
      groundingSummary:
        res.payload.groundingSummary ?? mapGroundingSummary(res.grounding_summary),
    };
  }

  async runKeywordSearch(keyword: string): Promise<TaskSubgraphPayload> {
    const res = await this.requestJson<{
      payload: TaskSubgraphPayload;
      grounding_summary?: Record<string, unknown>;
      cypher_trace: LiveCypherRecord;
    }>('/api/recall', {
      method: 'POST',
      body: JSON.stringify({ task: keyword, k: 6, top_seeds: 4, mode: 'hybrid' }),
    });
    this.emitTrace(res.cypher_trace);
    return {
      ...res.payload,
      groundingSummary:
        res.payload.groundingSummary ?? mapGroundingSummary(res.grounding_summary),
    };
  }

  async runDriftAudit(): Promise<DriftAuditPayload> {
    const res = await this.requestJson<{
      payload: DriftAuditPayload;
      grounding_summary?: Record<string, unknown>;
      cypher_traces: LiveCypherRecord[];
    }>('/api/audit');
    for (const tr of res.cypher_traces ?? []) {
      this.emitTrace(tr);
    }
    return {
      ...res.payload,
      groundingSummary:
        res.payload.groundingSummary ?? mapGroundingSummary(res.grounding_summary),
    };
  }

  async runWhatIfSimulation(flagId: string): Promise<WhatIfPayload> {
    const res = await this.requestJson<{
      payload: WhatIfPayload;
      cypher_trace: LiveCypherRecord;
    }>('/api/whatif', {
      method: 'POST',
      body: JSON.stringify({ flag_id: flagId }),
    });
    this.emitTrace(res.cypher_trace);
    return res.payload;
  }

  async previewRepair(flagId: string): Promise<RepairPreviewPayload> {
    const res = await this.requestJson<Record<string, unknown>>('/api/repair-preview', {
      method: 'POST',
      body: JSON.stringify({ flag_id: flagId }),
    });
    this.emitTrace(res.cypher_trace as LiveCypherRecord | undefined);
    const payload = (res.payload && typeof res.payload === 'object' ? res.payload : res) as Record<
      string,
      unknown
    >;
    const rawPatches = Array.isArray(payload.repairedPatches ?? payload.repaired_patches)
      ? ((payload.repairedPatches ?? payload.repaired_patches) as Array<Record<string, unknown>>)
      : [];
    return {
      flagId: String(payload.flagId ?? payload.flag_id ?? flagId),
      flagName: String(payload.flagName ?? payload.flag_name ?? flagId),
      beforeDriftCount: Number(payload.beforeDriftCount ?? payload.before_drift_count ?? 0),
      afterRepairDriftCount: Number(
        payload.afterRepairDriftCount ?? payload.after_repair_drift_count ?? 0
      ),
      repairedStepsCount: Number(
        payload.repairedStepsCount ??
          payload.repaired_patch_count ??
          payload.repaired_steps_count ??
          rawPatches.length
      ),
      repairedPatches: rawPatches.map((p) => ({
        stepId: String(p.stepId ?? p.step_id ?? ''),
        stepTitle: String(p.stepTitle ?? p.step_title ?? p.step_id ?? ''),
        skillId: String(p.skillId ?? p.skill_id ?? ''),
        lineNo: p.lineNo != null ? Number(p.lineNo) : p.line_no != null ? Number(p.line_no) : null,
        before: String(p.before ?? ''),
        after: String(p.after ?? ''),
        action: String(p.action ?? p.kind ?? 'PATCH_FLAG'),
      })),
      beforeDigest: String(payload.beforeDigest ?? payload.sha256_before ?? ''),
      afterDigest: String(payload.afterDigest ?? payload.sha256_after ?? ''),
      sourceSha256Unchanged: Boolean(
        payload.sourceSha256Unchanged ?? payload.source_sha256_unchanged ?? true
      ),
      elapsedMs: Number(payload.elapsedMs ?? payload.elapsed_ms ?? 0),
    };
  }

  async runBitemporalAudit(scope: string, targetDateIso: string): Promise<BitemporalClaimRow[]> {
    const canonicalDate = normalizeCanonicalIso(targetDateIso);
    const res = await this.requestJson<{
      claims: BitemporalClaimRow[];
      cypher_trace: LiveCypherRecord;
    }>('/api/bitemporal', {
      method: 'POST',
      body: JSON.stringify({ scope: scope || 'all', as_of: canonicalDate }),
    });
    this.emitTrace(res.cypher_trace);
    return res.claims;
  }

  async runReadOnlyConsole(
    rawCypher: string,
    paramsJson: string,
    mode: 'RUN' | 'EXPLAIN' | 'PROFILE'
  ): Promise<{ envelope: WireEnvelope; guardBlocked?: string }> {
    let parsedParams: Record<string, unknown> = {};
    try {
      const trimmed = paramsJson.trim();
      const parsed: unknown = trimmed ? JSON.parse(trimmed) : {};
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('$params must be a JSON object (e.g. {"flag_id": "..."})');
      }
      parsedParams = parsed as Record<string, unknown>;
    } catch (err) {
      return {
        envelope: {
          columns: [],
          rows: [],
          stats: {},
          error: `Invalid $params JSON: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
    }

    const res = await this.requestJson<{
      envelope: WireEnvelope;
      guard_blocked?: string | null;
      cypher_trace?: LiveCypherRecord;
    }>('/api/cypher', {
      method: 'POST',
      body: JSON.stringify({ cypher: rawCypher, params: parsedParams, mode }),
    });
    this.emitTrace(res.cypher_trace);
    return {
      envelope: res.envelope,
      guardBlocked: res.guard_blocked ?? undefined,
    };
  }

  async getXray(): Promise<SkillXRayPayload> {
    const res = await this.requestJson<{
      skills: Array<{
        skill_id: string;
        name: string;
        domain: string;
        version: string;
        source_file: string;
        flat_tokens: number;
        step_count: number;
        sum_step_tokens: number;
        example_coverage_pct: number;
        trace_coverage_pct: number;
        trace_pass_rate_pct: number;
        flag_drift_count: number;
        undocumented_flag_count: number;
        contradiction_count: number;
        coverage_gap_count: number;
        conflict_count: number;
        health_score: number;
        risk_tier: 'critical' | 'attention' | 'healthy';
        grounding_confidence_pct?: number;
      }>;
      patches: Array<{
        kind:
          | 'REPLACE_DEPRECATED_SYNTAX'
          | 'FIX_FLAG_SEPARATOR'
          | 'REMOVE_DEPRECATED_FLAG'
          | 'ALIGN_FLAG_SYNTAX'
          | 'ADD_REQUIRED_FLAG'
          | 'RECONCILE_CONTRADICTION';
        severity: 'critical' | 'high' | 'medium';
        skill_id: string;
        step_id: string;
        step_title: string;
        line_no: number | null;
        before: string;
        after: string;
        reason: string;
      }>;
      summary: {
        total_skills: number;
        critical_skills: number;
        attention_skills: number;
        healthy_skills: number;
        avg_health_score: number;
        total_patches: number;
      };
      elapsed_ms: number;
      cypher_trace?: LiveCypherRecord;
    }>('/api/xray');
    this.emitTrace(res.cypher_trace);
    return {
      skills: res.skills.map((s) => ({
        skillId: s.skill_id,
        name: s.name,
        domain: s.domain,
        version: s.version,
        sourceFile: s.source_file,
        flatTokens: s.flat_tokens,
        stepCount: s.step_count,
        sumStepTokens: s.sum_step_tokens,
        exampleCoveragePct: s.example_coverage_pct,
        traceCoveragePct: s.trace_coverage_pct,
        tracePassRatePct: s.trace_pass_rate_pct,
        flagDriftCount: s.flag_drift_count,
        undocumentedFlagCount: s.undocumented_flag_count,
        contradictionCount: s.contradiction_count,
        coverageGapCount: s.coverage_gap_count,
        conflictCount: s.conflict_count,
        healthScore: s.health_score,
        riskTier: s.risk_tier,
        groundingConfidencePct: s.grounding_confidence_pct,
      })),
      patches: res.patches.map((p) => ({
        kind: p.kind,
        severity: p.severity,
        skillId: p.skill_id,
        stepId: p.step_id,
        stepTitle: p.step_title,
        lineNo: p.line_no,
        before: p.before,
        after: p.after,
        reason: p.reason,
      })),
      summary: {
        totalSkills: res.summary.total_skills,
        criticalSkills: res.summary.critical_skills,
        attentionSkills: res.summary.attention_skills,
        healthySkills: res.summary.healthy_skills,
        avgHealthScore: res.summary.avg_health_score,
        totalPatches: res.summary.total_patches,
      },
      elapsedMs: res.elapsed_ms,
    };
  }

  async diffSkill(markdown: string, filename = 'candidate-skill.md'): Promise<SkillDiffPayload> {
    const res = await this.requestJson<{
      skill_id: string;
      summary: {
        nodes_added: number;
        nodes_removed: number;
        nodes_changed: number;
        nodes_unchanged: number;
        edges_added: number;
        edges_removed: number;
        edges_changed: number;
        token_delta: number;
        contract_warnings: number;
      };
      node_diffs: Array<{
        id: string;
        title: string;
        diff_status: 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED';
        changed_fields: string[];
        token_delta: number;
      }>;
      edge_diffs: Array<{
        id: string;
        source: string;
        target: string;
        rel_type: string;
        diff_status: 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED';
        syntax?: string;
      }>;
      contract_warnings: Array<{
        step_id: string;
        flag_id: string;
        severity: 'high' | 'medium';
        message: string;
      }>;
      nodes: SkillDiffPayload['nodes'];
      edges: SkillDiffPayload['edges'];
      elapsed_ms: number;
      cypher_trace?: LiveCypherRecord;
    }>('/api/diff', {
      method: 'POST',
      body: JSON.stringify({ filename, markdown }),
    });
    this.emitTrace(res.cypher_trace);
    return {
      skillId: res.skill_id,
      summary: {
        nodesAdded: res.summary.nodes_added,
        nodesRemoved: res.summary.nodes_removed,
        nodesChanged: res.summary.nodes_changed,
        nodesUnchanged: res.summary.nodes_unchanged,
        edgesAdded: res.summary.edges_added,
        edgesRemoved: res.summary.edges_removed,
        edgesChanged: res.summary.edges_changed,
        tokenDelta: res.summary.token_delta,
        contractWarnings: res.summary.contract_warnings,
      },
      nodeDiffs: res.node_diffs.map((n) => ({
        id: n.id,
        title: n.title,
        diffStatus: n.diff_status,
        changedFields: n.changed_fields,
        tokenDelta: n.token_delta,
      })),
      edgeDiffs: res.edge_diffs.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        relType: e.rel_type,
        diffStatus: e.diff_status,
        syntax: e.syntax,
      })),
      contractWarnings: res.contract_warnings.map((w) => ({
        stepId: w.step_id,
        flagId: w.flag_id,
        severity: w.severity,
        message: w.message,
      })),
      nodes: res.nodes,
      edges: res.edges,
      elapsedMs: res.elapsed_ms,
    };
  }

  async runJudgeSelfCheck(): Promise<JudgeSelfCheckReport> {
    if (!this.cachedBundle) {
      const booted = await this.boot();
      this.cachedBundle = booted.bundle;
    }
    return executeJudgeSelfCheck(this, this.cachedBundle, 'api');
  }

  async ingestSkill(
    filename: string,
    markdown: string,
    adminToken: string
  ): Promise<{ skill_id: string; step_count: number; sha256: string }> {
    return this.requestJson(
      '/api/ingest/skill',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ filename, markdown, rebuild_seed_bundle: true }),
      },
      60000
    );
  }

  async ingestTrace(
    trace: {
      id: string;
      step_id: string;
      observed_status: 'PASS' | 'FAIL' | 'SKIP' | 'ERROR';
      command: string;
      notes: string;
      exit_code: number;
    },
    adminToken: string
  ): Promise<{ trace_id: string; sha256: string }> {
    return this.requestJson(
      '/api/ingest/trace',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          ...trace,
          session_id: 'sess-web-ui',
          executed_at: new Date().toISOString(),
          rebuild_seed_bundle: true,
        }),
      },
      60000
    );
  }

  getConsolePresets(bundle: SeedBundle): ConsolePreset[] {
    const presets: ConsolePreset[] = [
      {
        id: 'schema',
        label: 'Schema Introspection',
        cypher: 'CALL db.schema.nodeTypeProperties()',
        paramsJson: '{}',
      },
      {
        id: 'skill_counts',
        label: 'Skills & Token Totals',
        cypher:
          'MATCH (s:Skill)-[:HAS_STEP]->(st:Step)\nRETURN s.id AS skill_id, s.domain AS domain, s.total_tokens AS flat_tokens, count(st) AS step_count, sum(st.token_cost) AS sum_step_tokens\nORDER BY step_count DESC LIMIT 20',
        paramsJson: '{}',
      },
    ];

    for (const [k, q] of Object.entries(bundle.queries ?? {})) {
      if (k.startsWith('q01')) {
        const firstQuery = bundle.sample_tasks[0]?.query ?? 'RefCell trap';
        const cleanTokens =
          firstQuery
            .replace(/[^a-zA-Z0-9\s_]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim() || 'relate';
        presets.push({
          id: k,
          label: k,
          cypher: [
            'MATCH (seed:Step)',
            'SEARCH seed IN (FULLTEXT INDEX step_fulltext FOR $q_text LIMIT $k) SCORE AS f_score',
            'WHERE coalesce(seed.deprecated, false) = false',
            'WITH seed, f_score ORDER BY f_score DESC, seed.id ASC LIMIT $top_seeds',
            'MATCH (seed)-[:DEPENDS_ON*0..5]->(req:Step)',
            'WHERE coalesce(req.deprecated, false) = false',
            'RETURN req.id AS step_id, req.skill_id AS skill_id, req.title AS title, max(f_score) AS score, collect(DISTINCT seed.id) AS matched_by_seeds',
            'ORDER BY score DESC, step_id ASC LIMIT 25',
          ].join('\n'),
          paramsJson: JSON.stringify({ q_text: cleanTokens, k: 6, top_seeds: 4 }),
        });
        continue;
      }

      let paramsJson = '{}';
      if (k.startsWith('q05')) {
        paramsJson = JSON.stringify({ flag_id: bundle.nodes.flags[0]?.id ?? 'relate-query--mode' });
      } else if (k.startsWith('q06')) {
        paramsJson = JSON.stringify({ scope: 'all', as_of: '2026-11-20T00:00:00Z' });
      }
      presets.push({ id: k, label: k, cypher: q, paramsJson });
    }
    return presets;
  }
}
