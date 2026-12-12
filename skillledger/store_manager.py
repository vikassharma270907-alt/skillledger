"""Thread-affine Relate v1.6.0 connection manager and atomic store swapper."""

from __future__ import annotations

import asyncio
import functools
import json
import os
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Literal, TypeVar

import relate
from starlette.concurrency import run_in_threadpool

from skillledger import QUERIES_DIR
from skillledger.check import run_policy_check
from skillledger.config import SkillLedgerSettings
from skillledger.diff import compute_skill_xray, diff_skill_markdown
from skillledger.embedder import embed_query
from skillledger.preflight import preflight_command
from skillledger.witness import extract_step_witness
from skillledger.engine import (
    _records_to_dicts,
    audit as engine_audit,
    bitemporal as engine_bitemporal,
    explain_or_profile as engine_explain_or_profile,
    preview_whatif_repair as engine_preview_whatif_repair,
    recall as engine_recall,
    run_readonly_cypher as engine_run_readonly_cypher,
    sanitize_fulltext_query,
    sha256_file,
    stats as engine_stats,
    validate_readonly_cypher,
    whatif as engine_whatif,
)
from skillledger.graph_adapter import (
    make_cypher_record,
    to_bitemporal_rows,
    to_drift_audit_payload,
    to_task_subgraph_payload,
    to_whatif_payload,
    to_wire_envelope,
)
from skillledger.ingest import (
    _remove_path_and_sidecars,
    parse_skill_markdown,
    stage_compacted_store,
)
from skillledger.toon import compile_recall_packet

T = TypeVar("T")


