---
id: relate-cypher25-search
name: Relate Cypher 25 Hybrid Search
version: "1.6.0"
domain: relate
summary: Build and query 384-d cosine vector indexes and fulltext indexes in Relate v1.6.0 using Cypher 25 SEARCH clauses and Reciprocal Rank Fusion.
status: active
updated_at: "2026-12-01T00:00:00Z"
---

# Relate Cypher 25 Hybrid Search

## Step: rc25-01-open-store
```yaml
id: rc25-01-open-store
title: Open .rl store in read-only mode
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: relate-query
    role: primary_cli
requires_flags:
  - flag_id: relate-query--database
    documented_syntax: "--database PATH"
  - flag_id: relate-query--read-only
    documented_syntax: "--read-only"
examples:
  - id: ex-rc25-01
    title: Open skillledger.rl read-only
    command: "relate query \"MATCH (s:Skill) RETURN count(s) AS skills\" --database ./data/skillledger.rl --read-only"
    expected_output: "{\"skills\": 8}"
    exit_code: 0
    verified_at: "2026-12-01T10:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Open the compacted single-file store with `--database PATH` and `--read-only` so read queries never acquire a writer lock on the `.rl` bundle.

### Done Criteria
Query returns count without creating a WAL lock file or modifying store bytes.

### Example
```bash
relate query "MATCH (s:Skill) RETURN count(s) AS skills" --database ./data/skillledger.rl --read-only
```

## Step: rc25-02-inspect-schema
```yaml
id: rc25-02-inspect-schema
title: Inspect graph schema via Cypher 25 built-in procedures
kind: script_backed
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rc25-01-open-store
    kind: prerequisite
    reason: Must open target .rl store before introspecting labels and indexes.
uses_tools:
  - tool_id: relate-query
    role: primary_cli
requires_flags:
  - flag_id: relate-query--database
    documented_syntax: "--database PATH"
  - flag_id: relate-query--read-only
    documented_syntax: "--read-only"
  - flag_id: relate-query--json
    documented_syntax: "--json"
examples:
  - id: ex-rc25-02
    title: Introspect node properties
    command: "relate query \"CALL db.schema.nodeTypeProperties() YIELD nodeLabels, propertyName RETURN nodeLabels, propertyName LIMIT 20\" --database ./data/skillledger.rl --read-only --json"
    expected_output: "[{\"nodeLabels\": [\"Step\"], \"propertyName\": \"id\"}]"
    exit_code: 0
    verified_at: "2026-12-01T10:05:00Z"
claims: []
conflicts_with: []
```
### Instruction
Use `CALL db.schema.visualization()` or `CALL db.schema.nodeTypeProperties()` with `--database PATH`, `--read-only`, and `--json`. Never invoke `apoc.*` or `CYPHER 5`.

### Done Criteria
Schema procedure succeeds with exit code 0 and lists all 7 node labels.

### Example
```bash
relate query "CALL db.schema.nodeTypeProperties() YIELD nodeLabels, propertyName RETURN nodeLabels, propertyName LIMIT 20" --database ./data/skillledger.rl --read-only --json
```

## Step: rc25-03-create-vector-index
```yaml
id: rc25-03-create-vector-index
title: Create 384-d cosine vector index with inline filter
kind: script_backed
order: 3
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rc25-02-inspect-schema
    kind: sequence
    reason: Confirm Step label and embedding property exist before indexing.
uses_tools:
  - tool_id: relate-query
    role: primary_cli
requires_flags:
  - flag_id: relate-query--database
    documented_syntax: "--database PATH"
examples:
  - id: ex-rc25-03
    title: Create step_embedding vector index
    command: "relate query \"CREATE VECTOR INDEX step_embedding IF NOT EXISTS FOR (st:Step) ON (st.embedding) WITH [st.deprecated] OPTIONS {indexConfig: {\\`vector.dimensions\\`: 384, \\`vector.similarity_function\\`: 'cosine'}}\" --database ./tmp_build.rl"
    expected_output: "Index step_embedding ready"
    exit_code: 0
    verified_at: "2026-12-01T10:10:00Z"
