import pytest
from pydantic import ValidationError

from surge_ml.queues import ForecastPayload, Queues


def test_queue_names_match_shared_package() -> None:
    assert Queues.FORECAST == "forecast"
    assert Queues.TRAIN == "train"


def test_forecast_payload_uses_camel_case_aliases() -> None:
    p = ForecastPayload.model_validate({"postId": "p1", "reason": "new"})
    assert p.post_id == "p1"
    with pytest.raises(ValidationError):
        ForecastPayload.model_validate({"postId": "", "reason": "new"})


def test_recheck_payload_carries_the_due_time():
    from surge_ml.queues import ForecastPayload

    p = ForecastPayload.model_validate(
        {"postId": "p1", "reason": "pre-publish-recheck", "dueAt": "2026-11-05T09:00:00.000Z"}
    )
    assert p.due_at is not None and p.due_at.isoformat() == "2026-11-05T09:00:00+00:00"
    assert ForecastPayload.model_validate({"postId": "p1", "reason": "new"}).due_at is None


def test_sentry_is_off_without_a_dsn():
    from surge_ml.worker import init_sentry

    assert init_sentry({}) is False
