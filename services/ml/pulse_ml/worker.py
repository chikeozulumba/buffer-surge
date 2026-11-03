"""BullMQ consumer for the `forecast` and `train` queues."""

import asyncio
import logging
import signal
from typing import Any

from bullmq import Job, Worker

from pulse_ml.queues import ForecastPayload, Queues, TrainPayload
from pulse_ml.settings import load_settings

log = logging.getLogger("pulse_ml")


async def handle_forecast(job: Job, _token: str) -> dict[str, Any]:
    payload = ForecastPayload.model_validate(job.data)
    log.info("forecast requested for post %s (%s)", payload.post_id, payload.reason)
    # Pipeline lands in M5.
    return {"postId": payload.post_id, "status": "skipped"}


async def handle_train(job: Job, _token: str) -> dict[str, Any]:
    payload = TrainPayload.model_validate(job.data)
    log.info("training requested (%s)", payload.triggered_by)
    return {"status": "skipped"}


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    settings = load_settings()
    opts = {"connection": settings.redis_url}
    workers = [
        Worker(Queues.FORECAST, handle_forecast, opts),
        Worker(Queues.TRAIN, handle_train, opts),
    ]
    log.info("ml worker started")

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()
    await asyncio.gather(*(w.close() for w in workers))


if __name__ == "__main__":
    asyncio.run(main())
