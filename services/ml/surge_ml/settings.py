import os
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

LlmMode = Literal["offline", "live"]
EmbedderName = Literal["hash", "bge-m3"]


@dataclass(frozen=True)
class Settings:
    database_url: str
    redis_url: str
    model_dir: str
    # Paid model calls (Haiku 5.5, Jev) happen only with SURGE_LLM_MODE=live.
    # Offline, the pipeline uses its built-in topic, flag and explanation rules.
    llm_mode: LlmMode
    anthropic_api_key: str | None
    openrouter_api_key: str | None
    # "bge-m3" needs the `embeddings` extra (sentence-transformers); "hash" is
    # a deterministic stand-in for tests and local runs.
    embedder: EmbedderName


class SettingsError(ValueError):
    pass


def dotenv(path: Path) -> dict[str, str]:
    """KEY=value lines from a .env file (comments and blanks skipped)."""
    out: dict[str, str] = {}
    if not path.is_file():
        return out
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        out[key.strip()] = value.strip().strip('"').strip("'")
    return out


# The repository's .env (services/ml/surge_ml → repo root), as the Node apps read it.
def repo_env(file: Path) -> Path | None:
    """The monorepo's .env (services/ml/surge_ml/settings.py → repo root), or None when the
    package isn't inside the repo (the Docker image copies it to /app/surge_ml)."""
    parents = file.resolve().parents
    return parents[3] / ".env" if len(parents) > 3 else None


REPO_ENV = repo_env(Path(__file__))


def load_settings(env: dict[str, str] | None = None) -> Settings:
    # Real environment variables win; the repo .env fills the gaps (local dev).
    e = {**(dotenv(REPO_ENV) if REPO_ENV else {}), **os.environ} if env is None else env
    mode = e.get("SURGE_LLM_MODE", "offline")
    if mode not in ("offline", "live"):
        raise SettingsError("SURGE_LLM_MODE must be 'offline' or 'live'")
    embedder = e.get("SURGE_EMBEDDER", "hash")
    if embedder not in ("hash", "bge-m3"):
        raise SettingsError("SURGE_EMBEDDER must be 'hash' or 'bge-m3'")
    anthropic_key = e.get("ANTHROPIC_API_KEY") or None
    openrouter_key = e.get("OPENROUTER_API_KEY") or None
    if mode == "live" and not (anthropic_key and openrouter_key):
        raise SettingsError("SURGE_LLM_MODE=live needs ANTHROPIC_API_KEY and OPENROUTER_API_KEY")
    return Settings(
        database_url=e.get("DATABASE_URL", "postgres://surge:surge@localhost:5432/surge"),
        redis_url=e.get("REDIS_URL", "redis://localhost:6379"),
        # Railway mounts a volume at /models; locally, services/ml/.models.
        model_dir=e.get("MODEL_DIR") or ("/models" if os.path.isdir("/models") else ".models"),
        llm_mode="live" if mode == "live" else "offline",
        anthropic_api_key=anthropic_key,
        openrouter_api_key=openrouter_key,
        embedder="bge-m3" if embedder == "bge-m3" else "hash",
    )
