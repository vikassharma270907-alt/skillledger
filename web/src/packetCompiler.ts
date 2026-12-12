import type {
  DriftAuditPayload,
  RemediationPatchRow,
  StepRecallRow,
  TaskSubgraphPayload,
} from './types';

export function estimateTokens(text: string): number {
  return Math.max(1, Math.round(text.length / 4));
}

function escapeToonScalar(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') return String(val);
  const str = String(val).replace(/\r\n/g, '\n').replace(/\n/g, '\\n');
  if (
    str === '' ||
    /[,:"{}\[\]]/.test(str) ||
    str.trim() !== str
  ) {
    return JSON.stringify(str);
  }
  return str;
}

export function formatToon(
  columns: string[],
  rows: Array<Record<string, unknown>>,
  name = 'rows'
): string {
  const header = `${name}[${rows.length}]{${columns.join(',')}}:`;
  const lines = [header];
  for (const row of rows) {
    const vals = columns.map((col) => escapeToonScalar(row[col]));
    lines.push(`  ${vals.join(',')}`);
  }
  return lines.join('\n');
}

export type PacketFormatOption = 'toon' | 'wikilinks' | 'markdown' | 'json';

export interface CompiledRecallPacket {
  format: PacketFormatOption;
  text: string;
  tokens: number;
  flatTokens: number;
  savingsVsFlatPct: number;
}

export function compileRecallPacket(
  payloadOrSteps: TaskSubgraphPayload | StepRecallRow[],
  fmt: PacketFormatOption,
  taskLabel = 'SkillLedger Subgraph'
): CompiledRecallPacket {
  const steps = Array.isArray(payloadOrSteps) ? payloadOrSteps : payloadOrSteps.steps;
  const flatTokens = Array.isArray(payloadOrSteps)
    ? Math.max(1, steps.reduce((acc, s) => acc + s.tokenCost, 0))
    : Math.max(
        1,
        payloadOrSteps.allCorpusFlatTokens || payloadOrSteps.flatSkillTokens || 21285
      );

  let text = '';

  if (fmt === 'toon') {
    const compactRows = steps.map((st, idx) => {
      const tools = st.tools
        .map((t) => `${t.binary} ${t.subcommand}`.trim())
        .filter(Boolean)
        .join('|');
      const flags = st.flags
        .map((f) => `${f.name}(${f.live_status})`)
        .filter(Boolean)
        .join('|');
      const cmd = st.examples[0]?.command ?? '';
      return {
        order: idx + 1,
        step_id: st.stepId,
        skill: st.skillId,
        title: st.title,
        tools,
        flags,
        done: st.doneCriteria,
        cmd,
      };
    });
    text = formatToon(
      ['order', 'step_id', 'skill', 'title', 'tools', 'flags', 'done', 'cmd'],
      compactRows,
      'steps'
    );
  } else if (fmt === 'wikilinks') {
    const lines: string[] = [
      `# Task Subgraph: ${taskLabel}`,
      '',
      '## Topological Execution Chain',
    ];
    steps.forEach((st, idx) => {
      const prereqs = st.prereqIds.map((pid) => `[[${pid}]]`);
      const tools = st.tools.map((t) => `[[${t.id}]]`);
      const flags = st.flags.map((f) => `[[${f.id}]]`);
      lines.push(`### ${idx + 1}. [[${st.stepId}]] — ${st.title}`);
      lines.push(`- Skill: [[${st.skillId}]]`);
      if (prereqs.length > 0) lines.push(`- Depends on: ${prereqs.join(', ')}`);
      if (tools.length > 0) lines.push(`- Tools: ${tools.join(', ')}`);
      if (flags.length > 0) lines.push(`- Flags: ${flags.join(', ')}`);
      lines.push(`- Instruction: ${st.instruction}`);
      lines.push(`- Done criteria: ${st.doneCriteria}`);
      if (st.examples[0]?.command) {
        lines.push('```bash');
        lines.push(st.examples[0].command);
        lines.push('```');
      }
      lines.push('');
    });
    text = lines.join('\n').trimEnd();
  } else if (fmt === 'json') {
    const packetObj = {
      task: taskLabel,
      step_count: steps.length,
      steps: steps.map((st) => ({
        order: st.topoOrder,
        step_id: st.stepId,
        skill_id: st.skillId,
        title: st.title,
        instruction: st.instruction,
        done_criteria: st.doneCriteria,
        prereq_ids: st.prereqIds,
        tools: st.tools.map((t) => `${t.binary} ${t.subcommand}`.trim()),
        flags: st.flags.map((f) => ({ name: f.name, status: f.live_status })),
        example: st.examples[0]?.command ?? null,
      })),
    };
    text = JSON.stringify(packetObj, null, 2);
  } else {
    const mdLines: string[] = [`# Compiled Subgraph for: ${taskLabel}`, ''];
    steps.forEach((st, idx) => {
      mdLines.push(`## Step ${idx + 1}: ${st.title} (\`${st.stepId}\`, \`${st.skillId}\`)`);
      mdLines.push(st.instruction);
      mdLines.push(`- **Done criteria**: ${st.doneCriteria}`);
      if (st.flags.length > 0) {
        const flagSummary = st.flags.map((f) => `\`${f.name}\` [${f.live_status}]`).join(', ');
        mdLines.push(`- **Required flags**: ${flagSummary}`);
      }
      if (st.examples[0]?.command) {
        mdLines.push('```bash');
        mdLines.push(st.examples[0].command);
        mdLines.push('```');
      }
      mdLines.push('');
    });
    text = mdLines.join('\n').trimEnd();
  }

  const tokens = estimateTokens(text);
  const savingsVsFlatPct = Math.max(0, Math.round((1 - tokens / flatTokens) * 100));
  return { format: fmt, text, tokens, flatTokens, savingsVsFlatPct };
}

export function computeClientRemediationPatches(
  audit: DriftAuditPayload
): RemediationPatchRow[] {
  const patches: RemediationPatchRow[] = [];

  for (const row of audit.flagDrift) {
    if (row.kind === 'UNDOCUMENTED_REQUIRED_FLAG') {
      patches.push({
        kind: 'ADD_REQUIRED_FLAG',
        severity: 'high',
        skillId: row.skillId,
        stepId: row.stepId,
        stepTitle: row.stepTitle,
        lineNo: row.lineNo,
        before: `requires_flags: [...]  # missing ${row.flagName}`,
        after: `requires_flags: [..., ${row.flagId}]  # bind ${row.flagName} for ${row.toolId}`,
        reason: row.reason ?? `Required flag '${row.flagName}' omitted from step.`,
      });
      continue;
    }

    const doc = row.documentedSyntax.trim();
    const before = doc || row.flagName;
    let after = row.flagName;
    let kind: RemediationPatchRow['kind'] = 'ALIGN_FLAG_SYNTAX';

    if (row.replacementFlag) {
      after = row.replacementFlag;
      kind = 'REPLACE_DEPRECATED_SYNTAX';
    } else if (doc.includes('=') && !doc.startsWith('--read-only=')) {
      after = doc.replace('=', ' ');
      kind = 'FIX_FLAG_SEPARATOR';
    } else if (row.liveStatus === 'deprecated' || row.liveStatus === 'removed') {
      after = `# Remove ${row.flagName} (${row.liveStatus})`;
      kind = 'REMOVE_DEPRECATED_FLAG';
    }

    patches.push({
      kind,
      severity: row.liveStatus === 'removed' ? 'high' : 'medium',
      skillId: row.skillId,
      stepId: row.stepId,
      stepTitle: row.stepTitle,
      lineNo: row.lineNo,
      before,
      after,
      reason: `Flag '${row.flagName}' is '${row.liveStatus}' in live tool contract${
        row.replacementFlag ? `; replace with '${row.replacementFlag}'.` : '.'
      }`,
    });
  }

  for (const c of audit.contradictions) {
    patches.push({
      kind: 'RECONCILE_CONTRADICTION',
      severity: 'critical',
      skillId: c.skillId,
      stepId: c.stepId,
      stepTitle: c.stepTitle,
      lineNo: null,
      before: `expect_status: ${c.expectStatus}`,
      after: `# Fix command/flags failing with ${c.errorCode ?? `exit ${String(c.exitCode ?? '?')}`}`,
      reason: c.notes || 'Step expects PASS but live TraceRun recorded FAIL.',
    });
  }

  return patches;
}
