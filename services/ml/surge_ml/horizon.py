"""Forecasts for a timeline other than the model's 7 days.

The model predicts cumulative P10/P50/P90 for days 0–7. Shorter timelines
keep the first days. Longer ones extend the curve: each day adds a share of
the day before's increase (the decay measured on days 5–7, clamped), and the
band widens a little per extra day, since nothing past day 7 is learned.
"""

from typing import Any

MODEL_DAYS = 7
# Bounds on how much of the previous day's increase each extra day adds.
MIN_DECAY, MAX_DECAY = 0.3, 0.92
# Extra band width per extended day (P10 down, P90 up), as a share of the increase.
WIDEN = 0.04


def _decay(values: list[float]) -> float:
    inc = [b - a for a, b in zip(values[-4:], values[-3:], strict=False)]
    ratios = [b / a for a, b in zip(inc, inc[1:], strict=False) if a > 0]
    if not ratios:
        return MIN_DECAY
    return min(max(sum(ratios) / len(ratios), MIN_DECAY), MAX_DECAY)


def fit_horizon(days: list[dict[str, Any]], horizon: int) -> list[dict[str, Any]]:
    """Days 0..horizon from a 0..7 forecast (trimmed, or extended past day 7)."""
    if horizon <= MODEL_DAYS:
        return days[: horizon + 1]
    out = [dict(d) for d in days]
    decay = {q: _decay([float(d[q]) for d in days]) for q in ("p10", "p50", "p90")}
    last = out[-1]
    inc = {q: float(days[-1][q]) - float(days[-2][q]) for q in ("p10", "p50", "p90")}
    for day in range(MODEL_DAYS + 1, horizon + 1):
        nxt: dict[str, Any] = {"day": day}
        for q in ("p10", "p50", "p90"):
            inc[q] = max(inc[q] * decay[q], 0.0)
            widen = WIDEN * (day - MODEL_DAYS) * inc["p50"]
            step = inc[q] - widen if q == "p10" else inc[q] + widen if q == "p90" else inc[q]
            nxt[q] = round(float(last[q]) + max(step, 0.0), 1)
        # Keep the band ordered.
        nxt["p10"] = min(nxt["p10"], nxt["p50"])
        nxt["p90"] = max(nxt["p90"], nxt["p50"])
        out.append(nxt)
        last = nxt
    return out
