"""Tests for Relate-inspired features: TOON/WikiLinks packet compiler, Software Design X-Ray,
non-mutating Graph Diff View, high-level semantic MCP stdio server, CLI flags, and FastAPI routes.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from skillledger.diff import compute_skill_xray, diff_skill_markdown
from skillledger.engine import recall as engine_recall
from skillledger.mcp_server import TOOLS_SPEC, handle_mcp_request
from skillledger.toon import compile_recall_packet, format_toon
from tests.conftest import (
    DATA_DIR,
    MANIFEST_PATH,
    MCP_CONFIG_PATH,
    ROOT,
    STORE_PATH,
    read_manifest_sha256,
    sha256_file,
)

CANDIDATE_SKILL_MD = """---
id: relate-cypher25-search
name: Relate Cypher 25 Vector & Fulltext Search
version: "2.1"
domain: relate-cli
summary: Updated candidate skill with fixed --mode envelope syntax and new TOON step.
status: active
updated_at: "2026-12-12T00:00:00Z"
---

## Step: rcs-01-vector-search
```yaml
id: rcs-01-vector-search
title: Query Vector Index with SEARCH clause
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools:
  - tool_id: relate-query
requires_flags:
  - flag_id: relate-query--read-only
    documented_syntax: "--read-only"
  - flag_id: relate-query--safe
    documented_syntax: "--safe"
  - flag_id: relate-query--mode
    documented_syntax: "--mode envelope"
examples:
  - id: ex-rcs-01
    title: Safe vector SEARCH
    command: 'relate --database data/skillledger.rl --read-only --safe --mode envelope "MATCH (st:Step) RETURN st.id LIMIT 5"'
    expected_output: '{"columns":["st.id"]}'
    exit_code: 0
```
### Instruction
Run Cypher 25 vector SEARCH using `--mode envelope` (space separator).

### Done Criteria
Exit code 0 under `--read-only --safe`.

## Step: rcs-99-toon-export
```yaml
id: rcs-99-toon-export
title: Emit Compact TOON Recall Packet
kind: script_backed
order: 2
expect_status: PASS
deprecated: false
depends_on:
  - step_id: rcs-01-vector-search
    kind: prerequisite
uses_tools:
  - tool_id: relate-query
requires_flags:
  - flag_id: relate-query--mode-equals-invalid
    documented_syntax: "--mode=envelope"
examples: []
```
### Instruction
Export compact TOON table packet for coding agents.

