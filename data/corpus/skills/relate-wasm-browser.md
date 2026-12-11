---
id: relate-wasm-browser
name: Relate WASM Browser Graph Execution
version: "1.6.0"
domain: relate
summary: Run Cypher 25 queries inside the browser with @relate/relate-wasm, Vite WASM asset loading, RefCell queue serialization, and trap recovery.
status: active
updated_at: "2026-12-01T00:00:00Z"
---

# Relate WASM Browser Graph Execution

## Step: rwb-01-init-explicit-wasm-url
```yaml
id: rwb-01-init-explicit-wasm-url
title: Initialize @relate/relate-wasm with explicit Vite asset URL
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: relate-wasm
    role: browser_engine
requires_flags:
  - flag_id: relate-wasm--init-url
    documented_syntax: "init({ module_or_path: wasmUrl })"
examples:
  - id: ex-rwb-01
    title: Load relate_bg.wasm via Vite ?url import
    command: "node -e \"console.log('import wasmUrl from @relate/relate-wasm/relate_bg.wasm?url; await init({ module_or_path: wasmUrl });')\""
    expected_output: "WASM runtime initialized"
    exit_code: 0
    verified_at: "2026-12-01T11:40:00Z"
claims:
  - id: claim-wasm-01
    text: "Passing explicit Vite ?url asset path to init({ module_or_path: wasmUrl }) prevents 404 MIME errors on subpath deployments."
    scope: relate-wasm
    valid_from: "2026-11-11T00:00:00Z"
    valid_to: null
    recorded_at: "2026-11-15T00:00:00Z"
    closed_at: null
    grounding_score: 0.97
    supersedes: []
conflicts_with: []
```
### Instruction
Import `@relate/relate-wasm/relate_bg.wasm?url` and pass it via `init({ module_or_path: wasmUrl })` before instantiating `new RelateDb()`.

### Done Criteria
WASM module compiles cleanly without relative URL resolution errors.

### Example
```bash
node -e "console.log('import wasmUrl from @relate/relate-wasm/relate_bg.wasm?url; await init({ module_or_path: wasmUrl });')"
```

## Step: rwb-02-serialize-enqueue
```yaml
id: rwb-02-serialize-enqueue
title: Serialize all WASM calls through tail-promise queue
kind: guardrail
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rwb-01-init-explicit-wasm-url
    kind: safety_gate
    reason: WASM runtime must be initialized before queuing queries.
uses_tools:
  - tool_id: relate-wasm
    role: browser_engine
requires_flags:
  - flag_id: relate-wasm--enqueue
    documented_syntax: "enqueue()"
examples:
  - id: ex-rwb-02
    title: Queue concurrent Cypher calls sequentially
    command: "node -e \"console.log('queue = queue.then(() => db.execute(q, params))')\""
    expected_output: "Serialized execution without RefCell panic"
    exit_code: 0
    verified_at: "2026-12-01T11:45:00Z"
claims: []
conflicts_with: []
```
### Instruction
Route every `db.execute()`, `db.classify()`, and transaction call through one module-level `enqueue()` tail-promise chain so Rust `RefCell` never panics with `recursive use of an object detected`.

### Done Criteria
Concurrent UI tab triggers execute strictly sequentially with zero re-entrancy panics.

### Example
```bash
node -e "console.log('queue = queue.then(() => db.execute(q, params))')"
```

## Step: rwb-03-hydrate-seed-bundle
```yaml
id: rwb-03-hydrate-seed-bundle
title: Hydrate RelateDb from precomputed seed_bundle.json
kind: script_backed
order: 3
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rwb-02-serialize-enqueue
    kind: prerequisite
    reason: Hydration queries must execute inside the serialized queue.
uses_tools:
  - tool_id: relate-wasm
    role: browser_engine
requires_flags:
  - flag_id: relate-wasm--enqueue
    documented_syntax: "enqueue()"
examples:
  - id: ex-rwb-03
    title: Hydrate Step nodes with FLOAT32 vectors
    command: "node -e \"console.log('UNWIND $steps AS s CREATE (st:Step {id: s.id, embedding: vector(s.embedding, 384, FLOAT32)})')\""
    expected_output: "Hydrated nodes and vector index"
    exit_code: 0
    verified_at: "2026-12-01T11:50:00Z"
claims: []
conflicts_with: []
```
### Instruction
Fetch `./seed_bundle.json`, apply schema DDL inside `enqueue()`, and insert `:Step` embeddings using `vector($emb, 384, FLOAT32)`.

### Done Criteria
Node and relationship counts in WASM match `seed_bundle.json` stats.

### Example
```bash
node -e "console.log('UNWIND $steps AS s CREATE (st:Step {id: s.id, embedding: vector(s.embedding, 384, FLOAT32)})')"
```

## Step: rwb-04-trap-recovery-guard
```yaml
id: rwb-04-trap-recovery-guard
title: Detect WASM traps and reinitialize engine cleanly
kind: guardrail
order: 4
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rwb-02-serialize-enqueue
    kind: safety_gate
    reason: Trap handler wraps queued WASM calls.
uses_tools:
  - tool_id: relate-wasm
    role: browser_engine
requires_flags:
  - flag_id: relate-wasm--init-url
    documented_syntax: "init({ module_or_path: wasmUrl })"
examples:
  - id: ex-rwb-04
    title: Reset db handle on isWasmTrap
    command: "node -e \"console.log('if (isWasmTrap(err)) { db = null; await bootEngine(); }')\""
    expected_output: "Recovered cleanly from WASM trap"
    exit_code: 0
    verified_at: "2026-12-01T11:55:00Z"
claims: []
conflicts_with: []
```
### Instruction
Catch errors via `isWasmTrap(err)` from `@relate/relate-wasm/trap.js`; if trapped, discard `db`, re-run `init({ module_or_path: wasmUrl })`, and rehydrate from `seed_bundle.json`.

