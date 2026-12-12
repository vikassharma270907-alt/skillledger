import { computeClientRemediationPatches, estimateTokens } from './packetCompiler';
import type {
  DiffContractWarning,
  DriftAuditPayload,
  GraphEdgeData,
  GraphNodeData,
  SkillDiffPayload,
  SkillEdgeDiffRow,
  SkillNodeDiffRow,
  SkillXRayPayload,
  SkillXRayRow,
} from './types';

interface ParsedStepRecord {
  id: string;
  title: string;
  kind: string;
  instruction: string;
  done_criteria: string;
  expect_status: string;
  deprecated: boolean;
  token_cost: number;
}

interface ParsedEdgeRecord {
  id: string;
  source: string;
  target: string;
  type: 'DEPENDS_ON' | 'USES_TOOL' | 'REQUIRES_FLAG' | 'EXEMPLIFIED_BY';
  syntax?: string;
}

export interface ParsedCandidateSkill {
  skillId: string;
  steps: Record<string, ParsedStepRecord>;
  edges: Record<string, ParsedEdgeRecord>;
}

function unquoteScalar(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function extractSection(bodyLines: string[], heading: string): string {
  const target = `### ${heading}`.toLowerCase();
  let inside = false;
  const out: string[] = [];
  for (const line of bodyLines) {
    const trimmed = line.trim();
    if (trimmed.toLowerCase() === target) {
      inside = true;
      continue;
    }
    if (inside) {
      if (trimmed.startsWith('### ')) break;
      out.push(line);
    }
  }
  return out.join('\n').trim();
}

function parseSimpleStepYaml(yamlText: string): {
  id?: string;
  title?: string;
  kind?: string;
  expect_status?: string;
  deprecated?: boolean;
  depends_on: Array<{ step_id: string; kind?: string }>;
  uses_tools: Array<{ tool_id: string }>;
  requires_flags: Array<{ flag_id: string; documented_syntax: string }>;
  examples: Array<{ id: string }>;
} {
  const result = {
    id: undefined as string | undefined,
    title: undefined as string | undefined,
    kind: undefined as string | undefined,
    expect_status: 'PASS',
    deprecated: false,
    depends_on: [] as Array<{ step_id: string; kind?: string }>,
    uses_tools: [] as Array<{ tool_id: string }>,
    requires_flags: [] as Array<{ flag_id: string; documented_syntax: string }>,
    examples: [] as Array<{ id: string }>,
  };

  let activeList: 'depends_on' | 'uses_tools' | 'requires_flags' | 'examples' | null = null;
  let currentItem: Record<string, string> | null = null;

  const flushItem = () => {
    if (!currentItem || !activeList) return;
    if (activeList === 'depends_on' && currentItem.step_id) {
      result.depends_on.push({ step_id: currentItem.step_id, kind: currentItem.kind });
    } else if (activeList === 'uses_tools' && currentItem.tool_id) {
      result.uses_tools.push({ tool_id: currentItem.tool_id });
    } else if (activeList === 'requires_flags' && currentItem.flag_id) {
      result.requires_flags.push({
        flag_id: currentItem.flag_id,
        documented_syntax: currentItem.documented_syntax ?? '',
      });
    } else if (activeList === 'examples' && currentItem.id) {
      result.examples.push({ id: currentItem.id });
    }
    currentItem = null;
  };

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      flushItem();
      activeList = null;
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx === -1) continue;
      const key = trimmed.slice(0, colonIdx).trim();
      const val = trimmed.slice(colonIdx + 1).trim();

      if (val === '[]') {
        continue;
      }
      if (
        val === '' &&
        (key === 'depends_on' || key === 'uses_tools' || key === 'requires_flags' || key === 'examples')
      ) {
        activeList = key;
        continue;
      }
      if (key === 'id') result.id = unquoteScalar(val);
      else if (key === 'title') result.title = unquoteScalar(val);
      else if (key === 'kind') result.kind = unquoteScalar(val);
      else if (key === 'expect_status') result.expect_status = unquoteScalar(val);
      else if (key === 'deprecated') result.deprecated = unquoteScalar(val).toLowerCase() === 'true';
    } else if (activeList) {
      if (trimmed.startsWith('- ')) {
        flushItem();
        currentItem = {};
        const rest = trimmed.slice(2).trim();
        const cIdx = rest.indexOf(':');
        if (cIdx !== -1) {
          currentItem[rest.slice(0, cIdx).trim()] = unquoteScalar(rest.slice(cIdx + 1));
        }
      } else if (currentItem) {
        const cIdx = trimmed.indexOf(':');
        if (cIdx !== -1) {
          currentItem[trimmed.slice(0, cIdx).trim()] = unquoteScalar(trimmed.slice(cIdx + 1));
        }
      }
    }
  }
  flushItem();
  return result;
}

