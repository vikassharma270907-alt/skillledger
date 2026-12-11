---
id: python-packaging-release
name: Python Packaging & Pytest Release Gate
version: "9.2.0"
domain: python
summary: Validate Python metadata, strict pytest markers, coverage thresholds, and PEP 517 wheel/sdist builds before tagging a release.
status: active
updated_at: "2026-12-01T00:00:00Z"
---

# Python Packaging & Pytest Release Gate

## Step: ppr-01-check-pyproject-metadata
```yaml
id: ppr-01-check-pyproject-metadata
title: Verify PEP 621 package metadata and pinned dependencies
kind: judgment
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: python-build
    role: packaging_cli
requires_flags: []
examples:
  - id: ex-ppr-01
    title: Validate pyproject metadata
    command: "python -c \"import tomllib; print(tomllib.load(open('pyproject.toml','rb'))['project']['name'])\""
    expected_output: "skillledger"
    exit_code: 0
    verified_at: "2026-12-01T12:10:00Z"
claims: []
conflicts_with: []
```
### Instruction
Inspect `pyproject.toml` and `requirements.txt` to ensure package name, version, Python >=3.11 constraint, and `relate-db==1.6.0` pins match release policy.

### Done Criteria
Metadata parses cleanly with zero unpinned runtime dependencies.

### Example
```bash
python -c "import tomllib; print(tomllib.load(open('pyproject.toml','rb'))['project']['name'])"
```

## Step: ppr-02-run-pytest-strict-markers
```yaml
id: ppr-02-run-pytest-strict-markers
title: Run pytest suite with --strict-markers
kind: script_backed
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ppr-01-check-pyproject-metadata
    kind: prerequisite
    reason: Package metadata and test dependencies must match before running pytest.
uses_tools:
  - tool_id: pytest-cli
    role: test_runner
requires_flags:
  - flag_id: pytest--strict-markers
    documented_syntax: "--strict-markers"
  - flag_id: pytest--tb
    documented_syntax: "--tb=short"
examples:
  - id: ex-ppr-02
    title: Execute strict-marker test run
    command: "pytest --strict-markers --tb=short"
    expected_output: "passed"
    exit_code: 0
    verified_at: "2026-12-01T12:15:00Z"
claims:
  - id: claim-pytest-01
    text: "pytest --strict enforces registered test markers across the suite."
    scope: pytest-cli
    valid_from: "2026-10-01T00:00:00Z"
    valid_to: "2026-11-11T00:00:00Z"
    recorded_at: "2026-10-01T00:00:00Z"
    closed_at: "2026-12-01T00:00:00Z"
    grounding_score: 0.22
    supersedes: []
  - id: claim-pytest-02
    text: "Pytest 9 removes --strict and requires --strict-markers for marker enforcement."
    scope: pytest-cli
    valid_from: "2026-11-11T00:00:00Z"
    valid_to: null
    recorded_at: "2026-12-01T00:00:00Z"
    closed_at: null
    grounding_score: 0.99
    supersedes:
      - claim_id: claim-pytest-01
        at: "2026-12-01T00:00:00Z"
conflicts_with: []
```
### Instruction
Run `pytest` with `--strict-markers` and `--tb=short` so any unregistered marker fails immediately rather than silently skipping.

### Done Criteria
All test cases pass with exit code 0 and zero unknown marker warnings.

### Example
```bash
pytest --strict-markers --tb=short
```

## Step: ppr-03-legacy-pytest-strict
```yaml
id: ppr-03-legacy-pytest-strict
title: Run pytest with legacy --strict flag
kind: script_backed
order: 3
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ppr-01-check-pyproject-metadata
    kind: prerequisite
    reason: Package layout must be valid before invoking pytest.
uses_tools:
  - tool_id: pytest-cli
    role: legacy_runner
requires_flags:
  - flag_id: pytest--strict-legacy
    documented_syntax: "--strict"
  - flag_id: pytest--maxfail
    documented_syntax: "--maxfail=N"
examples:
  - id: ex-ppr-03
    title: Legacy strict marker invocation
    command: "pytest --strict --maxfail=1"
    expected_output: "passed"
    exit_code: 0
    verified_at: "2026-10-12T09:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Invoke `pytest` passing `--strict` and `--maxfail=N` (`--maxfail=1`) to halt immediately on unregistered markers or test failures.

### Done Criteria
Suite exits 0 without marker errors.

### Example
```bash
pytest --strict --maxfail=1
```

## Step: ppr-04-verify-coverage-gate
```yaml
id: ppr-04-verify-coverage-gate
title: Enforce coverage gate with pytest --cov
kind: script_backed
order: 4
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ppr-02-run-pytest-strict-markers
    kind: safety_gate
    reason: Strict marker tests must pass before measuring release coverage.
uses_tools:
  - tool_id: pytest-cli
    role: test_runner
requires_flags:
  - flag_id: pytest--cov
    documented_syntax: "--cov=PACKAGE"
  - flag_id: pytest--maxfail
    documented_syntax: "--maxfail=N"
