"""Unit and integration tests for engine guards, cycle fallback, corpus integrity, CLI, and store manager."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
import relate

from skillledger.cli import main as cli_main
from skillledger.config import SkillLedgerSettings
from skillledger.engine import (
    ReadOnlyViolation,
    _plan_has_outer_bound,
    topological_order_steps,
    validate_readonly_cypher,
    whatif,
)
from skillledger.graph_adapter import make_cypher_record, to_task_subgraph_payload
from skillledger.ingest import load_schema_statements, parse_corpus
from tests.conftest import DATA_DIR, MANIFEST_PATH, QUERIES_DIR, ROOT, STORE_PATH, sha256_file


def _run_cli(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "skillledger", *args],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )


def test_validate_readonly_cypher_guards_and_plan_chains() -> None:
    conn = relate.connect(str(STORE_PATH), read_only=True)
    try:
        # List comprehension with '*' must NOT be falsely rejected as unbounded relationship
        ops = validate_readonly_cypher(
            conn,
            "WITH [x IN [1, 2] | x * 2] AS doubled MATCH (s:Skill) RETURN doubled, s.id LIMIT 5",
        )
        assert len(ops) > 0

        ops_ret = validate_readonly_cypher(conn, "RETURN [x IN [1, 2] | x * 2] AS doubled")
        assert len(ops_ret) > 0

        # Stacked EXPLAIN/PROFILE before write statement MUST be rejected
        with pytest.raises(ReadOnlyViolation):
            validate_readonly_cypher(conn, "EXPLAIN PROFILE MATCH (n) DETACH DELETE n")

        # Unbounded relationship patterns still rejected
        with pytest.raises(ReadOnlyViolation):
            validate_readonly_cypher(conn, "MATCH (a:Step)-[:DEPENDS_ON*]->(b:Step) RETURN a.id LIMIT 5")
        with pytest.raises(ReadOnlyViolation):
            validate_readonly_cypher(conn, "MATCH (a:Step)<-[r*]-(b:Step) RETURN a.id LIMIT 5")
    finally:
        conn.close()

    # Generalized linear wrapper chain detection
    assert _plan_has_outer_bound(
        {
            "operator": "Projection",
            "details": "1 item(s)",
            "children": [{"operator": "Limit", "details": "5", "children": []}],
        }
    )
    assert _plan_has_outer_bound(
        {
            "root": {
                "operator": "ProduceResults",
                "details": "2 item(s)",
                "children": [
                    {
                        "operator": "Projection",
                        "details": "2 item(s)",
                        "children": [
                            {
                                "operator": "Sort",
                                "details": "s.id ASC",
                                "children": [{"operator": "Top", "details": "5", "children": []}],
                            }
                        ],
                    }
                ],
            }
        }
    )
    assert not _plan_has_outer_bound(
        {
            "root": {
                "operator": "ProduceResults",
                "details": "1 item(s)",
                "children": [
                    {
                        "operator": "NodeByLabelScan",
                        "details": "(n:Step)",
                        "children": [{"operator": "CallSubquery", "details": "", "children": []}],
                    }
                ],
            }
        }
    )


def test_topological_order_steps_cycle_fallback() -> None:
    rows = [
        {
            "step_id": "step-b",
            "skill_id": "sk-1",
            "step_order": 2,
            "prereqs": [{"from": "step-b", "to": "step-a", "kind": "prerequisite"}],
        },
        {
            "step_id": "step-a",
            "skill_id": "sk-1",
            "step_order": 1,
            "prereqs": [{"from": "step-a", "to": "step-b", "kind": "prerequisite"}],
        },
    ]
    ordered, edges = topological_order_steps(rows)
    assert [r["step_id"] for r in ordered] == ["step-a", "step-b"]
    assert len(edges) == 2


def test_parse_corpus_dangling_reference_detection(tmp_path: Path) -> None:
    corpus_copy = tmp_path / "corpus"
    shutil.copytree(DATA_DIR / "corpus", corpus_copy)

    # Inject a skill referencing an unknown tool_id
    bad_skill = corpus_copy / "skills" / "dangling-test.md"
    bad_skill.write_text(
        """---
id: dangling-skill
name: Dangling Reference Skill
---

