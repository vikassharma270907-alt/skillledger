---
id: git-history-triage
name: Git History Triage & Bisect Recovery
version: "2.47.0"
domain: git
summary: Isolate regressions safely using git switch, compact commit logs, automated git bisect with pytest, and clean interactive rebase.
status: active
updated_at: "2026-12-01T00:00:00Z"
---

# Git History Triage & Bisect Recovery

## Step: ght-01-inspect-compact-log
```yaml
id: ght-01-inspect-compact-log
title: Inspect recent commit graph with --oneline
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: git-cli
    role: primary_cli
requires_flags:
  - flag_id: git--log-oneline
    documented_syntax: "--oneline"
examples:
  - id: ex-ght-01
    title: View compact commit graph
    command: "git log --oneline -n 20"
    expected_output: "ab12cd3 feat: add Cypher 25 SEARCH queries"
    exit_code: 0
    verified_at: "2026-12-01T13:45:00Z"
claims: []
conflicts_with: []
```
### Instruction
List recent commits with `git log --oneline` to identify known-good and broken commit boundaries before branching.

### Done Criteria
Known-good baseline SHA and failing HEAD SHA are recorded.

### Example
```bash
git log --oneline -n 20
```

## Step: ght-02-switch-triage-branch
```yaml
id: ght-02-switch-triage-branch
title: Create and switch to triage branch with git switch
kind: script_backed
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ght-01-inspect-compact-log
    kind: sequence
    reason: Inspect commit history before creating triage branch.
uses_tools:
  - tool_id: git-cli
    role: primary_cli
requires_flags:
  - flag_id: git--switch
    documented_syntax: "git switch <branch>"
examples:
  - id: ex-ght-02
    title: Create triage branch cleanly
    command: "git switch -c triage/regression"
    expected_output: "Switched to a new branch 'triage/regression'"
    exit_code: 0
    verified_at: "2026-12-01T13:50:00Z"
claims:
  - id: claim-git-01
    text: "git switch separates branch switching from file restoration, avoiding accidental working-tree overwrites."
    scope: git-triage
    valid_from: "2026-10-01T00:00:00Z"
    valid_to: null
    recorded_at: "2026-10-01T00:00:00Z"
    closed_at: null
    grounding_score: 0.95
    supersedes: []
conflicts_with: []
```
### Instruction
Use `git switch <branch>` (with `-c` for new branch creation) instead of overloaded `git checkout` to isolate triage changes.

### Done Criteria
`HEAD` points to `triage/regression` with clean working tree.

### Example
```bash
git switch -c triage/regression
```

## Step: ght-03-legacy-checkout-branch
```yaml
id: ght-03-legacy-checkout-branch
title: Switch triage branch using legacy git checkout
kind: script_backed
order: 3
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ght-01-inspect-compact-log
    kind: sequence
    reason: Commit log inspected prior to branching.
uses_tools:
  - tool_id: git-cli
    role: legacy_cli
requires_flags:
  - flag_id: git--checkout-branch
    documented_syntax: "git checkout <branch>"
examples:
  - id: ex-ght-03
    title: Legacy checkout branch switch
    command: "git checkout -b triage/legacy"
    expected_output: "Switched to a new branch 'triage/legacy'"
    exit_code: 0
    verified_at: "2026-10-08T09:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Run `git checkout <branch>` (`-b triage/legacy`) to create and enter a triage branch.

### Done Criteria
Branch created and checked out.

### Example
```bash
git checkout -b triage/legacy
```

## Step: ght-04-start-git-bisect
```yaml
id: ght-04-start-git-bisect
title: Initialize binary regression search with git bisect
kind: script_backed
order: 4
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ght-02-switch-triage-branch
    kind: prerequisite
    reason: Triage branch must be checked out before bisecting history.
uses_tools:
  - tool_id: git-cli
    role: primary_cli
requires_flags:
  - flag_id: git--bisect
    documented_syntax: "git bisect start"
examples:
  - id: ex-ght-04
    title: Start git bisect session
    command: "git bisect start HEAD HEAD~20"
    expected_output: "Bisecting: 10 revisions left to test after this"
    exit_code: 0
    verified_at: "2026-12-01T13:55:00Z"
