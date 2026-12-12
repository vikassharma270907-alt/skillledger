"""FastAPI backend contract, concurrency, security guard, What-If SHA invariance, and ingestion tests."""

from __future__ import annotations

import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

fastapi = pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402
from pydantic import SecretStr  # noqa: E402

from skillledger.api import create_app  # noqa: E402
from skillledger.config import SkillLedgerSettings  # noqa: E402
from skillledger.engine import audit as engine_audit, recall as engine_recall  # noqa: E402
from tests.conftest import (  # noqa: E402
    DATA_DIR,
    MANIFEST_PATH,
    ROOT,
    STORE_PATH,
    read_manifest_sha256,
    sha256_file,
)
from tests.test_guards import GUARD_STATEMENTS  # noqa: E402


def _make_readonly_settings(*, admin_token: str | None = None, max_upload_bytes: int = 512_000) -> SkillLedgerSettings:
    return SkillLedgerSettings(
        db_path=STORE_PATH,
        manifest_path=MANIFEST_PATH,
        corpus_dir=DATA_DIR / "corpus",
        json_export_dir=DATA_DIR / "json_export",
        seed_bundle_path=ROOT / "web" / "public" / "seed_bundle.json",
        admin_token=SecretStr(admin_token) if admin_token else None,
        max_upload_bytes=max_upload_bytes,
        warmup_embedder=False,
    )


def _clone_workspace_to_tmp(tmp_path: Path, *, admin_token: str | None = "test-secret-token") -> SkillLedgerSettings:
    corpus_copy = tmp_path / "corpus"
    shutil.copytree(DATA_DIR / "corpus", corpus_copy)
    db_copy = tmp_path / "skillledger.rl"
    shutil.copy2(STORE_PATH, db_copy)
    manifest_copy = tmp_path / "MANIFEST.sha256"
    shutil.copy2(MANIFEST_PATH, manifest_copy)
    json_export_copy = tmp_path / "json_export"
    seed_bundle_copy = tmp_path / "seed_bundle.json"
    shutil.copy2(ROOT / "web" / "public" / "seed_bundle.json", seed_bundle_copy)
    return SkillLedgerSettings(
        db_path=db_copy,
        manifest_path=manifest_copy,
        corpus_dir=corpus_copy,
        json_export_dir=json_export_copy,
        seed_bundle_path=seed_bundle_copy,
        admin_token=SecretStr(admin_token) if admin_token else None,
        warmup_embedder=False,
    )


