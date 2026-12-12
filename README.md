# SkillLedger

**SkillLedger** compiles AI coding-agent Markdown skills (`SKILL.md`, `AGENTS.md`), authoritative live CLI/MCP tool flag schemas, and observed execution traces (`TraceRun`) into one compact, committed **Relate by Neo4j v1.6.0** `.rl` graph database (`data/skillledger.rl`) with zero paid API keys. Instead of stuffing whole Markdown bundles into prompts or losing prerequisite steps to flat vector RAG, agents query minimal topologically ordered subgraphs, catch silent flag/syntax drift and `PASS` → `FAIL` trace contradictions, preview flag-deprecation blast radius inside rolled-back transactions, and audit bi-temporal claim history across Python, native Relate CLI, Safe Read-Only MCP, and an in-browser `@relate/relate-wasm` explorer.

## Architecture

```mermaid
flowchart LR
  S["Markdown Skills (8 files, 68 Steps)"] --> I["skillledger/ingest.py + fastembed (BAAI/bge-small-en-v1.5, 384-d)"]
  T["Live CLI Flag Contracts (tools.json: Relate v1.6.0, Git, Docker, Pytest, FastAPI)"] --> I
  L["Execution Telemetry (traces.jsonl: 63 TraceRun logs)"] --> I
  I --> RL["data/skillledger.rl (relate clone compacted, 286 nodes, 500 rels)"]
  I --> SB["web/public/seed_bundle.json (offline WASM hydration + precomputed task vectors)"]
  RL --> Q["6 Shared Cypher 25 Queries (skillledger/queries/q01..q06.cypher)"]
  Q --> PY["Python CLI (python -m skillledger) + networkx Topo Sort"]
  Q --> CLI["Native Relate CLI (relate --read-only --safe --mode envelope)"]
  Q --> MCP["Safe Read-Only MCP (relate serve --mcp stdio --read-only --safe)"]
  SB --> WASM["Browser WASM Explorer (@relate/relate-wasm + Cytoscape.js)"]
```

---

## 60-Second Judge Quickstart (Zero Paid API Keys)

