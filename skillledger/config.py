"""Configuration settings for the optional SkillLedger FastAPI backend."""

from __future__ import annotations

import os
from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from skillledger import DEFAULT_DB_PATH, REPO_ROOT


class SkillLedgerSettings(BaseSettings):
    """Environment-backed runtime settings (prefix: SKILLLEDGER_)."""

    model_config = SettingsConfigDict(
        env_prefix="SKILLLEDGER_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "SkillLedger API"
    app_version: str = "1.0.0"

    db_path: Path = DEFAULT_DB_PATH
    manifest_path: Path = REPO_ROOT / "data" / "MANIFEST.sha256"
    corpus_dir: Path = REPO_ROOT / "data" / "corpus"
    json_export_dir: Path = REPO_ROOT / "data" / "json_export"
    seed_bundle_path: Path = REPO_ROOT / "web" / "public" / "seed_bundle.json"
    web_dist_dir: Path = REPO_ROOT / "web" / "dist"
    serve_web: bool = False

    host: str = "127.0.0.1"
    port: int = Field(default_factory=lambda: int(os.environ.get("PORT", "8000")))
    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ]

    admin_token: SecretStr | None = None
    max_cypher_rows: int = 200
    max_upload_bytes: int = 512_000
    warmup_embedder: bool = True
    rebuild_seed_bundle: bool = True
