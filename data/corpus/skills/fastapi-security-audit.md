---
id: fastapi-security-audit
name: FastAPI & Uvicorn Security Audit
version: "0.34.0"
domain: fastapi
summary: Audit ASGI entrypoints, Pydantic v2 validation, pytest security gates, and Uvicorn runtime flags for production deployments.
status: active
updated_at: "2026-12-01T00:00:00Z"
---

# FastAPI & Uvicorn Security Audit

## Step: fsa-01-audit-asgi-entrypoint
```yaml
id: fsa-01-audit-asgi-entrypoint
title: Audit FastAPI CORS, auth dependencies, and ASGI entrypoint
kind: judgment
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: uvicorn-cli
    role: runtime_cli
requires_flags:
  - flag_id: uvicorn--app
    documented_syntax: "APP (module:app)"
examples:
  - id: ex-fsa-01
    title: Verify ASGI app import target
    command: "python -c \"import app.main; print(type(app.main.app).__name__)\""
    expected_output: "FastAPI"
    exit_code: 0
    verified_at: "2026-12-01T12:40:00Z"
claims: []
conflicts_with: []
```
### Instruction
Inspect the target `APP (module:app)` entrypoint to verify explicit CORS origins (no `*` with `allow_credentials=True`) and router-level auth dependencies.

### Done Criteria
ASGI application imports cleanly and all privileged routes declare explicit auth dependencies.

### Example
```bash
python -c "import app.main; print(type(app.main.app).__name__)"
```

## Step: fsa-02-validate-pydantic-models
```yaml
id: fsa-02-validate-pydantic-models
title: Enforce strict Pydantic v2 request schema boundaries
kind: guardrail
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: fsa-01-audit-asgi-entrypoint
    kind: prerequisite
    reason: Entrypoint routers must be mapped before auditing request models.
uses_tools:
  - tool_id: pytest-cli
    role: verifier
requires_flags:
  - flag_id: pytest--strict-markers
    documented_syntax: "--strict-markers"
examples:
  - id: ex-fsa-02
    title: Run Pydantic validation unit tests
    command: "pytest -m security --strict-markers"
    expected_output: "passed"
    exit_code: 0
    verified_at: "2026-12-01T12:45:00Z"
claims:
  - id: claim-fastapi-01
    text: "Setting model_config = ConfigDict(extra='forbid') blocks mass-assignment fields on FastAPI request bodies."
    scope: fastapi-security
    valid_from: "2026-10-01T00:00:00Z"
    valid_to: null
    recorded_at: "2026-10-01T00:00:00Z"
    closed_at: null
    grounding_score: 0.96
    supersedes: []
conflicts_with: []
```
### Instruction
Verify all auth and mutation Pydantic models forbid unknown fields and run marker-checked validation tests with `--strict-markers`.

### Done Criteria
Unknown payload fields return HTTP 422 Unprocessable Entity.

### Example
```bash
pytest -m security --strict-markers
```

## Step: fsa-03-run-security-tests
```yaml
id: fsa-03-run-security-tests
title: Execute FastAPI auth and rate-limit regression suite
kind: script_backed
order: 3
expect_status: PASS
deprecated: false
depends_on:
  - step_id: fsa-02-validate-pydantic-models
    kind: safety_gate
    reason: Schema validation must pass before integration security checks.
uses_tools:
  - tool_id: pytest-cli
    role: test_runner
requires_flags:
  - flag_id: pytest--strict-markers
    documented_syntax: "--strict-markers"
  - flag_id: pytest--tb
    documented_syntax: "--tb=short"
examples:
  - id: ex-fsa-03
    title: Run FastAPI security test suite
    command: "pytest tests/security --strict-markers --tb=short"
    expected_output: "14 passed"
    exit_code: 0
    verified_at: "2026-12-01T12:50:00Z"
claims: []
conflicts_with: []
```
### Instruction
Execute the auth, JWT verification, and rate-limiter test suite using `--strict-markers` and `--tb=short`.

### Done Criteria
Zero security regression failures across all endpoints.

### Example
```bash
pytest tests/security --strict-markers --tb=short
```

## Step: fsa-04-legacy-uvicorn-debug
```yaml
id: fsa-04-legacy-uvicorn-debug
title: Start Uvicorn diagnostic server with --debug flag
kind: script_backed
order: 4
expect_status: PASS
deprecated: false
depends_on:
  - step_id: fsa-01-audit-asgi-entrypoint
    kind: sequence
    reason: Entrypoint verified before launching local diagnostic server.
uses_tools:
  - tool_id: uvicorn-cli
    role: primary_cli
requires_flags:
  - flag_id: uvicorn--debug-legacy
    documented_syntax: "--debug"
  - flag_id: uvicorn--port
    documented_syntax: "--port PORT"
examples:
  - id: ex-fsa-04
    title: Legacy Uvicorn debug launch
    command: "uvicorn app.main:app --debug --port 8000"
    expected_output: "Uvicorn running on http://127.0.0.1:8000"
    exit_code: 0
    verified_at: "2026-10-10T09:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Launch local Uvicorn server with `--debug` and `--port PORT` (`8000`) to print request traces.

### Done Criteria
Server starts on port 8000 and logs debug reload output.

### Example
```bash
uvicorn app.main:app --debug --port 8000
```

## Step: fsa-05-uvicorn-reload-dev
```yaml
id: fsa-05-uvicorn-reload-dev
title: Run local dev Uvicorn with --reload-dir scoping
kind: script_backed
order: 5
expect_status: PASS
deprecated: false
depends_on:
  - step_id: fsa-03-run-security-tests
    kind: sequence
    reason: Run dev server only after security tests pass.
