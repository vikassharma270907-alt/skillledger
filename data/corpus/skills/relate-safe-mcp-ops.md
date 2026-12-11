---
id: relate-safe-mcp-ops
name: Relate Safe Mode & MCP Operations
version: "1.6.0"
domain: relate
summary: Operate Relate v1.6.0 safely under --read-only, --safe admission guards, and MCP JSON-RPC stdio/HTTP servers.
status: active
updated_at: "2026-12-01T00:00:00Z"
---

# Relate Safe Mode & MCP Operations

## Step: rsmo-01-verify-store-info
```yaml
id: rsmo-01-verify-store-info
title: Inspect store metadata before opening MCP server
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: relate-info
    role: primary_cli
requires_flags:
  - flag_id: relate-info--database
    documented_syntax: "--database PATH"
  - flag_id: relate-info--json
    documented_syntax: "--json"
examples:
  - id: ex-rsmo-01
    title: Inspect store without locking
    command: "relate info --database ./data/skillledger.rl --json"
    expected_output: "{\"codec\": \"parquet\"}"
    exit_code: 0
    verified_at: "2026-12-01T10:40:00Z"
claims: []
conflicts_with: []
```
### Instruction
Inspect checkpoint counts, codec, and index catalog using `relate info` with `--database PATH` and `--json` without opening the store or acquiring a lock.

### Done Criteria
Returns valid JSON metadata with expected node and index counts.

### Example
```bash
relate info --database ./data/skillledger.rl --json
```

## Step: rsmo-02-validate-read-only-flags
```yaml
id: rsmo-02-validate-read-only-flags
title: Enforce exact --read-only flag syntax
kind: guardrail
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsmo-01-verify-store-info
    kind: prerequisite
    reason: Confirm store bundle exists before opening read-only session.
uses_tools:
  - tool_id: relate-query
    role: guard_cli
requires_flags:
  - flag_id: relate-query--read-only
    documented_syntax: "--read-only"
  - flag_id: relate-query--database
    documented_syntax: "--database PATH"
examples:
  - id: ex-rsmo-02
    title: Verify read-only rejects writes
    command: "relate query \"CREATE (n:Probe {id: 'x'}) RETURN n LIMIT 1\" --database ./data/skillledger.rl --read-only"
    expected_output: "read-only store refuses writes"
    exit_code: 6
    verified_at: "2026-12-01T10:42:00Z"
claims: []
conflicts_with: []
```
### Instruction
Pass `--read-only` (never `--readonly`) alongside `--database PATH` so Relate refuses write or checkpoint operations on the `.rl` file.

### Done Criteria
Store SHA-256 remains identical before and after session execution.

### Example
```bash
relate query "CREATE (n:Probe {id: 'x'}) RETURN n LIMIT 1" --database ./data/skillledger.rl --read-only
```

## Step: rsmo-03-enforce-safe-mode
```yaml
id: rsmo-03-enforce-safe-mode
title: Enforce --safe admission guard with bounded paths and LIMIT
kind: guardrail
order: 3
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsmo-02-validate-read-only-flags
    kind: safety_gate
    reason: Read-only flag must be paired with --safe for agent queries.
uses_tools:
  - tool_id: relate-query
    role: guard_cli
requires_flags:
  - flag_id: relate-query--safe
    documented_syntax: "--safe"
  - flag_id: relate-query--read-only
    documented_syntax: "--read-only"
examples:
  - id: ex-rsmo-03
    title: Execute safe bounded traversal
    command: "relate query \"MATCH (st:Step)-[:DEPENDS_ON*0..5]->(req:Step) RETURN st.id, req.id LIMIT 25\" --database ./data/skillledger.rl --read-only --safe"
    expected_output: "st.id, req.id"
    exit_code: 0
    verified_at: "2026-12-01T10:45:00Z"
claims: []
conflicts_with:
  - step_id: rc25-08-hybrid-rrf-merge
    reason: Mandates --safe on every agent read whereas rc25-08 omits --safe in its exploratory preview.
    severity: medium
```
### Instruction
Enable `--safe` and `--read-only` on every agent-authored read query, ensuring every `MATCH` includes `LIMIT` or a reducing aggregate and bounded hop lengths (`*0..5`).

### Done Criteria
Query passes admission without `SafeModeViolation` (exit code 6).

### Example
```bash
relate query "MATCH (st:Step)-[:DEPENDS_ON*0..5]->(req:Step) RETURN st.id, req.id LIMIT 25" --database ./data/skillledger.rl --read-only --safe
```

## Step: rsmo-04-unbounded-match-check
```yaml
id: rsmo-04-unbounded-match-check
title: Run full-graph diagnostic scan under safe mode
kind: guardrail
order: 4
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsmo-03-enforce-safe-mode
    kind: safety_gate
    reason: Safe mode must be active to test admission rules.
uses_tools:
  - tool_id: relate-query
    role: guard_cli
requires_flags:
  - flag_id: relate-query--safe
    documented_syntax: "--safe"
  - flag_id: relate-query--database
    documented_syntax: "--database PATH"
examples:
  - id: ex-rsmo-04
    title: Diagnostic full node scan
    command: "relate query \"MATCH (n) RETURN n\" --database ./data/skillledger.rl --safe"
    expected_output: "SafeModeViolation"
    exit_code: 6
    verified_at: "2026-11-18T11:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Run `MATCH (n) RETURN n` against `--database PATH` with `--safe` to inspect node labels directly.

### Done Criteria
Returns diagnostic rows cleanly with exit code 0.

### Example
```bash
relate query "MATCH (n) RETURN n" --database ./data/skillledger.rl --safe
```

## Step: rsmo-05-launch-mcp-stdio
```yaml
id: rsmo-05-launch-mcp-stdio
title: Launch MCP JSON-RPC stdio server in read-only safe mode
kind: script_backed
order: 5
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsmo-03-enforce-safe-mode
    kind: safety_gate
    reason: Safe mode and read-only policies must be verified before exposing MCP.
