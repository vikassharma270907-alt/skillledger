export type JsonPrimitive = null | boolean | number | bigint | string;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface WireEnvelope {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  stats: Record<string, unknown>;
  error: string | null;
  columnTypes?: string[];
  notifications?: unknown[];
  elapsed_ms?: number;
  parse_ms?: number;
  plan_ms?: number;
  execute_ms?: number;
  planCache?: string;
  plan_cache?: string;
  plan?: unknown;
  queryType?: string;
}

export interface LiveCypherRecord {
  id: string;
  label: string;
  queryName: string;
  cypher: string;
  params: Record<string, unknown>;
  rowCount: number;
  elapsedMs: number;
  parseMs?: number;
  planMs?: number;
  executeMs?: number;
  planCache?: string;
  mode: 'READ' | 'EXPLAIN' | 'PROFILE' | 'TX_ROLLBACK';
  timestamp: string;
  error?: string | null;
}

export interface SampleTaskEntry {
  id: string;
  query: string;
  target_skill_id?: string;
  required_step_ids?: string[];
  is_single_step?: boolean;
  embedding: number[];
}

export interface SeedBundle {
  version?: string;
  generated_at?: string;
  embedding_model?: string;
  dimensions?: number;
  corpus_sha256?: string;
  schema_ddl: string[];
  queries: Record<string, string>;
  sample_tasks: SampleTaskEntry[];
  eval_query_vectors?: Record<string, number[]>;
  nodes: {
    skills: Array<Record<string, unknown>>;
    steps: Array<Record<string, unknown>>;
    tools: Array<Record<string, unknown>>;
    flags: Array<Record<string, unknown>>;
    examples: Array<Record<string, unknown>>;
    claims: Array<Record<string, unknown>>;
    traces: Array<Record<string, unknown>>;
  };
  relationships: {
    has_step: Array<Record<string, unknown>>;
    depends_on: Array<Record<string, unknown>>;
    uses_tool: Array<Record<string, unknown>>;
    requires_flag: Array<Record<string, unknown>>;
    has_flag: Array<Record<string, unknown>>;
    exemplified_by: Array<Record<string, unknown>>;
    grounded_in: Array<Record<string, unknown>>;
    asserts: Array<Record<string, unknown>>;
    supersedes: Array<Record<string, unknown>>;
    conflicts_with: Array<Record<string, unknown>>;
  };
  stats: {
    nodes?: Record<string, number>;
    relationships?: Record<string, number>;
    total_nodes?: number;
    total_relationships?: number;
    total_flat_tokens?: number;
    [key: string]: unknown;
  };
}

export interface EngineStatus {
  state: 'booting' | 'ready' | 'trapped' | 'error';
  mode: 'wasm' | 'api';
  supportsSemanticQuery?: boolean;
  apiBaseUrl?: string;
  hydrationMs: number;
  nodeCount: number;
  relCount: number;
  storeSha256: string;
  corpusSha256: string;
  bundleSource: string;
  errorMessage?: string;
}

export type GraphNodeRole =
  | 'skill'
  | 'step'
  | 'tool'
  | 'flag'
  | 'example'
  | 'claim'
  | 'trace'
  | 'alert_red'
  | 'alert_amber'
  | 'alert_purple';

export interface GraphNodeData {
  id: string;
  label: string;
  role: GraphNodeRole;
  subtitle?: string;
  meta?: Record<string, unknown>;
}

export interface GraphEdgeData {
  id: string;
  source: string;
  target: string;
  label: string;
  kind?: 'depends' | 'tool' | 'flag' | 'example' | 'conflict' | 'trace' | 'claim' | 'skill';
}

export interface StepRecallRow {
  stepId: string;
  title: string;
  skillId: string;
  kind: string;
  instruction: string;
  doneCriteria: string;
  expectStatus: string;
  tokenCost: number;
  score: number;
  vecScore?: number | null;
  ftScore?: number | null;
  vecRank?: number | null;
  ftRank?: number | null;
  isSeed: boolean;
  tools: Array<{ id: string; binary: string; subcommand: string }>;
  flags: Array<{
    id: string;
    name: string;
    live_status: string;
    replacement_flag?: string | null;
  }>;
  examples: Array<{ id: string; title: string; command: string; expected_output?: string }>;
  prereqIds: string[];
  topoOrder: number;
}

export interface GroundingSummary {
  traceCount: number;
  avgWeight: number;
  lowConfidenceCount: number;
  passRatePct: number;
  avgClaimGrounding?: number;
}

export interface TaskSubgraphPayload {
  steps: StepRecallRow[];
  subgraphTokens: number;
  flatSkillTokens: number;
  allCorpusFlatTokens: number;
  nodes: GraphNodeData[];
  edges: GraphEdgeData[];
  groundingSummary?: GroundingSummary;
}

export interface FlagDriftRow {
  kind: 'FLAG_DRIFT' | 'UNDOCUMENTED_REQUIRED_FLAG';
  skillId: string;
  stepId: string;
  stepTitle: string;
  toolId: string;
  flagId: string;
  flagName: string;
  liveStatus: string;
  documentedSyntax: string;
  replacementFlag: string | null;
  lineNo: number | null;
  reason?: string;
}

export interface ContradictionRow {
  stepId: string;
  stepTitle: string;
  skillId: string;
  expectStatus: string;
  traceId: string;
  observedStatus: string;
  exitCode: number | null;
  errorCode: string | null;
  command: string;
  notes: string;
  downstreamSteps: Array<{ id: string; title: string }>;
}

