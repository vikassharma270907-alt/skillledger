"""Cross-platform task runner mirroring Makefile targets (for Windows without GNU make)."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _python() -> str:
    win_py = ROOT / ".venv" / "Scripts" / "python.exe"
    if win_py.exists():
        return str(win_py)
    nix_py = ROOT / ".venv" / "bin" / "python"
    if nix_py.exists():
        return str(nix_py)
    return sys.executable


def _npm() -> str:
    return shutil.which("npm") or ("npm.cmd" if os.name == "nt" else "npm")


def _run(cmd: list[str], cwd: Path | None = None) -> None:
    print(f"+ {' '.join(cmd)}")
    subprocess.run(cmd, cwd=str(cwd or ROOT), check=True)


def setup() -> None:
    py = _python()
    _run([py, "-m", "pip", "install", "-r", "requirements.txt"])
    _run([_npm(), "install"], cwd=ROOT / "web")


def build_store() -> None:
    _run([_python(), "-m", "skillledger.ingest"])


def verify() -> None:
    _run([_python(), "-m", "pytest", "-v", "tests/"])


def mcp_check() -> None:
    _run([_python(), "-m", "pytest", "-v", "tests/test_mcp.py", "tests/test_toon_diff_mcp.py", "-k", "mcp"])


def benchmark() -> None:
    _run([_python(), "benchmarks/run_benchmark.py"])


def brief() -> None:
    subprocess.run([_python(), "-m", "skillledger", "brief"], cwd=ROOT, check=True)


def demo() -> None:
    py = _python()
    build_store()
    verify()
    benchmark()
    _run([py, "-m", "skillledger", "stats", "--json"])
    _run([py, "-m", "skillledger", "audit", "--json"])
    _run(
        [
            py,
            "-m",
            "skillledger",
            "recall",
            "Run Cypher 25 vector and fulltext search safely in Relate",
            "--json",
        ]
    )


def build_web() -> None:
    _run([_npm(), "run", "build"], cwd=ROOT / "web")


def serve_web() -> None:
    _run([_npm(), "run", "preview", "--", "--port", "4173"], cwd=ROOT / "web")


def setup_api() -> None:
    _run([_python(), "-m", "pip", "install", "-r", "requirements-api.txt"])


def serve_api() -> None:
    _run([_python(), "-m", "skillledger", "serve", "--host", "127.0.0.1", "--port", "8000"])


TARGETS = {
    "setup": setup,
    "setup-api": setup_api,
    "build-store": build_store,
    "verify": verify,
    "test": verify,
    "benchmark": benchmark,
    "brief": brief,
    "demo": demo,
    "build-web": build_web,
    "serve-web": serve_web,
    "serve-api": serve_api,
    "mcp-check": mcp_check,
}


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in TARGETS:
        print(f"Usage: {sys.argv[0]} <{'|'.join(TARGETS)}>")
        sys.exit(2)
    TARGETS[sys.argv[1]]()
