"""Pre-Flight Command Guard ('Ask the Past' + Graph Policy Path).

Synthesizes patterns from Relate Devpost gallery projects:
- OpsMem: compare proposed CLI invocations against historical TraceRun passes/failures.
- Aegis Graph / GraphSentinel: emit BLOCK/WARN/ALLOW verdicts with exact Relate graph proof paths.
- decisis: deterministic offline policy evaluation without LLM calls.
"""

from __future__ import annotations

import re
import shlex
import time
from pathlib import Path
from typing import Any

import relate

from skillledger import DEFAULT_DB_PATH
from skillledger.engine import _records_to_dicts, load_query

_RELATE_EQUALS_ALLOWED = {"--read-only"}
_LEGACY_CYPHER_PATTERNS: list[tuple[re.Pattern[str], str, str, str]] = [
    (
        re.compile(r"\bCYPHER\s+5\b", re.IGNORECASE),
        "LEGACY_CYPHER_5",
        "CYPHER 5 pragma is forbidden; SkillLedger targets Cypher 25.",
        "Remove CYPHER 5 prefix",
    ),
    (
        re.compile(r"\bdb\.index\.(?:vector|fulltext)\.queryNodes\b", re.IGNORECASE),
        "DEPRECATED_VECTOR_PROC",
        "Legacy db.index.*.queryNodes() is deprecated in Relate v1.6.0.",
        "MATCH (st:Step) SEARCH st IN (VECTOR INDEX ...)",
    ),
    (
        re.compile(r"\b(?:apoc|gds)\s*\.", re.IGNORECASE),
        "FORBIDDEN_EXTENSION_PROC",
        "apoc.* and gds.* procedures are unavailable in embedded Relate v1.6.0.",
        "Use Cypher 25 native expressions or Python networkx",
    ),
]
_CL_EXT_RE = re.compile(r"(?:^|[\s'\"/\\])[^\s'\"]+\.cl\b", re.IGNORECASE)


def parse_cli_command(command: str) -> dict[str, Any]:
    """Tokenize a shell command into binary, subcommand, parsed flags, and body text."""
    raw = (command or "").strip()
    if not raw:
        raise ValueError("Command cannot be empty.")

    try:
        tokens = shlex.split(raw)
    except ValueError:
        tokens = raw.split()

    idx = 0
    while idx < len(tokens) and "=" in tokens[idx] and not tokens[idx].startswith("-"):
        idx += 1
    if idx >= len(tokens):
        raise ValueError("Could not identify executable binary in command.")

    binary_token = tokens[idx]
    binary = Path(binary_token).name.lower()
    if binary.endswith(".exe"):
        binary = binary[:-4]
    if binary in ("python", "python3", "py") and idx + 2 < len(tokens) and tokens[idx + 1] == "-m":
        binary = tokens[idx + 2].lower()
        idx += 2

    rest = tokens[idx + 1 :]
    subcommand = ""
    flags: list[dict[str, Any]] = []
    positionals: list[str] = []

    i = 0
    while i < len(rest):
        tok = rest[i]
        if tok == "--":
            positionals.extend(rest[i + 1 :])
            break
        if tok.startswith("--"):
            if "=" in tok:
                fname, fval = tok.split("=", 1)
                flags.append({"raw": tok, "name": fname, "separator": "=", "value": fval})
            else:
                flags.append({"raw": tok, "name": tok, "separator": " ", "value": None})
        elif tok.startswith("-") and len(tok) >= 2 and not tok[1].isdigit():
            flags.append({"raw": tok, "name": tok, "separator": " ", "value": None})
        else:
            if not subcommand and not tok.startswith(("MATCH", "CALL", "RETURN", "WITH", "CREATE", "MERGE")):
                subcommand = tok.lower()
            else:
                positionals.append(tok)
        i += 1

    # Relate CLI defaults `relate --database ... "MATCH ..."` to `relate-query`.
    tool_id = ""
    if binary == "relate":
        if not subcommand or subcommand == "query":
            subcommand = "query"
            tool_id = "relate-query"
        elif subcommand in ("serve", "clone", "info"):
            tool_id = f"relate-{subcommand}"
    elif binary == "docker" and subcommand == "compose":
        tool_id = "docker-compose"
    elif binary == "docker" and subcommand in ("build", "run"):
        tool_id = f"docker-{subcommand}"
    elif binary == "git" and subcommand in ("status", "commit", "push", "worktree"):
        tool_id = f"git-{subcommand}"
    elif binary == "pytest":
        tool_id = "pytest"
        subcommand = ""
    elif binary == "uvicorn":
        tool_id = "uvicorn"
        subcommand = ""

    return {
        "raw": raw,
        "binary": binary,
        "subcommand": subcommand,
        "tool_id": tool_id,
        "flags": flags,
        "positionals": positionals,
        "body_text": " ".join(positionals),
    }


