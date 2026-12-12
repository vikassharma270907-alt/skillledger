"""Optional FastAPI REST backend for SkillLedger (thread-affine Relate v1.6.0 + local fastembed)."""

from __future__ import annotations

import hmac
import mimetypes
from contextlib import asynccontextmanager
from typing import Annotated, Any

from fastapi import Depends, FastAPI, HTTPException, Query, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from skillledger.config import SkillLedgerSettings
from skillledger.embedder import _get_model
from skillledger.engine import ReadOnlyViolation
from skillledger.graph_adapter import make_cypher_record
from skillledger.schemas import (
    BitemporalRequest,
    CypherRequest,
    DiffSkillRequest,
    ExplainRequest,
    HealthResponse,
    IngestSkillRequest,
    IngestSkillResponse,
    IngestTraceRequest,
    IngestTraceResponse,
    PreflightRequest,
    RecallRequest,
    WhatIfRequest,
    WitnessRequest,
)
from skillledger.store_manager import RelateStoreManager

_BEARER_SCHEME = HTTPBearer(auto_error=False)


def get_manager(request: Request) -> RelateStoreManager:
    return request.app.state.manager


def require_admin_token(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_BEARER_SCHEME)],
) -> str:
    cfg: SkillLedgerSettings = request.app.state.settings
    expected = cfg.admin_token.get_secret_value() if cfg.admin_token else ""
    if not expected:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Ingestion endpoints are disabled (SKILLLEDGER_ADMIN_TOKEN is not configured).",
        )
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Bearer admin token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not hmac.compare_digest(credentials.credentials.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid admin token.",
        )
    return "admin"


ManagerDep = Annotated[RelateStoreManager, Depends(get_manager)]
AdminDep = Annotated[str, Depends(require_admin_token)]


