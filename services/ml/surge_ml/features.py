"""Model features for one post, from its content, timing and its channel's history."""

import math
from dataclasses import dataclass, field
from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np

from surge_ml.text import emoji_count, hashtags, mentions, urls, words

DAYS = 8  # cumulative snapshots for days 0–7

# What a forecast predicts, in order of preference: the first one the channel reports.
TARGET_PRIORITY = ("impressions", "views", "reach")

SERVICES = ("instagram", "facebook", "linkedin", "twitter", "tiktok", "threads")


# The share of its day-7 total a typical post has by each day (cumulative).
DEFAULT_CURVE = (0.42, 0.63, 0.74, 0.82, 0.88, 0.92, 0.96, 1.0)


def choose_target(metric_names: set[str]) -> str:
    for name in TARGET_PRIORITY:
        if name in metric_names:
            return name
    return sorted(metric_names)[0] if metric_names else TARGET_PRIORITY[0]


@dataclass(frozen=True)
class PostInput:
    service: str
    text: str
    asset_types: list[str]
    """Asset MIME types (image/jpeg, video/mp4, …)."""
    at: datetime
    """When it goes (or went) out: sent_at, else due_at, else now. Timezone-aware."""
    timezone: str | None = None


@dataclass(frozen=True)
class HistoryPost:
    at: datetime
    curve: list[float]
    """Cumulative target metric for days 0–7."""


@dataclass(frozen=True)
class ChannelStats:
    n: int
    log_median: list[float] = field(default_factory=list)
    """Per-day median of log1p(curve), empty when n == 0."""
    log_q10: list[float] = field(default_factory=list)
    log_q90: list[float] = field(default_factory=list)
    last_at: datetime | None = None


def channel_stats(history: list[HistoryPost], window: int = 30) -> ChannelStats:
    """Stats over the channel's most recent `window` posts with full 8-day curves."""
    full = sorted((h for h in history if len(h.curve) == DAYS), key=lambda h: h.at)[-window:]
    if not full:
        last = max((h.at for h in history), default=None)
        return ChannelStats(0, last_at=last)
    logs = np.log1p(np.array([h.curve for h in full], dtype=np.float64))
    return ChannelStats(
        n=len(full),
        log_median=np.median(logs, axis=0).tolist(),
        log_q10=np.quantile(logs, 0.1, axis=0).tolist(),
        log_q90=np.quantile(logs, 0.9, axis=0).tolist(),
        last_at=max(h.at for h in history),
    )


FEATURES = (
    "text_len",
    "word_count",
    "hashtag_count",
    "mention_count",
    "url_count",
    "emoji_count",
    "is_question",
    "asset_count",
    "has_image",
    "has_video",
    "hour_sin",
    "hour_cos",
    "dow_sin",
    "dow_cos",
    "is_weekend",
    *(f"service_{s}" for s in SERVICES),
    "channel_n",
    "channel_log_median_d7",
    "channel_log_spread_d7",
    "days_since_last_post",
    "trend_relevance",
    "sensitive",
)


def local_time(at: datetime, timezone: str | None) -> datetime:
    if timezone:
        try:
            return at.astimezone(ZoneInfo(timezone))
        except ZoneInfoNotFoundError:
            pass
    return at


def build_features(
    post: PostInput, stats: ChannelStats, trend_relevance: float, sensitive: bool
) -> dict[str, float]:
    local = local_time(post.at, post.timezone)
    hour = local.hour + local.minute / 60
    dow = local.weekday()
    mimes = [m.lower() for m in post.asset_types]
    since = (
        min((post.at - stats.last_at).total_seconds() / 86400, 30.0)
        if stats.last_at and stats.last_at < post.at
        else 30.0
    )
    f: dict[str, float] = {
        "text_len": float(len(post.text)),
        "word_count": float(len(words(post.text))),
        "hashtag_count": float(len(hashtags(post.text))),
        "mention_count": float(len(mentions(post.text))),
        "url_count": float(len(urls(post.text))),
        "emoji_count": float(emoji_count(post.text)),
        "is_question": 1.0 if "?" in post.text else 0.0,
        "asset_count": float(len(mimes)),
        "has_image": 1.0 if any(m.startswith("image") for m in mimes) else 0.0,
        "has_video": 1.0 if any(m.startswith("video") for m in mimes) else 0.0,
        "hour_sin": math.sin(2 * math.pi * hour / 24),
        "hour_cos": math.cos(2 * math.pi * hour / 24),
        "dow_sin": math.sin(2 * math.pi * dow / 7),
        "dow_cos": math.cos(2 * math.pi * dow / 7),
        "is_weekend": 1.0 if dow >= 5 else 0.0,
        "channel_n": float(stats.n),
        "channel_log_median_d7": stats.log_median[-1] if stats.log_median else 0.0,
        "channel_log_spread_d7": (stats.log_q90[-1] - stats.log_q10[-1]) if stats.n else 0.0,
        "days_since_last_post": since,
        "trend_relevance": float(trend_relevance),
        "sensitive": 1.0 if sensitive else 0.0,
    }
    for s in SERVICES:
        f[f"service_{s}"] = 1.0 if post.service == s else 0.0
    return f


def vector(f: dict[str, float]) -> list[float]:
    return [f[name] for name in FEATURES]
