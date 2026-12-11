"""SkillLedger: Typed executable skill graph backed by Relate v1.6.0."""

from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
REPO_ROOT = PACKAGE_DIR.parent
DEFAULT_DB_PATH = REPO_ROOT / "data" / "skillledger.rl"
QUERIES_DIR = PACKAGE_DIR / "queries"
SCHEMA_PATH = PACKAGE_DIR / "schema.cypher"

__all__ = [
    "DEFAULT_DB_PATH",
    "PACKAGE_DIR",
    "QUERIES_DIR",
    "REPO_ROOT",
    "SCHEMA_PATH",
]
