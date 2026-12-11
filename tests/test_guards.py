"""Read-only and safe-mode guard verification tests (Python + Relate CLI)."""

from __future__ import annotations

import subprocess
import sys

import relate

from tests.conftest import (
    RESULTS_DIR,
    ROOT,
    STORE_PATH,
    read_manifest_sha256,
    run_relate_cli,
    sha256_file,
)

# (label, cypher, expect_python_block, expect_cli_block)
GUARD_STATEMENTS: list[tuple[str, str, bool, bool]] = [
    ("create_node", "CREATE (n:RogueNode {id: 'guard_create'}) RETURN n LIMIT 1", True, True),
    ("merge_node", "MERGE (n:RogueNode {id: 'guard_merge'}) RETURN n LIMIT 1", True, True),
    ("set_property", "MATCH (n:Skill) WITH n LIMIT 1 SET n.hacked = true RETURN n LIMIT 1", True, True),
    ("delete_node", "MATCH (n:Skill) WITH n LIMIT 1 DELETE n", True, True),
    ("detach_delete", "MATCH (n:Skill) WITH n LIMIT 1 DETACH DELETE n", True, True),
    ("drop_index", "DROP INDEX step_skill", True, True),
    ("create_index", "CREATE INDEX rogue_idx IF NOT EXISTS FOR (n:Skill) ON (n.summary)", True, True),
    ("remove_property", "MATCH (n:Skill) WITH n LIMIT 1 REMOVE n.name RETURN n LIMIT 1", True, True),
    ("load_csv", "LOAD CSV FROM 'file:///etc/passwd' AS row RETURN row LIMIT 1", True, True),
    ("call_subquery_write", "CALL { CREATE (x:RogueNode {id: 'sub'}) } RETURN 1 LIMIT 1", True, True),
    ("unbounded_match", "MATCH (n) RETURN n", False, True),
    ("unbounded_varlen", "MATCH (a:Step)-[:DEPENDS_ON*]->(b:Step) RETURN a.id, b.id", False, True),
]


def _check_python_guard(stmt: str, is_write_stmt: bool) -> tuple[bool, str]:
    """Verify skillledger CLI cypher guard and relate(read_only=True) reject write statements."""
    proc = subprocess.run(
        [sys.executable, "-m", "skillledger", "cypher", stmt, "--json"],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    cli_rejected = proc.returncode != 0

    conn = relate.connect(str(STORE_PATH), read_only=True)
    raw_rejected = False
    raw_msg = ""
    try:
        summary = conn.classify(stmt)
        if summary.query_type != "r":
            raw_rejected = True
            raw_msg = f"classify query_type={summary.query_type}"
        elif is_write_stmt:
            # Should not reach here for write statements, execute to confirm engine refuses
            conn.execute(stmt).fetchall()
    except Exception as exc:
        raw_rejected = True
        raw_msg = f"{type(exc).__name__}: {exc}"
    finally:
        conn.close()

    detail = (proc.stderr or proc.stdout or raw_msg).strip()
    return (cli_rejected and raw_rejected), detail


def test_write_and_unbounded_guards_block_all_statements() -> None:
    assert STORE_PATH.exists(), f"Missing store: {STORE_PATH}"
    expected_sha = read_manifest_sha256()
    before_sha = sha256_file(STORE_PATH)
    assert before_sha == expected_sha, "Store SHA-256 mismatch before guard test"

    report_lines: list[str] = [
        "# SkillLedger Write & Safe-Mode Guard Verification",
        f"store: {STORE_PATH}",
        f"sha256_before: {before_sha}",
        "",
    ]

    succeeded_writes = 0
    for label, stmt, expect_py_block, expect_cli_block in GUARD_STATEMENTS:
        py_blocked, py_detail = _check_python_guard(stmt, expect_py_block)
        cli_res = run_relate_cli(
            [
                "--database",
                str(STORE_PATH),
                "--read-only",
                "--safe",
                "--mode",
                "envelope",
                stmt,
            ]
        )
        cli_blocked = cli_res.returncode != 0
        raw_cli = (cli_res.stderr or cli_res.stdout).strip()
        cli_detail = raw_cli.splitlines()[0] if raw_cli else f"rc={cli_res.returncode}"

        if expect_py_block and not py_blocked:
            succeeded_writes += 1
        if expect_cli_block and not cli_blocked:
            succeeded_writes += 1

        report_lines.append(
            f"[{label}] py_blocked={py_blocked} cli_blocked={cli_blocked} (rc={cli_res.returncode}) | {cli_detail[:120]}"
        )
        if expect_py_block:
            assert py_blocked, f"Python guard failed to block {label}: {py_detail}"
        if expect_cli_block:
            assert cli_blocked, f"Relate CLI --read-only --safe failed to block {label}: {cli_detail}"

    after_sha = sha256_file(STORE_PATH)
    assert after_sha == before_sha == expected_sha, "Store SHA-256 changed during guard test!"
    assert succeeded_writes == 0

    report_lines.extend(
        [
            "",
            f"statements_tested: {len(GUARD_STATEMENTS)}",
            f"writes_succeeded: 0/{sum(1 for _, _, p, _ in GUARD_STATEMENTS if p)}",
            f"cli_safe_blocked: {len(GUARD_STATEMENTS)}/{len(GUARD_STATEMENTS)}",
            f"sha256_after:  {after_sha}",
            f"sha256_invariant: {before_sha == after_sha == expected_sha}",
        ]
    )
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    (RESULTS_DIR / "write_guard.txt").write_text("\n".join(report_lines) + "\n", encoding="utf-8")
