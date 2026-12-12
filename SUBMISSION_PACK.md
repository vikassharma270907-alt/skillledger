# SkillLedger Devpost submission and 1:50 demo

## Inspiration

Coding agents learn command-line tools from Markdown skill files. Sending whole files consumes context, while retrieving individual steps can lose safety prerequisites. Instructions can also outlive the flags and execution outcomes they describe. We wanted a maintainer to see which instruction drifted, which downstream steps depend on it, and what evidence supports the finding.

## What it does

SkillLedger compiles Markdown steps, CLI flag contracts and execution trace records into a compact Relate `.rl` graph. Ask for a coding task to get a dependency-ordered context packet. Audit a skill to find changed flags, missing documentation, contradictory traces and evidence gaps. Preview a flag removal to see which steps need direct patches or downstream review, then roll back the simulation.

The browser explorer runs the graph locally through Relate WASM, without a sign-in or paid API key. A Python CLI, the native Relate CLI and a read-only Relate MCP server offer terminal and agent access.

## How we built it

Relate ingests eight Markdown skills and contracts for Relate, Git, Docker, Pytest and FastAPI/Uvicorn. The compacted store has 286 nodes and 500 relationships. A SHA-256 manifest identifies the precise native store used for verification. The browser loads a bundled export of its schema, graph, query files and vectors into a separate in-memory Relate WASM database.

- `HAS_STEP` and `DEPENDS_ON` connect skills and prerequisites, supplying the bounded traversal for hybrid vector and full-text recall.
- `REQUIRES_FLAG` connects documented syntax and line numbers to tool flag contracts.
- `GROUNDED_IN` links steps to `TraceRun` records so an audit can compare expected outcomes with trace outcomes.
- `ASSERTS` and `SUPERSEDES` capture when a claim was valid and when the correction became known.

The Python engine uses NetworkX to topologically order recalled steps. A static Vite, React and TypeScript explorer uses Cytoscape to render the dependency and impact graphs. The [query files](skillledger/queries/) and [verification receipts](results/) are included in the repository.

## Empirical results

<!-- benchmark:start -->

# SkillLedger Benchmark Results (Deterministic Relate v1.6.0 Run)

- **Tasks evaluated**: 30 (25 multi-hop + 5 single-step edge cases)
- **Fault audit scenarios**: 15 (TP=10, FP=0, FN=0, TN=5)
- **Embedding model**: `BAAI/bge-small-en-v1.5` (384-d local CPU ONNX, zero paid API keys)

| Strategy | Avg Prompt Tokens | Token Savings vs Flat | Prerequisite Closure Recall (%) | Drift / Contradiction F1 (%) | Avg Query Latency (ms) |
|---|---:|---:|---:|---:|---:|
| A. Flat Whole-Skill Markdown Injection | 2808.0 | 0.0% | 100.0% | 0.0% | 0.0 |
| B. Vector-Only Top-k Retrieval (k=4, no graph) | 416.8 | 85.16% | 63.34% | 0.0% | 1.21 |
| C. SkillLedger Hybrid RRF + DEPENDS_ON*0..5 + Topo Sort + Audit | 813.6 | 71.03% | 100.0% | 100.0% | 6.27 |
| D. SkillLedger Hybrid RRF + DEPENDS_ON*0..5 + Topo Sort + TOON Packet | 531.3 | 81.08% | 100.0% | 100.0% | 6.51 |

## Honest Edge-Case Breakdown

| Subset | Tasks | Vector-Only Recall (%) | SkillLedger Recall (%) | Vector-Only Avg Tokens | SkillLedger Avg Tokens |
|---|---:|---:|---:|---:|---:|
| Single-step (0 prerequisites) | 5 | 100.0% | 100.0% | 396.2 | 594.0 |
| Multi-hop prerequisite chains | 25 | 56.0% | 100.0% | — | — |

