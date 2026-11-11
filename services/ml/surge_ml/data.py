"""Postgres reads and writes for the forecast pipeline (tables from packages/db)."""

import json
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import psycopg
from psycopg.rows import dict_row

from surge_ml.dataset import RawPost
from surge_ml.embeddings import Vector, to_pgvector
from surge_ml.features import DAYS, DEFAULT_CURVE, HistoryPost, PostInput, choose_target


@dataclass(frozen=True)
class PostRow:
    id: str
    user_id: str
    channel_id: str
    service: str
    timezone: str | None
    status: str
    text: str
    asset_types: list[str]
    due_at: datetime | None
    sent_at: datetime | None
    content_hash: str
    deleted: bool
    target_countries: list[str] | None = None
    """The user's chosen countries (1–5), or None before they've picked."""
    recheck_enabled: bool = True
    recheck_lead_minutes: int = 30


def load_post(conn: psycopg.Connection[Any], post_id: str) -> PostRow | None:
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """select p.id::text, p.user_id, p.channel_id::text, p.service, c.timezone, p.status,
                      p.text, p.assets, p.due_at, p.sent_at, p.content_hash,
                      p.deleted_at is not null as deleted, up.target_countries,
                      coalesce(up.recheck_enabled, true) as recheck_enabled,
                      coalesce(up.recheck_lead_minutes, 30) as recheck_lead_minutes
                 from posts p join buffer_channels c on c.id = p.channel_id
                 left join user_preferences up on up.user_id = p.user_id
                where p.id = %s""",
            (post_id,),
        )
        r = cur.fetchone()
    if not r:
        return None
    return PostRow(
        id=r["id"],
        user_id=r["user_id"],
        channel_id=r["channel_id"],
        service=r["service"],
        timezone=r["timezone"],
        status=r["status"],
        text=r["text"],
        asset_types=[str(a.get("mimeType", "")) for a in (r["assets"] or [])],
        due_at=r["due_at"],
        sent_at=r["sent_at"],
        content_hash=r["content_hash"],
        deleted=r["deleted"],
        target_countries=list(r["target_countries"]) if r["target_countries"] else None,
        recheck_enabled=bool(r["recheck_enabled"]),
        recheck_lead_minutes=int(r["recheck_lead_minutes"]),
    )


def _curves(
    rows: list[dict[str, Any]],
) -> tuple[dict[str, dict[str, list[float | None]]], set[str]]:
    """post id → metric → 8 cumulative values (None where a day is missing)."""
    curves: dict[str, dict[str, list[float | None]]] = defaultdict(dict)
    names: set[str] = set()
    for r in rows:
        series = curves[r["post_id"]].setdefault(r["metric"], [None] * DAYS)
        if 0 <= r["day"] < DAYS:
            series[r["day"]] = float(r["value"])
        names.add(r["metric"])
    return curves, names


def _full(series: list[float | None] | None) -> list[float] | None:
    if not series or any(v is None for v in series):
        return None
    return [float(v) for v in series if v is not None]


# A sent post's latest total counts as its day-7 result once it's this old.
SETTLED_AFTER = timedelta(days=DAYS)


def _totals(metrics: list[dict[str, Any]] | None) -> dict[str, float]:
    """A post's latest metric totals (posts.metrics), by name."""
    out: dict[str, float] = {}
    for m in metrics or []:
        name, value = m.get("name"), m.get("value")
        if isinstance(name, str) and isinstance(value, int | float):
            out[name] = float(value)
    return out


def settled_curve(total: float) -> list[float]:
    """Days 0–7 for a post known only by its settled total: the typical curve's shape.
    The total was read after day 7, so it can run a little above the true day 7."""
    return [round(total * f, 3) for f in DEFAULT_CURVE]


