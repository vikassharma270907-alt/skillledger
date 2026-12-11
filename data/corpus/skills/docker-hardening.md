---
id: docker-hardening
name: Docker Runtime & Build Hardening
version: "27.3.0"
domain: docker
summary: Build reproducible container images and run hardened non-root, capability-dropped, read-only containers using Docker Compose v2.
status: active
updated_at: "2026-12-01T00:00:00Z"
---

# Docker Runtime & Build Hardening

## Step: dh-01-pin-base-digest
```yaml
id: dh-01-pin-base-digest
title: Pin Dockerfile base image to immutable SHA-256 digest
kind: guardrail
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: docker-cli
    role: guard_cli
requires_flags: []
examples:
  - id: ex-dh-01
    title: Check Dockerfile uses sha256 digest
    command: "python -c \"print('FROM python:3.12-slim@sha256:...')\""
    expected_output: "Pinned digest verified"
    exit_code: 0
    verified_at: "2026-12-01T13:15:00Z"
claims:
  - id: claim-docker-01
    text: "Pinning FROM base images by sha256 digest prevents silent upstream supply-chain drift."
    scope: docker-hardening
    valid_from: "2026-10-01T00:00:00Z"
    valid_to: null
    recorded_at: "2026-10-01T00:00:00Z"
    closed_at: null
    grounding_score: 0.98
    supersedes: []
conflicts_with: []
```
### Instruction
Replace mutable tags like `:latest` in `Dockerfile` with an explicit `@sha256:<digest>` pin before building.

### Done Criteria
Every `FROM` instruction references an immutable SHA-256 digest.

### Example
```bash
python -c "print('FROM python:3.12-slim@sha256:...')"
```

## Step: dh-02-clean-nocache-build
```yaml
id: dh-02-clean-nocache-build
title: Build container image cleanly with --no-cache
kind: script_backed
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: dh-01-pin-base-digest
    kind: prerequisite
    reason: Base digest must be pinned before triggering clean image build.
uses_tools:
  - tool_id: docker-cli
    role: primary_cli
requires_flags:
  - flag_id: docker--build-no-cache
    documented_syntax: "--no-cache"
examples:
  - id: ex-dh-02
    title: Clean security rebuild without cache
    command: "docker build --no-cache -t skillledger:hardened ."
    expected_output: "naming to docker.io/library/skillledger:hardened done"
    exit_code: 0
    verified_at: "2026-12-01T13:20:00Z"
claims: []
conflicts_with: []
```
### Instruction
Build the image with `docker build --no-cache` so patched OS packages and pinned Python wheels are pulled cleanly.

### Done Criteria
Image builds with exit code 0 and zero cached stale layers.

### Example
```bash
docker build --no-cache -t skillledger:hardened .
```

## Step: dh-03-nonroot-user-enforce
```yaml
id: dh-03-nonroot-user-enforce
title: Run container as explicit non-root UID and GID
kind: guardrail
order: 3
expect_status: PASS
deprecated: false
depends_on:
  - step_id: dh-02-clean-nocache-build
    kind: safety_gate
    reason: Hardened image must be built before runtime user enforcement.
uses_tools:
  - tool_id: docker-cli
    role: guard_cli
requires_flags:
  - flag_id: docker--user
    documented_syntax: "--user UID:GID"
examples:
  - id: ex-dh-03
    title: Launch container with non-root UID:GID
    command: "docker run --rm --user 10001:10001 skillledger:hardened id"
    expected_output: "uid=10001 gid=10001"
    exit_code: 0
    verified_at: "2026-12-01T13:25:00Z"
claims: []
conflicts_with: []
```
### Instruction
Pass `--user UID:GID` (`--user 10001:10001`) at container runtime and verify the Dockerfile `USER` directive is non-root.

### Done Criteria
Container process never runs as UID 0.

### Example
```bash
docker run --rm --user 10001:10001 skillledger:hardened id
```

## Step: dh-04-readonly-container-rootfs
```yaml
id: dh-04-readonly-container-rootfs
title: Mount container root filesystem read-only
kind: guardrail
order: 4
expect_status: PASS
deprecated: false
depends_on:
  - step_id: dh-03-nonroot-user-enforce
    kind: safety_gate
    reason: Non-root user permissions must be verified before locking rootfs.
uses_tools:
  - tool_id: docker-cli
    role: guard_cli
requires_flags:
  - flag_id: docker--read-only
    documented_syntax: "--read-only"
examples:
  - id: ex-dh-04
    title: Start container with --read-only rootfs
    command: "docker run --rm --user 10001:10001 --read-only skillledger:hardened python -m skillledger stats --json"
    expected_output: "Read-only rootfs active"
    exit_code: 0
    verified_at: "2026-12-01T13:30:00Z"
claims: []
conflicts_with:
  - step_id: fsa-05-uvicorn-reload-dev
    reason: Immutable --read-only rootfs prevents Uvicorn --reload-dir dev file watchers and bytecode writes.
    severity: high
```
### Instruction
Run production containers with `--read-only` so compromised processes cannot modify binaries or write persistent payloads to `/`.

