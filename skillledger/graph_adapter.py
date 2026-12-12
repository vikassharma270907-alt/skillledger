"""Transform raw SkillLedger engine outputs into Cytoscape UI payloads matching web/src/types.ts."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any


def make_cypher_record(
    *,
    record_id: str,
    label: str,
    query_name: str,
    cypher: str,
    params: dict[str, Any],
    row_count: int,
    elapsed_ms: float,
    mode: str = "READ",
    error: str | None = None,
    parse_ms: float | None = None,
    plan_ms: float | None = None,
    execute_ms: float | None = None,
    plan_cache: str | None = None,
    timings: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a LiveCypherRecord dict matching web/src/types.ts."""
    record: dict[str, Any] = {
        "id": record_id,
        "label": label,
        "queryName": query_name,
        "cypher": cypher,
        "params": params,
        "rowCount": row_count,
        "elapsedMs": float(elapsed_ms or 0.0),
        "mode": mode,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "error": error,
    }
    t = timings or {}
    eff_parse = parse_ms if parse_ms is not None else (t.get("parseMs") if "parseMs" in t else t.get("parse_ms"))
    eff_plan = plan_ms if plan_ms is not None else (t.get("planMs") if "planMs" in t else t.get("plan_ms"))
    eff_exec = execute_ms if execute_ms is not None else (t.get("executeMs") if "executeMs" in t else t.get("execute_ms"))
    eff_cache = plan_cache if plan_cache is not None else (t.get("planCache") if "planCache" in t else t.get("plan_cache"))
    if eff_parse is not None:
        record["parseMs"] = float(eff_parse)
    if eff_plan is not None:
        record["planMs"] = float(eff_plan)
    if eff_exec is not None:
        record["executeMs"] = float(eff_exec)
    if eff_cache is not None:
        record["planCache"] = str(eff_cache)
    return record


