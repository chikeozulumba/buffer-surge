"""The forecast pipeline for one post.

topics (Haiku 5.5) → embeddings and trend matching → flags (Jev) → features →
model by the cold-start rules → monotonic P10/P50/P90 for days 0–7 → drivers
(SHAP) → explanation (Haiku 5.5) → a `forecasts` row.

Cold-start rules:
- LightGBM when a promoted model exists and the channel has at least 5 posts
  with full 8-day metrics;
- else the channel baseline (its own recent P10/P50/P90) from 3 such posts;
- else the service prior (Surge-wide data for the platform once it has 20
  posts, otherwise built-in defaults), flagged as a first estimate.
"""

import logging
import math
import time
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import psycopg

from surge_ml import data
from surge_ml.dataset import build_examples
from surge_ml.embeddings import Embedder, Vector, cosine
from surge_ml.features import DAYS, PostInput, build_features, channel_stats
from surge_ml.horizon import fit_horizon
from surge_ml.llm import ExplainInput, Llm, TrendCandidate
from surge_ml.models import (
    BASELINE_VERSION,
    MIN_HISTORY_FOR_CHANNEL_BASELINE,
    MIN_HISTORY_FOR_MODEL,
    Driver,
    ModelBundle,
    Priors,
    channel_baseline,
    load_current,
    monotonic,
)
from surge_ml.slots import best_slots
from surge_ml.typical import as_multiplier, post_adjustment

log = logging.getLogger("surge_ml.pipeline")

# Similarity above which a trend counts as matched (BGE-M3 scores run higher than hashed words).
MATCH_THRESHOLD = {"bge-m3": 0.55, "hash": 0.35}

# Channel timezone → the Trends country to match against (else all polled countries).
TZ_COUNTRY = {
    "Europe/London": "GB",
    "Europe/Berlin": "DE",
    "Europe/Paris": "FR",
    "Africa/Lagos": "NG",
    "Africa/Johannesburg": "ZA",
    "Asia/Kolkata": "IN",
    "Asia/Calcutta": "IN",
    "America/Sao_Paulo": "BR",
    "America/Toronto": "CA",
    "America/Vancouver": "CA",
    "America/Edmonton": "CA",
    "America/Winnipeg": "CA",
    "America/Halifax": "CA",
}


def trend_fit(similarity: float, threshold: float) -> float:
    """Similarity to the closest trend as a 0–1 fit: 0.5 at the match threshold,
    1 at twice it. Embedders score on different scales; this puts them on one."""
    return round(min(max(similarity / (2 * threshold), 0.0), 1.0), 3)


def trend_countries(timezone: str | None) -> list[str] | None:
    if not timezone:
        return None
    if timezone in TZ_COUNTRY:
        return [TZ_COUNTRY[timezone]]
    if timezone.startswith("Australia/"):
        return ["AU"]
    if timezone.startswith(("America/", "US/", "Pacific/Honolulu")):
        return ["US"]
    return None


SERVICE_NAMES = {
    "instagram": "Instagram",
    "linkedin": "LinkedIn",
    "facebook": "Facebook",
    "twitter": "X",
    "tiktok": "TikTok",
    "threads": "Threads",
}


@dataclass
class PipelineContext:
    llm: Llm
    embedder: Embedder
    model_dir: Path
    now: Any = field(default=lambda: datetime.now(UTC))
    _bundle: tuple[str, ModelBundle | None] | None = None
    _priors: tuple[float, Priors] | None = None
    _trend_vectors: dict[str, Vector] = field(default_factory=dict)

    def bundle(self) -> ModelBundle | None:
        """The promoted model, reloaded when `current` points somewhere new."""
        pointer = self.model_dir / "current"
        version = pointer.read_text().strip() if pointer.exists() else ""
        if self._bundle is None or self._bundle[0] != version:
            try:
                self._bundle = (version, load_current(self.model_dir) if version else None)
            except (OSError, ValueError) as err:
                log.error("couldn't load model %s: %s", version, err)
                self._bundle = (version, None)
        return self._bundle[1]

    def priors(self, conn: psycopg.Connection[Any]) -> Priors:
        """Surge-wide service priors from real posts, recomputed at most hourly."""
        if self._priors is None or time.monotonic() - self._priors[0] > 3600:
            self._priors = (
                time.monotonic(),
                Priors.fit(build_examples(data.load_training_posts(conn))),
            )
        return self._priors[1]

    def trend_vectors(self, terms: list[str]) -> dict[str, Vector]:
        """Embeddings for trend terms, cached per process. New terms go in one batched
        call: one at a time, BGE-M3 on a small CPU takes seconds per term."""
        missing = sorted({t for t in terms if t not in self._trend_vectors})
        for i in range(0, len(missing), 64):
            chunk = missing[i : i + 64]
            for term, v in zip(chunk, self.embedder.embed(chunk), strict=True):
                self._trend_vectors[term] = v
        return {t: self._trend_vectors[t] for t in terms}


