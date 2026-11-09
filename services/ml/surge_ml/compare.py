"""Compare: how a post would do riding trends the user picked on the Trends page.

The post is matched against each chosen trend (embedding similarity), then
flagged (trend relevance, sensitive moment) for all of them together and for
each alone. Every case goes through the same scoring as caption ideas: the
channel's LightGBM day-7 median when it has a model, otherwise the built-in
typical effects (the baselines don't look at trends). Only differences from
the post's own forecast are used: each lift is applied to its day-7 range.
"""

import logging
import math
from datetime import datetime
from typing import Any

import psycopg

from surge_ml import data
from surge_ml.captions import typical_content
from surge_ml.embeddings import cosine
from surge_ml.features import PostInput, build_features, channel_stats
from surge_ml.llm import TrendCandidate
from surge_ml.models import MIN_HISTORY_FOR_MODEL
from surge_ml.pipeline import MATCH_THRESHOLD, PipelineContext, trend_fit

log = logging.getLogger("surge_ml.compare")


def compare_trends(
    conn: psycopg.Connection[Any], ctx: PipelineContext, post_id: str, trend_ids: list[str]
) -> dict[str, Any]:
    post = data.load_post(conn, post_id)
    if post is None or post.deleted:
        return {"postId": post_id, "status": "skipped", "reason": "missing"}
    base = data.latest_forecast(conn, post.id)
    if base is None:
        return {"postId": post_id, "status": "skipped", "reason": "no-forecast"}
    picked = data.trends_by_id(conn, trend_ids)
    if not picked:
        return {"postId": post_id, "status": "skipped", "reason": "no-trends"}

    now: datetime = ctx.now()
    at = post.sent_at or post.due_at or now
    history, _ = data.channel_history(conn, post.channel_id, before=at)
    stats = channel_stats(history)
    bundle = ctx.bundle()
    use_model = bundle is not None and stats.n >= MIN_HISTORY_FOR_MODEL
    threshold = MATCH_THRESHOLD.get(ctx.embedder.name, 0.5)

    [post_vec] = ctx.embedder.embed([post.text])
    vecs = ctx.trend_vectors([t.term for t in picked])
    scored = sorted(
        (
            (TrendCandidate(t.term, t.country, round(cosine(post_vec, vecs[t.term]), 3)), t)
            for t in picked
        ),
        key=lambda c: -c[0].similarity,
    )

    def features(relevance: float, sensitive: bool) -> dict[str, float]:
        return build_features(
            PostInput(post.service, post.text, post.asset_types, at, post.timezone),
            stats,
            relevance,
            sensitive,
        )

    base_relevance, base_sensitive = data.forecast_flags(conn, base.id)
    together, live_together = ctx.llm.flags(post.text, base.topics, [c for c, _ in scored])
    alone = [ctx.llm.flags(post.text, base.topics, [c]) for c, _ in scored]
    rows = [
        features(base_relevance, base_sensitive),
        features(together.trend_relevance, together.sensitive),
        *[features(f.trend_relevance, f.sensitive) for f, _ in alone],
    ]
    if use_model and bundle is not None:
        scores = bundle.day7_median_logs(rows)
    else:
        scores = [typical_content(r, post.service) for r in rows]

    def lift(score: float) -> float:
        return round(math.expm1(score - scores[0]), 3)

    def scaled(x: float) -> dict[str, float]:
        return {k: round(base.day7[k] * (1 + x), 1) for k in ("p10", "p50", "p90")}

    combined_lift = lift(scores[1])
    trends = [
        {
            "trendId": t.id,
            "term": t.term,
            "source": t.source,
            "country": t.country,
            "approxTraffic": t.approx_traffic,
            "similarity": c.similarity,
            "fit": trend_fit(c.similarity, threshold),
            "matched": c.similarity >= threshold,
            "lift": lift(s),
            "p50": scaled(lift(s))["p50"],
        }
        for (c, t), s in zip(scored, scores[2:], strict=True)
    ]
    live = [live_together, *(ok for _, ok in alone)]
    comparison_id = data.save_comparison(
        conn,
        {
            "post_id": post.id,
            "user_id": post.user_id,
            "content_hash": post.content_hash,
            "forecast_id": base.id,
            "trend_ids": [t.id for _, t in scored],
            "target_metric": base.target_metric,
            "base": base.day7,
            "combined": {
                **scaled(combined_lift),
                "lift": combined_lift,
                "fit": trend_fit(scored[0][0].similarity, threshold),
                "sensitive": together.sensitive,
                "sensitiveReason": together.sensitive_reason,
            },
            "trends": trends,
            "basis": "model" if use_model else "typical",
            "llm_mode": "live" if all(live) else "partial" if any(live) else "offline",
        },
    )
    conn.commit()
    log.info("compare %s: %d trends, lift %+.3f", post.id, len(trends), combined_lift)
    return {"postId": post.id, "status": "compared", "comparisonId": comparison_id}