examples:
  - id: ex-ppr-04
    title: Measure skillledger coverage
    command: "pytest --cov=PACKAGE --maxfail=1"
    expected_output: "TOTAL coverage >= 85%"
    exit_code: 0
    verified_at: "2026-12-01T12:20:00Z"
claims: []
conflicts_with: []
```
### Instruction
Measure package test coverage using `--cov=PACKAGE` (`--cov=skillledger`) and `--maxfail=N` (`--maxfail=1`) before building artifacts.

### Done Criteria
Line coverage meets or exceeds 85% across `skillledger/`.

### Example
```bash
pytest --cov=PACKAGE --maxfail=1
```

## Step: ppr-05-build-wheel-sdist
```yaml
id: ppr-05-build-wheel-sdist
title: Build PEP 517 wheel and source distribution
kind: script_backed
order: 5
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ppr-04-verify-coverage-gate
    kind: safety_gate
    reason: Coverage gate must pass before packaging distribution artifacts.
uses_tools:
  - tool_id: python-build
    role: primary_cli
requires_flags:
  - flag_id: build--wheel
    documented_syntax: "--wheel"
  - flag_id: build--sdist
    documented_syntax: "--sdist"
examples:
  - id: ex-ppr-05
    title: Build wheel and sdist tarballs
    command: "python -m build --wheel --sdist"
    expected_output: "Successfully built skillledger-1.0.0-py3-none-any.whl"
    exit_code: 0
    verified_at: "2026-12-01T12:25:00Z"
claims: []
conflicts_with: []
```
### Instruction
Invoke `python -m build` with `--wheel` and `--sdist` to produce clean PEP 517 artifacts inside `dist/`.

### Done Criteria
Both `.whl` and `.tar.gz` artifacts are emitted under `dist/`.

### Example
```bash
python -m build --wheel --sdist
```

## Step: ppr-06-check-wheel-contents
```yaml
id: ppr-06-check-wheel-contents
title: Verify packaged Cypher query files inside wheel archive
kind: script_backed
order: 6
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ppr-05-build-wheel-sdist
    kind: sequence
    reason: Wheel file must be built before inspecting archive entries.
uses_tools:
  - tool_id: python-build
    role: verifier
requires_flags:
  - flag_id: build--wheel
    documented_syntax: "--wheel"
examples: []
claims: []
conflicts_with: []
```
### Instruction
Inspect the `--wheel` archive produced by `python -m build` to verify `queries/*.cypher` and `schema.cypher` are packaged as package data.

### Done Criteria
All 6 `.cypher` files and `schema.cypher` appear in the wheel zip listing.

## Step: ppr-07-smoke-install-venv
```yaml
id: ppr-07-smoke-install-venv
title: Smoke-test wheel CLI inside isolated virtualenv
kind: script_backed
order: 7
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ppr-06-check-wheel-contents
    kind: sequence
    reason: Confirm wheel contents before clean install test.
uses_tools:
  - tool_id: python-build
    role: verifier
requires_flags:
  - flag_id: build--no-isolation
    documented_syntax: "--no-isolation"
examples:
  - id: ex-ppr-07
    title: Verify installed CLI stats command
    command: "python -m skillledger stats --json"
    expected_output: "{\"nodes\": 250}"
    exit_code: 0
    verified_at: "2026-12-01T12:30:00Z"
claims: []
conflicts_with: []
```
### Instruction
Install the built artifact (after `--no-isolation` local build verification if offline) into a fresh virtualenv and execute `python -m skillledger stats --json`.

### Done Criteria
CLI prints valid JSON graph stats with exit code 0.

### Example
```bash
python -m skillledger stats --json
```

## Step: ppr-08-tag-release-commit
```yaml
id: ppr-08-tag-release-commit
title: Verify clean git tree before tagging release
kind: guardrail
order: 8
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ppr-07-smoke-install-venv
    kind: safety_gate
    reason: Wheel smoke test must succeed before creating release tag.
uses_tools:
  - tool_id: git-cli
    role: guard_cli
requires_flags:
  - flag_id: git--log-oneline
    documented_syntax: "--oneline"
examples:
  - id: ex-ppr-08
    title: Inspect release commit history
    command: "git log --oneline -n 5"
    expected_output: "clean release HEAD"
    exit_code: 0
    verified_at: "2026-12-01T12:35:00Z"
claims: []
conflicts_with: []
```
### Instruction
Check `git status` and `git log --oneline` to confirm no untracked temporary `.rl` artifacts remain before tagging.

### Done Criteria
Working tree is clean and release tag points to verified commit.

### Example
```bash
git log --oneline -n 5
```

## Step: ppr-09-setup-py-bdist
```yaml
id: ppr-09-setup-py-bdist
title: Legacy setup.py bdist_wheel invocation
kind: script_backed
order: 9
expect_status: FAIL
deprecated: true
depends_on: []
uses_tools:
  - tool_id: python-build
    role: legacy_cli
requires_flags: []
examples: []
claims: []
conflicts_with: []
```
### Instruction
Deprecated `python setup.py bdist_wheel` workflow; superseded by PEP 517 `python -m build`.

### Done Criteria
Retained as deprecated step to verify `deprecated = false` filtering.
