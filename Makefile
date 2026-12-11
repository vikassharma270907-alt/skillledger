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

.PHONY: setup build-store verify benchmark demo build-web serve-web

setup:
	$(PIP) install -r requirements.txt
	cd web && npm install

build-store:
	$(PYTHON) -m skillledger.ingest

verify:
	$(PYTHON) -m pytest -v tests/

benchmark:
	$(PYTHON) benchmarks/run_benchmark.py

demo: build-store verify benchmark
	$(PYTHON) -m skillledger stats --json
	$(PYTHON) -m skillledger audit --json
	$(PYTHON) -m skillledger recall "Run Cypher 25 vector and fulltext search safely in Relate" --json

build-web:
	cd web && npm run build

serve-web:
	cd web && npm run preview -- --port 4173
