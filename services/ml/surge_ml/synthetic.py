"""A synthetic post dataset with known effects, for the backtest and tests.

Channels differ in base reach; within a channel, video, posting hour,
weekday, hashtags, links, questions, trend relevance and sensitive moments
move a post's 7-day total. A model that learns those should beat the naive
"this channel's usual" baseline.
"""

import math
from datetime import UTC, datetime, timedelta

import numpy as np

from surge_ml.dataset import RawPost
from surge_ml.features import PostInput

SERVICE_CURVES = {
    "instagram": (0.45, 0.66, 0.77, 0.84, 0.89, 0.93, 0.97, 1.0),
    "linkedin": (0.30, 0.55, 0.70, 0.80, 0.87, 0.92, 0.96, 1.0),
    "tiktok": (0.25, 0.45, 0.60, 0.72, 0.82, 0.90, 0.96, 1.0),
    "facebook": (0.50, 0.70, 0.80, 0.86, 0.91, 0.94, 0.97, 1.0),
}
WORDS = (
    "launch collection studio design coffee travel recipe workshop team hiring product "
    "summer sale behind scenes tips guide story community event webinar update"
).split()


def generate(channels: int = 40, posts_per_channel: int = 45, seed: int = 11) -> list[RawPost]:
    rng = np.random.default_rng(seed)
    start = datetime(2026, 3, 1, tzinfo=UTC)
    services = list(SERVICE_CURVES)
    out: list[RawPost] = []
    for c in range(channels):
        service = services[c % len(services)]
        base = rng.normal(math.log(800), 0.9)  # channels differ a lot in reach
        peak_hour = rng.uniform(8, 19)
        t = start + timedelta(hours=float(rng.uniform(0, 72)))
        for _ in range(posts_per_channel):
            t += timedelta(hours=float(rng.uniform(30, 130)))
            hour = int(rng.integers(6, 23))
            at = t.replace(hour=hour, minute=int(rng.integers(0, 60)))
            video = rng.random() < 0.25
            images = 0 if video else int(rng.choice([0, 1, 1, 2, 3]))
            n_tags = int(rng.integers(0, 8))
            link = rng.random() < 0.3
            question = rng.random() < 0.2
            trend = float(rng.beta(1.2, 6))
            sensitive = rng.random() < 0.05
            body = " ".join(rng.choice(WORDS, size=int(rng.integers(6, 40))))
            text = (
                body
                + ("?" if question else ".")
                + (" https://example.com/x" if link else "")
                + "".join(f" #{w}" for w in rng.choice(WORDS, size=n_tags))
            )
            log7 = (
                base
                + (0.45 if video else 0.12 * min(images, 2))
                - 0.35 * (abs(hour - peak_hour) / 12) ** 1.5
                + (0.15 if at.weekday() >= 5 and service in ("instagram", "tiktok") else 0.0)
                - (0.2 if at.weekday() >= 5 and service == "linkedin" else 0.0)
                + 0.05 * min(n_tags, 4)
                - 0.04 * max(n_tags - 4, 0)
                - (0.18 if link else 0.0)
                + (0.08 if question else 0.0)
                + 0.9 * trend
                - (0.35 if sensitive else 0.0)
                + rng.normal(0, 0.3)
            )
            total = math.exp(log7)
            shape = np.asarray(SERVICE_CURVES[service]) * rng.normal(1, 0.03, 8)
            curve = (
                np.maximum.accumulate(np.clip(shape, 0.05, None)) / shape.max() * total
            ).tolist()
            out.append(
                RawPost(
                    channel_id=f"ch{c}",
                    post=PostInput(
                        service=service,
                        text=text,
                        asset_types=["video/mp4"] if video else ["image/jpeg"] * images,
                        at=at,
                    ),
                    curve=[round(v, 1) for v in curve],
                    trend_relevance=trend,
                    sensitive=sensitive,
                )
            )
    return out
