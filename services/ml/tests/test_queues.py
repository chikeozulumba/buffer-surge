import pytest
from pydantic import ValidationError

from pulse_ml.queues import ForecastPayload, Queues


def test_queue_names_match_shared_package() -> None:
    assert Queues.FORECAST == "forecast"
    assert Queues.TRAIN == "train"


def test_forecast_payload_uses_camel_case_aliases() -> None:
    p = ForecastPayload.model_validate({"postId": "p1", "reason": "new"})
    assert p.post_id == "p1"
    with pytest.raises(ValidationError):
        ForecastPayload.model_validate({"postId": "", "reason": "new"})