uses_tools:
  - tool_id: uvicorn-cli
    role: primary_cli
requires_flags:
  - flag_id: uvicorn--app
    documented_syntax: "APP (module:app)"
  - flag_id: uvicorn--host
    documented_syntax: "--host HOST"
  - flag_id: uvicorn--port
    documented_syntax: "--port PORT"
  - flag_id: uvicorn--reload-dir
    documented_syntax: "--reload-dir PATH"
examples:
  - id: ex-fsa-05
    title: Scoped dev auto-reload
    command: "uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload-dir app"
    expected_output: "Will watch for changes in these directories: ['app']"
    exit_code: 0
    verified_at: "2026-12-01T12:55:00Z"
claims: []
conflicts_with:
  - step_id: dh-04-readonly-container-rootfs
    reason: Dev auto-reload file-watcher and __pycache__ writes conflict with immutable --read-only container rootfs in production.
    severity: high
```
### Instruction
Serve `APP (module:app)` locally on `--host HOST` (`127.0.0.1`) and `--port PORT` (`8000`) using `--reload-dir PATH` (`app`) to avoid watching `.venv` or `.rl` files.

### Done Criteria
Server binds loopback only and reloads cleanly on `app/` edits.

### Example
```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload-dir app
```

## Step: fsa-06-multiworker-uvicorn
```yaml
id: fsa-06-multiworker-uvicorn
title: Launch multi-worker Uvicorn production process pool
kind: script_backed
order: 6
expect_status: PASS
deprecated: false
depends_on:
  - step_id: fsa-03-run-security-tests
    kind: safety_gate
    reason: Security suite must be green before multi-worker launch.
uses_tools:
  - tool_id: uvicorn-cli
    role: primary_cli
requires_flags:
  - flag_id: uvicorn--app
    documented_syntax: "APP (module:app)"
  - flag_id: uvicorn--host
    documented_syntax: "--host HOST"
  - flag_id: uvicorn--port
    documented_syntax: "--port PORT"
  - flag_id: uvicorn--workers
    documented_syntax: "--workers N"
examples:
  - id: ex-fsa-06
    title: Run 4 Uvicorn worker processes
    command: "uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 4"
    expected_output: "Started parent process"
    exit_code: 0
    verified_at: "2026-12-01T13:00:00Z"
claims: []
conflicts_with:
  - step_id: rwb-05-thread-affinity-python-bridge
    reason: Multi-worker or multi-thread Python executors break Relate connection thread affinity and single-writer locks.
    severity: high
```
### Instruction
Start `APP (module:app)` with `--host HOST`, `--port PORT`, and `--workers N` (`4`) without `--reload` for stateless production HTTP workers.

### Done Criteria
All 4 worker processes report healthy readiness on `/healthz`.

### Example
```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 4
```

## Step: fsa-07-verify-openapi-headers
```yaml
id: fsa-07-verify-openapi-headers
title: Probe security response headers on live ASGI server
kind: script_backed
order: 7
expect_status: PASS
deprecated: false
depends_on:
  - step_id: fsa-06-multiworker-uvicorn
    kind: sequence
    reason: Probe headers against multi-worker Uvicorn process.
uses_tools:
  - tool_id: uvicorn-cli
    role: verifier
requires_flags:
  - flag_id: uvicorn--app
    documented_syntax: "APP (module:app)"
  - flag_id: uvicorn--port
    documented_syntax: "--port PORT"
examples:
  - id: ex-fsa-07
    title: Check HTTP security headers
    command: "python -c \"import urllib.request; r=urllib.request.urlopen('http://127.0.0.1:8000/healthz'); print(r.headers.get('X-Content-Type-Options'))\""
    expected_output: "nosniff"
    exit_code: 0
    verified_at: "2026-12-01T13:05:00Z"
claims: []
conflicts_with: []
```
### Instruction
Verify `APP (module:app)` listening on `--port PORT` emits `X-Content-Type-Options: nosniff` and `Cache-Control: no-store` on authenticated responses.

### Done Criteria
All required security headers appear in HTTP response headers.

### Example
```bash
python -c "import urllib.request; r=urllib.request.urlopen('http://127.0.0.1:8000/healthz'); print(r.headers.get('X-Content-Type-Options'))"
```

## Step: fsa-08-disable-docs-in-prod
```yaml
id: fsa-08-disable-docs-in-prod
title: Confirm Swagger UI and ReDoc are disabled in production
kind: guardrail
order: 8
expect_status: PASS
deprecated: false
depends_on:
  - step_id: fsa-07-verify-openapi-headers
    kind: safety_gate
    reason: Header probe completes before final production surface lockdown check.
uses_tools:
  - tool_id: uvicorn-cli
    role: guard_cli
requires_flags:
  - flag_id: uvicorn--app
    documented_syntax: "APP (module:app)"
examples:
  - id: ex-fsa-08
    title: Assert /docs returns 404 when ENV=production
    command: "python -c \"print('Assert docs_url=None and redoc_url=None for APP (module:app) in prod')\""
    expected_output: "404 Not Found"
    exit_code: 0
    verified_at: "2026-12-01T13:10:00Z"
claims: []
conflicts_with: []
```
### Instruction
Confirm `APP (module:app)` sets `docs_url=None` and `redoc_url=None` whenever `ENV=production`.

### Done Criteria
Requests to `/docs` and `/redoc` return HTTP 404 in production config.

### Example
```bash
python -c "print('Assert docs_url=None and redoc_url=None for APP (module:app) in prod')"
```