def _atomic_write_text(dest: Path, text: str) -> None:
    """Write text to a sibling temp file and atomically replace destination."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{dest.name}.", suffix=".tmp", dir=str(dest.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, dest)
    except BaseException:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise


class RelateStoreManager:
    """Owns a dedicated single-thread Relate executor to satisfy strict thread affinity and atomic swaps."""

    def __init__(self, settings: SkillLedgerSettings) -> None:
        self.settings = settings
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="relate-db")
        self._conn: relate.Connection | None = None
        self._db_stat_key: tuple[int, int] | None = None
        self._cached_maps_stat_key: tuple[int, int] | None = None
        self._cached_skill_meta: dict[str, dict[str, Any]] = {}
        self._cached_step_titles: dict[str, str] = {}
        self._ingest_lock = asyncio.Lock()
        self._record_seq = 0

    def next_record_id(self) -> str:
        self._record_seq += 1
        return f"api-rec-{self._record_seq}"

    def _get_conn_on_db_thread(self) -> relate.Connection:
        db_path = self.settings.db_path
        if not db_path.exists():
            raise FileNotFoundError("Relate store is unavailable.")
        st = db_path.stat()
        stat_key = (st.st_mtime_ns, st.st_size)
        if self._conn is not None and self._db_stat_key != stat_key:
            self._close_conn_on_db_thread()
        if self._conn is None:
            self._conn = relate.connect(str(db_path), read_only=True)
            self._db_stat_key = stat_key
        return self._conn

    def _close_conn_on_db_thread(self) -> None:
        if self._conn is not None:
            try:
                self._conn.close()
            finally:
                self._conn = None
                self._db_stat_key = None
                self._cached_maps_stat_key = None

    async def warmup(self) -> None:
        """Pre-open the thread-affine Relate read-only handle if the store exists."""
        def _sync() -> None:
            if self.settings.db_path.exists():
                self._get_conn_on_db_thread()
                self._lookup_maps_on_db_thread()

        await self._run_db(_sync)

    async def _run_db(self, fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
        loop = asyncio.get_running_loop()
        bound = functools.partial(fn, *args, **kwargs)
        return await loop.run_in_executor(self._executor, bound)

    def _lookup_maps_on_db_thread(self) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
        conn = self._get_conn_on_db_thread()
        if self._cached_maps_stat_key is not None and self._cached_maps_stat_key == self._db_stat_key:
            return self._cached_skill_meta, self._cached_step_titles

        sk_cur = conn.execute(
            "MATCH (s:Skill) RETURN s.id AS id, s.name AS name, s.summary AS summary, s.domain AS domain, s.total_tokens AS total_tokens LIMIT 1000"
        )
        _, sk_rows = _records_to_dicts(sk_cur)
        skill_meta = {str(r["id"]): r for r in sk_rows if r.get("id")}

        st_cur = conn.execute("MATCH (st:Step) RETURN st.id AS id, st.title AS title LIMIT 5000")
        _, st_rows = _records_to_dicts(st_cur)
        step_titles = {str(r["id"]): str(r.get("title") or r["id"]) for r in st_rows if r.get("id")}

        self._cached_skill_meta = skill_meta
        self._cached_step_titles = step_titles
        self._cached_maps_stat_key = self._db_stat_key
        return skill_meta, step_titles

    def _read_manifest_sha(self) -> str | None:
        if not self.settings.manifest_path.exists():
            return None
        raw = self.settings.manifest_path.read_text(encoding="utf-8").strip()
        return raw.split()[0].lower() if raw else None

    async def health(self) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            st = engine_stats(self.settings.db_path, conn=conn)
            manifest_sha = self._read_manifest_sha()
            return {
                "status": "ready",
                "mode": "api",
                "engine": "relate-db==1.6.0",
                "embedding_model": "BAAI/bge-small-en-v1.5",
                "dimensions": 384,
                "sha256": st["sha256"],
                "manifest_sha256": manifest_sha,
                "manifest_match": manifest_sha == st["sha256"] if manifest_sha else None,
                "node_count": st["total_nodes"],
                "rel_count": st["total_relationships"],
                "total_flat_tokens": st["total_flat_tokens"],
            }

        return await self._run_db(_sync)

    async def stats(self) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            st = engine_stats(self.settings.db_path, conn=conn)
            manifest_sha = self._read_manifest_sha()
            st["manifest_sha256"] = manifest_sha
            st["manifest_match"] = manifest_sha == st["sha256"] if manifest_sha else None
            return st

        return await self._run_db(_sync)

    async def meta(self) -> dict[str, Any]:
        def _sync_db() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            flag_cur = conn.execute(
                "MATCH (f:Flag) RETURN f.id AS id, f.tool_id AS tool_id, coalesce(f.flag_name, f.name) AS name, f.live_status AS live_status "
                "ORDER BY f.live_status ASC, f.tool_id ASC, name ASC LIMIT 500"
            )
            _, flag_rows = _records_to_dicts(flag_cur)
            scope_cur = conn.execute("MATCH (c:Claim) RETURN DISTINCT c.scope AS scope ORDER BY scope LIMIT 200")
            _, scope_rows = _records_to_dicts(scope_cur)
            return {
                "flags": [
                    {
                        "id": str(r.get("id") or ""),
                        "toolId": str(r.get("tool_id") or ""),
                        "name": str(r.get("name") or r.get("id") or ""),
                        "liveStatus": str(r.get("live_status") or ""),
                    }
                    for r in flag_rows
                    if r.get("id")
                ],
                "scopes": [str(r["scope"]) for r in scope_rows if r.get("scope")],
            }

        def _sync_files() -> tuple[list[dict[str, Any]], dict[str, str]]:
            sample_tasks: list[dict[str, Any]] = []
            if self.settings.seed_bundle_path.exists():
                bundle = json.loads(self.settings.seed_bundle_path.read_text(encoding="utf-8"))
                sample_tasks = [
                    {k: v for k, v in t.items() if k != "embedding"}
                    for t in bundle.get("sample_tasks", [])
                ]
            queries = {
                path.stem: path.read_text(encoding="utf-8").strip()
                for path in sorted(QUERIES_DIR.glob("q*.cypher"))
            }
            return sample_tasks, queries

        db_meta, (sample_tasks, queries) = await asyncio.gather(
            self._run_db(_sync_db),
            run_in_threadpool(_sync_files),
        )
        return {
            **db_meta,
            "sample_tasks": sample_tasks,
            "queries": queries,
        }

    async def recall(
        self,
        *,
        task: str,
        k: int = 6,
        top_seeds: int = 4,
        mode: Literal["hybrid", "fulltext"] = "hybrid",
        fmt: Literal["json", "toon", "wikilinks", "markdown"] = "json",
    ) -> dict[str, Any]:
        q_vec: list[float] | None = None
        if mode == "hybrid":
            q_vec = await run_in_threadpool(embed_query, task)

        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            raw = engine_recall(
                self.settings.db_path,
                task=task,
                k=k,
                top_seeds=top_seeds,
                q_vec=q_vec,
                conn=conn,
                mode=mode,
            )
            skill_meta, _ = self._lookup_maps_on_db_thread()
            payload = to_task_subgraph_payload(raw, skill_meta_by_id=skill_meta)
            trace = make_cypher_record(
                record_id=self.next_record_id(),
                label=f"API {mode.capitalize()} Recall",
                query_name="q01_task_subgraph" if mode == "hybrid" else "q01_fulltext",
                cypher=raw["cypher"],
                params=raw["params"],
                row_count=raw["row_count"],
                elapsed_ms=raw["elapsed_ms"],
                mode="READ",
                execute_ms=raw.get("db_execute_ms"),
            )
            res: dict[str, Any] = {
                "payload": payload,
                "token_budget": raw["token_budget"],
                "grounding_summary": raw.get("grounding_summary"),
                "step_ids": raw["step_ids"],
                "cypher_trace": trace,
            }
            if fmt != "json":
                res["compiled_packet"] = compile_recall_packet(raw, fmt=fmt)
            return res

        return await self._run_db(_sync)

    async def audit(self) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            raw = engine_audit(self.settings.db_path, conn=conn)
            _, step_titles = self._lookup_maps_on_db_thread()
            payload = to_drift_audit_payload(raw, step_title_by_id=step_titles)
            traces = []
            for q_name, q_info in raw.get("queries", {}).items():
                traces.append(
                    make_cypher_record(
                        record_id=self.next_record_id(),
                        label=f"API Audit ({q_name})",
                        query_name=q_name,
                        cypher=q_info["cypher"],
                        params={},
                        row_count=q_info["row_count"],
                        elapsed_ms=q_info["elapsed_ms"],
                        mode="READ",
                    )
                )
            return {
                "payload": payload,
                "summary": raw["summary"],
                "grounding_summary": raw.get("grounding_summary"),
                "cypher_traces": traces,
            }

        return await self._run_db(_sync)

    async def whatif(self, *, flag_id: str) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            raw = engine_whatif(self.settings.db_path, flag_id=flag_id)
            _, step_titles = self._lookup_maps_on_db_thread()
            payload = to_whatif_payload(raw, step_title_by_id=step_titles)
            trace = make_cypher_record(
                record_id=self.next_record_id(),
                label=f"API What-If ({payload['flagName']}) [TX_ROLLBACK]",
                query_name="q05_whatif_flag_deprecation",
                cypher=raw["cypher"],
                params=raw["params"],
                row_count=raw["row_count"],
                elapsed_ms=raw["elapsed_ms"],
                mode="TX_ROLLBACK",
            )
            return {
                "payload": payload,
                "cypher_trace": trace,
            }

        return await self._run_db(_sync)

    async def repair_preview(self, *, flag_id: str) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            raw = engine_preview_whatif_repair(self.settings.db_path, flag_id=flag_id)
            raw["cypher_trace"] = make_cypher_record(
                record_id=self.next_record_id(),
                label=f"API Repair Preview ({raw['flag_name']}) [TX_ROLLBACK]",
                query_name="q02_flag_drift",
                cypher=raw["cypher"],
                params=raw["params"],
                row_count=raw["row_count"],
                elapsed_ms=raw["elapsed_ms"],
                mode="TX_ROLLBACK",
            )
            raw.pop("cypher", None)
            raw.pop("params", None)
            raw.pop("row_count", None)
            return raw

        return await self._run_db(_sync)

    async def bitemporal(self, *, scope: str, as_of: str) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            raw = engine_bitemporal(self.settings.db_path, scope=scope, as_of=as_of, conn=conn)
            claims = to_bitemporal_rows(raw)
            trace = make_cypher_record(
                record_id=self.next_record_id(),
                label=f"API Bi-Temporal Audit ({as_of})",
                query_name="q06_bitemporal_audit",
                cypher=raw["cypher"],
                params=raw["params"],
                row_count=raw["row_count"],
                elapsed_ms=raw["elapsed_ms"],
                mode="READ",
            )
            return {
                "claims": claims,
                "belief_gap_count": raw["belief_gap_count"],
                "cypher_trace": trace,
            }

        return await self._run_db(_sync)

    async def cypher(
        self,
        *,
        cypher: str,
        params: dict[str, Any] | None = None,
        mode: Literal["RUN", "EXPLAIN", "PROFILE"] = "RUN",
    ) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            raw = engine_run_readonly_cypher(
                self.settings.db_path,
                cypher=cypher,
                params=params or {},
                mode=mode,
                max_rows=self.settings.max_cypher_rows,
                conn=conn,
            )
            envelope = to_wire_envelope(raw)
            trace_mode = "READ" if mode == "RUN" else mode
            trace = make_cypher_record(
                record_id=self.next_record_id(),
                label=f"API Console {mode}",
                query_name=f"console_{mode.lower()}",
                cypher=raw["cypher"],
                params=raw["params"],
                row_count=raw["row_count"],
                elapsed_ms=raw["elapsed_ms"],
                mode=trace_mode,
                parse_ms=raw.get("parse_ms"),
                plan_ms=raw.get("plan_ms"),
                execute_ms=raw.get("execute_ms"),
            )
            return {
                "envelope": envelope,
                "guard_blocked": None,
                "cypher_trace": trace,
            }

        return await self._run_db(_sync)

    async def xray(self) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            raw = compute_skill_xray(self.settings.db_path, conn=conn)
            raw["cypher_trace"] = make_cypher_record(
                record_id=self.next_record_id(),
                label="Software Design X-Ray",
                query_name="skill_xray",
                cypher="MATCH (sk:Skill)<-[:IN_SKILL]-(st:Step) ... RETURN skills, patches LIMIT 200",
                params={},
                row_count=len(raw["skills"]),
                elapsed_ms=raw["elapsed_ms"],
                mode="READ",
            )
            return raw

        return await self._run_db(_sync)

    async def diff_skill(self, *, filename: str, markdown: str) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            raw = diff_skill_markdown(
                self.settings.db_path,
                markdown=markdown,
                filename=filename,
                conn=conn,
            )
            raw["cypher_trace"] = make_cypher_record(
                record_id=self.next_record_id(),
                label=f"Graph Diff ({raw['skill_id']})",
                query_name="skill_diff",
                cypher="MATCH (st:Step {skill_id: $sid}) ... RETURN step_diffs, contract_flags LIMIT 500",
                params={"sid": raw["skill_id"]},
                row_count=len(raw["node_diffs"]),
                elapsed_ms=raw["elapsed_ms"],
                mode="READ",
            )
            return raw

        return await self._run_db(_sync)

    async def preflight(self, *, command: str) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            raw = preflight_command(self.settings.db_path, command=command, conn=conn)
            raw["cypher_trace"] = make_cypher_record(
                record_id=self.next_record_id(),
                label=f"Pre-Flight Guard ({raw['verdict']})",
                query_name="q07_preflight_guard",
                cypher=raw["cypher"],
                params=raw["params"],
                row_count=len(raw["findings"]),
                elapsed_ms=raw["elapsed_ms"],
                mode="READ",
            )
            return raw

        return await self._run_db(_sync)

    async def witness(self, *, step_id: str, seed_ids: list[str] | None = None) -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            raw = extract_step_witness(self.settings.db_path, step_id=step_id, seed_ids=seed_ids, conn=conn)
            raw["cypher_trace"] = make_cypher_record(
                record_id=self.next_record_id(),
                label=f"Witness Proof ({step_id})",
                query_name="q08_witness_provenance",
                cypher=raw["cypher"],
                params=raw["params"],
                row_count=1,
                elapsed_ms=raw["elapsed_ms"],
                mode="READ",
            )
            return raw

        return await self._run_db(_sync)

    async def policy_check(self, *, fail_on: Literal["critical", "high", "any"] = "critical") -> dict[str, Any]:
        def _sync() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            return run_policy_check(
                self.settings.db_path,
                manifest_path=self.settings.manifest_path,
                fail_on=fail_on,
                conn=conn,
            )

        return await self._run_db(_sync)

    async def explain(
        self,
        *,
        query_name: str | None = None,
        cypher: str | None = None,
        mode: Literal["explain", "profile"] = "explain",
        params: dict[str, Any] | None = None,
        task: str | None = None,
        flag_id: str | None = None,
        scope: str = "all",
        as_of: str = "2026-11-20T00:00:00Z",
    ) -> dict[str, Any]:
        if query_name is not None:
            vec = (
                await run_in_threadpool(embed_query, task or "Run relate query safely with envelope output")
                if (query_name.startswith("q01") and params is None)
                else None
            )

            def _sync_named() -> dict[str, Any]:
                conn = self._get_conn_on_db_thread()
                effective_params = params
                if effective_params is None and vec is not None:
                    effective_params = {
                        "q_vec": vec,
                        "q_text": sanitize_fulltext_query(task or "Run relate query safely with envelope output"),
                        "k": 8,
                        "top_seeds": 4,
                    }
                res = engine_explain_or_profile(
                    self.settings.db_path,
                    query_name=query_name,
                    mode=mode,
                    params=effective_params,
                    task=task,
                    flag_id=flag_id,
                    scope=scope,
                    as_of=as_of,
                    conn=conn,
                )
                res["cypher_trace"] = make_cypher_record(
                    record_id=self.next_record_id(),
                    label=f"API {mode.upper()} ({res['query_name']})",
                    query_name=res["query_name"],
                    cypher=res["cypher"],
                    params=res["params"],
                    row_count=res["row_count"],
                    elapsed_ms=res["elapsed_ms"],
                    mode=mode.upper(),
                    parse_ms=res.get("parse_ms"),
                    plan_ms=res.get("plan_ms"),
                    execute_ms=res.get("execute_ms"),
                )
                return res

            return await self._run_db(_sync_named)

        assert cypher is not None

        def _sync_custom() -> dict[str, Any]:
            conn = self._get_conn_on_db_thread()
            validate_readonly_cypher(conn, cypher, params or {})
            raw = engine_run_readonly_cypher(
                self.settings.db_path,
                cypher=cypher,
                params=params or {},
                mode=mode.upper(),  # type: ignore[arg-type]
                max_rows=self.settings.max_cypher_rows,
                conn=conn,
            )
            trace = make_cypher_record(
                record_id=self.next_record_id(),
                label=f"API {mode.upper()} Custom",
                query_name=f"custom_{mode}",
                cypher=raw["cypher"],
                params=raw["params"],
                row_count=raw["row_count"],
                elapsed_ms=raw["elapsed_ms"],
                mode=mode.upper(),
                parse_ms=raw.get("parse_ms"),
                plan_ms=raw.get("plan_ms"),
                execute_ms=raw.get("execute_ms"),
            )
            return {
                "mode": mode,
                "query_name": "custom",
                "cypher": raw["cypher"],
                "params": raw["params"],
                "query_type": raw["query_type"],
                "plan": raw["plan"],
                "operators": raw["operators"],
                "parse_ms": raw["parse_ms"],
                "plan_ms": raw["plan_ms"],
                "execute_ms": raw["execute_ms"],
                "elapsed_ms": raw["elapsed_ms"],
                "row_count": raw["row_count"],
                "rows": raw["rows"],
                "cypher_trace": trace,
            }

        return await self._run_db(_sync_custom)

    def _swap_staged_store_on_db_thread(
        self,
        compacted_rl: Path,
        sha256: str,
        staged_json_export: Path,
        seed_bundle: dict[str, Any] | None,
    ) -> None:
        """Atomically replace live .rl store and derived artifacts with backup rollback."""
        db_path = self.settings.db_path
        db_path.parent.mkdir(parents=True, exist_ok=True)
        staged_sibling = db_path.parent / f".{db_path.name}.new"
        backup_rl = db_path.parent / f".{db_path.name}.bak"

        shutil.copy2(compacted_rl, staged_sibling)
        if sha256_file(staged_sibling) != sha256:
            staged_sibling.unlink(missing_ok=True)
            raise RuntimeError("Staged .rl copy SHA-256 verification failed before swap.")

        self._close_conn_on_db_thread()
        if backup_rl.exists():
            backup_rl.unlink()
        if db_path.exists():
            shutil.copy2(db_path, backup_rl)
        old_manifest_text = (
            self.settings.manifest_path.read_text(encoding="utf-8")
            if self.settings.manifest_path.exists()
            else None
        )

        json_export_dir = self.settings.json_export_dir
        json_staging_dir = json_export_dir.parent / f".{json_export_dir.name}.new"
        json_backup_dir = json_export_dir.parent / f".{json_export_dir.name}.bak"
        json_backed_up = False
        json_installed = False
        db_installed = False
        try:
            _remove_path_and_sidecars(db_path)
            os.replace(staged_sibling, db_path)
            db_installed = True
            if sha256_file(db_path) != sha256:
                raise RuntimeError("Post-swap .rl SHA-256 verification failed.")

            _atomic_write_text(self.settings.manifest_path, f"{sha256}\n")

            if json_staging_dir.exists():
                shutil.rmtree(json_staging_dir)
            if json_backup_dir.exists():
                shutil.rmtree(json_backup_dir)
            shutil.copytree(staged_json_export, json_staging_dir)
            if json_export_dir.exists():
                os.replace(json_export_dir, json_backup_dir)
                json_backed_up = True
            os.replace(json_staging_dir, json_export_dir)
            json_installed = True

            self._lookup_maps_on_db_thread()
            if seed_bundle is not None:
                _atomic_write_text(
                    self.settings.seed_bundle_path,
                    json.dumps(seed_bundle, separators=(",", ":"), ensure_ascii=False),
                )
        except BaseException:
            self._close_conn_on_db_thread()
            staged_sibling.unlink(missing_ok=True)
            if json_staging_dir.exists():
                shutil.rmtree(json_staging_dir, ignore_errors=True)
            if json_installed:
                shutil.rmtree(json_export_dir)
            if json_backed_up:
                os.replace(json_backup_dir, json_export_dir)
            if db_installed or backup_rl.exists():
                _remove_path_and_sidecars(db_path)
            if backup_rl.exists():
                os.replace(backup_rl, db_path)
            if old_manifest_text is not None:
                _atomic_write_text(self.settings.manifest_path, old_manifest_text)
            else:
                self.settings.manifest_path.unlink(missing_ok=True)
            raise
        else:
            try:
                backup_rl.unlink(missing_ok=True)
            except OSError:
                # The verified store is already live. Backup cleanup can be retried on the next swap.
                pass
            if json_backed_up:
                shutil.rmtree(json_backup_dir, ignore_errors=True)

    async def _commit_corpus_and_swap(
        self,
        *,
        corpus_file: Path,
        new_text: str,
        staged: dict[str, Any],
        swap_dir: str,
    ) -> None:
        """Persist corpus source and swap staged .rl atomically, restoring corpus_file on failure."""
        def _commit() -> None:
            try:
                previous_text = corpus_file.read_text(encoding="utf-8") if corpus_file.exists() else None
                _atomic_write_text(corpus_file, new_text)
                try:
                    self._swap_staged_store_on_db_thread(
                        staged["compacted_rl"], staged["sha256"], staged["json_export"], staged["seed_bundle"]
                    )
                except BaseException:
                    if previous_text is None:
                        corpus_file.unlink(missing_ok=True)
                    else:
                        _atomic_write_text(corpus_file, previous_text)
                    raise
            finally:
                shutil.rmtree(swap_dir, ignore_errors=True)

        # Keep the ingestion lock held until the worker finishes even if the request is cancelled.
        commit = asyncio.create_task(self._run_db(_commit))
        try:
            await asyncio.shield(commit)
        except asyncio.CancelledError:
            await asyncio.shield(commit)
            raise

    async def ingest_skill(
        self,
        *,
        filename: str,
        markdown: str,
        rebuild_seed_bundle: bool = True,
    ) -> dict[str, Any]:
        parsed = await run_in_threadpool(
            parse_skill_markdown,
            markdown,
            f"data/corpus/skills/{filename}",
        )
        skill_id = parsed["skill"]["id"]
        step_count = len(parsed["steps"])

        async with self._ingest_lock:
            skills_root = (self.settings.corpus_dir / "skills").resolve()
            raw_dest = skills_root / filename
            if raw_dest.is_symlink():
                raise ValueError("Symlink destination is not allowed.")
            dest = raw_dest.resolve()
            if not dest.is_relative_to(skills_root) or dest.parent != skills_root:
                raise ValueError("Path traversal detected in skill filename.")
            if dest.exists():
                raise FileExistsError(f"Skill file '{filename}' already exists.")

            def _stage_build() -> tuple[dict[str, Any], str]:
                with tempfile.TemporaryDirectory(prefix="skillledger_api_ingest_") as tmpdir:
                    tmp_root = Path(tmpdir)
                    corpus_stage = tmp_root / "corpus"
                    shutil.copytree(self.settings.corpus_dir, corpus_stage)
                    staged_dest = corpus_stage / "skills" / filename
                    staged_dest.parent.mkdir(parents=True, exist_ok=True)
                    staged_dest.write_text(markdown, encoding="utf-8")

                    staged = stage_compacted_store(
                        tmp_root,
                        corpus_dir=corpus_stage,
                        include_seed_bundle=rebuild_seed_bundle and self.settings.rebuild_seed_bundle,
                    )
                    # Keep staged outputs alive long enough inside tmpdir? Wait: copy out before tmpdir exits!
                    out_dir = Path(tempfile.mkdtemp(prefix="skillledger_swap_"))
                    rl_out = out_dir / "compacted.rl"
                    json_out = out_dir / "json_export"
                    shutil.copy2(staged["compacted_rl"], rl_out)
                    shutil.copytree(staged["json_export"], json_out)
                    staged["compacted_rl"] = rl_out
                    staged["json_export"] = json_out
                    return staged, str(out_dir)

            staged, swap_dir = await run_in_threadpool(_stage_build)
            await self._commit_corpus_and_swap(
                corpus_file=dest,
                new_text=markdown,
                staged=staged,
                swap_dir=swap_dir,
            )

        return {
            "status": "ingested",
            "skill_id": skill_id,
            "step_count": step_count,
            "filename": filename,
            "sha256": staged["sha256"],
            "stats": staged["stats"],
        }

    async def ingest_trace(self, *, trace_record: dict[str, Any], rebuild_seed_bundle: bool = True) -> dict[str, Any]:
        async with self._ingest_lock:
            def _check_step_and_dup() -> None:
                conn = self._get_conn_on_db_thread()
                st_cur = conn.execute(
                    "MATCH (st:Step {id: $sid}) RETURN st.id AS id LIMIT 1",
                    {"sid": trace_record["step_id"]},
                )
                _, st_rows = _records_to_dicts(st_cur)
                if not st_rows:
                    raise LookupError(f"Step '{trace_record['step_id']}' does not exist in store.")
                tr_cur = conn.execute(
                    "MATCH (tr:TraceRun {id: $tid}) RETURN tr.id AS id LIMIT 1",
                    {"tid": trace_record["id"]},
                )
                _, tr_rows = _records_to_dicts(tr_cur)
                if tr_rows:
                    raise FileExistsError(f"TraceRun '{trace_record['id']}' already exists.")

            await self._run_db(_check_step_and_dup)

            corpus_root = self.settings.corpus_dir.resolve()
            raw_traces = corpus_root / "traces.jsonl"
            if raw_traces.is_symlink():
                raise ValueError("Symlink traces.jsonl destination is not allowed.")
            traces_path = raw_traces.resolve()
            if not traces_path.is_relative_to(corpus_root):
                raise ValueError("Invalid traces.jsonl path.")

            def _stage_trace_build() -> tuple[dict[str, Any], str, str]:
                previous_raw = traces_path.read_text(encoding="utf-8") if traces_path.exists() else ""
                line = json.dumps(trace_record, ensure_ascii=False)
                updated_raw = (previous_raw.rstrip("\r\n") + "\n" if previous_raw.strip() else "") + line + "\n"

                with tempfile.TemporaryDirectory(prefix="skillledger_api_trace_") as tmpdir:
                    tmp_root = Path(tmpdir)
                    corpus_stage = tmp_root / "corpus"
                    shutil.copytree(self.settings.corpus_dir, corpus_stage)
                    (corpus_stage / "traces.jsonl").write_text(updated_raw, encoding="utf-8")

                    staged = stage_compacted_store(
                        tmp_root,
                        corpus_dir=corpus_stage,
                        include_seed_bundle=rebuild_seed_bundle and self.settings.rebuild_seed_bundle,
                    )
                    out_dir = Path(tempfile.mkdtemp(prefix="skillledger_swap_"))
                    rl_out = out_dir / "compacted.rl"
                    json_out = out_dir / "json_export"
                    shutil.copy2(staged["compacted_rl"], rl_out)
                    shutil.copytree(staged["json_export"], json_out)
                    staged["compacted_rl"] = rl_out
                    staged["json_export"] = json_out
                    return staged, str(out_dir), updated_raw

            staged, swap_dir, updated_raw = await run_in_threadpool(_stage_trace_build)
            await self._commit_corpus_and_swap(
                corpus_file=traces_path,
                new_text=updated_raw,
                staged=staged,
                swap_dir=swap_dir,
            )

        return {
            "status": "ingested",
            "trace_id": trace_record["id"],
            "step_id": trace_record["step_id"],
            "sha256": staged["sha256"],
            "stats": staged["stats"],
        }

    def close(self) -> None:
        try:
            fut = self._executor.submit(self._close_conn_on_db_thread)
            fut.result(timeout=5.0)
        finally:
            self._executor.shutdown(wait=True)