UNSENT_STATUSES = ("draft", "needs_approval", "scheduled")


def forecast_post(
    conn: psycopg.Connection[Any],
    ctx: PipelineContext,
    post_id: str,
    reason: str,
    due_at: datetime | None = None,
    *,
    lead_minutes: int | None = None,
    horizon_days: int = 7,
    sources: list[str] | None = None,
) -> dict[str, Any]:
    """Forecast one post.

    `due_at` and `lead_minutes` are what a pre-publish re-check was queued
    for. `horizon_days` and `sources` shape forecasts the user asks for: the
    timeline (1–30 days) and the inputs used (google_trends, channel_history).
    """
    post = data.load_post(conn, post_id)
    if post is None or post.deleted:
        return {"postId": post_id, "status": "skipped", "reason": "missing"}
    if reason == "pre-publish-recheck":
        if not post.recheck_enabled:
            return {"postId": post_id, "status": "skipped", "reason": "disabled"}
        if (
            post.status != "scheduled"
            or post.due_at is None
            or due_at is None
            or abs((post.due_at - due_at).total_seconds()) > 60
            or (lead_minutes is not None and lead_minutes != post.recheck_lead_minutes)
        ):
            # Rescheduled, sent early, back to draft, or the lead changed: a new one is queued.
            return {"postId": post_id, "status": "skipped", "reason": "stale"}
    use = set(sources if sources is not None else ["google_trends", "channel_history", "x"])
    now: datetime = ctx.now()
    at = post.sent_at or post.due_at or now

    history, target = data.channel_history(conn, post.channel_id, before=at)
    if "channel_history" not in use:
        # Same target metric, but forecast as if the channel were new.
        history = []

    # Topics and embeddings.
    topics, live_topics = ctx.llm.topics(post.text)
    vectors = ctx.embedder.embed([post.text, *topics])
    data.save_topics(conn, post.id, post.content_hash, ctx.embedder.name, topics, vectors[1:])

    # Trend matching: the post against every live trend. The user's target
    # countries (else the channel's, by timezone) feed the flags and features;
    # every country gets a fit score for the map and the per-country view.
    countries = post.target_countries or trend_countries(post.timezone)
    live_trends = data.live_trends(conn, None, now, google="google_trends" in use, x="x" in use)
    if not any(t.source == "x" for t in live_trends):
        # No X trends (no X API, or none live): don't claim X was used.
        use.discard("x")
    trend_vecs = ctx.trend_vectors([t.term for t in live_trends])
    scored = sorted(
        (
            (
                TrendCandidate(t.term, t.country, round(cosine(vectors[0], trend_vecs[t.term]), 3)),
                t,
            )
            for t in live_trends
        ),
        key=lambda c: -c[0].similarity,
    )
    candidates = [c for c in scored if countries is None or c[0].country in countries][:10]
    flags, live_flags = ctx.llm.flags(post.text, topics, [c for c, _ in candidates])
    threshold = MATCH_THRESHOLD.get(ctx.embedder.name, 0.5)
    matched = [
        {"trendId": t.id, "term": c.term, "country": c.country, "score": c.similarity}
        for c, t in candidates
        if c.similarity >= threshold
    ][:3]
    country_matches: dict[str, dict[str, Any]] = {}
    country_scores: dict[str, dict[str, Any]] = {}
    for c, _ in scored:  # best first, so the first per country wins
        if c.country not in country_scores:
            country_scores[c.country] = {
                "country": c.country,
                "fit": trend_fit(c.similarity, threshold),
                "term": c.term if c.similarity >= threshold else None,
            }
        if c.similarity >= threshold and c.country not in country_matches:
            country_matches[c.country] = {
                "country": c.country,
                "term": c.term,
                "score": c.similarity,
            }

    stats = channel_stats(history)
    features = build_features(
        PostInput(post.service, post.text, post.asset_types, at, post.timezone),
        stats,
        flags.trend_relevance,
        flags.sensitive,
    )

    bundle = ctx.bundle()
    service = SERVICE_NAMES.get(post.service, post.service.title())
    if bundle and stats.n >= MIN_HISTORY_FOR_MODEL:
        method, version = "lightgbm", bundle.version
        logq = bundle.predict_log(features, stats, post.service)
        drivers = bundle.drivers(features)
        if not drivers:
            drivers = [Driver("history", f"In line with this channel's last {stats.n} posts", 0.0)]
    elif stats.n >= MIN_HISTORY_FOR_CHANNEL_BASELINE:
        method, version = "channel-baseline", BASELINE_VERSION
        logq = channel_baseline(stats)
        drivers = [Driver("history", f"Based on this channel's last {stats.n} posts", 0.0)]
    else:
        method, version = "service-prior", BASELINE_VERSION
        priors = bundle.priors if bundle else ctx.priors(conn)
        logq = monotonic(priors.for_service(post.service))
        if stats.n:
            # One or two results: move the typical estimate toward this channel's own.
            w = stats.n / MIN_HISTORY_FOR_CHANNEL_BASELINE
            shift = w * (np.asarray(stats.log_median) - logq[:, 1])
            logq = monotonic(logq + shift[:, None])
            drivers = [
                Driver(
                    "history",
                    f"New channel: typical {service} posts, moved toward its first "
                    f"{stats.n} {'result' if stats.n == 1 else 'results'}",
                    0.0,
                )
            ]
        else:
            drivers = [Driver("history", f"New channel: based on typical {service} posts", 0.0)]
    if method != "lightgbm":
        # The baselines don't look at the post: adjust them for its content, media and
        # timing with the typical effects, and show each as a driver.
        adjustment, effects = post_adjustment(
            features,
            post.service,
            PostInput(post.service, post.text, post.asset_types, at, post.timezone),
            history,
        )
        logq = monotonic(logq + adjustment)
        drivers += [
            Driver(e.feature, e.label, as_multiplier(e.log_effect))
            for e in effects
            if e.feature != "sensitive"
        ]
    if flags.sensitive and method != "lightgbm":
        drivers.append(
            Driver(
                "sensitive",
                flags.sensitive_reason or "Touches a sensitive moment",
                as_multiplier(-0.15),
            )
        )

    slots: list[dict[str, Any]] = []
    if post.sent_at is None and post.status in UNSENT_STATUSES:
        model_scores = None
        if method == "lightgbm" and bundle:
            scorer = bundle

            def model_scores(variants: list[PostInput]) -> list[float]:
                rows = [
                    build_features(v, stats, flags.trend_relevance, flags.sensitive)
                    for v in variants
                ]
                return scorer.day7_median_logs(rows)

        slots = [
            {"at": s.at.astimezone(UTC).isoformat(), "lift": s.lift, "basis": s.basis}
            for s in best_slots(
                PostInput(post.service, post.text, post.asset_types, at, post.timezone),
                now=now,
                scheduled_at=post.due_at if post.status == "scheduled" else None,
                history=history,
                model_scores=model_scores,
            )
        ]

    days = [
        {
            "day": d,
            "p10": round(math.expm1(float(logq[d, 0])), 1),
            "p50": round(math.expm1(float(logq[d, 1])), 1),
            "p90": round(math.expm1(float(logq[d, 2])), 1),
        }
        for d in range(DAYS)
    ]
    days = fit_horizon(days, horizon_days)
    explanation, live_explain = ctx.llm.explain(
        ExplainInput(
            target_metric=target,
            p10=days[-1]["p10"],
            p50=days[-1]["p50"],
            p90=days[-1]["p90"],
            driver_labels=[d.label for d in drivers],
            method=method,
            days=horizon_days,
        )
    )
    live = [live_topics, live_flags, live_explain]
    llm_mode = "live" if all(live) else "partial" if any(live) else "offline"

    forecast_id = data.save_forecast(
        conn,
        {
            "post_id": post.id,
            "user_id": post.user_id,
            "content_hash": post.content_hash,
            "reason": reason,
            "model_version": version,
            "method": method,
            "target_metric": target,
            "days": days,
            "drivers": [asdict(d) for d in drivers],
            "explanation": explanation,
            "topics": topics,
            "sensitive": flags.sensitive,
            "sensitive_reason": flags.sensitive_reason,
            "trend_relevance": flags.trend_relevance,
            "matched_trends": matched,
            "country_matches": list(country_matches.values()),
            "country_scores": sorted(country_scores.values(), key=lambda c: c["country"]),
            "best_slots": slots,
            "due_at": post.due_at,
            "llm_mode": llm_mode,
            "horizon_days": horizon_days,
            "sources": sorted(use),
            "requested_by": "user" if reason == "user" else "system",
        },
    )
    conn.commit()
    return {"postId": post.id, "status": "forecast", "forecastId": forecast_id, "method": method}