export interface CoverageAndConflictRow {
  kind: 'COVERAGE_GAP' | 'CONFLICTS_WITH';
  stepId: string;
  stepTitle: string;
  skillId: string;
  gapReason?: string;
  otherStepId?: string;
  otherStepTitle?: string;
  otherSkillId?: string;
  conflictReason?: string;
  severity?: string;
}

export interface DriftAuditPayload {
  flagDrift: FlagDriftRow[];
  contradictions: ContradictionRow[];
  coverageAndConflicts: CoverageAndConflictRow[];
  nodes: GraphNodeData[];
  edges: GraphEdgeData[];
  groundingSummary?: GroundingSummary;
}

export interface WhatIfAffectedRow {
  flagId: string;
  flagName: string;
  directStepId: string;
  directStepTitle: string;
  impactScope: 'DIRECT_PATCH_REQUIRED' | 'TRANSITIVE_REVIEW';
  affectedStepId: string;
  affectedStepTitle: string;
  affectedSkillId: string;
  hopDistance: number;
  documentedSyntax?: string | null;
  sourceLine?: number | null;
  replacementFlag?: string | null;
}

export interface WhatIfPayload {
  flagId: string;
  flagName: string;
  beforeDigest: string;
  afterDigest: string;
  invarianceVerified: boolean;
  liveStatusDuringTx: string;
  liveStatusAfterRollback: string;
  affected: WhatIfAffectedRow[];
  nodes: GraphNodeData[];
  edges: GraphEdgeData[];
}

export interface BitemporalClaimRow {
  claimId: string;
  stepId: string;
  stepTitle: string;
  skillId: string;
  scope: string;
  text: string;
  validFrom: string;
  validTo: string | null;
  recordedAt: string;
  closedAt: string | null;
  groundingScore: number;
  actuallyValidOnTarget: boolean;
  agentBelievedOnTarget: boolean;
  supersededById: string | null;
  supersededAt: string | null;
}

export type PromptPacketFormat = 'steps' | 'toon' | 'wikilinks' | 'markdown' | 'json';

export interface RepairPatchItem {
  stepId: string;
  stepTitle: string;
  skillId: string;
  lineNo: number | null;
  before: string;
  after: string;
  action: string;
}

export interface RepairPreviewPayload {
  flagId: string;
  flagName: string;
  beforeDriftCount: number;
  afterRepairDriftCount: number;
  repairedStepsCount: number;
  repairedPatches: RepairPatchItem[];
  beforeDigest: string;
  afterDigest: string;
  sourceSha256Unchanged: boolean;
  elapsedMs: number;
}

export interface JudgeCheckItem {
  id: string;
  label: string;
  passed: boolean;
  elapsedMs: number;
  evidence: string;
}

export interface JudgeSelfCheckReport {
  mode: 'wasm' | 'api';
  allPassed: boolean;
  totalElapsedMs: number;
  checkedAt: string;
  checks: JudgeCheckItem[];
}

export interface RemediationPatchRow {
  kind:
    | 'REPLACE_DEPRECATED_SYNTAX'
    | 'FIX_FLAG_SEPARATOR'
    | 'REMOVE_DEPRECATED_FLAG'
    | 'ALIGN_FLAG_SYNTAX'
    | 'ADD_REQUIRED_FLAG'
    | 'RECONCILE_CONTRADICTION';
  severity: 'critical' | 'high' | 'medium';
  skillId: string;
  stepId: string;
  stepTitle: string;
  lineNo: number | null;
  before: string;
  after: string;
  reason: string;
}

export interface SkillXRayRow {
  skillId: string;
  name: string;
  domain: string;
  version: string;
  sourceFile: string;
  flatTokens: number;
  stepCount: number;
  sumStepTokens: number;
  exampleCoveragePct: number;
  traceCoveragePct: number;
  tracePassRatePct: number;
  flagDriftCount: number;
  undocumentedFlagCount: number;
  contradictionCount: number;
  coverageGapCount: number;
  conflictCount: number;
  healthScore: number;
  riskTier: 'critical' | 'attention' | 'healthy';
  groundingConfidencePct?: number;
}

export interface SkillXRayPayload {
  skills: SkillXRayRow[];
  patches: RemediationPatchRow[];
  summary: {
    totalSkills: number;
    criticalSkills: number;
    attentionSkills: number;
    healthySkills: number;
    avgHealthScore: number;
    totalPatches: number;
  };
  elapsedMs: number;
}

export interface SkillNodeDiffRow {
  id: string;
  title: string;
  diffStatus: 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED';
  changedFields: string[];
  tokenDelta: number;
}

export interface SkillEdgeDiffRow {
  id: string;
  source: string;
  target: string;
  relType: string;
  diffStatus: 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED';
  syntax?: string;
}

export interface DiffContractWarning {
  stepId: string;
  flagId: string;
  severity: 'high' | 'medium';
  message: string;
}

export interface SkillDiffPayload {
  skillId: string;
  summary: {
    nodesAdded: number;
    nodesRemoved: number;
    nodesChanged: number;
    nodesUnchanged: number;
    edgesAdded: number;
    edgesRemoved: number;
    edgesChanged: number;
    tokenDelta: number;
    contractWarnings: number;
  };
  nodeDiffs: SkillNodeDiffRow[];
  edgeDiffs: SkillEdgeDiffRow[];
  contractWarnings: DiffContractWarning[];
  nodes: GraphNodeData[];
  edges: GraphEdgeData[];
  elapsedMs: number;
}
