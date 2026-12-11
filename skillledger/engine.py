"""Read-only query, recall, audit, what-if, bi-temporal, and explain/profile engine for SkillLedger."""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any, Literal

import networkx as nx
import relate

from skillledger import DEFAULT_DB_PATH, QUERIES_DIR
from skillledger.embedder import embed_query

QUERY_ALIASES: dict[str, str] = {
    "q01": "q01_task_subgraph.cypher",
    "q01_task_subgraph": "q01_task_subgraph.cypher",
    "q02": "q02_flag_drift.cypher",
    "q02_flag_drift": "q02_flag_drift.cypher",
    "q03": "q03_contradiction_audit.cypher",
    "q03_contradiction_audit": "q03_contradiction_audit.cypher",
    "q04": "q04_coverage_gaps.cypher",
    "q04_coverage_gaps": "q04_coverage_gaps.cypher",
    "q05": "q05_whatif_flag_deprecation.cypher",
    "q05_whatif_flag_deprecation": "q05_whatif_flag_deprecation.cypher",
    "q06": "q06_bitemporal_audit.cypher",
    "q06_bitemporal_audit": "q06_bitemporal_audit.cypher",
}

WRITE_KEYWORD_RE = re.compile(
    r"\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD\s+CSV|FOREACH)\b",
    re.IGNORECASE,
)

WRITE_OPERATORS = {
    "Create",
    "Merge",
    "Delete",
    "DetachDelete",
    "SetProperty",
    "SetProperties",
    "SetLabels",
    "RemoveProperty",
    "RemoveLabels",
    "DropIndex",
    "DropConstraint",
    "CreateIndex",
    "CreateConstraint",
    "LoadCsv",
    "Foreach",
}

WRITE_OPERATOR_RE = re.compile(
    r"(Create|Merge|Delete|DetachDelete|SetProperty|SetProperties|SetLabels|RemoveProperty|RemoveLabels|DropIndex|DropConstraint|CreateIndex|CreateConstraint|LoadCsv|Foreach)",
    re.IGNORECASE,
)


class ReadOnlyViolation(ValueError):
    """Raised when a user-supplied Cypher statement attempts mutation or unsafe unbounded access."""


def sha256_file(path: Path) -> str:
    """Compute hex SHA-256 of a file."""
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sanitize_fulltext_query(text: str) -> str:
    """Strip Lucene syntax metacharacters so user task strings never fail Relate FULLTEXT parsing."""
    tokens = re.findall(r"[A-Za-z0-9_]+", text or "")
    if not tokens:
        return "step"
    return " ".join(tokens[:24])


def resolve_query_path(query_name: str) -> Path:
    """Resolve short name ('q01') or full stem ('q01_task_subgraph') to a .cypher path."""
    key = query_name.strip().removesuffix(".cypher")
    filename = QUERY_ALIASES.get(key)
    if filename is None:
        candidate = QUERIES_DIR / f"{key}.cypher"
        if candidate.exists():
            return candidate
        raise FileNotFoundError(f"Unknown query '{query_name}'. Expected one of {sorted(QUERY_ALIASES.keys())}")
    return QUERIES_DIR / filename


def load_query(query_name: str) -> tuple[str, Path]:
    """Load Cypher text and path for a named query."""
    path = resolve_query_path(query_name)
    return path.read_text(encoding="utf-8").strip(), path


def _strip_cypher_strings_and_comments(cypher: str) -> str:
    """Remove string literals and comments before keyword regex inspection."""
    no_line_comments = re.sub(r"//[^\n]*", " ", cypher)
    no_block_comments = re.sub(r"/\*.*?\*/", " ", no_line_comments, flags=re.DOTALL)
    no_single = re.sub(r"'([^'\\]|\\.)*'", " '' ", no_block_comments)
    no_double = re.sub(r'"([^"\\]|\\.)*"', ' "" ', no_single)
    return no_double


def _extract_plan_operators(plan: Any) -> list[str]:
    """Recursively collect operator names from a Relate EXPLAIN/PROFILE plan dict."""
    ops: list[str] = []
    if isinstance(plan, dict):
        if "operator" in plan and isinstance(plan["operator"], str):
            ops.append(plan["operator"])
        if "root" in plan:
            ops.extend(_extract_plan_operators(plan["root"]))
        for child in plan.get("children", []) or []:
            ops.extend(_extract_plan_operators(child))
    elif isinstance(plan, list):
        for item in plan:
            ops.extend(_extract_plan_operators(item))
    return ops


