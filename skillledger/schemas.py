"""Strict Pydantic V2 request and response schemas for the SkillLedger API."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

SKILL_FILENAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,63}\.md$")
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{1,95}$")
CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
CANONICAL_ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$")


def _validate_iso8601(value: str) -> str:
    candidate = value.strip()
    if not CANONICAL_ISO_RE.fullmatch(candidate):
        raise ValueError(
            "Timestamp must be a timezone-aware ISO-8601 datetime (e.g. '2026-11-20T00:00:00Z')."
        )
    normalized = candidate[:-1] + "+00:00" if candidate.endswith("Z") else candidate
    dt = datetime.fromisoformat(normalized)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class StrictRequestModel(BaseModel):
    """Base request model rejecting unknown fields and stripping outer whitespace."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class RecallRequest(StrictRequestModel):
    task: str = Field(min_length=1, max_length=2000)
    k: int = Field(default=6, ge=1, le=50)
    top_seeds: int = Field(default=4, ge=1, le=20)
    mode: Literal["hybrid", "fulltext"] = "hybrid"
    format: Literal["json", "toon", "wikilinks", "markdown"] = "json"


class WhatIfRequest(StrictRequestModel):
    flag_id: str = Field(min_length=1, max_length=128)


class PreflightRequest(StrictRequestModel):
    command: str = Field(min_length=1, max_length=4000)


class WitnessRequest(StrictRequestModel):
    step_id: str = Field(min_length=1, max_length=128)
    seed_ids: list[str] = Field(default_factory=list, max_length=20)


class BitemporalRequest(StrictRequestModel):
    scope: str = Field(default="all", min_length=1, max_length=128)
    as_of: str = Field(default="2026-11-20T00:00:00Z", min_length=10, max_length=64)

    @field_validator("as_of")
    @classmethod
    def check_as_of_iso(cls, value: str) -> str:
        return _validate_iso8601(value)


class CypherRequest(StrictRequestModel):
    cypher: str = Field(min_length=1, max_length=10000)
    params: dict[str, Any] = Field(default_factory=dict)
    mode: Literal["RUN", "EXPLAIN", "PROFILE"] = "RUN"


class ExplainRequest(StrictRequestModel):
    query_name: (
        Literal[
            "q01",
            "q02",
            "q03",
            "q04",
            "q05",
            "q06",
            "q01_task_subgraph",
            "q02_flag_drift",
            "q03_contradiction_audit",
            "q04_coverage_gaps",
            "q05_whatif_flag_deprecation",
            "q06_bitemporal_audit",
        ]
        | None
    ) = None
    cypher: str | None = Field(default=None, max_length=10000)
    mode: Literal["explain", "profile"] = "explain"
    params: dict[str, Any] | None = None
    task: str | None = Field(default=None, max_length=2000)
    flag_id: str | None = Field(default=None, max_length=128)
    scope: str = Field(default="all", min_length=1, max_length=128)
    as_of: str = Field(default="2026-11-20T00:00:00Z", min_length=10, max_length=64)

    @field_validator("as_of")
    @classmethod
    def check_as_of_iso(cls, value: str) -> str:
        return _validate_iso8601(value)

    @model_validator(mode="after")
    def require_target(self) -> "ExplainRequest":
        has_name = bool(self.query_name)
        has_cypher = bool(self.cypher and self.cypher.strip())
        if has_name == has_cypher:
            raise ValueError("Provide exactly one of 'query_name' or non-empty 'cypher'.")
        return self


def _validate_safe_skill_filename(value: str) -> str:
    if not SKILL_FILENAME_RE.fullmatch(value):
        raise ValueError(
            "Filename must match '^[a-z0-9][a-z0-9_-]{1,63}\\.md$' (no paths or '..')."
        )
    return value


def _validate_no_nul(value: str) -> str:
    if "\x00" in value:
        raise ValueError("Markdown payload must not contain NUL bytes.")
    return value


class IngestSkillRequest(StrictRequestModel):
    filename: str = Field(min_length=4, max_length=68)
    markdown: str = Field(min_length=10, max_length=1_048_576)
    rebuild_seed_bundle: bool = True

    @field_validator("filename")
    @classmethod
    def check_safe_filename(cls, value: str) -> str:
        return _validate_safe_skill_filename(value)

    @field_validator("markdown")
    @classmethod
    def check_no_nul(cls, value: str) -> str:
        return _validate_no_nul(value)


class DiffSkillRequest(StrictRequestModel):
    filename: str = Field(default="candidate-skill.md", min_length=4, max_length=68)
    markdown: str = Field(min_length=10, max_length=1_048_576)

    @field_validator("filename")
    @classmethod
    def check_safe_filename(cls, value: str) -> str:
        return _validate_safe_skill_filename(value)

    @field_validator("markdown")
    @classmethod
    def check_no_nul(cls, value: str) -> str:
        return _validate_no_nul(value)


class IngestTraceRequest(StrictRequestModel):
    id: str = Field(min_length=2, max_length=96)
    step_id: str = Field(min_length=2, max_length=96)
    session_id: str = Field(default="sess-api", min_length=1, max_length=96)
    executed_at: str = Field(min_length=10, max_length=64)
    tool_id: str = Field(default="", max_length=96)
    command: str = Field(default="", max_length=2000)
    observed_status: Literal["PASS", "FAIL", "SKIP", "ERROR"]
    exit_code: int = Field(default=0, ge=-255, le=65535)
    error_code: str | None = Field(default=None, max_length=64)
    notes: str = Field(default="", max_length=2000)
    weight: float = Field(default=1.0, ge=0.0, le=10.0)
    verified_at: str | None = Field(default=None, min_length=19, max_length=64)
    rebuild_seed_bundle: bool = True

    @field_validator("id", "step_id", "session_id")
    @classmethod
    def check_safe_ids(cls, value: str) -> str:
        if not SAFE_ID_RE.fullmatch(value):
            raise ValueError(f"Invalid identifier '{value}'.")
        return value

    @field_validator("tool_id")
    @classmethod
    def check_optional_tool_id(cls, value: str) -> str:
        if value and not SAFE_ID_RE.fullmatch(value):
            raise ValueError(f"Invalid tool_id '{value}'.")
        return value

    @field_validator("executed_at")
    @classmethod
    def check_executed_at(cls, value: str) -> str:
        return _validate_iso8601(value)

    @field_validator("verified_at")
    @classmethod
    def check_verified_at(cls, value: str | None) -> str | None:
        if value is None or not value:
            return None
        return _validate_iso8601(value)

    @field_validator("command", "notes", "error_code")
    @classmethod
    def check_no_control_chars(cls, value: str | None) -> str | None:
        if value is not None and CONTROL_CHAR_RE.search(value):
            raise ValueError("Field contains disallowed control characters.")
        return value


class HealthResponse(BaseModel):
    status: str
    mode: Literal["api"]
    engine: str
    embedding_model: str
    dimensions: int
    sha256: str
    manifest_sha256: str | None = None
    manifest_match: bool | None = None
    node_count: int
    rel_count: int
    total_flat_tokens: int


class IngestSkillResponse(BaseModel):
    status: Literal["ingested"]
    skill_id: str
    step_count: int
    filename: str
    sha256: str
    stats: dict[str, Any]


class IngestTraceResponse(BaseModel):
    status: Literal["ingested"]
    trace_id: str
    step_id: str
    sha256: str
    stats: dict[str, Any]