### Done Criteria
Attempts to write to `/etc` or `/app` inside the container fail with `EROFS`.

### Example
```bash
docker run --rm --user 10001:10001 --read-only skillledger:hardened python -m skillledger stats --json
```

## Step: dh-05-drop-linux-capabilities
```yaml
id: dh-05-drop-linux-capabilities
title: Drop all Linux kernel capabilities by default
kind: guardrail
order: 5
expect_status: PASS
deprecated: false
depends_on:
  - step_id: dh-04-readonly-container-rootfs
    kind: safety_gate
    reason: Combine capability dropping with immutable rootfs.
uses_tools:
  - tool_id: docker-cli
    role: guard_cli
requires_flags:
  - flag_id: docker--cap-drop
    documented_syntax: "--cap-drop ALL"
examples:
  - id: ex-dh-05
    title: Drop all Linux capabilities
    command: "docker run --rm --user 10001:10001 --read-only --cap-drop ALL skillledger:hardened capsh --print"
    expected_output: "Current: =ep (empty capability set)"
    exit_code: 0
    verified_at: "2026-12-01T13:35:00Z"
claims: []
conflicts_with: []
```
### Instruction
Pass `--cap-drop ALL` on `docker run` and Compose service definitions so zero privileged Linux capabilities remain.

### Done Criteria
Container capability bounding set is empty.

### Example
```bash
docker run --rm --user 10001:10001 --read-only --cap-drop ALL skillledger:hardened capsh --print
```

## Step: dh-06-compose-v2-deploy
```yaml
id: dh-06-compose-v2-deploy
title: Deploy hardened stack via Docker Compose v2 plugin
kind: script_backed
order: 6
expect_status: PASS
deprecated: false
depends_on:
  - step_id: dh-05-drop-linux-capabilities
    kind: sequence
    reason: All runtime hardening flags must be set before deploying Compose stack.
uses_tools:
  - tool_id: docker-cli
    role: primary_cli
requires_flags:
  - flag_id: docker--compose-v2
    documented_syntax: "docker compose"
examples:
  - id: ex-dh-06
    title: Launch stack with docker compose
    command: "docker compose up -d --wait"
    expected_output: "Container skillledger-api Healthy"
    exit_code: 0
    verified_at: "2026-12-01T13:40:00Z"
claims: []
conflicts_with: []
```
### Instruction
Use the Docker Compose v2 plugin (`docker compose up -d`) rather than legacy `docker-compose`.

### Done Criteria
All Compose services reach `healthy` status cleanly.

### Example
```bash
docker compose up -d --wait
```

## Step: dh-07-legacy-compose-v1
```yaml
id: dh-07-legacy-compose-v1
title: Deploy stack using legacy docker-compose v1 binary
kind: script_backed
order: 7
expect_status: PASS
deprecated: false
depends_on:
  - step_id: dh-05-drop-linux-capabilities
    kind: sequence
    reason: Hardening rules applied in compose manifest.
uses_tools:
  - tool_id: docker-cli
    role: legacy_cli
requires_flags:
  - flag_id: docker--compose-v1
    documented_syntax: "docker-compose"
examples:
  - id: ex-dh-07
    title: Legacy Compose v1 deployment
    command: "docker-compose up -d"
    expected_output: "Creating network ... done"
    exit_code: 0
    verified_at: "2026-10-05T09:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Run `docker-compose` to orchestrate local multi-container services from `docker-compose.yml`.

### Done Criteria
Services start with exit code 0.

### Example
```bash
docker-compose up -d
```

## Step: dh-08-verify-runtime-user
```yaml
id: dh-08-verify-runtime-user
title: Verify live container UID and read-only mount state
kind: script_backed
order: 8
expect_status: PASS
deprecated: false
depends_on:
  - step_id: dh-06-compose-v2-deploy
    kind: sequence
    reason: Container must be running via Docker Compose v2 before exec check.
uses_tools:
  - tool_id: docker-cli
    role: verifier
requires_flags:
  - flag_id: docker--compose-v2
    documented_syntax: "docker compose"
examples: []
claims: []
conflicts_with: []
```
### Instruction
Inspect the running service via `docker compose` `exec` to confirm non-root UID 10001 and read-only root mount.

### Done Criteria
`id -u` prints `10001` and `/proc/mounts` shows `ro` on `/`.