def channel_history(
    conn: psycopg.Connection[Any], channel_id: str, before: datetime
) -> tuple[list[HistoryPost], str]:
    """The channel's posts sent before `before`, with their target curves, and the target metric.

    A post's curve comes from its daily snapshots when all eight days were
    taken; otherwise, once it's over 8 days old, from its latest total (read
    from Buffer, including for posts sent before Forecast followed them).
    """
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """select m.post_id::text, p.sent_at, m.day, m.metric, m.value
                 from post_metrics_daily m join posts p on p.id = m.post_id
                where p.channel_id = %s and p.sent_at < %s and p.deleted_at is null""",
            (channel_id, before),
        )
        rows = cur.fetchall()
        cur.execute(
            """select id::text as post_id, sent_at, metrics from posts
                where channel_id = %s and status = 'sent' and sent_at < %s
                  and deleted_at is null and metrics is not null""",
            (channel_id, before - SETTLED_AFTER),
        )
        settled = {r["post_id"]: (r["sent_at"], _totals(r["metrics"])) for r in cur.fetchall()}
    curves, names = _curves(rows)
    for _, totals in settled.values():
        names.update(totals)
    target = choose_target(names)
    sent = {r["post_id"]: r["sent_at"] for r in rows}
    history: list[HistoryPost] = []
    for pid in set(curves) | set(settled):
        curve = _full(curves.get(pid, {}).get(target))
        if curve is None and pid in settled and target in settled[pid][1]:
            curve = settled_curve(settled[pid][1][target])
        if curve is not None:
            history.append(HistoryPost(sent.get(pid) or settled[pid][0], curve))
    history.sort(key=lambda h: h.at)
    return history, target


def load_training_posts(conn: psycopg.Connection[Any]) -> list[RawPost]:
    """Every sent post with metrics, its channel's target curve, and its latest flags."""
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """select p.id::text as post_id, p.channel_id::text, p.service, c.timezone, p.text,
                      p.assets, p.sent_at, p.metrics,
                      f.trend_relevance, f.sensitive
                 from posts p
                 join buffer_channels c on c.id = p.channel_id
                 left join lateral (
                   select trend_relevance, sensitive from forecasts
                    where post_id = p.id order by created_at desc limit 1
                 ) f on true
                where p.status = 'sent' and p.sent_at is not null and p.deleted_at is null
                  and (exists (select 1 from post_metrics_daily m where m.post_id = p.id)
                       or (p.metrics is not null and p.sent_at < now() - interval '8 days'))"""
        )
        posts = cur.fetchall()
        cur.execute("select post_id::text, day, metric, value from post_metrics_daily")
        curves, _ = _curves(cur.fetchall())

    # One target per channel: the preferred metric any of its posts reports.
    channel_metrics: dict[str, set[str]] = defaultdict(set)
    for p in posts:
        channel_metrics[p["channel_id"]].update(curves.get(p["post_id"], {}).keys())
        channel_metrics[p["channel_id"]].update(_totals(p["metrics"]))
    targets = {ch: choose_target(names) for ch, names in channel_metrics.items()}

    def curve_for(p: dict[str, Any]) -> list[float] | None:
        target = targets[p["channel_id"]]
        full = _full(curves.get(p["post_id"], {}).get(target))
        if full is not None:
            return full
        total = _totals(p["metrics"]).get(target)
        settled = p["sent_at"] < datetime.now(p["sent_at"].tzinfo) - SETTLED_AFTER
        return settled_curve(total) if total is not None and settled else None

    return [
        RawPost(
            channel_id=p["channel_id"],
            post=PostInput(
                service=p["service"],
                text=p["text"],
                asset_types=[str(a.get("mimeType", "")) for a in (p["assets"] or [])],
                at=p["sent_at"],
                timezone=p["timezone"],
            ),
            curve=curve_for(p),
            trend_relevance=float(p["trend_relevance"] or 0.0),
            sensitive=bool(p["sensitive"]),
        )
        for p in posts
    ]


# Attention sources (Wikipedia, Mastodon, YouTube) show in the country
# analysis, not in forecast features or alerts: the models were trained on
# Google Trends and X, and users pick those two as alert sources.
SOCIAL_SOURCES = ("wikipedia", "mastodon", "youtube")


@dataclass(frozen=True)
class TrendRow:
    id: str
    term: str
    country: str
    source: str = "google_rss"


def live_trends(
    conn: psycopg.Connection[Any],
    countries: list[str] | None,
    now: datetime,
    *,
    google: bool = True,
    x: bool = True,
) -> list[TrendRow]:
    """Live trends, from Google Trends (and test sources) and/or X."""
    with conn.cursor() as cur:
        cur.execute(
            """select id::text, term, country, source from trends
                where expires_at > %(now)s and first_seen_at <= %(now)s
                  and (%(any)s or country = any(%(countries)s))
                  and source <> all(%(social)s)
                  and ((source <> 'x' and %(google)s) or (source = 'x' and %(x)s))""",
            {
                "social": list(SOCIAL_SOURCES),
                "now": now,
                "any": not countries,
                "countries": countries or [],
                "google": google,
                "x": x,
            },
        )
        return [TrendRow(*r) for r in cur.fetchall()]


