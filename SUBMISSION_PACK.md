# SkillLedger — Devpost Submission & 1:50 Demo Script

---

## 1. Ready-to-Paste Devpost Project Description

### Inspiration
AI coding agents depend on flat Markdown bundles (`SKILL.md`, `AGENTS.md`) to learn CLI flags and operational guardrails. In practice, flat prose fails in four measurable ways:
1. Injecting entire skill files bloats prompt context (`2,808` avg tokens per task in our corpus).
2. Flat vector-only RAG drops upstream prerequisite and safety-gate steps (`56.0%` recall on multi-hop tasks).
3. File-hash checks miss *semantic drift* when CLI flags change syntax or deprecate (such as Relate v1.6.0 rejecting `--mode=envelope` with exit code 2 or deprecating `db.index.vector.queryNodes`).
4. Skills keep asserting `expect_status: "PASS"` even after real agent execution logs (`TraceRun`) flip to `FAIL`, and maintainers have no safe way to preview the blast radius of deprecating a flag.

### What It Does
**SkillLedger** compiles (1) Markdown coding-agent skills, (2) live CLI/MCP tool & flag contracts (dogfooding Relate v1.6.0 alongside Git, Docker, Pytest, and FastAPI/Uvicorn), and (3) observed `TraceRun` execution telemetry into a single compact, committed **Relate v1.6.0** `.rl` graph database (`data/skillledger.rl`) with **zero paid API keys**.

That single `.rl` file drives four synchronized surfaces executing the exact same 6 Cypher 25 queries:
1. **Python Engine & CLI (`python -m skillledger`)**: Hybrid Vector+Fulltext RRF retrieval + bounded `[:DEPENDS_ON*0..5]` closure + `networkx` topological sort, deterministic drift/contradiction/coverage auditor, rolled-back transactional What-If simulator (with SHA-256 unchanged proof), and bi-temporal claim auditor.
2. **Native Relate CLI Parity**: Every query runs identically via `relate --database data/skillledger.rl --read-only --safe --mode envelope`.
3. **Safe Read-Only MCP Server (`.mcp.json`)**: `relate serve --mcp stdio --database ./data/skillledger.rl --read-only --safe` exposing `get_schema` and `read_cypher` while refusing mutations.
4. **Zero-Install Browser WASM Explorer (`web/`)**: Static Vite + TypeScript + `@relate/relate-wasm` + Cytoscape.js workbench hydrating `286` nodes and `500` relationships client-side with live `EXPLAIN`/`PROFILE` inspection, a 3-stage read-only console guard, and live `db.begin()`/`db.rollback()` What-If simulation.

### How We Use Relate (What Connects to What)
`data/skillledger.rl` models a 7-label property graph (`Skill`, `Step`, `Tool`, `Flag`, `Example`, `Claim`, `TraceRun`) enforced by 7 `IS UNIQUE` constraints, 3 range indexes, a 384-d cosine `VECTOR INDEX` (`step_embedding` with inline `WITH [st.deprecated]` pre-filtering using `BAAI/bge-small-en-v1.5` via `fastembed`), and a `FULLTEXT INDEX` (`step_fulltext`):
- `(:Skill)-[:HAS_STEP {order}]->(:Step)` groups steps inside skill bundles.
- `(downstream:Step)-[:DEPENDS_ON {kind, reason}]->(prerequisite:Step)` encodes acyclic prerequisite, sequence, and safety-gate DAG chains.
- `(:Step)-[:USES_TOOL {role}]->(:Tool)-[:HAS_FLAG]->(:Flag)` and `(:Step)-[:REQUIRES_FLAG {documented_syntax, line_no}]->(:Flag)` bind prose instructions directly to live CLI flag contracts.
- `(:Step)-[:EXEMPLIFIED_BY]->(:Example)` grounds steps in runnable commands.
- `(:Step)-[:GROUNDED_IN {weight, verified_at}]->(:TraceRun)` links expected outcomes (`PASS`/`FAIL`) to observed execution traces.
- `(:Step)-[:ASSERTS]->(:Claim)` and `(:Claim)-[:SUPERSEDES {at}]->(:Claim)` track bi-temporal validity (`valid_from`/`valid_to`) vs agent belief (`recorded_at`/`closed_at`).
- `(:Step)-[:CONFLICTS_WITH {reason, severity}]->(:Step)` flags cross-skill rule contradictions.

### Empirical Benchmark Results (Verbatim from `results/benchmark_table.md`)

# SkillLedger Benchmark Results (Deterministic Relate v1.6.0 Run)

- **Tasks evaluated**: 30 (25 multi-hop + 5 single-step edge cases)
- **Fault audit scenarios**: 15 (TP=10, FP=0, FN=0, TN=5)
- **Embedding model**: `BAAI/bge-small-en-v1.5` (384-d local CPU ONNX, zero paid API keys)

