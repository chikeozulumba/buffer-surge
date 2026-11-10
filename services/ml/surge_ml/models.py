"""Forecast models: quantile LightGBM per day, cold-start baselines, and the backtest.

Everything is modelled on log1p of the cumulative target metric. The
LightGBM models predict the residual from a baseline curve (the channel's
recent median, else its service's), so they learn what lifts or sinks a
post relative to its channel.
"""

import json
import math
from collections.abc import Sequence
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import lightgbm as lgb
import numpy as np
import numpy.typing as npt
import shap

from surge_ml.features import DAYS, DEFAULT_CURVE, FEATURES, SERVICES, ChannelStats, vector

QUANTILES = (0.1, 0.5, 0.9)
COVERAGE = 0.8  # P10–P90 should hold 80% of actuals

# Release gate (the M5 defaults the user approved, 2026-11-04): beat the naive
# baseline on pinball loss, with P10–P90 coverage close to 80%.
GATE_COVERAGE = (0.70, 0.90)

# Cold-start rules.
# Channel posts with results before a promoted model is used. The model is trained across
# every channel (its features include the channel's own history), and the release gate
# backtests it on posts with any amount of history, so one result is enough to scale it.
MIN_HISTORY_FOR_MODEL = 1
MIN_HISTORY_FOR_CHANNEL_BASELINE = 3
MIN_SERVICE_POSTS = 20  # posts across Surge before a service's own prior replaces the default

BASELINE_VERSION = "baseline-v1"

LogQ = npt.NDArray[np.float64]  # shape (DAYS, 3): log1p P10/P50/P90 per day

# Day-7 median and the share of it reached each day, for a service with no data yet.
DEFAULT_D7 = {
    "instagram": 900.0,
    "facebook": 500.0,
    "linkedin": 600.0,
    "twitter": 400.0,
    "tiktok": 1500.0,
    "threads": 300.0,
}
DEFAULT_BAND = (0.35, 2.6)  # P10 and P90 as multiples of the median


def monotonic(logq: LogQ) -> LogQ:
    """P10 ≤ P50 ≤ P90 each day, and every quantile non-decreasing over days (cumulative)."""
    out = np.sort(np.asarray(logq, dtype=np.float64), axis=1)
    out = np.maximum.accumulate(out, axis=0)
    return np.maximum(out, 0.0)


def pinball(y: float, q: float, alpha: float) -> float:
    d = y - q
    return max(alpha * d, (alpha - 1) * d)


# ── Training examples ────────────────────────────────────────────────────


@dataclass(frozen=True)
class Example:
    """A sent post with its 8-day curve, featurized from history before it."""

    channel_id: str
    service: str
    at: datetime
    features: dict[str, float]
    stats: ChannelStats
    curve: list[float]

    @property
    def log_curve(self) -> npt.NDArray[np.float64]:
        return np.log1p(np.asarray(self.curve, dtype=np.float64))


@dataclass
class Priors:
    """Per-service log quantile curves from data, used as baselines and cold-start priors."""

    service: dict[str, list[list[float]]] = field(default_factory=dict)
    service_n: dict[str, int] = field(default_factory=dict)
    global_q: list[list[float]] = field(default_factory=list)

    @staticmethod
    def fit(examples: Sequence[Example]) -> "Priors":
        p = Priors()
        if not examples:
            return p
        all_logs = np.array([e.log_curve for e in examples])
        p.global_q = np.quantile(all_logs, QUANTILES, axis=0).T.tolist()
        for s in {e.service for e in examples}:
            logs = np.array([e.log_curve for e in examples if e.service == s])
            p.service[s] = np.quantile(logs, QUANTILES, axis=0).T.tolist()
            p.service_n[s] = len(logs)
        return p

    def for_service(self, service: str) -> LogQ:
        """Data-backed prior when Surge has enough posts on this service, else the default."""
        if self.service_n.get(service, 0) >= MIN_SERVICE_POSTS:
            return np.asarray(self.service[service])
        d7 = DEFAULT_D7.get(service, 500.0)
        lo, hi = DEFAULT_BAND
        rows = [[d7 * f * lo, d7 * f, d7 * f * hi] for f in DEFAULT_CURVE]
        return np.log1p(np.asarray(rows))


