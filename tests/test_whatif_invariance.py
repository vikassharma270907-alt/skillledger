"""What-If flag deprecation SHA-256 invariance and transactional rollback tests."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import relate

from tests.conftest import (
    QUERIES_DIR,
    RESULTS_DIR,
    ROOT,
    STORE_PATH,
    read_manifest_sha256,
    sha256_file,
)


def _select_5_active_flags() -> list[str]:
    conn = relate.connect(str(STORE_PATH), read_only=True)
    try:
        rows = conn.execute(
            "MATCH (st:Step)-[:REQUIRES_FLAG]->(f:Flag) "
            "WHERE f.live_status = 'active' "
            "RETURN DISTINCT f.id AS id ORDER BY f.id LIMIT 5"
        ).fetchall()
    finally:
        conn.close()
    flag_ids = [str(r["id"]) for r in rows]
    assert len(flag_ids) == 5, f"Expected 5 active flags linked to steps, got {len(flag_ids)}: {flag_ids}"
    return flag_ids


def test_whatif_5_flags_sha256_invariance_and_scratch_rollback() -> None:
    assert STORE_PATH.exists(), f"Missing store: {STORE_PATH}"
    expected_sha = read_manifest_sha256()
    before_sha = sha256_file(STORE_PATH)
    assert before_sha == expected_sha, "Source store SHA-256 mismatch before What-If tests"

    flag_ids = _select_5_active_flags()
    q05 = (QUERIES_DIR / "q05_whatif_flag_deprecation.cypher").read_text(encoding="utf-8")

    report_lines = [
        "# SkillLedger What-If SHA-256 Invariance & Rollback Verification",
        f"manifest_sha256: {expected_sha}",
        f"before_sha256:   {before_sha}",
        "",
    ]

    # 1. Run `python -m skillledger whatif <flag_id> --json` across all 5 flags
    for fid in flag_ids:
        proc = subprocess.run(
            [sys.executable, "-m", "skillledger", "whatif", fid, "--json"],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
        )
        assert proc.returncode == 0, f"whatif failed for {fid}:\n{proc.stdout}\n{proc.stderr}"
        payload = json.loads(proc.stdout)
        assert payload.get("rollback_verified") is True, f"rollback_verified not True for {fid}: {payload}"
        assert payload.get("sha256_unchanged") is True, f"sha256_unchanged not True for {fid}: {payload}"
        rows = payload.get("impacts", [])
        report_lines.append(f"[cli_whatif] flag={fid} impacted_rows={len(rows)} rollback={payload.get('rollback_verified')}")

    mid_sha = sha256_file(STORE_PATH)
    assert mid_sha == before_sha == expected_sha, "Source store mutated after CLI whatif!"

    # 2. Explicitly verify scratch transactional rollback restores live_status == 'active'
    with tempfile.TemporaryDirectory() as tmpdir:
        scratch_store = Path(tmpdir) / "scratch.rl"
        shutil.copy2(STORE_PATH, scratch_store)
        conn = relate.connect(str(scratch_store), read_only=False)
        try:
            for fid in flag_ids:
                before_row = conn.execute(
                    "MATCH (f:Flag {id: $fid}) RETURN f.live_status AS status LIMIT 1",
                    {"fid": fid},
                ).fetchone()
                assert before_row is not None and before_row["status"] == "active"

                conn.autocommit = False
                try:
                    conn.execute(
                        "MATCH (f:Flag {id: $fid}) SET f.live_status = 'removed' RETURN f.id AS id LIMIT 1",
                        {"fid": fid},
                    ).fetchall()
                    during_row = conn.execute(
                        "MATCH (f:Flag {id: $fid}) RETURN f.live_status AS status LIMIT 1",
                        {"fid": fid},
                    ).fetchone()
                    assert during_row is not None and during_row["status"] == "removed"

                    impact_rows = conn.execute(q05, {"flag_id": fid}).fetchall()
                    assert len(impact_rows) >= 1, f"Expected >=1 impacted step for {fid}"
                finally:
                    conn.rollback()
                    conn.autocommit = True

                after_row = conn.execute(
                    "MATCH (f:Flag {id: $fid}) RETURN f.live_status AS status LIMIT 1",
                    {"fid": fid},
                ).fetchone()
                assert after_row is not None and after_row["status"] == "active", (
                    f"Rollback failed to restore live_status for {fid}: {after_row}"
                )
                report_lines.append(
                    f"[scratch_rollback] flag={fid} impacted={len(impact_rows)} restored_status={after_row['status']}"
                )
        finally:
            conn.close()

    after_sha = sha256_file(STORE_PATH)
    assert after_sha == before_sha == expected_sha, "Source store SHA-256 mutated after What-If suite!"

    report_lines.extend(
        [
            "",
            f"after_sha256:    {after_sha}",
            f"sha256_invariant: {before_sha == after_sha == expected_sha}",
        ]
    )
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    (RESULTS_DIR / "sha256_invariance.txt").write_text("\n".join(report_lines) + "\n", encoding="utf-8")
