"""Deterministic benchmark comparing Flat Markdown, Vector-Only, and SkillLedger Hybrid+Graph+Audit (Markdown & TOON)."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Any

import networkx as nx
import relate

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from skillledger.embedder import embed_texts  # noqa: E402
from skillledger.engine import sanitize_fulltext_query, to_jsonable  # noqa: E402
from skillledger.toon import compile_recall_packet  # noqa: E402

STORE_PATH = ROOT / "data" / "skillledger.rl"
EVAL_TASKS_PATH = ROOT / "benchmarks" / "eval_tasks.json"
QUERIES_DIR = ROOT / "skillledger" / "queries"
SKILLS_DIR = ROOT / "data" / "corpus" / "skills"
RESULTS_DIR = ROOT / "results"


def count_tokens(text: str) -> int:
    """Consistent 4-chars-per-token estimator matching SkillLedger ingestion."""
    return max(1, round(len(text) / 4))


def _load_query(name: str) -> str:
    return (QUERIES_DIR / f"{name}.cypher").read_text(encoding="utf-8")


def _topo_order_steps(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Topologically sort returned subgraph steps so prerequisites appear before dependents."""
    by_id = {r["step_id"]: r for r in rows}
    g = nx.DiGraph()
    for step_id in by_id:
        g.add_node(step_id)
    for r in rows:
        for edge in r.get("prereqs") or []:
            src = edge.get("from")
            dst = edge.get("to")
            if src in by_id and dst in by_id and src != dst:
                # (src)-[:DEPENDS_ON]->(dst) means dst must execute before src
                g.add_edge(dst, src)
    try:
        order = list(nx.topological_sort(g))
    except nx.NetworkXUnfeasible:
        order = sorted(by_id.keys())
    return [by_id[sid] for sid in order]


def _render_skillledger_prompt(ordered_rows: list[dict[str, Any]]) -> str:
    parts: list[str] = []
    for r in ordered_rows:
        tools = ", ".join(
            f"{t.get('binary', '')} {t.get('subcommand', '')}".strip()
            for t in (r.get("tools") or [])
            if t.get("id")
        )
        flags = ", ".join(
            f"{fl.get('documented_syntax') or fl.get('name', '')}"
            for fl in (r.get("flags") or [])
            if fl.get("id")
        )
        examples = "\n".join(
            f"Example ({ex.get('title', '')}): {ex.get('command', '')}"
            for ex in (r.get("examples") or [])
            if ex.get("id")
        )
        parts.append(
            f"## {r['step_id']}: {r['title']}\n"
            f"Instruction: {r['instruction']}\n"
            f"Done: {r['done_criteria']}\n"
            f"Tools: {tools}\nFlags: {flags}\n{examples}"
        )
    return "\n\n".join(parts)


def _render_vector_prompt(rows: list[dict[str, Any]]) -> str:
    parts: list[str] = []
    for r in rows:
        examples = "\n".join(f"Example: {c}" for c in (r.get("example_cmds") or []) if c)
        parts.append(
            f"## {r['step_id']}: {r['title']}\n"
            f"Instruction: {r['instruction']}\n"
            f"Done: {r['done_criteria']}\n"
            f"{examples}"
        )
    return "\n\n".join(parts)


def _f1_stats(tp: int, fp: int, fn: int) -> dict[str, float]:
    precision = (tp / (tp + fp)) if (tp + fp) > 0 else 0.0
    recall = (tp / (tp + fn)) if (tp + fn) > 0 else 0.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0
    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "precision_pct": round(precision * 100.0, 2),
        "recall_pct": round(recall * 100.0, 2),
        "f1_pct": round(f1 * 100.0, 2),
    }