def channel_baseline(stats: ChannelStats) -> LogQ:
    """The naive forecast: the channel's own recent P10/P50/P90 per day."""
    return monotonic(np.column_stack([stats.log_q10, stats.log_median, stats.log_q90]))


def naive_forecast(stats: ChannelStats, service: str, priors: Priors) -> LogQ:
    if stats.n >= MIN_HISTORY_FOR_CHANNEL_BASELINE:
        return channel_baseline(stats)
    return monotonic(priors.for_service(service))


# ── LightGBM bundle ──────────────────────────────────────────────────────

LGB_PARAMS: dict[str, Any] = {
    "objective": "quantile",
    "learning_rate": 0.05,
    "num_leaves": 15,
    "min_data_in_leaf": 20,
    "feature_fraction": 0.9,
    "bagging_fraction": 0.9,
    "bagging_freq": 1,
    "lambda_l2": 1.0,
    "verbose": -1,
    "seed": 7,
    "deterministic": True,
    "num_threads": 2,
}
NUM_ROUNDS = 250

# Features grouped into the drivers people see.
DRIVER_GROUPS: dict[str, tuple[str, ...]] = {
    "hour": ("hour_sin", "hour_cos"),
    "day": ("dow_sin", "dow_cos", "is_weekend"),
    "media": ("asset_count", "has_image", "has_video"),
    "hashtags": ("hashtag_count",),
    "length": ("text_len", "word_count"),
    "mentions": ("mention_count",),
    "link": ("url_count",),
    "emoji": ("emoji_count",),
    "question": ("is_question",),
    "history": ("channel_n", "channel_log_median_d7", "channel_log_spread_d7"),
    "cadence": ("days_since_last_post",),
    "trend": ("trend_relevance",),
    "sensitive": ("sensitive",),
    "service": tuple(f"service_{s}" for s in SERVICES),
}


def offsets(stats: ChannelStats, service: str, priors: Priors) -> npt.NDArray[np.float64]:
    """Baseline log curve (P50) the models predict residuals from."""
    if stats.n >= MIN_HISTORY_FOR_CHANNEL_BASELINE:
        return np.asarray(stats.log_median, dtype=np.float64)
    return np.asarray(priors.for_service(service), dtype=np.float64)[:, 1]


@dataclass
class Driver:
    feature: str
    label: str
    effect: float  # multiplicative effect on the day-7 median: 0.12 = +12%


