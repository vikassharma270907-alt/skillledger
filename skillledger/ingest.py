"""Build the compacted Relate v1.6.0 .rl database, JSON snapshot, MANIFEST.sha256, and web seed_bundle.json."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import relate
import yaml

from skillledger import DEFAULT_DB_PATH, QUERIES_DIR, REPO_ROOT, SCHEMA_PATH
from skillledger.embedder import EMBEDDING_DIM, MODEL_NAME, embed_texts, estimate_tokens
from skillledger.engine import sha256_file

CORPUS_DIR = REPO_ROOT / "data" / "corpus"
TOOLS_JSON = CORPUS_DIR / "tools.json"
SKILLS_DIR = CORPUS_DIR / "skills"
TRACES_JSONL = CORPUS_DIR / "traces.jsonl"
EVAL_TASKS_JSON = REPO_ROOT / "benchmarks" / "eval_tasks.json"
MANIFEST_PATH = REPO_ROOT / "data" / "MANIFEST.sha256"
JSON_EXPORT_DIR = REPO_ROOT / "data" / "json_export"
SEED_BUNDLE_PATH = REPO_ROOT / "web" / "public" / "seed_bundle.json"

STEP_HEADER_RE = re.compile(r"^##\s+Step:\s+(\S+)\s*$")


class _NoAliasSafeLoader(yaml.SafeLoader):
    """YAML SafeLoader rejecting anchor/alias expansion bombs."""


def _reject_yaml_alias(loader: Any, node: Any = None) -> Any:
    raise yaml.YAMLError("YAML aliases are disabled for security.")


_NoAliasSafeLoader.compose_node = lambda self, parent, index: (  # type: ignore[method-assign]
    _reject_yaml_alias(self)
    if isinstance(self.peek_event(), yaml.AliasEvent)
    else yaml.SafeLoader.compose_node(self, parent, index)
)


def _safe_load_yaml(text: str) -> Any:
    return yaml.load(text, Loader=_NoAliasSafeLoader)


def find_relate_exe() -> str:
    """Resolve Relate v1.6.0 CLI binary path."""
    on_path = shutil.which("relate")
    if on_path:
        return on_path
    for candidate in (
        Path.home() / ".local" / "bin" / "relate",
        Path("/usr/local/bin/relate"),
        Path(os.path.expandvars(r"%LOCALAPPDATA%\Programs\relate\relate.exe")),
    ):
        if candidate.exists():
            return str(candidate)
    raise FileNotFoundError("relate CLI binary not found on PATH, ~/.local/bin/relate, or %LOCALAPPDATA%\\Programs\\relate\\relate.exe")


def load_schema_statements() -> list[str]:
    """Parse schema.cypher into individual executable DDL statements."""
    raw = SCHEMA_PATH.read_text(encoding="utf-8")
    statements: list[str] = []
    for chunk in raw.split(";"):
        lines = [line for line in chunk.splitlines() if not line.strip().startswith("//")]
        stmt = "\n".join(lines).strip()
        if stmt:
            statements.append(stmt)
    return statements


def _extract_markdown_section(lines: list[str], heading: str) -> str:
    """Extract text between `### <heading>` and the next `### ` heading (or EOF)."""
    target = f"### {heading}".lower()
    in_section = False
    collected: list[str] = []
    for line in lines:
        stripped = line.strip()
        if stripped.lower() == target:
            in_section = True
            continue
        if in_section:
            if stripped.startswith("### "):
                break
            collected.append(line)
    return "\n".join(collected).strip()


def _require_str(val: Any, field: str) -> str:
    if not isinstance(val, str) or not val.strip():
        raise ValueError(f"Field '{field}' must be a non-empty string.")
    return val


def _find_flag_line_no(
    file_lines: list[str],
    section_start_idx: int,
    section_end_idx: int,
    yaml_end_idx: int,
    documented_syntax: str,
) -> int:
    """Find 1-based line number of documented_syntax within the step's markdown section using token boundaries."""
    needle = documented_syntax.strip()
    if needle:
        left_b = r"(?<![A-Za-z0-9_=-])" if (needle[0].isalnum() or needle[0] == "-") else ""
        right_b = r"(?![A-Za-z0-9_=-])" if (needle[-1].isalnum() or needle[-1] == "-") else ""
        pattern = re.compile(f"{left_b}{re.escape(needle)}{right_b}")
        for idx in range(yaml_end_idx + 1, section_end_idx):
            if pattern.search(file_lines[idx]):
                return idx + 1
        for idx in range(section_start_idx, section_end_idx):
            if pattern.search(file_lines[idx]):
                return idx + 1
    return section_start_idx + 1