def _evaluate_faults(
    conn: relate.Connection,
    fault_scenarios: list[dict[str, Any]],
) -> dict[str, Any]:
    q02_rows = conn.execute(_load_query("q02_flag_drift")).fetchall()
    q03_rows = conn.execute(_load_query("q03_contradiction_audit")).fetchall()
    q04_rows = conn.execute(_load_query("q04_coverage_gaps")).fetchall()

    # Index detected faults from live Cypher outputs
    flag_drifts = {(r["step_id"], r["flag_id"]) for r in q02_rows if r["drift_type"] == "FLAG_DRIFT"}
    flag_drift_steps = {r["step_id"] for r in q02_rows if r["drift_type"] == "FLAG_DRIFT"}
    undoc_flags = {r["flag_id"] for r in q02_rows if r["drift_type"] == "UNDOCUMENTED_REQUIRED_FLAG"}
    contradiction_steps = {r["step_id"] for r in q03_rows if r["audit_type"] == "CONTRADICTION_DRIFT"}
    coverage_steps = {r["step_id"] for r in q04_rows if r["audit_kind"] == "COVERAGE_GAP"}
    conflict_steps = set()
    for r in q04_rows:
        if r["audit_kind"] == "CONFLICT_PAIR":
            if r.get("step_id"):
                conflict_steps.add(r["step_id"])
            if r.get("conflict_step_id"):
                conflict_steps.add(r["conflict_step_id"])

    all_flagged_steps = flag_drift_steps | contradiction_steps | coverage_steps | conflict_steps

    tp = fp = fn = tn = 0
    scenario_results: list[dict[str, Any]] = []
    for sc in fault_scenarios:
        kind = sc["kind"]
        step_id = sc.get("step_id")
        flag_id = sc.get("flag_id")
        expected = bool(sc["expected_fault"])

        if kind == "FLAG_DRIFT":
            detected = ((step_id, flag_id) in flag_drifts) if flag_id else (step_id in flag_drift_steps)
        elif kind == "UNDOCUMENTED_REQUIRED_FLAG":
            detected = flag_id in undoc_flags if flag_id else False
        elif kind == "CONTRADICTION_DRIFT":
            detected = step_id in contradiction_steps
        elif kind == "COVERAGE_GAP":
            detected = step_id in coverage_steps
        elif kind == "CONFLICT":
            detected = step_id in conflict_steps
        elif kind == "CLEAN_CONTROL":
            detected = (step_id in all_flagged_steps) or (flag_id in undoc_flags if flag_id else False)
        else:
            detected = False

        if expected and detected:
            tp += 1
        elif not expected and detected:
            fp += 1
        elif expected and not detected:
            fn += 1
        else:
            tn += 1

        scenario_results.append(
            {
                "id": sc["id"],
                "kind": kind,
                "step_id": step_id,
                "flag_id": flag_id,
                "expected_fault": expected,
                "detected": detected,
                "correct": expected == detected,
            }
        )

    stats = _f1_stats(tp, fp, fn)
    stats["tn"] = tn
    stats["scenarios"] = scenario_results
    return stats


