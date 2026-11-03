"""Turn sent posts with 8-day curves into training examples, without leakage.

Each post is featurized from its channel's history *before* it went out, in
time order, exactly as a forecast made at publishing time would see it.
"""

from collections import defaultdict
from dataclasses import dataclass

from surge_ml.features import (
    DAYS,
    HistoryPost,
    PostInput,
    build_features,
    channel_stats,
)
from surge_ml.models import Example


@dataclass(frozen=True)
class RawPost:
    channel_id: str
    post: PostInput
    curve: list[float] | None
    """Cumulative target for days 0–7, or None while the week isn't complete."""
    trend_relevance: float = 0.0
    sensitive: bool = False


def build_examples(raw: list[RawPost]) -> list[Example]:
    by_channel: dict[str, list[RawPost]] = defaultdict(list)
    for r in raw:
        by_channel[r.channel_id].append(r)
    examples: list[Example] = []
    for channel_id, posts in by_channel.items():
        history: list[HistoryPost] = []
        for r in sorted(posts, key=lambda p: p.post.at):
            stats = channel_stats(history)
            if r.curve is not None and len(r.curve) == DAYS:
                examples.append(
                    Example(
                        channel_id=channel_id,
                        service=r.post.service,
                        at=r.post.at,
                        features=build_features(r.post, stats, r.trend_relevance, r.sensitive),
                        stats=stats,
                        curve=r.curve,
                    )
                )
                history.append(HistoryPost(r.post.at, r.curve))
    return examples
