"""Typical effects: how a post's content, media and timing usually move its
reach, from patterns common across platforms. Hand-set and deliberately
mild; used wherever the channel has no trained model (caption ideas,
Compare, and the baseline forecasts). Values are on the log scale
(0.04 ≈ +4%).
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

from surge_ml.features import HistoryPost, PostInput, local_time
from surge_ml.slots import CANDIDATE_HOURS, channel_timing, typical_timing

# Past this many characters, a caption reads as long on the platform (feeds truncate it).
SOFT_LENGTH = {
    "twitter": 200,
    "threads": 300,
    "linkedin": 1300,
    "instagram": 600,
    "facebook": 300,
    "tiktok": 300,
}
# Hashtag counts that tend to do best, per platform.
HASHTAG_RANGE = {"instagram": (3, 5), "tiktok": (3, 5)}
DEFAULT_HASHTAG_RANGE = (1, 2)
# Platforms where a link in the caption tends to cut reach.
LINK_PENALTY = frozenset({"linkedin", "facebook", "twitter", "threads"})


# Platforms where video (and images) usually travel further than text alone.
VIDEO_LIFT = {
    "instagram": 0.06,
    "facebook": 0.06,
    "tiktok": 0.04,
    "linkedin": 0.05,
    "threads": 0.04,
}
IMAGE_LIFT = {"facebook": 0.03, "linkedin": 0.03, "twitter": 0.03, "threads": 0.03}
# The baseline forecasts move at most this far (log) on typical effects.
MAX_ADJUSTMENT = 0.3


@dataclass(frozen=True)
class Effect:
    feature: str
    label: str
    log_effect: float


def content_effects(f: dict[str, float], service: str) -> list[Effect]:
    """The caption's typical effects, one per rule that applies."""
    out: list[Effect] = []
    tags = int(f["hashtag_count"])
    low, high = HASHTAG_RANGE.get(service, DEFAULT_HASHTAG_RANGE)
    if tags == 0 and service in HASHTAG_RANGE:
        out.append(Effect("hashtag_count", "No hashtags", -0.03))
    elif tags > high:
        out.append(
            Effect(
                "hashtag_count",
                f"{tags} hashtags (more than {high})",
                -min(0.03 * (tags - high), 0.15),
            )
        )
    if f["is_question"]:
        out.append(Effect("is_question", "Asks a question", 0.04))
    if f["url_count"] and service in LINK_PENALTY:
        out.append(Effect("url_count", "A link in the caption", -0.06))
    soft = SOFT_LENGTH.get(service, 600)
    over = f["text_len"] - soft
    if over > 0:
        out.append(Effect("text_len", "A long caption", -min(0.02 + 0.05 * over / soft, 0.08)))
    if 1 <= f["emoji_count"] <= 3:
        out.append(Effect("emoji_count", "A few emoji", 0.01))
    elif f["emoji_count"] > 6:
        out.append(Effect("emoji_count", "Lots of emoji", -0.03))
    if f["trend_relevance"] > 0:
        out.append(
            Effect("trend_relevance", "Close to what's trending", 0.12 * f["trend_relevance"])
        )
    if f["sensitive"]:
        out.append(Effect("sensitive", "Touches a sensitive moment", -0.15))
    return out


def typical_content(f: dict[str, float], service: str) -> float:
    """A mild log-scale estimate of how a caption's content moves reach. Only
    differences between captions matter."""
    return sum(e.log_effect for e in content_effects(f, service))


def media_effect(f: dict[str, float], service: str) -> Effect | None:
    if f["has_video"] and service in VIDEO_LIFT:
        return Effect("has_video", "A video", VIDEO_LIFT[service])
    if f["has_image"] and not f["has_video"] and service in IMAGE_LIFT:
        return Effect("has_image", "An image", IMAGE_LIFT[service])
    return None


_TYPICAL_MEAN = sum(typical_timing(h) for h in CANDIDATE_HOURS) / len(CANDIDATE_HOURS)


def timing_effect(post: PostInput, history: Sequence[HistoryPost]) -> Effect | None:
    """The post's time of day: this channel's own timing once it has enough posts,
    else the typical curve (centred, so an average hour is no effect)."""
    local = local_time(post.at, post.timezone)
    hour = local.hour + local.minute / 60
    own = channel_timing(history, post.timezone)
    if own is not None:
        effect = own(hour)
        label = f"Posting at {local:%H:%M}: how this channel's posts do then"
    else:
        effect = typical_timing(hour) - _TYPICAL_MEAN
        label = f"Posting at {local:%H:%M}"
    return Effect("hour", label, effect) if abs(effect) >= 0.01 else None


def post_adjustment(
    f: dict[str, float], service: str, post: PostInput, history: Sequence[HistoryPost]
) -> tuple[float, list[Effect]]:
    """The total typical effect on a baseline forecast (capped) and its parts."""
    parts = content_effects(f, service)
    for extra in (media_effect(f, service), timing_effect(post, history)):
        if extra:
            parts.append(extra)
    total = sum(e.log_effect for e in parts)
    total = max(-MAX_ADJUSTMENT, min(MAX_ADJUSTMENT, total))
    return total, sorted(parts, key=lambda e: -abs(e.log_effect))


def as_multiplier(log_effect: float) -> float:
    return round(math.expm1(log_effect), 3)
