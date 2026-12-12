# Multi-stage production Dockerfile for Render (Vite WASM Explorer + FastAPI + Relate v1.6.0 + fastembed)
FROM node:22-slim AS web-builder
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
ENV VITE_DEFAULT_ENGINE=api
RUN npm run build

FROM python:3.12-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HUB_DISABLE_SYMLINKS_WARNING=1 \
    HF_HUB_DISABLE_PROGRESS_BARS=1 \
    TOKENIZERS_PARALLELISM=false \
    TQDM_DISABLE=1 \
    FASTEMBED_CACHE_PATH=/app/.cache/fastembed \
    HF_HOME=/app/.cache/hf \
    SKILLLEDGER_SERVE_WEB=true \
    SKILLLEDGER_SEED_BUNDLE_PATH=/app/web/dist/seed_bundle.json \
    SKILLLEDGER_HOST=0.0.0.0 \
    SKILLLEDGER_WARMUP_EMBEDDER=true

RUN apt-get update && apt-get install -y --no-install-recommends \
      curl ca-certificates openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && curl -sSfL https://relatedb.ai/install.sh | bash \
    && cp /root/.local/bin/relate /usr/local/bin/relate \
    && chmod 755 /usr/local/bin/relate \
    && relate --version

WORKDIR /app
COPY requirements.txt requirements-api.txt ./
RUN pip install --no-cache-dir -r requirements-api.txt

COPY skillledger/ ./skillledger/
COPY data/ ./data/
COPY benchmarks/ ./benchmarks/
COPY README.md ./
COPY --from=web-builder /build/web/dist ./web/dist

# Pre-cache BAAI/bge-small-en-v1.5 local ONNX embeddings so Render /api/health starts fast
RUN python -c "from skillledger.embedder import _get_model; _get_model()"

RUN useradd --create-home --shell /bin/bash appuser \
    && chown -R appuser:appuser /app
USER appuser

EXPOSE 8000
CMD ["sh", "-c", "uvicorn skillledger.api:app --host 0.0.0.0 --port ${PORT:-8000}"]
