"""Parity tests asserting Python relate.connect(read_only=True) == Relate CLI --read-only --safe --mode envelope for q01-q06."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import pytest
import relate

from skillledger.embedder import embed_texts
from skillledger.engine import sanitize_fulltext_query
from tests.conftest import (
    QUERIES_DIR,
    ROOT,
    STORE_PATH,
    normalize_val,
    run_relate_cli,
)

SAMPLE_TASK_QUERY = "Run Cypher 25 vector and fulltext search safely in Relate"


def _cli_json_from_stdout(stdout: str) -> dict[str, Any]:
    """Extract the JSON envelope object from relate CLI stdout."""
    for line in stdout.splitlines():
        s = line.strip()
        if s.startswith("{") and s.endswith("}"):
            return json.loads(s)
    # Fallback: parse entire stdout if multiline JSON
    idx = stdout.find("{")
    assert idx != -1, f"No JSON envelope found in CLI stdout:\n{stdout}"
    return json.loads(stdout[idx:])


def _run_both(query_file: str, params: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    cypher = (QUERIES_DIR / query_file).read_text(encoding="utf-8")

    # 1. Python relate.connect(..., read_only=True)
    conn = relate.connect(str(STORE_PATH), read_only=True)
    try:
        py_rows = conn.execute(cypher, params).fetchall()
    finally:
        conn.close()

    # 2. Relate CLI --read-only --safe --mode envelope
    cli_args = [
        "--database",
        str(STORE_PATH),
        "--read-only",
        "--safe",
        "--mode",
        "envelope",
    ]
    for k, v in params.items():
        cli_args.extend(["--param", f"{k}={json.dumps(v)}"])
    cli_args.append(cypher)

    res = run_relate_cli(cli_args)
    assert res.returncode == 0, (
        f"Relate CLI failed on {query_file} (rc={res.returncode}):\n"
        f"STDOUT: {res.stdout}\nSTDERR: {res.stderr}"
    )
    envelope = _cli_json_from_stdout(res.stdout)
    cli_rows = envelope["rows"]
    return py_rows, cli_rows


def _pick_test_flag_and_scope() -> tuple[str, str]:
    conn = relate.connect(str(STORE_PATH), read_only=True)
    try:
        flag_row = conn.execute(
            "MATCH (st:Step)-[:REQUIRES_FLAG]->(f:Flag) "
            "WHERE f.live_status = 'active' "
            "RETURN f.id AS id ORDER BY f.id LIMIT 1"
        ).fetchone()
        claim_row = conn.execute(
            "MATCH (c:Claim) RETURN c.scope AS scope ORDER BY c.id LIMIT 1"
        ).fetchone()
    finally:
        conn.close()
    assert flag_row is not None, "Expected at least one active Flag linked to a Step"
    assert claim_row is not None, "Expected at least one Claim node"
    return str(flag_row["id"]), str(claim_row["scope"])


def test_q01_through_q06_python_vs_cli_parity() -> None:
    assert STORE_PATH.exists(), f"Missing store: {STORE_PATH}"
    q_vec = embed_texts([SAMPLE_TASK_QUERY])[0]
    flag_id, claim_scope = _pick_test_flag_and_scope()

    cases: list[tuple[str, dict[str, Any]]] = [
        (
            "q01_task_subgraph.cypher",
            {
                "q_vec": q_vec,
                "q_text": sanitize_fulltext_query(SAMPLE_TASK_QUERY),
                "k": 6,
                "top_seeds": 3,
            },
        ),
        ("q02_flag_drift.cypher", {}),
        ("q03_contradiction_audit.cypher", {}),
        ("q04_coverage_gaps.cypher", {}),
        ("q05_whatif_flag_deprecation.cypher", {"flag_id": flag_id}),
        (
            "q06_bitemporal_audit.cypher",
            {"scope": claim_scope, "as_of": "2026-11-20T00:00:00Z"},
        ),
    ]

    for query_file, params in cases:
        py_rows, cli_rows = _run_both(query_file, params)
        assert len(py_rows) > 0, f"Expected non-empty rows for {query_file}"
        norm_py = sorted(
            [normalize_val(dict(r)) for r in py_rows],
            key=lambda x: json.dumps(x, sort_keys=True),
        )
        norm_cli = sorted(
            [normalize_val(r) for r in cli_rows],
            key=lambda x: json.dumps(x, sort_keys=True),
        )
        assert norm_py == norm_cli, f"Row parity mismatch on {query_file}"
