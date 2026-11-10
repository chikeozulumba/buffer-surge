"""Models and the backtest on the synthetic dataset (the M5 release gate)."""

from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pytest

from surge_ml.backtest import main as backtest_main
from surge_ml.dataset import build_examples
from surge_ml.features import DAYS, ChannelStats
from surge_ml.models import (
    GATE_COVERAGE,
    ModelBundle,
    Priors,
    backtest,
    load_current,
    monotonic,
    promote,
)
from surge_ml.synthetic import generate


@pytest.fixture(scope="module")
def trained() -> tuple[ModelBundle, object, list]:
    examples = build_examples(generate())
    bundle, report = backtest(examples)
    return bundle, report, examples


def test_backtest_beats_the_naive_baseline_with_80_percent_coverage(trained):
    _, report, _ = trained
    print("\n" + report.table())
    assert report.n_test > 300
    # The approved defaults: beat naive on pinball loss, P10–P90 coverage about 80%.
    assert report.model_pinball < report.naive_pinball
    assert GATE_COVERAGE[0] <= report.model_coverage <= GATE_COVERAGE[1]
    assert abs(report.model_coverage - 0.8) < 0.06
    assert report.model_mae_d7 < report.naive_mae_d7
    assert report.passes_gate


def test_every_forecast_is_ordered_and_cumulative(trained):
    bundle, _, examples = trained
    for e in examples[-50:]:
        q = bundle.predict_log(e.features, e.stats, e.service)
        assert q.shape == (DAYS, 3)
        assert np.all(q[:, 0] <= q[:, 1]) and np.all(q[:, 1] <= q[:, 2])
        assert np.all(np.diff(q, axis=0) >= 0)


def test_monotonic_repairs_crossed_and_falling_quantiles():
    raw = np.array([[5.0, 4.0, 6.0], [4.5, 4.8, 5.5]] + [[6.0, 6.5, 7.0]] * 6)
    fixed = monotonic(raw)
    assert fixed[0].tolist() == [4.0, 5.0, 6.0]
    assert fixed[1].tolist() == [4.5, 5.0, 6.0]


def test_drivers_are_labelled_and_point_the_right_way(trained):
    bundle, _, examples = trained
    video = next(e for e in examples[-200:] if e.features["has_video"] == 1.0)
    drivers = bundle.drivers(video.features)
    assert 1 <= len(drivers) <= 3
    assert all(d.label and abs(d.effect) >= 0.02 for d in drivers)
    media = [d for d in drivers if d.feature == "media"]
    # The synthetic data gives video a large lift; when it's a top driver it must be positive.
    if media:
        assert media[0].label == "Includes a video" and media[0].effect > 0


def test_save_load_and_promote(tmp_path: Path, trained):
    bundle, _, examples = trained
    bundle.save(tmp_path)
    assert load_current(tmp_path) is None
    promote(tmp_path, bundle.version)
    loaded = load_current(tmp_path)
    assert loaded is not None and loaded.version == bundle.version
    e = examples[-1]
    np.testing.assert_allclose(
        loaded.predict_log(e.features, e.stats, e.service),
        bundle.predict_log(e.features, e.stats, e.service),
    )


def test_service_prior_defaults_until_there_is_data():
    prior = monotonic(Priors().for_service("instagram"))
    assert prior.shape == (DAYS, 3)
    d7 = np.expm1(prior[-1])
    assert d7[0] < d7[1] < d7[2]
    assert round(float(d7[1])) == 900
    empty = ChannelStats(0, last_at=datetime(2026, 1, 1, tzinfo=UTC))
    assert empty.n == 0


def test_backtest_cli_prints_error_vs_naive(capsys):
    assert backtest_main(["--synthetic", "--channels", "30", "--posts", "40"]) == 0
    out = capsys.readouterr().out
    assert "LightGBM" in out and "naive" in out
    assert "release gate: PASS" in out


def test_training_starts_from_60_posts_behind_the_same_gate(tmp_path):
    from surge_ml.train import MIN_TRAINING_POSTS, train_and_maybe_promote

    assert MIN_TRAINING_POSTS == 60
    few = generate(channels=4, posts_per_channel=10)  # 40 posts: too few to train
    assert train_and_maybe_promote(few, tmp_path)["reason"] == "not_enough_data"
    enough = generate(channels=4, posts_per_channel=20)  # 80 posts
    result = train_and_maybe_promote(enough, tmp_path)
    assert result["status"] in ("promoted", "rejected")
    assert result["backtest"]["n_test"] >= 15
    # Promoted only with the gate passed on the held-out quarter.
    if result["status"] == "promoted":
        assert result["backtest"]["model_pinball"] < result["backtest"]["naive_pinball"]
