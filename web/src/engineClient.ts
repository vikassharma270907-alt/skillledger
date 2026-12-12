import type { ActiveFlagOption } from './components/Tab3WhatIf';
import type { ConsolePreset } from './components/Tab4ConsoleBitemporal';
import type {
  BitemporalClaimRow,
  DriftAuditPayload,
  EngineStatus,
  JudgeSelfCheckReport,
  RepairPreviewPayload,
  SampleTaskEntry,
  SeedBundle,
  SkillDiffPayload,
  SkillXRayPayload,
  TaskSubgraphPayload,
  WhatIfPayload,
  WireEnvelope,
} from './types';

export interface SkillLedgerEngine {
  boot(): Promise<{ status: EngineStatus; bundle: SeedBundle }>;
  getActiveFlagOptions(): Promise<ActiveFlagOption[]>;
  getClaimScopes(): Promise<string[]>;
  runTaskSubgraph(task: SampleTaskEntry): Promise<TaskSubgraphPayload>;
  runKeywordSearch(keyword: string): Promise<TaskSubgraphPayload>;
  runDriftAudit(): Promise<DriftAuditPayload>;
  runWhatIfSimulation(flagId: string): Promise<WhatIfPayload>;
  previewRepair(flagId: string): Promise<RepairPreviewPayload>;
  runBitemporalAudit(scope: string, targetDateIso: string): Promise<BitemporalClaimRow[]>;
  getXray(): Promise<SkillXRayPayload>;
  diffSkill(markdown: string, filename?: string): Promise<SkillDiffPayload>;
  runJudgeSelfCheck(): Promise<JudgeSelfCheckReport>;
  runReadOnlyConsole(
    rawCypher: string,
    paramsJson: string,
    mode: 'RUN' | 'EXPLAIN' | 'PROFILE'
  ): Promise<{ envelope: WireEnvelope; guardBlocked?: string }>;
  getConsolePresets(bundle: SeedBundle): ConsolePreset[];
}
