"""Read-only query, recall, audit, what-if, bi-temporal, and explain/profile engine for SkillLedger."""

from __future__ import annotations

import difflib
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

from skillledger import DEFAULT_DB_PATH, QUERIES_DIR, REPO_ROOT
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
    "q07": "q07_preflight_guard.cypher",
    "q07_preflight_guard": "q07_preflight_guard.cypher",
    "q08": "q08_witness_provenance.cypher",
    "q08_witness_provenance": "q08_witness_provenance.cypher",
}

WRITE_KEYWORD_RE = re.compile(
    r"\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD\s+CSV|FOREACH)\b",
    re.IGNORECASE,
)

FORBIDDEN_PROC_RE = re.compile(
    r"\bCALL\s+(?:`?apoc`?|`?gds`?|`?db`?\s*\.\s*`?index`?)\s*\.",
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
        base = QUERIES_DIR.resolve()
        candidate = (base / f"{key}.cypher").resolve()
        if not candidate.is_relative_to(base) or candidate.parent != base:
            raise FileNotFoundError(f"Unknown query '{query_name}'.")
        if candidate.exists():
            return candidate
        raise FileNotFoundError(f"Unknown query '{query_name}'. Expected one of {sorted(QUERY_ALIASES.keys())}")
    return QUERIES_DIR / filename


def load_query(query_name: str) -> tuple[str, Path]:
    """Load Cypher text and path for a named query."""
    path = resolve_query_path(query_name)
    return path.read_text(encoding="utf-8").strip(), path


def _strip_cypher_strings_and_comments(cypher: str) -> str:
    """Single left-to-right pass replacing comments, strings, and backticked identifiers safely."""
    out: list[str] = []
    i = 0
    n = len(cypher)
    while i < n:
        ch = cypher[i]
        nxt = cypher[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            i += 2
            while i < n and cypher[i] != "\n":
                i += 1
            out.append(" ")
            continue
        if ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (cypher[i] == "*" and cypher[i + 1] == "/"):
                i += 1
            i += 2 if i + 1 < n else 1
            out.append(" ")
            continue
        if ch in ("'", '"'):
            quote = ch
            i += 1
            while i < n:
                c = cypher[i]
                if c == "\\" and i + 1 < n:
                    i += 2
                    continue
                if c == quote:
                    i += 1
                    break
                i += 1
            out.append(f" {quote}{quote} ")
            continue
        if ch == "`":
            i += 1
            ident_chars: list[str] = []
            while i < n:
                if cypher[i] == "`":
                    if i + 1 < n and cypher[i + 1] == "`":
                        ident_chars.append("`")
                        i += 2
                        continue
                    i += 1
                    break
                ident_chars.append(cypher[i])
                i += 1
            ident = "".join(ident_chars).strip()
            out.append(f" {ident} " if ident else " `` ")
            continue
        out.append(ch)
        i += 1
    return "".join(out)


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


def _records_to_dicts(cursor: relate.Cursor, max_rows: int | None = None) -> tuple[list[str], list[dict[str, Any]]]:
    cols = list(cursor.keys())
    raw_rows = cursor.fetchmany(max_rows) if (max_rows is not None and max_rows > 0) else cursor.fetchall()
    rows = [{k: to_jsonable(v) for k, v in dict(rec).items()} for rec in raw_rows]
    return cols, rows


def _strip_leading_comments(cypher: str) -> str:
    """Strip leading whitespace and Cypher comments before inspecting prefixes."""
    s = cypher.lstrip()
    while s:
        if s.startswith("//"):
            nl = s.find("\n")
            s = s[nl + 1 :].lstrip() if nl != -1 else ""
        elif s.startswith("/*"):
            end = s.find("*/", 2)
            if end == -1:
                return ""
            s = s[end + 2 :].lstrip()
        else:
            break
    return s


_OUTER_WRAPPER_OPS = frozenset({"Root", "ProduceResults", "Projection", "Sort", "Distinct", "Skip"})


def _plan_has_outer_bound(plan: Any) -> bool:
    """Walk linear single-child wrapper chains to verify an outer Limit, Top, or Aggregation bound."""
    cur = plan.get("root") if isinstance(plan, dict) and "root" in plan else plan
    seen: set[int] = set()
    while isinstance(cur, dict) and id(cur) not in seen:
        seen.add(id(cur))
        op = str(cur.get("operator") or "")
        details = str(cur.get("details") or "").lower()
        if "Aggregation" in op or "Limit" in op or "Top" in op or "limit" in details:
            return True
        if op not in _OUTER_WRAPPER_OPS:
            return False
        children = cur.get("children") or []
        if len(children) != 1 or not isinstance(children[0], dict):
            return False
        cur = children[0]
    return False


def _strip_explain_profile_prefixes(cypher: str) -> tuple[str, bool]:
    """Strip repeated EXPLAIN/PROFILE prefixes and interleaved comments."""
    had_prefix = False
    s = _strip_leading_comments(cypher)
    while s:
        m = re.match(r"^(?:EXPLAIN|PROFILE)\b", s, re.IGNORECASE)
        if not m:
            break
        had_prefix = True
        s = _strip_leading_comments(s[m.end() :])
    return s, had_prefix


def validate_readonly_cypher(conn: relate.Connection, cypher: str, params: dict[str, Any] | None = None) -> list[str]:
    """Enforce multi-layer read-only guard: lexer + classify() + EXPLAIN plan operators."""
    stripped, _ = _strip_explain_profile_prefixes(cypher)
    if not stripped:
        raise ReadOnlyViolation("Cypher query cannot be empty.")

    unquoted = _strip_cypher_strings_and_comments(stripped)
    if ";" in unquoted.rstrip("; "):
        raise ReadOnlyViolation("Multiple Cypher statements separated by ';' are forbidden in read-only mode.")
    stripped = stripped.rstrip("; ").strip()
    unquoted = _strip_cypher_strings_and_comments(stripped)

    if re.search(r"\bCYPHER\s+5\b", unquoted, re.IGNORECASE):
        raise ReadOnlyViolation("CYPHER 5 is forbidden; SkillLedger requires Cypher 25.")
    if FORBIDDEN_PROC_RE.search(unquoted):
        raise ReadOnlyViolation("Legacy apoc.*, gds.*, and db.index.* procedures are forbidden in Cypher 25 mode.")

    kw_match = WRITE_KEYWORD_RE.search(unquoted)
    if kw_match:
        raise ReadOnlyViolation(f"Write keyword '{kw_match.group(1).upper()}' is forbidden in read-only mode.")

    summary = conn.classify(stripped)
    query_type = getattr(summary, "query_type", None) if summary is not None else None
    if query_type != "r":
        raise ReadOnlyViolation(
            f"Query classified as '{query_type}'; only read-only ('r') queries are permitted."
        )

    explain_cur = conn.execute(f"EXPLAIN {stripped}", params or {})
    explain_summary = explain_cur.consume()
    operators = _extract_plan_operators(explain_summary.plan)
    for op in operators:
        if op in WRITE_OPERATORS or WRITE_OPERATOR_RE.search(op):
            raise ReadOnlyViolation(f"Write operator '{op}' rejected by EXPLAIN plan inspection.")

    # Safe-mode parity checks: reject unbounded or excessive variable-length relationship patterns and unbounded MATCH reads
    for bracket in re.findall(r"(?:<\s*-\s*|-\s*)\[([^\]]*)\](?=\s*-|\s*>)", unquoted):
        if "*" in bracket:
            hop_m = re.search(r"\*\s*(?:(\d+)\s*\.\.\s*(\d+)|(\d+))(?!\s*\.\.)", bracket)
            if not hop_m:
                raise ReadOnlyViolation(
                    f"Unbounded variable-length relationship '[{bracket}]' rejected by safe-mode guard; use bounded hops like *0..5."
                )
            max_hop = int(hop_m.group(2) or hop_m.group(3) or 0)
            if max_hop > 10:
                raise ReadOnlyViolation(
                    f"Variable-length relationship bound '*{max_hop}' exceeds safe-mode maximum (10)."
                )

    has_match_or_unwind = bool(re.search(r"\b(?:MATCH|UNWIND)\b", unquoted, re.IGNORECASE))
    is_pure_schema_call = bool(re.match(r"^\s*CALL\s+`?db`?\.", unquoted, re.IGNORECASE)) and not has_match_or_unwind
    if has_match_or_unwind and not is_pure_schema_call:
        if not _plan_has_outer_bound(explain_summary.plan):
            raise ReadOnlyViolation(
                "Unbounded MATCH/UNWIND read rejected by safe-mode guard; add outer LIMIT <n> or an aggregating RETURN."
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

    try:
        ordered_ids = list(nx.lexicographical_topological_sort(graph, key=sort_key))
    except nx.NetworkXUnfeasible:
        ordered_ids = sorted(step_map.keys(), key=sort_key)
    ordered_steps = [step_map[sid] for sid in ordered_ids]
    return ordered_steps, edges


def stats(db_path: Path = DEFAULT_DB_PATH, conn: relate.Connection | None = None) -> dict[str, Any]:
    """Return node, relationship, schema, token, and SHA-256 stats for the store."""
    t0 = time.perf_counter()
    cypher_nodes = "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS count ORDER BY label ASC LIMIT 50"
    cypher_rels = "MATCH ()-[r]->() RETURN type(r) AS rel_type, count(r) AS count ORDER BY rel_type ASC LIMIT 50"
    cypher_tokens = "MATCH (s:Skill) RETURN sum(s.total_tokens) AS total_flat_tokens, count(s) AS skill_count LIMIT 50"
    owns_conn = conn is None
    active_conn = _connect_readonly(db_path) if owns_conn else conn
    try:
        node_cur = active_conn.execute(cypher_nodes)
        _, node_rows = _records_to_dicts(node_cur)
        rel_cur = active_conn.execute(cypher_rels)
        _, rel_rows = _records_to_dicts(rel_cur)
        tok_cur = active_conn.execute(cypher_tokens)
        _, tok_rows = _records_to_dicts(tok_cur)
        schema_cur = active_conn.execute("CALL db.schema.visualization()")
        _, schema_rows = _records_to_dicts(schema_cur)
    finally:
        if owns_conn:
            active_conn.close()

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


FULLTEXT_RECALL_CYPHER = """
MATCH (st:Step)
SEARCH st IN (FULLTEXT INDEX step_fulltext FOR $q_text LIMIT $k) SCORE AS f_score
WHERE coalesce(st.deprecated, false) = false
WITH st, f_score
ORDER BY f_score DESC, st.id ASC
LIMIT $top_seeds
WITH collect({node: st, score: f_score}) AS f_nodes
UNWIND range(0, size(f_nodes) - 1) AS idx
WITH f_nodes[idx].node AS seed, f_nodes[idx].score AS f_score, idx + 1 AS f_rank
MATCH (seed)-[:DEPENDS_ON*0..5]->(req:Step)
WHERE coalesce(req.deprecated, false) = false
WITH req,
     max(f_score) AS seed_score,
     collect(DISTINCT seed.id) AS matched_by_seeds,
     max(CASE WHEN seed.id = req.id THEN f_score ELSE null END) AS ft_score,
     min(CASE WHEN seed.id = req.id THEN f_rank ELSE null END) AS ft_rank
MATCH (sk:Skill {id: req.skill_id})
OPTIONAL MATCH (req)-[d:DEPENDS_ON]->(dep:Step)
WHERE coalesce(dep.deprecated, false) = false
OPTIONAL MATCH (req)-[ut:USES_TOOL]->(t:Tool)
OPTIONAL MATCH (req)-[rf:REQUIRES_FLAG]->(f:Flag)
OPTIONAL MATCH (req)-[:EXEMPLIFIED_BY]->(ex:Example)
RETURN
  req.id AS step_id,
  req.skill_id AS skill_id,
  sk.name AS skill_name,
  sk.total_tokens AS skill_total_tokens,
  req.title AS title,
  req.kind AS kind,
  req.order AS step_order,
  req.instruction AS instruction,
  req.done_criteria AS done_criteria,
  req.expect_status AS expect_status,
  req.token_cost AS token_cost,
  seed_score,
  null AS vec_score,
  null AS vec_rank,
  ft_score,
  ft_rank,
  matched_by_seeds,
  [x IN collect(DISTINCT CASE WHEN dep IS NOT NULL THEN {from: req.id, to: dep.id, kind: d.kind, reason: d.reason} END) WHERE x IS NOT NULL] AS prereqs,
  [x IN collect(DISTINCT CASE WHEN t IS NOT NULL THEN {id: t.id, binary: t.binary, subcommand: t.subcommand, live_status: t.live_status, role: ut.role} END) WHERE x IS NOT NULL] AS tools,
  [x IN collect(DISTINCT CASE WHEN f IS NOT NULL THEN {id: f.id, name: coalesce(f.flag_name, f.name), short_name: f.short_name, live_status: f.live_status, replacement_flag: f.replacement_flag, documented_syntax: rf.documented_syntax, line_no: rf.line_no} END) WHERE x IS NOT NULL] AS flags,
  [x IN collect(DISTINCT CASE WHEN ex IS NOT NULL THEN {id: ex.id, title: ex.title, command: ex.command, expected_output: ex.expected_output, exit_code: ex.exit_code} END) WHERE x IS NOT NULL] AS examples
ORDER BY seed_score DESC, req.skill_id ASC, req.order ASC
LIMIT 60
""".strip()


def _compute_grounding_summary(
    conn: relate.Connection,
    *,
    step_ids: list[str] | None = None,
) -> dict[str, Any]:
    """Summarize TraceRun execution grounding and Judgment Ledger weights (weight < 0.7 = low confidence)."""
    if step_ids is not None:
        if not step_ids:
            return {
                "trace_count": 0,
                "grounded_steps": 0,
                "ungrounded_steps": 0,
                "pass_count": 0,
                "fail_count": 0,
                "low_confidence_count": 0,
                "low_confidence_step_ids": [],
                "avg_weight": 0.0,
                "min_weight": 0.0,
                "confidence_tier": "low",
            }
        total_steps = len(set(step_ids))
        tr_cur = conn.execute(
            """
            MATCH (st:Step)-[gr:GROUNDED_IN]->(tr:TraceRun)
            WHERE st.id IN $step_ids
            RETURN st.id AS step_id,
                   tr.observed_status AS observed_status,
                   coalesce(gr.weight, 1.0) AS weight
            LIMIT 1000
            """,
            {"step_ids": list(step_ids)},
        )
        _, tr_rows = _records_to_dicts(tr_cur)
    else:
        cnt_cur = conn.execute(
            "MATCH (st:Step) WHERE coalesce(st.deprecated, false) = false RETURN count(st) AS total_steps LIMIT 1"
        )
        _, cnt_rows = _records_to_dicts(cnt_cur)
        total_steps = int((cnt_rows[0] if cnt_rows else {}).get("total_steps") or 0)
        tr_cur = conn.execute(
            """
            MATCH (st:Step)-[gr:GROUNDED_IN]->(tr:TraceRun)
            WHERE coalesce(st.deprecated, false) = false
            RETURN st.id AS step_id,
                   tr.observed_status AS observed_status,
                   coalesce(gr.weight, 1.0) AS weight
            LIMIT 2000
            """
        )
        _, tr_rows = _records_to_dicts(tr_cur)

    grounded_ids = {str(r["step_id"]) for r in tr_rows if r.get("step_id")}
    weights = [float(r.get("weight") if r.get("weight") is not None else 1.0) for r in tr_rows]
    pass_count = sum(1 for r in tr_rows if r.get("observed_status") == "PASS")
    fail_count = sum(1 for r in tr_rows if r.get("observed_status") == "FAIL")
    low_conf_rows = [
        r for r in tr_rows if float(r.get("weight") if r.get("weight") is not None else 1.0) < 0.7
    ]
    low_conf_steps = sorted({str(r["step_id"]) for r in low_conf_rows if r.get("step_id")})
    avg_weight = round(sum(weights) / len(weights), 3) if weights else 0.0
    min_weight = round(min(weights), 3) if weights else 0.0
    ungrounded_steps = max(0, total_steps - len(grounded_ids))

    if tr_rows and fail_count == 0 and len(low_conf_rows) == 0 and ungrounded_steps == 0 and avg_weight >= 0.85:
        tier = "high"
    elif not tr_rows or fail_count > 0 or len(low_conf_rows) > 0 or avg_weight < 0.7:
        tier = "low"
    else:
        tier = "medium"

    return {
        "trace_count": len(tr_rows),
        "grounded_steps": len(grounded_ids),
        "ungrounded_steps": ungrounded_steps,
        "pass_count": pass_count,
        "fail_count": fail_count,
        "low_confidence_count": len(low_conf_rows),
        "low_confidence_step_ids": low_conf_steps,
        "avg_weight": avg_weight,
        "min_weight": min_weight,
        "confidence_tier": tier,
    }


def recall(
    db_path: Path = DEFAULT_DB_PATH,
    task: str = "",
    k: int = 8,
    top_seeds: int = 4,
    q_vec: list[float] | None = None,
    conn: relate.Connection | None = None,
    mode: Literal["hybrid", "fulltext"] = "hybrid",
) -> dict[str, Any]:
    """Run q01 Hybrid RRF (or fulltext) + bounded prerequisite closure + topological sort + token budget calculation."""
    if not task.strip():
        raise ValueError("Task description cannot be empty.")

    q_text = sanitize_fulltext_query(task)
    if mode == "fulltext":
        cypher = FULLTEXT_RECALL_CYPHER
        query_path_str = "inline:fulltext_recall"
        vec: list[float] | None = None
        params: dict[str, Any] = {
            "q_text": q_text,
            "k": int(k),
            "top_seeds": int(top_seeds),
        }
    else:
        cypher, query_path = load_query("q01_task_subgraph")
        query_path_str = str(query_path)
        vec = q_vec if q_vec is not None else embed_query(task)
        params = {
            "q_vec": vec,
            "q_text": q_text,
            "k": int(k),
            "top_seeds": int(top_seeds),
        }

    t0 = time.perf_counter()
    owns_conn = conn is None
    active_conn = _connect_readonly(db_path) if owns_conn else conn
    try:
        cur = active_conn.execute(cypher, params)
        _, rows = _records_to_dicts(cur)
        summary = cur.consume()
        tok_cur = active_conn.execute("MATCH (s:Skill) RETURN sum(s.total_tokens) AS total_flat_tokens LIMIT 1")
        _, tok_rows = _records_to_dicts(tok_cur)
        ordered_steps, edges = topological_order_steps(rows)
        step_ids = [st["step_id"] for st in ordered_steps]
        grounding_summary = _compute_grounding_summary(active_conn, step_ids=step_ids)
    finally:
        if owns_conn:
            active_conn.close()
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)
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
    display_params: dict[str, Any] = {
        "q_text": q_text,
        "k": int(k),
        "top_seeds": int(top_seeds),
    }
    if vec is not None:
        display_params["q_vec"] = f"<float[384] norm_0={round(vec[0], 5)}>"

    return {
        "task": task,
        "mode": mode,
        "query_path": query_path_str,
        "cypher": cypher,
        "params": display_params,
        "row_count": len(rows),
        "elapsed_ms": elapsed_ms,
        "db_execute_ms": getattr(summary, "execute_ms", None),
        "steps": ordered_steps,
        "step_ids": step_ids,
        "prereq_edges": edges,
        "touched_skills": touched_skills,
        "grounding_summary": grounding_summary,
        "token_budget": {
            "subgraph_tokens": subgraph_tokens,
            "flat_touched_skills_tokens": flat_touched_skills_tokens,
            "flat_corpus_tokens": flat_corpus_tokens,
            "savings_vs_touched_pct": savings_vs_touched_pct,
            "savings_vs_corpus_pct": savings_vs_corpus_pct,
        },
    }


def audit(db_path: Path = DEFAULT_DB_PATH, conn: relate.Connection | None = None) -> dict[str, Any]:
    """Run q02 (flag drift), q03 (contradictions), and q04 (coverage gaps + conflicts)."""
    q02_cypher, q02_path = load_query("q02_flag_drift")
    q03_cypher, q03_path = load_query("q03_contradiction_audit")
    q04_cypher, q04_path = load_query("q04_coverage_gaps")

    t0 = time.perf_counter()
    owns_conn = conn is None
    active_conn = _connect_readonly(db_path) if owns_conn else conn
    try:
        t_q02 = time.perf_counter()
        c2 = active_conn.execute(q02_cypher)
        _, r2 = _records_to_dicts(c2)
        q02_ms = round((time.perf_counter() - t_q02) * 1000, 3)

        t_q03 = time.perf_counter()
        c3 = active_conn.execute(q03_cypher)
        _, r3 = _records_to_dicts(c3)
        q03_ms = round((time.perf_counter() - t_q03) * 1000, 3)

        t_q04 = time.perf_counter()
        c4 = active_conn.execute(q04_cypher)
        _, r4 = _records_to_dicts(c4)
        q04_ms = round((time.perf_counter() - t_q04) * 1000, 3)

        grounding_summary = _compute_grounding_summary(active_conn)
    finally:
        if owns_conn:
            active_conn.close()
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
        "grounding_summary": grounding_summary,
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


def _resolve_source_path(source_file: str | None, search_roots: list[Path]) -> Path | None:
    if not source_file:
        return None
    rel = Path(source_file)
    if rel.is_absolute() and rel.exists():
        return rel
    for root in search_roots:
        candidate = (root / rel).resolve()
        if candidate.exists() and candidate.is_file():
            return candidate
    return None


def _build_whatif_patches(
    rows: list[dict[str, Any]],
    skill_files: dict[str, str],
    search_roots: list[Path],
) -> list[dict[str, Any]]:
    """Build line-exact unified patch previews for DIRECT_PATCH_REQUIRED what-if hits."""
    patches: list[dict[str, Any]] = []
    for row in rows:
        if row.get("impact_tier") != "DIRECT_PATCH_REQUIRED":
            continue
        skill_id = str(row.get("skill_id") or "")
        step_id = str(row.get("step_id") or "")
        source_file = row.get("source_file") or skill_files.get(skill_id)
        line_no_raw = row.get("source_line")
        line_no = int(line_no_raw) if line_no_raw is not None else None
        documented_syntax = row.get("documented_syntax")
        replacement_flag = row.get("replacement_flag")
        flag_id = str(row.get("flag_id") or "")
        flag_name = str(row.get("flag_name") or flag_id)

        doc_str = str(documented_syntax) if documented_syntax else flag_name
        repl_str = str(replacement_flag) if replacement_flag else None

        src_label = str(source_file or f"data/corpus/skills/{skill_id}.md")
        resolved = _resolve_source_path(source_file, search_roots)
        unified_diff = ""
        if resolved is not None and line_no is not None and line_no >= 1:
            file_lines = resolved.read_text(encoding="utf-8").splitlines()
            if line_no <= len(file_lines):
                idx = line_no - 1
                orig_line = file_lines[idx]
                if repl_str and doc_str in orig_line:
                    new_line = orig_line.replace(doc_str, repl_str, 1)
                elif repl_str:
                    new_line = f"{orig_line}  # replace {doc_str} -> {repl_str}"
                elif doc_str in orig_line:
                    new_line = f"# REMOVE ({flag_name}): {orig_line}"
                else:
                    new_line = f"# REMOVE ({flag_name}): {orig_line}"
                start = max(0, idx - 2)
                end = min(len(file_lines), idx + 3)
                before_slice = file_lines[start:end]
                after_slice = list(before_slice)
                after_slice[idx - start] = new_line
                diff_lines = list(
                    difflib.unified_diff(
                        before_slice,
                        after_slice,
                        fromfile=f"a/{src_label}",
                        tofile=f"b/{src_label}",
                        n=2,
                        lineterm="",
                    )
                )
                # Adjust hunk header line numbers to match 1-based file line offsets
                patched_diff: list[str] = []
                for dl in diff_lines:
                    if dl.startswith("@@ "):
                        count = len(before_slice)
                        patched_diff.append(f"@@ -{start + 1},{count} +{start + 1},{count} @@")
                    else:
                        patched_diff.append(dl)
                unified_diff = "\n".join(patched_diff)

        if not unified_diff:
            ln = line_no or 1
            old_text = doc_str
            new_text = repl_str if repl_str else f"# REMOVE {doc_str}"
            unified_diff = "\n".join(
                [
                    f"--- a/{src_label}",
                    f"+++ b/{src_label}",
                    f"@@ -{ln},1 +{ln},1 @@",
                    f"-{old_text}",
                    f"+{new_text}",
                ]
            )

        patches.append(
            {
                "skill_id": skill_id,
                "step_id": step_id,
                "step_title": str(row.get("step_title") or ""),
                "flag_id": flag_id,
                "flag_name": flag_name,
                "source_file": source_file,
                "line_no": line_no,
                "documented_syntax": documented_syntax,
                "replacement_flag": replacement_flag,
                "unified_diff": unified_diff,
            }
        )
    return patches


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
    flag_name: str = flag_id
    tool_id: str | None = None
    replacement_flag: str | None = None
    skill_files: dict[str, str] = {}
    rows: list[dict[str, Any]] = []

    with tempfile.TemporaryDirectory() as tmpdir:
        scratch_db = Path(tmpdir) / db_path.name
        shutil.copy2(db_path, scratch_db)
        conn = relate.connect(str(scratch_db), read_only=False)
        try:
            pre_cur = conn.execute(
                "MATCH (f:Flag {id: $flag_id}) "
                "RETURN f.live_status AS live_status, coalesce(f.flag_name, f.name) AS flag_name, f.tool_id AS tool_id, f.replacement_flag AS replacement_flag LIMIT 1",
                {"flag_id": flag_id},
            )
            _, pre_rows = _records_to_dicts(pre_cur)
            if not pre_rows:
                raise LookupError(f"Flag '{flag_id}' not found in database.")
            original_status = pre_rows[0].get("live_status")
            flag_name = str(pre_rows[0].get("flag_name") or flag_id)
            tool_id = pre_rows[0].get("tool_id")
            replacement_flag = pre_rows[0].get("replacement_flag")

            sk_cur = conn.execute("MATCH (s:Skill) RETURN s.id AS id, s.source_file AS source_file LIMIT 1000")
            _, sk_rows = _records_to_dicts(sk_cur)
            skill_files = {str(r["id"]): str(r["source_file"]) for r in sk_rows if r.get("id") and r.get("source_file")}

            conn.autocommit = False
            conn.execute(
                "MATCH (f:Flag {id: $flag_id}) SET f.live_status = 'removed'",
                {"flag_id": flag_id},
            )
            cur = conn.execute(q05_cypher, {"flag_id": flag_id})
            _, rows = _records_to_dicts(cur)
        finally:
            try:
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
            finally:
                conn.close()

    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)
    sha_after = sha256_file(db_path)
    if sha_before != sha_after:
        raise RuntimeError(f"Source database SHA-256 changed during whatif! {sha_before} != {sha_after}")

    for row in rows:
        row.setdefault("source_file", skill_files.get(str(row.get("skill_id") or "")))

    direct = [r for r in rows if r.get("impact_tier") == "DIRECT_PATCH_REQUIRED"]
    transitive = [r for r in rows if r.get("impact_tier") == "TRANSITIVE_REVIEW"]
    patches = _build_whatif_patches(rows, skill_files, [db_path.parent.parent, db_path.parent, REPO_ROOT])

    return {
        "flag_id": flag_id,
        "flag_name": flag_name,
        "tool_id": tool_id,
        "replacement_flag": replacement_flag,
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
        "patches": patches,
        "query_path": str(q05_path),
        "cypher": q05_cypher,
        "params": {"flag_id": flag_id},
        "row_count": len(rows),
        "elapsed_ms": elapsed_ms,
    }


def preview_whatif_repair(db_path: Path = DEFAULT_DB_PATH, flag_id: str = "") -> dict[str, Any]:
    """Simulate deterministic flag repair inside a rolled-back TX on a scratch copy and measure q02 drift reduction."""
    if not flag_id.strip():
        raise ValueError("flag_id cannot be empty.")
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found at {db_path}")

    q02_cypher, _ = load_query("q02_flag_drift")
    q05_cypher, _ = load_query("q05_whatif_flag_deprecation")
    sha_before = sha256_file(db_path)

    t0 = time.perf_counter()
    original_status: str | None = None
    post_rollback_status: str | None = None
    flag_name: str = flag_id
    canonical_syntax: str = flag_id
    replacement_flag: str | None = None
    before_rows: list[dict[str, Any]] = []
    after_rows: list[dict[str, Any]] = []
    impact_rows: list[dict[str, Any]] = []
    repaired_patches: list[dict[str, Any]] = []

    with tempfile.TemporaryDirectory() as tmpdir:
        scratch_db = Path(tmpdir) / db_path.name
        shutil.copy2(db_path, scratch_db)
        conn = relate.connect(str(scratch_db), read_only=False)
        try:
            pre_cur = conn.execute(
                "MATCH (f:Flag {id: $flag_id}) "
                "RETURN f.live_status AS live_status, coalesce(f.flag_name, f.name) AS flag_name, "
                "f.syntax AS syntax, f.replacement_flag AS replacement_flag LIMIT 1",
                {"flag_id": flag_id},
            )
            _, pre_rows = _records_to_dicts(pre_cur)
            if not pre_rows:
                raise LookupError(f"Flag '{flag_id}' not found in database.")
            original_status = pre_rows[0].get("live_status")
            flag_name = str(pre_rows[0].get("flag_name") or flag_id)
            canonical_syntax = str(pre_rows[0].get("syntax") or flag_name)
            replacement_flag = pre_rows[0].get("replacement_flag")

            conn.autocommit = False
            _, before_rows = _records_to_dicts(conn.execute(q02_cypher))
            _, impact_rows = _records_to_dicts(conn.execute(q05_cypher, {"flag_id": flag_id}))

            _, edge_rows = _records_to_dicts(
                conn.execute(
                    """
                    MATCH (st:Step)-[rf:REQUIRES_FLAG]->(f:Flag {id: $flag_id})
                    WHERE coalesce(st.deprecated, false) = false
                    RETURN st.skill_id AS skill_id,
                           st.id AS step_id,
                           st.title AS step_title,
                           rf.documented_syntax AS documented_syntax,
                           rf.line_no AS line_no
                    ORDER BY st.skill_id ASC, st.id ASC
                    LIMIT 200
                    """,
                    {"flag_id": flag_id},
                )
            )

            if original_status != "active":
                target_syntax = str(replacement_flag) if replacement_flag else None
                for er in edge_rows:
                    doc = str(er.get("documented_syntax") or flag_name)
                    repaired_patches.append(
                        {
                            "skill_id": str(er.get("skill_id") or ""),
                            "step_id": str(er.get("step_id") or ""),
                            "step_title": str(er.get("step_title") or ""),
                            "flag_id": flag_id,
                            "line_no": int(er["line_no"]) if er.get("line_no") is not None else None,
                            "before": doc,
                            "after": target_syntax or f"# Remove {flag_name}",
                            "action": "REPLACE_DEPRECATED_SYNTAX" if target_syntax else "REMOVE_DEPRECATED_FLAG",
                            "impact_tier": "DIRECT_PATCH_REQUIRED",
                        }
                    )
                if target_syntax:
                    conn.execute(
                        "MATCH (f:Flag {id: $flag_id}) SET f.live_status = 'active', f.syntax = $repl",
                        {"flag_id": flag_id, "repl": target_syntax},
                    )
                    conn.execute(
                        "MATCH (st:Step)-[rf:REQUIRES_FLAG]->(f:Flag {id: $flag_id}) "
                        "WHERE coalesce(st.deprecated, false) = false "
                        "SET rf.documented_syntax = $repl",
                        {"flag_id": flag_id, "repl": target_syntax},
                    )
                else:
                    conn.execute(
                        "MATCH (st:Step)-[rf:REQUIRES_FLAG]->(f:Flag {id: $flag_id}) "
                        "WHERE coalesce(st.deprecated, false) = false DELETE rf",
                        {"flag_id": flag_id},
                    )
                    conn.execute(
                        "MATCH (f:Flag {id: $flag_id}) SET f.live_status = 'active'",
                        {"flag_id": flag_id},
                    )
            else:
                target_syntax = canonical_syntax or flag_name
                for er in edge_rows:
                    doc = str(er.get("documented_syntax") or "")
                    if doc != target_syntax and doc != flag_name:
                        repaired_patches.append(
                            {
                                "skill_id": str(er.get("skill_id") or ""),
                                "step_id": str(er.get("step_id") or ""),
                                "step_title": str(er.get("step_title") or ""),
                                "flag_id": flag_id,
                                "line_no": int(er["line_no"]) if er.get("line_no") is not None else None,
                                "before": doc,
                                "after": target_syntax,
                                "action": "ALIGN_FLAG_SYNTAX",
                                "impact_tier": "DIRECT_PATCH_REQUIRED",
                            }
                        )
                conn.execute(
                    "MATCH (st:Step)-[rf:REQUIRES_FLAG]->(f:Flag {id: $flag_id}) "
                    "WHERE coalesce(st.deprecated, false) = false "
                    "SET rf.documented_syntax = coalesce(f.syntax, f.flag_name, f.name)",
                    {"flag_id": flag_id},
                )

            _, after_rows = _records_to_dicts(conn.execute(q02_cypher))
        finally:
            try:
                try:
                    conn.rollback()
                finally:
                    _, post_rows = _records_to_dicts(
                        conn.execute(
                            "MATCH (f:Flag {id: $flag_id}) RETURN f.live_status AS live_status LIMIT 1",
                            {"flag_id": flag_id},
                        )
                    )
                    if post_rows:
                        post_rollback_status = post_rows[0].get("live_status")
            finally:
                conn.close()

    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)
    sha_after = sha256_file(db_path)
    if sha_before != sha_after:
        raise RuntimeError(f"Source database SHA-256 changed during repair preview! {sha_before} != {sha_after}")

    before_flag_rows = [r for r in before_rows if r.get("flag_id") == flag_id]
    after_flag_rows = [r for r in after_rows if r.get("flag_id") == flag_id]
    direct_impacts = [r for r in impact_rows if r.get("impact_tier") == "DIRECT_PATCH_REQUIRED"]
    transitive_impacts = [r for r in impact_rows if r.get("impact_tier") == "TRANSITIVE_REVIEW"]

    return {
        "flag_id": flag_id,
        "flag_name": flag_name,
        "original_live_status": original_status,
        "replacement_flag": replacement_flag,
        "before_drift_count": len(before_rows),
        "after_repair_drift_count": len(after_rows),
        "flag_drift_before": len(before_flag_rows),
        "flag_drift_after": len(after_flag_rows),
        "repaired_patch_count": len(repaired_patches),
        "repaired_patches": repaired_patches,
        "direct_count": len(direct_impacts),
        "transitive_count": len(transitive_impacts),
        "rollback_verified": original_status == post_rollback_status,
        "sha256_before": sha_before,
        "sha256_after": sha_after,
        "source_sha256_unchanged": sha_before == sha_after,
        "sha256_unchanged": sha_before == sha_after,
        "cypher": q02_cypher,
        "params": {"flag_id": flag_id},
        "row_count": len(repaired_patches),
        "elapsed_ms": elapsed_ms,
    }