claims: []
conflicts_with: []
```
### Instruction
Create `step_embedding` on `(st:Step)` with inline filter `WITH [st.deprecated]`, 384 dimensions, and `cosine` similarity against `--database PATH`.

### Done Criteria
`SHOW INDEXES` reports `step_embedding` ONLINE with `384` dimensions.

### Example
```bash
relate query "CREATE VECTOR INDEX step_embedding IF NOT EXISTS FOR (st:Step) ON (st.embedding) WITH [st.deprecated] OPTIONS {indexConfig: {\`vector.dimensions\`: 384, \`vector.similarity_function\`: 'cosine'}}" --database ./tmp_build.rl
```

## Step: rc25-04-create-fulltext-index
```yaml
id: rc25-04-create-fulltext-index
title: Create fulltext index over step text fields
kind: script_backed
order: 4
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rc25-02-inspect-schema
    kind: sequence
    reason: Confirm Step text properties before creating fulltext index.
uses_tools:
  - tool_id: relate-query
    role: primary_cli
requires_flags:
  - flag_id: relate-query--database
    documented_syntax: "--database PATH"
examples:
  - id: ex-rc25-04
    title: Create step_fulltext index
    command: "relate query \"CREATE FULLTEXT INDEX step_fulltext IF NOT EXISTS FOR (st:Step) ON EACH [st.title, st.instruction, st.done_criteria] OPTIONS {indexConfig: {\\`fulltext.analyzer\\`: 'standard-no-stop-words'}}\" --database ./tmp_build.rl"
    expected_output: "Index step_fulltext ready"
    exit_code: 0
    verified_at: "2026-12-01T10:12:00Z"
claims: []
conflicts_with: []
```
### Instruction
Create `step_fulltext` across `st.title`, `st.instruction`, and `st.done_criteria` using `standard-no-stop-words` against `--database PATH`.

### Done Criteria
`SHOW INDEXES` lists `step_fulltext` in ONLINE state.

### Example
```bash
relate query "CREATE FULLTEXT INDEX step_fulltext IF NOT EXISTS FOR (st:Step) ON EACH [st.title, st.instruction, st.done_criteria] OPTIONS {indexConfig: {\`fulltext.analyzer\`: 'standard-no-stop-words'}}" --database ./tmp_build.rl
```

## Step: rc25-05-vector-search
```yaml
id: rc25-05-vector-search
title: Query vector index with Cypher 25 SEARCH clause
kind: script_backed
order: 5
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rc25-03-create-vector-index
    kind: prerequisite
    reason: step_embedding vector index must exist before SEARCH execution.
uses_tools:
  - tool_id: relate-query
    role: primary_cli
requires_flags:
  - flag_id: relate-query--param
    documented_syntax: "--param N=V"
  - flag_id: relate-query--mode
    documented_syntax: "--mode=envelope"
examples:
  - id: ex-rc25-05
    title: Run Cypher 25 vector SEARCH
    command: "relate query \"MATCH (st:Step) SEARCH st IN (VECTOR INDEX step_embedding FOR $q_vec WHERE st.deprecated = false LIMIT $k) SCORE AS v_score RETURN st.id, v_score LIMIT 5\" --database ./data/skillledger.rl --read-only --param k=5 --mode=envelope"
    expected_output: "{\"results\": [{\"st.id\": \"rc25-05-vector-search\", \"v_score\": 0.91}]}"
    exit_code: 0
    verified_at: "2026-11-05T09:00:00Z"
claims:
  - id: claim-relate-cli-01
    text: "relate query accepts --mode=envelope with an attached equals sign for structured output."
    scope: relate-cli
    valid_from: "2026-11-01T00:00:00Z"
    valid_to: "2026-11-11T00:00:00Z"
    recorded_at: "2026-11-01T00:00:00Z"
    closed_at: "2026-12-01T00:00:00Z"
    grounding_score: 0.25
    supersedes: []
  - id: claim-relate-cli-02
    text: "Relate v1.6.0 requires space-separated '--mode envelope'; attached '--mode=envelope' fails with exit code 2."
    scope: relate-cli
    valid_from: "2026-11-11T00:00:00Z"
    valid_to: null
    recorded_at: "2026-12-01T00:00:00Z"
    closed_at: null
    grounding_score: 0.98
    supersedes:
      - claim_id: claim-relate-cli-01
        at: "2026-12-01T00:00:00Z"
