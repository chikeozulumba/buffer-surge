"""Best posting slots for a post that hasn't gone out yet.

Every hour from 07:00 to 22:00 local time over the next 7 days is a
candidate. Each candidate's score is its expected day-7 log total relative
to the others, from up to two sources:

- the LightGBM day-7 median, when a promoted model forecasts this post
  (it knows how hour and weekday move posts on this service), and
- this channel's own timing: how its past posts did by hour of day,
  smoothed and shrunk towards zero until there are enough of them.

With neither, a gentle built-in "typical" curve stands in (late morning and
early evening). The result is the best slot per day, top 3 days, with the
lift against the post's own time (or the typical candidate, for drafts).
"""

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np

from surge_ml.features import DAYS, HistoryPost, PostInput, local_time

CANDIDATE_HOURS = range(7, 23)
HORIZON = timedelta(days=7)
# Too soon to reschedule to.
LEAD = timedelta(minutes=45)
MAX_SLOTS = 3
# Slots must beat the post's own time by this much to be worth suggesting.
MIN_LIFT = 0.03

MIN_HISTORY_FOR_CHANNEL_TIMING = 8
BANDWIDTH_HOURS = 2.0
# Pseudo-count of "no effect" posts: an hour needs real support to move far from zero.
SHRINK = 3.0


SlotBasis = Literal["model", "channel", "typical"]


@dataclass(frozen=True)
class Slot:
    at: datetime
    lift: float
    basis: SlotBasis
    """What the suggestion rests on: the model, the channel's own timing, or the default curve."""


def zone(timezone: str | None) -> ZoneInfo | None:
    if not timezone:
        return None
    try:
        return ZoneInfo(timezone)
    except ZoneInfoNotFoundError:
        return None


def candidate_times(now: datetime, timezone: str | None) -> list[datetime]:
    """On-the-hour local times in the posting window, from now + LEAD to 7 days out."""
    tz = zone(timezone)
    local_now = now.astimezone(tz) if tz else now
    out: list[datetime] = []
    for d in range(8):
        day = (local_now + timedelta(days=d)).date()
        for h in CANDIDATE_HOURS:
            t = datetime(day.year, day.month, day.day, h, tzinfo=tz or now.tzinfo)
            if now + LEAD <= t <= now + HORIZON:
                out.append(t)
    return out


def _hour(at: datetime, timezone: str | None) -> float:
    local = local_time(at, timezone)
    return local.hour + local.minute / 60


def _circular(a: float, b: float) -> float:
    d = abs(a - b) % 24
    return min(d, 24 - d)


def channel_timing(
    history: Sequence[HistoryPost], timezone: str | None
) -> Callable[[float], float] | None:
    """Hour of day → this channel's smoothed log residual at that hour, or None if too few posts."""
    full = [h for h in history if len(h.curve) == DAYS]
    if len(full) < MIN_HISTORY_FOR_CHANNEL_TIMING:
        return None
    logs = np.log1p(np.array([h.curve[-1] for h in full], dtype=np.float64))
    resid = logs - float(np.median(logs))
    hours = [_hour(h.at, timezone) for h in full]

    def at_hour(hour: float) -> float:
        w = np.array([math.exp(-0.5 * (_circular(hour, h) / BANDWIDTH_HOURS) ** 2) for h in hours])
        return float((w * resid).sum() / (w.sum() + SHRINK))

    return at_hour


def typical_timing(hour: float) -> float:
    """A mild default: late morning and early evening, quiet late at night."""
    return 0.06 * math.exp(-0.5 * ((hour - 10.5) / 2) ** 2) + 0.05 * math.exp(
        -0.5 * ((hour - 18.5) / 2) ** 2
    )


def best_slots(
    post: PostInput,
    *,
    now: datetime,
    scheduled_at: datetime | None,
    history: Sequence[HistoryPost],
    model_scores: Callable[[list[PostInput]], list[float]] | None = None,
) -> list[Slot]:
    """Up to 3 slots, one per day, sorted by time.

    `scheduled_at` is the post's due time (None for drafts). `model_scores`
    maps posts to day-7 log medians; without it only timing is used.
    """
    candidates = candidate_times(now, post.timezone)
    if not candidates:
        return []
    channel = channel_timing(history, post.timezone)
    timing = channel or (None if model_scores else typical_timing)
    basis: SlotBasis = "channel" if channel else "model" if model_scores else "typical"

    def score_all(times: list[datetime]) -> np.ndarray:
        s = np.zeros(len(times))
        if model_scores:
            variants = [
                PostInput(post.service, post.text, post.asset_types, t, post.timezone)
                for t in times
            ]
            s += np.asarray(model_scores(variants), dtype=np.float64)
        if timing:
            s += np.asarray([timing(_hour(t, post.timezone)) for t in times])
        return s

    scores = score_all(candidates)
    if scheduled_at is not None:
        reference = float(score_all([scheduled_at])[0])
    else:
        reference = float(np.median(scores))

    # Best candidate per local day.
    best: dict[object, tuple[float, datetime]] = {}
    for t, s in zip(candidates, scores, strict=True):
        day = t.date()
        if day not in best or s > best[day][0]:
            best[day] = (float(s), t)
    top = sorted(best.values(), key=lambda x: -x[0])[:MAX_SLOTS]
    slots = [Slot(t, round(math.expm1(s - reference), 3), basis) for s, t in top]
    if scheduled_at is not None:
        # Don't suggest the post's own time, or ones no better than it.
        apart = timedelta(hours=1)
        slots = [s for s in slots if s.lift >= MIN_LIFT and abs(s.at - scheduled_at) >= apart]
    return sorted(slots, key=lambda s: s.at)