def parse_skill_markdown(
    raw: str,
    rel_source: str,
    seen_examples: set[str] | None = None,
    seen_claims: set[str] | None = None,
) -> dict[str, Any]:
    """Parse and validate a single Skill Markdown file into typed skill/step/edge records."""
    lines = raw.splitlines()
    if not lines or lines[0].strip() != "---":
        raise ValueError(f"Missing YAML frontmatter in {rel_source}")
    fm_end = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            fm_end = idx
            break
    if fm_end is None:
        raise ValueError(f"Unterminated YAML frontmatter in {rel_source}")

    try:
        fm = _safe_load_yaml("\n".join(lines[1:fm_end])) or {}
    except yaml.YAMLError as exc:
        raise ValueError(f"Invalid YAML frontmatter in {rel_source}: {exc}") from exc
    if not isinstance(fm, dict) or not isinstance(fm.get("id"), str) or not fm["id"].strip() or not isinstance(fm.get("name"), str) or not fm["name"].strip():
        raise ValueError(f"Skill frontmatter in {rel_source} must define non-empty string 'id' and 'name'.")

    skill_id = fm["id"].strip()
    skill_record = {
        "id": skill_id,
        "name": fm["name"].strip(),
        "version": str(fm.get("version") or "1.0"),
        "domain": str(fm.get("domain") or "general"),
        "source_file": rel_source,
        "summary": str(fm.get("summary") or ""),
        "total_tokens": estimate_tokens(raw),
        "status": str(fm.get("status") or "active"),
        "updated_at": str(fm.get("updated_at") or "2026-12-01T00:00:00Z"),
    }

    local_examples = seen_examples if seen_examples is not None else set()
    local_claims = seen_claims if seen_claims is not None else set()

    steps: list[dict[str, Any]] = []
    examples: list[dict[str, Any]] = []
    claims: list[dict[str, Any]] = []
    has_step: list[dict[str, Any]] = []
    depends_on: list[dict[str, Any]] = []
    uses_tool: list[dict[str, Any]] = []
    requires_flag: list[dict[str, Any]] = []
    exemplified_by: list[dict[str, Any]] = []
    asserts_edges: list[dict[str, Any]] = []
    supersedes_edges: list[dict[str, Any]] = []
    conflicts_with: list[dict[str, Any]] = []
    step_embed_texts: list[str] = []

    step_starts: list[tuple[int, str]] = []
    for idx in range(fm_end + 1, len(lines)):
        m = STEP_HEADER_RE.match(lines[idx].strip())
        if m:
            step_starts.append((idx, m.group(1)))

    if not step_starts:
        raise ValueError(f"Skill {rel_source} must contain at least one '## Step: <id>' section.")

    for pos, (sec_start, header_step_id) in enumerate(step_starts):
        sec_end = step_starts[pos + 1][0] if pos + 1 < len(step_starts) else len(lines)
        sec_lines = lines[sec_start:sec_end]

        yaml_start_rel = None
        yaml_end_rel = None
        for r_idx, line in enumerate(sec_lines):
            if yaml_start_rel is None and line.strip().startswith("```yaml"):
                yaml_start_rel = r_idx
            elif yaml_start_rel is not None and line.strip() == "```":
                yaml_end_rel = r_idx
                break
        if yaml_start_rel is None or yaml_end_rel is None:
            raise ValueError(f"Missing ```yaml block in {rel_source} step {header_step_id}")

        try:
            meta = _safe_load_yaml("\n".join(sec_lines[yaml_start_rel + 1 : yaml_end_rel])) or {}
        except yaml.YAMLError as exc:
            raise ValueError(f"Invalid YAML in {rel_source} step {header_step_id}: {exc}") from exc
        if not isinstance(meta, dict) or not isinstance(meta.get("title"), str) or not meta["title"].strip() or not isinstance(meta.get("kind"), str) or not meta["kind"].strip():
            raise ValueError(f"Step {header_step_id} in {rel_source} must define non-empty string 'title' and 'kind'.")

        try:
            raw_step_id = meta.get("id")
            if raw_step_id is not None and (not isinstance(raw_step_id, str) or not raw_step_id.strip()):
                raise ValueError("Step 'id' must be a non-empty string.")
            step_id = raw_step_id.strip() if isinstance(raw_step_id, str) else header_step_id
            body_lines = sec_lines[yaml_end_rel + 1 :]
            instruction = _extract_markdown_section(body_lines, "Instruction")
            done_criteria = _extract_markdown_section(body_lines, "Done Criteria")
            step_section_text = "\n".join(sec_lines)
            token_cost = estimate_tokens(step_section_text)

            step_record = {
                "id": step_id,
                "skill_id": skill_id,
                "title": meta["title"].strip(),
                "kind": meta["kind"].strip(),
                "order": int(meta.get("order") or 0),
                "instruction": instruction,
                "done_criteria": done_criteria,
                "expect_status": str(meta.get("expect_status") or "PASS"),
                "token_cost": token_cost,
                "deprecated": bool(meta.get("deprecated", False)),
            }
            steps.append(step_record)
            step_embed_texts.append(f"{skill_record['name']} | {step_record['title']} | {instruction} | {done_criteria}")
            has_step.append({"skill_id": skill_id, "step_id": step_id, "order": step_record["order"]})

            for dep in meta.get("depends_on") or []:
                if not isinstance(dep, dict):
                    raise ValueError("depends_on entry must be a mapping.")
                depends_on.append(
                    {
                        "from_step_id": step_id,
                        "to_step_id": _require_str(dep.get("step_id"), "depends_on[].step_id"),
                        "kind": dep.get("kind") or "prerequisite",
                        "reason": dep.get("reason") or "",
                    }
                )

            for ut in meta.get("uses_tools") or []:
                if not isinstance(ut, dict):
                    raise ValueError("uses_tools entry must be a mapping.")
                uses_tool.append(
                    {
                        "step_id": step_id,
                        "tool_id": _require_str(ut.get("tool_id"), "uses_tools[].tool_id"),
                        "role": ut.get("role") or "primary",
                    }
                )

            for rf in meta.get("requires_flags") or []:
                if not isinstance(rf, dict):
                    raise ValueError("requires_flags entry must be a mapping.")
                doc_syn = _require_str(rf.get("documented_syntax"), "requires_flags[].documented_syntax")
                line_no = _find_flag_line_no(
                    lines,
                    section_start_idx=sec_start,
                    section_end_idx=sec_end,
                    yaml_end_idx=sec_start + yaml_end_rel,
                    documented_syntax=doc_syn,
                )
                requires_flag.append(
                    {
                        "step_id": step_id,
                        "flag_id": _require_str(rf.get("flag_id"), "requires_flags[].flag_id"),
                        "documented_syntax": doc_syn,
                        "line_no": int(line_no),
                    }
                )

            for ex in meta.get("examples") or []:
                if not isinstance(ex, dict):
                    raise ValueError("examples entry must be a mapping.")
                ex_id = _require_str(ex.get("id"), "examples[].id")
                if ex_id not in local_examples:
                    local_examples.add(ex_id)
                    cmd = ex.get("command") or ""
                    out = ex.get("expected_output") or ""
                    examples.append(
                        {
                            "id": ex_id,
                            "title": ex.get("title") or ex_id,
                            "command": cmd,
                            "expected_output": out,
                            "exit_code": int(ex.get("exit_code", 0)),
                            "verified_at": str(ex.get("verified_at") or "2026-12-01T00:00:00Z"),
                            "token_cost": estimate_tokens(f"{cmd}\n{out}"),
                        }
                    )
                exemplified_by.append({"step_id": step_id, "example_id": ex_id})

            for cl in meta.get("claims") or []:
                if not isinstance(cl, dict):
                    raise ValueError("claims entry must be a mapping.")
                cid = _require_str(cl.get("id"), "claims[].id")
                if cid not in local_claims:
                    local_claims.add(cid)
                    claims.append(
                        {
                            "id": cid,
                            "text": _require_str(cl.get("text"), "claims[].text"),
                            "scope": _require_str(cl.get("scope"), "claims[].scope"),
                            "valid_from": _require_str(str(cl.get("valid_from") or ""), "claims[].valid_from"),
                            "valid_to": str(cl["valid_to"]) if cl.get("valid_to") else None,
                            "recorded_at": _require_str(str(cl.get("recorded_at") or ""), "claims[].recorded_at"),
                            "closed_at": str(cl["closed_at"]) if cl.get("closed_at") else None,
                            "grounding_score": float(cl.get("grounding_score", 0.5)),
                        }
                    )
                asserts_edges.append({"step_id": step_id, "claim_id": cid})
                for sup in cl.get("supersedes") or []:
                    if not isinstance(sup, dict):
                        raise ValueError("supersedes entry must be a mapping.")
                    supersedes_edges.append(
                        {
                            "newer_claim_id": cid,
                            "older_claim_id": _require_str(sup.get("claim_id"), "supersedes[].claim_id"),
                            "at": _require_str(str(sup.get("at") or ""), "supersedes[].at"),
                        }
                    )

            for cw in meta.get("conflicts_with") or []:
                if not isinstance(cw, dict):
                    raise ValueError("conflicts_with entry must be a mapping.")
                conflicts_with.append(
                    {
                        "from_step_id": step_id,
                        "to_step_id": _require_str(cw.get("step_id"), "conflicts_with[].step_id"),
                        "reason": cw.get("reason") or "",
                        "severity": cw.get("severity") or "medium",
                    }
                )
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            raise ValueError(f"Malformed step metadata in {rel_source} step {header_step_id}: {exc}") from exc

    return {
        "skill": skill_record,
        "steps": steps,
        "examples": examples,
        "claims": claims,
        "has_step": has_step,
        "depends_on": depends_on,
        "uses_tool": uses_tool,
        "requires_flag": requires_flag,
        "exemplified_by": exemplified_by,
        "asserts": asserts_edges,
        "supersedes": supersedes_edges,
        "conflicts_with": conflicts_with,
        "step_embed_texts": step_embed_texts,
    }