def test_health_stats_meta_and_parity() -> None:
    expected_sha = read_manifest_sha256()
    assert sha256_file(STORE_PATH) == expected_sha

    app = create_app(_make_readonly_settings())
    with TestClient(app) as client:
        health = client.get("/api/health")
        assert health.status_code == 200
        h_json = health.json()
        assert h_json["status"] == "ready"
        assert h_json["mode"] == "api"
        assert h_json["dimensions"] == 384
        assert h_json["sha256"] == expected_sha
        assert h_json["manifest_match"] is True
        assert h_json["node_count"] >= 280

        stats = client.get("/api/stats")
        assert stats.status_code == 200
        assert stats.json()["sha256"] == expected_sha

        meta = client.get("/api/meta")
        assert meta.status_code == 200
        meta_json = meta.json()
        assert len(meta_json["flags"]) > 0
        assert len(meta_json["scopes"]) > 0
        assert "q01_task_subgraph" in meta_json["queries"]

        # Hybrid recall parity with engine.recall
        task_q = "Run Cypher 25 vector and fulltext search safely in Relate"
        rec_resp = client.post("/api/recall", json={"task": task_q, "k": 6, "top_seeds": 4, "mode": "hybrid"})
        assert rec_resp.status_code == 200
        rec_json = rec_resp.json()
        engine_rec = engine_recall(STORE_PATH, task=task_q, k=6, top_seeds=4)
        assert rec_json["step_ids"] == engine_rec["step_ids"]
        assert rec_json["payload"]["subgraphTokens"] == engine_rec["token_budget"]["subgraph_tokens"]
        assert len(rec_json["payload"]["nodes"]) > 0
        assert rec_json["cypher_trace"]["mode"] == "READ"

        # Fulltext-only mode also works cleanly
        ft_resp = client.post("/api/recall", json={"task": "safe mode", "k": 6, "top_seeds": 4, "mode": "fulltext"})
        assert ft_resp.status_code == 200
        assert len(ft_resp.json()["payload"]["steps"]) > 0

        # Audit parity
        audit_resp = client.get("/api/audit")
        assert audit_resp.status_code == 200
        audit_json = audit_resp.json()
        engine_aud = engine_audit(STORE_PATH)
        assert audit_json["summary"] == engine_aud["summary"]
        assert len(audit_json["cypher_traces"]) == 3

        # Software Design X-Ray & non-mutating SKILL.md Diff
        xray_resp = client.get("/api/xray")
        assert xray_resp.status_code == 200
        xray_json = xray_resp.json()
        assert xray_json["summary"]["total_skills"] >= 8
        assert len(xray_json["patches"]) > 0

        cand_md = (DATA_DIR / "corpus" / "skills" / "docker-hardening.md").read_text(encoding="utf-8")
        diff_resp = client.post(
            "/api/diff",
            json={"filename": "docker-hardening.md", "markdown": cand_md},
        )
        assert diff_resp.status_code == 200
        assert diff_resp.json()["skill_id"] == "docker-hardening"

        # Bitemporal audit
        bt_resp = client.post("/api/bitemporal", json={"scope": "all", "as_of": "2026-11-20T00:00:00Z"})
        assert bt_resp.status_code == 200
        assert len(bt_resp.json()["claims"]) > 0
        assert bt_resp.json()["belief_gap_count"] >= 1

        # Explain & profile
        exp_resp = client.post("/api/explain", json={"query_name": "q01", "mode": "explain"})
        assert exp_resp.status_code == 200
        assert len(exp_resp.json()["operators"]) > 0

        prof_resp = client.post(
            "/api/explain",
            json={"cypher": "MATCH (s:Skill) RETURN s.id LIMIT 5", "mode": "profile"},
        )
        assert prof_resp.status_code == 200
        assert prof_resp.json()["row_count"] == 5

    assert sha256_file(STORE_PATH) == expected_sha


def test_api_whatif_invariance_and_not_found() -> None:
    before_sha = sha256_file(STORE_PATH)
    app = create_app(_make_readonly_settings())
    with TestClient(app) as client:
        meta = client.get("/api/meta").json()
        active_flags = [f["id"] for f in meta["flags"] if f["liveStatus"] == "active"]
        assert len(active_flags) >= 2

        for fid in active_flags[:2]:
            resp = client.post("/api/whatif", json={"flag_id": fid})
            assert resp.status_code == 200
            payload = resp.json()["payload"]
            assert payload["beforeDigest"] == before_sha
            assert payload["afterDigest"] == before_sha
            assert payload["invarianceVerified"] is True
            assert payload["liveStatusDuringTx"] == "removed"
            assert payload["liveStatusAfterRollback"] == "active"

        missing = client.post("/api/whatif", json={"flag_id": "nonexistent-flag-999"})
        assert missing.status_code == 404

    assert sha256_file(STORE_PATH) == before_sha