def to_jsonable(value: Any) -> Any:
    """Convert Relate Records, Nodes, Relationships, Paths, and vectors to JSON-safe Python values."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, dict):
        return {str(k): to_jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [to_jsonable(v) for v in value]
    # Relate Record / Node / Relationship / Path
    if hasattr(value, "labels") and hasattr(value, "properties"):
        return {
            "id": getattr(value, "id", None),
            "labels": list(value.labels),
            "properties": to_jsonable(dict(value.properties)),
        }
    if hasattr(value, "type") and hasattr(value, "properties"):
        return {
            "id": getattr(value, "id", None),
            "type": value.type,
            "start_node": getattr(value, "start_node", None),
            "end_node": getattr(value, "end_node", None),
            "properties": to_jsonable(dict(value.properties)),
        }
    if hasattr(value, "nodes") and hasattr(value, "relationships"):
        return {
            "nodes": to_jsonable(list(value.nodes)),
            "relationships": to_jsonable(list(value.relationships)),
        }
    if hasattr(value, "items"):
        return {str(k): to_jsonable(v) for k, v in value.items()}
    if hasattr(value, "to_dict"):
        return to_jsonable(value.to_dict())
    if hasattr(value, "tolist"):
        return to_jsonable(value.tolist())
    return str(value)


def _records_to_dicts(cursor: relate.Cursor) -> tuple[list[str], list[dict[str, Any]]]:
    cols = list(cursor.keys())
    rows = [{k: to_jsonable(v) for k, v in dict(rec).items()} for rec in cursor.fetchall()]
    return cols, rows


def validate_readonly_cypher(conn: relate.Connection, cypher: str, params: dict[str, Any] | None = None) -> list[str]:
    """Enforce multi-layer read-only guard: regex + classify() + EXPLAIN plan operators."""
    stripped = cypher.strip()
    if not stripped:
        raise ReadOnlyViolation("Cypher query cannot be empty.")

    unquoted = _strip_cypher_strings_and_comments(stripped)
    kw_match = WRITE_KEYWORD_RE.search(unquoted)
    if kw_match:
        raise ReadOnlyViolation(f"Write keyword '{kw_match.group(1).upper()}' is forbidden in read-only mode.")

    summary = conn.classify(stripped)
    if summary.query_type != "r":
        raise ReadOnlyViolation(
            f"Query classified as '{summary.query_type}'; only read-only ('r') queries are permitted."
        )

    explain_cur = conn.execute(f"EXPLAIN {stripped}", params or {})
    explain_summary = explain_cur.consume()
    operators = _extract_plan_operators(explain_summary.plan)
    for op in operators:
        if op in WRITE_OPERATORS or WRITE_OPERATOR_RE.fullmatch(op):
            raise ReadOnlyViolation(f"Write operator '{op}' rejected by EXPLAIN plan inspection.")

    # Safe-mode parity checks: reject unbounded variable-length paths and unbounded MATCH reads
    for bracket in re.findall(r"\[([^\]]*)\]", unquoted):
        if "*" in bracket and not re.search(r"\*\s*(?:\d+\s*\.\.\s*\d+|\d+)(?!\s*\.\.)", bracket):
            raise ReadOnlyViolation(
                f"Unbounded variable-length relationship '[{bracket}]' rejected by safe-mode guard; use bounded hops like *0..5."
            )

    if re.search(r"\bMATCH\b", unquoted, re.IGNORECASE) and not re.search(r"\bCALL\s+db\.", unquoted, re.IGNORECASE):
        root = (explain_summary.plan or {}).get("root") or {} if isinstance(explain_summary.plan, dict) else {}
        root_op = str(root.get("operator") or "")
        root_details = str(root.get("details") or "")
        has_agg_root = "Aggregation" in root_op
        has_limit_in_root = "limit" in root_details.lower()
        has_limit_kw = bool(re.search(r"\bLIMIT\b", unquoted, re.IGNORECASE))
        if not (has_agg_root or has_limit_in_root or has_limit_kw):
            raise ReadOnlyViolation(
                "Unbounded MATCH read rejected by safe-mode guard; add LIMIT <n> or an aggregating RETURN."
            )
    return operators


def _connect_readonly(db_path: Path) -> relate.Connection:
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found at {db_path}")
    return relate.connect(str(db_path), read_only=True)


def topological_order_steps(rows: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Topologically sort retrieved steps over prereqs DAG (`from -> to` means `to` precedes `from`)."""
    step_map: dict[str, dict[str, Any]] = {}
    for row in rows:
        sid = row["step_id"]
        if sid not in step_map:
            step_map[sid] = row

    graph = nx.DiGraph()
    for sid in step_map:
        graph.add_node(sid)

    edges_seen: set[tuple[str, str, str]] = set()
    edges: list[dict[str, Any]] = []
    for sid, row in step_map.items():
        for pr in row.get("prereqs") or []:
            from_id = pr.get("from")
            to_id = pr.get("to")
            if from_id in step_map and to_id in step_map and from_id != to_id:
                # `from_id` DEPENDS_ON `to_id`, so `to_id` executes before `from_id`.
                graph.add_edge(to_id, from_id)
                ekey = (from_id, to_id, str(pr.get("kind") or ""))
                if ekey not in edges_seen:
                    edges_seen.add(ekey)
                    edges.append(pr)

    def sort_key(sid: str) -> tuple[str, int, str]:
        row = step_map[sid]
        return (str(row.get("skill_id") or ""), int(row.get("step_order") or 0), sid)

    ordered_ids = list(nx.lexicographical_topological_sort(graph, key=sort_key))
    ordered_steps = [step_map[sid] for sid in ordered_ids]
    return ordered_steps, edges