def to_task_subgraph_payload(
    raw: dict[str, Any],
    skill_meta_by_id: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Convert engine.recall() output to web TaskSubgraphPayload."""
    skill_meta_by_id = skill_meta_by_id or {}
    raw_steps = raw.get("steps") or []
    prereq_edges = raw.get("prereq_edges") or []

    ordered_steps: list[dict[str, Any]] = []
    step_ids_present: set[str] = set()
    node_map: dict[str, dict[str, Any]] = {}
    edge_map: dict[str, dict[str, Any]] = {}

    for idx, r in enumerate(raw_steps, start=1):
        step_id = str(r.get("step_id") or "")
        if not step_id:
            continue
        step_ids_present.add(step_id)
        matched_by_seeds = [str(s) for s in (r.get("matched_by_seeds") or []) if s]
        prereqs = [
            pr for pr in (r.get("prereqs") or []) if isinstance(pr, dict) and pr.get("from") and pr.get("to")
        ]
        prereq_ids = [str(pr["to"]) for pr in prereqs if str(pr.get("from")) == step_id]

        tools = [
            {
                "id": str(t["id"]),
                "binary": str(t.get("binary") or ""),
                "subcommand": str(t.get("subcommand") or ""),
            }
            for t in (r.get("tools") or [])
            if isinstance(t, dict) and t.get("id")
        ]
        flags = [
            {
                "id": str(f["id"]),
                "name": str(f.get("name") or f["id"]),
                "live_status": str(f.get("live_status") or "active"),
                "replacement_flag": str(f["replacement_flag"]) if f.get("replacement_flag") else None,
            }
            for f in (r.get("flags") or [])
            if isinstance(f, dict) and f.get("id")
        ]
        examples = [
            {
                "id": str(e["id"]),
                "title": str(e.get("title") or e["id"]),
                "command": str(e.get("command") or ""),
                "expected_output": str(e["expected_output"]) if e.get("expected_output") else None,
            }
            for e in (r.get("examples") or [])
            if isinstance(e, dict) and e.get("id")
        ]

        step_row: dict[str, Any] = {
            "stepId": step_id,
            "title": str(r.get("title") or step_id),
            "skillId": str(r.get("skill_id") or ""),
            "kind": str(r.get("kind") or "script_backed"),
            "instruction": str(r.get("instruction") or ""),
            "doneCriteria": str(r.get("done_criteria") or ""),
            "expectStatus": str(r.get("expect_status") or "PASS"),
            "tokenCost": int(r.get("token_cost") or 0),
            "score": float(r.get("seed_score") or 0.0),
            "isSeed": step_id in matched_by_seeds,
            "tools": tools,
            "flags": flags,
            "examples": examples,
            "prereqIds": prereq_ids,
            "topoOrder": idx,
        }
        if "vec_score" in r:
            step_row["vecScore"] = float(r["vec_score"]) if r["vec_score"] is not None else None
        if "ft_score" in r:
            step_row["ftScore"] = float(r["ft_score"]) if r["ft_score"] is not None else None
        if "vec_rank" in r:
            step_row["vecRank"] = int(r["vec_rank"]) if r["vec_rank"] is not None else None
        if "ft_rank" in r:
            step_row["ftRank"] = int(r["ft_rank"]) if r["ft_rank"] is not None else None
        ordered_steps.append(step_row)

        sk_id = step_row["skillId"]
        if sk_id and f"skill:{sk_id}" not in node_map:
            sk_meta = skill_meta_by_id.get(sk_id, {})
            node_map[f"skill:{sk_id}"] = {
                "id": f"skill:{sk_id}",
                "label": str(sk_meta.get("name") or r.get("skill_name") or sk_id),
                "role": "skill",
                "subtitle": str(sk_meta.get("summary") or ""),
                "meta": sk_meta or {"id": sk_id, "name": r.get("skill_name")},
            }

        node_map[step_id] = {
            "id": step_id,
            "label": f"{idx}. {step_row['title']}",
            "role": "step",
            "subtitle": step_row["instruction"],
            "meta": {
                "skill_id": sk_id,
                "kind": step_row["kind"],
                "token_cost": step_row["tokenCost"],
                "seed_score": step_row["score"],
                "is_seed": step_row["isSeed"],
            },
        }

        if sk_id:
            eid = f"hs:{sk_id}->{step_id}"
            edge_map[eid] = {
                "id": eid,
                "source": f"skill:{sk_id}",
                "target": step_id,
                "label": "HAS_STEP",
                "kind": "skill",
            }

        for t in tools:
            tid = f"tool:{t['id']}"
            if tid not in node_map:
                node_map[tid] = {
                    "id": tid,
                    "label": f"{t['binary']} {t['subcommand']}".strip(),
                    "role": "tool",
                    "meta": t,
                }
            eid = f"ut:{step_id}->{tid}"
            edge_map[eid] = {
                "id": eid,
                "source": step_id,
                "target": tid,
                "label": "USES_TOOL",
                "kind": "tool",
            }

        for f in flags:
            fid = f"flag:{f['id']}"
            if fid not in node_map:
                node_map[fid] = {
                    "id": fid,
                    "label": f["name"],
                    "role": "flag" if f["live_status"] == "active" else "alert_amber",
                    "meta": f,
                }
            eid = f"rf:{step_id}->{fid}"
            edge_map[eid] = {
                "id": eid,
                "source": step_id,
                "target": fid,
                "label": "REQUIRES_FLAG",
                "kind": "flag",
            }

        for ex in examples:
            exid = f"ex:{ex['id']}"
            if exid not in node_map:
                node_map[exid] = {
                    "id": exid,
                    "label": ex["title"],
                    "role": "example",
                    "subtitle": ex["command"],
                    "meta": ex,
                }
            eid = f"eb:{step_id}->{exid}"
            edge_map[eid] = {
                "id": eid,
                "source": step_id,
                "target": exid,
                "label": "EXEMPLIFIED_BY",
                "kind": "example",
            }

    for pr in prereq_edges:
        frm = str(pr.get("from") or "")
        to = str(pr.get("to") or "")
        if frm in step_ids_present and to in step_ids_present and frm != to:
            eid = f"dep:{frm}->{to}"
            kind = str(pr.get("kind") or "")
            edge_map[eid] = {
                "id": eid,
                "source": frm,
                "target": to,
                "label": f"DEPENDS_ON ({kind})" if kind else "DEPENDS_ON",
                "kind": "depends",
            }

    tb = raw.get("token_budget") or {}
    sub_tokens = int(tb.get("subgraph_tokens") or 0)
    flat_skill = int(tb.get("flat_touched_skills_tokens") or 0)
    flat_corpus = int(tb.get("flat_corpus_tokens") or 0)

    return {
        "steps": ordered_steps,
        "subgraphTokens": sub_tokens,
        "flatSkillTokens": max(flat_skill, sub_tokens),
        "allCorpusFlatTokens": max(flat_corpus, sub_tokens),
        "nodes": list(node_map.values()),
        "edges": list(edge_map.values()),
    }


def to_drift_audit_payload(
    raw: dict[str, Any],
    step_title_by_id: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Convert engine.audit() output to web DriftAuditPayload."""
    step_title_by_id = step_title_by_id or {}

    raw_flag_rows = [*(raw.get("flag_drift") or []), *(raw.get("undocumented_required_flags") or [])]
    flag_drift: list[dict[str, Any]] = []
    for r in raw_flag_rows:
        kind_raw = str(r.get("drift_type") or "FLAG_DRIFT")
        kind = "UNDOCUMENTED_REQUIRED_FLAG" if "UNDOCUMENTED" in kind_raw else "FLAG_DRIFT"
        flag_drift.append(
            {
                "kind": kind,
                "skillId": str(r.get("skill_id") or ""),
                "stepId": str(r.get("step_id") or ""),
                "stepTitle": str(r.get("step_title") or r.get("step_id") or ""),
                "toolId": str(r.get("tool_id") or ""),
                "flagId": str(r.get("flag_id") or ""),
                "flagName": str(r.get("flag_name") or r.get("flag_id") or ""),
                "liveStatus": str(r.get("live_status") or ""),
                "documentedSyntax": str(r.get("documented_syntax") or ""),
                "replacementFlag": str(r["replacement_flag"]) if r.get("replacement_flag") else None,
                "lineNo": int(r["source_line"]) if r.get("source_line") is not None else None,
                "reason": str(r["reason"]) if r.get("reason") else None,
            }
        )

    contradictions: list[dict[str, Any]] = []
    for r in raw.get("contradictions") or []:
        ds_ids = [str(x) for x in (r.get("downstream_step_ids") or []) if x]
        contradictions.append(
            {
                "stepId": str(r.get("step_id") or ""),
                "stepTitle": str(r.get("step_title") or r.get("step_id") or ""),
                "skillId": str(r.get("skill_id") or ""),
                "expectStatus": str(r.get("expect_status") or "PASS"),
                "traceId": str(r.get("trace_id") or ""),
                "observedStatus": str(r.get("observed_status") or "FAIL"),
                "exitCode": int(r["exit_code"]) if r.get("exit_code") is not None else None,
                "errorCode": str(r["error_code"]) if r.get("error_code") else None,
                "command": str(r.get("command") or ""),
                "notes": str(r.get("notes") or ""),
                "downstreamSteps": [{"id": d_id, "title": step_title_by_id.get(d_id, d_id)} for d_id in ds_ids],
            }
        )

    coverage_and_conflicts: list[dict[str, Any]] = []
    for r in [*(raw.get("coverage_gaps") or []), *(raw.get("conflicts") or [])]:
        is_conflict = str(r.get("audit_kind") or "") == "CONFLICT_PAIR" or bool(r.get("conflict_step_id"))
        other_id = str(r["conflict_step_id"]) if r.get("conflict_step_id") else None
        coverage_and_conflicts.append(
            {
                "kind": "CONFLICTS_WITH" if is_conflict else "COVERAGE_GAP",
                "stepId": str(r.get("step_id") or ""),
                "stepTitle": str(r.get("step_title") or r.get("step_id") or ""),
                "skillId": str(r.get("skill_id") or ""),
                "gapReason": None
                if is_conflict
                else f"{r.get('gap_type') or 'COVERAGE_GAP'}: {r.get('reason') or ''}",
                "otherStepId": other_id,
                "otherStepTitle": step_title_by_id.get(other_id, other_id) if other_id else None,
                "otherSkillId": str(r["conflict_skill_id"]) if r.get("conflict_skill_id") else None,
                "conflictReason": str(r["reason"]) if r.get("reason") else None,
                "severity": str(r["severity"]) if r.get("severity") else None,
            }
        )

    node_map: dict[str, dict[str, Any]] = {}
    edge_map: dict[str, dict[str, Any]] = {}

    for fd in flag_drift:
        step_role = "alert_purple" if fd["kind"] == "UNDOCUMENTED_REQUIRED_FLAG" else "alert_amber"
        if fd["stepId"] not in node_map:
            node_map[fd["stepId"]] = {
                "id": fd["stepId"],
                "label": fd["stepTitle"],
                "role": step_role,
                "subtitle": f"{fd['kind']} ({fd['skillId']})",
                "meta": fd,
            }
        fid = f"flag:{fd['flagId']}"
        if fid not in node_map:
            node_map[fid] = {
                "id": fid,
                "label": fd["flagName"],
                "role": "alert_purple" if fd["kind"] == "UNDOCUMENTED_REQUIRED_FLAG" else "flag",
                "subtitle": f"status={fd['liveStatus']}",
                "meta": fd,
            }
        eid = f"fd:{fd['stepId']}->{fid}"
        edge_map[eid] = {
            "id": eid,
            "source": fd["stepId"],
            "target": fid,
            "label": "MISSING_REQ_FLAG" if fd["kind"] == "UNDOCUMENTED_REQUIRED_FLAG" else "FLAG_DRIFT",
            "kind": "flag",
        }

    for c in contradictions:
        node_map[c["stepId"]] = {
            "id": c["stepId"],
            "label": c["stepTitle"],
            "role": "alert_red",
            "subtitle": f"{c['expectStatus']} -> {c['observedStatus']}",
            "meta": c,
        }
        tid = f"trace:{c['traceId']}"
        node_map[tid] = {
            "id": tid,
            "label": f"{c['traceId']} (exit {c['exitCode'] if c['exitCode'] is not None else '?'})",
            "role": "trace",
            "subtitle": c["notes"],
            "meta": c,
        }
        edge_map[f"ct:{c['stepId']}->{tid}"] = {
            "id": f"ct:{c['stepId']}->{tid}",
            "source": c["stepId"],
            "target": tid,
            "label": "FAIL_TRACE",
            "kind": "trace",
        }
        for ds in c["downstreamSteps"]:
            if ds["id"] not in node_map:
                node_map[ds["id"]] = {
                    "id": ds["id"],
                    "label": ds["title"],
                    "role": "alert_amber",
                    "subtitle": "Impacted downstream step",
                }
            edge_map[f"dep:{ds['id']}->{c['stepId']}"] = {
                "id": f"dep:{ds['id']}->{c['stepId']}",
                "source": ds["id"],
                "target": c["stepId"],
                "label": "DEPENDS_ON",
                "kind": "depends",
            }

    for cc in coverage_and_conflicts:
        if cc["kind"] == "CONFLICTS_WITH" and cc.get("otherStepId"):
            other_id = str(cc["otherStepId"])
            if cc["stepId"] not in node_map:
                node_map[cc["stepId"]] = {
                    "id": cc["stepId"],
                    "label": cc["stepTitle"],
                    "role": "alert_purple",
                    "subtitle": cc["skillId"],
                }
            if other_id not in node_map:
                node_map[other_id] = {
                    "id": other_id,
                    "label": cc.get("otherStepTitle") or other_id,
                    "role": "alert_purple",
                    "subtitle": cc.get("otherSkillId") or "",
                }
            pair = sorted([cc["stepId"], other_id])
            eid = f"conf:{pair[0]}--{pair[1]}"
            edge_map[eid] = {
                "id": eid,
                "source": cc["stepId"],
                "target": other_id,
                "label": f"CONFLICTS_WITH ({cc.get('severity') or 'high'})",
                "kind": "conflict",
            }

    return {
        "flagDrift": flag_drift,
        "contradictions": contradictions,
        "coverageAndConflicts": coverage_and_conflicts,
        "nodes": list(node_map.values()),
        "edges": list(edge_map.values()),
    }


def to_whatif_payload(
    raw: dict[str, Any],
    step_title_by_id: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Convert engine.whatif() output to web WhatIfPayload."""
    step_title_by_id = step_title_by_id or {}
    flag_id = str(raw.get("flag_id") or "")
    impacts = raw.get("impacts") or []
    flag_name = str(raw.get("flag_name") or (impacts[0].get("flag_name") if impacts else None) or flag_id)

    affected: list[dict[str, Any]] = []
    for r in impacts:
        tier_raw = str(r.get("impact_tier") or "DIRECT_PATCH_REQUIRED")
        hop_distance = int(r.get("hop_distance") if r.get("hop_distance") is not None else (0 if tier_raw == "DIRECT_PATCH_REQUIRED" else 1))
        direct_ids = r.get("direct_step_ids") or []
        direct_id = str(r.get("direct_step_id") or (direct_ids[0] if direct_ids else None) or r.get("step_id") or "")
        affected.append(
            {
                "flagId": str(r.get("flag_id") or flag_id),
                "flagName": str(r.get("flag_name") or flag_name),
                "directStepId": direct_id,
                "directStepTitle": step_title_by_id.get(direct_id, direct_id),
                "impactScope": "DIRECT_PATCH_REQUIRED" if (hop_distance == 0 or tier_raw == "DIRECT_PATCH_REQUIRED") else "TRANSITIVE_REVIEW",
                "affectedStepId": str(r.get("step_id") or ""),
                "affectedStepTitle": str(r.get("step_title") or r.get("step_id") or ""),
                "affectedSkillId": str(r.get("skill_id") or ""),
                "hopDistance": hop_distance,
                "documentedSyntax": str(r["documented_syntax"]) if r.get("documented_syntax") else None,
                "sourceLine": int(r["source_line"]) if r.get("source_line") is not None else None,
                "replacementFlag": str(r["replacement_flag"]) if r.get("replacement_flag") else None,
            }
        )

    node_map: dict[str, dict[str, Any]] = {}
    edge_map: dict[str, dict[str, Any]] = {}
    root_flag_id = f"flag:{flag_id}"
    node_map[root_flag_id] = {
        "id": root_flag_id,
        "label": f"{flag_name} (simulated removed)",
        "role": "flag",
        "subtitle": "Simulated removal inside rolled-back TX",
    }

    for row in affected:
        is_direct = row["impactScope"] == "DIRECT_PATCH_REQUIRED"
        sid = row["affectedStepId"]
        if sid not in node_map or is_direct:
            node_map[sid] = {
                "id": sid,
                "label": row["affectedStepTitle"],
                "role": "alert_red" if is_direct else "alert_amber",
                "subtitle": f"{row['impactScope']} · {row['affectedSkillId']}",
                "meta": row,
            }
        if is_direct:
            eid = f"req:{sid}->{root_flag_id}"
            edge_map[eid] = {
                "id": eid,
                "source": sid,
                "target": root_flag_id,
                "label": "REQUIRES_FLAG",
                "kind": "flag",
            }
        elif row["directStepId"] and row["directStepId"] != sid:
            eid = f"dep:{sid}->{row['directStepId']}"
            edge_map[eid] = {
                "id": eid,
                "source": sid,
                "target": row["directStepId"],
                "label": f"DEPENDS_ON ({row['hopDistance']}h)",
                "kind": "depends",
            }

    return {
        "flagId": flag_id,
        "flagName": flag_name,
        "beforeDigest": str(raw.get("sha256_before") or ""),
        "afterDigest": str(raw.get("sha256_after") or ""),
        "invarianceVerified": bool(raw.get("sha256_unchanged") and raw.get("rollback_verified")),
        "liveStatusDuringTx": str(raw.get("simulated_live_status") or "removed"),
        "liveStatusAfterRollback": str(raw.get("post_rollback_live_status") or raw.get("original_live_status") or ""),
        "affected": affected,
        "nodes": list(node_map.values()),
        "edges": list(edge_map.values()),
    }


def to_bitemporal_rows(raw: dict[str, Any]) -> list[dict[str, Any]]:
    """Convert engine.bitemporal() output to web BitemporalClaimRow[]."""
    rows: list[dict[str, Any]] = []
    for r in raw.get("claims") or []:
        asserted_steps = [str(s) for s in (r.get("asserted_by_steps") or []) if s]
        asserted_skills = [str(s) for s in (r.get("asserted_skill_ids") or []) if s]
        if not asserted_skills and r.get("skill_id"):
            asserted_skills = [str(r["skill_id"])]
        joined = ", ".join(asserted_steps)
        rows.append(
            {
                "claimId": str(r.get("claim_id") or ""),
                "stepId": joined,
                "stepTitle": joined,
                "skillId": ", ".join(asserted_skills),
                "scope": str(r.get("scope") or ""),
                "text": str(r.get("text") or ""),
                "validFrom": str(r.get("valid_from") or ""),
                "validTo": str(r["valid_to"]) if r.get("valid_to") else None,
                "recordedAt": str(r.get("recorded_at") or ""),
                "closedAt": str(r["closed_at"]) if r.get("closed_at") else None,
                "groundingScore": float(r.get("grounding_score") or 0.0),
                "actuallyValidOnTarget": bool(r.get("actually_valid_on")),
                "agentBelievedOnTarget": bool(r.get("agent_believed_on")),
                "supersededById": str(r["superseded_by"]) if r.get("superseded_by") else None,
                "supersededAt": str(r["superseded_at"]) if r.get("superseded_at") else None,
            }
        )
    return rows


def to_wire_envelope(raw: dict[str, Any]) -> dict[str, Any]:
    """Convert engine.run_readonly_cypher() output to web WireEnvelope."""
    envelope = {
        "columns": list(raw.get("columns") or []),
        "rows": list(raw.get("rows") or []),
        "stats": {
            "operators": raw.get("operators") or [],
            "row_count": raw.get("row_count", 0),
        },
        "error": None,
        "elapsed_ms": raw.get("elapsed_ms"),
        "parse_ms": raw.get("parse_ms"),
        "plan_ms": raw.get("plan_ms"),
        "execute_ms": raw.get("execute_ms"),
        "plan": raw.get("plan"),
        "queryType": raw.get("query_type"),
    }
    if raw.get("plan_cache") is not None:
        envelope["planCache"] = raw.get("plan_cache")
    return envelope


def _health_grade(score: int) -> str:
    if score >= 90:
        return "A"
    if score >= 80:
        return "B"
    if score >= 70:
        return "C"
    if score >= 60:
        return "D"
    return "F"


def to_skill_xray_payload(
    raw_xray: dict[str, Any],
    script_backed_by_skill: dict[str, int] | None = None,
) -> dict[str, Any]:
    """Convert diff.compute_skill_xray() output to web SkillXRayPayload."""
    script_backed_by_skill = script_backed_by_skill or {}
    raw_patches = raw_xray.get("patches") or []

    patch_count_by_skill: dict[str, int] = {}
    remediation_patches: list[dict[str, Any]] = []
    for p in raw_patches:
        sk_id = str(p.get("skill_id") or "")
        patch_count_by_skill[sk_id] = patch_count_by_skill.get(sk_id, 0) + 1
        remediation_patches.append(
            {
                "kind": str(p.get("kind") or "ALIGN_FLAG_SYNTAX"),
                "severity": str(p.get("severity") or "medium"),
                "skillId": sk_id,
                "stepId": str(p.get("step_id") or ""),
                "stepTitle": str(p.get("step_title") or ""),
                "lineNo": int(p["line_no"]) if p.get("line_no") is not None else None,
                "before": str(p.get("before") or ""),
                "after": str(p.get("after") or ""),
                "reason": str(p.get("reason") or ""),
            }
        )

    skills: list[dict[str, Any]] = []
    for s in raw_xray.get("skills") or []:
        sk_id = str(s.get("skill_id") or "")
        score = int(s.get("health_score") or 0)
        ex_cov = float(s.get("example_coverage_pct") or 0.0)
        tr_cov = float(s.get("trace_coverage_pct") or 0.0)
        skills.append(
            {
                "skillId": sk_id,
                "title": str(s.get("name") or sk_id),
                "domain": str(s.get("domain") or ""),
                "totalTokens": int(s.get("flat_tokens") or 0),
                "stepCount": int(s.get("step_count") or 0),
                "scriptBackedCount": int(script_backed_by_skill.get(sk_id, 0)),
                "flagDriftCount": int(s.get("flag_drift_count") or 0),
                "undocumentedRequiredCount": int(s.get("undocumented_flag_count") or 0),
                "contradictionCount": int(s.get("contradiction_count") or 0),
                "coverageGapCount": int(s.get("coverage_gap_count") or 0),
                "conflictCount": int(s.get("conflict_count") or 0),
                "passCount": 0,
                "failCount": 0,
                "passRatePct": float(s.get("trace_pass_rate_pct") or 0.0),
                "coveragePct": round((ex_cov + tr_cov) / 2.0, 1),
                "healthScore": score,
                "healthGrade": _health_grade(score),
                "patchCount": patch_count_by_skill.get(sk_id, 0),
            }
        )

    summary = raw_xray.get("summary") or {}
    return {
        "skills": skills,
        "remediationPatches": remediation_patches,
        "overallHealthScore": float(summary.get("avg_health_score") or 0.0),
        "totalPatches": len(remediation_patches),
        "elapsedMs": float(raw_xray.get("elapsed_ms") or 0.0),
    }


def to_skill_diff_payload(raw_diff: dict[str, Any]) -> dict[str, Any]:
    """Convert diff.diff_skill_markdown() output to web SkillDiffPayload."""
    s = raw_diff.get("summary") or {}
    return {
        "skillId": str(raw_diff.get("skill_id") or ""),
        "summary": {
            "nodesAdded": int(s.get("nodes_added") or 0),
            "nodesRemoved": int(s.get("nodes_removed") or 0),
            "nodesChanged": int(s.get("nodes_changed") or 0),
            "nodesUnchanged": int(s.get("nodes_unchanged") or 0),
            "edgesAdded": int(s.get("edges_added") or 0),
            "edgesRemoved": int(s.get("edges_removed") or 0),
            "edgesChanged": int(s.get("edges_changed") or 0),
            "tokenDelta": int(s.get("token_delta") or 0),
            "contractWarnings": int(s.get("contract_warnings") or 0),
        },
        "nodeDiffs": [
            {
                "id": str(n.get("id") or ""),
                "title": str(n.get("title") or ""),
                "diffStatus": str(n.get("diff_status") or "UNCHANGED"),
                "changedFields": list(n.get("changed_fields") or []),
                "tokenDelta": int(n.get("token_delta") or 0),
            }
            for n in (raw_diff.get("node_diffs") or [])
        ],
        "edgeDiffs": [
            {
                "id": str(e.get("id") or ""),
                "source": str(e.get("source") or ""),
                "target": str(e.get("target") or ""),
                "relType": str(e.get("rel_type") or ""),
                "diffStatus": str(e.get("diff_status") or "UNCHANGED"),
                "syntax": e.get("syntax"),
            }
            for e in (raw_diff.get("edge_diffs") or [])
        ],
        "contractWarnings": [
            {
                "stepId": str(w.get("step_id") or ""),
                "flagId": str(w.get("flag_id") or ""),
                "severity": str(w.get("severity") or "medium"),
                "message": str(w.get("message") or ""),
            }
            for w in (raw_diff.get("contract_warnings") or [])
        ],
        "nodes": list(raw_diff.get("nodes") or []),
        "edges": list(raw_diff.get("edges") or []),
        "elapsedMs": float(raw_diff.get("elapsed_ms") or 0.0),
    }