def test_api_readonly_cypher_guards_and_modes() -> None:
    extra_attacks = [
        ("multi_stmt_write", "MATCH (s:Skill) RETURN s.id LIMIT 1; CREATE (n:Rogue {id: 'multi'})"),
        ("explain_write", "EXPLAIN MATCH (n) DETACH DELETE n"),
        ("comment_explain_write", "/* sneaky */ EXPLAIN MATCH (n) DETACH DELETE n"),
        ("profile_write", "PROFILE CREATE (n:Rogue {id: 'prof'}) RETURN n LIMIT 1"),
        ("cypher5_pragma", "CYPHER 5 MATCH (s:Skill) RETURN s.id LIMIT 1"),
        ("legacy_apoc", "CALL apoc.help('text') YIELD name RETURN name LIMIT 1"),
        ("legacy_apoc_ws", "CALL apoc . help('text') YIELD name RETURN name LIMIT 1"),
        ("excessive_hop", "MATCH (a:Step)-[:DEPENDS_ON*1..50]->(b:Step) RETURN a.id LIMIT 5"),
        ("subquery_limit_bypass", "CALL { MATCH (x:Skill) RETURN x LIMIT 1 } MATCH (n:Step) RETURN n.id"),
        ("call_db_match_bypass", "CALL db.labels() YIELD label MATCH (n:Step) RETURN n.id"),
    ]
    all_blocked = [(lbl, stmt) for lbl, stmt, _, _ in GUARD_STATEMENTS] + extra_attacks

    app = create_app(_make_readonly_settings())
    with TestClient(app) as client:
        ok = client.post(
            "/api/cypher",
            json={"cypher": "MATCH (s:Skill) RETURN s.id AS id ORDER BY id LIMIT 5", "mode": "RUN"},
        )
        assert ok.status_code == 200
        assert ok.json()["guard_blocked"] is None
        assert len(ok.json()["envelope"]["rows"]) == 5

        # String literal containing '//' must not break quote lexer on valid read queries
        url_literal_ok = client.post(
            "/api/cypher",
            json={"cypher": "MATCH (s:Skill) WHERE s.id <> 'https://example.com//x' RETURN s.id AS id LIMIT 3", "mode": "RUN"},
        )
        assert url_literal_ok.status_code == 200
        assert url_literal_ok.json()["guard_blocked"] is None

        # EXPLAIN prefix inside mode='RUN' must be rejected
        explain_in_run = client.post(
            "/api/cypher?strict=true",
            json={"cypher": "EXPLAIN MATCH (s:Skill) RETURN s.id LIMIT 1", "mode": "RUN"},
        )
        assert explain_in_run.status_code == 403

        ok_explain = client.post(
            "/api/cypher",
            json={"cypher": "MATCH (s:Skill) RETURN s.id AS id LIMIT 5", "mode": "EXPLAIN"},
        )
        assert ok_explain.status_code == 200
        assert ok_explain.json()["guard_blocked"] is None
        assert ok_explain.json()["envelope"]["plan"] is not None

        # ExplainRequest rejects providing both query_name and cypher, and bitemporal rejects non-canonical dates
        assert (
            client.post(
                "/api/explain",
                json={"query_name": "q01", "cypher": "MATCH (s:Skill) RETURN s.id LIMIT 1"},
            ).status_code
            == 422
        )
        assert (
            client.post("/api/bitemporal", json={"scope": "all", "as_of": "2026-11-20"}).status_code
            == 422
        )
        assert (
            client.post(
                "/api/bitemporal",
                json={"scope": "all", "as_of": "2026-11-20T05:30:00+05:30"},
            ).status_code
            == 200
        )

        for label, stmt in all_blocked:
            resp = client.post("/api/cypher?strict=true", json={"cypher": stmt, "mode": "RUN"})
            assert resp.status_code == 403, f"Expected 403 for {label}: {resp.text}"

            ui_resp = client.post("/api/cypher", json={"cypher": stmt, "mode": "RUN"})
            assert ui_resp.status_code == 200
            assert ui_resp.json()["guard_blocked"], f"Expected guard_blocked for {label}"

            exp_resp = client.post("/api/explain", json={"cypher": stmt, "mode": "explain"})
            assert exp_resp.status_code == 403, f"Expected /api/explain 403 for {label}: {exp_resp.text}"


def test_api_concurrency_thread_affinity() -> None:
    before_sha = sha256_file(STORE_PATH)
    app = create_app(_make_readonly_settings())
    with TestClient(app) as client:
        meta = client.get("/api/meta").json()
        sample_flag = next(f["id"] for f in meta["flags"] if f["liveStatus"] == "active")

        def worker(idx: int) -> int:
            mod = idx % 4
            if mod == 0:
                r = client.post("/api/recall", json={"task": "Relate safe mode query", "k": 4, "top_seeds": 2})
            elif mod == 1:
                r = client.get("/api/audit")
            elif mod == 2:
                r = client.post("/api/whatif", json={"flag_id": sample_flag})
            else:
                r = client.post("/api/cypher", json={"cypher": "MATCH (s:Skill) RETURN s.id LIMIT 3"})
            return r.status_code

        with ThreadPoolExecutor(max_workers=8) as pool:
            statuses = list(pool.map(worker, range(20)))
        assert all(code == 200 for code in statuses), f"Concurrent statuses: {statuses}"

    assert sha256_file(STORE_PATH) == before_sha


