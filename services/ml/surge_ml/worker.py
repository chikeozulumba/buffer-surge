"""BullMQ consumer for the `forecast` and `train` queues."""

import asyncio
import logging
import os
import signal
from pathlib import Path
from typing import Any

import psycopg
from bullmq import Job, Worker

from surge_ml.captions import suggest_captions
from surge_ml.compare import compare_trends
from surge_ml.country import analyze_country
from surge_ml.embeddings import create_embedder
from surge_ml.llm import create_llm
from surge_ml.pipeline import PipelineContext, forecast_post
from surge_ml.queues import ForecastPayload, Queues, TrainPayload
from surge_ml.settings import Settings, load_settings
from surge_ml.storage import housekeeping
from surge_ml.train import run_training

log = logging.getLogger("surge_ml")


def init_sentry(env: dict[str, str] | None = None) -> bool:
    """Error tracking, on only when SENTRY_DSN is set. No local variables (they can
    hold post text) and no PII."""
    e = dict(os.environ) if env is None else env
    dsn = e.get("SENTRY_DSN")
    if not dsn:
        return False
    import sentry_sdk

    sentry_sdk.init(
        dsn=dsn,
        environment=e.get("RAILWAY_ENVIRONMENT_NAME", "development"),
        release=e.get("RAILWAY_GIT_COMMIT_SHA"),
        server_name="ml",
        send_default_pii=False,
        include_local_variables=False,
        traces_sample_rate=0,
    )
    sentry_sdk.set_tag("service", "ml")
    return True


def report_final(job: Job, err: BaseException) -> None:
    """Report a job's failure once its retries are used up (not every attempt)."""
    attempts = int((job.opts or {}).get("attempts", 1) or 1)
    if job.attemptsMade + 1 < attempts:
        return
    import sentry_sdk

    sentry_sdk.capture_exception(err)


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
            if payload.reason == "compare":
                return compare_trends(conn, ctx, payload.post_id, payload.trend_ids)
            if payload.reason == "country":
                return analyze_country(conn, ctx, payload.post_id, payload.country, payload.context)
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
        try:
            result = await asyncio.to_thread(run_forecast, payload)
        except Exception as err:
            report_final(job, err)
            raise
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
        try:
            result = await asyncio.to_thread(run_train)
        except Exception as err:
            report_final(job, err)
            raise
        log.info("training %s", result["status"])
        return result

    return handle_forecast, handle_train


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    init_sentry()
    settings = load_settings()
    hf_home = os.environ.get("HF_HOME")
    housekeeping(Path(settings.model_dir), Path(hf_home) if hf_home else None)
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