def save_topics(
    conn: psycopg.Connection[Any],
    post_id: str,
    content_hash: str,
    embedder: str,
    topics: list[str],
    vectors: list[Vector],
) -> None:
    with conn.cursor() as cur:
        cur.execute("delete from post_topics where post_id = %s", (post_id,))
        for topic, v in zip(topics, vectors, strict=True):
            cur.execute(
                """insert into post_topics (post_id, topic, embedding, embedder, content_hash)
                   values (%s, %s, %s::vector, %s, %s) on conflict do nothing""",
                (post_id, topic, to_pgvector(v), embedder, content_hash),
            )


def save_forecast(conn: psycopg.Connection[Any], row: dict[str, Any]) -> str:
    with conn.cursor() as cur:
        cur.execute(
            """insert into forecasts (post_id, user_id, content_hash, reason, model_version, method,
                   target_metric, days, drivers, explanation, topics, sensitive, sensitive_reason,
                   trend_relevance, matched_trends, country_matches, country_scores, best_slots,
                   due_at, llm_mode, horizon_days, sources, requested_by)
               values (%(post_id)s, %(user_id)s, %(content_hash)s, %(reason)s, %(model_version)s,
                   %(method)s, %(target_metric)s, %(days)s, %(drivers)s, %(explanation)s,
                   %(topics)s, %(sensitive)s, %(sensitive_reason)s, %(trend_relevance)s,
                   %(matched_trends)s, %(country_matches)s, %(country_scores)s, %(best_slots)s,
                   %(due_at)s, %(llm_mode)s, %(horizon_days)s, %(sources)s, %(requested_by)s)
               returning id::text""",
            {
                **row,
                "days": json.dumps(row["days"]),
                "drivers": json.dumps(row["drivers"]),
                "matched_trends": json.dumps(row["matched_trends"]),
                "country_matches": json.dumps(row.get("country_matches", [])),
                "country_scores": json.dumps(row.get("country_scores", [])),
                "best_slots": json.dumps(row.get("best_slots", [])),
                "due_at": row.get("due_at"),
                "horizon_days": row.get("horizon_days", 7),
                "sources": row.get("sources", ["google_trends", "channel_history"]),
                "requested_by": row.get("requested_by", "system"),
            },
        )
        result = cur.fetchone()
    if not result:
        raise RuntimeError("forecast insert returned nothing")
    return str(result[0])


@dataclass(frozen=True)
class ForecastRow:
    id: str
    content_hash: str
    target_metric: str
    day7: dict[str, float]
    """The day-7 P10/P50/P90 (cumulative)."""
    driver_labels: list[str]
    """Labels of drivers pulling the forecast down, worst first."""
    sensitive_reason: str | None
    topics: list[str]


def latest_forecast(conn: psycopg.Connection[Any], post_id: str) -> ForecastRow | None:
    """The post's latest default (system, 7-day) forecast."""
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """select id::text, content_hash, target_metric, days, drivers, sensitive_reason, topics
                 from forecasts
                where post_id = %s and requested_by = 'system'
                order by created_at desc limit 1""",
            (post_id,),
        )
        r = cur.fetchone()
    if not r:
        return None
    days = r["days"] or []
    d7 = next((d for d in days if d.get("day") == DAYS - 1), days[-1] if days else None)
    if d7 is None:
        return None
    drags = sorted(
        (d for d in r["drivers"] or [] if d.get("effect", 0) < 0), key=lambda d: d["effect"]
    )
    return ForecastRow(
        id=r["id"],
        content_hash=r["content_hash"],
        target_metric=r["target_metric"],
        day7={"p10": float(d7["p10"]), "p50": float(d7["p50"]), "p90": float(d7["p90"])},
        driver_labels=[str(d["label"]) for d in drags],
        sensitive_reason=r["sensitive_reason"],
        topics=list(r["topics"] or []),
    )


