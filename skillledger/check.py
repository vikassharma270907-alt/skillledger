"""Deterministic Offline CI Policy Gate (`python -m skillledger check`).

Inspired by `decisis` & `CrossCheck` from the Relate by Neo4j Hackathon gallery:
evaluates MANIFEST SHA-256 integrity, structural drift (q02), trace contradictions (q03),
coverage & conflicts (q04), and stale superseded claims without external LLM calls.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, Literal

import relate

from skillledger import DEFAULT_DB_PATH, REPO_ROOT
from skillledger.diff import compute_remediation_patches
from skillledger.engine import _records_to_dicts, audit as engine_audit, sha256_file

DEFAULT_MANIFEST_PATH = REPO_ROOT / "data" / "MANIFEST.sha256"


def run_policy_check(
    db_path: Path = DEFAULT_DB_PATH,
    *,
    manifest_path: Path | None = None,
    fail_on: Literal["critical", "high", "any"] = "critical",
    conn: relate.Connection | None = None,
) -> dict[str, Any]:
    """Run deterministic compliance checks and return PASS/FAIL policy report."""
    t0 = time.perf_counter()
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found at {db_path}")

    resolved_manifest = manifest_path or (db_path.parent / "MANIFEST.sha256")
    actual_sha = sha256_file(db_path)
    expected_sha: str | None = None
    manifest_ok: bool | None = None
    if resolved_manifest.exists():
        raw_manifest = resolved_manifest.read_text(encoding="utf-8").strip()
        if raw_manifest:
            expected_sha = raw_manifest.split()[0].lower()
            manifest_ok = expected_sha == actual_sha

    owns_conn = conn is None
    active_conn = relate.connect(str(db_path), read_only=True) if owns_conn else conn
    try:
        aud = engine_audit(db_path, conn=active_conn)
        stale_cur = active_conn.execute(
            """
            MATCH (st:Step)-[:ASSERTS]->(c:Claim)<-[sup:SUPERSEDES]-(newer:Claim)
            WHERE coalesce(st.deprecated, false) = false
            RETURN st.id AS step_id,
                   st.skill_id AS skill_id,
                   st.title AS step_title,
                   c.id AS claim_id,
                   newer.id AS superseded_by,
                   sup.at AS superseded_at
            ORDER BY st.skill_id ASC, st.id ASC
            LIMIT 100
            """
        )
        _, stale_claims = _records_to_dicts(stale_cur)
    finally:
        if owns_conn:
            active_conn.close()

    violations: list[dict[str, Any]] = []
    if manifest_ok is False:
        violations.append(
            {
                "rule": "MANIFEST_SHA256_MISMATCH",
                "severity": "critical",
                "target": str(db_path),
                "message": f"Store SHA-256 ({actual_sha}) differs from MANIFEST ({expected_sha}).",
            }
        )

    for c in aud.get("contradictions") or []:
        violations.append(
            {
                "rule": "PASS_TO_FAIL_CONTRADICTION",
                "severity": "critical",
                "target": str(c.get("step_id") or ""),
                "message": f"{c.get('step_id')} expects PASS but TraceRun {c.get('trace_id')} observed FAIL.",
            }
        )

    for fd in aud.get("flag_drift") or []:
        sev = "high" if fd.get("live_status") == "removed" else "medium"
        violations.append(
            {
                "rule": "FLAG_CONTRACT_DRIFT",
                "severity": sev,
                "target": str(fd.get("step_id") or ""),
                "message": str(fd.get("reason") or "Flag contract drift detected."),
            }
        )

    for uf in aud.get("undocumented_required_flags") or []:
        violations.append(
            {
                "rule": "UNDOCUMENTED_REQUIRED_FLAG",
                "severity": "high",
                "target": str(uf.get("step_id") or ""),
                "message": str(uf.get("reason") or "Undocumented required flag."),
            }
        )

    for sc in stale_claims:
        violations.append(
            {
                "rule": "STALE_SUPERSEDED_CLAIM",
                "severity": "high",
                "target": str(sc.get("step_id") or ""),
                "message": (
                    f"Step '{sc['step_id']}' asserts claim '{sc['claim_id']}' "
                    f"superseded by '{sc['superseded_by']}'."
                ),
            }
        )

    for cf in aud.get("conflicts") or []:
        violations.append(
            {
                "rule": "CROSS_SKILL_CONFLICT",
                "severity": str(cf.get("severity") or "medium"),
                "target": f"{cf.get('step_id')} <-> {cf.get('conflict_step_id')}",
                "message": str(cf.get("reason") or "Cross-skill conflict."),
            }
        )

    if fail_on == "critical":
        blocking = [v for v in violations if v["severity"] == "critical"]
    elif fail_on == "high":
        blocking = [v for v in violations if v["severity"] in ("critical", "high")]
    else:
        blocking = list(violations)

    patches = compute_remediation_patches(aud)
    return {
        "status": "FAIL" if blocking else "PASS",
        "fail_on": fail_on,
        "manifest_match": manifest_ok,
        "sha256": actual_sha,
        "blocking_count": len(blocking),
        "total_violations": len(violations),
        "stale_claim_count": len(stale_claims),
        "violations": violations,
        "blocking_violations": blocking,
        "stale_claims": stale_claims,
        "remediation_patches": patches,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 3),
    }