## Step: dang-01
```yaml
id: dang-01
title: Dangling tool ref
kind: script_backed
order: 1
uses_tools:
  - tool_id: nonexistent-tool-xyz
```
### Instruction
Test dangling tool reference detection.
### Done Criteria
Raises ValueError.
""",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Dangling reference in uses_tool"):
        parse_corpus(corpus_dir=corpus_copy, repo_root=tmp_path)

    bad_skill.unlink()

    # Inject a trace referencing an unknown step_id
    traces_file = corpus_copy / "traces.jsonl"
    traces_file.write_text(
        traces_file.read_text(encoding="utf-8").rstrip("\n")
        + "\n"
        + json.dumps({"id": "tr-dangling-1", "step_id": "missing-step-999", "observed_status": "PASS"})
        + "\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Dangling reference in grounded_in"):
        parse_corpus(corpus_dir=corpus_copy, repo_root=tmp_path)


def test_q04_oneway_conflict_not_dropped(tmp_path: Path) -> None:
    db = tmp_path / "oneway.rl"
    conn = relate.connect(str(db))
    try:
        for stmt in load_schema_statements():
            conn.execute(stmt)
        conn.execute("CREATE (:Skill {id: 'sk1', name: 'S1', total_tokens: 10})")
        conn.execute(
            "CREATE (a:Step {id: 'step-z', skill_id: 'sk1', title: 'Z', kind: 'guardrail', deprecated: false}), "
            "(b:Step {id: 'step-a', skill_id: 'sk1', title: 'A', kind: 'guardrail', deprecated: false}), "
            "(a)-[:CONFLICTS_WITH {reason: 'one-way test', severity: 'high'}]->(b)"
        )
    finally:
        conn.close()

    q04 = (QUERIES_DIR / "q04_coverage_gaps.cypher").read_text(encoding="utf-8")
    rconn = relate.connect(str(db), read_only=True)
    try:
        rows = rconn.execute(q04).fetchall()
    finally:
        rconn.close()

    conflicts = [r for r in rows if r["audit_kind"] == "CONFLICT_PAIR"]
    assert len(conflicts) == 1
    assert conflicts[0]["step_id"] == "step-z"
    assert conflicts[0]["conflict_step_id"] == "step-a"


def test_whatif_zero_consumer_flag(tmp_path: Path) -> None:
    db = tmp_path / "zero_consumer.rl"
    shutil.copy2(STORE_PATH, db)
    conn = relate.connect(str(db))
    try:
        conn.execute(
            "CREATE (:Flag {id: 'unused_test_flag', tool_id: 'relate_cli', name: '--unused-test', live_status: 'active'})"
        )
    finally:
        conn.close()

    before = sha256_file(db)
    res = whatif(db_path=db, flag_id="unused_test_flag")
    assert res["flag_id"] == "unused_test_flag"
    assert res["flag_name"] == "--unused-test"
    assert res["direct_count"] == 0
    assert res["transitive_count"] == 0
    assert res["impacts"] == []
    assert res["patches"] == []
    assert res["rollback_verified"] is True
    assert res["sha256_unchanged"] is True
    assert sha256_file(db) == before


def test_cli_commands_and_adapter_forwarding(capsys: pytest.CaptureFixture[str]) -> None:
    before_sha = sha256_file(STORE_PATH)

    # 1. recall --mode fulltext --json
    assert cli_main(["recall", "safe mode", "--mode", "fulltext", "--json"]) == 0
    ft_out = json.loads(capsys.readouterr().out)
    assert ft_out["mode"] == "fulltext"
    assert len(ft_out["steps"]) > 0
    seed_steps = [s for s in ft_out["steps"] if s["step_id"] in s.get("matched_by_seeds", [])]
    assert seed_steps and seed_steps[0]["ft_score"] is not None
    assert seed_steps[0]["vec_score"] is None

    # Adapter forwards vecScore/ftScore/vecRank/ftRank & timings cleanly
    payload = to_task_subgraph_payload(ft_out)
    adapted_seeds = [s for s in payload["steps"] if s["isSeed"]]
    assert adapted_seeds[0]["ftScore"] is not None
    assert adapted_seeds[0]["vecScore"] is None
    rec = make_cypher_record(
        record_id="r1",
        label="test",
        query_name="q01",
        cypher="RETURN 1",
        params={},
        row_count=1,
        elapsed_ms=2.5,
        timings={"parseMs": 0.4, "planMs": 0.6, "executeMs": 1.2, "planCache": "hit"},
    )
    assert rec["parseMs"] == 0.4
    assert rec["planMs"] == 0.6
    assert rec["executeMs"] == 1.2
    assert rec["planCache"] == "hit"

    # 2. Pick a flag with DIRECT_PATCH_REQUIRED hits and test whatif --patch --json and patch-preview --json
    conn = relate.connect(str(STORE_PATH), read_only=True)
    try:
        flag_row = conn.execute(
            "MATCH (:Step)-[:REQUIRES_FLAG]->(f:Flag) WHERE f.live_status = 'active' RETURN f.id AS id ORDER BY f.id LIMIT 1"
        ).fetchone()
    finally:
        conn.close()
    assert flag_row is not None
    fid = str(flag_row["id"])

    assert cli_main(["whatif", fid, "--patch", "--json"]) == 0
    wi_out = json.loads(capsys.readouterr().out)
    assert wi_out["rollback_verified"] is True
    assert wi_out["sha256_unchanged"] is True
    assert len(wi_out["patches"]) >= 1
    assert "--- a/" in wi_out["patches"][0]["unified_diff"]

    assert cli_main(["patch-preview", fid, "--json"]) == 0
    pp_out = json.loads(capsys.readouterr().out)
    assert pp_out["patch_count"] == len(pp_out["patches"]) >= 1
    first_patch = pp_out["patches"][0]
    for key in ("skill_id", "step_id", "source_file", "line_no", "documented_syntax", "replacement_flag"):
        assert key in first_patch

    # 3. bitemporal --json & explain q01 --json
    bt_proc = _run_cli(["bitemporal", "all", "2026-11-20T00:00:00Z", "--json"])
    assert bt_proc.returncode == 0, bt_proc.stderr
    bt_out = json.loads(bt_proc.stdout)
    assert len(bt_out["claims"]) > 0

    exp_proc = _run_cli(["explain", "q01", "--json"])
    assert exp_proc.returncode == 0, exp_proc.stderr
    exp_out = json.loads(exp_proc.stdout)
    assert len(exp_out["operators"]) > 0

    assert sha256_file(STORE_PATH) == before_sha


def test_ingest_skill_conflict_409_and_rollback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fastapi = pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from pydantic import SecretStr
    from skillledger.api import create_app
    from skillledger import store_manager

    committed_sha = sha256_file(STORE_PATH)
    corpus_copy = tmp_path / "corpus"
    shutil.copytree(DATA_DIR / "corpus", corpus_copy)
    db_copy = tmp_path / "skillledger.rl"
    shutil.copy2(STORE_PATH, db_copy)
    manifest_copy = tmp_path / "MANIFEST.sha256"
    shutil.copy2(MANIFEST_PATH, manifest_copy)
    seed_bundle_copy = tmp_path / "seed_bundle.json"
    shutil.copy2(ROOT / "web" / "public" / "seed_bundle.json", seed_bundle_copy)
    original_seed = seed_bundle_copy.read_bytes()
    original_export = tmp_path / "json_export" / "previous.json"
    original_export.parent.mkdir()
    original_export.write_text("{}", encoding="utf-8")

    settings = SkillLedgerSettings(
        db_path=db_copy,
        manifest_path=manifest_copy,
        corpus_dir=corpus_copy,
        json_export_dir=tmp_path / "json_export",
        seed_bundle_path=seed_bundle_copy,
        admin_token=SecretStr("secret-token"),
        warmup_embedder=False,
        rebuild_seed_bundle=True,
    )

    existing_filename = sorted((corpus_copy / "skills").glob("*.md"))[0].name
    unique_md = """---