| Strategy | Avg Prompt Tokens | Token Savings vs Flat | Prerequisite Closure Recall (%) | Drift / Contradiction F1 (%) | Avg Query Latency (ms) |
|---|---:|---:|---:|---:|---:|
| A. Flat Whole-Skill Markdown Injection | 2808.0 | 0.0% | 100.0% | 0.0% | 0.0 |
| B. Vector-Only Top-k Retrieval (k=4, no graph) | 416.8 | 85.16% | 63.34% | 0.0% | 0.71 |
| C. SkillLedger Hybrid RRF + DEPENDS_ON*0..5 + Topo Sort + Audit | 789.6 | 71.88% | 100.0% | 100.0% | 3.51 |

## Honest Edge-Case Breakdown

| Subset | Tasks | Vector-Only Recall (%) | SkillLedger Recall (%) | Vector-Only Avg Tokens | SkillLedger Avg Tokens |
|---|---:|---:|---:|---:|---:|
| Single-step (0 prerequisites) | 5 | 100.0% | 100.0% | 396.2 | 594.0 |
| Multi-hop prerequisite chains | 25 | 56.0% | 100.0% | — | — |

> On single-step tasks with zero prerequisites, Vector-Only (k=4) matches SkillLedger recall without graph expansion; SkillLedger's graph closure primarily drives gains on multi-hop prerequisite chains and contract drift detection.

### Challenges We Ran Into
- **Relate v1.6.0 Python vs WASM Transaction & Syntax Guardrails**: Verified via live smoke testing that `relate-db==1.6.0` uses DB-API `conn.autocommit = False` + `conn.rollback()` (rather than `begin_transaction()`), whereas `@relate/relate-wasm@1.6.0` exposes `db.begin()` / `db.rollback()` and requires serializing all `execute()` calls on a single promise chain to avoid Rust `RefCell` borrow traps.
- **Step-Level vs Skill-Level Undocumented Flag Audits**: Our initial `q02` query checked `UNDOCUMENTED_REQUIRED_FLAG` at the skill level, missing 2 ground-truth step-level omissions (`88.89%` F1). Scoping the `NOT EXISTS` check to each step lifted fault detection to `100.0%` F1 (`TP=10, FP=0, FN=0, TN=5`).
- **Relate `--safe` + Fulltext Rules**: Fulltext `SEARCH` requires non-empty sanitized queries and places `WHERE` clauses *after* `SCORE AS`, and every `CALL { ... }` subquery branch must include explicit `LIMIT` to pass `--safe`.

### Honest Limits
- Relate loads the entire `.rl` store into RAM on startup and enforces one writer per store; SkillLedger targets repository/team skill & tool ledgers rather than massive document lakes.
- Token counts use a static `max(1, round(len(text) / 4))` estimator.
- Drift and contradiction rules operate over ingested `tools.json`, `skills/*.md`, and `traces.jsonl` contracts; undocumented side effects outside those artifacts are not inferred.
- On 5/30 single-step benchmark tasks with zero prerequisites, Vector-Only (`k=4`) achieves the same `100.0%` recall with fewer tokens (`396.2` vs `594.0`).

### Relate Capabilities, Third-Party Tools & AI Disclosure
- **Relate Capabilities**: Single-file `.rl` Parquet+WAL store, `relate clone` compaction & JSON snapshot export (`data/json_export`), Cypher 25 `IS UNIQUE` constraints, range indexes, 384-d `VECTOR INDEX` with inline `WITH [st.deprecated]`, `FULLTEXT INDEX`, `SEARCH` + `CALL { ... UNION ALL ... }` RRF, bounded `*0..5` / `*1..4` traversals, `--read-only --safe`, `--mode envelope`, `EXPLAIN` / `PROFILE`, `conn.classify()`, transactional rollback, `relate serve --mcp stdio --read-only --safe`, and `@relate/relate-wasm`.
- **Third-Party Libraries**: `relate-db==1.6.0`, `fastembed==0.9.1` (`BAAI/bge-small-en-v1.5`), `networkx==3.7`, `pytest==9.2.0`, `@relate/relate-wasm@1.6.0`, `cytoscape`, `react`, `vite`, `tailwindcss`, `lucide-react`.
- **AI Disclosure**: Built with AI coding agent assistance (Antigravity multi-agent swarm running Gemini models) with all schema, queries, parity tests, write guards, SHA-256 invariance checks, and benchmarks verified live against Relate v1.6.0. Zero Relate/Neo4j logos or mascots were modified or included.

---

## 2. Timed 1:50 Screen-Share Video Script

**Setup before hitting Record**:
- Terminal 1 open at repo root (`D:\neo4j hackathon`), font size 15pt.
- Browser open to `http://localhost:4173` (from `cd web && npm run preview -- --port 4173`) showing SkillLedger WASM Ready (`286 nodes · 500 rels`).