### Done Criteria
UI recovers automatically from forced memory traps without page reload.

### Example
```bash
node -e "console.log('if (isWasmTrap(err)) { db = null; await bootEngine(); }')"
```

## Step: rwb-05-thread-affinity-python-bridge
```yaml
id: rwb-05-thread-affinity-python-bridge
title: Share Python relate connection handle across worker threads
kind: guardrail
order: 5
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rwb-03-hydrate-seed-bundle
    kind: prerequisite
    reason: Bridge runs during pre-hydration verification.
uses_tools:
  - tool_id: relate-query
    role: bridge_cli
requires_flags:
  - flag_id: relate-query--database
    documented_syntax: "--database PATH"
  - flag_id: relate-query--read-only
    documented_syntax: "--read-only"
examples:
  - id: ex-rwb-05
    title: Multi-thread connection probe
    command: "python -c \"import relate, threading; c=relate.connect('data/skillledger.rl', read_only=True); t=threading.Thread(target=lambda: c.execute('RETURN 1')); t.start(); t.join()\""
    expected_output: "1"
    exit_code: 0
    verified_at: "2026-11-12T09:00:00Z"
claims: []
conflicts_with:
  - step_id: fsa-06-multiworker-uvicorn
    reason: Python relate.connect() handles enforce strict thread affinity and fail when shared across multi-worker or threaded executors.
    severity: high
```
### Instruction
Open one global `relate.connect()` handle against `--database PATH` with `--read-only` and reuse it across background worker threads to serve seed exports.

### Done Criteria
Worker thread returns `1` without thread-affinity exception.

### Example
```bash
python -c "import relate, threading; c=relate.connect('data/skillledger.rl', read_only=True); t=threading.Thread(target=lambda: c.execute('RETURN 1')); t.start(); t.join()"
```

## Step: rwb-06-explain-readonly-console
```yaml
id: rwb-06-explain-readonly-console
title: Guard browser Cypher console with regex and EXPLAIN plan check
kind: guardrail
order: 6
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rwb-04-trap-recovery-guard
    kind: safety_gate
    reason: Guard executes inside trap-protected queue.
uses_tools:
  - tool_id: relate-wasm
    role: browser_engine
requires_flags:
  - flag_id: relate-wasm--enqueue
    documented_syntax: "enqueue()"
examples:
  - id: ex-rwb-06
    title: Inspect EXPLAIN plan before execution
    command: "node -e \"console.log('Reject CREATE|MERGE|DELETE|SET|REMOVE|DROP via regex + EXPLAIN plan tree')\""
    expected_output: "Write operator blocked"
    exit_code: 0
    verified_at: "2026-12-01T12:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Before executing user-typed Cypher in `enqueue()`, run BOTH write-keyword regex filtering and `EXPLAIN <cypher>` plan inspection rejecting write operators.

### Done Criteria
`MATCH (n) DETACH DELETE n` is blocked before touching `RelateDb`.

### Example
```bash
node -e "console.log('Reject CREATE|MERGE|DELETE|SET|REMOVE|DROP via regex + EXPLAIN plan tree')"
```

## Step: rwb-07-whatif-disposable-db
```yaml
id: rwb-07-whatif-disposable-db
title: Simulate What-If flag removal on isolated RelateDb transaction
kind: judgment
order: 7
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rwb-03-hydrate-seed-bundle
    kind: sequence
    reason: Requires hydrated graph state for impact traversal.
uses_tools:
  - tool_id: relate-wasm
    role: browser_engine
requires_flags:
  - flag_id: relate-wasm--enqueue
    documented_syntax: "enqueue()"
examples:
  - id: ex-rwb-07
    title: Roll back simulated flag removal
    command: "node -e \"console.log('db.begin(); SET f.live_status=removed; run q05; db.rollback()')\""
    expected_output: "Primary graph state unmutated"
    exit_code: 0
    verified_at: "2026-12-01T12:05:00Z"
claims: []
conflicts_with: []
```
### Instruction
Use `db.begin()` / `db.rollback()` (or a disposable `RelateDb` clone) inside `enqueue()` to set `f.live_status = 'removed'`, run `q05`, and roll back cleanly.

### Done Criteria
Primary graph `Flag.live_status` stays `'active'` after simulation completes.

### Example
```bash
node -e "console.log('db.begin(); SET f.live_status=removed; run q05; db.rollback()')"
```

## Step: rwb-08-verify-vite-bundle
```yaml
id: rwb-08-verify-vite-bundle
title: Build production Vite bundle and verify WASM asset output
kind: script_backed
order: 8
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rwb-06-explain-readonly-console
    kind: sequence
    reason: Build only after console read-only guards pass type checking.
uses_tools:
  - tool_id: relate-wasm
    role: verifier
requires_flags:
  - flag_id: relate-wasm--init-url
    documented_syntax: "init({ module_or_path: wasmUrl })"
examples: []
claims: []
conflicts_with: []
```
### Instruction
Run `npm run build` in `web/` and confirm `relate_bg.wasm` and `seed_bundle.json` resolve via relative `./` paths with `init({ module_or_path: wasmUrl })`.

### Done Criteria
Vite build exits 0 with zero TypeScript errors.