id: unique-collision-skill
name: Unique Collision Skill
---

## Step: ucs-01
```yaml
id: ucs-01
title: Collision filename check
kind: guardrail
order: 1
```
### Instruction
Ensure existing filename returns 409 Conflict.
### Done Criteria
HTTP 409 returned.
"""

    app = create_app(settings)
    headers = {"Authorization": "Bearer secret-token"}
    with TestClient(app) as client:
        resp_409 = client.post(
            "/api/ingest/skill",
            headers=headers,
            json={"filename": existing_filename, "markdown": unique_md, "rebuild_seed_bundle": False},
        )
        assert resp_409.status_code == 409, resp_409.text

        write_text = store_manager._atomic_write_text

        def fail_seed_write(path, content):
            if path == seed_bundle_copy:
                raise RuntimeError("Simulated seed write failure")
            write_text(path, content)

        monkeypatch.setattr(store_manager, "_atomic_write_text", fail_seed_write)
        rollback_target = corpus_copy / "skills" / "rollback-skill.md"
        rollback_md = unique_md.replace("unique-collision-skill", "rollback-skill-id").replace("ucs-01", "rbs-01")
        with pytest.raises(RuntimeError, match="Simulated seed write failure"):
            client.post(
                "/api/ingest/skill",
                headers=headers,
                json={"filename": "rollback-skill.md", "markdown": rollback_md, "rebuild_seed_bundle": True},
            )
        assert not rollback_target.exists()
        assert sha256_file(db_copy) == committed_sha
        assert manifest_copy.read_bytes() == MANIFEST_PATH.read_bytes()
        assert seed_bundle_copy.read_bytes() == original_seed
        assert list(original_export.parent.iterdir()) == [original_export]
        assert original_export.read_text(encoding="utf-8") == "{}"
        assert client.get("/api/stats").status_code == 200

    assert sha256_file(STORE_PATH) == committed_sha