### 0:00 – 0:20 | Concrete Failure Hook
- **On screen**: Terminal running a quick failure demo or showing `data/corpus/skills/relate-cypher25-search.md` line 223 (`--mode=envelope`) vs live Relate CLI exit code 2:
  ```powershell
  relate --database data/skillledger.rl --read-only --safe --mode=envelope "MATCH (s:Skill) RETURN s.id LIMIT 3"
  ```
- **Voiceover**:
  > "AI coding agents learn CLI tools from flat Markdown skills. Stuffing whole files wastes 2,800 tokens per task, flat vector search drops prerequisite safety gates, and stale docs still prescribe `--mode=envelope`, which Relate v1.6.0 rejects with exit code 2. SkillLedger compiles Markdown skills, live CLI flag schemas, and execution traces into one committed `.rl` graph."

### 0:20 – 0:45 | WASM Task Subgraph + Token Delta + PROFILE
- **Click**: Browser Tab **1. Task Subgraph Loader**. Select sample task *"Run Cypher 25 vector and fulltext search safely in Relate"* (or *"Migrate Relate store safely over MCP"*). Point to the Cytoscape DAG and the **Token Budget Comparison Bar** (~72% token reduction vs flat Markdown) and topologically ordered steps.
- **Click**: Top-right **Show Live Cypher** button to reveal the exact `q01_task_subgraph.cypher` query, `$params`, and sub-millisecond/low-ms `elapsed_ms`.
- **Voiceover**:
  > "Here is the zero-install `@relate/relate-wasm` explorer running completely offline in the browser—286 nodes and 500 relationships hydrated client-side. Running `q01` fuses 384-d vector search and fulltext via RRF and walks `DEPENDS_ON*0..5` to pull every prerequisite safety step while cutting prompt tokens by 71.9% on average. Every view exposes the exact live Cypher query and latency."

### 0:45 – 1:15 | Drift Audit + Rolled-Back What-If + SHA-256 Badge
- **Click**: Tab **2. Drift & Contradictions**. Show the highlighted graph + table catching `FLAG_DRIFT` (`--mode=envelope` at line 223, `db.index.vector.queryNodes`), `UNDOCUMENTED_REQUIRED_FLAG` (`--database` omitted on `relate-serve` / `relate-info`), `CONTRADICTION_DRIFT` (`PASS` steps failing in `TraceRun`), and cross-skill `CONFLICTS_WITH` pairs.
- **Click**: Tab **3. What-If Simulator**. Pick `relate-query--mode` or `docker--build-no-cache` and click **Simulate Removal**. Point to `DIRECT_PATCH_REQUIRED` (red) vs `TRANSITIVE_REVIEW` (amber) AND the unchanged SHA-256 badge (`db.begin()` -> mutate -> `q05` -> `db.rollback()`).
- **Voiceover**:
  > "Tab 2 runs `q02`–`q04` to surface syntax drift, undocumented required flags, and `PASS`-to-`FAIL` trace contradictions with exact line numbers and downstream impact. Tab 3 simulates removing a live CLI flag inside a rolled-back Relate transaction—showing direct patches versus transitive reviews while proving the store hash stays identical."

### 1:15 – 1:35 | Safe Read-Only CLI, MCP & Write Guard
- **Click**: Tab **4. Cypher Console & Time-Travel** -> click **Try Breaking Read-Only Guard** (`MATCH (n) DETACH DELETE n`), showing instant rejection; briefly show the Bi-Temporal Time-Travel date `2026-11-20` (`actually_valid_on` vs `agent_believed_on`).
- **Switch to Terminal**: Run live native CLI parity + MCP check:
  ```powershell
  relate --database data/skillledger.rl --read-only --safe --mode table "MATCH (n) RETURN labels(n)[0] AS label, count(*) AS count ORDER BY count DESC LIMIT 10"
  .venv\Scripts\python.exe -m skillledger whatif docker--build-no-cache
  ```
- **Voiceover**:
  > "The browser console enforces a 3-stage read-only guard blocking writes via regex, `classify()`, and `EXPLAIN` plans. In the terminal, the exact same `.rl` file serves native Relate CLI queries, Python `whatif` rollbacks, and `.mcp.json` safe read-only stdio MCP (`get_schema` and `read_cypher` pass; writes are refused)."

### 1:35 – 1:50 | Empirical Benchmark & `make verify`
- **Switch to Terminal**: Display `results/benchmark_table.md` and run `pytest`:
  ```powershell
  Get-Content results/benchmark_table.md
  .venv\Scripts\python.exe -m pytest -v tests/
  ```
- **Voiceover**:
  > "Across 30 tasks and 15 fault scenarios, SkillLedger cuts tokens by 71.88%, lifts multi-hop prerequisite recall from 56% to 100%, and hits 100% drift F1—while honestly reporting single-step tasks where vector search ties. All 5 verification gates pass green. Thank you!"