def bitemporal(
    db_path: Path = DEFAULT_DB_PATH,
    scope: str = "all",
    as_of: str = "2026-11-20T00:00:00Z",
    conn: relate.Connection | None = None,
) -> dict[str, Any]:
    """Run q06 bi-temporal audit comparing actually_valid_on vs agent_believed_on."""
    cypher, query_path = load_query("q06_bitemporal_audit")
    params = {"scope": scope, "as_of": as_of}
    t0 = time.perf_counter()
    owns_conn = conn is None
    active_conn = _connect_readonly(db_path) if owns_conn else conn
    try:
        cur = active_conn.execute(cypher, params)
        _, rows = _records_to_dicts(cur)
    finally:
        if owns_conn:
            active_conn.close()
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
    conn: relate.Connection | None = None,
) -> dict[str, Any]:
    """Run EXPLAIN or PROFILE for any named query (q01..q06) in read-only mode."""
    cypher, query_path = load_query(query_name)
    prefix = "EXPLAIN" if mode == "explain" else "PROFILE"

    t0 = time.perf_counter()
    owns_conn = conn is None
    active_conn = _connect_readonly(db_path) if owns_conn else conn
    try:
        bound_params = (
            dict(params)
            if params is not None
            else _default_params_for_query(active_conn, query_path.stem, task, flag_id, scope, as_of)
        )
        cur = active_conn.execute(f"{prefix} {cypher}", bound_params)
        rows: list[dict[str, Any]] = []
        if mode == "profile":
            _, rows = _records_to_dicts(cur)
        summary = cur.consume()
    finally:
        if owns_conn:
            active_conn.close()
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
    mode: Literal["RUN", "EXPLAIN", "PROFILE"] = "RUN",
    max_rows: int | None = None,
    conn: relate.Connection | None = None,
) -> dict[str, Any]:
    """Execute an arbitrary user-provided Cypher query through the multi-layer read-only guard."""
    bound_params = params or {}
    t0 = time.perf_counter()
    owns_conn = conn is None
    active_conn = _connect_readonly(db_path) if owns_conn else conn
    try:
        stripped, had_prefix = _strip_explain_profile_prefixes(cypher)
        if mode == "RUN" and had_prefix:
            raise ReadOnlyViolation(
                "Leading EXPLAIN/PROFILE prefix is not allowed when mode='RUN'; select EXPLAIN or PROFILE mode explicitly."
            )
        operators = validate_readonly_cypher(active_conn, cypher, bound_params)
        stripped = stripped.rstrip("; ").strip()
        exec_query = (
            f"EXPLAIN {stripped}"
            if mode == "EXPLAIN"
            else f"PROFILE {stripped}"
            if mode == "PROFILE"
            else stripped
        )
        cur = active_conn.execute(exec_query, bound_params)
        if mode == "EXPLAIN":
            cols, rows = [], []
        else:
            cols, rows = _records_to_dicts(cur, max_rows=max_rows)
        summary = cur.consume()
    finally:
        if owns_conn:
            active_conn.close()
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 3)

    return {
        "cypher": exec_query,
        "mode": mode,
        "params": bound_params,
        "columns": cols,
        "rows": rows,
        "row_count": len(rows),
        "operators": operators,
        "query_type": summary.query_type,
        "plan": to_jsonable(summary.plan),
        "parse_ms": getattr(summary, "parse_ms", None),
        "plan_ms": getattr(summary, "plan_ms", None),
        "execute_ms": getattr(summary, "execute_ms", None),
        "elapsed_ms": elapsed_ms,
    }