def save_captions(conn: psycopg.Connection[Any], row: dict[str, Any]) -> str:
    with conn.cursor() as cur:
        cur.execute(
            """insert into caption_variants (post_id, user_id, content_hash, forecast_id,
                   target_metric, original, variants, basis, llm_mode)
               values (%(post_id)s, %(user_id)s, %(content_hash)s, %(forecast_id)s,
                   %(target_metric)s, %(original)s, %(variants)s, %(basis)s, %(llm_mode)s)
               returning id::text""",
            {
                **row,
                "original": json.dumps(row["original"]),
                "variants": json.dumps(row["variants"]),
            },
        )
        result = cur.fetchone()
    if not result:
        raise RuntimeError("caption insert returned nothing")
    return str(result[0])


@dataclass(frozen=True)
class CountryTrendRow:
    term: str
    source: str
    """The trends table's source: "google_rss", "x", or a test source."""
    volume: int | None
    headline: str | None
    """The first news headline Google attached, if any."""


def country_trends(
    conn: psycopg.Connection[Any], country: str, now: datetime
) -> list[CountryTrendRow]:
    """Every live trend in one country, from every source, biggest first."""
    with conn.cursor() as cur:
        cur.execute(
            """select term, source, approx_traffic, news -> 0 ->> 'title'
                 from trends
                where country = %s and expires_at > %s and first_seen_at <= %s
                order by approx_traffic desc nulls last, last_seen_at desc""",
            (country, now, now),
        )
        return [CountryTrendRow(*r) for r in cur.fetchall()]


def save_country_analysis(conn: psycopg.Connection[Any], row: dict[str, Any]) -> str:
    with conn.cursor() as cur:
        cur.execute(
            """insert into country_analyses (post_id, user_id, country, content_hash, forecast_id,
                   summary, factors, trends, llm_mode)
               values (%(post_id)s, %(user_id)s, %(country)s, %(content_hash)s, %(forecast_id)s,
                   %(summary)s, %(factors)s, %(trends)s, %(llm_mode)s)
               returning id::text""",
            {**row, "factors": json.dumps(row["factors"]), "trends": json.dumps(row["trends"])},
        )
        result = cur.fetchone()
    if not result:
        raise RuntimeError("country analysis insert returned nothing")
    return str(result[0])


def country_fit(conn: psycopg.Connection[Any], forecast_id: str, country: str) -> float | None:
    """The forecast's trend fit for one country, 0–1, if it scored that country."""
    with conn.cursor() as cur:
        cur.execute(
            """select (s ->> 'fit')::float from forecasts f,
                      jsonb_array_elements(f.country_scores) s
                where f.id = %s and s ->> 'country' = %s""",
            (forecast_id, country),
        )
        r = cur.fetchone()
    return float(r[0]) if r and r[0] is not None else None


@dataclass(frozen=True)
class PickedTrend:
    id: str
    term: str
    country: str
    source: str
    approx_traffic: int | None


def trends_by_id(conn: psycopg.Connection[Any], ids: list[str]) -> list[PickedTrend]:
    """Trends the user picked to compare against, live or not, in the order given."""
    with conn.cursor() as cur:
        cur.execute(
            """select id::text, term, country, source, approx_traffic from trends
                where id = any(%s::uuid[])""",
            (ids,),
        )
        found = {r[0]: PickedTrend(*r) for r in cur.fetchall()}
    return [found[i] for i in ids if i in found]


def forecast_flags(conn: psycopg.Connection[Any], forecast_id: str) -> tuple[float, bool]:
    """A forecast's trend relevance and sensitive flag: what its numbers assumed."""
    with conn.cursor() as cur:
        cur.execute(
            "select trend_relevance, sensitive from forecasts where id = %s", (forecast_id,)
        )
        r = cur.fetchone()
    if not r:
        return 0.0, False
    return float(r[0] or 0.0), bool(r[1])


def save_comparison(conn: psycopg.Connection[Any], row: dict[str, Any]) -> str:
    with conn.cursor() as cur:
        cur.execute(
            """insert into trend_comparisons (post_id, user_id, content_hash, forecast_id,
                   trend_ids, target_metric, base, combined, trends, basis, llm_mode)
               values (%(post_id)s, %(user_id)s, %(content_hash)s, %(forecast_id)s,
                   %(trend_ids)s::uuid[], %(target_metric)s, %(base)s, %(combined)s, %(trends)s,
                   %(basis)s, %(llm_mode)s)
               returning id::text""",
            {
                **row,
                "base": json.dumps(row["base"]),
                "combined": json.dumps(row["combined"]),
                "trends": json.dumps(row["trends"]),
            },
        )
        result = cur.fetchone()
    if not result:
        raise RuntimeError("comparison insert returned nothing")
    return str(result[0])
