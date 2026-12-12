"""Graph Checkpoint Diff View, Software Design X-Ray Matrix, and Remediation Patches.

Inspired by jexp/relate-ideas (`diff-view-for-graphs.md` & `software-design-x-rays.md`).
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import networkx as nx
import relate

from skillledger import DEFAULT_DB_PATH
from skillledger.engine import _records_to_dicts, audit as engine_audit
from skillledger.ingest import parse_skill_markdown


def compute_loadbearing_analysis(conn: relate.Connection) -> dict[str, Any]:
    """Compute Loadbearing criticality & CiteWeave structural bridges via networkx."""
    st_cur = conn.execute(
        "MATCH (st:Step) WHERE coalesce(st.deprecated, false) = false "
        "RETURN st.id AS id, st.title AS title, st.skill_id AS skill_id, st.kind AS kind LIMIT 1000"
    )
    _, st_rows = _records_to_dicts(st_cur)

    dep_cur = conn.execute(
        "MATCH (a:Step)-[d:DEPENDS_ON]->(b:Step) "
        "WHERE coalesce(a.deprecated, false) = false AND coalesce(b.deprecated, false) = false "
        "RETURN a.id AS downstream_id, b.id AS prereq_id, coalesce(d.kind, 'prerequisite') AS kind LIMIT 2000"
    )
    _, dep_rows = _records_to_dicts(dep_cur)

    fl_cur = conn.execute(
        "MATCH (st:Step)-[:REQUIRES_FLAG]->(f:Flag) "
        "WHERE coalesce(st.deprecated, false) = false "
        "RETURN f.id AS flag_id, f.name AS flag_name, f.live_status AS live_status, collect(DISTINCT st.id) AS step_ids LIMIT 500"
    )
    _, fl_rows = _records_to_dicts(fl_cur)

    g = nx.DiGraph()
    step_meta: dict[str, dict[str, Any]] = {}
    for r in st_rows:
        sid = str(r["id"])
        step_meta[sid] = r
        g.add_node(sid)

    cross_skill_bridges: list[dict[str, Any]] = []
    for e in dep_rows:
        down = str(e["downstream_id"])
        pre = str(e["prereq_id"])
        if down in step_meta and pre in step_meta and down != pre:
            # Edge pre -> down means breaking `pre` cascades to `down`
            g.add_edge(pre, down)
            if step_meta[down]["skill_id"] != step_meta[pre]["skill_id"]:
                cross_skill_bridges.append(
                    {
                        "from_step_id": down,
                        "from_skill_id": step_meta[down]["skill_id"],
                        "to_step_id": pre,
                        "to_skill_id": step_meta[pre]["skill_id"],
                        "kind": str(e.get("kind") or "prerequisite"),
                    }
                )

    betweenness = nx.betweenness_centrality(g) if g.number_of_nodes() > 0 else {}
    max_reach = max((len(nx.descendants(g, n)) for n in g.nodes), default=1) or 1

    loadbearing_steps: list[dict[str, Any]] = []
    for sid, meta in step_meta.items():
        downstream_reach = len(nx.descendants(g, sid)) if sid in g else 0
        upstream_deps = len(nx.ancestors(g, sid)) if sid in g else 0
        bet = round(float(betweenness.get(sid, 0.0)), 4)
        score = min(100, round((downstream_reach / max_reach) * 70 + min(1.0, bet * 4.0) * 30))
        tier = "pillar" if downstream_reach >= 3 or bet >= 0.05 else "connector" if downstream_reach >= 1 else "leaf"
        loadbearing_steps.append(
            {
                "step_id": sid,
                "title": str(meta.get("title") or sid),
                "skill_id": str(meta.get("skill_id") or ""),
                "kind": str(meta.get("kind") or "script_backed"),
                "downstream_reach": downstream_reach,
                "upstream_deps": upstream_deps,
                "betweenness": bet,
                "loadbearing_score": score,
                "structural_role": tier,
            }
        )

    loadbearing_steps.sort(
        key=lambda x: (-x["loadbearing_score"], -x["downstream_reach"], -x["betweenness"], x["step_id"])
    )

    loadbearing_flags: list[dict[str, Any]] = []
    for fr in fl_rows:
        direct_steps = [str(s) for s in (fr.get("step_ids") or []) if s in g]
        transitive_set: set[str] = set(direct_steps)
        for ds in direct_steps:
            transitive_set.update(nx.descendants(g, ds))
        loadbearing_flags.append(
            {
                "flag_id": str(fr["flag_id"]),
                "flag_name": str(fr.get("flag_name") or fr["flag_id"]),
                "live_status": str(fr.get("live_status") or "active"),
                "direct_consumers": len(direct_steps),
                "total_blast_radius": len(transitive_set),
            }
        )
    loadbearing_flags.sort(key=lambda x: (-x["total_blast_radius"], -x["direct_consumers"], x["flag_id"]))

    components = nx.number_weakly_connected_components(g) if g.number_of_nodes() > 0 else 0
    return {
        "loadbearing_steps": loadbearing_steps[:12],
        "loadbearing_flags": loadbearing_flags[:10],
        "cross_skill_bridges": cross_skill_bridges[:20],
        "graph_topology": {
            "total_steps": g.number_of_nodes(),
            "dependency_edges": g.number_of_edges(),
            "weakly_connected_components": components,
            "pillar_count": sum(1 for s in loadbearing_steps if s["structural_role"] == "pillar"),
        },
    }


def compute_remediation_patches(audit_result: dict[str, Any]) -> list[dict[str, Any]]:
    """Derive deterministic CLI/Cypher remediation patches for every detected fault."""
    patches: list[dict[str, Any]] = []

    for row in audit_result.get("flag_drift") or []:
        doc = str(row.get("documented_syntax") or "").strip()
        repl = row.get("replacement_flag")
        live = str(row.get("live_status") or "")
        flag_name = str(row.get("flag_name") or row.get("flag_id") or "")
        before = doc or flag_name
        if repl:
            after = str(repl)
            kind = "REPLACE_DEPRECATED_SYNTAX"
        elif "=" in doc and not doc.startswith("--read-only="):
            after = doc.replace("=", " ", 1)
            kind = "FIX_FLAG_SEPARATOR"
        elif live in ("deprecated", "removed"):
            after = f"# Remove {flag_name} ({live})"
            kind = "REMOVE_DEPRECATED_FLAG"
        else:
            after = flag_name
            kind = "ALIGN_FLAG_SYNTAX"

        patches.append(
            {
                "kind": kind,
                "severity": "high" if live == "removed" else "medium",
                "skill_id": str(row.get("skill_id") or ""),
                "step_id": str(row.get("step_id") or ""),
                "step_title": str(row.get("step_title") or ""),
                "line_no": row.get("line_no"),
                "before": before,
                "after": after,
                "reason": (
                    f"Flag '{flag_name}' is '{live}' in tools.json"
                    + (f"; replace with '{repl}'" if repl else ".")
                ),
            }
        )

    for row in audit_result.get("undocumented_required_flags") or []:
        flag_name = str(row.get("flag_name") or row.get("flag_id") or "")
        tool_id = str(row.get("tool_id") or "")
        patches.append(
            {
                "kind": "ADD_REQUIRED_FLAG",
                "severity": "high",
                "skill_id": str(row.get("skill_id") or ""),
                "step_id": str(row.get("step_id") or ""),
                "step_title": str(row.get("step_title") or ""),
                "line_no": row.get("line_no"),
                "before": f"requires_flags: [...]  # missing {flag_name}",
                "after": f"requires_flags: [..., {row.get('flag_id')}]  # bind {flag_name} for {tool_id}",
                "reason": str(row.get("reason") or f"Required flag '{flag_name}' omitted from step."),
            }
        )

    for row in audit_result.get("contradictions") or []:
        patches.append(
            {
                "kind": "RECONCILE_CONTRADICTION",
                "severity": "critical",
                "skill_id": str(row.get("skill_id") or ""),
                "step_id": str(row.get("step_id") or ""),
                "step_title": str(row.get("step_title") or ""),
                "line_no": None,
                "before": f"expect_status: {row.get('expect_status', 'PASS')}",
                "after": f"# Fix command/flags failing with {row.get('error_code') or 'exit ' + str(row.get('exit_code'))}",
                "reason": str(row.get("notes") or "Step expects PASS but live TraceRun recorded FAIL."),
            }
        )

    return patches


def compute_skill_xray(
    db_path: Path = DEFAULT_DB_PATH,
    conn: relate.Connection | None = None,
) -> dict[str, Any]:
    """Compute Software Design X-Ray health metrics per Skill node."""
    t0 = time.perf_counter()
    owns_conn = conn is None
    active_conn = relate.connect(str(db_path), read_only=True) if owns_conn else conn
    try:
        cur = active_conn.execute(
            """
            MATCH (s:Skill)
            OPTIONAL MATCH (s)-[:HAS_STEP]->(st:Step)
            WITH s, collect(st) AS steps
            RETURN s.id AS skill_id,
                   s.name AS name,
                   s.domain AS domain,
                   s.version AS version,
                   s.source_file AS source_file,
                   s.total_tokens AS flat_tokens,
                   size(steps) AS step_count,
                   reduce(acc = 0, x IN steps | acc + coalesce(x.token_cost, 0)) AS sum_step_tokens,
                   size([x IN steps WHERE EXISTS { MATCH (x)-[:EXEMPLIFIED_BY]->(:Example) }]) AS steps_with_examples,
                   size([x IN steps WHERE EXISTS { MATCH (x)-[:GROUNDED_IN]->(:TraceRun) }]) AS steps_with_traces,
                   size([x IN steps WHERE EXISTS { MATCH (x)-[:GROUNDED_IN]->(tr:TraceRun) WHERE tr.observed_status = 'PASS' } AND NOT EXISTS { MATCH (x)-[:GROUNDED_IN]->(tr2:TraceRun) WHERE tr2.observed_status = 'FAIL' }]) AS clean_pass_steps,
                   size([x IN steps WHERE EXISTS { MATCH (x)-[:GROUNDED_IN]->(tr:TraceRun) WHERE tr.observed_status = 'FAIL' }]) AS fail_steps
            ORDER BY s.id ASC
            LIMIT 200
            """
        )
        _, skill_rows = _records_to_dicts(cur)
        aud = engine_audit(db_path, conn=active_conn)
        loadbearing = compute_loadbearing_analysis(active_conn)
    finally:
        if owns_conn:
            active_conn.close()

    drift_by_skill: dict[str, int] = {}
    undoc_by_skill: dict[str, int] = {}
    contra_by_skill: dict[str, int] = {}
    gap_by_skill: dict[str, int] = {}
    conflict_by_skill: dict[str, int] = {}

    for r in aud.get("flag_drift") or []:
        sk = str(r.get("skill_id") or "")
        drift_by_skill[sk] = drift_by_skill.get(sk, 0) + 1
    for r in aud.get("undocumented_required_flags") or []:
        sk = str(r.get("skill_id") or "")
        undoc_by_skill[sk] = undoc_by_skill.get(sk, 0) + 1
    for r in aud.get("contradictions") or []:
        sk = str(r.get("skill_id") or "")
        contra_by_skill[sk] = contra_by_skill.get(sk, 0) + 1
    for r in aud.get("coverage_gaps") or []:
        sk = str(r.get("skill_id") or "")
        gap_by_skill[sk] = gap_by_skill.get(sk, 0) + 1
    for r in aud.get("conflicts") or []:
        sk = str(r.get("skill_id") or "")
        c_sk = str(r.get("conflict_skill_id") or "")
        if sk:
            conflict_by_skill[sk] = conflict_by_skill.get(sk, 0) + 1
        if c_sk and c_sk != sk:
            conflict_by_skill[c_sk] = conflict_by_skill.get(c_sk, 0) + 1

    xray_rows: list[dict[str, Any]] = []
    for r in skill_rows:
        sk = str(r.get("skill_id") or "")
        step_count = max(1, int(r.get("step_count") or 0))
        drifts = drift_by_skill.get(sk, 0)
        undocs = undoc_by_skill.get(sk, 0)
        contras = contra_by_skill.get(sk, 0)
        gaps = gap_by_skill.get(sk, 0)
        conflicts = conflict_by_skill.get(sk, 0)

        penalty = contras * 18 + undocs * 10 + drifts * 10 + conflicts * 8 + gaps * 5
        health_score = max(0, min(100, 100 - penalty))
        risk_tier = "critical" if (contras > 0 or health_score < 60) else "attention" if health_score < 85 else "healthy"

        pass_s = int(r.get("clean_pass_steps") or 0)
        fail_s = int(r.get("fail_steps") or 0)
        denom = pass_s + fail_s
        pass_rate = round((pass_s / denom) * 100.0, 1) if denom > 0 else 0.0

        xray_rows.append(
            {
                "skill_id": sk,
                "name": str(r.get("name") or sk),
                "domain": str(r.get("domain") or ""),
                "version": str(r.get("version") or ""),
                "source_file": str(r.get("source_file") or ""),
                "flat_tokens": int(r.get("flat_tokens") or 0),
                "step_count": int(r.get("step_count") or 0),
                "sum_step_tokens": int(r.get("sum_step_tokens") or 0),
                "example_coverage_pct": round((int(r.get("steps_with_examples") or 0) / step_count) * 100.0, 1),
                "trace_coverage_pct": round((int(r.get("steps_with_traces") or 0) / step_count) * 100.0, 1),
                "trace_pass_rate_pct": pass_rate,
                "flag_drift_count": drifts,
                "undocumented_flag_count": undocs,
                "contradiction_count": contras,
                "coverage_gap_count": gaps,
                "conflict_count": conflicts,
                "health_score": health_score,
                "risk_tier": risk_tier,
            }
        )

    xray_rows.sort(key=lambda item: (item["health_score"], -item["contradiction_count"], item["skill_id"]))
    patches = compute_remediation_patches(aud)
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

    return {
        "skills": xray_rows,
        "patches": patches,
        "loadbearing": loadbearing,
        "summary": {
            "total_skills": len(xray_rows),
            "critical_skills": sum(1 for s in xray_rows if s["risk_tier"] == "critical"),
            "attention_skills": sum(1 for s in xray_rows if s["risk_tier"] == "attention"),
            "healthy_skills": sum(1 for s in xray_rows if s["risk_tier"] == "healthy"),
            "avg_health_score": round(
                sum(s["health_score"] for s in xray_rows) / max(1, len(xray_rows)), 1
            ),
            "total_patches": len(patches),
        },
        "elapsed_ms": elapsed_ms,
    }


def _extract_skill_subgraph_from_db(conn: relate.Connection, skill_id: str) -> dict[str, Any]:
    """Read current nodes and edges belonging to a skill_id from a live Relate store."""
    st_cur = conn.execute(
        """
        MATCH (st:Step {skill_id: $sid})
        OPTIONAL MATCH (st)-[dep:DEPENDS_ON]->(pr:Step)
        OPTIONAL MATCH (st)-[:USES_TOOL]->(t:Tool)
        OPTIONAL MATCH (st)-[rf:REQUIRES_FLAG]->(f:Flag)
        OPTIONAL MATCH (st)-[:EXEMPLIFIED_BY]->(ex:Example)
        RETURN st.id AS id,
               st.title AS title,
               st.kind AS kind,
               st.instruction AS instruction,
               st.done_criteria AS done_criteria,
               st.expect_status AS expect_status,
               st.deprecated AS deprecated,
               st.token_cost AS token_cost,
               collect(DISTINCT CASE WHEN pr IS NULL THEN NULL ELSE {to: pr.id, kind: coalesce(dep.kind, 'prerequisite')} END) AS depends_on,
               collect(DISTINCT t.id) AS tools,
               collect(DISTINCT CASE WHEN f IS NULL THEN NULL ELSE {flag_id: f.id, documented_syntax: coalesce(rf.documented_syntax, f.flag_name, f.name)} END) AS flags,
               collect(DISTINCT ex.id) AS examples
        ORDER BY st.id
        LIMIT 500
        """,
        {"sid": skill_id},
    )
    _, st_rows = _records_to_dicts(st_cur)
    steps: dict[str, dict[str, Any]] = {}
    edges: dict[str, dict[str, str]] = {}

    for r in st_rows:
        sid = str(r["id"])
        steps[sid] = {
            "id": sid,
            "title": str(r.get("title") or sid),
            "kind": str(r.get("kind") or "script_backed"),
            "instruction": str(r.get("instruction") or ""),
            "done_criteria": str(r.get("done_criteria") or ""),
            "expect_status": str(r.get("expect_status") or "PASS"),
            "deprecated": bool(r.get("deprecated", False)),
            "token_cost": int(r.get("token_cost") or 0),
        }
        for dep in r.get("depends_on") or []:
            if isinstance(dep, dict) and dep.get("to"):
                eid = f"dep:{sid}->{dep['to']}"
                edges[eid] = {"id": eid, "source": sid, "target": str(dep["to"]), "type": "DEPENDS_ON"}
        for tid in r.get("tools") or []:
            if tid:
                eid = f"ut:{sid}->tool:{tid}"
                edges[eid] = {"id": eid, "source": sid, "target": f"tool:{tid}", "type": "USES_TOOL"}
        for fl in r.get("flags") or []:
            if isinstance(fl, dict) and fl.get("flag_id"):
                eid = f"rf:{sid}->flag:{fl['flag_id']}"
                edges[eid] = {
                    "id": eid,
                    "source": sid,
                    "target": f"flag:{fl['flag_id']}",
                    "type": "REQUIRES_FLAG",
                    "syntax": str(fl.get("documented_syntax") or ""),
                }
        for exid in r.get("examples") or []:
            if exid:
                eid = f"eb:{sid}->ex:{exid}"
                edges[eid] = {"id": eid, "source": sid, "target": f"ex:{exid}", "type": "EXEMPLIFIED_BY"}

    return {"skill_id": skill_id, "steps": steps, "edges": edges}


def _extract_skill_subgraph_from_parsed(parsed: dict[str, Any]) -> dict[str, Any]:
    skill_id = str(parsed["skill"]["id"])
    steps: dict[str, dict[str, Any]] = {}
    edges: dict[str, dict[str, str]] = {}

    for st in parsed.get("steps") or []:
        sid = str(st["id"])
        steps[sid] = {
            "id": sid,
            "title": str(st.get("title") or sid),
            "kind": str(st.get("kind") or "script_backed"),
            "instruction": str(st.get("instruction") or ""),
            "done_criteria": str(st.get("done_criteria") or ""),
            "expect_status": str(st.get("expect_status") or "PASS"),
            "deprecated": bool(st.get("deprecated", False)),
            "token_cost": int(st.get("token_cost") or 0),
        }

    for dep in parsed.get("depends_on") or []:
        src = str(dep["from_step_id"])
        tgt = str(dep["to_step_id"])
        eid = f"dep:{src}->{tgt}"
        edges[eid] = {"id": eid, "source": src, "target": tgt, "type": "DEPENDS_ON"}
    for ut in parsed.get("uses_tool") or []:
        src = str(ut["step_id"])
        tgt = str(ut["tool_id"])
        eid = f"ut:{src}->tool:{tgt}"
        edges[eid] = {"id": eid, "source": src, "target": f"tool:{tgt}", "type": "USES_TOOL"}
    for rf in parsed.get("requires_flag") or []:
        src = str(rf["step_id"])
        tgt = str(rf["flag_id"])
        eid = f"rf:{src}->flag:{tgt}"
        edges[eid] = {
            "id": eid,
            "source": src,
            "target": f"flag:{tgt}",
            "type": "REQUIRES_FLAG",
            "syntax": str(rf.get("documented_syntax") or ""),
        }
    for eb in parsed.get("exemplified_by") or []:
        src = str(eb["step_id"])
        tgt = str(eb["example_id"])
        eid = f"eb:{src}->ex:{tgt}"
        edges[eid] = {"id": eid, "source": src, "target": f"ex:{tgt}", "type": "EXEMPLIFIED_BY"}

    return {"skill_id": skill_id, "steps": steps, "edges": edges}


def diff_skill_markdown(
    db_path: Path = DEFAULT_DB_PATH,
    *,
    markdown: str,
    filename: str = "candidate-skill.md",
    conn: relate.Connection | None = None,
) -> dict[str, Any]:
    """Compare a candidate SKILL.md against the live Relate store without mutating anything.

    Materializes :Added, :Removed, :Changed nodes and edges plus Cytoscape graph payload.
    """
    t0 = time.perf_counter()
    parsed = parse_skill_markdown(markdown, f"candidate/{filename}")
    candidate = _extract_skill_subgraph_from_parsed(parsed)
    skill_id = candidate["skill_id"]

    owns_conn = conn is None
    active_conn = relate.connect(str(db_path), read_only=True) if owns_conn else conn
    try:
        baseline = _extract_skill_subgraph_from_db(active_conn, skill_id)
        # Validate referenced flags against live Tool/Flag contracts in the store
        fl_cur = active_conn.execute(
            "MATCH (f:Flag) RETURN f.id AS id, coalesce(f.flag_name, f.name) AS name, f.live_status AS live_status, f.replacement_flag AS replacement_flag LIMIT 500"
        )
        _, flag_rows = _records_to_dicts(fl_cur)
    finally:
        if owns_conn:
            active_conn.close()

    live_flags = {str(f["id"]): f for f in flag_rows if f.get("id")}

    base_steps = baseline["steps"]
    cand_steps = candidate["steps"]
    all_step_ids = sorted(set(base_steps.keys()) | set(cand_steps.keys()))

    node_diffs: list[dict[str, Any]] = []
    cy_nodes: list[dict[str, Any]] = []
    cy_edges: list[dict[str, Any]] = []

    compare_fields = ("title", "kind", "instruction", "done_criteria", "expect_status", "deprecated", "token_cost")

    for sid in all_step_ids:
        b = base_steps.get(sid)
        c = cand_steps.get(sid)
        if b is None and c is not None:
            status = "ADDED"
            role = "step"
            changed_fields = list(compare_fields)
            title = c["title"]
            token_delta = c["token_cost"]
        elif b is not None and c is None:
            status = "REMOVED"
            role = "alert_red"
            changed_fields = list(compare_fields)
            title = b["title"]
            token_delta = -b["token_cost"]
        else:
            assert b is not None and c is not None
            changed_fields = [f for f in compare_fields if b.get(f) != c.get(f)]
            status = "CHANGED" if changed_fields else "UNCHANGED"
            role = "alert_amber" if changed_fields else "claim"
            title = c["title"]
            token_delta = c["token_cost"] - b["token_cost"]

        node_diffs.append(
            {
                "id": sid,
                "title": title,
                "diff_status": status,
                "changed_fields": changed_fields,
                "token_delta": token_delta,
            }
        )
        cy_nodes.append(
            {
                "id": sid,
                "label": f"[{status}] {title}",
                "role": role,
                "subtitle": f"Changed: {', '.join(changed_fields)}" if changed_fields else "Unchanged in candidate",
                "meta": {"diff_status": status, "changed_fields": changed_fields, "token_delta": token_delta},
            }
        )

    base_edges = baseline["edges"]
    cand_edges = candidate["edges"]
    all_edge_ids = sorted(set(base_edges.keys()) | set(cand_edges.keys()))
    edge_diffs: list[dict[str, Any]] = []
    contract_warnings: list[dict[str, Any]] = []

    seen_targets: set[str] = set(all_step_ids)

    for eid in all_edge_ids:
        be = base_edges.get(eid)
        ce = cand_edges.get(eid)
        if be is None and ce is not None:
            estatus = "ADDED"
            ref = ce
        elif be is not None and ce is None:
            estatus = "REMOVED"
            ref = be
        elif be is not None and ce is not None:
            estatus = "CHANGED" if be.get("syntax", "") != ce.get("syntax", "") else "UNCHANGED"
            ref = ce
        else:
            continue

        edge_diffs.append(
            {
                "id": eid,
                "source": ref["source"],
                "target": ref["target"],
                "rel_type": ref["type"],
                "diff_status": estatus,
                "syntax": ref.get("syntax"),
            }
        )

        tgt = ref["target"]
        if tgt not in seen_targets:
            seen_targets.add(tgt)
            if tgt.startswith("flag:"):
                fid = tgt.removeprefix("flag:")
                finfo = live_flags.get(fid)
                frole = "flag"
                if not finfo:
                    frole = "alert_purple"
                    contract_warnings.append(
                        {
                            "step_id": ref["source"],
                            "flag_id": fid,
                            "severity": "medium",
                            "message": f"Flag '{fid}' not found in live tools.json contract.",
                        }
                    )
                elif finfo.get("live_status") != "active":
                    frole = "alert_red"
                    if estatus != "REMOVED":
                        contract_warnings.append(
                            {
                                "step_id": ref["source"],
                                "flag_id": fid,
                                "severity": "high",
                                "message": f"Candidate references {finfo['live_status']} flag '{finfo.get('name', fid)}'"
                                + (f" (replace with {finfo['replacement_flag']})" if finfo.get("replacement_flag") else ""),
                            }
                        )
                cy_nodes.append({"id": tgt, "label": finfo.get("name", fid) if finfo else fid, "role": frole})
            elif tgt.startswith("tool:"):
                cy_nodes.append({"id": tgt, "label": tgt.removeprefix("tool:"), "role": "tool"})
            elif tgt.startswith("ex:"):
                cy_nodes.append({"id": tgt, "label": tgt.removeprefix("ex:"), "role": "example"})

        kind_map = {
            "ADDED": "example",
            "REMOVED": "trace",
            "CHANGED": "flag",
            "UNCHANGED": "skill",
        }
        cy_edges.append(
            {
                "id": eid,
                "source": ref["source"],
                "target": tgt,
                "label": f"{ref['type']} ({estatus})",
                "kind": kind_map[estatus],
            }
        )

    counts = {
        "nodes_added": sum(1 for n in node_diffs if n["diff_status"] == "ADDED"),
        "nodes_removed": sum(1 for n in node_diffs if n["diff_status"] == "REMOVED"),
        "nodes_changed": sum(1 for n in node_diffs if n["diff_status"] == "CHANGED"),
        "nodes_unchanged": sum(1 for n in node_diffs if n["diff_status"] == "UNCHANGED"),
        "edges_added": sum(1 for e in edge_diffs if e["diff_status"] == "ADDED"),
        "edges_removed": sum(1 for e in edge_diffs if e["diff_status"] == "REMOVED"),
        "edges_changed": sum(1 for e in edge_diffs if e["diff_status"] == "CHANGED"),
        "token_delta": sum(n["token_delta"] for n in node_diffs),
        "contract_warnings": len(contract_warnings),
    }

    return {
        "skill_id": skill_id,
        "summary": counts,
        "node_diffs": node_diffs,
        "edge_diffs": edge_diffs,
        "contract_warnings": contract_warnings,
        "nodes": cy_nodes,
        "edges": cy_edges,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 3),
    }


def diff_json_exports(baseline_dir: Path, target_dir: Path) -> dict[str, Any]:
    """Compare two `relate clone --to-snapshot-format json` graph.json checkpoints."""
    base_doc = json.loads((baseline_dir / "graph.json").read_text(encoding="utf-8"))
    targ_doc = json.loads((target_dir / "graph.json").read_text(encoding="utf-8"))

    def _node_key(n: dict[str, Any]) -> str:
        props = n.get("properties") or {}
        labels = ":".join(sorted(n.get("labels") or []))
        return f"{labels}::{props.get('id', n.get('id'))}"

    base_nodes = {_node_key(n): n for n in base_doc.get("nodes") or []}
    targ_nodes = {_node_key(n): n for n in targ_doc.get("nodes") or []}

    added = sorted(set(targ_nodes) - set(base_nodes))
    removed = sorted(set(base_nodes) - set(targ_nodes))
    changed = [
        k
        for k in sorted(set(base_nodes) & set(targ_nodes))
        if (base_nodes[k].get("properties") or {}) != (targ_nodes[k].get("properties") or {})
    ]
    return {
        "baseline_nodes": len(base_nodes),
        "target_nodes": len(targ_nodes),
        "added": added,
        "removed": removed,
        "changed": changed,
    }
