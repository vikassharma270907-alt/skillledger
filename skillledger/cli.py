"""CLI entrypoint for SkillLedger (`python -m skillledger ...`)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from skillledger import DEFAULT_DB_PATH
from skillledger.engine import (
    ReadOnlyViolation,
    audit,
    bitemporal,
    explain_or_profile,
    recall,
    run_readonly_cypher,
    stats,
    whatif,
)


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


def _print_result(data: dict[str, Any], as_json: bool) -> None:
    if as_json:
        print(json.dumps(data, indent=2, ensure_ascii=False))
        return

    # Concise human-readable output when --json is omitted
    if "steps" in data and "token_budget" in data:
        tb = data["token_budget"]
        print(f"Task: {data['task']}")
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
    elif "impacts" in data:
        print(
            f"What-If Remove '{data['flag_id']}': direct={data['direct_count']}, transitive={data['transitive_count']}, "
            f"rollback_verified={data['rollback_verified']}, sha256_unchanged={data['sha256_unchanged']} | {data['elapsed_ms']} ms"
        )
        for row in data["impacts"]:
            print(f"  [{row['impact_tier']}] {row['step_id']} ({row['skill_id']}) hop={row['hop_distance']}")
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
    p_recall.add_argument("--json", action="store_true", dest="sub_json")

    p_audit = sub.add_parser("audit", help="Run flag drift, contradiction, coverage gap, and conflict audits")
    p_audit.add_argument("--json", action="store_true", dest="sub_json")

    p_whatif = sub.add_parser("whatif", help="Simulate removing a flag inside a rolled-back transaction")
    p_whatif.add_argument("flag_id", help="Flag ID to simulate removing")
    p_whatif.add_argument("--json", action="store_true", dest="sub_json")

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

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    db_path: Path = args.database
    as_json: bool = bool(getattr(args, "global_json", False) or getattr(args, "sub_json", False))

    try:
        if args.command == "stats":
            result = stats(db_path)
        elif args.command == "recall":
            result = recall(db_path, task=args.task, k=args.k, top_seeds=args.top_seeds)
        elif args.command == "audit":
            result = audit(db_path)
        elif args.command == "whatif":
            result = whatif(db_path, flag_id=args.flag_id)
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

    _print_result(result, as_json=as_json)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