export function parseCandidateSkillMarkdown(raw: string): ParsedCandidateSkill {
  const lines = raw.split(/\r?\n/);
  if (lines.length === 0 || lines[0].trim() !== '---') {
    throw new Error('Candidate SKILL.md must start with YAML frontmatter "---".');
  }
  let fmEnd = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      fmEnd = i;
      break;
    }
  }
  if (fmEnd === -1) {
    throw new Error('Unterminated YAML frontmatter "---" in candidate SKILL.md.');
  }

  let skillId = '';
  for (let i = 1; i < fmEnd; i += 1) {
    const trimmed = lines[i].trim();
    const cIdx = trimmed.indexOf(':');
    if (cIdx !== -1 && trimmed.slice(0, cIdx).trim() === 'id') {
      skillId = unquoteScalar(trimmed.slice(cIdx + 1));
    }
  }
  if (!skillId) {
    throw new Error('Skill YAML frontmatter must declare "id: <skill-id>".');
  }

  const stepStarts: Array<{ lineIdx: number; headerStepId: string }> = [];
  for (let i = fmEnd + 1; i < lines.length; i += 1) {
    const m = /^##\s+Step:\s+(\S+)\s*$/.exec(lines[i].trim());
    if (m) stepStarts.push({ lineIdx: i, headerStepId: m[1] });
  }
  if (stepStarts.length === 0) {
    throw new Error('Candidate SKILL.md must contain at least one "## Step: <step-id>" section.');
  }

  const steps: Record<string, ParsedStepRecord> = {};
  const edges: Record<string, ParsedEdgeRecord> = {};

  for (let pos = 0; pos < stepStarts.length; pos += 1) {
    const start = stepStarts[pos].lineIdx;
    const headerId = stepStarts[pos].headerStepId;
    const end = pos + 1 < stepStarts.length ? stepStarts[pos + 1].lineIdx : lines.length;
    const secLines = lines.slice(start, end);

    let yStart = -1;
    let yEnd = -1;
    for (let r = 0; r < secLines.length; r += 1) {
      const tr = secLines[r].trim();
      if (yStart === -1 && tr.startsWith('```yaml')) yStart = r;
      else if (yStart !== -1 && tr === '```') {
        yEnd = r;
        break;
      }
    }
    if (yStart === -1 || yEnd === -1) {
      throw new Error(`Missing \`\`\`yaml block inside step "${headerId}".`);
    }

    const meta = parseSimpleStepYaml(secLines.slice(yStart + 1, yEnd).join('\n'));
    const sid = meta.id || headerId;
    const bodyLines = secLines.slice(yEnd + 1);
    const instruction = extractSection(bodyLines, 'Instruction');
    const doneCriteria = extractSection(bodyLines, 'Done Criteria');

    steps[sid] = {
      id: sid,
      title: meta.title || sid,
      kind: meta.kind || 'script_backed',
      instruction,
      done_criteria: doneCriteria,
      expect_status: meta.expect_status || 'PASS',
      deprecated: Boolean(meta.deprecated),
      token_cost: estimateTokens(secLines.join('\n')),
    };

    for (const d of meta.depends_on) {
      const eid = `dep:${sid}->${d.step_id}`;
      edges[eid] = { id: eid, source: sid, target: d.step_id, type: 'DEPENDS_ON' };
    }
    for (const u of meta.uses_tools) {
      const eid = `ut:${sid}->tool:${u.tool_id}`;
      edges[eid] = { id: eid, source: sid, target: `tool:${u.tool_id}`, type: 'USES_TOOL' };
    }
    for (const f of meta.requires_flags) {
      const eid = `rf:${sid}->flag:${f.flag_id}`;
      edges[eid] = {
        id: eid,
        source: sid,
        target: `flag:${f.flag_id}`,
        type: 'REQUIRES_FLAG',
        syntax: f.documented_syntax,
      };
    }
    for (const ex of meta.examples) {
      const eid = `eb:${sid}->ex:${ex.id}`;
      edges[eid] = { id: eid, source: sid, target: `ex:${ex.id}`, type: 'EXEMPLIFIED_BY' };
    }
  }

  return { skillId, steps, edges };
}

