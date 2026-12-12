"""Render live audit results as a reproducible Markdown brief."""

import json
import shlex
from pathlib import Path

from skillledger.engine import audit, sha256_file


def provenance_brief(db_path: Path) -> str:
    digest = sha256_file(db_path)
    findings = audit(db_path)
    if sha256_file(db_path) != digest:
        raise RuntimeError("The store changed while the provenance brief was being generated")

    lines = ["# SkillLedger Provenance Brief", "", f"Store SHA-256: `{digest}`"]
    sections = (
        ("Flag drift", "flag_drift"),
        ("Undocumented required flags", "undocumented_required_flags"),
        ("Trace contradictions", "contradictions"),
        ("Coverage gaps", "coverage_gaps"),
        ("Cross-skill conflicts", "conflicts"),
    )
    fields = (
        "skill_id", "step_id", "source_line", "trace_id", "flag_id",
        "conflict_step_id", "exit_code", "error_code", "reason",
    )
    for title, key in sections:
        rows = findings[key]
        lines.extend(["", f"## {title} ({len(rows)})", ""])
        if rows:
            # Keep source values as data, even if an imported skill contains Markdown.
            lines.append("````jsonl")
            for row in rows:
                evidence = {field: row[field] for field in fields if row.get(field) is not None}
                lines.append(json.dumps(evidence))
            lines.append("````")
        else:
            lines.append("No findings.")

    lines.extend(["", "## Reproduce from the repository root (Bash)", "", "```bash"])
    resolved_db = db_path.resolve()
    repo_root = Path(__file__).resolve().parent.parent
    if resolved_db.is_relative_to(repo_root):
        resolved_db = resolved_db.relative_to(repo_root)
    db_arg = shlex.quote(resolved_db.as_posix())
    for query in findings["queries"]:
        lines.append(
            f'relate --database {db_arg} --read-only --safe --mode envelope '
            f'"$(cat skillledger/queries/{query}.cypher)"'
        )
    return "\n".join([*lines, "```"])
