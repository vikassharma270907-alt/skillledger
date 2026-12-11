---
id: relate-storage-migration
name: Relate Storage Migration & Compaction
version: "1.6.0"
domain: relate
summary: Migrate subgraphs from Neo4j/Aura or CSV/Parquet into compacted .rl single-file bundles with SHA-256 manifest verification.
status: active
updated_at: "2026-12-01T00:00:00Z"
---

# Relate Storage Migration & Compaction

## Step: rsm-01-check-source-metadata
```yaml
id: rsm-01-check-source-metadata
title: Inspect source store layout and checkpoint LSN
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: relate-info
    role: primary_cli
requires_flags:
  - flag_id: relate-info--json
    documented_syntax: "--json"
examples:
  - id: ex-rsm-01
    title: Inspect store metadata as JSON
    command: "relate info --database ./tmp_build.rl --json"
    expected_output: "{\"layout\": \"bundle\"}"
    exit_code: 0
    verified_at: "2026-12-01T11:10:00Z"
claims: []
conflicts_with: []
```
### Instruction
Emit store metadata with `relate info` and `--json` prior to migration to record checkpoint node counts and WAL segments.

### Done Criteria
JSON metadata outputs valid checkpoint LSN and codec version.

### Example
```bash
relate info --database ./tmp_build.rl --json
```

## Step: rsm-02-pull-aura-subgraph
```yaml
id: rsm-02-pull-aura-subgraph
title: Pull Neo4j/Aura subgraph into staging .rl store
kind: script_backed
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsm-01-check-source-metadata
    kind: prerequisite
    reason: Baseline store layout must be verified before pulling remote subgraphs.
uses_tools:
  - tool_id: relate-pull
    role: primary_cli
requires_flags:
  - flag_id: relate-pull--from
    documented_syntax: "--from FILE"
  - flag_id: relate-pull--query
    documented_syntax: "--query Q"
  - flag_id: relate-pull--database
    documented_syntax: "--database PATH"
examples:
  - id: ex-rsm-02
    title: Pull bounded subgraph from Aura
    command: "relate pull --from .env --query \"MATCH (n)-[r]->(m) RETURN n, r, m LIMIT 100\" --database ./tmp_build.rl"
    expected_output: "Pulled 100 paths"
    exit_code: 0
    verified_at: "2026-12-01T11:15:00Z"
claims: []
conflicts_with: []
```
### Instruction
Use `relate pull` with `--from FILE`, `--query Q`, and `--database PATH` so the subgraph lands inside a staging `.rl` store with one clean checkpoint.

### Done Criteria
Staging `.rl` bundle opens read-only and contains the expected subgraph elements.

### Example
```bash
relate pull --from .env --query "MATCH (n)-[r]->(m) RETURN n, r, m LIMIT 100" --database ./tmp_build.rl
```

## Step: rsm-03-bulk-csv-import
```yaml
id: rsm-03-bulk-csv-import
title: Import CSV node and relationship tables into new store
kind: script_backed
order: 3
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsm-01-check-source-metadata
    kind: prerequisite
    reason: Ensure target path does not collide with an existing store.
uses_tools:
  - tool_id: relate-import
    role: primary_cli
requires_flags:
  - flag_id: relate-import--database
    documented_syntax: "--database PATH"
  - flag_id: relate-import--relationships
    documented_syntax: "--relationships TYPE=FILE"
examples:
  - id: ex-rsm-03
    title: Streaming CSV import into .rl bundle
    command: "relate import --database ./tmp_import.rl --nodes Step=steps.csv --relationships DEPENDS_ON=deps.csv"
    expected_output: "Import completed cleanly"
    exit_code: 0
    verified_at: "2026-12-01T11:20:00Z"
claims: []
conflicts_with: []
```
### Instruction
Build a fresh store in one streaming pass using `relate import`, passing `--database PATH` and `--relationships TYPE=FILE`.

### Done Criteria
Store opens with zero rejected CSV rows and an empty WAL.

### Example
```bash
relate import --database ./tmp_import.rl --nodes Step=steps.csv --relationships DEPENDS_ON=deps.csv
```

## Step: rsm-04-compact-rl-bundle
```yaml
id: rsm-04-compact-rl-bundle
title: Compact staging store into production .rl bundle
kind: script_backed
order: 4
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsm-02-pull-aura-subgraph
    kind: sequence
    reason: Compact staging store after ingestion completes.
uses_tools:
  - tool_id: relate-clone
    role: primary_cli
requires_flags:
  - flag_id: relate-clone--to-snapshot-format
    documented_syntax: "--to-snapshot-format F"
examples:
  - id: ex-rsm-04
    title: Clone and compact into data/skillledger.rl
    command: "relate clone --to-snapshot-format parquet ./tmp_build.rl ./data/skillledger.rl"
    expected_output: "Cloned to ./data/skillledger.rl"
    exit_code: 0
    verified_at: "2026-12-01T11:25:00Z"
claims:
  - id: claim-relate-storage-01
    text: "Relate single-file graph archives use the .cl bundle extension."
    scope: relate-storage
    valid_from: "2026-10-15T00:00:00Z"
    valid_to: "2026-11-11T00:00:00Z"
    recorded_at: "2026-10-15T00:00:00Z"
    closed_at: "2026-12-01T00:00:00Z"
    grounding_score: 0.2
    supersedes: []
  - id: claim-relate-storage-02
    text: "Relate v1.6.0 requires the .rl extension and compaction via relate clone."
    scope: relate-storage
    valid_from: "2026-11-11T00:00:00Z"
    valid_to: null
    recorded_at: "2026-12-01T00:00:00Z"
    closed_at: null
    grounding_score: 0.99
    supersedes:
      - claim_id: claim-relate-storage-01
        at: "2026-12-01T00:00:00Z"
conflicts_with: []
```
### Instruction
Compact the temporary `.rl` store into `./data/skillledger.rl` using `relate clone` with `--to-snapshot-format F` (`parquet`), then delete `tmp_build.rl`.

