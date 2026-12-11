"""Local CPU ONNX embedding helper using fastembed (BAAI/bge-small-en-v1.5, 384-d)."""

from __future__ import annotations

import contextlib
import io
import os
import warnings
from typing import Iterable

# Suppress noisy HuggingFace / tokenizer / progress warnings so `--json` CLI stdout stays clean.
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("TQDM_DISABLE", "1")

MODEL_NAME = "BAAI/bge-small-en-v1.5"
EMBEDDING_DIM = 384

_MODEL_INSTANCE = None


def _get_model():
    global _MODEL_INSTANCE
    if _MODEL_INSTANCE is None:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            buf_out = io.StringIO()
            buf_err = io.StringIO()
            with contextlib.redirect_stdout(buf_out), contextlib.redirect_stderr(buf_err):
                from fastembed import TextEmbedding

                _MODEL_INSTANCE = TextEmbedding(model_name=MODEL_NAME)
    return _MODEL_INSTANCE


def embed_texts(texts: Iterable[str], decimals: int | None = None) -> list[list[float]]:
    """Return 384-d normalized float embeddings for an iterable of strings."""
    text_list = [str(t) for t in texts]
    if not text_list:
        return []
    model = _get_model()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        buf_out = io.StringIO()
        buf_err = io.StringIO()
        with contextlib.redirect_stdout(buf_out), contextlib.redirect_stderr(buf_err):
            vectors = list(model.embed(text_list))
    result: list[list[float]] = []
    for vec in vectors:
        if decimals is not None:
            result.append([round(float(x), decimals) for x in vec])
        else:
            result.append([float(x) for x in vec])
    return result


def embed_query(text: str, decimals: int | None = None) -> list[float]:
    """Embed a single query string into a 384-d float list."""
    return embed_texts([text], decimals=decimals)[0]


def estimate_tokens(text: str) -> int:
    """Deterministic local token estimate (~4 chars/token)."""
    return max(1, round(len(text) / 4))