def stats(db_path: Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    """Return node, relationship, schema, token, and SHA-256 stats for the store."""
    t0 = time.perf_counter()
    cypher_nodes = "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS count ORDER BY label ASC LIMIT 50"
    cypher_rels = "MATCH ()-[r]->() RETURN type(r) AS rel_type, count(r) AS count ORDER BY rel_type ASC LIMIT 50"
    cypher_tokens = "MATCH (s:Skill) RETURN sum(s.total_tokens) AS total_flat_tokens, count(s) AS skill_count LIMIT 50"
    conn = _connect_readonly(db_path)
    try:
        node_cur = conn.execute(cypher_nodes)
        _, node_rows = _records_to_dicts(node_cur)
        rel_cur = conn.execute(cypher_rels)
        _, rel_rows = _records_to_dicts(rel_cur)
        tok_cur = conn.execute(cypher_tokens)
        _, tok_rows = _records_to_dicts(tok_cur)
        schema_cur = conn.execute("CALL db.schema.visualization()")
        _, schema_rows = _records_to_dicts(schema_cur)
    finally:
        conn.close()

    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)
    nodes_by_label = {r["label"]: r["count"] for r in node_rows if r.get("label")}
    rels_by_type = {r["rel_type"]: r["count"] for r in rel_rows if r.get("rel_type")}
    total_nodes = sum(nodes_by_label.values())
    total_rels = sum(rels_by_type.values())
    total_flat_tokens = int((tok_rows[0] if tok_rows else {}).get("total_flat_tokens") or 0)

    return {
        "database": str(db_path),
        "sha256": sha256_file(db_path),
        "nodes": nodes_by_label,
        "relationships": rels_by_type,
        "total_nodes": total_nodes,
        "total_relationships": total_rels,
        "total_flat_tokens": total_flat_tokens,
        "schema_visualization_rows": len(schema_rows),
        "cypher": f"{cypher_nodes}; {cypher_rels}",
        "params": {},
        "row_count": len(node_rows) + len(rel_rows),
        "elapsed_ms": elapsed_ms,
    }