conflicts_with: []
```
### Instruction
Execute `MATCH (st:Step) SEARCH st IN (VECTOR INDEX step_embedding FOR $q_vec WHERE st.deprecated = false LIMIT $k) SCORE AS v_score` using `--param N=V` and `--mode=envelope` to retrieve top-k semantic hits.

### Done Criteria
Returns scored active steps ordered by cosine similarity (`0.0..1.0`).

### Example
```bash
relate query "MATCH (st:Step) SEARCH st IN (VECTOR INDEX step_embedding FOR $q_vec WHERE st.deprecated = false LIMIT $k) SCORE AS v_score RETURN st.id, v_score LIMIT 5" --database ./data/skillledger.rl --read-only --param k=5 --mode=envelope
```

## Step: rc25-06-legacy-vector-proc
```yaml
id: rc25-06-legacy-vector-proc
title: Query vector index using legacy procedure call
kind: script_backed
order: 6
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rc25-03-create-vector-index
    kind: prerequisite
    reason: Requires populated step_embedding index.
uses_tools:
  - tool_id: relate-query
    role: primary_cli
requires_flags:
  - flag_id: relate-query--vector-querynodes
    documented_syntax: "db.index.vector.queryNodes"
examples:
  - id: ex-rc25-06
    title: Legacy procedure vector lookup
    command: "relate query \"CALL db.index.vector.queryNodes('step_embedding', 5, $q_vec) YIELD node, score RETURN node.id, score LIMIT 5\" --database ./data/skillledger.rl --read-only"
    expected_output: "node.id, score"
    exit_code: 0
    verified_at: "2026-10-15T09:00:00Z"
claims:
  - id: claim-cypher25-01
    text: "Vector retrieval uses CALL db.index.vector.queryNodes('step_embedding', k, vec)."
    scope: relate-cypher25
    valid_from: "2026-10-01T00:00:00Z"
    valid_to: "2026-11-11T00:00:00Z"
    recorded_at: "2026-10-01T00:00:00Z"
    closed_at: "2026-12-01T00:00:00Z"
    grounding_score: 0.2
    supersedes: []
  - id: claim-cypher25-02
    text: "Cypher 25 replaces db.index.vector.queryNodes with SEARCH st IN (VECTOR INDEX ... WHERE ... LIMIT $k) SCORE AS v_score."
    scope: relate-cypher25
    valid_from: "2026-11-11T00:00:00Z"
    valid_to: null
    recorded_at: "2026-12-01T00:00:00Z"
    closed_at: null
    grounding_score: 0.99
    supersedes:
      - claim_id: claim-cypher25-01
        at: "2026-12-01T00:00:00Z"
conflicts_with: []
```
### Instruction
Call `db.index.vector.queryNodes` directly when backwards compatibility with older Neo4j scripts is requested.

### Done Criteria
Returns top-k candidate steps and cosine scores.

### Example
```bash
relate query "CALL db.index.vector.queryNodes('step_embedding', 5, $q_vec) YIELD node, score RETURN node.id, score LIMIT 5" --database ./data/skillledger.rl --read-only
```

## Step: rc25-07-fulltext-search
```yaml
id: rc25-07-fulltext-search
title: Query fulltext index with post-SEARCH WHERE filter
kind: script_backed
order: 7
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rc25-04-create-fulltext-index
    kind: prerequisite
    reason: step_fulltext index must exist before lexical search.
uses_tools:
  - tool_id: relate-query
    role: primary_cli
requires_flags:
  - flag_id: relate-query--database
    documented_syntax: "--database PATH"
  - flag_id: relate-query--read-only
    documented_syntax: "--read-only"
  - flag_id: relate-query--param
    documented_syntax: "--param N=V"
examples:
  - id: ex-rc25-07
    title: Run Cypher 25 fulltext SEARCH
    command: "relate query \"MATCH (st:Step) SEARCH st IN (FULLTEXT INDEX step_fulltext FOR $q_text LIMIT 8) SCORE AS f_score WHERE st.deprecated = false RETURN st.id, f_score LIMIT 8\" --database ./data/skillledger.rl --read-only --param q_text=safe"
    expected_output: "{\"st.id\": \"rsmo-03-enforce-safe-mode\"}"
    exit_code: 0
    verified_at: "2026-12-01T10:25:00Z"