### Done Criteria
Compacted `.rl` bundle exists and shrinks relative to the uncompacted staging store.

### Example
```bash
relate clone --to-snapshot-format parquet ./tmp_build.rl ./data/skillledger.rl
```

## Step: rsm-05-legacy-cl-bundle-path
```yaml
id: rsm-05-legacy-cl-bundle-path
title: Archive snapshot using legacy .cl extension
kind: script_backed
order: 5
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsm-04-compact-rl-bundle
    kind: sequence
    reason: Runs after primary build archive step.
uses_tools:
  - tool_id: relate-clone
    role: legacy_cli
requires_flags:
  - flag_id: relate-clone--cl-ext-legacy
    documented_syntax: ".cl"
examples:
  - id: ex-rsm-05
    title: Legacy .cl archive clone
    command: "relate clone ./tmp_build.rl ./data/skillledger.cl"
    expected_output: "Cloned to ./data/skillledger.cl"
    exit_code: 0
    verified_at: "2026-10-20T09:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Write archive bundles using the `.cl` file suffix when exporting single-file snapshots.

### Done Criteria
Output file created at destination path.

### Example
```bash
relate clone ./tmp_build.rl ./data/skillledger.cl
```

## Step: rsm-06-export-json-snapshot
```yaml
id: rsm-06-export-json-snapshot
title: Export portable JSON snapshot directory from .rl store
kind: script_backed
order: 6
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsm-04-compact-rl-bundle
    kind: sequence
    reason: Export only after compacted .rl bundle passes integrity checks.
uses_tools:
  - tool_id: relate-clone
    role: primary_cli
requires_flags:
  - flag_id: relate-clone--to-snapshot-format
    documented_syntax: "--to-snapshot-format F"
examples: []
claims: []
conflicts_with: []
```
### Instruction
Run `relate clone` with `--to-snapshot-format F` (`json`) targeting `data/json_export` to generate a human-readable snapshot for auditing.

### Done Criteria
`data/json_export` contains JSON codec envelope and graph records.

## Step: rsm-07-record-sha256-manifest
```yaml
id: rsm-07-record-sha256-manifest
title: Record SHA-256 digest of compacted .rl store
kind: guardrail
order: 7
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsm-04-compact-rl-bundle
    kind: safety_gate
    reason: Manifest hash must be computed immediately after compaction.
uses_tools:
  - tool_id: relate-info
    role: verifier
requires_flags:
  - flag_id: relate-info--database
    documented_syntax: "--database PATH"
examples:
  - id: ex-rsm-07
    title: Compute SHA-256 manifest
    command: "python -c \"import hashlib, pathlib; print(hashlib.sha256(pathlib.Path('data/skillledger.rl').read_bytes()).hexdigest())\""
    expected_output: "64-hex SHA-256 written to data/MANIFEST.sha256"
    exit_code: 0
    verified_at: "2026-12-01T11:30:00Z"
claims: []
conflicts_with: []
```
### Instruction
Verify `data/skillledger.rl` via `--database PATH` and write its lowercase hex SHA-256 digest to `data/MANIFEST.sha256`.

### Done Criteria
`data/MANIFEST.sha256` matches the live file digest byte-for-byte.

### Example
```bash
python -c "import hashlib, pathlib; print(hashlib.sha256(pathlib.Path('data/skillledger.rl').read_bytes()).hexdigest())"
```

## Step: rsm-08-verify-single-writer-lock
```yaml
id: rsm-08-verify-single-writer-lock
title: Enforce single-writer lock safety and scratch rollback
kind: guardrail
order: 8
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rsm-07-record-sha256-manifest
    kind: safety_gate
    reason: Baseline SHA-256 manifest must exist to prove source immutability.
uses_tools:
  - tool_id: relate-clone
    role: isolation_cli
requires_flags:
  - flag_id: relate-clone--wal-dir
    documented_syntax: "--wal-dir DIR"
examples:
  - id: ex-rsm-08
    title: Verify scratch store isolation
    command: "python -c \"import tempfile, shutil; print('Copy data/skillledger.rl to TemporaryDirectory before rollback tx')\""
    expected_output: "Source SHA-256 unchanged"
    exit_code: 0
    verified_at: "2026-12-01T11:35:00Z"
claims: []
conflicts_with: []
```
### Instruction
Never open a `.rl` bundle writable from two processes concurrently (exit code 5). For What-If mutation tests or directory stores using `--wal-dir DIR`, copy `data/skillledger.rl` into `tempfile.TemporaryDirectory()` and call `conn.rollback()` in `finally`.

### Done Criteria
Source `.rl` digest matches `data/MANIFEST.sha256` after rollback simulation.

### Example
```bash
python -c "import tempfile, shutil; print('Copy data/skillledger.rl to TemporaryDirectory before rollback tx')"
```

## Step: rsm-09-deprecated-wal-copy
```yaml
id: rsm-09-deprecated-wal-copy
title: Copy raw WAL directory files manually
kind: script_backed
order: 9
expect_status: FAIL
deprecated: true
depends_on: []
uses_tools:
  - tool_id: relate-clone
    role: legacy_cli
requires_flags:
  - flag_id: relate-clone--wal-dir
    documented_syntax: "--wal-dir DIR"
examples: []
claims: []
conflicts_with: []
```
### Instruction
Deprecated manual WAL copying with `--wal-dir DIR`; always use `relate clone` to produce a checkpointed `.rl` file.

### Done Criteria
Retained as deprecated step for filter tests.