export function diffCandidateSkillAgainstBaseline(
  candidate: ParsedCandidateSkill,
  baselineRows: Array<Record<string, unknown>>,
  liveFlagRows: Array<Record<string, unknown>>,
  startedAtMs: number
): SkillDiffPayload {
  const baseSteps: Record<string, ParsedStepRecord> = {};
  const baseEdges: Record<string, ParsedEdgeRecord> = {};

  for (const r of baselineRows) {
    const sid = String(r.id ?? '');
    if (!sid) continue;
    baseSteps[sid] = {
      id: sid,
      title: String(r.title ?? sid),
      kind: String(r.kind ?? 'script_backed'),
      instruction: String(r.instruction ?? ''),
      done_criteria: String(r.done_criteria ?? ''),
      expect_status: String(r.expect_status ?? 'PASS'),
      deprecated: Boolean(r.deprecated),
      token_cost: Number(r.token_cost ?? 0),
    };
    const deps = Array.isArray(r.depends_on) ? r.depends_on : [];
    for (const d of deps) {
      if (d && typeof d === 'object' && 'to' in d && d.to) {
        const tgt = String(d.to);
        const eid = `dep:${sid}->${tgt}`;
        baseEdges[eid] = { id: eid, source: sid, target: tgt, type: 'DEPENDS_ON' };
      }
    }
    const tools = Array.isArray(r.tools) ? r.tools : [];
    for (const tid of tools) {
      if (tid) {
        const eid = `ut:${sid}->tool:${String(tid)}`;
        baseEdges[eid] = { id: eid, source: sid, target: `tool:${String(tid)}`, type: 'USES_TOOL' };
      }
    }
    const flags = Array.isArray(r.flags) ? r.flags : [];
    for (const fl of flags) {
      if (fl && typeof fl === 'object' && 'flag_id' in fl && fl.flag_id) {
        const fid = String(fl.flag_id);
        const syn = String((fl as { documented_syntax?: unknown }).documented_syntax ?? '');
        const eid = `rf:${sid}->flag:${fid}`;
        baseEdges[eid] = {
          id: eid,
          source: sid,
          target: `flag:${fid}`,
          type: 'REQUIRES_FLAG',
          syntax: syn,
        };
      }
    }
    const exs = Array.isArray(r.examples) ? r.examples : [];
    for (const exid of exs) {
      if (exid) {
        const eid = `eb:${sid}->ex:${String(exid)}`;
        baseEdges[eid] = { id: eid, source: sid, target: `ex:${String(exid)}`, type: 'EXEMPLIFIED_BY' };
      }
    }
  }

  const liveFlags = new Map<string, { id: string; name: string; live_status: string; replacement_flag: string | null }>();
  for (const f of liveFlagRows) {
    const id = String(f.id ?? '');
    if (id) {
      liveFlags.set(id, {
        id,
        name: String(f.name ?? id),
        live_status: String(f.live_status ?? 'active'),
        replacement_flag: f.replacement_flag ? String(f.replacement_flag) : null,
      });
    }
  }

  const allStepIds = Array.from(
    new Set([...Object.keys(baseSteps), ...Object.keys(candidate.steps)])
  ).sort();
  const compareFields: Array<keyof ParsedStepRecord> = [
    'title',
    'kind',
    'instruction',
    'done_criteria',
    'expect_status',
    'deprecated',
    'token_cost',
  ];

  const nodeDiffs: SkillNodeDiffRow[] = [];
  const cyNodes: GraphNodeData[] = [];
  const cyEdges: GraphEdgeData[] = [];

  for (const sid of allStepIds) {
    const b = baseSteps[sid];
    const c = candidate.steps[sid];
    let diffStatus: SkillNodeDiffRow['diffStatus'] = 'UNCHANGED';
    let role: GraphNodeData['role'] = 'claim';
    let changedFields: string[] = [];
    let title = '';
    let tokenDelta = 0;

    if (!b && c) {
      diffStatus = 'ADDED';
      role = 'step';
      changedFields = compareFields.map(String);
      title = c.title;
      tokenDelta = c.token_cost;
    } else if (b && !c) {
      diffStatus = 'REMOVED';
      role = 'alert_red';
      changedFields = compareFields.map(String);
      title = b.title;
      tokenDelta = -b.token_cost;
    } else if (b && c) {
      changedFields = compareFields.filter((f) => b[f] !== c[f]).map(String);
      diffStatus = changedFields.length > 0 ? 'CHANGED' : 'UNCHANGED';
      role = changedFields.length > 0 ? 'alert_amber' : 'claim';
      title = c.title;
      tokenDelta = c.token_cost - b.token_cost;
    }

    nodeDiffs.push({ id: sid, title, diffStatus, changedFields, tokenDelta });
    cyNodes.push({
      id: sid,
      label: `[${diffStatus}] ${title}`,
      role,
      subtitle:
        changedFields.length > 0
          ? `Changed: ${changedFields.join(', ')}`
          : 'Unchanged in candidate',
      meta: { diff_status: diffStatus, changed_fields: changedFields, token_delta: tokenDelta },
    });
  }

  const allEdgeIds = Array.from(
    new Set([...Object.keys(baseEdges), ...Object.keys(candidate.edges)])
  ).sort();
  const edgeDiffs: SkillEdgeDiffRow[] = [];
  const contractWarnings: DiffContractWarning[] = [];
  const seenTargets = new Set<string>(allStepIds);

  for (const eid of allEdgeIds) {
    const be = baseEdges[eid];
    const ce = candidate.edges[eid];
    let estatus: SkillEdgeDiffRow['diffStatus'] = 'UNCHANGED';
    const ref = ce ?? be;
    if (!ref) continue;

    if (!be && ce) estatus = 'ADDED';
    else if (be && !ce) estatus = 'REMOVED';
    else if (be && ce) estatus = (be.syntax ?? '') !== (ce.syntax ?? '') ? 'CHANGED' : 'UNCHANGED';

    edgeDiffs.push({
      id: eid,
      source: ref.source,
      target: ref.target,
      relType: ref.type,
      diffStatus: estatus,
      syntax: ref.syntax,
    });

    const tgt = ref.target;
    if (!seenTargets.has(tgt)) {
      seenTargets.add(tgt);
      if (tgt.startsWith('flag:')) {
        const fid = tgt.slice('flag:'.length);
        const finfo = liveFlags.get(fid);
        let frole: GraphNodeData['role'] = 'flag';
        if (!finfo) {
          frole = 'alert_purple';
          contractWarnings.push({
            stepId: ref.source,
            flagId: fid,
            severity: 'medium',
            message: `Flag '${fid}' not found in live tools.json contract.`,
          });
        } else if (finfo.live_status !== 'active') {
          frole = 'alert_red';
          if (estatus !== 'REMOVED') {
            contractWarnings.push({
              stepId: ref.source,
              flagId: fid,
              severity: 'high',
              message: `Candidate references ${finfo.live_status} flag '${finfo.name}'${
                finfo.replacement_flag ? ` (replace with ${finfo.replacement_flag})` : ''
              }`,
            });
          }
        }
        cyNodes.push({ id: tgt, label: finfo ? finfo.name : fid, role: frole });
      } else if (tgt.startsWith('tool:')) {
        cyNodes.push({ id: tgt, label: tgt.slice('tool:'.length), role: 'tool' });
      } else if (tgt.startsWith('ex:')) {
        cyNodes.push({ id: tgt, label: tgt.slice('ex:'.length), role: 'example' });
      }
    }

    const kindMap: Record<SkillEdgeDiffRow['diffStatus'], GraphEdgeData['kind']> = {
      ADDED: 'example',
      REMOVED: 'trace',
      CHANGED: 'flag',
      UNCHANGED: 'skill',
    };
    cyEdges.push({
      id: eid,
      source: ref.source,
      target: tgt,
      label: `${ref.type} (${estatus})`,
      kind: kindMap[estatus],
    });
  }

  return {
    skillId: candidate.skillId,
    summary: {
      nodesAdded: nodeDiffs.filter((n) => n.diffStatus === 'ADDED').length,
      nodesRemoved: nodeDiffs.filter((n) => n.diffStatus === 'REMOVED').length,
      nodesChanged: nodeDiffs.filter((n) => n.diffStatus === 'CHANGED').length,
      nodesUnchanged: nodeDiffs.filter((n) => n.diffStatus === 'UNCHANGED').length,
      edgesAdded: edgeDiffs.filter((e) => e.diffStatus === 'ADDED').length,
      edgesRemoved: edgeDiffs.filter((e) => e.diffStatus === 'REMOVED').length,
      edgesChanged: edgeDiffs.filter((e) => e.diffStatus === 'CHANGED').length,
      tokenDelta: nodeDiffs.reduce((acc, n) => acc + n.tokenDelta, 0),
      contractWarnings: contractWarnings.length,
    },
    nodeDiffs,
    edgeDiffs,
    contractWarnings,
    nodes: cyNodes,
    edges: cyEdges,
    elapsedMs: Number((performance.now() - startedAtMs).toFixed(2)),
  };
}

