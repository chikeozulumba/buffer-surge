from surge_ml.horizon import fit_horizon

CURVE = [400, 620, 730, 800, 850, 880, 900, 915]
DAYS = [{"day": d, "p10": v * 0.5, "p50": v, "p90": v * 2} for d, v in enumerate(CURVE)]


def test_shorter_timelines_keep_the_first_days():
    assert [d["day"] for d in fit_horizon(DAYS, 1)] == [0, 1]
    assert fit_horizon(DAYS, 3)[-1]["p50"] == 800
    assert len(fit_horizon(DAYS, 7)) == 8


def test_longer_timelines_extend_with_slowing_growth_and_a_wider_band():
    out = fit_horizon(DAYS, 30)
    assert [d["day"] for d in out] == list(range(31))
    assert out[:8] == DAYS
    p50 = [d["p50"] for d in out]
    inc = [b - a for a, b in zip(p50, p50[1:], strict=False)]
    assert all(b <= a + 1e-9 for a, b in zip(inc[7:], inc[8:], strict=False)), "growth slows"
    assert all(b >= a for a, b in zip(p50, p50[1:], strict=False)), "cumulative"
    assert p50[-1] < 1100  # flattens out
    for d in out:
        assert d["p10"] <= d["p50"] <= d["p90"]
    band = lambda d: d["p90"] - d["p10"]  # noqa: E731
    assert band(out[30]) > band(out[7])
