"""Queue names and payloads. Mirrors packages/shared/src/queues.ts."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class Queues:
    BUFFER_SYNC = "buffer-sync"
    METRIC_SNAPSHOT = "metric-snapshot"
    TRENDS_RSS = "trends-rss"
    TRENDS_KEYWORD = "trends-keyword"
    X_TRENDS = "x-trends"
    FORECAST = "forecast"
    TRAIN = "train"


class ForecastPayload(BaseModel):
    post_id: str = Field(alias="postId", min_length=1)
    reason: Literal["new", "changed", "pre-publish-recheck"]
    # The due time a pre-publish re-check was queued for (stale if the post moved).
    due_at: datetime | None = Field(default=None, alias="dueAt")


class TrainPayload(BaseModel):
    triggered_by: Literal["schedule", "manual"] = Field(alias="triggeredBy")