@dataclass
class ModelBundle:
    version: str
    boosters: dict[tuple[int, int], Any]
    priors: Priors
    conformal: list[float]
    """Per-day widening (log space) of P10/P90 from split-conformal calibration."""
    metrics: dict[str, float] = field(default_factory=dict)
    trained_at: str = ""
    _explainer: Any = None

    # Prediction

    def predict_log(self, features: dict[str, float], stats: ChannelStats, service: str) -> LogQ:
        x = np.asarray([vector(features)], dtype=np.float64)
        base = offsets(stats, service, self.priors)
        out = np.zeros((DAYS, len(QUANTILES)))
        for d in range(DAYS):
            for qi in range(len(QUANTILES)):
                out[d, qi] = float(self.boosters[(d, qi)].predict(x)[0]) + base[d]
            out[d, 0] -= self.conformal[d]
            out[d, 2] += self.conformal[d]
        return monotonic(out)

    def day7_median_logs(self, rows: Sequence[dict[str, float]]) -> list[float]:
        """Day-7 median residuals for many feature rows at once (best slots).

        Without the channel offset, which is the same for every row, so only
        differences between rows mean anything.
        """
        x = np.asarray([vector(f) for f in rows], dtype=np.float64)
        return [float(v) for v in self.boosters[(DAYS - 1, 1)].predict(x)]

    def drivers(self, features: dict[str, float], limit: int = 3) -> list[Driver]:
        """SHAP contributions of the day-7 P50 model, grouped and labelled."""
        if self._explainer is None:
            self._explainer = shap.TreeExplainer(self.boosters[(DAYS - 1, 1)])
        x = np.asarray([vector(features)], dtype=np.float64)
        contrib = np.asarray(self._explainer.shap_values(x))[0]
        index = {name: i for i, name in enumerate(FEATURES)}
        grouped = [
            (group, float(sum(contrib[index[f]] for f in members)))
            for group, members in DRIVER_GROUPS.items()
        ]
        grouped.sort(key=lambda g: -abs(g[1]))
        out: list[Driver] = []
        for group, c in grouped:
            effect = math.expm1(c)
            if abs(effect) < 0.02 or len(out) >= limit:
                continue
            out.append(Driver(group, driver_label(group, features, effect), round(effect, 3)))
        return out

    # Persistence

    def save(self, root: Path) -> Path:
        d = root / self.version
        d.mkdir(parents=True, exist_ok=True)
        for (day, qi), booster in self.boosters.items():
            booster.save_model(str(d / f"day{day}_q{qi}.txt"))
        meta = {
            "version": self.version,
            "trained_at": self.trained_at,
            "features": list(FEATURES),
            "quantiles": list(QUANTILES),
            "conformal": self.conformal,
            "metrics": self.metrics,
            "priors": asdict(self.priors),
        }
        (d / "meta.json").write_text(json.dumps(meta, indent=2))
        return d

    @staticmethod
    def load(path: Path) -> "ModelBundle":
        meta = json.loads((path / "meta.json").read_text())
        if meta["features"] != list(FEATURES):
            raise ValueError(f"model {meta['version']} was trained on different features")
        boosters = {
            (d, qi): lgb.Booster(model_file=str(path / f"day{d}_q{qi}.txt"))
            for d in range(DAYS)
            for qi in range(len(QUANTILES))
        }
        return ModelBundle(
            version=meta["version"],
            boosters=boosters,
            priors=Priors(**meta["priors"]),
            conformal=[float(c) for c in meta["conformal"]],
            metrics=meta.get("metrics", {}),
            trained_at=meta.get("trained_at", ""),
        )


CURRENT_FILE = "current"


def promote(root: Path, version: str) -> None:
    (root / CURRENT_FILE).write_text(version)


def load_current(root: Path) -> ModelBundle | None:
    pointer = root / CURRENT_FILE
    if not pointer.exists():
        return None
    return ModelBundle.load(root / pointer.read_text().strip())


def _fit_boosters(examples: Sequence[Example], priors: Priors) -> dict[tuple[int, int], Any]:
    x = np.asarray([vector(e.features) for e in examples], dtype=np.float64)
    resid = np.asarray(
        [e.log_curve - offsets(e.stats, e.service, priors) for e in examples], dtype=np.float64
    )
    boosters: dict[tuple[int, int], Any] = {}
    for d in range(DAYS):
        data = lgb.Dataset(x, label=resid[:, d], feature_name=list(FEATURES), free_raw_data=False)
        for qi, alpha in enumerate(QUANTILES):
            boosters[(d, qi)] = lgb.train({**LGB_PARAMS, "alpha": alpha}, data, NUM_ROUNDS)
    return boosters