def create_app(settings: SkillLedgerSettings | None = None) -> FastAPI:
    """Application factory creating an isolated SkillLedger FastAPI service."""
    cfg = settings or SkillLedgerSettings()

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI):
        manager = RelateStoreManager(cfg)
        app_instance.state.settings = cfg
        app_instance.state.manager = manager
        try:
            await manager.warmup()
            if cfg.warmup_embedder:
                await run_in_threadpool(_get_model)
            yield
        finally:
            await run_in_threadpool(manager.close)

    app_instance = FastAPI(
        title=cfg.app_name,
        version=cfg.app_version,
        description="Optional REST API for SkillLedger (Relate v1.6.0 Cypher 25 + local 384-d BGE embeddings).",
        lifespan=lifespan,
    )

    app_instance.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app_instance.get(
        "/api/health",
        response_model=HealthResponse,
        summary="Engine health & SHA-256 status",
        responses={503: {"description": "Relate store unavailable"}},
    )
    async def health(manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.health()
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.get(
        "/api/stats",
        summary="Node, relationship, token, and SHA-256 statistics",
        responses={503: {"description": "Relate store unavailable"}},
    )
    async def stats(manager: ManagerDep) -> dict[str, Any]:
        try:
            res = await manager.stats()
            res.pop("database", None)
            return res
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.get(
        "/api/meta",
        summary="Metadata for flags, scopes, sample tasks, and golden queries",
        responses={503: {"description": "Relate store unavailable"}},
    )
    async def meta(manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.meta()
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.post(
        "/api/recall",
        summary="Hybrid 384-d vector + fulltext RRF recall with topological prerequisite ordering",
        responses={422: {"description": "Invalid task"}, 503: {"description": "Relate store unavailable"}},
    )
    async def recall(payload: RecallRequest, manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.recall(
                task=payload.task,
                k=payload.k,
                top_seeds=payload.top_seeds,
                mode=payload.mode,
                fmt=payload.format,
            )
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.get(
        "/api/audit",
        summary="Run q02 flag drift, q03 trace contradiction, and q04 coverage/conflict audits",
        responses={503: {"description": "Relate store unavailable"}},
    )
    async def audit(manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.audit()
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.get(
        "/api/xray",
        summary="Compute Software Design X-Ray health matrix and remediation patches per skill",
        responses={503: {"description": "Relate store unavailable"}},
    )
    async def xray(manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.xray()
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.post(
        "/api/diff",
        summary="Diff a candidate SKILL.md against live Relate store without mutating it",
        responses={422: {"description": "Invalid candidate SKILL.md"}, 503: {"description": "Relate store unavailable"}},
    )
    async def diff_skill(payload: DiffSkillRequest, manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.diff_skill(filename=payload.filename, markdown=payload.markdown)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.post(
        "/api/repair-preview",
        summary="Preview deterministic flag repair inside a rolled-back transaction and verify drift reduction",
        responses={404: {"description": "Flag not found"}, 422: {"description": "Invalid flag_id"}, 503: {"description": "Relate store unavailable"}},
    )
    async def repair_preview(payload: WhatIfRequest, manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.repair_preview(flag_id=payload.flag_id)
        except LookupError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.post(
        "/api/preflight",
        summary="OpsMem + Aegis pre-flight command guard against Flag contracts and TraceRun history",
        responses={422: {"description": "Invalid command"}, 503: {"description": "Relate store unavailable"}},
    )
    async def preflight(payload: PreflightRequest, manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.preflight(command=payload.command)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.post(
        "/api/witness",
        summary="Extract minimal Witness provenance subgraph and CrossCheck stale claims for a Step",
        responses={404: {"description": "Step not found"}, 422: {"description": "Invalid step_id"}, 503: {"description": "Relate store unavailable"}},
    )
    async def witness(payload: WitnessRequest, manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.witness(step_id=payload.step_id, seed_ids=payload.seed_ids)
        except LookupError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.get(
        "/api/check",
        summary="Run deterministic CI policy gate (decisis-style) across store integrity, drift, and stale claims",
        responses={503: {"description": "Relate store unavailable"}},
    )
    async def policy_check(
        manager: ManagerDep,
        fail_on: Annotated[Literal["critical", "high", "any"], Query()] = "critical",
    ) -> dict[str, Any]:
        try:
            return await manager.policy_check(fail_on=fail_on)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.post(
        "/api/whatif",
        summary="Simulate flag removal in isolated rolled-back transaction with SHA-256 invariance proof",
        responses={404: {"description": "Flag not found"}, 422: {"description": "Invalid flag_id"}, 503: {"description": "Relate store unavailable"}},
    )
    async def whatif(payload: WhatIfRequest, manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.whatif(flag_id=payload.flag_id)
        except LookupError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.post(
        "/api/bitemporal",
        summary="Bi-temporal claim validity vs agent belief audit (q06)",
        responses={503: {"description": "Relate store unavailable"}},
    )
    async def bitemporal(payload: BitemporalRequest, manager: ManagerDep) -> dict[str, Any]:
        try:
            return await manager.bitemporal(scope=payload.scope, as_of=payload.as_of)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc

    @app_instance.post(
        "/api/cypher",
        summary="Execute read-only Cypher 25 query through multi-layer safe-mode guard",
        responses={403: {"description": "Blocked by read-only guard (when strict=true)"}, 503: {"description": "Relate store unavailable"}},
    )
    async def cypher(
        payload: CypherRequest,
        manager: ManagerDep,
        strict: Annotated[bool, Query()] = False,
    ) -> dict[str, Any]:
        try:
            return await manager.cypher(cypher=payload.cypher, params=payload.params, mode=payload.mode)
        except ReadOnlyViolation as exc:
            if strict:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
            reason = str(exc)
            blocked_env = {"columns": [], "rows": [], "stats": {}, "error": reason}
            trace = make_cypher_record(
                record_id=manager.next_record_id(),
                label="API Read-Only Guard Blocked",
                query_name="console_guard",
                cypher=payload.cypher,
                params=payload.params,
                row_count=0,
                elapsed_ms=0.0,
                mode="READ" if payload.mode == "RUN" else payload.mode,
                error=reason,
            )
            return {"envelope": blocked_env, "guard_blocked": reason, "cypher_trace": trace}
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc
        except Exception as exc:
            err_msg = str(exc)
            err_env = {"columns": [], "rows": [], "stats": {}, "error": err_msg}
            trace = make_cypher_record(
                record_id=manager.next_record_id(),
                label=f"API Console {payload.mode} Error",
                query_name="console",
                cypher=payload.cypher,
                params=payload.params,
                row_count=0,
                elapsed_ms=0.0,
                mode="READ" if payload.mode == "RUN" else payload.mode,
                error=err_msg,
            )
            return {"envelope": err_env, "guard_blocked": None, "cypher_trace": trace}

    @app_instance.post(
        "/api/explain",
        summary="Run EXPLAIN or PROFILE on a named golden query or guarded Cypher",
        responses={
            403: {"description": "Blocked by read-only guard"},
            404: {"description": "Unknown query_name"},
            422: {"description": "Invalid Cypher or parameters"},
            503: {"description": "Relate store unavailable"},
        },
    )
    async def explain(payload: ExplainRequest, manager: ManagerDep) -> dict[str, Any]:
        try:
            res = await manager.explain(
                query_name=payload.query_name,
                cypher=payload.cypher,
                mode=payload.mode,
                params=payload.params,
                task=payload.task,
                flag_id=payload.flag_id,
                scope=payload.scope,
                as_of=payload.as_of,
            )
            res.pop("query_path", None)
            return res
        except ReadOnlyViolation as exc:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            msg = str(exc)
            if "Relate store is unavailable" in msg or "Database not found" in msg:
                raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Relate store unavailable.") from exc
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg) from exc
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc

    @app_instance.post(
        "/api/ingest/skill",
        response_model=IngestSkillResponse,
        summary="Ingest validated Skill Markdown and atomically compact & swap .rl store",
        responses={
            401: {"description": "Missing Bearer admin token"},
            403: {"description": "Invalid admin token"},
            409: {"description": "Duplicate skill or step ID"},
            413: {"description": "Markdown exceeds max_upload_bytes"},
            422: {"description": "Invalid filename or skill markdown"},
            503: {"description": "Ingestion disabled or store unavailable"},
        },
    )
    async def ingest_skill(
        payload: IngestSkillRequest,
        manager: ManagerDep,
        _admin: AdminDep,
    ) -> dict[str, Any]:
        if len(payload.markdown.encode("utf-8")) > cfg.max_upload_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=f"Skill markdown exceeds max_upload_bytes ({cfg.max_upload_bytes}).",
            )
        try:
            return await manager.ingest_skill(
                filename=payload.filename,
                markdown=payload.markdown,
                rebuild_seed_bundle=payload.rebuild_seed_bundle,
            )
        except FileExistsError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Corpus or Relate store unavailable.") from exc

    @app_instance.post(
        "/api/ingest/trace",
        response_model=IngestTraceResponse,
        summary="Ingest validated TraceRun telemetry and atomically compact & swap .rl store",
        responses={
            401: {"description": "Missing Bearer admin token"},
            403: {"description": "Invalid admin token"},
            404: {"description": "Target step_id not found"},
            409: {"description": "Duplicate trace_id"},
            422: {"description": "Invalid trace payload"},
            503: {"description": "Ingestion disabled or store unavailable"},
        },
    )
    async def ingest_trace(
        payload: IngestTraceRequest,
        manager: ManagerDep,
        _admin: AdminDep,
    ) -> dict[str, Any]:
        trace_dict = {
            "id": payload.id,
            "step_id": payload.step_id,
            "session_id": payload.session_id,
            "executed_at": payload.executed_at,
            "tool_id": payload.tool_id,
            "command": payload.command,
            "observed_status": payload.observed_status,
            "exit_code": payload.exit_code,
            "error_code": payload.error_code,
            "notes": payload.notes,
            "weight": payload.weight,
            "verified_at": payload.verified_at or payload.executed_at,
        }
        try:
            return await manager.ingest_trace(
                trace_record=trace_dict,
                rebuild_seed_bundle=payload.rebuild_seed_bundle,
            )
        except LookupError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except FileExistsError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Corpus or Relate store unavailable.") from exc

    if cfg.serve_web and cfg.web_dist_dir.is_dir():
        mimetypes.add_type("application/wasm", ".wasm")
        app_instance.mount(
            "/",
            StaticFiles(directory=str(cfg.web_dist_dir), html=True),
            name="skillledger_web",
        )

    return app_instance


app = create_app()