def recall(
    db_path: Path = DEFAULT_DB_PATH,
    task: str = "",
    k: int = 8,
    top_seeds: int = 4,
    q_vec: list[float] | None = None,
) -> dict[str, Any]:
    """Run q01 Hybrid RRF + bounded prerequisite closure + topological sort + token budget calculation."""
    if not task.strip():
        raise ValueError("Task description cannot be empty.")

    cypher, query_path = load_query("q01_task_subgraph")
    vec = q_vec if q_vec is not None else embed_query(task)
    q_text = sanitize_fulltext_query(task)
    params = {
        "q_vec": vec,
        "q_text": q_text,
        "k": int(k),
        "top_seeds": int(top_seeds),
    }

    t0 = time.perf_counter()
    conn = _connect_readonly(db_path)
    try:
        cur = conn.execute(cypher, params)
        _, rows = _records_to_dicts(cur)
        summary = cur.consume()
        tok_cur = conn.execute("MATCH (s:Skill) RETURN sum(s.total_tokens) AS total_flat_tokens LIMIT 1")
        _, tok_rows = _records_to_dicts(tok_cur)
    finally:
        conn.close()
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

    ordered_steps, edges = topological_order_steps(rows)
    subgraph_tokens = sum(int(st.get("token_cost") or 0) for st in ordered_steps)
    touched_skills: dict[str, int] = {}
    for st in ordered_steps:
        sk_id = st.get("skill_id")
        if sk_id and sk_id not in touched_skills:
            touched_skills[sk_id] = int(st.get("skill_total_tokens") or 0)
    flat_touched_skills_tokens = sum(touched_skills.values())
    flat_corpus_tokens = int((tok_rows[0] if tok_rows else {}).get("total_flat_tokens") or 0)

    savings_vs_touched_pct = (
        round((1.0 - (subgraph_tokens / flat_touched_skills_tokens)) * 100.0, 2)
        if flat_touched_skills_tokens > 0
        else 0.0
    )
    savings_vs_corpus_pct = (
        round((1.0 - (subgraph_tokens / flat_corpus_tokens)) * 100.0, 2)
        if flat_corpus_tokens > 0
        else 0.0
    )

    # Omit huge 384-d float array in CLI display params summary while keeping exact bound param shapes
    display_params = {
        "q_vec": f"<float[384] norm_0={round(vec[0], 5)}>",
        "q_text": q_text,
        "k": int(k),
        "top_seeds": int(top_seeds),
    }

    return {
        "task": task,
        "query_path": str(query_path),
        "cypher": cypher,
        "params": display_params,
        "row_count": len(rows),
        "elapsed_ms": elapsed_ms,
        "db_execute_ms": getattr(summary, "execute_ms", None),
        "steps": ordered_steps,
        "step_ids": [st["step_id"] for st in ordered_steps],
        "prereq_edges": edges,
        "touched_skills": touched_skills,
        "token_budget": {
            "subgraph_tokens": subgraph_tokens,
            "flat_touched_skills_tokens": flat_touched_skills_tokens,
            "flat_corpus_tokens": flat_corpus_tokens,
            "savings_vs_touched_pct": savings_vs_touched_pct,
            "savings_vs_corpus_pct": savings_vs_corpus_pct,
        },
    }


