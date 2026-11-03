import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    redis_url: str
    model_dir: str


def load_settings() -> Settings:
    return Settings(
        database_url=os.environ.get("DATABASE_URL", "postgres://surge:surge@localhost:5432/surge"),
        redis_url=os.environ.get("REDIS_URL", "redis://localhost:6379"),
        model_dir=os.environ.get("MODEL_DIR", "/models"),
    )
