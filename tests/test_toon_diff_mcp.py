"""Tests for TOON/WikiLinks packet compilation, Skill X-Ray, Graph Diff, and Semantic MCP server."""

from __future__ import annotations

import json
import subprocess
import sys

from skillledger.diff import compute_remediation_patches, compute_skill_xray, diff_skill_markdown
from skillledger.engine import audit, recall
from skillledger.toon import compile_recall_packet, format_toon
from tests.conftest import (
    DATA_DIR,
    MCP_CONFIG_PATH,
    ROOT,
    STORE_PATH,
    read_manifest_sha256,
    sha256_file,
)


def test_toon_formatter_and_compile_recall_packet_savings() -> None:
    cols = ["order", "step_id", "title", "flags"]
    rows = [
        {"order": 1, "step_id": "s-1", "title": "Open, store", "flags": "--read-only"},
        {"order": 2, "step_id": "s-2", "title": "Query: graph", "flags": "--mode envelope"},
    ]
    toon_txt = format_toon(cols, rows, name="steps")
    assert toon_txt.startswith("steps[2]{order,step_id,title,flags}:")
    assert '"Open, store"' in toon_txt
    assert '"Query: graph"' in toon_txt

    rec = recall(STORE_PATH, task="Run Cypher 25 vector and fulltext search safely in Relate", k=6, top_seeds=4)
    pkt_toon = compile_recall_packet(rec, fmt="toon")
    pkt_wiki = compile_recall_packet(rec, fmt="wikilinks")
    pkt_md = compile_recall_packet(rec, fmt="markdown")

    assert pkt_toon["format"] == "toon"
    assert pkt_wiki["format"] == "wikilinks"
    assert pkt_md["format"] == "markdown"
    assert pkt_toon["step_count"] == len(rec["steps"])
    assert pkt_toon["text"].startswith(f"steps[{len(rec['steps'])}]{{")
    assert "[[" in pkt_wiki["text"] and "]]" in pkt_wiki["text"]
    assert pkt_md["text"].startswith("# Compiled Subgraph for:")

    # Deterministic token savings: TOON is strictly smaller than Markdown subgraph & flat touched skills
    assert pkt_toon["tokens"] < pkt_md["tokens"]
    assert pkt_toon["tokens"] < rec["token_budget"]["flat_touched_skills_tokens"]

    # Determinism check
    assert compile_recall_packet(rec, fmt="toon") == pkt_toon


def test_xray_remediation_patches_and_skill_diff_real_corpus() -> None:
    expected_sha = read_manifest_sha256()
    before_sha = sha256_file(STORE_PATH)
    assert before_sha == expected_sha

    aud = audit(STORE_PATH)
    patches = compute_remediation_patches(aud)
    assert len(patches) > 0
    assert all({"kind", "severity", "skill_id", "step_id", "before", "after", "reason"} <= set(p.keys()) for p in patches)

    xray = compute_skill_xray(STORE_PATH)
    summary = xray["summary"]
    assert summary["total_skills"] >= 8
    assert summary["total_patches"] == len(patches)
    assert 0.0 <= summary["avg_health_score"] <= 100.0
    for sk in xray["skills"]:
        assert 0 <= sk["health_score"] <= 100
        assert sk["risk_tier"] in ("critical", "attention", "healthy")
        assert 0.0 <= sk["trace_pass_rate_pct"] <= 100.0

    # Real corpus SKILL.md diff: baseline should have zero changes and warn on deprecated flag
    skill_path = DATA_DIR / "corpus" / "skills" / "relate-cypher25-search.md"
    raw_md = skill_path.read_text(encoding="utf-8")
    baseline_diff = diff_skill_markdown(STORE_PATH, markdown=raw_md, filename=skill_path.name)
    assert baseline_diff["skill_id"] == "relate-cypher25-search"
    assert baseline_diff["summary"]["nodes_added"] == 0
    assert baseline_diff["summary"]["nodes_removed"] == 0
    assert baseline_diff["summary"]["nodes_changed"] == 0
    assert baseline_diff["summary"]["contract_warnings"] >= 1

    # Simulate fixing the deprecated db.index.vector.queryNodes flag in candidate markdown
    fixed_md = raw_md.replace(
        "  - flag_id: relate-query--vector-querynodes\n    documented_syntax: \"db.index.vector.queryNodes\"",
        "  - flag_id: relate-query--database\n    documented_syntax: \"--database PATH\"",
    ).replace(
        "title: Query vector index using legacy procedure call",
        "title: Cypher 25 vector SEARCH clause migration",
    )
    fixed_diff = diff_skill_markdown(STORE_PATH, markdown=fixed_md, filename=skill_path.name)
    assert fixed_diff["summary"]["nodes_changed"] >= 1
    assert fixed_diff["summary"]["edges_removed"] >= 1
    assert fixed_diff["summary"]["contract_warnings"] < baseline_diff["summary"]["contract_warnings"]
    assert len(fixed_diff["nodes"]) > 0
    assert len(fixed_diff["edges"]) > 0

    assert sha256_file(STORE_PATH) == before_sha == expected_sha