def audit(db_path: Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    """Run q02 (flag drift), q03 (contradictions), and q04 (coverage gaps + conflicts)."""
    q02_cypher, q02_path = load_query("q02_flag_drift")
    q03_cypher, q03_path = load_query("q03_contradiction_audit")
    q04_cypher, q04_path = load_query("q04_coverage_gaps")

    t0 = time.perf_counter()
    conn = _connect_readonly(db_path)
    try:
        t_q02 = time.perf_counter()
        c2 = conn.execute(q02_cypher)
        _, r2 = _records_to_dicts(c2)
        q02_ms = round((time.perf_counter() - t_q02) * 1000, 3)

        t_q03 = time.perf_counter()
        c3 = conn.execute(q03_cypher)
        _, r3 = _records_to_dicts(c3)
        q03_ms = round((time.perf_counter() - t_q03) * 1000, 3)

        t_q04 = time.perf_counter()
        c4 = conn.execute(q04_cypher)
        _, r4 = _records_to_dicts(c4)
        q04_ms = round((time.perf_counter() - t_q04) * 1000, 3)
    finally:
        conn.close()
    total_ms = round((time.perf_counter() - t0) * 1000, 3)

    flag_drift = [r for r in r2 if r.get("drift_type") == "FLAG_DRIFT"]
    undocumented_required = [r for r in r2 if r.get("drift_type") == "UNDOCUMENTED_REQUIRED_FLAG"]
    coverage_gaps = [r for r in r4 if r.get("audit_kind") == "COVERAGE_GAP"]
    conflicts = [r for r in r4 if r.get("audit_kind") == "CONFLICT_PAIR"]

    return {
        "flag_drift": flag_drift,
        "undocumented_required_flags": undocumented_required,
        "contradictions": r3,
        "coverage_gaps": coverage_gaps,
        "conflicts": conflicts,
        "summary": {
            "flag_drift_count": len(flag_drift),
            "undocumented_required_count": len(undocumented_required),
            "contradiction_count": len(r3),
            "coverage_gap_count": len(coverage_gaps),
            "conflict_pair_count": len(conflicts),
        },
        "queries": {
            "q02_flag_drift": {"path": str(q02_path), "cypher": q02_cypher, "row_count": len(r2), "elapsed_ms": q02_ms},
            "q03_contradiction_audit": {
                "path": str(q03_path),
                "cypher": q03_cypher,
                "row_count": len(r3),
                "elapsed_ms": q03_ms,
            },
            "q04_coverage_gaps": {"path": str(q04_path), "cypher": q04_cypher, "row_count": len(r4), "elapsed_ms": q04_ms},
        },
        "params": {},
        "row_count": len(r2) + len(r3) + len(r4),
        "elapsed_ms": total_ms,
    }


def whatif(db_path: Path = DEFAULT_DB_PATH, flag_id: str = "") -> dict[str, Any]:
    """Simulate flag removal inside an explicit rolled-back transaction on a scratch store copy."""
    if not flag_id.strip():
        raise ValueError("flag_id cannot be empty.")
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found at {db_path}")

    q05_cypher, q05_path = load_query("q05_whatif_flag_deprecation")
    sha_before = sha256_file(db_path)

    t0 = time.perf_counter()
    original_status: str | None = None
    post_rollback_status: str | None = None
    rows: list[dict[str, Any]] = []

    with tempfile.TemporaryDirectory() as tmpdir:
        scratch_db = Path(tmpdir) / db_path.name
        shutil.copy2(db_path, scratch_db)
        conn = relate.connect(str(scratch_db), read_only=False)
        try:
            pre_cur = conn.execute("MATCH (f:Flag {id: $flag_id}) RETURN f.live_status AS live_status LIMIT 1", {"flag_id": flag_id})
            _, pre_rows = _records_to_dicts(pre_cur)
            if not pre_rows:
                raise LookupError(f"Flag '{flag_id}' not found in database.")
            original_status = pre_rows[0].get("live_status")

            conn.autocommit = False
            conn.execute(
                "MATCH (f:Flag {id: $flag_id}) SET f.live_status = 'removed'",
                {"flag_id": flag_id},
            )
            cur = conn.execute(q05_cypher, {"flag_id": flag_id})
            _, rows = _records_to_dicts(cur)
        finally:
            try:
                conn.rollback()
            finally:
                post_cur = conn.execute(
                    "MATCH (f:Flag {id: $flag_id}) RETURN f.live_status AS live_status LIMIT 1",
                    {"flag_id": flag_id},
                )
                _, post_rows = _records_to_dicts(post_cur)
                if post_rows:
                    post_rollback_status = post_rows[0].get("live_status")
                conn.close()

    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)
    sha_after = sha256_file(db_path)
    if sha_before != sha_after:
        raise RuntimeError(f"Source database SHA-256 changed during whatif! {sha_before} != {sha_after}")

    direct = [r for r in rows if r.get("impact_tier") == "DIRECT_PATCH_REQUIRED"]
    transitive = [r for r in rows if r.get("impact_tier") == "TRANSITIVE_REVIEW"]

    return {
        "flag_id": flag_id,
        "original_live_status": original_status,
        "simulated_live_status": "removed",
        "post_rollback_live_status": post_rollback_status,
        "rollback_verified": original_status == post_rollback_status,
        "sha256_before": sha_before,
        "sha256_after": sha_after,
        "sha256_unchanged": sha_before == sha_after,
        "direct_count": len(direct),
        "transitive_count": len(transitive),
        "impacts": rows,
        "query_path": str(q05_path),
        "cypher": q05_cypher,
        "params": {"flag_id": flag_id},
        "row_count": len(rows),
        "elapsed_ms": elapsed_ms,
    }