def parse_corpus(corpus_dir: Path = CORPUS_DIR, repo_root: Path = REPO_ROOT) -> dict[str, Any]:
    """Deterministically parse tools.json, skills/*.md, and traces.jsonl into typed node/edge records."""
    tools_json = corpus_dir / "tools.json"
    skills_dir = corpus_dir / "skills"
    traces_jsonl = corpus_dir / "traces.jsonl"

    tools_payload = json.loads(tools_json.read_text(encoding="utf-8"))
    tools: list[dict[str, Any]] = []
    flags: list[dict[str, Any]] = []
    has_flag: list[dict[str, Any]] = []

    for t in tools_payload.get("tools", []):
        tools.append(
            {
                "id": t["id"],
                "binary": t["binary"],
                "subcommand": t.get("subcommand") or "",
                "live_status": t.get("live_status", "active"),
                "schema_version": str(t.get("schema_version") or tools_payload.get("schema_version") or "1.0"),
                "summary": t.get("summary") or "",
            }
        )
        for f in t.get("flags", []):
            flags.append(
                {
                    "id": f["id"],
                    "tool_id": f.get("tool_id") or t["id"],
                    "name": f["name"],
                    "short_name": f.get("short_name"),
                    "value_type": f.get("value_type") or "str",
                    "syntax": f.get("syntax") or f["name"],
                    "required": bool(f.get("required", False)),
                    "live_status": f.get("live_status", "active"),
                    "deprecated_since": f.get("deprecated_since"),
                    "replacement_flag": f.get("replacement_flag"),
                }
            )
            has_flag.append({"tool_id": t["id"], "flag_id": f["id"]})

    skills: list[dict[str, Any]] = []
    steps: list[dict[str, Any]] = []
    examples: list[dict[str, Any]] = []
    claims: list[dict[str, Any]] = []

    has_step: list[dict[str, Any]] = []
    depends_on: list[dict[str, Any]] = []
    uses_tool: list[dict[str, Any]] = []
    requires_flag: list[dict[str, Any]] = []
    exemplified_by: list[dict[str, Any]] = []
    asserts_edges: list[dict[str, Any]] = []
    supersedes_edges: list[dict[str, Any]] = []
    conflicts_with: list[dict[str, Any]] = []

    seen_examples: set[str] = set()
    seen_claims: set[str] = set()
    step_embed_texts: list[str] = []

    seen_skills: set[str] = set()
    seen_steps: set[str] = set()
    for md_path in sorted(skills_dir.glob("*.md")):
        raw = md_path.read_text(encoding="utf-8")
        try:
            rel_source = md_path.relative_to(repo_root).as_posix()
            if not rel_source.startswith("data/"):
                rel_source = f"data/corpus/skills/{md_path.name}"
        except ValueError:
            rel_source = f"data/corpus/skills/{md_path.name}"
        parsed = parse_skill_markdown(
            raw,
            rel_source=rel_source,
            seen_examples=seen_examples,
            seen_claims=seen_claims,
        )
        sk_id = parsed["skill"]["id"]
        if sk_id in seen_skills:
            raise FileExistsError(f"Duplicate skill id '{sk_id}' across corpus files.")
        seen_skills.add(sk_id)
        for st in parsed["steps"]:
            if st["id"] in seen_steps:
                raise FileExistsError(f"Duplicate step id '{st['id']}' across corpus files.")
            seen_steps.add(st["id"])
        skills.append(parsed["skill"])
        steps.extend(parsed["steps"])
        examples.extend(parsed["examples"])
        claims.extend(parsed["claims"])
        has_step.extend(parsed["has_step"])
        depends_on.extend(parsed["depends_on"])
        uses_tool.extend(parsed["uses_tool"])
        requires_flag.extend(parsed["requires_flag"])
        exemplified_by.extend(parsed["exemplified_by"])
        asserts_edges.extend(parsed["asserts"])
        supersedes_edges.extend(parsed["supersedes"])
        conflicts_with.extend(parsed["conflicts_with"])
        step_embed_texts.extend(parsed["step_embed_texts"])

    traces: list[dict[str, Any]] = []
    grounded_in: list[dict[str, Any]] = []
    for line_no, line in enumerate(traces_jsonl.read_text(encoding="utf-8").splitlines(), start=1):
        s = line.strip()
        if not s:
            continue
        try:
            rec = json.loads(s)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid JSON in {traces_jsonl} line {line_no}: {exc}") from exc
        if not isinstance(rec, dict):
            raise ValueError(f"Trace record in {traces_jsonl} line {line_no} must be a JSON object.")
        for req_key in ("id", "step_id", "observed_status"):
            if not isinstance(rec.get(req_key), str) or not rec[req_key].strip():
                raise ValueError(
                    f"Trace record in {traces_jsonl} line {line_no} missing non-empty string '{req_key}'."
                )
        traces.append(
            {
                "id": rec["id"],
                "session_id": rec.get("session_id") or "sess-default",
                "executed_at": str(rec.get("executed_at") or "2026-12-01T00:00:00Z"),
                "tool_id": rec.get("tool_id") or "",
                "command": rec.get("command") or "",
                "observed_status": rec["observed_status"],
                "exit_code": int(rec.get("exit_code", 0)),
                "error_code": rec.get("error_code"),
                "notes": rec.get("notes") or "",
            }
        )
        grounded_in.append(
            {
                "step_id": rec["step_id"],
                "trace_id": rec["id"],
                "weight": float(rec.get("weight", 1.0)),
                "verified_at": str(rec.get("verified_at") or rec.get("executed_at") or "2026-12-01T00:00:00Z"),
            }
        )

    skill_ids = {s["id"] for s in skills}
    step_ids = {s["id"] for s in steps}
    tool_ids = {t["id"] for t in tools}
    flag_ids = {f["id"] for f in flags}
    example_ids = {e["id"] for e in examples}
    claim_ids = {c["id"] for c in claims}
    trace_ids = {tr["id"] for tr in traces}

    ref_checks: list[tuple[str, list[dict[str, Any]], str, set[str], str, set[str]]] = [
        ("has_step", has_step, "skill_id", skill_ids, "step_id", step_ids),
        ("depends_on", depends_on, "from_step_id", step_ids, "to_step_id", step_ids),
        ("uses_tool", uses_tool, "step_id", step_ids, "tool_id", tool_ids),
        ("requires_flag", requires_flag, "step_id", step_ids, "flag_id", flag_ids),
        ("exemplified_by", exemplified_by, "step_id", step_ids, "example_id", example_ids),
        ("grounded_in", grounded_in, "step_id", step_ids, "trace_id", trace_ids),
        ("asserts", asserts_edges, "step_id", step_ids, "claim_id", claim_ids),
        ("supersedes", supersedes_edges, "newer_claim_id", claim_ids, "older_claim_id", claim_ids),
        ("conflicts_with", conflicts_with, "from_step_id", step_ids, "to_step_id", step_ids),
    ]
    for rel_name, rows, src_key, src_known, dst_key, dst_known in ref_checks:
        for row in rows:
            src_val = row.get(src_key)
            dst_val = row.get(dst_key)
            if src_val not in src_known:
                raise ValueError(
                    f"Dangling reference in {rel_name}: unknown {src_key} '{src_val}' (target {dst_key}='{dst_val}')."
                )
            if dst_val not in dst_known:
                raise ValueError(
                    f"Dangling reference in {rel_name}: unknown {dst_key} '{dst_val}' (source {src_key}='{src_val}')."
                )

    # Compute local 384-d embeddings for all :Step nodes
    embeddings = embed_texts(step_embed_texts, decimals=None)
    for step_rec, emb in zip(steps, embeddings):
        step_rec["embedding"] = emb

    return {
        "nodes": {
            "skills": skills,
            "steps": steps,
            "tools": tools,
            "flags": flags,
            "examples": examples,
            "claims": claims,
            "traces": traces,
        },
        "relationships": {
            "has_step": has_step,
            "depends_on": depends_on,
            "uses_tool": uses_tool,
            "requires_flag": requires_flag,
            "has_flag": has_flag,
            "exemplified_by": exemplified_by,
            "grounded_in": grounded_in,
            "asserts": asserts_edges,
            "supersedes": supersedes_edges,
            "conflicts_with": conflicts_with,
        },
    }