def run_benchmark() -> dict[str, Any]:
    eval_data = json.loads(EVAL_TASKS_PATH.read_text(encoding="utf-8"))
    tasks: list[dict[str, Any]] = eval_data["tasks"]
    fault_scenarios: list[dict[str, Any]] = eval_data["fault_scenarios"]

    q01_cypher = _load_query("q01_task_subgraph")
    vec_only_cypher = """
    MATCH (st:Step)
    SEARCH st IN (VECTOR INDEX step_embedding FOR $q_vec WHERE st.deprecated = false LIMIT 4)
    SCORE AS v_score
    OPTIONAL MATCH (st)-[:EXEMPLIFIED_BY]->(ex:Example)
    RETURN st.id AS step_id,
           st.title AS title,
           st.instruction AS instruction,
           st.done_criteria AS done_criteria,
           st.token_cost AS token_cost,
           collect(DISTINCT ex.command) AS example_cmds
    LIMIT 4
    """

    query_texts = [t["query"] for t in tasks]
    query_vecs = embed_texts(query_texts)

    conn = relate.connect(str(STORE_PATH), read_only=True)
    try:
        # Load whole-skill metadata + steps for Strategy A (Flat Whole-Skill Markdown Injection)
        skill_rows = conn.execute(
            """
            MATCH (sk:Skill)-[:HAS_STEP]->(st:Step)
            RETURN sk.id AS skill_id,
                   sk.source_file AS source_file,
                   sk.total_tokens AS total_tokens,
                   collect(st.id) AS step_ids
            LIMIT 50
            """
        ).fetchall()
        skills_by_id: dict[str, dict[str, Any]] = {}
        total_corpus_md_tokens = 0
        for sr in skill_rows:
            src_name = Path(sr["source_file"]).name
            md_path = SKILLS_DIR / src_name
            md_tokens = (
                count_tokens(md_path.read_text(encoding="utf-8"))
                if md_path.exists()
                else int(sr["total_tokens"] or 0)
            )
            total_corpus_md_tokens += md_tokens
            skills_by_id[sr["skill_id"]] = {
                "tokens": md_tokens,
                "step_ids": set(sr["step_ids"]),
            }

        flat_tokens_list: list[int] = []
        flat_recalls: list[float] = []
        vec_tokens_list: list[int] = []
        vec_recalls: list[float] = []
        vec_latencies_ms: list[float] = []
        sl_tokens_list: list[int] = []
        sl_recalls: list[float] = []
        sl_latencies_ms: list[float] = []
        toon_tokens_list: list[int] = []
        toon_recalls: list[float] = []
        toon_latencies_ms: list[float] = []

        per_task: list[dict[str, Any]] = []

        for task, q_vec in zip(tasks, query_vecs):
            required = set(task["required_step_ids"])
            target_skill = task["target_skill_id"]

            # Strategy A: Flat Whole-Skill Markdown Injection (target skill file)
            sk_info = skills_by_id.get(target_skill, {"tokens": 0, "step_ids": set()})
            flat_tok = sk_info["tokens"]
            flat_rec = (len(required & sk_info["step_ids"]) / len(required)) if required else 1.0
            flat_tokens_list.append(flat_tok)
            flat_recalls.append(flat_rec)

            # Strategy B: Vector-Only Top-4 (no graph walk, no drift queries)
            t0 = time.perf_counter()
            vec_rows = conn.execute(vec_only_cypher, {"q_vec": q_vec}).fetchall()
            vec_ms = (time.perf_counter() - t0) * 1000.0
            vec_ids = {r["step_id"] for r in vec_rows}
            vec_tok = count_tokens(_render_vector_prompt(vec_rows))
            vec_rec = (len(required & vec_ids) / len(required)) if required else 1.0
            vec_tokens_list.append(vec_tok)
            vec_recalls.append(vec_rec)
            vec_latencies_ms.append(vec_ms)

            # Strategy C: SkillLedger Hybrid RRF + DEPENDS_ON*0..5 + Topo Sort
            t1 = time.perf_counter()
            sl_rows = conn.execute(
                q01_cypher,
                {
                    "q_vec": q_vec,
                    "q_text": sanitize_fulltext_query(task["query"]),
                    "k": 6,
                    "top_seeds": 3,
                },
            ).fetchall()
            ordered_sl = _topo_order_steps(sl_rows)
            sl_core_ms = (time.perf_counter() - t1) * 1000.0
            sl_ids = {r["step_id"] for r in ordered_sl}

            t_md = time.perf_counter()
            sl_tok = count_tokens(_render_skillledger_prompt(ordered_sl))
            md_render_ms = (time.perf_counter() - t_md) * 1000.0
            sl_ms = sl_core_ms + md_render_ms
            sl_rec = (len(required & sl_ids) / len(required)) if required else 1.0
            sl_tokens_list.append(sl_tok)
            sl_recalls.append(sl_rec)
            sl_latencies_ms.append(sl_ms)

            # Strategy D: SkillLedger Hybrid RRF + DEPENDS_ON*0..5 + Topo Sort + TOON Packet
            t_toon = time.perf_counter()
            ordered_dicts = [to_jsonable(dict(r)) for r in ordered_sl]
            toon_packet = compile_recall_packet({"task": task["query"], "steps": ordered_dicts}, fmt="toon")
            toon_tok = int(toon_packet["tokens"])
            toon_render_ms = (time.perf_counter() - t_toon) * 1000.0
            toon_tokens_list.append(toon_tok)
            toon_recalls.append(sl_rec)
            toon_latencies_ms.append(sl_core_ms + toon_render_ms)

            per_task.append(
                {
                    "id": task["id"],
                    "is_single_step": bool(task.get("is_single_step", False)),
                    "required_count": len(required),
                    "flat_tokens": flat_tok,
                    "flat_recall_pct": round(flat_rec * 100.0, 2),
                    "vector_tokens": vec_tok,
                    "vector_recall_pct": round(vec_rec * 100.0, 2),
                    "skillledger_tokens": sl_tok,
                    "skillledger_recall_pct": round(sl_rec * 100.0, 2),
                    "skillledger_toon_tokens": toon_tok,
                    "skillledger_toon_recall_pct": round(sl_rec * 100.0, 2),
                }
            )

        fault_eval = _evaluate_faults(conn, fault_scenarios)
    finally:
        conn.close()

    n = len(tasks)
    avg_flat_tok = sum(flat_tokens_list) / n
    avg_vec_tok = sum(vec_tokens_list) / n
    avg_sl_tok = sum(sl_tokens_list) / n
    avg_toon_tok = sum(toon_tokens_list) / n
    token_reduction_vs_flat_pct = (
        ((avg_flat_tok - avg_sl_tok) / avg_flat_tok) * 100.0 if avg_flat_tok > 0 else 0.0
    )
    toon_reduction_vs_flat_pct = (
        ((avg_flat_tok - avg_toon_tok) / avg_flat_tok) * 100.0 if avg_flat_tok > 0 else 0.0
    )
    toon_reduction_vs_md_pct = (
        ((avg_sl_tok - avg_toon_tok) / avg_sl_tok) * 100.0 if avg_sl_tok > 0 else 0.0
    )

    single_tasks = [t for t in per_task if t["is_single_step"]]
    multi_tasks = [t for t in per_task if not t["is_single_step"]]

    def _avg(vals: list[float]) -> float:
        return round(sum(vals) / len(vals), 2) if vals else 0.0

    summary = {
        "store_path": str(STORE_PATH.relative_to(ROOT)),
        "embedding_model": "BAAI/bge-small-en-v1.5",
        "task_count": n,
        "fault_scenario_count": len(fault_scenarios),
        "total_corpus_markdown_tokens": total_corpus_md_tokens,
        "strategies": {
            "flat_markdown": {
                "label": "A. Flat Whole-Skill Markdown Injection",
                "avg_prompt_tokens": round(avg_flat_tok, 1),
                "prereq_recall_pct": round((sum(flat_recalls) / n) * 100.0, 2),
                "drift_precision_pct": 0.0,
                "drift_recall_pct": 0.0,
                "drift_f1_pct": 0.0,
                "avg_latency_ms": 0.0,
            },
            "vector_only": {
                "label": "B. Vector-Only Top-k Retrieval (k=4, no graph)",
                "avg_prompt_tokens": round(avg_vec_tok, 1),
                "prereq_recall_pct": round((sum(vec_recalls) / n) * 100.0, 2),
                "drift_precision_pct": 0.0,
                "drift_recall_pct": 0.0,
                "drift_f1_pct": 0.0,
                "avg_latency_ms": round(sum(vec_latencies_ms) / n, 2),
            },
            "skillledger": {
                "label": "C. SkillLedger Hybrid RRF + DEPENDS_ON*0..5 + Topo Sort + Audit",
                "avg_prompt_tokens": round(avg_sl_tok, 1),
                "token_reduction_vs_flat_pct": round(token_reduction_vs_flat_pct, 2),
                "prereq_recall_pct": round((sum(sl_recalls) / n) * 100.0, 2),
                "drift_precision_pct": fault_eval["precision_pct"],
                "drift_recall_pct": fault_eval["recall_pct"],
                "drift_f1_pct": fault_eval["f1_pct"],
                "avg_latency_ms": round(sum(sl_latencies_ms) / n, 2),
            },
            "skillledger_toon": {
                "label": "D. SkillLedger Hybrid RRF + DEPENDS_ON*0..5 + Topo Sort + TOON Packet",
                "avg_prompt_tokens": round(avg_toon_tok, 1),
                "token_reduction_vs_flat_pct": round(toon_reduction_vs_flat_pct, 2),
                "token_reduction_vs_markdown_subgraph_pct": round(toon_reduction_vs_md_pct, 2),
                "prereq_recall_pct": round((sum(toon_recalls) / n) * 100.0, 2),
                "drift_precision_pct": fault_eval["precision_pct"],
                "drift_recall_pct": fault_eval["recall_pct"],
                "drift_f1_pct": fault_eval["f1_pct"],
                "avg_latency_ms": round(sum(toon_latencies_ms) / n, 2),
            },
        },
        "honest_edge_cases": {
            "single_step_task_count": len(single_tasks),
            "single_step_vector_only_recall_pct": _avg([t["vector_recall_pct"] for t in single_tasks]),
            "single_step_skillledger_recall_pct": _avg([t["skillledger_recall_pct"] for t in single_tasks]),
            "single_step_vector_avg_tokens": _avg([t["vector_tokens"] for t in single_tasks]),
            "single_step_skillledger_avg_tokens": _avg([t["skillledger_tokens"] for t in single_tasks]),
            "single_step_skillledger_toon_avg_tokens": _avg([t["skillledger_toon_tokens"] for t in single_tasks]),
            "multi_hop_task_count": len(multi_tasks),
            "multi_hop_vector_only_recall_pct": _avg([t["vector_recall_pct"] for t in multi_tasks]),
            "multi_hop_skillledger_recall_pct": _avg([t["skillledger_recall_pct"] for t in multi_tasks]),
            "note": (
                "On single-step tasks with zero prerequisites, Vector-Only (k=4) matches "
                "SkillLedger recall without graph expansion; SkillLedger's graph closure "
                "primarily drives gains on multi-hop prerequisite chains and contract drift detection."
            ),
        },
        "fault_audit_details": fault_eval,
        "per_task": per_task,
    }

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    (RESULTS_DIR / "benchmark_summary.json").write_text(
        json.dumps(summary, indent=2) + "\n", encoding="utf-8"
    )

    s_a = summary["strategies"]["flat_markdown"]
    s_b = summary["strategies"]["vector_only"]
    s_c = summary["strategies"]["skillledger"]
    s_d = summary["strategies"]["skillledger_toon"]
    edge = summary["honest_edge_cases"]

    table_lines = [
        "# SkillLedger Benchmark Results (Deterministic Relate v1.6.0 Run)",
        "",
        f"- **Tasks evaluated**: {n} ({edge['multi_hop_task_count']} multi-hop + {edge['single_step_task_count']} single-step edge cases)",
        f"- **Fault audit scenarios**: {len(fault_scenarios)} (TP={fault_eval['tp']}, FP={fault_eval['fp']}, FN={fault_eval['fn']}, TN={fault_eval['tn']})",
        f"- **Embedding model**: `BAAI/bge-small-en-v1.5` (384-d local CPU ONNX, zero paid API keys)",
        "",
        "| Strategy | Avg Prompt Tokens | Token Savings vs Flat | Prerequisite Closure Recall (%) | Drift / Contradiction F1 (%) | Avg Query Latency (ms) |",
        "|---|---:|---:|---:|---:|---:|",
        f"| {s_a['label']} | {s_a['avg_prompt_tokens']} | 0.0% | {s_a['prereq_recall_pct']}% | {s_a['drift_f1_pct']}% | {s_a['avg_latency_ms']} |",
        f"| {s_b['label']} | {s_b['avg_prompt_tokens']} | {round(((s_a['avg_prompt_tokens'] - s_b['avg_prompt_tokens']) / s_a['avg_prompt_tokens']) * 100.0, 2) if s_a['avg_prompt_tokens'] else 0.0}% | {s_b['prereq_recall_pct']}% | {s_b['drift_f1_pct']}% | {s_b['avg_latency_ms']} |",
        f"| {s_c['label']} | {s_c['avg_prompt_tokens']} | {s_c['token_reduction_vs_flat_pct']}% | {s_c['prereq_recall_pct']}% | {s_c['drift_f1_pct']}% | {s_c['avg_latency_ms']} |",
        f"| {s_d['label']} | {s_d['avg_prompt_tokens']} | {s_d['token_reduction_vs_flat_pct']}% | {s_d['prereq_recall_pct']}% | {s_d['drift_f1_pct']}% | {s_d['avg_latency_ms']} |",
        "",
        "## Honest Edge-Case Breakdown",
        "",
        "| Subset | Tasks | Vector-Only Recall (%) | SkillLedger Recall (%) | Vector-Only Avg Tokens | SkillLedger Avg Tokens |",
        "|---|---:|---:|---:|---:|---:|",
        f"| Single-step (0 prerequisites) | {edge['single_step_task_count']} | {edge['single_step_vector_only_recall_pct']}% | {edge['single_step_skillledger_recall_pct']}% | {edge['single_step_vector_avg_tokens']} | {edge['single_step_skillledger_avg_tokens']} |",
        f"| Multi-hop prerequisite chains | {edge['multi_hop_task_count']} | {edge['multi_hop_vector_only_recall_pct']}% | {edge['multi_hop_skillledger_recall_pct']}% | — | — |",
        "",
        f"> {edge['note']}",
        "",
    ]
    (RESULTS_DIR / "benchmark_table.md").write_text("\n".join(table_lines), encoding="utf-8")
    return summary


if __name__ == "__main__":
    out = run_benchmark()
    print(json.dumps(out["strategies"], indent=2))