claims: []
conflicts_with: []
```
### Instruction
Start bisecting with `git bisect start` passing the known bad commit and known good ancestor SHA.

### Done Criteria
Git checks out the midpoint commit and reports remaining bisect steps.

### Example
```bash
git bisect start HEAD HEAD~20
```

## Step: ght-05-run-bisect-pytest
```yaml
id: ght-05-run-bisect-pytest
title: Automate bisect commit evaluation using pytest
kind: script_backed
order: 5
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ght-04-start-git-bisect
    kind: sequence
    reason: Bisect session must be active before running automated test command.
uses_tools:
  - tool_id: pytest-cli
    role: verifier
requires_flags:
  - flag_id: pytest--strict-markers
    documented_syntax: "--strict-markers"
  - flag_id: pytest--maxfail
    documented_syntax: "--maxfail=N"
examples:
  - id: ex-ght-05
    title: Run automated git bisect with pytest
    command: "git bisect run pytest --strict-markers --maxfail=1"
    expected_output: "<sha> is the first bad commit"
    exit_code: 0
    verified_at: "2026-12-01T14:00:00Z"
claims: []
conflicts_with: []
```
### Instruction
Run `git bisect run` invoking `pytest` with `--strict-markers` and `--maxfail=N` (`--maxfail=1`) so git narrows down the exact regression commit automatically.

### Done Criteria
Bisect identifies a single first-bad commit SHA deterministically.

### Example
```bash
git bisect run pytest --strict-markers --maxfail=1
```

## Step: ght-06-review-offending-diff
```yaml
id: ght-06-review-offending-diff
title: Inspect offending commit diff and isolate root cause
kind: judgment
order: 6
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ght-05-run-bisect-pytest
    kind: sequence
    reason: First bad commit SHA is identified by automated bisect.
uses_tools:
  - tool_id: git-cli
    role: inspector
requires_flags:
  - flag_id: git--log-oneline
    documented_syntax: "--oneline"
examples:
  - id: ex-ght-06
    title: Show culprit commit diff
    command: "git show --stat HEAD && git log --oneline -n 3"
    expected_output: "Changed files and regression symbol identified"
    exit_code: 0
    verified_at: "2026-12-01T14:05:00Z"
claims: []
conflicts_with: []
```
### Instruction
Review the culprit commit identified by `git bisect` and summarize the exact diff with `git log --oneline` context before writing a regression test.

### Done Criteria
Root-cause function and failing assertion are documented.

### Example
```bash
git show --stat HEAD && git log --oneline -n 3
```

## Step: ght-07-cleanup-interactive-rebase
```yaml
id: ght-07-cleanup-interactive-rebase
title: Squash fixup commits on triage branch via interactive rebase
kind: script_backed
order: 7
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ght-06-review-offending-diff
    kind: sequence
    reason: Root cause fix is committed before squashing local history.
uses_tools:
  - tool_id: git-cli
    role: primary_cli
requires_flags:
  - flag_id: git--rebase-interactive
    documented_syntax: "-i"
examples:
  - id: ex-ght-07
    title: Interactive rebase local commits
    command: "git rebase -i main"
    expected_output: "Successfully rebased and updated refs/heads/triage/regression"
    exit_code: 0
    verified_at: "2026-12-01T14:10:00Z"
claims: []
conflicts_with: []
```
### Instruction
Clean up local fixup commits on the unpushed triage branch using `git rebase -i` against `main`.

### Done Criteria
Triage branch contains clean atomic commits with green tests.

### Example
```bash
git rebase -i main
```

## Step: ght-08-reset-bisect-state
```yaml
id: ght-08-reset-bisect-state
title: Reset bisect state to restore non-detached HEAD
kind: guardrail
order: 8
expect_status: PASS
deprecated: false
depends_on:
  - step_id: ght-05-run-bisect-pytest
    kind: safety_gate
    reason: Always exit bisect detached HEAD state after identifying the bad commit.
uses_tools:
  - tool_id: git-cli
    role: guard_cli
requires_flags:
  - flag_id: git--bisect
    documented_syntax: "git bisect start"
examples:
  - id: ex-ght-08
    title: Cleanly exit bisect state
    command: "git bisect reset"
    expected_output: "Previous HEAD position was ... Switched to branch 'triage/regression'"
    exit_code: 0
    verified_at: "2026-12-01T14:15:00Z"
claims: []
conflicts_with: []
```
### Instruction
After `git bisect start` and automated runs finish, always execute `git bisect reset` so the repository does not stay on a detached HEAD.

### Done Criteria
`git status` confirms HEAD is attached to the triage branch.

### Example
```bash
git bisect reset
```
