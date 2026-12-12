"""MCP stdio verification tests for SkillLedger Relate store."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

from tests.conftest import (
    MCP_CONFIG_PATH,
    RESULTS_DIR,
    ROOT,
    STORE_PATH,
    find_relate_exe,
    read_manifest_sha256,
    sha256_file,
)


def _resolve_mcp_command() -> list[str]:
    cfg = json.loads(MCP_CONFIG_PATH.read_text(encoding="utf-8"))
    servers = cfg.get("mcpServers", {})
    entry = servers.get("skillledger_relate") or servers.get("skillledger")
    assert entry is not None, "Missing 'skillledger_relate' or 'skillledger' entry in .mcp.json"
    cmd = entry["command"]
    resolved = shutil.which(cmd) or find_relate_exe()
    return [resolved, *entry["args"]]


def test_mcp_stdio_read_only_and_sha_invariance() -> None:
    assert STORE_PATH.exists(), f"Missing store: {STORE_PATH}"
    expected_sha = read_manifest_sha256()
    before_sha = sha256_file(STORE_PATH)
    assert before_sha == expected_sha, "Store SHA-256 does not match MANIFEST before MCP test"

    cmd = _resolve_mcp_command()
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
            "params": {"name": "get_schema", "arguments": {"sample_size": 50}},
        },
        {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "read_cypher",
                "arguments": {
                    "statement": "MATCH (s:Skill) RETURN s.id AS id, s.name AS name ORDER BY s.id LIMIT 10"
                },
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "read_cypher",
                "arguments": {
                    "statement": "CREATE (n:RogueMcpNode {id: 'blocked'}) RETURN n"
                },
            },
        },
    ]

    proc = subprocess.Popen(
        cmd,
        cwd=str(ROOT),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    assert proc.stdin is not None
    for req in requests:
        proc.stdin.write(json.dumps(req) + "\n")
    proc.stdin.flush()
    proc.stdin.close()

    stdout, stderr = proc.communicate(timeout=20)
    assert proc.returncode == 0, f"MCP server exited with {proc.returncode}: {stderr}"

    responses = {}
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        if "id" in msg:
            responses[msg["id"]] = msg

    assert 1 in responses and "result" in responses[1], "Missing initialize response"
    assert 2 in responses and "result" in responses[2], "Missing tools/list response"
    tool_names = [t["name"] for t in responses[2]["result"]["tools"]]
    assert "get_schema" in tool_names
    assert "read_cypher" in tool_names

    schema_res = responses[3]["result"]
    assert schema_res.get("isError") is False
    schema_payload = json.loads(schema_res["content"][0]["text"])
    assert len(schema_payload) > 0, "Expected non-empty schema from get_schema"

    read_res = responses[4]["result"]
    assert read_res.get("isError") is False
    read_payload = json.loads(read_res["content"][0]["text"])
    rows = read_payload.get("rows", [])
    assert len(rows) >= 8, f"Expected >= 8 Skill rows, got {len(rows)}"

    write_res = responses[5]
    write_refused = "error" in write_res or write_res.get("result", {}).get("isError") is True
    assert write_refused, f"Expected write Cypher via MCP to be refused, got: {write_res}"

    after_sha = sha256_file(STORE_PATH)
    assert after_sha == before_sha == expected_sha, "Store SHA-256 mutated after MCP calls!"

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    refusal_text = (
        write_res.get("error", {}).get("message")
        or write_res["result"]["content"][0]["text"]
    )
    (RESULTS_DIR / "mcp_check.txt").write_text(
        "\n".join(
            [
                f"command: {' '.join(['relate', *cmd[1:]])}",
                f"tools_list: {tool_names}",
                f"get_schema_keys: {sorted(schema_payload.keys()) if isinstance(schema_payload, dict) else 'ok'}",
                f"read_cypher_rows: {len(rows)}",
                f"write_cypher_refused: True ({refusal_text})",
                f"sha256_before: {before_sha}",
                f"sha256_after:  {after_sha}",
                f"sha256_match:  {before_sha == after_sha == expected_sha}",
            ]
        )
        + "\n",
        encoding="utf-8",
    )