def test_api_auth_validation_and_isolated_ingestion(tmp_path: Path) -> None:
    committed_sha_before = sha256_file(STORE_PATH)

    # 1. Fail-closed 503 when SKILLLEDGER_ADMIN_TOKEN is unset
    unconfigured_app = create_app(_make_readonly_settings(admin_token=None))
    with TestClient(unconfigured_app) as client:
        r503 = client.post(
            "/api/ingest/skill",
            json={"filename": "safe-skill.md", "markdown": "---\nid: x\nname: x\n---\n## Step: s1\n"},
        )
        assert r503.status_code == 503

    # 2. Auth, extra="forbid", path traversal, size limit, and live isolated rebuild
    settings = _clone_workspace_to_tmp(tmp_path, admin_token="super-secret-token")
    settings.max_upload_bytes = 4096
    app = create_app(settings)
    headers = {"Authorization": "Bearer super-secret-token"}

    with TestClient(app) as client:
        # Missing / wrong bearer token
        assert (
            client.post(
                "/api/ingest/skill",
                json={"filename": "new-skill.md", "markdown": "x" * 20},
            ).status_code
            == 401
        )
        assert (
            client.post(
                "/api/ingest/skill",
                headers={"Authorization": "Bearer wrong-token"},
                json={"filename": "new-skill.md", "markdown": "x" * 20},
            ).status_code
            == 403
        )

        # extra="forbid" rejects unexpected fields
        assert (
            client.post(
                "/api/recall",
                json={"task": "hello", "unexpected": 123},
            ).status_code
            == 422
        )

        # Path traversal filenames rejected
        for bad_name in ("../evil.md", "sub/evil.md", "..\\evil.md", ".hidden.md", "bad.txt"):
            bad_resp = client.post(
                "/api/ingest/skill",
                headers=headers,
                json={"filename": bad_name, "markdown": "x" * 20},
            )
            assert bad_resp.status_code == 422, f"Expected 422 for {bad_name}"

        # Oversized markdown rejected with 413
        big_resp = client.post(
            "/api/ingest/skill",
            headers=headers,
            json={"filename": "oversize.md", "markdown": "a" * 5000},
        )
        assert big_resp.status_code == 413

        # YAML alias anchor bomb & malformed nested step YAML rejected with 422 without corrupting store
        alias_md = """---
id: alias-skill
name: &base "Alias"
ref: *base
---
## Step: s1
```yaml
title: test
kind: guardrail
```
"""
        assert (
            client.post(
                "/api/ingest/skill",
                headers=headers,
                json={"filename": "alias-skill.md", "markdown": alias_md},
            ).status_code
            == 422
        )
        malformed_step_md = """---
id: bad-step-skill
name: Bad Step Skill
---
## Step: bad-01
```yaml
title: Bad step
kind: guardrail
depends_on: ["not-a-dict"]
```
"""
        assert (
            client.post(
                "/api/ingest/skill",
                headers=headers,
                json={"filename": "bad-step-skill.md", "markdown": malformed_step_md},
            ).status_code
            == 422
        )

        # Duplicate skill ID across files returns 409 without breaking store
        dup_skill_md = """---
id: docker-hardening
name: Duplicate Docker Hardening
---
## Step: dup-01
```yaml
id: dup-01
title: Duplicate skill check
kind: guardrail
```
### Instruction
Test duplicate skill rejection.
### Done Criteria
Rejected with 409.
"""
        assert (
            client.post(
                "/api/ingest/skill",
                headers=headers,
                json={"filename": "dup-docker.md", "markdown": dup_skill_md},
            ).status_code
            == 409
        )
        assert not (settings.corpus_dir / "skills" / "dup-docker.md").exists()

        # Non-existent step_id or duplicate trace id rejected
        missing_step = client.post(
            "/api/ingest/trace",
            headers=headers,
            json={
                "id": "tr-api-missing-step",
                "step_id": "does-not-exist",
                "executed_at": "2026-12-12T00:00:00Z",
                "observed_status": "PASS",
            },
        )
        assert missing_step.status_code == 404

        dup_trace = client.post(
            "/api/ingest/trace",
            headers=headers,
            json={
                "id": "tr-001",
                "step_id": "rc25-01-open-store",
                "executed_at": "2026-12-12T00:00:00Z",
                "observed_status": "PASS",
            },
        )
        assert dup_trace.status_code == 409

        # Valid skill ingestion triggers isolated temp build + atomic store swap
        skill_md = """---
id: api-ingested-skill
name: API Ingested Verification Skill
version: "1.0"
domain: testing
summary: Verifies live SkillLedger API ingestion and atomic relate clone swap.
status: active
updated_at: "2026-12-12T00:00:00Z"
---

## Step: api-01-verify-swap
```yaml
id: api-01-verify-swap
title: Verify atomic Relate store swap after ingestion
kind: script_backed
order: 1
expect_status: PASS
deprecated: false
depends_on: []
uses_tools: []
requires_flags: []
examples:
  - id: ex-api-01
    title: Check health endpoint
    command: "curl http://127.0.0.1:8000/api/health"
    expected_output: "ready"
    exit_code: 0
claims: []
conflicts_with: []
```
### Instruction
Verify that ingested skills appear immediately in the swapped compacted store.

### Done Criteria
Health and recall return the newly ingested step.
"""
        ing_skill = client.post(
            "/api/ingest/skill",
            headers=headers,
            json={"filename": "api-ingested-skill.md", "markdown": skill_md, "rebuild_seed_bundle": True},
        )
        assert ing_skill.status_code == 200, ing_skill.text
        ing_json = ing_skill.json()
        assert ing_json["skill_id"] == "api-ingested-skill"
        assert ing_json["step_count"] == 1
        assert sha256_file(settings.db_path) == ing_json["sha256"]
        assert settings.manifest_path.read_text(encoding="utf-8").strip() == ing_json["sha256"]

        # Valid trace ingestion against newly ingested step
        ing_trace = client.post(
            "/api/ingest/trace",
            headers=headers,
            json={
                "id": "tr-api-999",
                "step_id": "api-01-verify-swap",
                "executed_at": "2026-12-12T00:05:00Z",
                "observed_status": "PASS",
                "command": "curl http://127.0.0.1:8000/api/health",
                "notes": "Verified live API trace ingestion.",
            },
        )
        assert ing_trace.status_code == 200, ing_trace.text
        assert ing_trace.json()["trace_id"] == "tr-api-999"

        rec = client.post("/api/recall", json={"task": "Verify atomic Relate store swap after ingestion", "k": 5})
        assert rec.status_code == 200
        assert "api-01-verify-swap" in rec.json()["step_ids"]

    # Committed repo store untouched
    assert sha256_file(STORE_PATH) == committed_sha_before


def test_serve_web_static_and_wasm_mime(tmp_path: Path) -> None:
    dist_dir = tmp_path / "dist"
    assets_dir = dist_dir / "assets"
    assets_dir.mkdir(parents=True)
    (dist_dir / "index.html").write_text("<!doctype html><html><body>SkillLedger</body></html>", encoding="utf-8")
    (assets_dir / "relate_bg.wasm").write_bytes(b"\x00asm\x01\x00\x00\x00")

    settings = _make_readonly_settings()
    settings.serve_web = True
    settings.web_dist_dir = dist_dir
    app = create_app(settings)
    with TestClient(app) as client:
        api_res = client.get("/api/health")
        assert api_res.status_code == 200
        assert api_res.json()["status"] == "ready"

        html_res = client.get("/")
        assert html_res.status_code == 200
        assert "SkillLedger" in html_res.text

        wasm_res = client.get("/assets/relate_bg.wasm")
        assert wasm_res.status_code == 200
        assert "application/wasm" in wasm_res.headers.get("content-type", "")
