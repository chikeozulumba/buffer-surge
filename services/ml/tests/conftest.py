import os
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest


def database_url() -> str:
    if url := os.environ.get("DATABASE_URL"):
        return url
    env = Path(__file__).resolve().parents[3] / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if line.startswith("DATABASE_URL="):
                return line.split("=", 1)[1].strip()
    return "postgres://surge:surge@localhost:5432/surge"


@pytest.fixture
def conn() -> Iterator[psycopg.Connection]:
    """The Docker Compose Postgres with migrations applied (pnpm db:migrate)."""
    try:
        c = psycopg.connect(database_url(), connect_timeout=3)
    except psycopg.OperationalError as err:
        if os.environ.get("CI"):
            raise
        pytest.skip(f"Postgres not reachable ({err}); run docker compose up -d")
    try:
        yield c
    finally:
        c.close()
