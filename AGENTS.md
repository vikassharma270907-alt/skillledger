# SkillLedger — Relate v1.6.0 Technical Invariants & Agent Engineering Rules

1. **File Extension & Compaction**:
   - ALWAYS use `.rl` (e.g., `data/skillledger.rl`), NEVER `.cl`.
   - Build into a temporary `.rl` file, then compact into `data/skillledger.rl` via `relate clone ./tmp_build.rl ./data/skillledger.rl`, and write its SHA-256 to `data/MANIFEST.sha256`.

2. **Cypher 25 Only**:
   - NEVER use `CYPHER 5`, `apoc.*`, `gds.*`, `db.index.vector.createNodeIndex`, or deprecated `db.index.vector.queryNodes` / `db.index.fulltext.queryNodes`.
   - Use `CALL db.schema.visualization()` / `CALL db.schema.nodeTypeProperties()` for schema introspection, and `networkx` in Python for topological sorting.

3. **Vector & Fulltext Index DDL**:
   - Vector index with inline filter property:
     `CREATE VECTOR INDEX step_embedding IF NOT EXISTS FOR (st:Step) ON (st.embedding) WITH [st.deprecated] OPTIONS {indexConfig: {\`vector.dimensions\`: 384, \`vector.similarity_function\`: 'cosine'}}`
   - Fulltext index:
     `CREATE FULLTEXT INDEX step_fulltext IF NOT EXISTS FOR (st:Step) ON EACH [st.title, st.instruction, st.done_criteria] OPTIONS {indexConfig: {\`fulltext.analyzer\`: 'standard-no-stop-words'}}`
   - Store vectors inside Cypher using `vector($emb, 384, FLOAT32)` (Python `relate.Vector` has no constructor).

4. **SEARCH Clause Syntax**:
   - Vector search: `MATCH (st:Step) SEARCH st IN (VECTOR INDEX step_embedding FOR $q_vec WHERE st.deprecated = false LIMIT $k) SCORE AS v_score`
   - Fulltext search: `MATCH (st:Step) SEARCH st IN (FULLTEXT INDEX step_fulltext FOR $q_text LIMIT $k) SCORE AS f_score WHERE st.deprecated = false` (NOTE: `WHERE` goes AFTER fulltext `SEARCH`, never inside it. `LIMIT` and `SCORE AS` are mandatory.)
   - Note: `vector.similarity.cosine` returns `0.0..1.0` (`0.5` = orthogonal).

5. **Safe Mode & CLI Flags**:
   - Every read query MUST include `LIMIT` (or aggregation like `count(*)`) and bounded variable-length paths (`*0..5` or `*1..4`) to pass `--safe`.
   - NEVER use `=` on CLI flags (`--mode envelope`, NOT `--mode=envelope`). Only `--read-only=live` uses attached `=`.
   - Exit codes: `0` ok, `1` fatal/runtime, `2` usage, `5` locked store/conflict, `6` validation/SafeModeViolation, `7` timeout.

6. **Concurrency & Locking**:
   - `.rl` allows only one writer at a time; never open writable from two processes concurrently.
   - Python `relate.connect()` connections have thread affinity; keep each connection on its creating thread.
   - For What-If simulation in Python: copy `data/skillledger.rl` to a `tempfile.TemporaryDirectory()` scratch file, open writable, call `conn.begin_transaction()`, mutate `SET f.live_status = 'removed'`, run `q05`, call `conn.rollback_transaction()` in `finally`, and assert the source `.rl` SHA-256 is unchanged.

7. **Browser WASM Safety (`@relate/relate-wasm`)**:
   - Pass explicit Vite asset URL to `init(wasmUrl)` (`import wasmUrl from "@relate/relate-wasm/relate_bg.wasm?url"`).
   - Serialize ALL `db.execute(cypher, paramsJson)` calls through a single module-level tail-promise queue so Rust `RefCell` never panics with `"recursive use of an object detected"`.
   - Catch traps via `import { isWasmTrap } from "@relate/relate-wasm/trap.js"` and reinitialize cleanly if trapped.
   - Guard console queries with BOTH write-keyword regex blocking AND `EXPLAIN <cypher>` plan inspection rejecting write operators.

8. **Zero Paid API Keys & Honest Benchmarking**:
   - Never require any paid API keys. Use `fastembed` (`BAAI/bge-small-en-v1.5`, 384-d CPU ONNX) locally and export precomputed embeddings into `web/public/seed_bundle.json`.
   - Never fabricate benchmark numbers or test results; compute everything deterministically in `benchmarks/run_benchmark.py` and write to `results/`.
   - Never modify or include any edited Neo4j/Relate logos or mascots.
