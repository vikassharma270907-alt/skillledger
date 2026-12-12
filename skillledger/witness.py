"""Minimal Witness Proof Certificates & CrossCheck Stale-Claim Detection.

Synthesizes patterns from Relate Devpost gallery projects:
- Witness / Second Witness: isolate minimal justifying relationships explaining why a Step is included or blocked.
- CrossCheck: detect stale assertions where a Step ASSERTS a Claim that was SUPERSEDED or CONFLICTS_WITH another Step.
- Skills Graph: report upstream prerequisite readiness (READY vs BLOCKED_BY_DRIFT / BLOCKED_BY_CONTRADICTION).
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import networkx as nx
import relate

from skillledger import DEFAULT_DB_PATH
from skillledger.engine import _records_to_dicts, load_query


def extract_step_witness(
    db_path: Path = DEFAULT_DB_PATH,
    *,
    step_id: str,
    seed_ids: list[str] | None = None,
    conn: relate.Connection | None = None,
) -> dict[str, Any]:
    """Compute minimal witness provenance, CrossCheck stale claims, and readiness for a Step."""
    if not step_id.strip():
        raise ValueError("step_id cannot be empty.")

    t0 = time.perf_counter()
    q08_cypher, q08_path = load_query("q08_witness_provenance")
    owns_conn = conn is None
    active_conn = relate.connect(str(db_path), read_only=True) if owns_conn else conn
    try:
        cur = active_conn.execute(q08_cypher, {"step_id": step_id})
        _, rows = _records_to_dicts(cur)
        if not rows:
            raise LookupError(f"Step '{step_id}' not found in database.")
        row = rows[0]

        # Pull local DEPENDS_ON edges among target step + prerequisites to compute exact shortest witness path
        pr_ids = [step_id] + [
            str(p["step_id"]) for p in (row.get("prerequisites") or []) if p.get("step_id")
        ]
        edge_cur = active_conn.execute(
            """
            MATCH (a:Step)-[d:DEPENDS_ON]->(b:Step)
            WHERE a.id IN $ids AND b.id IN $ids
            RETURN a.id AS from_id, b.id AS to_id, coalesce(d.kind, 'prerequisite') AS kind, coalesce(d.reason, '') AS reason
            LIMIT 200
            """,
            {"ids": pr_ids},
        )
        _, dep_edges = _records_to_dicts(edge_cur)
    finally:
        if owns_conn:
            active_conn.close()

    # Build local dependency graph: `from_id` depends on `to_id`
    g = nx.DiGraph()
    for pid in pr_ids:
        g.add_node(pid)
    edge_meta: dict[tuple[str, str], dict[str, str]] = {}
    for e in dep_edges:
        u, v = str(e["from_id"]), str(e["to_id"])
        g.add_edge(u, v)
        edge_meta[(u, v)] = {"kind": str(e.get("kind") or "prerequisite"), "reason": str(e.get("reason") or "")}

    # Compute shortest justifying chains from any supplied seed_ids -> step_id
    witness_paths: list[dict[str, Any]] = []
    for seed in seed_ids or []:
        if seed in g and step_id in g:
            try:
                path = nx.shortest_path(g, source=seed, target=step_id)
                hops = []
                for a, b in zip(path, path[1:]):
                    meta = edge_meta.get((a, b), {"kind": "prerequisite", "reason": ""})
                    hops.append({"from": a, "to": b, "kind": meta["kind"], "reason": meta["reason"]})
                witness_paths.append({"seed_id": seed, "path": path, "hop_count": len(hops), "edges": hops})
            except nx.NetworkXNoPath:
                continue

    # CrossCheck: analyze claims, superseded claims, flag drift, trace contradictions, conflicts
    flags = list(row.get("flags") or [])
    traces = list(row.get("traces") or [])
    claims = list(row.get("claims") or [])
    conflicts = list(row.get("conflicts") or [])
    examples = list(row.get("examples") or [])
    prereqs = list(row.get("prerequisites") or [])
    downstream = list(row.get("downstream_dependents") or [])

    drift_issues = [
        f
        for f in flags
        if f.get("live_status") != "active"
        or (f.get("documented_syntax") and f["documented_syntax"] not in (f.get("name"), f.get("syntax")))
    ]
    fail_traces = [tr for tr in traces if tr.get("observed_status") in ("FAIL", "ERROR")]
    pass_traces = [tr for tr in traces if tr.get("observed_status") == "PASS"]
    stale_claims = [c for c in claims if c.get("superseded_by")]

    blockers: list[dict[str, Any]] = []
    for fl in drift_issues:
        blockers.append(
            {
                "type": "FLAG_DRIFT",
                "severity": "high" if fl.get("live_status") == "removed" else "medium",
                "node_id": f"flag:{fl['id']}",
                "summary": f"Flag '{fl.get('documented_syntax') or fl.get('name')}' drifts from '{fl.get('syntax') or fl.get('name')}' ({fl.get('live_status')}).",
            }
        )
    for tr in fail_traces:
        if row.get("expect_status") == "PASS":
            blockers.append(
                {
                    "type": "CONTRADICTION_DRIFT",
                    "severity": "critical",
                    "node_id": f"trace:{tr['id']}",
                    "summary": f"Step expects PASS but TraceRun '{tr['id']}' observed {tr.get('observed_status')} (exit={tr.get('exit_code')}).",
                }
            )
    for cl in stale_claims:
        blockers.append(
            {
                "type": "STALE_SUPERSEDED_CLAIM",
                "severity": "high",
                "node_id": f"claim:{cl['id']}",
                "summary": f"Asserted claim '{cl['id']}' was superseded by '{cl['superseded_by']}' at {cl.get('superseded_at')}.",
            }
        )
    for cf in conflicts:
        blockers.append(
            {
                "type": "CONFLICTS_WITH",
                "severity": str(cf.get("severity") or "medium"),
                "node_id": str(cf["step_id"]),
                "summary": f"Conflicts with '{cf['step_id']}': {cf.get('reason')}",
            }
        )

    if any(b["type"] == "CONTRADICTION_DRIFT" for b in blockers):
        readiness = "BLOCKED_BY_CONTRADICTION"
    elif any(b["type"] in ("FLAG_DRIFT", "STALE_SUPERSEDED_CLAIM") for b in blockers):
        readiness = "BLOCKED_BY_DRIFT"
    elif blockers:
        readiness = "NEEDS_REVIEW"
    else:
        readiness = "READY"

    # Build minimal Witness subgraph for Cytoscape visualization
    node_map: dict[str, dict[str, Any]] = {
        step_id: {
            "id": step_id,
            "label": str(row.get("title") or step_id),
            "role": "alert_red" if readiness.startswith("BLOCKED") else "step",
            "subtitle": f"{row.get('skill_id')} · {readiness}",
        }
    }
    edge_map: dict[str, dict[str, Any]] = {}

    for pr in prereqs:
        pid = str(pr["step_id"])
        node_map.setdefault(
            pid,
            {"id": pid, "label": str(pr.get("title") or pid), "role": "step", "subtitle": f"Prerequisite ({pr.get('skill_id')})"},
        )
    for e in dep_edges:
        eid = f"dep:{e['from_id']}->{e['to_id']}"
        edge_map[eid] = {
            "id": eid,
            "source": str(e["from_id"]),
            "target": str(e["to_id"]),
            "label": str(e.get("kind") or "DEPENDS_ON"),
            "kind": "depends",
        }
    for fl in flags:
        fid = f"flag:{fl['id']}"
        is_bad = fl in drift_issues
        node_map[fid] = {
            "id": fid,
            "label": str(fl.get("name") or fl["id"]),
            "role": "alert_red" if is_bad else "flag",
            "subtitle": str(fl.get("documented_syntax") or fl.get("live_status") or ""),
        }
        edge_map[f"rf:{step_id}->{fid}"] = {
            "id": f"rf:{step_id}->{fid}",
            "source": step_id,
            "target": fid,
            "label": "REQUIRES_FLAG",
            "kind": "conflict" if is_bad else "flag",
        }
    for tr in traces:
        tid = f"trace:{tr['id']}"
        is_fail = tr.get("observed_status") in ("FAIL", "ERROR")
        node_map[tid] = {
            "id": tid,
            "label": f"{tr['id']} ({tr.get('observed_status')})",
            "role": "alert_red" if is_fail else "trace",
            "subtitle": str(tr.get("notes") or "")[:80],
        }
        edge_map[f"tr:{step_id}->{tid}"] = {
            "id": f"tr:{step_id}->{tid}",
            "source": step_id,
            "target": tid,
            "label": "GROUNDED_IN",
            "kind": "trace",
        }
    for cl in claims:
        cid = f"claim:{cl['id']}"
        is_stale = bool(cl.get("superseded_by"))
        node_map[cid] = {
            "id": cid,
            "label": str(cl["id"]),
            "role": "alert_amber" if is_stale else "claim",
            "subtitle": str(cl.get("text") or "")[:80],
        }
        edge_map[f"cl:{step_id}->{cid}"] = {
            "id": f"cl:{step_id}->{cid}",
            "source": step_id,
            "target": cid,
            "label": "ASSERTS",
            "kind": "claim",
        }
        if cl.get("superseded_by"):
            nid = f"claim:{cl['superseded_by']}"
            node_map.setdefault(nid, {"id": nid, "label": str(cl["superseded_by"]), "role": "claim"})
            edge_map[f"sup:{nid}->{cid}"] = {
                "id": f"sup:{nid}->{cid}",
                "source": nid,
                "target": cid,
                "label": "SUPERSEDES",
                "kind": "conflict",
            }

    return {
        "step_id": step_id,
        "skill_id": str(row.get("skill_id") or ""),
        "skill_name": str(row.get("skill_name") or ""),
        "title": str(row.get("title") or step_id),
        "readiness": readiness,
        "blockers": blockers,
        "witness_paths": witness_paths,
        "minimal_edge_count": len(edge_map),
        "prerequisite_count": len(prereqs),
        "downstream_count": len(downstream),
        "example_count": len(examples),
        "trace_summary": {"pass": len(pass_traces), "fail": len(fail_traces)},
        "stale_claims": stale_claims,
        "prerequisites": prereqs,
        "downstream_dependents": downstream,
        "flags": flags,
        "traces": traces,
        "claims": claims,
        "conflicts": conflicts,
        "nodes": list(node_map.values()),
        "edges": list(edge_map.values()),
        "query_path": str(q08_path),
        "cypher": q08_cypher,
        "params": {"step_id": step_id},
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 3),
    }
