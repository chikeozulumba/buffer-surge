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
    SOCIAL_TRENDS = "social-trends"
    FORECAST = "forecast"
    TRAIN = "train"
    DB_BACKUP = "db-backup"
    COUNTRY_CONTEXT = "country-context"
    AUDIENCE_SYNC = "audience-sync"
    BENCHMARKS = "benchmarks"
    ALERT_CHECK = "alert-check"
    ALERT_ACTION = "alert-action"


Source = Literal["google_trends", "channel_history", "x"]
DEFAULT_SOURCES: tuple[Source, ...] = ("google_trends", "channel_history", "x")


class CountryFact(BaseModel):
    key: str
    label: str
    value: float
    year: int
    format: Literal["count", "percent", "usd", "index"]


class CountryHoliday(BaseModel):
    date: str
    name: str
    local_name: str = Field(alias="localName")
    national: bool
    on_post_day: bool = Field(alias="onPostDay")


class CountryLanguage(BaseModel):
    name: str
    percent: float
    official: bool


class CountryNews(BaseModel):
    title: str
    category: Literal["politics", "crisis"]
    domain: str


class AudienceShare(BaseModel):
    key: str
    share: float


class CountryAudience(BaseModel):
    platform: Literal["instagram", "youtube"]
    account_name: str = Field(alias="accountName")
    basis: Literal["followers", "views"]
    share: float
    rank: int | None = None
    top_age: AudienceShare | None = Field(default=None, alias="topAge")
    genders: list[AudienceShare] = Field(default_factory=list)


class SearchInterest(BaseModel):
    term: str
    change: float | None
    vendor: str


class CountryContext(BaseModel):
    """Public facts, local time, holidays, languages and news, worked out by the API."""

    name: str
    facts: list[CountryFact] = Field(default_factory=list)
    local_time: str | None = Field(default=None, alias="localTime")
    waking: bool | None = None
    holidays: list[CountryHoliday] = Field(default_factory=list)
    languages: list[CountryLanguage] = Field(default_factory=list)
    news: list[CountryNews] = Field(default_factory=list)
    search_interest: SearchInterest | None = Field(default=None, alias="searchInterest")
    audience: list[CountryAudience] = Field(default_factory=list)


class ForecastPayload(BaseModel):
    post_id: str = Field(alias="postId", min_length=1)
    # "captions": suggest and score caption rewrites (see surge_ml/captions.py).
    # "country": analyse the post for one country (see surge_ml/country.py).
    # "compare": score the post against chosen trends (see surge_ml/compare.py).
    reason: Literal[
        "new", "changed", "pre-publish-recheck", "user", "captions", "country", "compare"
    ]
    trend_ids: list[str] = Field(default_factory=list, alias="trendIds", max_length=5)
    country: str | None = Field(default=None, min_length=2, max_length=2)
    context: CountryContext | None = None
    # The due time a pre-publish re-check was queued for (stale if the post moved).
    due_at: datetime | None = Field(default=None, alias="dueAt")
    # The lead a re-check was queued with (stale if the user changed it).
    lead_minutes: int | None = Field(default=None, alias="leadMinutes")
    # Forecasts the user asks for: timeline (days) and sources.
    horizon_days: int = Field(default=7, alias="horizonDays", ge=1, le=30)
    sources: list[Source] = Field(default_factory=lambda: list(DEFAULT_SOURCES))


class TrainPayload(BaseModel):
    triggered_by: Literal["schedule", "manual"] = Field(alias="triggeredBy")


class AlertCheckPayload(BaseModel):
    alert_id: str = Field(alias="alertId", min_length=1)
