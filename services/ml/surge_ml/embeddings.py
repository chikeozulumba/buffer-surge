"""Text embeddings: BGE-M3 in production, a deterministic hash embedder offline."""

import hashlib
from functools import lru_cache
from typing import Protocol

import numpy as np
import numpy.typing as npt

from surge_ml.text import words

DIMENSIONS = 1024  # post_topics.embedding is vector(1024)

Vector = npt.NDArray[np.float32]


class Embedder(Protocol):
    name: str

    def embed(self, texts: list[str]) -> list[Vector]: ...


class HashEmbedder:
    """Signed feature hashing of words into 1024 dims, L2-normalized.

    No model download and fully repeatable, so tests and offline runs work
    anywhere. It only captures shared words, not meaning; production uses
    BGE-M3.
    """

    name = "hash"

    def embed(self, texts: list[str]) -> list[Vector]:
        return [self._one(t) for t in texts]

    @staticmethod
    def _one(text: str) -> Vector:
        v = np.zeros(DIMENSIONS, dtype=np.float32)
        for w in words(text):
            h = hashlib.blake2b(w.encode(), digest_size=8).digest()
            idx = int.from_bytes(h[:4], "little") % DIMENSIONS
            v[idx] += 1.0 if h[4] & 1 else -1.0
        n = float(np.linalg.norm(v))
        return v / n if n else v


class BgeM3Embedder:
    """BAAI/bge-m3 dense embeddings via sentence-transformers (the `embeddings` extra)."""

    name = "bge-m3"

    def __init__(self) -> None:
        from sentence_transformers import SentenceTransformer  # optional dependency

        self._model = SentenceTransformer("BAAI/bge-m3")

    def embed(self, texts: list[str]) -> list[Vector]:
        out = self._model.encode(
            texts,
            batch_size=32,
            normalize_embeddings=True,
            convert_to_numpy=True,
            show_progress_bar=False,
        )
        return [np.asarray(row, dtype=np.float32) for row in out]


@lru_cache(maxsize=1)
def bge_m3() -> BgeM3Embedder:
    return BgeM3Embedder()


def create_embedder(name: str) -> Embedder:
    return bge_m3() if name == "bge-m3" else HashEmbedder()


def cosine(a: Vector, b: Vector) -> float:
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    return float(np.dot(a, b) / (na * nb)) if na and nb else 0.0


def to_pgvector(v: Vector) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in v.tolist()) + "]"