def _remove_path_and_sidecars(path: Path) -> None:
    """Remove a .rl file or directory plus any Relate WAL/lock sidecars."""
    if path.is_dir():
        shutil.rmtree(path)
    elif path.exists():
        path.unlink()
    for suffix in (".wal", "-wal", ".lock", "-shm"):
        sidecar = Path(str(path) + suffix)
        if sidecar.exists():
            if sidecar.is_dir():
                shutil.rmtree(sidecar)
            else:
                sidecar.unlink()


def stage_compacted_store(
    staging_dir: Path,
    corpus_dir: Path = CORPUS_DIR,
    eval_tasks_path: Path = EVAL_TASKS_JSON,
    include_seed_bundle: bool = True,
) -> dict[str, Any]:
    """Ingest corpus into a unique staging dir and compact via `relate clone` without touching live store."""
    corpus = parse_corpus(corpus_dir=corpus_dir)
    nodes = corpus["nodes"]
    rels = corpus["relationships"]
    schema_ddl = load_schema_statements()

    tmp_build = staging_dir / "tmp_build.rl"
    compacted_rl = staging_dir / "compacted.rl"
    _remove_path_and_sidecars(tmp_build)
    _remove_path_and_sidecars(compacted_rl)

    conn = relate.connect(str(tmp_build))
    try:
        for stmt in schema_ddl:
            conn.execute(stmt)

        conn.autocommit = False
        conn.execute(
            """
            UNWIND $rows AS r
            CREATE (:Skill {
              id: r.id, name: r.name, version: r.version, domain: r.domain,
              source_file: r.source_file, summary: r.summary,
              total_tokens: r.total_tokens, status: r.status, updated_at: r.updated_at
            })
            """,
            {"rows": nodes["skills"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            CREATE (:Tool {
              id: r.id, name: r.id, binary: r.binary, subcommand: r.subcommand,
              live_status: r.live_status, schema_version: r.schema_version, summary: r.summary
            })
            """,
            {"rows": nodes["tools"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            CREATE (:Flag {
              id: r.id, name: r.id, flag_name: r.name, tool_id: r.tool_id, short_name: r.short_name,
              value_type: r.value_type, syntax: r.syntax, required: r.required,
              live_status: r.live_status, deprecated_since: r.deprecated_since,
              replacement_flag: r.replacement_flag
            })
            """,
            {"rows": nodes["flags"]},
        )
        conn.execute(
            f"""
            UNWIND $rows AS r
            CREATE (:Step {{
              id: r.id, name: r.id, skill_id: r.skill_id, title: r.title, kind: r.kind,
              order: r.order, instruction: r.instruction, done_criteria: r.done_criteria,
              expect_status: r.expect_status, token_cost: r.token_cost,
              deprecated: r.deprecated, embedding: vector(r.embedding, {EMBEDDING_DIM}, FLOAT32)
            }})
            """,
            {"rows": nodes["steps"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            CREATE (:Example {
              id: r.id, name: r.id, title: r.title, command: r.command, expected_output: r.expected_output,
              exit_code: r.exit_code, verified_at: r.verified_at, token_cost: r.token_cost
            })
            """,
            {"rows": nodes["examples"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            CREATE (:Claim {
              id: r.id, name: r.id, text: r.text, scope: r.scope, valid_from: r.valid_from,
              valid_to: r.valid_to, recorded_at: r.recorded_at, closed_at: r.closed_at,
              grounding_score: r.grounding_score
            })
            """,
            {"rows": nodes["claims"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            CREATE (:TraceRun {
              id: r.id, name: r.id, session_id: r.session_id, executed_at: r.executed_at,
              tool_id: r.tool_id, command: r.command, observed_status: r.observed_status,
              exit_code: r.exit_code, error_code: r.error_code, notes: r.notes
            })
            """,
            {"rows": nodes["traces"]},
        )

        # Relationships
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (s:Skill {id: r.skill_id}), (st:Step {id: r.step_id})
            CREATE (s)-[:HAS_STEP {order: r.order}]->(st)
            """,
            {"rows": rels["has_step"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (t:Tool {id: r.tool_id}), (f:Flag {id: r.flag_id})
            CREATE (t)-[:HAS_FLAG]->(f)
            """,
            {"rows": rels["has_flag"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (a:Step {id: r.from_step_id}), (b:Step {id: r.to_step_id})
            CREATE (a)-[:DEPENDS_ON {kind: r.kind, reason: r.reason}]->(b)
            """,
            {"rows": rels["depends_on"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (st:Step {id: r.step_id}), (t:Tool {id: r.tool_id})
            CREATE (st)-[:USES_TOOL {role: r.role}]->(t)
            """,
            {"rows": rels["uses_tool"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (st:Step {id: r.step_id}), (f:Flag {id: r.flag_id})
            CREATE (st)-[:REQUIRES_FLAG {documented_syntax: r.documented_syntax, line_no: r.line_no}]->(f)
            """,
            {"rows": rels["requires_flag"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (st:Step {id: r.step_id}), (ex:Example {id: r.example_id})
            CREATE (st)-[:EXEMPLIFIED_BY]->(ex)
            """,
            {"rows": rels["exemplified_by"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (st:Step {id: r.step_id}), (tr:TraceRun {id: r.trace_id})
            CREATE (st)-[:GROUNDED_IN {weight: r.weight, verified_at: r.verified_at}]->(tr)
            """,
            {"rows": rels["grounded_in"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (st:Step {id: r.step_id}), (c:Claim {id: r.claim_id})
            CREATE (st)-[:ASSERTS]->(c)
            """,
            {"rows": rels["asserts"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (newer:Claim {id: r.newer_claim_id}), (older:Claim {id: r.older_claim_id})
            CREATE (newer)-[:SUPERSEDES {at: r.at}]->(older)
            """,
            {"rows": rels["supersedes"]},
        )
        conn.execute(
            """
            UNWIND $rows AS r
            MATCH (a:Step {id: r.from_step_id}), (b:Step {id: r.to_step_id})
            CREATE (a)-[:CONFLICTS_WITH {reason: r.reason, severity: r.severity}]->(b)
            """,
            {"rows": rels["conflicts_with"]},
        )
        conn.commit()
    finally:
        conn.close()

    relate_exe = find_relate_exe()
    clone_res = subprocess.run(
        [relate_exe, "clone", str(tmp_build), str(compacted_rl)],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if clone_res.returncode != 0:
        raise RuntimeError(f"relate clone failed ({clone_res.returncode}): {clone_res.stderr}")
    _remove_path_and_sidecars(tmp_build)

    corpus_sha256 = sha256_file(compacted_rl)

    info_res = subprocess.run(
        [relate_exe, "info", "--database", str(compacted_rl), "--json"],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if info_res.returncode != 0:
        raise RuntimeError(f"relate info failed ({info_res.returncode}): {info_res.stderr}")

    staged_json_export = staging_dir / "json_export"
    _remove_path_and_sidecars(staged_json_export)
    export_res = subprocess.run(
        [relate_exe, "clone", "--to-snapshot-format", "json", str(compacted_rl), str(staged_json_export)],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if export_res.returncode != 0:
        raise RuntimeError(f"relate clone json export failed ({export_res.returncode}): {export_res.stderr}")

    node_counts = {
        "Skill": len(nodes["skills"]),
        "Step": len(nodes["steps"]),
        "Tool": len(nodes["tools"]),
        "Flag": len(nodes["flags"]),
        "Example": len(nodes["examples"]),
        "Claim": len(nodes["claims"]),
        "TraceRun": len(nodes["traces"]),
    }
    rel_counts = {
        "HAS_STEP": len(rels["has_step"]),
        "DEPENDS_ON": len(rels["depends_on"]),
        "USES_TOOL": len(rels["uses_tool"]),
        "REQUIRES_FLAG": len(rels["requires_flag"]),
        "HAS_FLAG": len(rels["has_flag"]),
        "EXEMPLIFIED_BY": len(rels["exemplified_by"]),
        "GROUNDED_IN": len(rels["grounded_in"]),
        "ASSERTS": len(rels["asserts"]),
        "SUPERSEDES": len(rels["supersedes"]),
        "CONFLICTS_WITH": len(rels["conflicts_with"]),
    }
    total_flat_tokens = sum(int(s["total_tokens"]) for s in nodes["skills"])
    stats_payload = {
        "nodes": node_counts,
        "relationships": rel_counts,
        "total_nodes": sum(node_counts.values()),
        "total_relationships": sum(rel_counts.values()),
        "total_flat_tokens": total_flat_tokens,
    }

    seed_bundle: dict[str, Any] | None = None
    if include_seed_bundle:
        eval_payload = json.loads(eval_tasks_path.read_text(encoding="utf-8"))
        eval_tasks = eval_payload.get("tasks", [])
        eval_vecs = embed_texts([t["query"] for t in eval_tasks], decimals=5)
        eval_query_vectors = {t["id"]: vec for t, vec in zip(eval_tasks, eval_vecs)}

        sample_indices = [0, 3, 6, 9, 12, 15, 18, 21, 24, 25, 27, 29]
        sample_tasks: list[dict[str, Any]] = []
        seen_sample_ids: set[str] = set()
        for idx in sample_indices:
            if idx < len(eval_tasks):
                t = eval_tasks[idx]
                seen_sample_ids.add(t["id"])
                sample_tasks.append(
                    {
                        "id": t["id"],
                        "query": t["query"],
                        "target_skill_id": t["target_skill_id"],
                        "embedding": eval_query_vectors[t["id"]],
                    }
                )
        for t in eval_tasks:
            if len(sample_tasks) >= 12:
                break
            if t["id"] not in seen_sample_ids:
                seen_sample_ids.add(t["id"])
                sample_tasks.append(
                    {
                        "id": t["id"],
                        "query": t["query"],
                        "target_skill_id": t["target_skill_id"],
                        "embedding": eval_query_vectors[t["id"]],
                    }
                )

        compact_steps = []
        for st in nodes["steps"]:
            st_copy = dict(st)
            st_copy["embedding"] = [round(float(x), 5) for x in st["embedding"]]
            compact_steps.append(st_copy)
        compact_nodes = dict(nodes)
        compact_nodes["steps"] = compact_steps

        queries = {
            path.stem: path.read_text(encoding="utf-8").strip()
            for path in sorted(QUERIES_DIR.glob("q*.cypher"))
        }

        seed_bundle = {
            "version": "1.0",
            "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "embedding_model": MODEL_NAME,
            "dimensions": EMBEDDING_DIM,
            "corpus_sha256": corpus_sha256,
            "stats": stats_payload,
            "schema_ddl": schema_ddl,
            "nodes": compact_nodes,
            "relationships": rels,
            "queries": queries,
            "sample_tasks": sample_tasks,
        }

    return {
        "compacted_rl": compacted_rl,
        "sha256": corpus_sha256,
        "json_export": staged_json_export,
        "seed_bundle": seed_bundle,
        "stats": stats_payload,
        "relate_info": json.loads(info_res.stdout) if info_res.stdout.strip().startswith("{") else info_res.stdout.strip(),
    }


def build_store(
    db_path: Path = DEFAULT_DB_PATH,
    corpus_dir: Path = CORPUS_DIR,
    manifest_path: Path = MANIFEST_PATH,
    json_export_dir: Path = JSON_EXPORT_DIR,
    seed_bundle_path: Path = SEED_BUNDLE_PATH,
    include_seed_bundle: bool = True,
) -> dict[str, Any]:
    """Ingest corpus in an isolated temp dir, compact into db_path, write MANIFEST, JSON export, and seed_bundle.json."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="skillledger_build_") as tmpdir:
        staged = stage_compacted_store(
            staging_dir=Path(tmpdir),
            corpus_dir=corpus_dir,
            include_seed_bundle=include_seed_bundle,
        )
        _remove_path_and_sidecars(db_path)
        shutil.copy2(staged["compacted_rl"], db_path)
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(f"{staged['sha256']}\n", encoding="utf-8")

        _remove_path_and_sidecars(json_export_dir)
        shutil.copytree(staged["json_export"], json_export_dir)

        if include_seed_bundle and staged["seed_bundle"] is not None:
            seed_bundle_path.parent.mkdir(parents=True, exist_ok=True)
            seed_bundle_path.write_text(
                json.dumps(staged["seed_bundle"], separators=(",", ":"), ensure_ascii=False),
                encoding="utf-8",
            )

    return {
        "database": str(db_path),
        "sha256": staged["sha256"],
        "manifest": str(manifest_path),
        "json_export": str(json_export_dir),
        "seed_bundle": str(seed_bundle_path) if include_seed_bundle else None,
        "stats": staged["stats"],
        "relate_info": staged["relate_info"],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ingest SkillLedger corpus into compacted Relate .rl store.")
    parser.add_argument("--database", type=Path, default=DEFAULT_DB_PATH)
    args = parser.parse_args(argv)
    summary = build_store(args.database)
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
