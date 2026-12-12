---
name: skillledger
description: Compiled skill memory, prerequisite closure, drift auditor, and bi-temporal knowledge ledger backed by Relate v1.6.0 (.rl) and Cypher 25. Use when retrieving minimal prerequisite-complete skill steps, auditing flag/trace drift, running transactional what-if deprecation simulations, or querying SkillLedger via CLI or MCP.
---

# SkillLedger — Compiled Skill Memory & Contract Drift Auditor

SkillLedger compiles agent skills, tool/flag contracts, runnable examples, execution traces, and bi-temporal claims into an embedded **Relate v1.6.0** `.rl` graph+vector+fulltext store (`data/skillledger.rl`), eliminating flat markdown token bloat and catching documentation drift before agents execute stale flags.

## 1. Graph Schema (7 Node Labels)

| Label | Purpose | Key Properties |
|---|---|---|
| `Skill` | Top-level skill bundle | `id`, `name`, `version`, `domain`, `source_file`, `summary`, `total_tokens`, `status`, `updated_at` |
| `Step` | Atomic executable/guardrail step | `id`, `skill_id`, `title`, `kind` (`script_backed\|judgment\|guardrail`), `instruction`, `done_criteria`, `expect_status`, `token_cost`, `deprecated`, `embedding` (384-d `FLOAT32`) |
| `Tool` | CLI binary, library, or runtime | `id`, `binary`, `subcommand`, `live_status` (`active\|deprecated\|removed`), `schema_version`, `summary` |
| `Flag` | Authoritative flag/API contract | `id`, `tool_id`, `name`, `short_name`, `value_type`, `required`, `live_status`, `deprecated_since`, `replacement_flag` |
| `Example` | Runnable snippet / verification command | `id`, `title`, `command`, `expected_output`, `exit_code`, `verified_at`, `token_cost` |
| `TraceRun` | Ground-truth execution telemetry | `id`, `session_id`, `executed_at`, `tool_id`, `command`, `observed_status` (`PASS\|FAIL`), `exit_code`, `error_code`, `notes` |
| `Claim` | Bi-temporal assertion | `id`, `text`, `scope`, `valid_from`, `valid_to`, `recorded_at`, `closed_at`, `grounding_score` |

### Key Relationships
- `(:Skill)-[:HAS_STEP]->(:Step)`
- `(downstream:Step)-[:DEPENDS_ON {kind, reason}]->(prerequisite:Step)` — DAG (`prerequisite | sequence | safety_gate`)
- `(:Step)-[:USES_TOOL {role}]->(:Tool)`
- `(:Tool)-[:HAS_FLAG]->(:Flag)`
- `(:Step)-[:REQUIRES_FLAG {documented_syntax, line_no}]->(:Flag)`
- `(:Step)-[:EXEMPLIFIED_BY]->(:Example)`
- `(:Step)-[:GROUNDED_IN {weight, verified_at}]->(:TraceRun)`
- `(:Step)-[:ASSERTS]->(:Claim)` and `(:Claim)-[:SUPERSEDES {at}]->(:Claim)`
- `(:Step)-[:CONFLICTS_WITH {reason, severity}]->(:Step)`

### Indexes
- `step_embedding`: `VECTOR INDEX` on `(st:Step)` `(st.embedding)` `WITH [st.deprecated]` (384-d cosine, `BAAI/bge-small-en-v1.5`)
- `step_fulltext`: `FULLTEXT INDEX` on `(st:Step)` `[st.title, st.instruction, st.done_criteria]` (`standard-no-stop-words`)
- Range indexes: `step_skill`, `flag_status`, `trace_status`, plus 7 `IS UNIQUE` constraints.

## 2. The 6 Golden Cypher 25 Queries

All 6 queries reside in `skillledger/queries/` and satisfy `relate --read-only --safe`:
1. `q01_task_subgraph.cypher` — Hybrid RRF (`VECTOR INDEX step_embedding` + `FULLTEXT INDEX step_fulltext`) + bounded `[:DEPENDS_ON*0..5]` prerequisite closure + tools/flags/examples.
2. `q02_flag_drift.cypher` — Detects `FLAG_DRIFT` (deprecated/removed flags or syntax mismatches vs `tools.json`) and `UNDOCUMENTED_REQUIRED_FLAG` (active required flags omitted from steps).
3. `q03_contradiction_audit.cypher` — Detects `CONTRADICTION_DRIFT` (`Step.expect_status = 'PASS'` contradicted by `TraceRun.observed_status = 'FAIL'`) and bounded `[:DEPENDS_ON*1..4]` downstream blast radius.
4. `q04_coverage_gaps.cypher` — Audits active steps missing `EXEMPLIFIED_BY` examples, missing `GROUNDED_IN` trace runs, or participating in `CONFLICTS_WITH` edges.
5. `q05_whatif_flag_deprecation.cypher` — Computes `DIRECT_PATCH_REQUIRED` vs `TRANSITIVE_REVIEW` impact across `[:DEPENDS_ON*0..5]` when a target `Flag` is simulated as `removed` inside a rolled-back transaction (zero mutation to `data/skillledger.rl`).
6. `q06_bitemporal_audit.cypher` — Compares `actually_valid_on` (`valid_from <= T < valid_to`) vs `agent_believed_on` (`recorded_at <= T < closed_at`) to surface late-corrected knowledge (`SUPERSEDES`).

## 3. Relate v1.6.0 Guardrails (Cypher 25 & CLI)

- **Store extension**: Always `.rl` (`data/skillledger.rl`), never `.cl`. Compact via `relate clone`.
- **Cypher 25 only**: Never use `CYPHER 5`, `apoc.*`, `gds.*`, or `db.index.*.queryNodes`.
- **SEARCH syntax**: Vector inline `WHERE st.deprecated = false` inside `SEARCH`; fulltext `WHERE st.deprecated = false` strictly *after* `SEARCH ... SCORE AS f_score`.
- **Safe mode**: Always include explicit `LIMIT` (or aggregation) and bounded hops (`*0..5`, `*1..4`).
- **CLI flags**: Space-separated (`--mode envelope`), never `--mode=envelope` (only `--read-only=live` uses `=`).

## 4. CLI & MCP Usage

### Python CLI (`python -m skillledger`)
```bash
python -m skillledger stats --json
python -m skillledger recall "Run Cypher 25 vector and fulltext search safely in Relate" --mode hybrid --json
python -m skillledger recall "safe mode" --mode fulltext --json
python -m skillledger audit --json
python -m skillledger whatif <flag_id> --patch --json
python -m skillledger patch-preview <flag_id> --json
python -m skillledger bitemporal <scope> 2026-11-20T00:00:00Z --json
python -m skillledger explain q01_task_subgraph --json
python -m skillledger profile q01_task_subgraph --json
python -m skillledger cypher "MATCH (s:Skill) RETURN s.id LIMIT 10" --json
python -m skillledger serve --host 127.0.0.1 --port 8000 --reload
```

### Relate CLI Read-Only Query
```bash
relate --database ./data/skillledger.rl --read-only --safe --mode envelope "MATCH (s:Skill) RETURN s.id, s.name LIMIT 10"
```

### MCP Stdio Server (`.mcp.json`)
```bash
relate serve --mcp stdio --database ./data/skillledger.rl --read-only --safe
```
Exposes read-only MCP tools `get_schema` and `read_cypher`. Write and DDL statements are rejected by Relate `--read-only --safe`.