> On single-step tasks with zero prerequisites, Vector-Only (k=4) matches SkillLedger recall without graph expansion; SkillLedger's graph closure primarily drives gains on multi-hop prerequisite chains and contract drift detection.

<!-- benchmark:end -->

## Challenges we ran into

The engine needed a stable ordering for mutually relevant steps. Combining vector and full-text rankings finds candidate steps, and a bounded dependency walk brings in their prerequisites before topological ordering.

The What-If feature needed an auditable rollback. The Python CLI mutates a scratch copy in a transaction, rolls it back and checks the source store hash. The browser runs the simulation through its serialized WASM execution queue and rolls back the transaction in memory.

## Honest limits

Token counts are estimates based on character counts. Benchmark results describe the 30 tasks and 15 fault scenarios in this repository. The audit compares the contracts and trace records in the bundled corpus. Production deployments would need to ingest their own contracts and traces. The browser uses precomputed vectors for published sample tasks and supports full-text search for custom keywords.

## Relate, third-party tools and AI disclosure

- Relate v1.6.0 provides `.rl` storage and compaction, Cypher 25 queries and indexing, bounded traversal, query plans, transactions and the read-only MCP server. The explorer uses `@relate/relate-wasm`.
- The Python pipeline uses FastEmbed for local embeddings when the model is available, NetworkX for dependency ordering and Pytest for verification. The browser uses Vite, TypeScript, React and Cytoscape.
- Antigravity/Gemini and OpenAI Codex assisted with implementation, testing and documentation. The benchmark table is generated from a local run. No Neo4j or Relate logos or mascots are included.

## Timed screen-share script

Before recording, run the verification suite and have the benchmark table and MCP receipt open. From the repo root, launch the production build locally and open `http://localhost:4173/`.

```powershell
.venv/Scripts/python.exe scripts/tasks.py verify
Set-Location web
npm run build
npm run preview -- --port 4173
```

### 0:00–0:20 | Show a broken instruction

In the browser, select **Skill Maintainer** and open **Drift & Audit**. Point to the finding for the old Relate output-mode syntax and show its source line. Point to one trace that contradicts a step marked PASS.

> Coding agents inherit stale commands from Markdown. SkillLedger connects each instruction to its flag contract, execution evidence and downstream steps. Here a stale spelling surfaced as a finding tied to the source.

### 0:20–0:45 | Recall the prerequisites

Open **Task Recall** and select the first task under **Published coding task profiles**. Point to the ordered steps, graph and token budget comparison. Open the **Live Cypher Inspector** and show the query and elapsed time.

> This query runs in the browser through Relate WASM. It ranks relevant steps with vector and full-text search and walks their prerequisite chains. The resulting context packet keeps those safety steps with the task.

### 0:45–1:10 | Preview a flag removal

Open **What-If**, select the Relate `--mode` flag for query and click **Simulate Removal**. Show the direct and transitive impact rows and the rollback evidence.

> The simulator removes the flag inside a transaction, walks the affected steps and rolls back. Direct users need a patch. Downstream steps need review.

### 1:10–1:35 | Show read-only access and claim history

Open **Console & Time**, click **Test Read-Only Guard (All 3 Stages)**, then pick `2026-11-20` in the bi-temporal audit and show the two outcomes. Run the native query from the repo root and display the MCP receipt.

```powershell
relate --database data/skillledger.rl --read-only --safe --mode table "MATCH (s:Skill) RETURN s.id AS skill LIMIT 8"
Get-Content results/mcp_check.txt
```

> The console rejects a mutation. Time-travel shows the difference between what was valid and what the agent could have known then. The native CLI and read-only MCP also query the local store.

### 1:35–1:50 | Show the benchmark

Show `results/benchmark_table.md` and point to the multi-hop results and the single-step control. Use the numbers in the current receipt when recording.

> In this corpus, graph recall recovered more prerequisites on multi-hop tasks while using less context than whole-skill injection. The single-step control tied on recall, with vector-only retrieval using fewer estimated tokens.
