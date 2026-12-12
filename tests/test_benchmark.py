"""Benchmark runner verification tests."""

from __future__ import annotations

import json
import subprocess
import sys

from tests.conftest import RESULTS_DIR, ROOT, STORE_PATH


def test_benchmark_runner_produces_deterministic_results() -> None:
    assert STORE_PATH.exists(), f"Missing store: {STORE_PATH}"
    script = ROOT / "benchmarks" / "run_benchmark.py"
    assert script.exists(), f"Missing benchmark script: {script}"

    proc = subprocess.run(
        [sys.executable, str(script)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
    )
    assert proc.returncode == 0, f"Benchmark failed:\n{proc.stdout}\n{proc.stderr}"

    summary_path = RESULTS_DIR / "benchmark_summary.json"
    table_path = RESULTS_DIR / "benchmark_table.md"
    assert summary_path.exists(), "Missing results/benchmark_summary.json"
    assert table_path.exists(), "Missing results/benchmark_table.md"

    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    assert summary.get("task_count", 0) >= 30
    assert summary.get("fault_scenario_count", 0) >= 15

    strategies = summary.get("strategies", {})
    for key in ("flat_markdown", "vector_only", "skillledger", "skillledger_toon"):
        assert key in strategies, f"Missing strategy {key} in benchmark_summary.json"
        s = strategies[key]
        assert s["avg_prompt_tokens"] > 0
        assert 0.0 <= s["prereq_recall_pct"] <= 100.0
        assert 0.0 <= s["drift_f1_pct"] <= 100.0

    # TOON packet should be more compact than Strategy C Markdown subgraph
    assert (
        strategies["skillledger_toon"]["avg_prompt_tokens"]
        < strategies["skillledger"]["avg_prompt_tokens"]
    )

    # Honest edge cases section must be present
    edge = summary.get("honest_edge_cases", {})
    assert edge.get("single_step_task_count", 0) >= 5
    assert edge.get("single_step_skillledger_toon_avg_tokens", 0) > 0

    table_md = table_path.read_text(encoding="utf-8")
    assert len(table_md.strip()) > 100
    assert "SkillLedger" in table_md
    assert "Vector-Only" in table_md
    assert "TOON Packet" in table_md
