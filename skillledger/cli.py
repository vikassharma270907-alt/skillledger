"""CLI entrypoint for SkillLedger (`python -m skillledger ...`)."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

from skillledger import DEFAULT_DB_PATH
from skillledger.brief import provenance_brief
from skillledger.check import run_policy_check
from skillledger.diff import compute_skill_xray, diff_skill_markdown
from skillledger.engine import (
    ReadOnlyViolation,
    audit,
    bitemporal,
    explain_or_profile,
    preview_whatif_repair,
    recall,
    run_readonly_cypher,
    stats,
    whatif,
)
from skillledger.mcp_server import serve_stdio_mcp
from skillledger.preflight import preflight_command
from skillledger.toon import compile_recall_packet
from skillledger.witness import extract_step_witness


def _parse_params(param_items: list[str] | None) -> dict[str, Any]:
    parsed: dict[str, Any] = {}
    for item in param_items or []:
        if "=" not in item:
            raise ValueError(f"Invalid --param '{item}'; expected key=value.")
        key, raw_val = item.split("=", 1)
        key = key.strip()
        try:
            parsed[key] = json.loads(raw_val)
        except json.JSONDecodeError:
            parsed[key] = raw_val
    return parsed


def _print_result(data: dict[str, Any], as_json: bool, *, show_patch: bool = False) -> None:
    if as_json:
        print(json.dumps(data, indent=2, ensure_ascii=False))
        return

    # Concise human-readable output when --json is omitted
    if "steps" in data and "token_budget" in data:
        tb = data["token_budget"]
        print(f"Task ({data.get('mode', 'hybrid')}): {data['task']}")
        print(
            f"Steps: {len(data['steps'])} | Subgraph Tokens: {tb['subgraph_tokens']} "
            f"| Flat Touched Skills: {tb['flat_touched_skills_tokens']} "
            f"({tb['savings_vs_touched_pct']}% saved) | Elapsed: {data['elapsed_ms']} ms"
        )
        for idx, st in enumerate(data["steps"], 1):
            print(f"  {idx}. [{st['skill_id']}] {st['step_id']} — {st['title']} ({st['token_cost']} tok)")
    elif "flag_drift" in data and "contradictions" in data:
        s = data["summary"]
        print(
            f"Audit: flag_drift={s['flag_drift_count']}, undocumented_required={s['undocumented_required_count']}, "
            f"contradictions={s['contradiction_count']}, coverage_gaps={s['coverage_gap_count']}, "
            f"conflicts={s['conflict_pair_count']} | Elapsed: {data['elapsed_ms']} ms"
        )
    elif "patch_count" in data and "patches" in data:
        print(
            f"Patch Preview '{data['flag_id']}' ({data['flag_name']}): "
            f"patches={data['patch_count']}, rollback_verified={data['rollback_verified']}, "
            f"sha256_unchanged={data['sha256_unchanged']} | {data['elapsed_ms']} ms"
        )
        for p in data["patches"]:
            print(
                f"  - {p['skill_id']} / {p['step_id']} ({p.get('source_file')}:{p.get('line_no')}): "
                f"{p.get('documented_syntax')} -> {p.get('replacement_flag') or '<remove>'}"
            )
            if p.get("unified_diff"):
                print(p["unified_diff"])
    elif "before_drift_count" in data and "after_repair_drift_count" in data:
        print(
            f"Repair Preview '{data['flag_id']}' ({data['flag_name']}): "
            f"drift {data['before_drift_count']} -> {data['after_repair_drift_count']} "
            f"| patches={data['repaired_patch_count']}, rollback_verified={data['rollback_verified']}, "
            f"sha256_unchanged={data['source_sha256_unchanged']} | {data['elapsed_ms']} ms"
        )
        for p in data.get("repaired_patches") or []:
            print(f"  - [{p['action']}] {p['skill_id']} / {p['step_id']}: {p['before']} -> {p['after']}")
    elif "impacts" in data:
        print(
            f"What-If Remove '{data['flag_id']}': direct={data['direct_count']}, transitive={data['transitive_count']}, "
            f"rollback_verified={data['rollback_verified']}, sha256_unchanged={data['sha256_unchanged']} | {data['elapsed_ms']} ms"
        )
        for row in data["impacts"]:
            print(f"  [{row['impact_tier']}] {row['step_id']} ({row['skill_id']}) hop={row['hop_distance']}")
        if show_patch and data.get("patches"):
            print("\nUnified Patch Previews (DIRECT_PATCH_REQUIRED):")
            for p in data["patches"]:
                print(p["unified_diff"])
    elif "verdict" in data and "historical_evidence" in data:
        he = data["historical_evidence"]
        print(
            f"Pre-Flight Verdict: {data['verdict']} | tool={data['parsed'].get('tool_id') or data['parsed'].get('binary')} "
            f"| past_pass={he['pass_count']} past_fail={he['fail_count']} | {data['elapsed_ms']} ms"
        )
        for fn in data.get("findings") or []:
            print(f"  [{fn['severity'].upper()}:{fn['code']}] {fn['message']} -> {fn['remediation']}")
        if data.get("suggested_command") and data["suggested_command"] != data["command"]:
            print(f"  Suggested safe command: {data['suggested_command']}")
    elif "readiness" in data and "witness_paths" in data:
        print(
            f"Witness ({data['step_id']}): readiness={data['readiness']} | "
            f"prereqs={data['prerequisite_count']} downstream={data['downstream_count']} "
            f"minimal_edges={data['minimal_edge_count']} | {data['elapsed_ms']} ms"
        )
        for b in data.get("blockers") or []:
            print(f"  [{b['severity'].upper()}:{b['type']}] {b['summary']}")
    elif "blocking_count" in data and "violations" in data:
        print(
            f"Policy Check ({data['status']}, fail_on={data['fail_on']}): "
            f"blocking={data['blocking_count']} total={data['total_violations']} "
            f"stale_claims={data['stale_claim_count']} | {data['elapsed_ms']} ms"
        )
        for v in data.get("blocking_violations") or []:
            print(f"  [{v['severity'].upper()}:{v['rule']}] {v['target']}: {v['message']}")
    elif "skills" in data and "patches" in data and "summary" in data:
        sm = data["summary"]
        print(
            f"Skill X-Ray: skills={sm['total_skills']} | avg_health={sm['avg_health_score']}/100 "
            f"| critical={sm['critical_skills']} attention={sm['attention_skills']} healthy={sm['healthy_skills']} "
            f"| patches={sm['total_patches']} | {data['elapsed_ms']} ms"
        )
        for sk in data["skills"]:
            print(
                f"  [{sk['risk_tier'].upper():9s}:{sk['health_score']:3d}] {sk['skill_id']} — "
                f"steps={sk['step_count']} pass={sk['trace_pass_rate_pct']}% drift={sk['flag_drift_count']} gaps={sk['coverage_gap_count']}"
            )
    elif "node_diffs" in data and "edge_diffs" in data:
        sm = data["summary"]
        print(
            f"Graph Diff ({data['skill_id']}): +nodes={sm['nodes_added']} -nodes={sm['nodes_removed']} "
            f"~nodes={sm['nodes_changed']} | token_delta={sm['token_delta']} "
            f"| warnings={sm['contract_warnings']} | {data['elapsed_ms']} ms"
        )
        for w in data.get("contract_warnings") or []:
            print(f"  [WARN:{w['severity']}] {w['step_id']} ({w['flag_id']}): {w['message']}")
    elif "claims" in data:
        print(
            f"Bi-Temporal Audit (scope={data['scope']}, as_of={data['as_of']}): "
            f"{len(data['claims'])} claims, {data['belief_gap_count']} belief gaps | {data['elapsed_ms']} ms"
        )
        for c in data["claims"]:
            gap = "BELIEF_GAP" if c["belief_gap"] else "ALIGNED"
            print(
                f"  [{gap}] {c['claim_id']} valid={c['actually_valid_on']} believed={c['agent_believed_on']} — {c['text']}"
            )
    elif "plan" in data:
        print(
            f"{data['mode'].upper()} {data['query_name']}: operators={data['operators']} | "
            f"rows={data['row_count']} | {data['elapsed_ms']} ms"
        )
    elif "columns" in data and "rows" in data:
        print(f"Cypher ({data['row_count']} rows, {data['elapsed_ms']} ms):")
        for r in data["rows"]:
            print(" ", json.dumps(r, ensure_ascii=False))
    else:
        print(json.dumps(data, indent=2, ensure_ascii=False))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m skillledger", description="SkillLedger Relate v1.6.0 CLI")
    parser.add_argument(
        "--database",
        type=Path,
        default=DEFAULT_DB_PATH,
        help="Path to Relate .rl store (default: data/skillledger.rl)",
    )
    parser.add_argument("--json", action="store_true", dest="global_json", help="Emit structured JSON output")

    sub = parser.add_subparsers(dest="command", required=True)

    p_stats = sub.add_parser("stats", help="Show node, relationship, token, and SHA-256 statistics")
    p_stats.add_argument("--json", action="store_true", dest="sub_json")

    p_recall = sub.add_parser("recall", help="Retrieve minimal topologically sorted task subgraph")
    p_recall.add_argument("task", help="Task description or query")
    p_recall.add_argument("--k", type=int, default=8)
    p_recall.add_argument("--top-seeds", type=int, default=4)
    p_recall.add_argument("--mode", choices=["hybrid", "fulltext"], default="hybrid")
    p_recall.add_argument(
        "--format",
        choices=["text", "json", "toon", "markdown", "wikilinks"],
        default="text",
        dest="output_format",
        help="Prompt packet format (text, json, toon, markdown, wikilinks)",
    )
    p_recall.add_argument("--toon", action="store_true", help="Shortcut for --format toon (Relate compact agent format)")
    p_recall.add_argument("--json", action="store_true", dest="sub_json")

    p_audit = sub.add_parser("audit", help="Run flag drift, contradiction, coverage gap, and conflict audits")
    p_audit.add_argument("--json", action="store_true", dest="sub_json")

    sub.add_parser("brief", help="Print a Markdown provenance brief with reproducible audit evidence")

    p_whatif = sub.add_parser("whatif", help="Simulate removing a flag inside a rolled-back transaction")
    p_whatif.add_argument("flag_id", help="Flag ID to simulate removing")
    p_whatif.add_argument("--patch", action="store_true", default=False, help="Include unified line-exact patch previews for direct hits")
    p_whatif.add_argument("--json", action="store_true", dest="sub_json")

    p_patch = sub.add_parser("patch-preview", help="Return structured line-exact patch previews for removing a flag")
    p_patch.add_argument("flag_id", help="Flag ID to generate patch previews for")
    p_patch.add_argument("--json", action="store_true", dest="sub_json")

    p_repair = sub.add_parser("repair-preview", help="Simulate deterministic flag repair inside rolled-back TX")
    p_repair.add_argument("flag_id", help="Flag ID to simulate repairing")
    p_repair.add_argument("--json", action="store_true", dest="sub_json")

    p_bitemp = sub.add_parser("bitemporal", help="Run bi-temporal claim validity vs agent belief audit")
    p_bitemp.add_argument("scope", help="Claim scope or 'all'")
    p_bitemp.add_argument("iso_date", help="ISO-8601 timestamp (e.g. 2026-11-20T00:00:00Z)")
    p_bitemp.add_argument("--json", action="store_true", dest="sub_json")

    p_explain = sub.add_parser("explain", help="Run EXPLAIN on a named query (q01..q06)")
    p_explain.add_argument("query_name", help="Query name (q01..q06 or stem)")
    p_explain.add_argument("--task", default=None)
    p_explain.add_argument("--flag-id", default=None)
    p_explain.add_argument("--scope", default="all")
    p_explain.add_argument("--as-of", default="2026-11-20T00:00:00Z")
    p_explain.add_argument("--param", action="append", default=None)
    p_explain.add_argument("--json", action="store_true", dest="sub_json")

    p_profile = sub.add_parser("profile", help="Run PROFILE on a named query (q01..q06)")
    p_profile.add_argument("query_name", help="Query name (q01..q06 or stem)")
    p_profile.add_argument("--task", default=None)
    p_profile.add_argument("--flag-id", default=None)
    p_profile.add_argument("--scope", default="all")
    p_profile.add_argument("--as-of", default="2026-11-20T00:00:00Z")
    p_profile.add_argument("--param", action="append", default=None)
    p_profile.add_argument("--json", action="store_true", dest="sub_json")

    p_cypher = sub.add_parser("cypher", help="Execute a guarded read-only Cypher query")
    p_cypher.add_argument("query", help="Read-only Cypher query")
    p_cypher.add_argument("--param", action="append", default=None)
    p_cypher.add_argument("--json", action="store_true", dest="sub_json")

    p_serve = sub.add_parser("serve", help="Run optional FastAPI HTTP backend (requires requirements-api.txt)")
    p_serve.add_argument("--host", default="127.0.0.1")
    p_serve.add_argument("--port", type=int, default=8000)
    p_serve.add_argument("--reload", action="store_true", default=False)

    p_xray = sub.add_parser("xray", help="Compute Software Design X-Ray health matrix per skill")
    p_xray.add_argument("--json", action="store_true", dest="sub_json")

    p_diff = sub.add_parser("diff", help="Diff a candidate SKILL.md against live Relate store without mutating it")
    p_diff.add_argument("skill_md", type=Path, help="Path to candidate SKILL.md file")
    p_diff.add_argument("--json", action="store_true", dest="sub_json")

    p_preflight = sub.add_parser(
        "preflight",
        help="OpsMem + Aegis pre-flight command guard against live Tool/Flag contracts and TraceRun history",
    )
    p_preflight.add_argument("cmd", help="Proposed CLI command string to validate before execution")
    p_preflight.add_argument("--strict", action="store_true", help="Exit with code 3 when verdict is BLOCK")
    p_preflight.add_argument("--json", action="store_true", dest="sub_json")

    p_witness = sub.add_parser(
        "witness",
        help="Extract minimal Witness provenance chain, CrossCheck stale claims, and readiness for a Step",
    )
    p_witness.add_argument("step_id", help="Target Step node ID")
    p_witness.add_argument("--seed", action="append", default=None, help="Optional seed Step ID(s) to trace path from")
    p_witness.add_argument("--json", action="store_true", dest="sub_json")

    p_check = sub.add_parser("check", help="Deterministic offline CI policy gate (decisis-style)")
    p_check.add_argument("--fail-on", choices=["critical", "high", "any"], default="critical")
    p_check.add_argument("--json", action="store_true", dest="sub_json")

    sub.add_parser("mcp", help="Run semantic MCP stdio server exposing SkillLedger tools")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    db_path: Path = args.database
    as_json: bool = bool(getattr(args, "global_json", False) or getattr(args, "sub_json", False))

    show_patch = False
    try:
        if args.command == "stats":
            result = stats(db_path)
        elif args.command == "recall":
            result = recall(db_path, task=args.task, k=args.k, top_seeds=args.top_seeds, mode=args.mode)
            fmt = "toon" if args.toon else args.output_format
            if fmt == "json":
                as_json = True
            elif fmt in ("toon", "markdown", "wikilinks"):
                packet = compile_recall_packet(result, fmt=fmt)
                if as_json:
                    result["compiled_packet"] = packet
                else:
                    print(packet["text"])
                    return 0
        elif args.command == "audit":
            result = audit(db_path)
        elif args.command == "brief":
            print(provenance_brief(db_path))
            return 0
        elif args.command == "xray":
            result = compute_skill_xray(db_path)
        elif args.command == "diff":
            md_text = args.skill_md.read_text(encoding="utf-8")
            result = diff_skill_markdown(db_path, markdown=md_text, filename=args.skill_md.name)
        elif args.command == "preflight":
            result = preflight_command(db_path, command=args.cmd)
            _print_result(result, as_json=as_json, show_patch=False)
            if args.strict and result["verdict"] == "BLOCK":
                return 3
            return 0
        elif args.command == "witness":
            result = extract_step_witness(db_path, step_id=args.step_id, seed_ids=args.seed)
        elif args.command == "check":
            result = run_policy_check(db_path, fail_on=args.fail_on)
            _print_result(result, as_json=as_json, show_patch=False)
            return 3 if result["status"] == "FAIL" else 0
        elif args.command == "mcp":
            return serve_stdio_mcp(db_path)
        elif args.command == "whatif":
            show_patch = bool(args.patch)
            result = whatif(db_path, flag_id=args.flag_id)
        elif args.command == "repair-preview":
            result = preview_whatif_repair(db_path, flag_id=args.flag_id)
        elif args.command == "patch-preview":
            w = whatif(db_path, flag_id=args.flag_id)
            result = {
                "flag_id": w["flag_id"],
                "flag_name": w["flag_name"],
                "patch_count": len(w["patches"]),
                "patches": [
                    {
                        "skill_id": p["skill_id"],
                        "step_id": p["step_id"],
                        "source_file": p["source_file"],
                        "line_no": p["line_no"],
                        "documented_syntax": p["documented_syntax"],
                        "replacement_flag": p["replacement_flag"],
                        "unified_diff": p["unified_diff"],
                    }
                    for p in w["patches"]
                ],
                "rollback_verified": w["rollback_verified"],
                "sha256_unchanged": w["sha256_unchanged"],
                "elapsed_ms": w["elapsed_ms"],
            }
        elif args.command == "bitemporal":
            result = bitemporal(db_path, scope=args.scope, as_of=args.iso_date)
        elif args.command in ("explain", "profile"):
            custom_params = _parse_params(args.param) if args.param else None
            result = explain_or_profile(
                db_path,
                query_name=args.query_name,
                mode=args.command,
                params=custom_params,
                task=args.task,
                flag_id=args.flag_id,
                scope=args.scope,
                as_of=args.as_of,
            )
        elif args.command == "cypher":
            custom_params = _parse_params(args.param) if args.param else None
            result = run_readonly_cypher(db_path, cypher=args.query, params=custom_params)
        elif args.command == "serve":
            import uvicorn

            from skillledger.config import SkillLedgerSettings
            from skillledger.api import create_app

            if args.reload:
                os.environ["SKILLLEDGER_DB_PATH"] = str(db_path)
                os.environ["SKILLLEDGER_HOST"] = str(args.host)
                os.environ["SKILLLEDGER_PORT"] = str(args.port)
                uvicorn.run(
                    "skillledger.api:app",
                    host=args.host,
                    port=args.port,
                    reload=True,
                )
            else:
                settings = SkillLedgerSettings(db_path=db_path, host=args.host, port=args.port)
                uvicorn.run(
                    create_app(settings),
                    host=args.host,
                    port=args.port,
                    reload=False,
                )
            return 0
        else:
            parser.print_help()
            return 2
    except ReadOnlyViolation as exc:
        err = {"error": "ReadOnlyViolation", "message": str(exc)}
        if as_json:
            print(json.dumps(err), file=sys.stderr)
        else:
            print(f"ReadOnlyViolation: {exc}", file=sys.stderr)
        return 6
    except Exception as exc:
        err = {"error": type(exc).__name__, "message": str(exc)}
        if as_json:
            print(json.dumps(err), file=sys.stderr)
        else:
            print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return 1

    _print_result(result, as_json=as_json, show_patch=show_patch)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
