import init, { RelateDb } from '@relate/relate-wasm';
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';
import { isWasmTrap } from '@relate/relate-wasm/trap.js';
import { parseEnvelope } from '@relate/relate-wasm/envelope.js';
import type {
  BitemporalClaimRow,
  ContradictionRow,
  CoverageAndConflictRow,
  DriftAuditPayload,
  EngineStatus,
  FlagDriftRow,
  GraphEdgeData,
  GraphNodeData,
  GroundingSummary,
  JudgeSelfCheckReport,
  LiveCypherRecord,
  RepairPatchItem,
  RepairPreviewPayload,
  SampleTaskEntry,
  SeedBundle,
  SkillDiffPayload,
  SkillXRayPayload,
  StepRecallRow,
  TaskSubgraphPayload,
  WhatIfAffectedRow,
  WhatIfPayload,
  WireEnvelope,
} from './types';
import type { SkillLedgerEngine } from './engineClient';
import type { ActiveFlagOption } from './components/Tab3WhatIf';
import type { ConsolePreset } from './components/Tab4ConsoleBitemporal';
import { executeJudgeSelfCheck } from './judgeSelfCheck';
import {
  buildSkillXRayFromWasm,
  diffCandidateSkillAgainstBaseline,
  parseCandidateSkillMarkdown,
} from './skillDiffWasm';
import { topologicalOrderSteps } from './utils/topoSort';

const WRITE_KEYWORD_RE = /\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD\s+CSV|FOREACH)\b/i;
const WRITE_PLAN_OP_RE =
  /Create|Merge|Delete|DetachDelete|SetProperty|SetProperties|SetLabels|RemoveProperty|RemoveLabels|DropIndex|DropConstraint|CreateIndex|CreateConstraint|LoadCsv|Foreach/i;

function stripLeadingComments(cypher: string): string {
  let s = cypher.trimStart();
  while (s.length > 0) {
    if (s.startsWith('//')) {
      const nl = s.indexOf('\n');
      s = nl !== -1 ? s.slice(nl + 1).trimStart() : '';
    } else if (s.startsWith('/*')) {
      const end = s.indexOf('*/', 2);
      if (end === -1) return '';
      s = s.slice(end + 2).trimStart();
    } else {
      break;
    }
  }
  return s;
}