### Done Criteria
TOON header printed cleanly.
"""


def test_toon_formatter_and_packet_compiler() -> None:
    toon_tbl = format_toon(
        ["id", "title", "note"],
        [
            {"id": "s1", "title": "Run query, safely", "note": 'Use "quote"'},
            {"id": "s2", "title": "Clean step", "note": None},
        ],
        name="steps",
    )
    assert toon_tbl.startswith("steps[2]{id,title,note}:")
    assert '"Run query, safely"' in toon_tbl
    assert "null" in toon_tbl

    rec = engine_recall(STORE_PATH, task="Run Cypher 25 vector and fulltext search safely in Relate", k=6)
    toon_pkt = compile_recall_packet(rec, fmt="toon")
    md_pkt = compile_recall_packet(rec, fmt="markdown")
    wiki_pkt = compile_recall_packet(rec, fmt="wikilinks")

    assert toon_pkt["format"] == "toon"
    assert toon_pkt["text"].startswith(f"steps[{len(rec['steps'])}]{{")
    assert toon_pkt["tokens"] > 0

    assert md_pkt["format"] == "markdown"
    assert "# Compiled Subgraph for:" in md_pkt["text"]

    assert wiki_pkt["format"] == "wikilinks"
    assert "[[" in wiki_pkt["text"] and "]]" in wiki_pkt["text"]


def test_skill_xray_and_remediation_patches() -> None:
    expected_sha = read_manifest_sha256()
    xray = compute_skill_xray(STORE_PATH)

    assert len(xray["skills"]) >= 8
    assert xray["summary"]["total_skills"] == len(xray["skills"])
    assert xray["summary"]["total_patches"] == len(xray["patches"])
    assert len(xray["patches"]) > 0

    for sk in xray["skills"]:
        assert 0 <= sk["health_score"] <= 100
        assert sk["risk_tier"] in ("critical", "attention", "healthy")
        assert 0.0 <= sk["trace_pass_rate_pct"] <= 100.0
        assert 0.0 <= sk["example_coverage_pct"] <= 100.0

    for patch in xray["patches"]:
        assert patch["kind"]
        assert patch["before"]
        assert patch["after"]

    assert sha256_file(STORE_PATH) == expected_sha


def test_diff_skill_markdown_non_mutating_and_sha_invariance() -> None:
    expected_sha = read_manifest_sha256()
    assert sha256_file(STORE_PATH) == expected_sha

    diff = diff_skill_markdown(
        STORE_PATH,
        markdown=CANDIDATE_SKILL_MD,
        filename="relate-cypher25-search.md",
    )

    assert diff["skill_id"] == "relate-cypher25-search"
    sm = diff["summary"]
    assert sm["nodes_added"] >= 1
    assert sm["nodes_removed"] >= 1
    assert sm["contract_warnings"] >= 1  # relate-query--mode-equals-invalid is removed in tools.json

    statuses = {n["id"]: n["diff_status"] for n in diff["node_diffs"]}
    assert statuses["rcs-99-toon-export"] == "ADDED"

    assert any(w["flag_id"] == "relate-query--mode-equals-invalid" for w in diff["contract_warnings"])
    assert len(diff["nodes"]) > 0
    assert len(diff["edges"]) > 0

    assert sha256_file(STORE_PATH) == expected_sha


def test_semantic_mcp_stdio_and_read_only_guards() -> None:
    expected_sha = read_manifest_sha256()
    cfg = json.loads(MCP_CONFIG_PATH.read_text(encoding="utf-8"))
    assert "skillledger_semantic" in cfg["mcpServers"]
    assert "skillledger_relate" in cfg["mcpServers"]

    # Unit check in-process request dispatcher
    init_resp = handle_mcp_request({"jsonrpc": "2.0", "id": 1, "method": "initialize"}, db_path=STORE_PATH)
    assert init_resp is not None and "result" in init_resp

    list_resp = handle_mcp_request({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, db_path=STORE_PATH)
    assert list_resp is not None
    listed_names = {t["name"] for t in list_resp["result"]["tools"]}
    assert listed_names == {t["name"] for t in TOOLS_SPEC}
    assert {
        "skillledger_recall",
        "skillledger_audit",
        "skillledger_whatif",
        "skillledger_bitemporal",
        "skillledger_xray",
        "skillledger_diff_skill",
        "skillledger_readonly_cypher",
    }.issubset(listed_names)

    # End-to-end stdio JSON-RPC test via `python -m skillledger mcp`
    requests = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "skillledger_recall",
                "arguments": {"task": "safe mode", "k": 4, "format": "toon"},
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "skillledger_xray", "arguments": {}},
        },
        {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "skillledger_diff_skill",
                "arguments": {"markdown": CANDIDATE_SKILL_MD, "filename": "relate-cypher25-search.md"},
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "skillledger_readonly_cypher",
                "arguments": {"cypher": "CREATE (x:TestNode {id: 'bad'}) RETURN x"},
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "skillledger_whatif",
                "arguments": {"flag_id": "relate-query--mode"},
            },
        },
    ]

    proc = subprocess.run(
        [sys.executable, "-m", "skillledger", "mcp"],
        input="\n".join(json.dumps(r) for r in requests) + "\n",
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    assert proc.returncode == 0, f"MCP process failed: {proc.stderr}"

    responses = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    by_id = {r["id"]: r for r in responses if "id" in r}

    assert by_id[3]["result"]["isError"] is False
    assert "steps[" in by_id[3]["result"]["content"][0]["text"]

    assert by_id[4]["result"]["isError"] is False
    xray_out = json.loads(by_id[4]["result"]["content"][0]["text"])
    assert xray_out["summary"]["total_skills"] >= 8

    assert by_id[5]["result"]["isError"] is False
    diff_out = json.loads(by_id[5]["result"]["content"][0]["text"])
    assert diff_out["summary"]["nodes_added"] >= 1

    assert by_id[6]["result"]["isError"] is True
    assert "ReadOnlyViolation" in by_id[6]["result"]["content"][0]["text"]

    assert by_id[7]["result"]["isError"] is False
    whatif_out = json.loads(by_id[7]["result"]["content"][0]["text"])
    assert whatif_out["sha256_unchanged"] is True

    assert sha256_file(STORE_PATH) == expected_sha


def test_cli_toon_xray_and_diff(tmp_path: Path) -> None:
    expected_sha = read_manifest_sha256()
    cand_file = tmp_path / "relate-cypher25-search.md"
    cand_file.write_text(CANDIDATE_SKILL_MD, encoding="utf-8")

    r_toon = subprocess.run(
        [sys.executable, "-m", "skillledger", "recall", "safe mode", "--k", "4", "--toon"],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=45,
    )
    assert r_toon.returncode == 0, r_toon.stderr
    assert r_toon.stdout.startswith("steps[")

    r_xray = subprocess.run(
        [sys.executable, "-m", "skillledger", "xray", "--json"],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=45,
    )
    assert r_xray.returncode == 0, r_xray.stderr
    xray_json = json.loads(r_xray.stdout)
    assert len(xray_json["skills"]) >= 8

    r_diff = subprocess.run(
        [sys.executable, "-m", "skillledger", "diff", str(cand_file), "--json"],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=45,
    )
    assert r_diff.returncode == 0, r_diff.stderr
    diff_json = json.loads(r_diff.stdout)
    assert diff_json["skill_id"] == "relate-cypher25-search"
    assert diff_json["summary"]["nodes_added"] >= 1

    assert sha256_file(STORE_PATH) == expected_sha


def test_api_xray_and_diff_endpoints() -> None:
    fastapi = pytest.importorskip("fastapi")
    _ = fastapi
    from fastapi.testclient import TestClient

    from skillledger.api import create_app
    from skillledger.config import SkillLedgerSettings

    expected_sha = read_manifest_sha256()
    settings = SkillLedgerSettings(
        db_path=STORE_PATH,
        manifest_path=MANIFEST_PATH,
        corpus_dir=DATA_DIR / "corpus",
        json_export_dir=DATA_DIR / "json_export",
        seed_bundle_path=ROOT / "web" / "public" / "seed_bundle.json",
        warmup_embedder=False,
    )

    with TestClient(create_app(settings)) as client:
        xr = client.get("/api/xray")
        assert xr.status_code == 200
        xr_json = xr.json()
        assert len(xr_json["skills"]) >= 8
        assert xr_json["cypher_trace"]["mode"] == "READ"

        df = client.post(
            "/api/diff",
            json={"filename": "relate-cypher25-search.md", "markdown": CANDIDATE_SKILL_MD},
        )
        assert df.status_code == 200
        df_json = df.json()
        assert df_json["summary"]["nodes_added"] >= 1
        assert df_json["summary"]["contract_warnings"] >= 1
        assert df_json["cypher_trace"]["mode"] == "READ"

        bad = client.post(
            "/api/diff",
            json={"filename": "../evil.md", "markdown": CANDIDATE_SKILL_MD},
        )
        assert bad.status_code == 422

    assert sha256_file(STORE_PATH) == expected_sha
