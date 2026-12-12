"""TOON (Token-Oriented Object Notation) & WikiLink Vault formatters for Relate/SkillLedger."""

from __future__ import annotations

import json
import re
from typing import Any

from skillledger.embedder import estimate_tokens


def _escape_toon_scalar(val: Any) -> str:
    if val is None:
        return "null"
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, str):
        clean = val.replace("\r\n", "\n").replace("\n", "\\n")
        if clean == "" or any(ch in clean for ch in (",", '"', ":", "{", "}", "[", "]")) or clean.strip() != clean:
            return json.dumps(clean, ensure_ascii=False)
        return clean
    return json.dumps(val, ensure_ascii=False)


def format_toon(columns: list[str], rows: list[dict[str, Any]], *, name: str = "rows") -> str:
    """Format tabular records in Relate's compact TOON (`name[N]{cols}:`) notation."""
    if not columns and rows:
        columns = list(rows[0].keys())
    header = f"{name}[{len(rows)}]{{{','.join(columns)}}}:"
    lines = [header]
    for row in rows:
        vals = [_escape_toon_scalar(row.get(col)) for col in columns]
        lines.append("  " + ",".join(vals))
    return "\n".join(lines)


def compile_recall_packet(
    recall_result: dict[str, Any],
    *,
    fmt: str = "toon",
) -> dict[str, Any]:
    """Render a recalled topological subgraph as Markdown, TOON, or Obsidian WikiLinks."""
    steps = recall_result.get("steps") or []
    task = str(recall_result.get("task") or "")
    fmt_norm = fmt.lower().strip()

    if fmt_norm == "toon":
        compact_rows = []
        for idx, st in enumerate(steps, start=1):
            tools = [
                f"{t.get('binary', '')} {t.get('subcommand', '')}".strip()
                for t in (st.get("tools") or [])
                if t.get("id")
            ]
            flags = [
                f"{fl.get('documented_syntax') or fl.get('name', '')}({fl.get('live_status', 'active')})"
                for fl in (st.get("flags") or [])
                if fl.get("id")
            ]
            examples = [ex.get("command", "") for ex in (st.get("examples") or []) if ex.get("command")]
            compact_rows.append(
                {
                    "order": idx,
                    "step_id": st.get("step_id", ""),
                    "skill": st.get("skill_id", ""),
                    "title": st.get("title", ""),
                    "tools": "|".join(tools),
                    "flags": "|".join(flags),
                    "done": st.get("done_criteria", ""),
                    "cmd": examples[0] if examples else "",
                }
            )
        text = format_toon(
            ["order", "step_id", "skill", "title", "tools", "flags", "done", "cmd"],
            compact_rows,
            name="steps",
        )
    elif fmt_norm == "wikilinks":
        lines = [
            f"# Task Subgraph: {task}",
            "",
            "## Topological Execution Chain",
        ]
        for idx, st in enumerate(steps, start=1):
            sid = st.get("step_id", "")
            sk = st.get("skill_id", "")
            prereqs = [
                f"[[{pr.get('to')}]]"
                for pr in (st.get("prereqs") or [])
                if pr.get("from") == sid and pr.get("to")
            ]
            tools = [f"[[{t.get('id')}]]" for t in (st.get("tools") or []) if t.get("id")]
            flags = [f"[[{f.get('id')}]]" for f in (st.get("flags") or []) if f.get("id")]
            lines.append(f"### {idx}. [[{sid}]] — {st.get('title', '')}")
            lines.append(f"- Skill: [[{sk}]]")
            if prereqs:
                lines.append(f"- Depends on: {', '.join(prereqs)}")
            if tools:
                lines.append(f"- Tools: {', '.join(tools)}")
            if flags:
                lines.append(f"- Flags: {', '.join(flags)}")
            lines.append(f"- Instruction: {st.get('instruction', '')}")
            lines.append(f"- Done: {st.get('done_criteria', '')}")
            lines.append("")
        text = "\n".join(lines).strip()
    else:
        lines = [f"# Compiled Subgraph for: {task}", ""]
        for idx, st in enumerate(steps, start=1):
            lines.append(f"## {idx}. {st.get('title', '')} (`{st.get('step_id', '')}`)")
            lines.append(st.get("instruction", ""))
            lines.append(f"- Done criteria: {st.get('done_criteria', '')}")
            for ex in st.get("examples") or []:
                if ex.get("command"):
                    lines.append(f"- Example ({ex.get('title', 'cmd')}): `{ex['command']}`")
            lines.append("")
        text = "\n".join(lines).strip()

    return {
        "format": fmt_norm,
        "text": text,
        "tokens": estimate_tokens(text),
        "step_count": len(steps),
    }


def sanitize_wikilink_slug(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9._:-]+", "-", value).strip("-")
