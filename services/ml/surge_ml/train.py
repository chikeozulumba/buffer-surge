"""Weekly training: backtest, gate, then retrain on everything and promote.

A new model is promoted only when its backtest beats the naive baseline on
pinball loss with P10–P90 coverage between 70% and 90% (models.GATE_COVERAGE).
Otherwise the current model (or the baselines) stay in use.
"""

import logging
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psycopg

from surge_ml.data import load_training_posts
from surge_ml.dataset import RawPost, build_examples
from surge_ml.models import backtest, promote, train
from surge_ml.storage import prune_models

log = logging.getLogger("surge_ml.train")

MIN_TRAINING_POSTS = 200


def train_and_maybe_promote(raw: list[RawPost], model_dir: Path) -> dict[str, Any]:
    examples = build_examples(raw)
    if len(examples) < MIN_TRAINING_POSTS:
        return {"status": "skipped", "reason": "not_enough_data", "examples": len(examples)}

    _, report = backtest(examples)
    version = f"lgbm-{datetime.now(UTC):%Y%m%d%H%M%S}"
    result: dict[str, Any] = {"version": version, "backtest": asdict(report)}
    if not report.passes_gate:
        log.warning("model %s failed the release gate:\n%s", version, report.table())
        return {**result, "status": "rejected"}

    # The gate passed on held-out data; the served model learns from all of it.
    bundle = train(examples, version=version)
    bundle.metrics = {k: float(v) for k, v in asdict(report).items()}
    bundle.save(model_dir)
    promote(model_dir, version)
    prune_models(model_dir)
    log.info("promoted %s:\n%s", version, report.table())
    return {**result, "status": "promoted"}


def run_training(conn: psycopg.Connection[Any], model_dir: Path) -> dict[str, Any]:
    model_dir.mkdir(parents=True, exist_ok=True)
    return train_and_maybe_promote(load_training_posts(conn), model_dir)