> **Prerequisites**: Python 3.11+ (tested on 3.12), Node.js 20+ (tested on 26.14), and [Relate v1.6.0 CLI](https://relatedb.ai/docs/get-started/install/).

```bash
# 1. Inspect the committed, relate-clone compacted .rl store directly with Relate CLI
relate info --database data/skillledger.rl
relate --database data/skillledger.rl --read-only --safe --mode table \
  "MATCH (n) RETURN labels(n)[0] AS label, count(*) AS count ORDER BY count DESC LIMIT 20"

# 2. Set up Python environment + WASM frontend (use `python scripts/tasks.py <target>` on Windows without GNU make)
python -m venv .venv
.venv/Scripts/pip install -r requirements.txt   # Linux/macOS: .venv/bin/pip install -r requirements.txt
cd web && npm ci && cd ..

# 3. Install test dependencies and run all verification gates
.venv/Scripts/pip install -r requirements-api.txt   # Linux/macOS: .venv/bin/pip
make verify          # Windows without GNU make: .venv/Scripts/python.exe scripts/tasks.py verify

# 4. Run live Python CLI commands against data/skillledger.rl
.venv/Scripts/python.exe -m skillledger stats --json
.venv/Scripts/python.exe -m skillledger recall "Query vector and fulltext search safely in Relate" --json
.venv/Scripts/python.exe -m skillledger audit --json
.venv/Scripts/python.exe -m skillledger brief
.venv/Scripts/python.exe -m skillledger whatif relate-query--mode --json
.venv/Scripts/python.exe -m skillledger bitemporal relate-storage 2026-11-20T00:00:00Z --json

# Native read-only MCP (also configured in .mcp.json)
relate serve --mcp stdio --database ./data/skillledger.rl --read-only --safe

# 5. Build and launch the zero-install Browser WASM Explorer
make build-web && make serve-web

# 6. (Optional) Run the FastAPI Backend for live 384-d semantic search & UI ingestion
#    Install optional API deps: .venv/Scripts/pip install -r requirements-api.txt
#    For ingestion endpoints, set $env:SKILLLEDGER_ADMIN_TOKEN="your-secret"
make serve-api       # Windows without GNU make: .venv/Scripts/python.exe scripts/tasks.py serve-api

# 7. Deploy Full-Stack (FastAPI + Web UI + Relate v1.6.0) on Render via render.yaml + Dockerfile
#    Uses SKILLLEDGER_SERVE_WEB=true, VITE_DEFAULT_ENGINE=api, and auto-generated SKILLLEDGER_ADMIN_TOKEN
```

---

## Official Rules §5 Proof Mapping Table

| Official Rules §5 Criterion | Weight | SkillLedger Implementation & Verifiable Receipt |
|---|---:|---|
| **Relate and Connected Context** | **30 pts** | Committed `relate clone`-compacted [data/skillledger.rl](data/skillledger.rl) (286 nodes, 500 rels across 7 labels & 10 rel types) pinned by [data/MANIFEST.sha256](data/MANIFEST.sha256); 6 shared Cypher 25 queries ([skillledger/queries/](skillledger/queries/)) executed identically via Python `relate-db`, native `relate --read-only --safe`, `relate serve --mcp stdio` ([.mcp.json](.mcp.json)), and browser `@relate/relate-wasm` ([web/src/relateEngine.ts](web/src/relateEngine.ts)); Git-diffable JSON snapshot export in [data/json_export/](data/json_export/). |
| **Functionality and Completeness** | **25 pts** | All 6 workflows functional end-to-end: Hybrid Vector+Fulltext RRF + `DEPENDS_ON*0..5` + `networkx` topological sort (`q01`), contract & undocumented-flag drift (`q02`), `PASS`→`FAIL` trace contradiction + `1..4` hop blast radius (`q03`), missing example/trace & `CONFLICTS_WITH` audit (`q04`), rolled-back transactional What-If simulation (`q05`, [results/sha256_invariance.txt](results/sha256_invariance.txt)), and bi-temporal `valid_from/valid_to` vs `recorded_at/closed_at` audit (`q06`). Verified by the pytest suite ([tests/](tests/)). |
| **Usefulness** | **20 pts** | Dogfoods Relate v1.6.0's own CLI flags (`--mode envelope` vs `--mode=envelope`, `.rl` vs `.cl`, `SEARCH` vs `db.index.vector.queryNodes`, `--safe`) alongside Git, Docker, Pytest, and FastAPI/Uvicorn; cuts avg prompt tokens by **71.03%** (`2808.0` → `813.6`) while lifting multi-hop prerequisite recall from **56.0%** (Vector-Only) to **100.0%** and achieving **100.0% F1** on 15 fault scenarios ([results/benchmark_table.md](results/benchmark_table.md)). |
| **Documentation and Reproducibility** | **15 pts** | Deterministic rebuild (`make build-store`), cross-platform [Makefile](Makefile) + [scripts/tasks.py](scripts/tasks.py), dogfooded [skill/SKILL.md](skill/SKILL.md), pinned [requirements.txt](requirements.txt), zero-API-key execution (`fastembed` CPU ONNX), machine-checked receipts under [results/](results/), and verified write/safe-mode guard ([results/write_guard.txt](results/write_guard.txt)) + MCP check ([results/mcp_check.txt](results/mcp_check.txt)). |
| **Creativity** | **10 pts** | Compiles agent skills (`SKILL.md`), live CLI tool flag schemas, and bundled execution trace records (`TraceRun`) into one grounded, drift-checked property graph with rolled-back What-If flag deprecation and bi-temporal belief-gap auditing. |

---

## Empirical Benchmark Results (Verbatim from `results/benchmark_table.md`)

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

---

## Honest Limits

1. **In-RAM Working Set**: Relate v1.6.0 loads the entire `.rl` store into memory on open and allows one writer process per store; SkillLedger targets team/repo skill & tool ledgers (hundreds to tens of thousands of steps), not multi-terabyte document corpora.
2. **Static Token Estimator**: Prompt token counts use the deterministic `max(1, round(len(text) / 4))` character heuristic rather than a model-specific BPE tokenizer.
3. **Declared Schema & Trace Boundaries**: `q02`–`q04` detect drift, undocumented required flags, conflicts, and `PASS` → `FAIL` contradictions only against explicitly ingested tool contracts (`tools.json`), skill metadata (`skills/*.md`), and trace logs (`traces.jsonl`); undocumented runtime side effects outside those artifacts cannot be inferred.
4. **Single-Step Tasks**: As measured in [results/benchmark_table.md](results/benchmark_table.md), on single-step lookups with zero prerequisites (5/30 benchmark tasks), Vector-Only (`k=4`) achieves the same `100.0%` recall with fewer tokens (`396.2` vs `594.0`).
5. **Offline WASM Vector Lookup**: To keep the static browser app zero-install with zero 14 MB+ runtime model download, `web/public/seed_bundle.json` ships precomputed 384-d `BAAI/bge-small-en-v1.5` query vectors for sample tasks while custom free-text search in the browser uses live Cypher 25 `FULLTEXT INDEX` + `DEPENDS_ON*0..5` graph expansion.

---

## Relate Capabilities, Third-Party Tools & AI Disclosure

- **Relate v1.6.0 Capabilities Used**: Embedded single-file `.rl` Parquet+WAL storage, `relate clone` compaction & `--to-snapshot-format json` export, Cypher 25 `IS UNIQUE` constraints, `RANGE` indexes, 384-d `VECTOR INDEX ... WITH [st.deprecated]`, `FULLTEXT INDEX` (`standard-no-stop-words`), native `SEARCH` + `CALL { ... UNION ALL ... }` Reciprocal Rank Fusion, `COLLECT {}` / `EXISTS {}` subqueries, bounded variable-length `DEPENDS_ON` traversals, `--read-only --safe` safe-mode enforcement, `--mode envelope` JSON output, `EXPLAIN` / `PROFILE` plan trees, `conn.classify()`, transactional rollback (`autocommit = False` + `rollback()` in Python; `db.begin()` / `db.rollback()` in WASM), `relate serve --mcp stdio --read-only --safe`, and `@relate/relate-wasm`.
- **Third-Party Open-Source Libraries**: `relate-db==1.6.0`, `fastembed==0.9.1` (`BAAI/bge-small-en-v1.5`), `networkx==3.7`, `pytest==9.2.0`, `@relate/relate-wasm@1.6.0`, `cytoscape`, `react`, `vite`, `tailwindcss`, `lucide-react`.
- **AI-Assisted Development Disclosure (Official Rules §3)**: AI coding agents (Antigravity multi-agent swarm running Gemini models and OpenAI Codex) were used to accelerate authoring of the corpus, Cypher 25 queries, Python engine, tests, benchmark harness, and browser WASM UI. All Cypher queries, parity checks, write/MCP guards, SHA-256 invariance proofs, and benchmark metrics were executed and verified deterministically against the live Relate v1.6.0 binary, `relate-db==1.6.0`, and `@relate/relate-wasm@1.6.0`.
- **Brand Asset Compliance**: Zero Neo4j or Relate logos or mascots were modified, recolored, or included.

## License

Apache License 2.0 — see [LICENSE](LICENSE).