def train(examples: Sequence[Example], version: str | None = None) -> ModelBundle:
    """Fit on the older 80%, calibrate the P10–P90 band on the newest 20% (split conformal)."""
    ordered = sorted(examples, key=lambda e: e.at)
    if len(ordered) < 50:
        raise ValueError(f"need at least 50 examples to train, got {len(ordered)}")
    cut = int(len(ordered) * 0.8)
    fit, cal = ordered[:cut], ordered[cut:]
    priors = Priors.fit(fit)
    bundle = ModelBundle(
        version=version or f"lgbm-{datetime.now(UTC):%Y%m%d%H%M}",
        boosters=_fit_boosters(fit, priors),
        priors=priors,
        conformal=[0.0] * DAYS,
        trained_at=datetime.now(UTC).isoformat(),
    )
    # Conformity score: how far outside [P10, P90] each calibration actual falls.
    scores = np.zeros((len(cal), DAYS))
    for i, e in enumerate(cal):
        raw = _raw_log(bundle, e)
        scores[i] = np.maximum(raw[:, 0] - e.log_curve, e.log_curve - raw[:, 2])
    level = min(1.0, math.ceil((len(cal) + 1) * COVERAGE) / len(cal))
    bundle.conformal = np.quantile(scores, level, axis=0).tolist()
    return bundle


def _raw_log(bundle: ModelBundle, e: Example) -> LogQ:
    """Uncalibrated, unsorted predictions (for conformal scores)."""
    x = np.asarray([vector(e.features)], dtype=np.float64)
    base = offsets(e.stats, e.service, bundle.priors)
    return np.asarray(
        [
            [float(bundle.boosters[(d, qi)].predict(x)[0]) + base[d] for qi in range(3)]
            for d in range(DAYS)
        ]
    )


def driver_label(group: str, f: dict[str, float], effect: float) -> str:
    if group == "hour":
        hour = round((math.degrees(math.atan2(f["hour_sin"], f["hour_cos"])) % 360) / 15) % 24
        return f"Posting at {hour:02d}:00"
    if group == "day":
        return "Posting at the weekend" if f["is_weekend"] else "Posting on a weekday"
    if group == "media":
        if f["has_video"]:
            return "Includes a video"
        if f["asset_count"]:
            n = int(f["asset_count"])
            return f"Includes {n} image{'s' if n > 1 else ''}"
        return "No image or video"
    if group == "hashtags":
        n = int(f["hashtag_count"])
        return f"{n} hashtag{'s' if n != 1 else ''}" if n else "No hashtags"
    if group == "length":
        n = int(f["word_count"])
        return f"{'Longer' if n > 40 else 'Shorter'} caption ({n} words)"
    if group == "mentions":
        return "Mentions other accounts" if f["mention_count"] else "No mentions"
    if group == "link":
        return "Includes a link" if f["url_count"] else "No link"
    if group == "emoji":
        return "Uses emoji" if f["emoji_count"] else "No emoji"
    if group == "question":
        return "Asks a question" if f["is_question"] else "No question"
    if group == "history":
        return "This channel's recent posts"
    if group == "cadence":
        days = f["days_since_last_post"]
        return "First post in a while" if days >= 7 else f"{days:.0f} days since the last post"
    if group == "trend":
        return (
            "Matches a current trend" if f["trend_relevance"] >= 0.3 else "No current trend match"
        )
    if group == "sensitive":
        return "Touches a sensitive moment" if f["sensitive"] else "No sensitive topics"
    if group == "service":
        return "Platform"
    return group