function stripCypherStringsAndComments(cypher: string): string {
  const out: string[] = [];
  let i = 0;
  const n = cypher.length;
  while (i < n) {
    const ch = cypher[i];
    const nxt = i + 1 < n ? cypher[i + 1] : '';
    if (ch === '/' && nxt === '/') {
      i += 2;
      while (i < n && cypher[i] !== '\n') i += 1;
      out.push(' ');
      continue;
    }
    if (ch === '/' && nxt === '*') {
      i += 2;
      while (i + 1 < n && !(cypher[i] === '*' && cypher[i + 1] === '/')) i += 1;
      i = i + 1 < n ? i + 2 : n;
      out.push(' ');
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < n) {
        const c = cypher[i];
        if (c === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      out.push(` ${quote}${quote} `);
      continue;
    }
    if (ch === '`') {
      i += 1;
      const ident: string[] = [];
      while (i < n) {
        if (cypher[i] === '`') {
          if (i + 1 < n && cypher[i + 1] === '`') {
            ident.push('`');
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        ident.push(cypher[i]);
        i += 1;
      }
      // Preserve backticked identifier text so ``CALL `db`...`` or `` `CREATE` `` cannot bypass regex guards
      out.push(` ${ident.join('')} `);
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join('');
}

function sanitizeFulltextQuery(raw: string): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9\s_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'relate';
}

let wasmInitialized = false;
let dbInstance: RelateDb | null = null;
let cachedBundle: SeedBundle | null = null;
let cachedStatus: EngineStatus | null = null;
let bootPromise: Promise<{ status: EngineStatus; bundle: SeedBundle }> | null = null;
let cachedSkillById: Map<string, Record<string, unknown>> | null = null;
let cachedStepTitleById: Map<string, string> | null = null;
let queueTail: Promise<unknown> = Promise.resolve();
let recordCounter = 0;
let trapHandler: ((msg: string) => void) | null = null;

function handleWasmTrap(err: unknown): boolean {
  if (!isWasmTrap(err)) return false;
  dbInstance = null;
  bootPromise = null;
  cachedStatus = null;
  const msg = err instanceof Error ? err.message : String(err);
  trapHandler?.(msg);
  return true;
}

function getSkillById(bundle: SeedBundle): Map<string, Record<string, unknown>> {
  if (!cachedSkillById) {
    cachedSkillById = new Map();
    for (const sk of bundle.nodes.skills) {
      cachedSkillById.set(String(sk.id), sk);
    }
  }
  return cachedSkillById;
}

function getStepTitleById(bundle: SeedBundle): Map<string, string> {
  if (!cachedStepTitleById) {
    cachedStepTitleById = new Map();
    for (const st of bundle.nodes.steps) {
      cachedStepTitleById.set(String(st.id), String(st.title ?? st.id));
    }
  }
  return cachedStepTitleById;
}

function enqueue<T>(fn: () => Promise<T> | T): Promise<T> {
  const next = queueTail.then(
    () => fn(),
    () => fn()
  );
  queueTail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function toJsSafe(val: unknown): unknown {
  if (typeof val === 'bigint') {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val.toString();
  }
  if (Array.isArray(val)) {
    return val.map(toJsSafe);
  }
  if (val !== null && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = toJsSafe(v);
    }
    return out;
  }
  return val;
}

function parseWire(rawJson: string): WireEnvelope {
  const env = parseEnvelope(rawJson) as unknown as WireEnvelope;
  return {
    ...env,
    rows: (env.rows ?? []).map((r) => toJsSafe(r) as Record<string, unknown>),
    stats: (toJsSafe(env.stats ?? {}) as Record<string, unknown>) ?? {},
  };
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function planContainsWriteOperator(planNode: unknown): string | null {
  if (!planNode || typeof planNode !== 'object') return null;
  const obj = planNode as Record<string, unknown>;
  const root =
    obj.root && typeof obj.root === 'object' ? (obj.root as Record<string, unknown>) : obj;
  const op = String(root.operator ?? root.operatorType ?? root.op ?? '');
  if (WRITE_PLAN_OP_RE.test(op)) {
    return op;
  }
  if (Array.isArray(root.children)) {
    for (const child of root.children) {
      const hit = planContainsWriteOperator(child);
      if (hit) return hit;
    }
  }
  return null;
}

function planHasOuterBound(planNode: unknown): boolean {
  if (!planNode || typeof planNode !== 'object') return false;
  const obj = planNode as Record<string, unknown>;
  let curr: Record<string, unknown> | null =
    obj.root && typeof obj.root === 'object' ? (obj.root as Record<string, unknown>) : obj;

  const wrapperOps = /^(?:Root|ProduceResults|Projection|Sort|Distinct|Skip)$/i;
  let depth = 0;
  while (curr && depth < 16) {
    const op = String(curr.operator ?? curr.operatorType ?? curr.op ?? '');
    const details = String(curr.details ?? '').toLowerCase();
    if (/Limit|Top|Aggregation/i.test(op) || details.includes('limit')) {
      return true;
    }
    const children = Array.isArray(curr.children) ? curr.children : [];
    if (
      children.length === 1 &&
      wrapperOps.test(op) &&
      children[0] &&
      typeof children[0] === 'object'
    ) {
      curr = children[0] as Record<string, unknown>;
      depth += 1;
      continue;
    }
    break;
  }
  return false;
}

function resolveQueryKey(bundle: SeedBundle, prefix: string): { key: string; cypher: string } {
  const entries = Object.entries(bundle.queries ?? {});
  const exact = entries.find(([k]) => k === prefix || k.startsWith(`${prefix}_`));
  if (exact) return { key: exact[0], cypher: exact[1] };
  throw new Error(`Query '${prefix}' missing from seed_bundle.json`);
}

function extractEdgeEndpoints(
  relType: string,
  rec: Record<string, unknown>
): { src: string; dst: string; props: Record<string, unknown> } {
  let src = '';
  let dst = '';

  switch (relType) {
    case 'HAS_STEP':
      src = String(rec.skill_id ?? rec.from ?? '');
      dst = String(rec.step_id ?? rec.to ?? '');
      break;
    case 'DEPENDS_ON':
      src = String(rec.from_step_id ?? rec.step_id ?? rec.from ?? '');
      dst = String(rec.to_step_id ?? rec.depends_on_id ?? rec.to ?? '');
      break;
    case 'USES_TOOL':
      src = String(rec.step_id ?? rec.from ?? '');
      dst = String(rec.tool_id ?? rec.to ?? '');
      break;
    case 'REQUIRES_FLAG':
      src = String(rec.step_id ?? rec.from ?? '');
      dst = String(rec.flag_id ?? rec.to ?? '');
      break;
    case 'HAS_FLAG':
      src = String(rec.tool_id ?? rec.from ?? '');
      dst = String(rec.flag_id ?? rec.to ?? '');
      break;
    case 'EXEMPLIFIED_BY':
      src = String(rec.step_id ?? rec.from ?? '');
      dst = String(rec.example_id ?? rec.to ?? '');
      break;
    case 'GROUNDED_IN':
      src = String(rec.step_id ?? rec.from ?? '');
      dst = String(rec.trace_id ?? rec.to ?? '');
      break;
    case 'ASSERTS':
      src = String(rec.step_id ?? rec.from ?? '');
      dst = String(rec.claim_id ?? rec.to ?? '');
      break;
    case 'SUPERSEDES':
      src = String(rec.newer_claim_id ?? rec.claim_id ?? rec.from ?? '');
      dst = String(rec.older_claim_id ?? rec.supersedes_id ?? rec.to ?? '');
      break;
    case 'CONFLICTS_WITH':
      src = String(rec.from_step_id ?? rec.step_id ?? rec.from ?? '');
      dst = String(rec.to_step_id ?? rec.conflicts_with_id ?? rec.to ?? '');
      break;
    default:
      src = String(rec.from ?? rec.source ?? '');
      dst = String(rec.to ?? rec.target ?? '');
  }

  const skipKeys = new Set([
    'from',
    'to',
    'source',
    'target',
    'skill_id',
    'step_id',
    'from_step_id',
    'to_step_id',
    'depends_on_id',
    'tool_id',
    'flag_id',
    'example_id',
    'trace_id',
    'claim_id',
    'newer_claim_id',
    'older_claim_id',
    'supersedes_id',
    'conflicts_with_id',
  ]);

  const props: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (!skipKeys.has(k) && v !== undefined) {
      props[k] = v;
    }
  }
  return { src, dst, props };
}

function executeUnsafeSync(
  cypher: string,
  params: Record<string, unknown> | null,
  readOnly = false
): WireEnvelope {
  if (!dbInstance) {
    throw new Error('Relate WASM database is not initialized.');
  }
  try {
    const paramsJson = params ? JSON.stringify(params) : null;
    const raw = readOnly
      ? dbInstance.execute(cypher, paramsJson, { readOnly: true })
      : dbInstance.execute(cypher, paramsJson);
    return parseWire(raw);
  } catch (err) {
    handleWasmTrap(err);
    throw err;
  }
}

async function computeStoreDigestSync(): Promise<{
  digest: string;
  nodeCount: number;
  relCount: number;
}> {
  const flagsEnv = executeUnsafeSync(
    'MATCH (f:Flag) RETURN f.id AS id, f.live_status AS live_status, f.required AS required ORDER BY f.id LIMIT 1000',
    null,
    true
  );
  const stepsEnv = executeUnsafeSync(
    'MATCH (st:Step) RETURN st.id AS id, st.deprecated AS deprecated, st.expect_status AS expect_status ORDER BY st.id LIMIT 1000',
    null,
    true
  );
  const countsEnv = executeUnsafeSync('MATCH (n) RETURN count(n) AS n_count', null, true);
  const relsEnv = executeUnsafeSync('MATCH ()-[r]->() RETURN count(r) AS r_count', null, true);
  const nodeCount = Number(countsEnv.rows[0]?.n_count ?? 0);
  const relCount = Number(relsEnv.rows[0]?.r_count ?? 0);
  const digest = await sha256Hex(
    JSON.stringify({
      flags: flagsEnv.rows,
      steps: stepsEnv.rows,
      n: nodeCount,
      r: relCount,
    })
  );
  return { digest, nodeCount, relCount };
}

export class SkillLedgerWasmEngine implements SkillLedgerEngine {
  private onCypherRecord?: (rec: LiveCypherRecord) => void;

  constructor(
    onCypherRecord?: (rec: LiveCypherRecord) => void,
    onTrap?: (msg: string) => void
  ) {
    this.onCypherRecord = onCypherRecord;
    trapHandler = onTrap ?? null;
  }

  private emitRecord(
    label: string,
    queryName: string,
    cypher: string,
    params: Record<string, unknown>,
    env: WireEnvelope,
    mode: LiveCypherRecord['mode']
  ): void {
    if (!this.onCypherRecord) return;
    recordCounter += 1;
    const planCache =
      typeof env.planCache === 'string'
        ? env.planCache
        : typeof env.plan_cache === 'string'
        ? env.plan_cache
        : undefined;
    this.onCypherRecord({
      id: `q-${recordCounter}`,
      label,
      queryName,
      cypher,
      params,
      rowCount: env.rows.length,
      elapsedMs: env.elapsed_ms ?? 0,
      parseMs: typeof env.parse_ms === 'number' ? env.parse_ms : undefined,
      planMs: typeof env.plan_ms === 'number' ? env.plan_ms : undefined,
      executeMs: typeof env.execute_ms === 'number' ? env.execute_ms : undefined,
      planCache,
      mode,
      timestamp: new Date().toISOString(),
      error: env.error,
    });
  }

  async boot(force = false): Promise<{ status: EngineStatus; bundle: SeedBundle }> {
    if (!force && dbInstance && cachedBundle && cachedStatus) {
      return { status: cachedStatus, bundle: cachedBundle };
    }
    if (!force && bootPromise) {
      return bootPromise;
    }

    if (force) {
      bootPromise = null;
    }

    const bundleUrl = `${import.meta.env.BASE_URL}seed_bundle.json`;

    const runBoot = async (): Promise<{ status: EngineStatus; bundle: SeedBundle }> => {
      // Fetch seed_bundle.json and initialize WASM binary in parallel
      const bundlePromise = fetch(bundleUrl).then(async (resp) => {
        if (!resp.ok) {
          throw new Error(`Failed to fetch ${bundleUrl}: HTTP ${resp.status}`);
        }
        return (await resp.json()) as SeedBundle;
      });

      const wasmReadyPromise = enqueue(async () => {
        if (!wasmInitialized) {
          await init({ module_or_path: wasmUrl });
          wasmInitialized = true;
        }
      });

      const [bundle] = await Promise.all([bundlePromise, wasmReadyPromise]);
      cachedBundle = bundle;
      cachedSkillById = null;
      cachedStepTitleById = null;

      return enqueue(async () => {
        if (!force && dbInstance && cachedStatus) {
          return { status: cachedStatus, bundle };
        }

        if (dbInstance) {
          try {
            dbInstance.free();
          } catch {
            // ignore cleanup failure
          }
          dbInstance = null;
        }

        const t0 = performance.now();
        dbInstance = new RelateDb();
        dbInstance.setStatementTimeout(5000);

        // 1. Apply schema DDL (constraints + range/vector/fulltext indexes)
        for (const stmt of bundle.schema_ddl ?? []) {
          const clean = stmt.trim();
          if (!clean) continue;
          const ddlEnv = executeUnsafeSync(clean, null);
          if (ddlEnv.error) {
            throw new Error(`Schema DDL failed: ${ddlEnv.error}\nStatement: ${clean}`);
          }
        }

        // 2. Hydrate nodes + relationships inside a single explicit transaction
        try {
          dbInstance.begin();
        } catch (err) {
          handleWasmTrap(err);
          throw err;
        }
        try {
          const insertNodes = (
            label: string,
            rows: Array<Record<string, unknown>>,
            isStep = false
          ) => {
            if (!rows || rows.length === 0) return;
            const cypher = isStep
              ? `UNWIND $rows AS row CREATE (n:Step) SET n = row, n.embedding = vector(row.embedding, 384, FLOAT32)`
              : `UNWIND $rows AS row CREATE (n:${label}) SET n = row`;
            const env = executeUnsafeSync(cypher, { rows });
            if (env.error) {
              throw new Error(`Hydrate :${label} failed: ${env.error}`);
            }
          };

          insertNodes('Skill', bundle.nodes.skills);
          insertNodes('Tool', bundle.nodes.tools);
          insertNodes('Flag', bundle.nodes.flags);
          insertNodes('Step', bundle.nodes.steps, true);
          insertNodes('Example', bundle.nodes.examples);
          insertNodes('Claim', bundle.nodes.claims);
          insertNodes('TraceRun', bundle.nodes.traces);

          const insertRels = (
            relType: string,
            srcLabel: string,
            dstLabel: string,
            records: Array<Record<string, unknown>>
          ) => {
            if (!records || records.length === 0) return;
            const batch = records
              .map((r) => extractEdgeEndpoints(relType, r))
              .filter((item) => item.src && item.dst);
            if (batch.length === 0) return;
            const cypher = `UNWIND $rows AS row MATCH (a:${srcLabel} {id: row.src}), (b:${dstLabel} {id: row.dst}) CREATE (a)-[r:${relType}]->(b) SET r = row.props`;
            const env = executeUnsafeSync(cypher, { rows: batch });
            if (env.error) {
              throw new Error(`Hydrate [:${relType}] failed: ${env.error}`);
            }
          };

          insertRels('HAS_STEP', 'Skill', 'Step', bundle.relationships.has_step);
          insertRels('DEPENDS_ON', 'Step', 'Step', bundle.relationships.depends_on);
          insertRels('USES_TOOL', 'Step', 'Tool', bundle.relationships.uses_tool);
          insertRels('REQUIRES_FLAG', 'Step', 'Flag', bundle.relationships.requires_flag);
          insertRels('HAS_FLAG', 'Tool', 'Flag', bundle.relationships.has_flag);
          insertRels('EXEMPLIFIED_BY', 'Step', 'Example', bundle.relationships.exemplified_by);
          insertRels('GROUNDED_IN', 'Step', 'TraceRun', bundle.relationships.grounded_in);
          insertRels('ASSERTS', 'Step', 'Claim', bundle.relationships.asserts);
          insertRels('SUPERSEDES', 'Claim', 'Claim', bundle.relationships.supersedes);
          insertRels('CONFLICTS_WITH', 'Step', 'Step', bundle.relationships.conflicts_with);

          try {
            dbInstance.commit();
          } catch (commitErr) {
            handleWasmTrap(commitErr);
            throw commitErr;
          }
        } catch (err) {
          if (dbInstance) {
            try {
              dbInstance.rollback();
            } catch (rbErr) {
              handleWasmTrap(rbErr);
            }
          }
          throw err;
        }

        const hydrationMs = performance.now() - t0;
        const { digest: storeSha256, nodeCount, relCount } = await computeStoreDigestSync();

        const status: EngineStatus = {
          state: 'ready',
          mode: 'wasm',
          supportsSemanticQuery: false,
          hydrationMs,
          nodeCount,
          relCount,
          storeSha256,
          corpusSha256: bundle.corpus_sha256 ?? storeSha256,
          bundleSource: bundleUrl,
        };
        cachedStatus = status;
        return { status, bundle };
      });
    };

    const pendingBoot = runBoot()
      .catch(async (err) => {
        handleWasmTrap(err);
        cachedStatus = null;
        cachedBundle = null;
        await enqueue(() => {
          if (dbInstance) {
            try {
              dbInstance.free();
            } catch {
              // ignore cleanup error
            }
            dbInstance = null;
          }
        });
        throw err;
      })
      .finally(() => {
        if (bootPromise === pendingBoot) {
          bootPromise = null;
        }
      });
    bootPromise = pendingBoot;
    return pendingBoot;
  }

  private async ensureReady(): Promise<SeedBundle> {
    if (!dbInstance) {
      await this.boot();
    }
    if (!cachedBundle) {
      throw new Error('Seed bundle not loaded.');
    }
    return cachedBundle;
  }

  async runTaskSubgraph(task: SampleTaskEntry): Promise<TaskSubgraphPayload> {
    const bundle = await this.ensureReady();
    const { key, cypher } = resolveQueryKey(bundle, 'q01');
    const qText = sanitizeFulltextQuery(task.query ?? '');
    const params = {
      q_vec: task.embedding,
      q_text: qText,
      k: 6,
      top_seeds: 4,
    };

    return enqueue(async () => {
      const env = executeUnsafeSync(cypher, params, true);
      this.emitRecord(`Task Recall (${task.id})`, key, cypher, params, env, 'READ');
      if (env.error) throw new Error(env.error);

      return this.buildTaskSubgraphPayload(bundle, env.rows);
    });
  }

  async runKeywordSearch(keyword: string): Promise<TaskSubgraphPayload> {
    const bundle = await this.ensureReady();
    const cleanKeyword = sanitizeFulltextQuery(keyword);
    if (!keyword.trim()) {
      throw new Error('Keyword query must be non-empty.');
    }

    const cypher = `
MATCH (seed:Step)
SEARCH seed IN (FULLTEXT INDEX step_fulltext FOR $q_text LIMIT $k) SCORE AS f_score
WHERE coalesce(seed.deprecated, false) = false
WITH seed, f_score
ORDER BY f_score DESC, seed.id ASC
LIMIT $top_seeds
MATCH (seed)-[:DEPENDS_ON*0..5]->(req:Step)
WHERE coalesce(req.deprecated, false) = false
WITH req,
     max(f_score) AS seed_score,
     collect(DISTINCT seed.id) AS matched_by_seeds
OPTIONAL MATCH (sk:Skill)-[:HAS_STEP]->(req)
OPTIONAL MATCH (req)-[dep:DEPENDS_ON]->(pr:Step)
OPTIONAL MATCH (req)-[ut:USES_TOOL]->(t:Tool)
OPTIONAL MATCH (req)-[rf:REQUIRES_FLAG]->(f:Flag)
OPTIONAL MATCH (req)-[:EXEMPLIFIED_BY]->(ex:Example)
RETURN req.id AS step_id,
       coalesce(sk.id, req.skill_id) AS skill_id,
       coalesce(sk.name, req.skill_id) AS skill_name,
       coalesce(sk.total_tokens, 0) AS skill_total_tokens,
       req.title AS title,
       req.kind AS kind,
       req.order AS step_order,
       req.instruction AS instruction,
       req.done_criteria AS done_criteria,
       req.expect_status AS expect_status,
       req.token_cost AS token_cost,
       seed_score,
       matched_by_seeds,
       collect(DISTINCT CASE WHEN pr IS NULL THEN NULL ELSE {from: req.id, to: pr.id, kind: dep.kind, reason: dep.reason} END) AS prereqs,
       collect(DISTINCT CASE WHEN t IS NULL THEN NULL ELSE {id: t.id, binary: t.binary, subcommand: t.subcommand, live_status: t.live_status, role: ut.role} END) AS tools,
       collect(DISTINCT CASE WHEN f IS NULL THEN NULL ELSE {id: f.id, name: f.name, short_name: f.short_name, live_status: f.live_status, replacement_flag: f.replacement_flag, documented_syntax: rf.documented_syntax, line_no: rf.line_no} END) AS flags,
       collect(DISTINCT CASE WHEN ex IS NULL THEN NULL ELSE {id: ex.id, title: ex.title, command: ex.command, expected_output: ex.expected_output, exit_code: ex.exit_code} END) AS examples
ORDER BY seed_score DESC, step_order ASC, step_id ASC
LIMIT 40
`.trim();

    const params = { q_text: cleanKeyword, k: 6, top_seeds: 4 };
    return enqueue(async () => {
      const env = executeUnsafeSync(cypher, params, true);
      this.emitRecord(
        `Keyword Search ("${cleanKeyword}")`,
        'q01_fulltext',
        cypher,
        params,
        env,
        'READ'
      );
      if (env.error) throw new Error(env.error);

      return this.buildTaskSubgraphPayload(bundle, env.rows);
    });
  }

  private buildTaskSubgraphPayload(
    bundle: SeedBundle,
    rows: Array<Record<string, unknown>>
  ): TaskSubgraphPayload {
    const stepMap = new Map<string, Omit<StepRecallRow, 'topoOrder'>>();
    const rawPrereqEdges: Array<{ from: string; to: string; kind?: string; reason?: string }> = [];

    for (const r of rows) {
      const stepId = String(r.step_id ?? r.id ?? '');
      if (!stepId) continue;

      const tools = Array.isArray(r.tools)
        ? (r.tools as Array<Record<string, unknown>>)
            .filter((t) => t && t.id)
            .map((t) => ({
              id: String(t.id),
              binary: String(t.binary ?? ''),
              subcommand: String(t.subcommand ?? ''),
            }))
        : [];
      const flags = Array.isArray(r.flags)
        ? (r.flags as Array<Record<string, unknown>>)
            .filter((f) => f && f.id)
            .map((f) => ({
              id: String(f.id),
              name: String(f.name ?? f.id),
              live_status: String(f.live_status ?? 'active'),
              replacement_flag: f.replacement_flag ? String(f.replacement_flag) : null,
            }))
        : [];
      const examples = Array.isArray(r.examples)
        ? (r.examples as Array<Record<string, unknown>>)
            .filter((e) => e && e.id)
            .map((e) => ({
              id: String(e.id),
              title: String(e.title ?? e.id),
              command: String(e.command ?? ''),
              expected_output: e.expected_output ? String(e.expected_output) : undefined,
            }))
        : [];

      const prereqIds: string[] = [];
      if (Array.isArray(r.prereqs)) {
        for (const pr of r.prereqs as Array<Record<string, unknown>>) {
          if (pr && pr.from && pr.to) {
            const from = String(pr.from);
            const to = String(pr.to);
            rawPrereqEdges.push({
              from,
              to,
              kind: pr.kind ? String(pr.kind) : undefined,
              reason: pr.reason ? String(pr.reason) : undefined,
            });
            if (from === stepId) {
              prereqIds.push(to);
            }
          }
        }
      }

      const matchedBySeeds = Array.isArray(r.matched_by_seeds)
        ? (r.matched_by_seeds as unknown[]).filter(Boolean).map(String)
        : [];
      const score = Number(r.seed_score ?? r.score ?? 0);
      const isSeed = matchedBySeeds.includes(stepId);
      const toOptionalNum = (v: unknown): number | null | undefined => {
        if (v === null) return null;
        if (v === undefined) return undefined;
        const n = Number(v);
        return Number.isFinite(n) ? n : undefined;
      };
      const vecScore = toOptionalNum(r.vec_score);
      const ftScore = toOptionalNum(r.ft_score);
      const vecRank = toOptionalNum(r.vec_rank);
      const ftRank = toOptionalNum(r.ft_rank);

      const existing = stepMap.get(stepId);
      if (!existing) {
        stepMap.set(stepId, {
          stepId,
          title: String(r.title ?? stepId),
          skillId: String(r.skill_id ?? ''),
          kind: String(r.kind ?? 'script_backed'),
          instruction: String(r.instruction ?? ''),
          doneCriteria: String(r.done_criteria ?? ''),
          expectStatus: String(r.expect_status ?? 'PASS'),
          tokenCost: Number(r.token_cost ?? 0),
          score,
          vecScore,
          ftScore,
          vecRank,
          ftRank,
          isSeed,
          tools,
          flags,
          examples,
          prereqIds,
        });
      } else {
        existing.score = Math.max(existing.score, score);
        existing.isSeed = existing.isSeed || isSeed;
        if (vecScore != null) {
          existing.vecScore = existing.vecScore != null ? Math.max(existing.vecScore, vecScore) : vecScore;
        }
        if (ftScore != null) {
          existing.ftScore = existing.ftScore != null ? Math.max(existing.ftScore, ftScore) : ftScore;
        }
        if (vecRank != null) {
          existing.vecRank = existing.vecRank != null ? Math.min(existing.vecRank, vecRank) : vecRank;
        }
        if (ftRank != null) {
          existing.ftRank = existing.ftRank != null ? Math.min(existing.ftRank, ftRank) : ftRank;
        }
      }
    }

    const orderedSteps = topologicalOrderSteps(Array.from(stepMap.values()));

    // Compute token comparisons
    const subgraphTokens = orderedSteps.reduce((acc, s) => acc + s.tokenCost, 0);
    const targetSkillIds = new Set(orderedSteps.map((s) => s.skillId).filter(Boolean));
    const skillById = getSkillById(bundle);
    let flatSkillTokens = 0;
    for (const sid of targetSkillIds) {
      flatSkillTokens += Number(skillById.get(sid)?.total_tokens ?? 0);
    }
    const allCorpusFlatTokens =
      Number(bundle.stats?.total_flat_tokens ?? 0) ||
      bundle.nodes.skills.reduce((acc, sk) => acc + Number(sk.total_tokens ?? 0), 0);

    // Build Cytoscape nodes & edges
    const nodeMap = new Map<string, GraphNodeData>();
    const edgeMap = new Map<string, GraphEdgeData>();

    for (const sid of targetSkillIds) {
      const sk = skillById.get(sid);
      nodeMap.set(`skill:${sid}`, {
        id: `skill:${sid}`,
        label: String(sk?.name ?? sid),
        role: 'skill',
        subtitle: String(sk?.summary ?? ''),
        meta: sk,
      });
    }

    for (const st of orderedSteps) {
      nodeMap.set(st.stepId, {
        id: st.stepId,
        label: `${st.topoOrder}. ${st.title}`,
        role: 'step',
        subtitle: st.instruction,
        meta: {
          skill_id: st.skillId,
          kind: st.kind,
          token_cost: st.tokenCost,
          seed_score: st.score,
          is_seed: st.isSeed,
        },
      });

      if (st.skillId && nodeMap.has(`skill:${st.skillId}`)) {
        const eid = `hs:${st.skillId}->${st.stepId}`;
        edgeMap.set(eid, {
          id: eid,
          source: `skill:${st.skillId}`,
          target: st.stepId,
          label: 'HAS_STEP',
          kind: 'skill',
        });
      }

      for (const t of st.tools) {
        const tid = `tool:${t.id}`;
        if (!nodeMap.has(tid)) {
          nodeMap.set(tid, {
            id: tid,
            label: `${t.binary} ${t.subcommand}`.trim(),
            role: 'tool',
            meta: t,
          });
        }
        const eid = `ut:${st.stepId}->${tid}`;
        edgeMap.set(eid, {
          id: eid,
          source: st.stepId,
          target: tid,
          label: 'USES_TOOL',
          kind: 'tool',
        });
      }

      for (const f of st.flags) {
        const fid = `flag:${f.id}`;
        if (!nodeMap.has(fid)) {
          nodeMap.set(fid, {
            id: fid,
            label: f.name,
            role: f.live_status === 'active' ? 'flag' : 'alert_amber',
            meta: f,
          });
        }
        const eid = `rf:${st.stepId}->${fid}`;
        edgeMap.set(eid, {
          id: eid,
          source: st.stepId,
          target: fid,
          label: 'REQUIRES_FLAG',
          kind: 'flag',
        });
      }

      for (const ex of st.examples) {
        const exid = `ex:${ex.id}`;
        if (!nodeMap.has(exid)) {
          nodeMap.set(exid, {
            id: exid,
            label: ex.title,
            role: 'example',
            subtitle: ex.command,
            meta: ex,
          });
        }
        const eid = `eb:${st.stepId}->${exid}`;
        edgeMap.set(eid, {
          id: eid,
          source: st.stepId,
          target: exid,
          label: 'EXEMPLIFIED_BY',
          kind: 'example',
        });
      }
    }

    for (const pr of rawPrereqEdges) {
      if (stepMap.has(pr.from) && stepMap.has(pr.to)) {
        const eid = `dep:${pr.from}->${pr.to}`;
        edgeMap.set(eid, {
          id: eid,
          source: pr.from,
          target: pr.to,
          label: pr.kind ? `DEPENDS_ON (${pr.kind})` : 'DEPENDS_ON',
          kind: 'depends',
        });
      }
    }

    return {
      steps: orderedSteps,
      subgraphTokens,
      flatSkillTokens: Math.max(flatSkillTokens, subgraphTokens),
      allCorpusFlatTokens: Math.max(allCorpusFlatTokens, subgraphTokens),
      nodes: Array.from(nodeMap.values()),
      edges: Array.from(edgeMap.values()),
    };
  }

  async runDriftAudit(): Promise<DriftAuditPayload> {
    const bundle = await this.ensureReady();
    const q02 = resolveQueryKey(bundle, 'q02');
    const q03 = resolveQueryKey(bundle, 'q03');
    const q04 = resolveQueryKey(bundle, 'q04');

    const stepTitleById = getStepTitleById(bundle);

    return enqueue(async () => {
      const env2 = executeUnsafeSync(q02.cypher, null, true);
      this.emitRecord('Flag Drift & Required Flag Audit', q02.key, q02.cypher, {}, env2, 'READ');
      if (env2.error) throw new Error(`q02 error: ${env2.error}`);

      const env3 = executeUnsafeSync(q03.cypher, null, true);
      this.emitRecord('Trace Contradiction Audit', q03.key, q03.cypher, {}, env3, 'READ');
      if (env3.error) throw new Error(`q03 error: ${env3.error}`);

      const env4 = executeUnsafeSync(q04.cypher, null, true);
      this.emitRecord('Coverage Gap & Conflict Audit', q04.key, q04.cypher, {}, env4, 'READ');
      if (env4.error) throw new Error(`q04 error: ${env4.error}`);

      const flagDrift: FlagDriftRow[] = env2.rows.map((r) => {
        const kindRaw = String(r.drift_type ?? r.drift_kind ?? 'FLAG_DRIFT');
        const kind: FlagDriftRow['kind'] = kindRaw.includes('UNDOCUMENTED')
          ? 'UNDOCUMENTED_REQUIRED_FLAG'
          : 'FLAG_DRIFT';
        return {
          kind,
          skillId: String(r.skill_id ?? ''),
          stepId: String(r.step_id ?? ''),
          stepTitle: String(r.step_title ?? r.step_id ?? ''),
          toolId: String(r.tool_id ?? ''),
          flagId: String(r.flag_id ?? ''),
          flagName: String(r.flag_name ?? r.flag_id ?? ''),
          liveStatus: String(r.live_status ?? ''),
          documentedSyntax: String(r.documented_syntax ?? ''),
          replacementFlag: r.replacement_flag ? String(r.replacement_flag) : null,
          lineNo: r.source_line != null ? Number(r.source_line) : null,
          reason: r.reason ? String(r.reason) : undefined,
        };
      });

      const contradictions: ContradictionRow[] = env3.rows.map((r) => {
        const dsIds = Array.isArray(r.downstream_step_ids)
          ? (r.downstream_step_ids as unknown[]).filter(Boolean).map(String)
          : [];
        return {
          stepId: String(r.step_id ?? ''),
          stepTitle: String(r.step_title ?? r.step_id ?? ''),
          skillId: String(r.skill_id ?? ''),
          expectStatus: String(r.expect_status ?? 'PASS'),
          traceId: String(r.trace_id ?? ''),
          observedStatus: String(r.observed_status ?? 'FAIL'),
          exitCode: r.exit_code != null ? Number(r.exit_code) : null,
          errorCode: r.error_code ? String(r.error_code) : null,
          command: String(r.command ?? ''),
          notes: String(r.notes ?? ''),
          downstreamSteps: dsIds.map((id) => ({
            id,
            title: stepTitleById.get(id) ?? id,
          })),
        };
      });

      const coverageAndConflicts: CoverageAndConflictRow[] = env4.rows.map((r) => {
        const auditKind = String(r.audit_kind ?? 'COVERAGE_GAP');
        const isConflict = auditKind === 'CONFLICT_PAIR' || Boolean(r.conflict_step_id);
        const conflictStepId = r.conflict_step_id ? String(r.conflict_step_id) : undefined;
        return {
          kind: isConflict ? 'CONFLICTS_WITH' : 'COVERAGE_GAP',
          stepId: String(r.step_id ?? ''),
          stepTitle: String(r.step_title ?? r.step_id ?? ''),
          skillId: String(r.skill_id ?? ''),
          gapReason: isConflict
            ? undefined
            : `${String(r.gap_type ?? 'COVERAGE_GAP')}: ${String(r.reason ?? '')}`,
          otherStepId: conflictStepId,
          otherStepTitle: conflictStepId ? stepTitleById.get(conflictStepId) ?? conflictStepId : undefined,
          otherSkillId: r.conflict_skill_id ? String(r.conflict_skill_id) : undefined,
          conflictReason: r.reason ? String(r.reason) : undefined,
          severity: r.severity ? String(r.severity) : undefined,
        };
      });

      // Build Cytoscape audit graph
      const nodeMap = new Map<string, GraphNodeData>();
      const edgeMap = new Map<string, GraphEdgeData>();

      for (const fd of flagDrift) {
        const stepRole = fd.kind === 'UNDOCUMENTED_REQUIRED_FLAG' ? 'alert_purple' : 'alert_amber';
        if (!nodeMap.has(fd.stepId)) {
          nodeMap.set(fd.stepId, {
            id: fd.stepId,
            label: fd.stepTitle,
            role: stepRole,
            subtitle: `${fd.kind} (${fd.skillId})`,
            meta: fd as unknown as Record<string, unknown>,
          });
        }
        const fid = `flag:${fd.flagId}`;
        if (!nodeMap.has(fid)) {
          nodeMap.set(fid, {
            id: fid,
            label: fd.flagName,
            role: fd.kind === 'UNDOCUMENTED_REQUIRED_FLAG' ? 'alert_purple' : 'flag',
            subtitle: `status=${fd.liveStatus}`,
            meta: fd as unknown as Record<string, unknown>,
          });
        }
        const eid = `fd:${fd.stepId}->${fid}`;
        edgeMap.set(eid, {
          id: eid,
          source: fd.stepId,
          target: fid,
          label: fd.kind === 'UNDOCUMENTED_REQUIRED_FLAG' ? 'MISSING_REQ_FLAG' : 'FLAG_DRIFT',
          kind: 'flag',
        });
      }

      for (const c of contradictions) {
        nodeMap.set(c.stepId, {
          id: c.stepId,
          label: c.stepTitle,
          role: 'alert_red',
          subtitle: `${c.expectStatus} -> ${c.observedStatus}`,
          meta: c as unknown as Record<string, unknown>,
        });
        const tid = `trace:${c.traceId}`;
        nodeMap.set(tid, {
          id: tid,
          label: `${c.traceId} (exit ${c.exitCode ?? '?'})`,
          role: 'trace',
          subtitle: c.notes,
          meta: c as unknown as Record<string, unknown>,
        });
        edgeMap.set(`ct:${c.stepId}->${tid}`, {
          id: `ct:${c.stepId}->${tid}`,
          source: c.stepId,
          target: tid,
          label: 'FAIL_TRACE',
          kind: 'trace',
        });
        for (const ds of c.downstreamSteps) {
          if (!nodeMap.has(ds.id)) {
            nodeMap.set(ds.id, {
              id: ds.id,
              label: ds.title,
              role: 'alert_amber',
              subtitle: `Impacted downstream step`,
            });
          }
          edgeMap.set(`dep:${ds.id}->${c.stepId}`, {
            id: `dep:${ds.id}->${c.stepId}`,
            source: ds.id,
            target: c.stepId,
            label: 'DEPENDS_ON',
            kind: 'depends',
          });
        }
      }

      for (const cc of coverageAndConflicts) {
        if (cc.kind === 'CONFLICTS_WITH' && cc.otherStepId) {
          if (!nodeMap.has(cc.stepId)) {
            nodeMap.set(cc.stepId, {
              id: cc.stepId,
              label: cc.stepTitle,
              role: 'alert_purple',
              subtitle: cc.skillId,
            });
          }
          if (!nodeMap.has(cc.otherStepId)) {
            nodeMap.set(cc.otherStepId, {
              id: cc.otherStepId,
              label: cc.otherStepTitle ?? cc.otherStepId,
              role: 'alert_purple',
              subtitle: cc.otherSkillId ?? '',
            });
          }
          const eid = `conf:${[cc.stepId, cc.otherStepId].sort().join('--')}`;
          edgeMap.set(eid, {
            id: eid,
            source: cc.stepId,
            target: cc.otherStepId,
            label: `CONFLICTS_WITH (${cc.severity ?? 'high'})`,
            kind: 'conflict',
          });
        }
      }

      const trEnv = executeUnsafeSync(
        `MATCH (tr:TraceRun) RETURN count(tr) AS cnt, avg(coalesce(tr.weight, 1.0)) AS avg_w, sum(CASE WHEN coalesce(tr.weight, 1.0) < 0.7 THEN 1 ELSE 0 END) AS low_conf, sum(CASE WHEN tr.observed_status = 'PASS' THEN 1 ELSE 0 END) AS pass_cnt LIMIT 1`,
        null,
        true
      );
      const clEnv = executeUnsafeSync(
        `MATCH (c:Claim) RETURN avg(coalesce(c.grounding_score, 0.0)) AS avg_g LIMIT 1`,
        null,
        true
      );
      const trRow = trEnv.rows[0] ?? {};
      const traceCount = Number(trRow.cnt ?? 0);
      const passCnt = Number(trRow.pass_cnt ?? 0);
      const groundingSummary: GroundingSummary = {
        traceCount,
        avgWeight: Number(Number(trRow.avg_w ?? 0).toFixed(3)),
        lowConfidenceCount: Number(trRow.low_conf ?? 0),
        passRatePct: traceCount > 0 ? Number(((passCnt / traceCount) * 100).toFixed(1)) : 0,
        avgClaimGrounding: Number(Number(clEnv.rows[0]?.avg_g ?? 0).toFixed(3)),
      };

      return {
        flagDrift,
        contradictions,
        coverageAndConflicts,
        nodes: Array.from(nodeMap.values()),
        edges: Array.from(edgeMap.values()),
        groundingSummary,
      };
    });
  }

  async getActiveFlagOptions(): Promise<ActiveFlagOption[]> {
    await this.ensureReady();
    return enqueue(() => {
      const env = executeUnsafeSync(
        `MATCH (f:Flag) RETURN f.id AS id, f.tool_id AS tool_id, f.name AS name, f.live_status AS live_status ORDER BY f.live_status ASC, f.tool_id ASC, f.name ASC LIMIT 200`,
        null,
        true
      );
      if (env.error) throw new Error(env.error);
      return env.rows.map((r) => ({
        id: String(r.id ?? ''),
        toolId: String(r.tool_id ?? ''),
        name: String(r.name ?? r.id ?? ''),
        liveStatus: String(r.live_status ?? ''),
      }));
    });
  }

  async runWhatIfSimulation(flagId: string): Promise<WhatIfPayload> {
    const bundle = await this.ensureReady();
    const q05 = resolveQueryKey(bundle, 'q05');
    const stepTitleById = getStepTitleById(bundle);

    return enqueue(async () => {
      if (!dbInstance) throw new Error('Relate WASM instance unavailable.');

      const { digest: beforeDigest } = await computeStoreDigestSync();
      let liveStatusDuringTx = 'unknown';
      let q05Rows: Array<Record<string, unknown>> = [];
      let flagName = flagId;

      try {
        dbInstance.begin();
      } catch (err) {
        handleWasmTrap(err);
        throw err;
      }
      try {
        const mutateCypher = `MATCH (f:Flag {id: $flag_id}) SET f.live_status = 'removed' RETURN f.id AS id, f.name AS name, f.live_status AS live_status`;
        const mutEnv = executeUnsafeSync(mutateCypher, { flag_id: flagId });
        if (mutEnv.error) throw new Error(mutEnv.error);
        if (!mutEnv.rows || mutEnv.rows.length === 0) {
          throw new Error(`Flag '${flagId}' not found in WASM store.`);
        }
        liveStatusDuringTx = String(mutEnv.rows[0]?.live_status ?? 'removed');
        flagName = String(mutEnv.rows[0]?.name ?? flagId);

        const q05Params = { flag_id: flagId };
        const q05Env = executeUnsafeSync(q05.cypher, q05Params);
        this.emitRecord(
          `What-If Removal (${flagName}) [TX_ROLLBACK]`,
          q05.key,
          q05.cypher,
          q05Params,
          q05Env,
          'TX_ROLLBACK'
        );
        if (q05Env.error) throw new Error(q05Env.error);
        q05Rows = q05Env.rows;
      } finally {
        if (dbInstance) {
          try {
            dbInstance.rollback();
          } catch (rbErr) {
            handleWasmTrap(rbErr);
          }
        }
      }

      const afterEnv = executeUnsafeSync(
        `MATCH (f:Flag {id: $flag_id}) RETURN f.live_status AS live_status LIMIT 1`,
        { flag_id: flagId },
        true
      );
      const liveStatusAfterRollback = String(afterEnv.rows[0]?.live_status ?? 'unknown');
      const { digest: afterDigest } = await computeStoreDigestSync();

      const affected: WhatIfAffectedRow[] = q05Rows.map((r) => {
        const tierRaw = String(r.impact_tier ?? 'DIRECT_PATCH_REQUIRED');
        const hopDistance = Number(r.hop_distance ?? (tierRaw === 'DIRECT_PATCH_REQUIRED' ? 0 : 1));
        const directId = String(
          r.direct_step_id ??
            (Array.isArray(r.direct_step_ids) ? r.direct_step_ids[0] : undefined) ??
            r.step_id ??
            ''
        );
        return {
          flagId: String(r.flag_id ?? flagId),
          flagName: String(r.flag_name ?? flagName),
          directStepId: directId,
          directStepTitle: stepTitleById.get(directId) ?? directId,
          impactScope:
            hopDistance === 0 || tierRaw === 'DIRECT_PATCH_REQUIRED'
              ? 'DIRECT_PATCH_REQUIRED'
              : 'TRANSITIVE_REVIEW',
          affectedStepId: String(r.step_id ?? ''),
          affectedStepTitle: String(r.step_title ?? r.step_id ?? ''),
          affectedSkillId: String(r.skill_id ?? ''),
          hopDistance,
          documentedSyntax: r.documented_syntax ? String(r.documented_syntax) : null,
          sourceLine: r.source_line != null ? Number(r.source_line) : null,
          replacementFlag: r.replacement_flag ? String(r.replacement_flag) : null,
        };
      });

      const nodeMap = new Map<string, GraphNodeData>();
      const edgeMap = new Map<string, GraphEdgeData>();

      const rootFlagId = `flag:${flagId}`;
      nodeMap.set(rootFlagId, {
        id: rootFlagId,
        label: `${flagName} (simulated removed)`,
        role: 'flag',
        subtitle: `Simulated removal inside rolled-back TX`,
      });

      for (const row of affected) {
        const isDirect = row.impactScope === 'DIRECT_PATCH_REQUIRED';
        const existing = nodeMap.get(row.affectedStepId);
        if (!existing || isDirect) {
          nodeMap.set(row.affectedStepId, {
            id: row.affectedStepId,
            label: row.affectedStepTitle,
            role: isDirect ? 'alert_red' : 'alert_amber',
            subtitle: `${row.impactScope} · ${row.affectedSkillId}`,
            meta: row as unknown as Record<string, unknown>,
          });
        }
        if (isDirect) {
          edgeMap.set(`req:${row.affectedStepId}->${rootFlagId}`, {
            id: `req:${row.affectedStepId}->${rootFlagId}`,
            source: row.affectedStepId,
            target: rootFlagId,
            label: 'REQUIRES_FLAG',
            kind: 'flag',
          });
        } else if (row.directStepId && row.directStepId !== row.affectedStepId) {
          edgeMap.set(`dep:${row.affectedStepId}->${row.directStepId}`, {
            id: `dep:${row.affectedStepId}->${row.directStepId}`,
            source: row.affectedStepId,
            target: row.directStepId,
            label: `DEPENDS_ON (${row.hopDistance}h)`,
            kind: 'depends',
          });
        }
      }

      return {
        flagId,
        flagName,
        beforeDigest,
        afterDigest,
        invarianceVerified: beforeDigest === afterDigest,
        liveStatusDuringTx,
        liveStatusAfterRollback,
        affected,
        nodes: Array.from(nodeMap.values()),
        edges: Array.from(edgeMap.values()),
      };
    });
  }

  async getClaimScopes(): Promise<string[]> {
    await this.ensureReady();
    return enqueue(() => {
      const env = executeUnsafeSync(
        `MATCH (c:Claim) RETURN DISTINCT c.scope AS scope ORDER BY scope LIMIT 100`,
        null,
        true
      );
      if (env.error) return [];
      return env.rows.map((r) => String(r.scope ?? '')).filter(Boolean);
    });
  }

  async runBitemporalAudit(scope: string, targetDateIso: string): Promise<BitemporalClaimRow[]> {
    const bundle = await this.ensureReady();
    const q06 = resolveQueryKey(bundle, 'q06');
    const params = {
      scope: scope || 'all',
      as_of: targetDateIso,
    };

    return enqueue(() => {
      const env = executeUnsafeSync(q06.cypher, params, true);
      this.emitRecord(
        `Bi-Temporal Audit (${targetDateIso})`,
        q06.key,
        q06.cypher,
        params,
        env,
        'READ'
      );
      if (env.error) throw new Error(env.error);

      return env.rows.map((r) => {
        const assertedSteps = Array.isArray(r.asserted_by_steps)
          ? (r.asserted_by_steps as unknown[]).filter(Boolean).map(String)
          : [];
        const firstStep = assertedSteps[0] ?? '';
        return {
          claimId: String(r.claim_id ?? r.id ?? ''),
          stepId: assertedSteps.join(', ') || firstStep,
          stepTitle: assertedSteps.join(', '),
          skillId: '',
          scope: String(r.scope ?? ''),
          text: String(r.text ?? ''),
          validFrom: String(r.valid_from ?? ''),
          validTo: r.valid_to ? String(r.valid_to) : null,
          recordedAt: String(r.recorded_at ?? ''),
          closedAt: r.closed_at ? String(r.closed_at) : null,
          groundingScore: Number(r.grounding_score ?? 0),
          actuallyValidOnTarget: Boolean(r.actually_valid_on),
          agentBelievedOnTarget: Boolean(r.agent_believed_on),
          supersededById: r.superseded_by ? String(r.superseded_by) : null,
          supersededAt: r.superseded_at ? String(r.superseded_at) : null,
        };
      });
    });
  }

  async runReadOnlyConsole(
    rawCypher: string,
    paramsJson: string,
    mode: 'RUN' | 'EXPLAIN' | 'PROFILE'
  ): Promise<{ envelope: WireEnvelope; guardBlocked?: string }> {
    await this.ensureReady();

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

    const withoutLeadingComments = stripLeadingComments(rawCypher);
    if (mode === 'RUN' && /^(?:EXPLAIN|PROFILE)\b/i.test(withoutLeadingComments)) {
      const reason =
        "Stage-1 guard rejected leading EXPLAIN/PROFILE in RUN mode; select EXPLAIN or PROFILE mode explicitly.";
      const blockedEnv: WireEnvelope = { columns: [], rows: [], stats: {}, error: reason };
      this.emitRecord('Console Guard Blocked (Mode)', 'console_guard', rawCypher, parsedParams, blockedEnv, 'READ');
      return { envelope: blockedEnv, guardBlocked: reason };
    }

    let stripped = withoutLeadingComments;
    while (/^(?:EXPLAIN|PROFILE)\b/i.test(stripped)) {
      stripped = stripped.replace(/^(?:EXPLAIN|PROFILE)\b\s*/i, '').trim();
    }
    stripped = stripped.replace(/;+\s*$/, '').trim();
    if (!stripped) {
      const reason = 'Cypher query cannot be empty.';
      return {
        envelope: { columns: [], rows: [], stats: {}, error: reason },
        guardBlocked: reason,
      };
    }
    const unquoted = stripCypherStringsAndComments(stripped);

    if (unquoted.includes(';')) {
      const reason = 'Stage-1 guard rejected multiple Cypher statements separated by ";"';
      const blockedEnv: WireEnvelope = { columns: [], rows: [], stats: {}, error: reason };
      this.emitRecord('Console Guard Blocked (Multi-Stmt)', 'console_guard', rawCypher, parsedParams, blockedEnv, 'READ');
      return { envelope: blockedEnv, guardBlocked: reason };
    }

    if (
      /\bCYPHER\s+5\b/i.test(unquoted) ||
      /\bCALL\s+(?:`?apoc`?|`?gds`?|`?db`?\s*\.\s*`?index`?)\s*\./i.test(unquoted)
    ) {
      const reason = 'Stage-1 guard rejected legacy CYPHER 5 / apoc / gds / db.index procedure';
      const blockedEnv: WireEnvelope = { columns: [], rows: [], stats: {}, error: reason };
      this.emitRecord('Console Guard Blocked (Cypher25)', 'console_guard', rawCypher, parsedParams, blockedEnv, 'READ');
      return { envelope: blockedEnv, guardBlocked: reason };
    }

    for (const relMatch of unquoted.matchAll(/(?:-\s*|<\s*-\s*)\[([^\]]*)\](?=\s*-|\s*>)/g)) {
      const inner = relMatch[1];
      if (inner.includes('*')) {
        const bracket = `[${inner}]`;
        const hopMatch = /\*\s*(?:(\d+)\s*\.\.\s*(\d+)|(\d+))(?!\s*\.\.)/.exec(inner);
        if (!hopMatch) {
          const reason = `Safe-mode guard rejected unbounded variable-length path '${bracket}'`;
          const blockedEnv: WireEnvelope = { columns: [], rows: [], stats: {}, error: reason };
          this.emitRecord('Console Guard Blocked (Safe-Mode)', 'console_guard', rawCypher, parsedParams, blockedEnv, 'READ');
          return { envelope: blockedEnv, guardBlocked: reason };
        }
        const maxHop = Number(hopMatch[2] ?? hopMatch[3] ?? 0);
        if (maxHop > 10) {
          const reason = `Safe-mode guard rejected path hop bound '*${maxHop}' (> 10)`;
          const blockedEnv: WireEnvelope = { columns: [], rows: [], stats: {}, error: reason };
          this.emitRecord('Console Guard Blocked (Safe-Mode)', 'console_guard', rawCypher, parsedParams, blockedEnv, 'READ');
          return { envelope: blockedEnv, guardBlocked: reason };
        }
      }
    }

    // Stage 1: Write-keyword regex guard (on unquoted/comment-stripped text)
    const regexHit = WRITE_KEYWORD_RE.exec(unquoted);
    if (regexHit) {
      const reason = `Stage-1 regex guard rejected forbidden write keyword: '${regexHit[1]}'`;
      const blockedEnv: WireEnvelope = { columns: [], rows: [], stats: {}, error: reason };
      this.emitRecord(
        'Console Guard Blocked (Regex)',
        'console_guard',
        rawCypher,
        parsedParams,
        blockedEnv,
        'READ'
      );
      return { envelope: blockedEnv, guardBlocked: reason };
    }

    return enqueue(() => {
      if (!dbInstance) throw new Error('Relate WASM instance unavailable.');

      // Stage 2: Plan inspection via db.classify() + EXPLAIN plan tree check
      let clsRaw: string;
      try {
        clsRaw = dbInstance.classify(stripped, JSON.stringify(parsedParams));
      } catch (err) {
        handleWasmTrap(err);
        throw err;
      }
      const cls = parseWire(clsRaw);
      if (cls.error) {
        this.emitRecord(
          `Console ${mode} Error`,
          'console',
          rawCypher,
          parsedParams,
          cls,
          mode === 'RUN' ? 'READ' : mode
        );
        return { envelope: cls };
      }
      if (!cls.queryType || cls.queryType !== 'r') {
        const reason = `Stage-2 classify/EXPLAIN guard rejected queryType='${cls.queryType ?? 'unknown'}' (expected 'r')`;
        const blockedEnv: WireEnvelope = { ...cls, error: reason };
        this.emitRecord(
          'Console Guard Blocked (Plan)',
          'console_guard',
          rawCypher,
          parsedParams,
          blockedEnv,
          'READ'
        );
        return { envelope: blockedEnv, guardBlocked: reason };
      }

      const planHit = planContainsWriteOperator(cls.plan);
      if (planHit) {
        const reason = `Stage-2 EXPLAIN plan guard rejected write operator '${planHit}'`;
        const blockedEnv: WireEnvelope = { ...cls, error: reason };
        this.emitRecord(
          'Console Guard Blocked (Operator)',
          'console_guard',
          rawCypher,
          parsedParams,
          blockedEnv,
          'READ'
        );
        return { envelope: blockedEnv, guardBlocked: reason };
      }

      const hasMatchOrUnwind = /\b(?:MATCH|UNWIND)\b/i.test(unquoted);
      const isPureSchemaCall = /^\s*CALL\s+`?db`?\./i.test(unquoted) && !hasMatchOrUnwind;
      if (hasMatchOrUnwind && !isPureSchemaCall && !planHasOuterBound(cls.plan)) {
        const reason =
          'Safe-mode guard rejected unbounded MATCH/UNWIND read; add an outer LIMIT <n> or an aggregating RETURN.';
        const blockedEnv: WireEnvelope = { ...cls, error: reason };
        this.emitRecord(
          'Console Guard Blocked (Safe-Mode)',
          'console_guard',
          rawCypher,
          parsedParams,
          blockedEnv,
          'READ'
        );
        return { envelope: blockedEnv, guardBlocked: reason };
      }

      // Stage 3: Execute in WASM readOnly access mode
      const execQuery =
        mode === 'EXPLAIN'
          ? `EXPLAIN ${stripped}`
          : mode === 'PROFILE'
          ? `PROFILE ${stripped}`
          : stripped;
      const env = executeUnsafeSync(execQuery, parsedParams, true);
      this.emitRecord(
        `Console ${mode}`,
        `console_${mode.toLowerCase()}`,
        execQuery,
        parsedParams,
        env,
        mode === 'RUN' ? 'READ' : mode
      );
      return { envelope: env };
    });
  }

  async previewRepair(flagId: string): Promise<RepairPreviewPayload> {
    const bundle = await this.ensureReady();
    const q02 = resolveQueryKey(bundle, 'q02');
    const started = performance.now();

    return enqueue(async () => {
      if (!dbInstance) throw new Error('Relate WASM instance unavailable.');

      const { digest: beforeDigest } = await computeStoreDigestSync();
      let flagName = flagId;
      let beforeDriftCount = 0;
      let afterRepairDriftCount = 0;
      const repairedPatches: RepairPatchItem[] = [];

      try {
        dbInstance.begin();
      } catch (err) {
        handleWasmTrap(err);
        throw err;
      }

      try {
        const flagMetaEnv = executeUnsafeSync(
          `MATCH (f:Flag {id: $flag_id}) RETURN f.id AS id, f.name AS name, f.syntax AS syntax, f.live_status AS live_status, f.replacement_flag AS replacement_flag, f.required AS required LIMIT 1`,
          { flag_id: flagId },
          true
        );
        if (flagMetaEnv.error) throw new Error(flagMetaEnv.error);
        if (!flagMetaEnv.rows || flagMetaEnv.rows.length === 0) {
          throw new Error(`Flag '${flagId}' not found in WASM store.`);
        }
        const fRow = flagMetaEnv.rows[0];
        flagName = String(fRow.name ?? flagId);
        const replacement = fRow.replacement_flag ? String(fRow.replacement_flag) : null;
        const canonicalSyntax = replacement ?? String(fRow.syntax ?? fRow.name ?? flagName);

        const q02BeforeEnv = executeUnsafeSync(q02.cypher, null, true);
        if (q02BeforeEnv.error) throw new Error(q02BeforeEnv.error);
        beforeDriftCount = q02BeforeEnv.rows.length;

        const targetEdgesEnv = executeUnsafeSync(
          `MATCH (st:Step)-[rf:REQUIRES_FLAG]->(f:Flag {id: $flag_id}) WHERE st.deprecated = false RETURN st.id AS step_id, st.title AS step_title, st.skill_id AS skill_id, rf.documented_syntax AS documented_syntax, rf.line_no AS line_no LIMIT 200`,
          { flag_id: flagId },
          true
        );
        if (targetEdgesEnv.error) throw new Error(targetEdgesEnv.error);

        for (const r of targetEdgesEnv.rows) {
          const docSyn = String(r.documented_syntax ?? flagName);
          if (String(fRow.live_status ?? '') !== 'active' || docSyn !== canonicalSyntax) {
            repairedPatches.push({
              stepId: String(r.step_id ?? ''),
              stepTitle: String(r.step_title ?? r.step_id ?? ''),
              skillId: String(r.skill_id ?? ''),
              lineNo: r.line_no != null ? Number(r.line_no) : null,
              before: docSyn,
              after: canonicalSyntax,
              action: replacement
                ? 'REPLACE_DEPRECATED_SYNTAX'
                : String(fRow.live_status ?? '') !== 'active'
                ? 'ACTIVATE_CONTRACT_SYNTAX'
                : 'ALIGN_FLAG_SYNTAX',
            });
          }
        }

        const missingReqEnv = executeUnsafeSync(
          `MATCH (st:Step)-[:USES_TOOL]->(:Tool)-[:HAS_FLAG]->(f:Flag {id: $flag_id}) WHERE st.deprecated = false AND f.required = true AND f.live_status = 'active' AND NOT EXISTS { MATCH (st)-[:REQUIRES_FLAG]->(f) } RETURN st.id AS step_id, st.title AS step_title, st.skill_id AS skill_id LIMIT 200`,
          { flag_id: flagId },
          true
        );
        if (missingReqEnv.error) throw new Error(missingReqEnv.error);
        for (const r of missingReqEnv.rows) {
          repairedPatches.push({
            stepId: String(r.step_id ?? ''),
            stepTitle: String(r.step_title ?? r.step_id ?? ''),
            skillId: String(r.skill_id ?? ''),
            lineNo: null,
            before: `requires_flags: [...] # missing ${flagName}`,
            after: `requires_flags: [..., ${flagId}]`,
            action: 'ADD_REQUIRED_FLAG',
          });
        }

        // Apply deterministic in-transaction repair and verify q02 drift reduction
        const patchCypher = `
MATCH (f:Flag {id: $flag_id})
SET f.live_status = 'active',
    f.name = $canonical,
    f.syntax = $canonical
WITH f
OPTIONAL MATCH (st:Step)-[rf:REQUIRES_FLAG]->(f)
WHERE st.deprecated = false
SET rf.documented_syntax = $canonical
RETURN count(rf) AS patched_edges`.trim();
        const patchEnv = executeUnsafeSync(patchCypher, {
          flag_id: flagId,
          canonical: canonicalSyntax,
        });
        if (patchEnv.error) throw new Error(patchEnv.error);

        const bindCypher = `
MATCH (st:Step)-[:USES_TOOL]->(:Tool)-[:HAS_FLAG]->(f:Flag {id: $flag_id})
WHERE st.deprecated = false AND f.required = true AND f.live_status = 'active'
  AND NOT EXISTS { MATCH (st)-[:REQUIRES_FLAG]->(f) }
CREATE (st)-[:REQUIRES_FLAG {documented_syntax: $canonical}]->(f)
RETURN count(st) AS bound_edges`.trim();
        const bindEnv = executeUnsafeSync(bindCypher, {
          flag_id: flagId,
          canonical: canonicalSyntax,
        });
        if (bindEnv.error) throw new Error(bindEnv.error);

        const q02AfterEnv = executeUnsafeSync(q02.cypher, null, true);
        this.emitRecord(
          `Repair Preview (${flagName}) [TX_ROLLBACK]`,
          'q02_repair_preview',
          patchCypher,
          { flag_id: flagId, canonical: canonicalSyntax },
          q02AfterEnv,
          'TX_ROLLBACK'
        );
        if (q02AfterEnv.error) throw new Error(q02AfterEnv.error);
        afterRepairDriftCount = q02AfterEnv.rows.length;
      } finally {
        if (dbInstance) {
          try {
            dbInstance.rollback();
          } catch (rbErr) {
            handleWasmTrap(rbErr);
          }
        }
      }

      const { digest: afterDigest } = await computeStoreDigestSync();
      return {
        flagId,
        flagName,
        beforeDriftCount,
        afterRepairDriftCount,
        repairedStepsCount: repairedPatches.length,
        repairedPatches,
        beforeDigest,
        afterDigest,
        sourceSha256Unchanged: beforeDigest === afterDigest,
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      };
    });
  }

  async getXray(): Promise<SkillXRayPayload> {
    await this.ensureReady();
    const started = performance.now();
    const auditPayload = await this.runDriftAudit();
    const cypher = `
MATCH (s:Skill)
OPTIONAL MATCH (s)-[:HAS_STEP]->(st:Step)
WITH s, collect(st) AS steps
RETURN s.id AS skill_id,
       s.name AS name,
       s.domain AS domain,
       s.version AS version,
       s.source_file AS source_file,
       s.total_tokens AS flat_tokens,
       size(steps) AS step_count,
       reduce(acc = 0, x IN steps | acc + coalesce(x.token_cost, 0)) AS sum_step_tokens,
       size([x IN steps WHERE EXISTS { MATCH (x)-[:EXEMPLIFIED_BY]->(:Example) }]) AS steps_with_examples,
       size([x IN steps WHERE EXISTS { MATCH (x)-[:GROUNDED_IN]->(:TraceRun) }]) AS steps_with_traces,
       size([x IN steps WHERE EXISTS { MATCH (x)-[:GROUNDED_IN]->(tr:TraceRun) WHERE tr.observed_status = 'PASS' } AND NOT EXISTS { MATCH (x)-[:GROUNDED_IN]->(trf:TraceRun) WHERE trf.observed_status = 'FAIL' }]) AS pass_steps,
       size([x IN steps WHERE EXISTS { MATCH (x)-[:GROUNDED_IN]->(tr:TraceRun) WHERE tr.observed_status = 'FAIL' }]) AS fail_steps
ORDER BY s.id ASC
LIMIT 200`;

    const confCypher = `
MATCH (s:Skill)-[:HAS_STEP]->(st:Step)-[:GROUNDED_IN]->(tr:TraceRun)
RETURN s.id AS skill_id, avg(coalesce(tr.weight, 1.0)) AS avg_weight
LIMIT 200`.trim();

    return enqueue(() => {
      const env = executeUnsafeSync(cypher.trim(), {}, true);
      this.emitRecord('Software Design X-Ray', 'skill_xray', cypher.trim(), {}, env, 'READ');
      if (env.error) throw new Error(env.error);
      const confEnv = executeUnsafeSync(confCypher, {}, true);
      const groundingMap = new Map<string, number>();
      if (!confEnv.error) {
        for (const row of confEnv.rows) {
          const sk = String(row.skill_id ?? '');
          if (sk) groundingMap.set(sk, Number(row.avg_weight ?? 1.0) * 100);
        }
      }
      return buildSkillXRayFromWasm(env.rows, auditPayload, started, groundingMap);
    });
  }

  async diffSkill(markdown: string, _filename = 'candidate-skill.md'): Promise<SkillDiffPayload> {
    await this.ensureReady();
    const started = performance.now();
    const parsed = parseCandidateSkillMarkdown(markdown);
    const stCypher = `
MATCH (st:Step {skill_id: $sid})
OPTIONAL MATCH (st)-[dep:DEPENDS_ON]->(pr:Step)
OPTIONAL MATCH (st)-[:USES_TOOL]->(t:Tool)
OPTIONAL MATCH (st)-[rf:REQUIRES_FLAG]->(f:Flag)
OPTIONAL MATCH (st)-[:EXEMPLIFIED_BY]->(ex:Example)
RETURN st.id AS id,
       st.title AS title,
       st.kind AS kind,
       st.instruction AS instruction,
       st.done_criteria AS done_criteria,
       st.expect_status AS expect_status,
       st.deprecated AS deprecated,
       st.token_cost AS token_cost,
       collect(DISTINCT CASE WHEN pr IS NULL THEN NULL ELSE {to: pr.id, kind: coalesce(dep.kind, 'prerequisite')} END) AS depends_on,
       collect(DISTINCT t.id) AS tools,
       collect(DISTINCT CASE WHEN f IS NULL THEN NULL ELSE {flag_id: f.id, documented_syntax: coalesce(rf.documented_syntax, f.name)} END) AS flags,
       collect(DISTINCT ex.id) AS examples
ORDER BY st.id
LIMIT 500`.trim();
    const flCypher =
      'MATCH (f:Flag) RETURN f.id AS id, f.name AS name, f.live_status AS live_status, f.replacement_flag AS replacement_flag LIMIT 500';

    return enqueue(() => {
      const stEnv = executeUnsafeSync(stCypher, { sid: parsed.skillId }, true);
      if (stEnv.error) throw new Error(stEnv.error);
      const flEnv = executeUnsafeSync(flCypher, {}, true);
      if (flEnv.error) throw new Error(flEnv.error);
      this.emitRecord(
        `Graph Diff (${parsed.skillId})`,
        'skill_diff',
        stCypher,
        { sid: parsed.skillId },
        stEnv,
        'READ'
      );
      return diffCandidateSkillAgainstBaseline(parsed, stEnv.rows, flEnv.rows, started);
    });
  }

  async runJudgeSelfCheck(): Promise<JudgeSelfCheckReport> {
    const bundle = await this.ensureReady();
    return executeJudgeSelfCheck(this, bundle, 'wasm');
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

    const firstTask = bundle.sample_tasks[0];
    for (const [k, q] of Object.entries(bundle.queries ?? {})) {
      if (k.startsWith('q01')) {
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
          paramsJson: JSON.stringify({
            q_text: sanitizeFulltextQuery(firstTask?.query ?? 'RefCell trap'),
            k: 6,
            top_seeds: 4,
          }),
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
