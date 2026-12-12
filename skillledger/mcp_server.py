"""High-level Semantic MCP stdio server (`python -m skillledger mcp`) backed by Relate v1.6.0."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import relate

from skillledger import DEFAULT_DB_PATH
from skillledger.check import run_policy_check
from skillledger.diff import compute_skill_xray, diff_skill_markdown
from skillledger.engine import (
    ReadOnlyViolation,
    audit,
    bitemporal,
    recall,
    run_readonly_cypher,
    whatif,
)
from skillledger.preflight import preflight_command
from skillledger.toon import compile_recall_packet
from skillledger.witness import extract_step_witness

PROTOCOL_VERSION = "2024-11-05"

TOOLS_SPEC: list[dict[str, Any]] = [
    {
        "name": "skillledger_recall",
        "description": (
            "Retrieve the minimal, topologically ordered task subgraph using 384-d BGE hybrid "
            "vector+fulltext RRF and bounded DEPENDS_ON*0..5 closure. Returns prompt-ready Markdown, "
            "TOON, or WikiLink packets with exact token savings."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Natural language coding task or query."},
                "k": {"type": "integer", "default": 8, "minimum": 1, "maximum": 50},
                "top_seeds": {"type": "integer", "default": 4, "minimum": 1, "maximum": 20},
                "mode": {"type": "string", "enum": ["hybrid", "fulltext"], "default": "hybrid"},
                "format": {"type": "string", "enum": ["toon", "markdown", "wikilinks", "json"], "default": "toon"},
            },
            "required": ["task"],
        },
    },
    {
        "name": "skillledger_audit",
        "description": (
            "Run q02-q04 structural integrity audits across skills, CLI flag contracts, and execution "
            "traces. Returns flag drift, undocumented required flags, PASS->FAIL contradictions, "
            "coverage gaps, cross-skill conflicts, and actionable CLI remediation patches."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "skillledger_whatif",
        "description": (
            "Simulate removing a live CLI flag inside an isolated rolled-back Relate transaction "
            "to compute direct vs transitive blast radius with SHA-256 invariance proof."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "flag_id": {"type": "string", "description": "Target Flag node ID (e.g. docker--cap-drop)."},
            },
            "required": ["flag_id"],
        },
    },
    {
        "name": "skillledger_bitemporal",
        "description": (
            "Run q06 bi-temporal claim audit comparing valid time (actually_valid_on) vs "
            "transaction record time (agent_believed_on) at a UTC ISO-8601 timestamp."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "scope": {"type": "string", "default": "all"},
                "as_of": {"type": "string", "default": "2026-11-20T00:00:00Z"},
            },
        },
    },
    {
        "name": "skillledger_xray",
        "description": (
            "Compute Software Design X-Ray health scores, trace pass rates, coverage percentages, "
            "and remediation patches across all compiled skills."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "skillledger_diff_skill",
        "description": (
            "Diff a candidate SKILL.md against the live Relate store without mutating it, reporting "
            ":Added, :Removed, and :Changed nodes/edges and live Flag contract warnings."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "markdown": {"type": "string", "description": "Full candidate SKILL.md content."},
                "filename": {"type": "string", "default": "candidate-skill.md"},
            },
            "required": ["markdown"],
        },
    },
    {
        "name": "skillledger_readonly_cypher",
        "description": (
            "Execute a read-only Cypher 25 query against the Relate store through SkillLedger's "
            "multi-stage lexer, classify(), EXPLAIN operator, and safe-mode guards."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "cypher": {"type": "string", "description": "Read-only Cypher 25 query."},
                "params": {"type": "object", "default": {}},
                "max_rows": {"type": "integer", "default": 100, "minimum": 1, "maximum": 500},
            },
            "required": ["cypher"],
        },
    },
    {
        "name": "skillledger_preflight",
        "description": (
            "OpsMem + Aegis pre-flight command guard: validate a proposed CLI command against live "
            "Tool/Flag contracts and historical TraceRun failures before execution."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "command": {"type": "string", "description": "Proposed CLI command string."},
            },
            "required": ["command"],
        },
    },
    {
        "name": "skillledger_witness",
        "description": (
            "Extract minimal Witness provenance subgraph, CrossCheck stale superseded claims, "
            "and prerequisite readiness for a Step node."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "step_id": {"type": "string", "description": "Target Step ID."},
                "seed_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "default": [],
                    "description": "Optional seed Step IDs to trace shortest dependency path from.",
                },
            },
            "required": ["step_id"],
        },
    },
    {
        "name": "skillledger_check",
        "description": (
            "Run deterministic offline CI policy gate (decisis-style) across MANIFEST SHA-256, "
            "flag drift, trace contradictions, and stale superseded claims."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "fail_on": {"type": "string", "enum": ["critical", "high", "any"], "default": "critical"},
            },
        },
    },
]


def handle_mcp_request(
    req: dict[str, Any],
    *,
    db_path: Path = DEFAULT_DB_PATH,
    conn: relate.Connection | None = None,
) -> dict[str, Any] | None:
    """Process one JSON-RPC 2.0 MCP message and return a response dict (or None for notifications)."""
    msg_id = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    if method == "notifications/initialized":
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "skillledger-semantic-mcp", "version": "1.6.0"},
            },
        }

    if method == "ping":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {}}

    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {"tools": TOOLS_SPEC}}

    if method == "tools/call":
        tool_name = params.get("name")
        args = params.get("arguments") or {}
        owns_conn = conn is None
        active_conn: relate.Connection | None = None
        try:
            active_conn = relate.connect(str(db_path), read_only=True) if owns_conn else conn
            if tool_name == "skillledger_recall":
                fmt = str(args.get("format") or "toon")
                raw = recall(
                    db_path,
                    task=str(args["task"]),
                    k=int(args.get("k") or 8),
                    top_seeds=int(args.get("top_seeds") or 4),
                    mode=str(args.get("mode") or "hybrid"),  # type: ignore[arg-type]
                    conn=active_conn,
                )
                if fmt == "json":
                    out_text = json.dumps(raw, indent=2, ensure_ascii=False)
                else:
                    packet = compile_recall_packet(raw, fmt=fmt)
                    out_text = (
                        f"{packet['text']}\n\n"
                        f"# Token Budget: {raw['token_budget']['subgraph_tokens']} subgraph tokens "
                        f"({raw['token_budget']['savings_vs_touched_pct']}% saved vs flat skill)"
                    )
            elif tool_name == "skillledger_audit":
                out_text = json.dumps(audit(db_path, conn=active_conn), indent=2, ensure_ascii=False)
            elif tool_name == "skillledger_whatif":
                out_text = json.dumps(whatif(db_path, flag_id=str(args["flag_id"])), indent=2, ensure_ascii=False)
            elif tool_name == "skillledger_bitemporal":
                out_text = json.dumps(
                    bitemporal(
                        db_path,
                        scope=str(args.get("scope") or "all"),
                        as_of=str(args.get("as_of") or "2026-11-20T00:00:00Z"),
                        conn=active_conn,
                    ),
                    indent=2,
                    ensure_ascii=False,
                )
            elif tool_name == "skillledger_xray":
                out_text = json.dumps(compute_skill_xray(db_path, conn=active_conn), indent=2, ensure_ascii=False)
            elif tool_name == "skillledger_diff_skill":
                out_text = json.dumps(
                    diff_skill_markdown(
                        db_path,
                        markdown=str(args["markdown"]),
                        filename=str(args.get("filename") or "candidate-skill.md"),
                        conn=active_conn,
                    ),
                    indent=2,
                    ensure_ascii=False,
                )
            elif tool_name == "skillledger_readonly_cypher":
                res = run_readonly_cypher(
                    db_path,
                    cypher=str(args["cypher"]),
                    params=args.get("params") or {},
                    max_rows=int(args.get("max_rows") or 100),
                    conn=active_conn,
                )
                out_text = json.dumps(res, indent=2, ensure_ascii=False)
            elif tool_name == "skillledger_preflight":
                out_text = json.dumps(
                    preflight_command(db_path, command=str(args["command"]), conn=active_conn),
                    indent=2,
                    ensure_ascii=False,
                )
            elif tool_name == "skillledger_witness":
                out_text = json.dumps(
                    extract_step_witness(
                        db_path,
                        step_id=str(args["step_id"]),
                        seed_ids=[str(s) for s in (args.get("seed_ids") or [])],
                        conn=active_conn,
                    ),
                    indent=2,
                    ensure_ascii=False,
                )
            elif tool_name == "skillledger_check":
                out_text = json.dumps(
                    run_policy_check(
                        db_path,
                        fail_on=str(args.get("fail_on") or "critical"),  # type: ignore[arg-type]
                        conn=active_conn,
                    ),
                    indent=2,
                    ensure_ascii=False,
                )
            else:
                return {
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "result": {
                        "isError": True,
                        "content": [{"type": "text", "text": f"Unknown tool: {tool_name}"}],
                    },
                }

            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": False,
                    "content": [{"type": "text", "text": out_text}],
                },
            }
        except (ReadOnlyViolation, ValueError, LookupError, KeyError) as exc:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": True,
                    "content": [{"type": "text", "text": f"{type(exc).__name__}: {exc}"}],
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": True,
                    "content": [{"type": "text", "text": f"{type(exc).__name__}: {exc}"}],
                },
            }
        finally:
            if owns_conn and active_conn is not None:
                active_conn.close()

    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def serve_stdio_mcp(db_path: Path = DEFAULT_DB_PATH) -> int:
    """Run blocking JSON-RPC 2.0 MCP server on stdin/stdout on one thread-affine Relate handle."""
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found at {db_path}")

    conn = relate.connect(str(db_path), read_only=True)
    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except json.JSONDecodeError as exc:
                err_resp = {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32700, "message": f"Parse error: {exc}"},
                }
                sys.stdout.write(json.dumps(err_resp, ensure_ascii=False) + "\n")
                sys.stdout.flush()
                continue

            resp = handle_mcp_request(req, db_path=db_path, conn=conn)
            if resp is not None:
                sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
                sys.stdout.flush()
    finally:
        conn.close()
    return 0
