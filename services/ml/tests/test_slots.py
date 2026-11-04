"""Best slots: candidates, channel timing and the lift against the post's own time."""

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import numpy as np

from surge_ml.features import HistoryPost, PostInput
from surge_ml.slots import (
    LEAD,
    best_slots,
    candidate_times,
    channel_timing,
    typical_timing,
)

NOW = datetime(2026, 11, 4, 12, 0, tzinfo=UTC)
LONDON = "Europe/London"
CURVE_SHAPE = [0.45, 0.66, 0.77, 0.84, 0.89, 0.93, 0.97, 1.0]


def post(tz: str | None = LONDON) -> PostInput:
    return PostInput("instagram", "New drop #studio", ["image/jpeg"], NOW, tz)


def history_peaking_at(peak: float, n: int = 40, tz: str = LONDON, seed: int = 3):
    """A channel whose posts do best near `peak` local time (like the synthetic data)."""
    rng = np.random.default_rng(seed)
    out = []
    for i in range(n):
        hour = int(rng.integers(7, 23))
        local = datetime(2026, 9, 1, hour, tzinfo=ZoneInfo(tz)) + timedelta(days=i)
        total = 1000 * np.exp(-0.6 * (abs(hour - peak) / 12) ** 1.5 + rng.normal(0, 0.08))
        out.append(HistoryPost(local.astimezone(UTC), [total * f for f in CURVE_SHAPE]))
    return out


def local_hour(iso_or_dt: datetime, tz: str = LONDON) -> int:
    return iso_or_dt.astimezone(ZoneInfo(tz)).hour


def test_candidates_are_on_the_hour_inside_the_window_in_local_time():
    times = candidate_times(NOW, "America/New_York")
    assert times, "expected candidates"
    assert all(NOW + LEAD <= t <= NOW + timedelta(days=7) for t in times)
    ny = ZoneInfo("America/New_York")
    assert {t.astimezone(ny).hour for t in times} == set(range(7, 23))
    assert all(t.minute == 0 for t in times)


def test_channel_timing_needs_history_and_finds_the_peak():
    assert channel_timing(history_peaking_at(18, n=5), LONDON) is None
    timing = channel_timing(history_peaking_at(18), LONDON)
    assert timing is not None
    assert timing(18) > timing(12) > timing(7)


def test_slots_follow_the_channels_own_best_hours():
    slots = best_slots(
        post(), now=NOW, scheduled_at=None, history=history_peaking_at(19), model_scores=None
    )
    assert 1 <= len(slots) <= 3
    assert all(abs(local_hour(s.at) - 19) <= 2 for s in slots)
    assert len({s.at.date() for s in slots}) == len(slots), "one slot per day"
    assert [s.at for s in slots] == sorted(s.at for s in slots)
    assert all(s.lift > 0 for s in slots)
    assert {s.basis for s in slots} == {"channel"}


def test_a_post_already_at_its_best_time_gets_no_suggestions():
    history = history_peaking_at(19)
    at_peak = datetime(2026, 11, 5, 19, tzinfo=ZoneInfo(LONDON))
    slots = best_slots(post(), now=NOW, scheduled_at=at_peak, history=history)
    assert all(s.lift >= 0.03 for s in slots)
    assert all(abs(s.at - at_peak) >= timedelta(hours=1) for s in slots)
    # A poor time gets suggestions with a real lift.
    at_dawn = datetime(2026, 11, 5, 7, tzinfo=ZoneInfo(LONDON))
    moved = best_slots(post(), now=NOW, scheduled_at=at_dawn, history=history)
    assert moved and min(s.lift for s in moved) > 0.1


def test_model_scores_drive_slots_when_the_channel_is_new():
    def prefers_mornings(variants: list[PostInput]) -> list[float]:
        return [-0.05 * abs(v.at.astimezone(ZoneInfo(LONDON)).hour - 9) for v in variants]

    slots = best_slots(
        post(), now=NOW, scheduled_at=None, history=[], model_scores=prefers_mornings
    )
    assert slots and all(local_hour(s.at) == 9 for s in slots)
    assert {s.basis for s in slots} == {"model"}


def test_typical_timing_without_model_or_history():
    assert typical_timing(10.5) > typical_timing(14) > typical_timing(2)
    slots = best_slots(post(), now=NOW, scheduled_at=None, history=[])
    assert slots and all(local_hour(s.at) in (10, 11) for s in slots)
    assert {s.basis for s in slots} == {"typical"}