# ── Backtest ─────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class BacktestReport:
    n_train: int
    n_test: int
    model_pinball: float
    naive_pinball: float
    model_coverage: float
    naive_coverage: float
    model_mae_d7: float
    naive_mae_d7: float
    model_mape_d7: float
    naive_mape_d7: float

    @property
    def passes_gate(self) -> bool:
        lo, hi = GATE_COVERAGE
        return self.model_pinball < self.naive_pinball and lo <= self.model_coverage <= hi

    def table(self) -> str:
        rows = [
            ("pinball loss (log, days 0–7, P10/P50/P90)", self.model_pinball, self.naive_pinball),
            ("P10–P90 coverage (target 80%)", self.model_coverage, self.naive_coverage),
            ("day-7 P50 MAE (log)", self.model_mae_d7, self.naive_mae_d7),
            ("day-7 P50 median abs % error", self.model_mape_d7, self.naive_mape_d7),
        ]
        lines = [
            f"Backtest: {self.n_train} posts to train, {self.n_test} newer posts to test",
            f"{'metric':<44}{'LightGBM':>12}{'naive':>12}",
        ]
        for name, m, n in rows:
            pct = "coverage" in name or "%" in name
            lines.append(
                f"{name:<44}{m:>12.1%}{n:>12.1%}" if pct else f"{name:<44}{m:>12.4f}{n:>12.4f}"
            )
        improvement = 1 - self.model_pinball / self.naive_pinball if self.naive_pinball else 0.0
        lines.append(f"pinball improvement over naive: {improvement:.1%}")
        lines.append(
            f"release gate: {'PASS' if self.passes_gate else 'FAIL'} "
            f"(beat naive pinball, coverage {GATE_COVERAGE[0]:.0%}–{GATE_COVERAGE[1]:.0%})"
        )
        return "\n".join(lines)


def evaluate(bundle: ModelBundle, test: Sequence[Example], priors: Priors) -> BacktestReport:
    def score(pred: LogQ, e: Example) -> tuple[float, float, float]:
        y = e.log_curve
        loss = float(
            np.mean(
                [
                    pinball(y[d], pred[d, qi], a)
                    for d in range(DAYS)
                    for qi, a in enumerate(QUANTILES)
                ]
            )
        )
        mae = abs(y[-1] - pred[-1, 1])
        actual = e.curve[-1]
        ape = abs(math.expm1(pred[-1, 1]) - actual) / actual if actual > 0 else 0.0
        return loss, mae, ape

    m_loss: list[float] = []
    n_loss: list[float] = []
    m_cov: list[float] = []
    n_cov: list[float] = []
    m_mae: list[float] = []
    n_mae: list[float] = []
    m_ape: list[float] = []
    n_ape: list[float] = []
    for e in test:
        mp = bundle.predict_log(e.features, e.stats, e.service)
        npred = naive_forecast(e.stats, e.service, priors)
        y = e.log_curve
        for pred, losses, covs, maes, apes in (
            (mp, m_loss, m_cov, m_mae, m_ape),
            (npred, n_loss, n_cov, n_mae, n_ape),
        ):
            loss, mae, ape = score(pred, e)
            losses.append(loss)
            covs.extend(float(pred[d, 0] <= y[d] <= pred[d, 2]) for d in range(DAYS))
            maes.append(mae)
            apes.append(ape)
    return BacktestReport(
        n_train=0,
        n_test=len(test),
        model_pinball=float(np.mean(m_loss)),
        naive_pinball=float(np.mean(n_loss)),
        model_coverage=float(np.mean(m_cov)),
        naive_coverage=float(np.mean(n_cov)),
        model_mae_d7=float(np.mean(m_mae)),
        naive_mae_d7=float(np.mean(n_mae)),
        model_mape_d7=float(np.median(m_ape)),
        naive_mape_d7=float(np.median(n_ape)),
    )


def backtest(
    examples: Sequence[Example], test_fraction: float = 0.25
) -> tuple[ModelBundle, BacktestReport]:
    """Time-ordered split: train on older posts, test on the newest `test_fraction`."""
    ordered = sorted(examples, key=lambda e: e.at)
    cut = int(len(ordered) * (1 - test_fraction))
    train_set, test_set = ordered[:cut], ordered[cut:]
    bundle = train(train_set)
    report = evaluate(bundle, test_set, bundle.priors)
    report = BacktestReport(**{**asdict(report), "n_train": len(train_set)})
    bundle.metrics = {k: float(v) for k, v in asdict(report).items()}
    return bundle, report
