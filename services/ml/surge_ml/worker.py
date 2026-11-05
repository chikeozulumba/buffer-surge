"""BullMQ consumer for the `forecast` and `train` queues."""

import asyncio
import logging
import signal
from pathlib import Path
from typing import Any

import psycopg
from bullmq import Job, Worker

from surge_ml.captions import suggest_captions
from surge_ml.embeddings import create_embedder
from surge_ml.llm import create_llm
from surge_ml.pipeline import PipelineContext, forecast_post
from surge_ml.queues import ForecastPayload, Queues, TrainPayload
from surge_ml.settings import Settings, load_settings
from surge_ml.train import run_training

log = logging.getLogger("surge_ml")


def build_context(settings: Settings) -> PipelineContext:
    return PipelineContext(
        llm=create_llm(settings.llm_mode, settings.anthropic_api_key, settings.openrouter_api_key),
        embedder=create_embedder(settings.embedder),
        model_dir=Path(settings.model_dir),
    )


def make_handlers(settings: Settings) -> tuple[Any, Any]:
    ctx = build_context(settings)

    def run_forecast(payload: ForecastPayload) -> dict[str, Any]:
        with psycopg.connect(settings.database_url) as conn:
            if payload.reason == "captions":
                return suggest_captions(conn, ctx, payload.post_id)
            return forecast_post(
                conn,
                ctx,
                payload.post_id,
                payload.reason,
                payload.due_at,
                lead_minutes=payload.lead_minutes,
                horizon_days=payload.horizon_days,
                sources=list(payload.sources),
            )

    def run_train() -> dict[str, Any]:
        with psycopg.connect(settings.database_url) as conn:
            return run_training(conn, Path(settings.model_dir))

    async def handle_forecast(job: Job, _token: str) -> dict[str, Any]:
        payload = ForecastPayload.model_validate(job.data)
        # Database and model work are blocking; keep the event loop free for BullMQ.
        result = await asyncio.to_thread(run_forecast, payload)
        log.info(
            "forecast %s (%s): %s",
            payload.post_id,
            payload.reason,
            result.get("method", result["status"]),
        )
        return result

    async def handle_train(job: Job, _token: str) -> dict[str, Any]:
        payload = TrainPayload.model_validate(job.data)
        log.info("training requested (%s)", payload.triggered_by)
        result = await asyncio.to_thread(run_train)
        log.info("training %s", result["status"])
        return result

    return handle_forecast, handle_train


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    settings = load_settings()
    handle_forecast, handle_train = make_handlers(settings)
    opts = {"connection": settings.redis_url}
    workers = [
        Worker(Queues.FORECAST, handle_forecast, {**opts, "concurrency": 2}),
        Worker(Queues.TRAIN, handle_train, opts),
    ]
    log.info("ml worker started (llm %s, embedder %s)", settings.llm_mode, settings.embedder)

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()
    await asyncio.gather(*(w.close() for w in workers))


if __name__ == "__main__":
    asyncio.run(main())