export function buildSkillXRayFromWasm(
  skillRows: Array<Record<string, unknown>>,
  auditPayload: DriftAuditPayload,
  startedAtMs: number,
  groundingBySkill?: Map<string, number>
): SkillXRayPayload {
  const driftMap = new Map<string, number>();
  const undocMap = new Map<string, number>();
  const contraMap = new Map<string, number>();
  const gapMap = new Map<string, number>();
  const conflictMap = new Map<string, number>();

  for (const r of auditPayload.flagDrift) {
    if (r.kind === 'UNDOCUMENTED_REQUIRED_FLAG') {
      undocMap.set(r.skillId, (undocMap.get(r.skillId) ?? 0) + 1);
    } else {
      driftMap.set(r.skillId, (driftMap.get(r.skillId) ?? 0) + 1);
    }
  }
  for (const r of auditPayload.contradictions) {
    contraMap.set(r.skillId, (contraMap.get(r.skillId) ?? 0) + 1);
  }
  for (const r of auditPayload.coverageAndConflicts) {
    if (r.kind === 'CONFLICTS_WITH') {
      conflictMap.set(r.skillId, (conflictMap.get(r.skillId) ?? 0) + 1);
      if (r.otherSkillId && r.otherSkillId !== r.skillId) {
        conflictMap.set(r.otherSkillId, (conflictMap.get(r.otherSkillId) ?? 0) + 1);
      }
    } else {
      gapMap.set(r.skillId, (gapMap.get(r.skillId) ?? 0) + 1);
    }
  }

  const skills: SkillXRayRow[] = skillRows.map((r) => {
    const sk = String(r.skill_id ?? '');
    const stepCount = Math.max(1, Number(r.step_count ?? 0));
    const drifts = driftMap.get(sk) ?? 0;
    const undocs = undocMap.get(sk) ?? 0;
    const contras = contraMap.get(sk) ?? 0;
    const gaps = gapMap.get(sk) ?? 0;
    const conflicts = conflictMap.get(sk) ?? 0;

    const penalty = contras * 18 + undocs * 10 + drifts * 10 + conflicts * 8 + gaps * 5;
    const healthScore = Math.max(0, Math.min(100, 100 - penalty));
    const riskTier: SkillXRayRow['riskTier'] =
      contras > 0 || healthScore < 60
        ? 'critical'
        : healthScore < 85
        ? 'attention'
        : 'healthy';

    const passS = Number(r.pass_steps ?? 0);
    const failS = Number(r.fail_steps ?? 0);
    const denom = passS + failS;
    const rawConf =
      groundingBySkill?.get(sk) ??
      (r.avg_trace_weight != null ? Number(r.avg_trace_weight) * 100 : undefined);

    return {
      skillId: sk,
      name: String(r.name ?? sk),
      domain: String(r.domain ?? ''),
      version: String(r.version ?? ''),
      sourceFile: String(r.source_file ?? ''),
      flatTokens: Number(r.flat_tokens ?? 0),
      stepCount: Number(r.step_count ?? 0),
      sumStepTokens: Number(r.sum_step_tokens ?? 0),
      exampleCoveragePct: Number(((Number(r.steps_with_examples ?? 0) / stepCount) * 100).toFixed(1)),
      traceCoveragePct: Number(((Number(r.steps_with_traces ?? 0) / stepCount) * 100).toFixed(1)),
      tracePassRatePct: denom > 0 ? Number(((passS / denom) * 100).toFixed(1)) : 0,
      flagDriftCount: drifts,
      undocumentedFlagCount: undocs,
      contradictionCount: contras,
      coverageGapCount: gaps,
      conflictCount: conflicts,
      healthScore,
      riskTier,
      groundingConfidencePct:
        rawConf != null && Number.isFinite(rawConf) ? Number(rawConf.toFixed(1)) : undefined,
    };
  });

  skills.sort(
    (a, b) =>
      a.healthScore - b.healthScore ||
      b.contradictionCount - a.contradictionCount ||
      a.skillId.localeCompare(b.skillId)
  );

  const patches = computeClientRemediationPatches(auditPayload);
  return {
    skills,
    patches,
    summary: {
      totalSkills: skills.length,
      criticalSkills: skills.filter((s) => s.riskTier === 'critical').length,
      attentionSkills: skills.filter((s) => s.riskTier === 'attention').length,
      healthySkills: skills.filter((s) => s.riskTier === 'healthy').length,
      avgHealthScore:
        skills.length > 0
          ? Number(
              (skills.reduce((acc, s) => acc + s.healthScore, 0) / skills.length).toFixed(1)
            )
          : 0,
      totalPatches: patches.length,
    },
    elapsedMs: Number((performance.now() - startedAtMs).toFixed(2)),
  };
}
