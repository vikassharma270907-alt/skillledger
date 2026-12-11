"""Shared pytest helpers and paths for SkillLedger verification suite."""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
STORE_PATH = DATA_DIR / "skillledger.rl"
MANIFEST_PATH = DATA_DIR / "MANIFEST.sha256"
RESULTS_DIR = ROOT / "results"
QUERIES_DIR = ROOT / "skillledger" / "queries"
MCP_CONFIG_PATH = ROOT / ".mcp.json"


def find_relate_exe() -> str:
    """Locate relate CLI binary on PATH or standard Windows install dir."""
    on_path = shutil.which("relate")
    if on_path:
        return on_path
    win_default = Path(os.path.expandvars(r"%LOCALAPPDATA%\Programs\relate\relate.exe"))
    if win_default.exists():
        return str(win_default)
    raise FileNotFoundError("relate CLI binary not found on PATH or %LOCALAPPDATA%\\Programs\\relate\\relate.exe")


def sha256_file(path: Path) -> str:
    """Compute lowercase hex SHA-256 digest of a file."""
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def read_manifest_sha256() -> str:
    """Parse expected SHA-256 hex digest from data/MANIFEST.sha256."""
    raw = MANIFEST_PATH.read_text(encoding="utf-8").strip()
    # Support either bare hex or `sha256sum` format `<hex>  <filename>`
    return raw.split()[0].lower()


def run_relate_cli(
    args: list[str],
    check: bool = False,
    timeout: int = 30,
) -> subprocess.CompletedProcess[str]:
    """Run relate CLI with resolved executable path."""
    exe = find_relate_exe()
    return subprocess.run(
        [exe, *args],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=timeout,
        check=check,
    )


def normalize_val(val: Any) -> Any:
    """Normalize Relate Python vs CLI envelope JSON values for parity comparison."""
    if isinstance(val, dict):
        return {k: normalize_val(v) for k, v in sorted(val.items())}
    if isinstance(val, list):
        return [normalize_val(v) for v in val]
    if isinstance(val, float):
        return round(val, 5)
    return val