def _match_flag_contract(parsed_flag: dict[str, Any], tool_flags: list[dict[str, Any]]) -> dict[str, Any] | None:
    raw = parsed_flag["raw"]
    name = parsed_flag["name"]
    for tf in tool_flags:
        if raw == tf.get("name") or raw == tf.get("syntax"):
            return tf
    for tf in tool_flags:
        if name == tf.get("name") or name == tf.get("short_name"):
            return tf
    return None


def _suggest_safe_command(raw_command: str, replacements: list[tuple[str, str]], missing_required: list[str]) -> str:
    updated = raw_command
    for old, new in replacements:
        if old and new and old in updated:
            updated = updated.replace(old, new)
    if missing_required:
        suffix = " ".join(missing_required)
        if suffix not in updated:
            updated = f"{updated} {suffix}".strip()
    return updated


def preflight_command(
    db_path: Path = DEFAULT_DB_PATH,
    *,
    command: str,
    conn: relate.Connection | None = None,
) -> dict[str, Any]:
    """Evaluate a proposed CLI command against Relate Tool/Flag contracts and historical TraceRuns."""
    t0 = time.perf_counter()
    parsed = parse_cli_command(command)
    q07_cypher, q07_path = load_query("q07_preflight_guard")

    params = {
        "tool_id": parsed["tool_id"],
        "binary": parsed["binary"],
        "subcommand": parsed["subcommand"],
    }

    owns_conn = conn is None
    active_conn = relate.connect(str(db_path), read_only=True) if owns_conn else conn
    try:
        cur = active_conn.execute(q07_cypher, params)
        _, rows = _records_to_dicts(cur)
    finally:
        if owns_conn:
            active_conn.close()

    matched_tool = rows[0] if rows else None
    findings: list[dict[str, Any]] = []
    replacements: list[tuple[str, str]] = []
    missing_required_flags: list[str] = []
    cy_nodes: list[dict[str, Any]] = [
        {
            "id": "cmd:proposed",
            "label": f"{parsed['binary']} {parsed['subcommand']}".strip(),
            "role": "example",
            "subtitle": parsed["raw"][:96],
        }
    ]
    cy_edges: list[dict[str, Any]] = []

    tool_flags: list[dict[str, Any]] = []
    linked_steps: list[dict[str, Any]] = []
    trace_runs: list[dict[str, Any]] = []
    upstream_gates: list[dict[str, Any]] = []

    if matched_tool is not None:
        tool_id = str(matched_tool["tool_id"])
        tool_flags = list(matched_tool.get("tool_flags") or [])
        linked_steps = list(matched_tool.get("linked_steps") or [])
        trace_runs = list(matched_tool.get("trace_runs") or [])
        upstream_gates = list(matched_tool.get("upstream_gates") or [])
        cy_nodes.append(
            {
                "id": f"tool:{tool_id}",
                "label": tool_id,
                "role": "tool",
                "subtitle": str(matched_tool.get("tool_summary") or ""),
            }
        )
        cy_edges.append(
            {
                "id": f"cmd->tool:{tool_id}",
                "source": "cmd:proposed",
                "target": f"tool:{tool_id}",
                "label": "INVOKES_TOOL",
                "kind": "tool",
            }
        )

        # 1. Check every supplied flag against live Tool/Flag contract
        seen_flag_ids: set[str] = set()
        for pf in parsed["flags"]:
            contract = _match_flag_contract(pf, tool_flags)
            if contract is None:
                findings.append(
                    {
                        "code": "UNKNOWN_FLAG",
                        "severity": "warn",
                        "flag": pf["raw"],
                        "flag_id": None,
                        "message": f"Flag '{pf['raw']}' is not declared in live contract for '{tool_id}'.",
                        "remediation": f"Verify '{tool_id}' supported flags in tools.json.",
                        "proof_chain": ["cmd:proposed", f"tool:{tool_id}"],
                    }
                )
                continue

            fid = str(contract["id"])
            seen_flag_ids.add(fid)
            live_status = str(contract.get("live_status") or "active")
            repl = contract.get("replacement_flag")
            f_node_id = f"flag:{fid}"

            if live_status == "removed":
                findings.append(
                    {
                        "code": "REMOVED_FLAG",
                        "severity": "block",
                        "flag": pf["raw"],
                        "flag_id": fid,
                        "message": f"Flag '{pf['raw']}' has live_status='removed' on '{tool_id}'.",
                        "remediation": f"Replace with '{repl}'" if repl else f"Remove '{pf['raw']}'",
                        "proof_chain": ["cmd:proposed", f"tool:{tool_id}", f_node_id],
                    }
                )
                if repl:
                    replacements.append((pf["raw"], str(repl)))
                cy_nodes.append({"id": f_node_id, "label": str(contract.get("name") or fid), "role": "alert_red"})
                cy_edges.append(
                    {
                        "id": f"cmd->{f_node_id}",
                        "source": "cmd:proposed",
                        "target": f_node_id,
                        "label": "FORBIDDEN_FLAG",
                        "kind": "conflict",
                    }
                )
            elif live_status == "deprecated":
                findings.append(
                    {
                        "code": "DEPRECATED_FLAG",
                        "severity": "warn",
                        "flag": pf["raw"],
                        "flag_id": fid,
                        "message": f"Flag '{pf['raw']}' is deprecated on '{tool_id}'.",
                        "remediation": f"Migrate to '{repl}'" if repl else f"Avoid '{pf['raw']}'",
                        "proof_chain": ["cmd:proposed", f"tool:{tool_id}", f_node_id],
                    }
                )
                if repl:
                    replacements.append((pf["raw"], str(repl)))
                cy_nodes.append({"id": f_node_id, "label": str(contract.get("name") or fid), "role": "alert_amber"})
                cy_edges.append(
                    {
                        "id": f"cmd->{f_node_id}",
                        "source": "cmd:proposed",
                        "target": f_node_id,
                        "label": "DEPRECATED_FLAG",
                        "kind": "flag",
                    }
                )
            elif (
                parsed["binary"] == "relate"
                and pf["separator"] == "="
                and pf["name"] not in _RELATE_EQUALS_ALLOWED
            ):
                fixed = f"{pf['name']} {pf['value']}"
                findings.append(
                    {
                        "code": "INVALID_FLAG_SEPARATOR",
                        "severity": "block",
                        "flag": pf["raw"],
                        "flag_id": fid,
                        "message": (
                            f"Relate v1.6.0 rejects attached '=' on '{pf['raw']}' (exit code 2); "
                            f"space-separated '{fixed}' is required."
                        ),
                        "remediation": f"Replace '{pf['raw']}' with '{fixed}'",
                        "proof_chain": ["cmd:proposed", f"tool:{tool_id}", f_node_id],
                    }
                )
                replacements.append((pf["raw"], fixed))
                cy_nodes.append({"id": f_node_id, "label": pf["raw"], "role": "alert_red"})
                cy_edges.append(
                    {
                        "id": f"cmd->{f_node_id}",
                        "source": "cmd:proposed",
                        "target": f_node_id,
                        "label": "SYNTAX_DRIFT (=)",
                        "kind": "conflict",
                    }
                )
            else:
                cy_nodes.append({"id": f_node_id, "label": str(contract.get("name") or fid), "role": "flag"})
                cy_edges.append(
                    {
                        "id": f"cmd->{f_node_id}",
                        "source": "cmd:proposed",
                        "target": f_node_id,
                        "label": "USES_FLAG",
                        "kind": "flag",
                    }
                )

        # 2. Check missing required active flags on matched tool
        for tf in tool_flags:
            if tf.get("required") and tf.get("live_status") == "active" and str(tf["id"]) not in seen_flag_ids:
                fname = str(tf.get("name") or tf["id"])
                f_node_id = f"flag:{tf['id']}"
                findings.append(
                    {
                        "code": "MISSING_REQUIRED_FLAG",
                        "severity": "warn",
                        "flag": fname,
                        "flag_id": str(tf["id"]),
                        "message": f"Required active flag '{fname}' on '{tool_id}' was omitted.",
                        "remediation": f"Pass '{tf.get('syntax') or fname}' explicitly.",
                        "proof_chain": [f"tool:{tool_id}", f_node_id],
                    }
                )
                missing_required_flags.append(fname)
                cy_nodes.append({"id": f_node_id, "label": f"{fname} (required)", "role": "alert_amber"})
                cy_edges.append(
                    {
                        "id": f"tool->{f_node_id}",
                        "source": f"tool:{tool_id}",
                        "target": f_node_id,
                        "label": "REQUIRES_FLAG",
                        "kind": "flag",
                    }
                )

    # 3. Check Relate-specific anti-patterns (.cl extension, CYPHER 5, legacy procedures)
    if parsed["binary"] == "relate" and _CL_EXT_RE.search(parsed["raw"]):
        findings.append(
            {
                "code": "INVALID_STORE_EXTENSION",
                "severity": "block",
                "flag": ".cl",
                "flag_id": None,
                "message": "Detected legacy '.cl' store extension; Relate v1.6.0 requires '.rl'.",
                "remediation": "Use '.rl' extension (e.g. data/skillledger.rl).",
                "proof_chain": ["cmd:proposed"],
            }
        )
        replacements.append((".cl", ".rl"))

    for pat, code, msg, rem in _LEGACY_CYPHER_PATTERNS:
        if pat.search(parsed["raw"]):
            findings.append(
                {
                    "code": code,
                    "severity": "block",
                    "flag": None,
                    "flag_id": None,
                    "message": msg,
                    "remediation": rem,
                    "proof_chain": ["cmd:proposed"],
                }
            )

    # 4. OpsMem "Ask the Past": match historical FAIL/ERROR and PASS TraceRuns
    matched_failures: list[dict[str, Any]] = []
    pass_count = 0
    fail_count = 0
    violating_tokens = [f["raw"] for f in parsed["flags"] if f["separator"] == "="] + [
        str(fn["flag"]) for fn in findings if fn.get("flag")
    ]
    for tr in trace_runs:
        obs = str(tr.get("observed_status") or "")
        if obs == "PASS":
            pass_count += 1
            continue
        if obs in ("FAIL", "ERROR"):
            fail_count += 1
            tr_cmd = str(tr.get("command") or "")
            tr_notes = str(tr.get("notes") or "")
            token_overlap = [tok for tok in violating_tokens if tok and (tok in tr_cmd or tok in tr_notes)]
            if token_overlap or any(f["raw"] in tr_cmd for f in parsed["flags"] if f["separator"] == "="):
                matched_failures.append({**tr, "matched_tokens": token_overlap})
                tr_node = f"trace:{tr['trace_id']}"
                cy_nodes.append(
                    {
                        "id": tr_node,
                        "label": f"{tr['trace_id']} ({obs} exit={tr.get('exit_code')})",
                        "role": "alert_red",
                        "subtitle": tr_notes[:96],
                    }
                )
                cy_edges.append(
                    {
                        "id": f"cmd->{tr_node}",
                        "source": "cmd:proposed",
                        "target": tr_node,
                        "label": "MATCHES_PAST_FAIL",
                        "kind": "trace",
                    }
                )

    if matched_failures and not any(fn["severity"] == "block" for fn in findings):
        first_fail = matched_failures[0]
        findings.append(
            {
                "code": "HISTORICAL_TRACE_FAILURE",
                "severity": "warn",
                "flag": None,
                "flag_id": None,
                "message": (
                    f"OpsMem prior TraceRun '{first_fail['trace_id']}' failed "
                    f"(exit={first_fail.get('exit_code')}): {first_fail.get('notes')}"
                ),
                "remediation": "Inspect historical TraceRun failure before running.",
                "proof_chain": ["cmd:proposed", f"trace:{first_fail['trace_id']}"],
            }
        )

    # Deduplicate upstream safety gates
    safety_gates = [
        g for g in upstream_gates if str(g.get("kind") or "") == "guardrail"
    ][:6]
    for g in safety_gates:
        gnode = f"gate:{g['step_id']}"
        cy_nodes.append(
            {
                "id": gnode,
                "label": str(g.get("title") or g["step_id"]),
                "role": "step",
                "subtitle": f"Safety gate ({g.get('skill_id')})",
            }
        )
        if matched_tool is not None:
            cy_edges.append(
                {
                    "id": f"tool->{gnode}",
                    "source": f"tool:{matched_tool['tool_id']}",
                    "target": gnode,
                    "label": "GUARDED_BY",
                    "kind": "depends",
                }
            )

    has_block = any(f["severity"] == "block" for f in findings)
    has_warn = any(f["severity"] == "warn" for f in findings)
    verdict = "BLOCK" if has_block else "WARN" if has_warn else "ALLOW"
    suggested = _suggest_safe_command(parsed["raw"], replacements, missing_required_flags)

    # Deduplicate Cytoscape nodes by ID
    unique_nodes = list({n["id"]: n for n in cy_nodes}.values())
    unique_edges = list({e["id"]: e for e in cy_edges}.values())

    return {
        "command": parsed["raw"],
        "parsed": {
            "binary": parsed["binary"],
            "subcommand": parsed["subcommand"],
            "tool_id": matched_tool["tool_id"] if matched_tool else parsed["tool_id"],
            "flags": parsed["flags"],
        },
        "verdict": verdict,
        "findings": findings,
        "historical_evidence": {
            "pass_count": pass_count,
            "fail_count": fail_count,
            "matched_failures": matched_failures,
        },
        "upstream_safety_gates": safety_gates,
        "linked_steps_count": len(linked_steps),
        "suggested_command": suggested,
        "nodes": unique_nodes,
        "edges": unique_edges,
        "query_path": str(q07_path),
        "cypher": q07_cypher,
        "params": params,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 3),
    }
