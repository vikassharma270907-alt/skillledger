import type { SkillLedgerEngine } from './engineClient';
import { compileRecallPacket } from './packetCompiler';
import type { JudgeCheckItem, JudgeSelfCheckReport, SeedBundle } from './types';

/**
 * Execute an end-to-end live 5-check proof suite against the active SkillLedger engine
 * (either in-browser @relate/relate-wasm or live FastAPI).
 */
export async function executeJudgeSelfCheck(
  engine: SkillLedgerEngine,
  bundle: SeedBundle,
  mode: 'wasm' | 'api'
): Promise<JudgeSelfCheckReport> {
  const suiteT0 = performance.now();
  const checks: JudgeCheckItem[] = [];

  // 1. Hybrid RRF Recall + TOON Packet Compression (q01)
  {
    const t0 = performance.now();
    const firstTask = bundle.sample_tasks[0];
    if (!firstTask) {
      checks.push({
        id: 'recall-toon',
        label: 'Hybrid RRF Recall & TOON Compression (q01)',
        passed: false,
        elapsedMs: 0,
        evidence: 'No sample_tasks found in seed bundle.',
      });
    } else {
      const recall = await engine.runTaskSubgraph(firstTask);
      const toon = compileRecallPacket(recall, 'toon', firstTask.query);
      const passed =
        recall.steps.length > 0 &&
        toon.tokens < recall.allCorpusFlatTokens &&
        toon.savingsVsFlatPct >= 50;
      checks.push({
        id: 'recall-toon',
        label: 'Hybrid RRF Recall & TOON Compression (q01)',
        passed,
        elapsedMs: Number((performance.now() - t0).toFixed(1)),
        evidence: `${recall.steps.length} steps recalled · ${toon.tokens} TOON tok vs ${recall.allCorpusFlatTokens} flat (${toon.savingsVsFlatPct}% saved)`,
      });
    }
  }

  // 2. Structural Drift, Contradiction & X-Ray Matrix (q02-q04)
  {
    const t0 = performance.now();
    const [audit, xray] = await Promise.all([engine.runDriftAudit(), engine.getXray()]);
    const totalFaults =
      audit.flagDrift.length + audit.contradictions.length + audit.coverageAndConflicts.length;
    const passed = totalFaults > 0 && xray.skills.length > 0 && xray.patches.length > 0;
    checks.push({
      id: 'audit-xray',
      label: 'Structural Drift Audit & X-Ray Matrix (q02–q04)',
      passed,
      elapsedMs: Number((performance.now() - t0).toFixed(1)),
      evidence: `${audit.flagDrift.length} flag drift · ${audit.contradictions.length} PASS→FAIL · ${xray.skills.length} skills (avg ${xray.summary.avgHealthScore}/100, ${xray.patches.length} patches)`,
    });
  }

  // 3. Zero-Mutation What-If TX Rollback + Bounded Repair Preview (q05)
  {
    const t0 = performance.now();
    const flags = await engine.getActiveFlagOptions();
    const targetFlag =
      flags.find((f) => f.id === 'docker--compose-v1')?.id ??
      flags.find((f) => f.id === 'relate-query--mode')?.id ??
      flags[0]?.id ??
      '';
    if (!targetFlag) {
      checks.push({
        id: 'whatif-rollback',
        label: 'Zero-Mutation TX Rollback & Repair Preview (q05)',
        passed: false,
        elapsedMs: 0,
        evidence: 'No flags available in store.',
      });
    } else {
      const [sim, rep] = await Promise.all([
        engine.runWhatIfSimulation(targetFlag),
        engine.previewRepair(targetFlag),
      ]);
      const passed =
        sim.invarianceVerified &&
        rep.sourceSha256Unchanged &&
        rep.afterRepairDriftCount <= rep.beforeDriftCount;
      checks.push({
        id: 'whatif-rollback',
        label: 'Zero-Mutation TX Rollback & Repair Preview (q05)',
        passed,
        elapsedMs: Number((performance.now() - t0).toFixed(1)),
        evidence: `${targetFlag}: ${sim.affected.length} impacted · drift ${rep.beforeDriftCount}→${rep.afterRepairDriftCount} · SHA-256 unchanged (${sim.beforeDigest.slice(0, 10)}…)`,
      });
    }
  }

  // 4. 3-Stage Read-Only Cypher Guard (Regex + Backtick/Classify + Safe-Mode)
  {
    const t0 = performance.now();
    const [g1, g2, g3] = await Promise.all([
      engine.runReadOnlyConsole('MATCH (n) DETACH DELETE n', '{}', 'RUN'),
      engine.runReadOnlyConsole(
        "CALL `db`.index.vector.queryNodes('step_embedding', 5, [0.1]) YIELD node RETURN node LIMIT 5",
        '{}',
        'RUN'
      ),
      engine.runReadOnlyConsole('MATCH (n:Step) RETURN n.id', '{}', 'RUN'),
    ]);
    const passed = Boolean(g1.guardBlocked && g2.guardBlocked && g3.guardBlocked);
    checks.push({
      id: 'readonly-guard',
      label: '3-Stage Read-Only Cypher Guard Parity',
      passed,
      elapsedMs: Number((performance.now() - t0).toFixed(1)),
      evidence: `Blocked write (${Boolean(g1.guardBlocked)}), backtick proc (${Boolean(g2.guardBlocked)}), unbounded read (${Boolean(g3.guardBlocked)})`,
    });
  }

  // 5. Bi-Temporal Claim Validity vs Agent Belief Audit (q06)
  {
    const t0 = performance.now();
    const claims = await engine.runBitemporalAudit('all', '2026-11-16T00:00:00Z');
    const staleCount = claims.filter(
      (c) => c.actuallyValidOnTarget !== c.agentBelievedOnTarget
    ).length;
    const passed = claims.length > 0 && staleCount > 0;
    checks.push({
      id: 'bitemporal-gap',
      label: 'Bi-Temporal Time-Travel Belief Gap (q06)',
      passed,
      elapsedMs: Number((performance.now() - t0).toFixed(1)),
      evidence: `${claims.length} claims @ 2026-11-16T00:00:00Z · ${staleCount} stale belief gaps detected`,
    });
  }

  return {
    mode,
    allPassed: checks.every((c) => c.passed),
    totalElapsedMs: Number((performance.now() - suiteT0).toFixed(1)),
    checkedAt: new Date().toISOString(),
    checks,
  };
}