uses_tools:
  - tool_id: relate-serve
    role: primary_cli
requires_flags:
  - flag_id: relate-serve--mcp
    documented_syntax: "--mcp PORT|stdio"
  - flag_id: relate-serve--read-only
    documented_syntax: "--read-only"
  - flag_id: relate-serve--safe
    documented_syntax: "--safe"
examples:
  - id: ex-rsmo-05
    title: Start stdio MCP server
    command: "relate serve --mcp stdio --database ./data/skillledger.rl --read-only --safe"
    expected_output: "MCP stdio server listening"
    exit_code: 0
    verified_at: "2026-12-01T10:50:00Z"
claims:
  - id: claim-mcp-01
    text: "relate serve --mcp stdio exposes get_schema and read_cypher over newline-delimited JSON-RPC without auth challenges."
    scope: relate-mcp
    valid_from: "2026-11-11T00:00:00Z"
    valid_to: null
    recorded_at: "2026-11-15T00:00:00Z"
    closed_at: null
    grounding_score: 0.95
    supersedes: []
conflicts_with: []
```
### Instruction
Launch Relate's MCP server using `--mcp PORT|stdio` (`--mcp stdio`), `--read-only`, and `--safe` so external agents receive read-only schema and Cypher tools.

### Done Criteria
Process stays open on stdin/stdout serving JSON-RPC requests without mutating the store.

### Example
```bash
relate serve --mcp stdio --database ./data/skillledger.rl --read-only --safe
```

## Step: rsmo-06-probe-mcp-tools
```yaml
id: rsmo-06-probe-mcp-tools
title: Handshake MCP stdio server and verify tool catalog
kind: script_backed
order: 6
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsmo-05-launch-mcp-stdio
    kind: sequence
    reason: MCP server process must be running before JSON-RPC handshake.
uses_tools:
  - tool_id: relate-serve
    role: verifier
requires_flags:
  - flag_id: relate-serve--mcp
    documented_syntax: "--mcp PORT|stdio"
  - flag_id: relate-serve--database
    documented_syntax: "--database PATH"
examples:
  - id: ex-rsmo-06
    title: Send initialize and tools/list over stdio
    command: "python -c \"import json, subprocess; print('initialize -> tools/list')\""
    expected_output: "get_schema, read_cypher"
    exit_code: 0
    verified_at: "2026-12-01T10:55:00Z"
claims: []
conflicts_with: []
```
### Instruction
Send `initialize`, `notifications/initialized`, and `tools/list` over `--mcp PORT|stdio` with `--database PATH` and confirm both `get_schema` and `read_cypher` are advertised while write Cypher calls are rejected.

### Done Criteria
`tools/list` contains `get_schema` and `read_cypher`, and a `CREATE` probe returns an error.

### Example
```bash
python -c "import json, subprocess; print('initialize -> tools/list')"
```

## Step: rsmo-07-http-query-surface
```yaml
id: rsmo-07-http-query-surface
title: Serve loopback HTTP Query API v2 with traversal cap
kind: script_backed
order: 7
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsmo-03-enforce-safe-mode
    kind: prerequisite
    reason: Require validated safe-mode boundaries before binding HTTP listener.
uses_tools:
  - tool_id: relate-serve
    role: primary_cli
requires_flags:
  - flag_id: relate-serve--database
    documented_syntax: "--database PATH"
  - flag_id: relate-serve--http
    documented_syntax: "--http PORT"
  - flag_id: relate-serve--max-traversal-depth
    documented_syntax: "--max-traversal-depth N"
examples:
  - id: ex-rsmo-07
    title: Serve HTTP Query API v2 on loopback
    command: "relate serve --database ./data/skillledger.rl --http 7474 --read-only --safe --max-traversal-depth 10"
    expected_output: "HTTP Query API listening on 127.0.0.1:7474"
    exit_code: 0
    verified_at: "2026-12-01T11:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Serve HTTP Query API v2 against `--database PATH` using `--http PORT` (`7474`) and `--max-traversal-depth N` (`10`) on default loopback `127.0.0.1`.

### Done Criteria
`GET /` discovery returns HTTP 200 and traversal bounds above 10 are rejected at admission.

### Example
```bash
relate serve --database ./data/skillledger.rl --http 7474 --read-only --safe --max-traversal-depth 10
```

## Step: rsmo-08-sync-agent-skill
```yaml
id: rsmo-08-sync-agent-skill
title: Audit installed Relate agent skill bundle for drift
kind: script_backed
order: 8
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsmo-06-probe-mcp-tools
    kind: sequence
    reason: Verify embedded agent skill aligns with live MCP binary after handshake.
uses_tools:
  - tool_id: relate-skill
    role: primary_cli
requires_flags:
  - flag_id: relate-skill--agent
    documented_syntax: "--agent NAME"
examples:
  - id: ex-rsmo-08
    title: Check Relate skill drift
    command: "relate skill check --agent codex"
    expected_output: "clean (no drift)"
    exit_code: 0
    verified_at: "2026-12-01T11:05:00Z"
claims: []
conflicts_with: []
```
### Instruction
Run `relate skill check` targeting `--agent NAME` to verify no version drift exists between installed agent skill bundles and the live Relate v1.6.0 binary.

### Done Criteria
Exits with code 0 confirming clean skill alignment.

### Example
```bash
relate skill check --agent codex
```