def test_semantic_mcp_server_stdio_end_to_end() -> None:
    expected_sha = read_manifest_sha256()
    before_sha = sha256_file(STORE_PATH)
    assert before_sha == expected_sha

    cfg = json.loads(MCP_CONFIG_PATH.read_text(encoding="utf-8"))
    servers = cfg.get("mcpServers", {})
    assert {"skillledger_relate", "skillledger_semantic"} <= servers.keys()
    sem_entry = servers["skillledger_semantic"]
    assert sem_entry["command"] == "python"
    assert sem_entry["args"] == ["-m", "skillledger", "mcp"]

    skill_md = (DATA_DIR / "corpus" / "skills" / "relate-cypher25-search.md").read_text(encoding="utf-8")
    requests = [
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "skillledger-pytest", "version": "1.0"},
            },
        },
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "skillledger_recall",
                "arguments": {
                    "task": "Run Cypher 25 vector and fulltext search safely in Relate",
                    "k": 6,
                    "top_seeds": 4,
                    "format": "toon",
                },
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "skillledger_audit", "arguments": {}},
        },
        {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {"name": "skillledger_whatif", "arguments": {"flag_id": "docker--cap-drop"}},
        },
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "skillledger_xray", "arguments": {}},
        },
        {
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "skillledger_diff_skill",
                "arguments": {"markdown": skill_md, "filename": "relate-cypher25-search.md"},
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {
                "name": "skillledger_readonly_cypher",
                "arguments": {"cypher": "CREATE (n:RogueSemanticMcp {id: 'blocked'}) RETURN n"},
            },
        },
    ]

    proc = subprocess.run(
        [sys.executable, *sem_entry["args"]],
        cwd=str(ROOT),
        input="".join(json.dumps(req) + "\n" for req in requests),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=45,
    )
    assert proc.returncode == 0, f"Semantic MCP server failed ({proc.returncode}): {proc.stderr}"

    responses: dict[int, dict] = {}
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        if "id" in msg:
            responses[msg["id"]] = msg

    assert responses[1]["result"]["serverInfo"]["name"] == "skillledger-semantic-mcp"
    tool_names = {t["name"] for t in responses[2]["result"]["tools"]}
    assert {
        "skillledger_recall",
        "skillledger_audit",
        "skillledger_whatif",
        "skillledger_xray",
        "skillledger_diff_skill",
        "skillledger_readonly_cypher",
    } <= tool_names

    # 3: skillledger_recall (TOON)
    rec_res = responses[3]["result"]
    assert rec_res["isError"] is False
    assert "steps[" in rec_res["content"][0]["text"]

    # 4: skillledger_audit
    aud_res = responses[4]["result"]
    assert aud_res["isError"] is False
    aud_json = json.loads(aud_res["content"][0]["text"])
    assert "summary" in aud_json and "flag_drift" in aud_json

    # 5: skillledger_whatif
    wi_res = responses[5]["result"]
    assert wi_res["isError"] is False
    wi_json = json.loads(wi_res["content"][0]["text"])
    assert wi_json["sha256_unchanged"] is True

    # 6: skillledger_xray
    xray_res = responses[6]["result"]
    assert xray_res["isError"] is False
    xray_json = json.loads(xray_res["content"][0]["text"])
    assert xray_json["summary"]["total_skills"] >= 8

    # 7: skillledger_diff_skill
    diff_res = responses[7]["result"]
    assert diff_res["isError"] is False
    diff_json = json.loads(diff_res["content"][0]["text"])
    assert diff_json["skill_id"] == "relate-cypher25-search"

    # 8: skillledger_readonly_cypher write block
    write_res = responses[8]["result"]
    assert write_res["isError"] is True
    assert "ReadOnlyViolation" in write_res["content"][0]["text"]

    assert sha256_file(STORE_PATH) == before_sha == expected_sha