def bitemporal(
    db_path: Path = DEFAULT_DB_PATH,
    scope: str = "all",
    as_of: str = "2026-11-20T00:00:00Z",
) -> dict[str, Any]:
    """Run q06 bi-temporal audit comparing actually_valid_on vs agent_believed_on."""
    cypher, query_path = load_query("q06_bitemporal_audit")
    params = {"scope": scope, "as_of": as_of}
    t0 = time.perf_counter()
    conn = _connect_readonly(db_path)
    try:
        cur = conn.execute(cypher, params)
        _, rows = _records_to_dicts(cur)
    finally:
        conn.close()
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

    gap_rows = [r for r in rows if r.get("belief_gap")]
    return {
        "scope": scope,
        "as_of": as_of,
        "claims": rows,
        "belief_gap_count": len(gap_rows),
        "query_path": str(query_path),
        "cypher": cypher,
        "params": params,
        "row_count": len(rows),
        "elapsed_ms": elapsed_ms,
    }


def _default_params_for_query(conn: relate.Connection, query_stem: str, task: str | None, flag_id: str | None, scope: str, as_of: str) -> dict[str, Any]:
    if query_stem.startswith("q01"):
        t = task or "Run relate query safely with envelope output"
        return {
            "q_vec": embed_query(t),
            "q_text": sanitize_fulltext_query(t),
            "k": 8,
            "top_seeds": 4,
        }
    if query_stem.startswith("q05"):
        fid = flag_id
        if not fid:
            cur = conn.execute("MATCH (st:Step)-[:REQUIRES_FLAG]->(f:Flag) RETURN f.id AS fid LIMIT 1")
            _, rows = _records_to_dicts(cur)
            fid = rows[0]["fid"] if rows else "relate_query_mode"
        return {"flag_id": fid}
    if query_stem.startswith("q06"):
        return {"scope": scope, "as_of": as_of}
    return {}


def explain_or_profile(
    db_path: Path = DEFAULT_DB_PATH,
    query_name: str = "q01",
    mode: Literal["explain", "profile"] = "explain",
    params: dict[str, Any] | None = None,
    task: str | None = None,
    flag_id: str | None = None,
    scope: str = "all",
    as_of: str = "2026-11-20T00:00:00Z",
) -> dict[str, Any]:
    """Run EXPLAIN or PROFILE for any named query (q01..q06) in read-only mode."""
    cypher, query_path = load_query(query_name)
    prefix = "EXPLAIN" if mode == "explain" else "PROFILE"

    t0 = time.perf_counter()
    conn = _connect_readonly(db_path)
    try:
        bound_params = (
            dict(params)
            if params is not None
            else _default_params_for_query(conn, query_path.stem, task, flag_id, scope, as_of)
        )
        cur = conn.execute(f"{prefix} {cypher}", bound_params)
        rows: list[dict[str, Any]] = []
        if mode == "profile":
            _, rows = _records_to_dicts(cur)
        summary = cur.consume()
    finally:
        conn.close()
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

    display_params = dict(bound_params)
    if isinstance(display_params.get("q_vec"), list):
        vec = display_params["q_vec"]
        display_params["q_vec"] = f"<float[{len(vec)}] norm_0={round(float(vec[0]), 5)}>" if vec else "<float[0]>"

    return {
        "mode": mode,
        "query_name": query_path.stem,
        "query_path": str(query_path),
        "cypher": cypher,
        "params": display_params,
        "query_type": summary.query_type,
        "plan": to_jsonable(summary.plan),
        "operators": _extract_plan_operators(summary.plan),
        "parse_ms": summary.parse_ms,
        "plan_ms": summary.plan_ms,
        "execute_ms": summary.execute_ms,
        "elapsed_ms": elapsed_ms,
        "row_count": len(rows),
        "rows": rows if mode == "profile" else [],
    }


def run_readonly_cypher(
    db_path: Path = DEFAULT_DB_PATH,
    cypher: str = "",
    params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Execute an arbitrary user-provided Cypher query through the 4-layer read-only guard."""
    bound_params = params or {}
    t0 = time.perf_counter()
    conn = _connect_readonly(db_path)
    try:
        operators = validate_readonly_cypher(conn, cypher, bound_params)
        cur = conn.execute(cypher, bound_params)
        cols, rows = _records_to_dicts(cur)
        summary = cur.consume()
    finally:
        conn.close()
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

    return {
        "cypher": cypher,
        "params": bound_params,
        "columns": cols,
        "rows": rows,
        "row_count": len(rows),
        "operators": operators,
        "query_type": summary.query_type,
        "elapsed_ms": elapsed_ms,
    }
