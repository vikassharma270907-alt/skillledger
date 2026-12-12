# SkillLedger Makefile (cross-platform Linux/macOS/Windows Git-Bash)
# Note: On Windows without GNU make, run `python scripts/tasks.py <target>`.

ifeq ($(OS),Windows_NT)
  PYTHON := $(if $(wildcard .venv/Scripts/python.exe),.venv/Scripts/python.exe,python)
  PIP := $(PYTHON) -m pip
  RELATE_LOCAL := $(LOCALAPPDATA)/Programs/relate/relate.exe
  RELATE := $(if $(wildcard $(RELATE_LOCAL)),"$(RELATE_LOCAL)",relate)
else
  PYTHON := $(if $(wildcard .venv/bin/python),.venv/bin/python,python3)
  PIP := $(PYTHON) -m pip
  RELATE := relate
endif

.PHONY: setup setup-api build-store verify test benchmark demo build-web serve-web serve-api mcp-check brief

setup:
	$(PIP) install -r requirements.txt
	cd web && npm install

setup-api:
	$(PIP) install -r requirements-api.txt

build-store:
	$(PYTHON) -m skillledger.ingest

verify:
	$(PYTHON) -m pytest -v tests/

test: verify

benchmark:
	$(PYTHON) benchmarks/run_benchmark.py

brief:
	@$(PYTHON) -m skillledger brief

demo: build-store verify benchmark
	$(PYTHON) -m skillledger stats --json
	$(PYTHON) -m skillledger audit --json
	$(PYTHON) -m skillledger recall "Run Cypher 25 vector and fulltext search safely in Relate" --json

build-web:
	cd web && npm run build

serve-web:
	cd web && npm run preview -- --port 4173

serve-api:
	$(PYTHON) -m skillledger serve --host 127.0.0.1 --port 8000

mcp-check:
	$(PYTHON) -m pytest -v tests/test_mcp.py tests/test_toon_diff_mcp.py -k "mcp"