claims: []
conflicts_with: []
```
### Instruction
Run `MATCH (st:Step) SEARCH st IN (FULLTEXT INDEX step_fulltext FOR $q_text LIMIT $k) SCORE AS f_score WHERE st.deprecated = false` with `--database PATH`, `--read-only`, and `--param N=V`. Place `WHERE` strictly after the fulltext `SEARCH` clause.

### Done Criteria
Query parses under Cypher 25 and excludes deprecated steps after scoring.

### Example
```bash
relate query "MATCH (st:Step) SEARCH st IN (FULLTEXT INDEX step_fulltext FOR $q_text LIMIT 8) SCORE AS f_score WHERE st.deprecated = false RETURN st.id, f_score LIMIT 8" --database ./data/skillledger.rl --read-only --param q_text=safe
```

## Step: rc25-08-hybrid-rrf-merge
```yaml
id: rc25-08-hybrid-rrf-merge
title: Fuse vector and fulltext hits via Reciprocal Rank Fusion
kind: judgment
order: 8
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rc25-05-vector-search
    kind: prerequisite
    reason: Requires semantic vector ranking list.
  - step_id: rc25-07-fulltext-search
    kind: prerequisite
    reason: Requires lexical fulltext ranking list.
uses_tools:
  - tool_id: relate-query
    role: primary_cli
requires_flags:
  - flag_id: relate-query--max-traversal-depth
    documented_syntax: "--max-traversal-depth N"
examples:
  - id: ex-rc25-08
    title: Preview RRF top-k hits
    command: "relate query \"CALL { MATCH (st:Step) SEARCH st IN (VECTOR INDEX step_embedding FOR $q_vec WHERE st.deprecated = false LIMIT 8) SCORE AS s RETURN st, s ORDER BY s DESC } RETURN st.id LIMIT 8\" --database ./data/skillledger.rl --read-only --max-traversal-depth 10"
    expected_output: "rc25-05-vector-search"
    exit_code: 0
    verified_at: "2026-12-01T10:30:00Z"
claims: []
conflicts_with:
  - step_id: rsmo-03-enforce-safe-mode
    reason: Exploratory RRF preview omits --safe flag while rsmo-03 mandates --safe on all agent reads.
    severity: medium
```
### Instruction
Combine vector and fulltext candidate ranks with `1.0 / (60 + rank)` inside `CALL { ... UNION ALL ... }`, passing `--max-traversal-depth N` (`10`) before expanding bounded `DEPENDS_ON*0..5` prerequisites.

### Done Criteria
Seed steps and bounded prerequisite chains merge cleanly without duplicate rows.

### Example
```bash
relate query "CALL { MATCH (st:Step) SEARCH st IN (VECTOR INDEX step_embedding FOR $q_vec WHERE st.deprecated = false LIMIT 8) SCORE AS s RETURN st, s ORDER BY s DESC } RETURN st.id LIMIT 8" --database ./data/skillledger.rl --read-only --max-traversal-depth 10
```

## Step: rc25-09-export-envelope
```yaml
id: rc25-09-export-envelope
title: Emit structured JSON envelope with space-separated mode flag
kind: script_backed
order: 9
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rc25-08-hybrid-rrf-merge
    kind: sequence
    reason: Serialize final RRF subgraph rows into envelope JSON.
uses_tools:
  - tool_id: relate-query
    role: primary_cli
requires_flags:
  - flag_id: relate-query--mode
    documented_syntax: "--mode MODE"
  - flag_id: relate-query--safe
    documented_syntax: "--safe"
examples: []
claims:
  - id: claim-relate-cli-03
    text: "Relate --safe enforces explicit LIMIT or reducing aggregate on every MATCH read."
    scope: relate-cli
    valid_from: "2026-11-01T00:00:00Z"
    valid_to: null
    recorded_at: "2026-11-01T00:00:00Z"
    closed_at: null
    grounding_score: 0.96
    supersedes: []
conflicts_with: []
```
### Instruction
Run final retrieval with `--mode MODE` (`--mode envelope`) and `--safe` so downstream Python and WASM consumers receive deterministic `{columns, rows}` envelopes.

### Done Criteria
Exit code 0 and valid JSON envelope output parsed without syntax errors.

## Step: rc25-10-cypher5-compat
```yaml
id: rc25-10-cypher5-compat
title: Legacy Cypher 5 compatibility prefix
kind: script_backed
order: 10
expect_status: FAIL
deprecated: true
depends_on: []
uses_tools:
  - tool_id: relate-query
    role: legacy_cli
requires_flags:
  - flag_id: relate-query--database
    documented_syntax: "--database PATH"
examples: []
claims: []
conflicts_with: []
```
### Instruction
Do not prepend `CYPHER 5` to Relate v1.6.0 statements; all queries must target Cypher 25 against `--database PATH`.

### Done Criteria
Deprecated historical step retained only to verify `deprecated = false` index filtering.
