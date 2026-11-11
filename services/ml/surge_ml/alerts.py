"""Alert checks (docs/specs/alerts.md §6–7).

Each check scores an alert's keywords against what's trending now in its
countries, from three signals per keyword and country:

- trend: the best embedding fit between the keyword and a live trend (Google
  and/or X), weighted by that trend's volume rank in the country;
- search: the change in search interest (the trend vendor's cached keyword
  interest; a miss queues a lookup for next time);
- news: headlines naming the keyword in the last 6 hours against its
  7-day hourly average.

Each raw signal becomes a 0–99 percentile against the keyword's own last 14
days of checks (once it has 48), else every alert's values in that country,
else fixed anchors. A keyword's score is the weighted mix of its signals in
its best country; the alert's score is the higher of its keywords' rank-
discounted scores and their rank-weighted mean. Triggers are evaluated on
the new score; fired ones return actions for the Node worker to carry out.
Mirrors the constants in packages/shared/src/alerts.ts.
"""

import base64
import json
import logging
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Literal

import psycopg
from psycopg.rows import dict_row

from surge_ml.data import SOCIAL_SOURCES
from surge_ml.embeddings import cosine
from surge_ml.llm import TrendCandidate
from surge_ml.pipeline import MATCH_THRESHOLD, PipelineContext, trend_fit

log = logging.getLogger("surge_ml.alerts")

SIGNAL_WEIGHTS = {"trend": 0.5, "search": 0.3, "news": 0.2}
RANK_DECAY = 0.75
OWN_HISTORY_MIN = 48
POPULATION_MIN = 30
HISTORY_DAYS = 14
KEYWORD_LOOKUPS_PER_DAY = 300
# A move this big gets its own line in the activity feed.
NOTABLE_MOVE = 10
# Re-arming a repeating trigger needs the score back this far past its threshold.
HYSTERESIS = 10

Signal = Literal["trend", "search", "news"]


# ── Small helpers ────────────────────────────────────────────────────────


def normalize_term(term: str) -> str:
    """Mirrors normalizeTerm in packages/sources (the keyword cache key)."""
    import unicodedata

    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", term).strip().lower())


def keyword_cache_key(country: str, normalized: str) -> str:
    return f"surge:trends-keyword:{country.upper()}:{normalized}"


def keyword_job_id(country: str, normalized: str, now: datetime) -> str:
    """Mirrors keywordJobId in packages/shared (one lookup per term, country and hour)."""
    b = base64.urlsafe_b64encode(normalized.encode("utf-8")).decode().rstrip("=")
    return f"kw-{country.upper()}-{b}-h{math.floor(now.timestamp() / 3600)}"


def interest_change(points: list[dict[str, Any]]) -> float | None:
    """Mirrors interestChange in packages/shared: the last 24 h against the days before."""
    if len(points) < 12:
        return None
    times = [datetime.fromisoformat(str(p["ts"]).replace("Z", "+00:00")) for p in points]
    end = max(times)
    recent = [
        float(p["value"])
        for p, t in zip(points, times, strict=True)
        if end - t < timedelta(hours=24)
    ]
    before = [
        float(p["value"])
        for p, t in zip(points, times, strict=True)
        if end - t >= timedelta(hours=24)
    ]
    if not recent or not before:
        return None
    b = sum(before) / len(before)
    return None if b < 1 else round(sum(recent) / len(recent) / b - 1, 2)


def anchor(signal: Signal, raw: float) -> int:
    """Cold-start percentiles before there's history to rank against."""
    if signal == "trend":
        value = 120 * raw  # fit 0.5 → 60th
    elif signal == "search":
        value = 50 + 100 * raw  # +35% → 85th
    else:
        value = 99 * raw / (1 + raw)  # as busy as usual → 50th
    return max(0, min(99, round(value)))


def percentile(raw: float, reference: list[float]) -> int:
    """Share of reference values at or below raw, as 0–99."""
    at_or_below = sum(1 for v in reference if v <= raw)
    return max(0, min(99, round(99 * at_or_below / len(reference))))


def combine(signals: dict[str, int | None]) -> int:
    """The keyword's score from its signal percentiles; missing ones drop out."""
    present = {k: v for k, v in signals.items() if v is not None}
    if not present:
        return 0
    total = sum(SIGNAL_WEIGHTS[k] for k in present)
    return round(sum(SIGNAL_WEIGHTS[k] * v for k, v in present.items()) / total)


def alert_score(keyword_scores: list[tuple[int, int]]) -> int:
    """(rank, score) pairs → the alert's 0–99 score."""
    if not keyword_scores:
        return 0
    weights = [(RANK_DECAY ** (r - 1), s) for r, s in keyword_scores]
    mean = sum(w * s for w, s in weights) / sum(w for w, _ in weights)
    # A spiking keyword fires the alert alone; lower ranks count for a little less.
    best = max(s * (0.75 + 0.25 * w) for w, s in weights)
    return max(0, min(99, round(max(best, mean))))


def momentum(change: float | None) -> str | None:
    if change is None:
        return None
    return "rising" if change >= 0.15 else "falling" if change <= -0.15 else "steady"


# ── Data ─────────────────────────────────────────────────────────────────


@dataclass
class AlertRow:
    id: str
    user_id: str
    post_id: str
    status: str
    countries: list[str]
    sources: list[str]
    post_text: str
    post_due: datetime | None
    post_status: str
    post_deleted: bool
    topics: list[str]
    keywords: list[tuple[int, str, str]]  # (rank, keyword, normalized)
    triggers: list[dict[str, Any]]


def load_alert(conn: psycopg.Connection[Any], alert_id: str) -> AlertRow | None:
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """select a.id::text, a.user_id, a.post_id::text, a.status, a.countries, a.sources,
                      p.text, p.due_at, p.status as post_status,
                      p.deleted_at is not null as deleted,
                      coalesce((select f.topics from forecasts f
                                 where f.post_id = p.id and f.requested_by = 'system'
                                 order by f.created_at desc limit 1), '{}') as topics
                 from alerts a join posts p on p.id = a.post_id
                where a.id = %s""",
            (alert_id,),
        )
        r = cur.fetchone()
        if not r:
            return None
        cur.execute(
            """select rank, keyword, normalized from alert_keywords
                where alert_id = %s order by rank""",
            (alert_id,),
        )
        keywords = [
            (int(k["rank"]), str(k["keyword"]), str(k["normalized"])) for k in cur.fetchall()
        ]
        cur.execute(
            """select id::text, direction, threshold, consecutive, repeat_after_minutes, actions,
                      last_fired_at, armed
                 from alert_triggers where alert_id = %s""",
            (alert_id,),
        )
        triggers = list(cur.fetchall())
    return AlertRow(
        id=r["id"],
        user_id=r["user_id"],
        post_id=r["post_id"],
        status=r["status"],
        countries=list(r["countries"]),
        sources=list(r["sources"]),
        post_text=r["text"],
        post_due=r["due_at"],
        post_status=r["post_status"],
        post_deleted=bool(r["deleted"]),
        topics=list(r["topics"] or []),
        keywords=keywords,
        triggers=triggers,
    )


@dataclass(frozen=True)
class LiveTrend:
    term: str
    source: str
    country: str
    volume: int | None
    volume_rank: float
    """1 for the country's biggest live trend (by approximate volume), down towards 0."""


def live_trends(
    conn: psycopg.Connection[Any], countries: list[str], sources: list[str], now: datetime
) -> list[LiveTrend]:
    google, x = "google" in sources, "x" in sources
    if not (google or x):
        return []
    with conn.cursor() as cur:
        cur.execute(
            """select term, source, country, approx_traffic from trends
                where country = any(%s) and expires_at > %s and first_seen_at <= %s
                  and source <> all(%s)
                  and ((source <> 'x' and %s) or (source = 'x' and %s))""",
            (countries, now, now, list(SOCIAL_SOURCES), google, x),
        )
        rows = cur.fetchall()
    out: list[LiveTrend] = []
    for c in countries:
        mine = sorted((r for r in rows if r[2] == c), key=lambda r: -(r[3] or 0))
        n = len(mine)
        for i, (term, source, country, volume) in enumerate(mine):
            out.append(LiveTrend(term, source, country, volume, 1 - i / n if n > 1 else 1.0))
    return out


def headline_counts(
    conn: psycopg.Connection[Any], country: str, keyword: str, now: datetime
) -> tuple[int, float]:
    """Headlines naming the keyword in the last 6 h, and its hourly average over 7 days."""
    pattern = r"\m" + re.escape(keyword.lower()) + r"\M"
    with conn.cursor() as cur:
        cur.execute(
            """select count(*) filter (where seen_at > %(six)s),
                      count(*) filter (where seen_at > %(week)s)
                 from news_events
                where country = %(c)s and seen_at <= %(now)s and lower(title) ~ %(p)s""",
            {
                "six": now - timedelta(hours=6),
                "week": now - timedelta(days=7),
                "c": country,
                "now": now,
                "p": pattern,
            },
        )
        r = cur.fetchone()
    recent, week = (int(r[0]), int(r[1])) if r else (0, 0)
    return recent, week / (7 * 24)


def raw_history(
    conn: psycopg.Connection[Any], alert_id: str, countries: list[str], now: datetime
) -> tuple[dict[tuple[str, str, str], list[float]], dict[tuple[str, str], list[float]]]:
    """Raw signal values from the last 14 days: this alert's per (keyword, country, signal),
    and every alert's per (country, signal)."""
    since = now - timedelta(days=HISTORY_DAYS)
    own: dict[tuple[str, str, str], list[float]] = {}
    population: dict[tuple[str, str], list[float]] = {}
    with conn.cursor() as cur:
        cur.execute(
            """select alert_id::text, breakdown from alert_checks
                where checked_at > %s and checked_at <= %s""",
            (since, now),
        )
        for aid, breakdown in cur.fetchall():
            for k in (breakdown or {}).get("keywords", []):
                for c, per in (k.get("perCountry") or {}).items():
                    if c not in countries:
                        continue
                    for s, v in (per.get("raw") or {}).items():
                        if v is None:
                            continue
                        population.setdefault((c, s), []).append(float(v))
                        if aid == alert_id:
                            own.setdefault((k["keyword"], c, s), []).append(float(v))
    return own, population


# ── The check ────────────────────────────────────────────────────────────


@dataclass
class CheckResult:
    status: str
    score: int | None = None
    actions: list[dict[str, Any]] = field(default_factory=list)
    keyword_lookups: list[dict[str, str]] = field(default_factory=list)
    reason: str | None = None


def check_alert(
    conn: psycopg.Connection[Any],
    ctx: PipelineContext,
    alert_id: str,
    *,
    cache_get: Callable[[str], str | None] = lambda _k: None,
    reserve_lookup: Callable[[str], bool] = lambda _u: False,
) -> CheckResult:
    """Score one alert, store the check, and evaluate its triggers.

    `cache_get` reads the keyword-interest cache (Redis); `reserve_lookup`
    counts a vendor lookup against the user's daily cap (False: over it).
    """
    a = load_alert(conn, alert_id)
    if a is None:
        return CheckResult("skipped", reason="missing")
    if a.status != "active":
        return CheckResult("skipped", reason=a.status)
    now: datetime = ctx.now()
    if a.post_deleted or a.post_status == "sent":
        return CheckResult("skipped", reason="post-gone")
    if not a.keywords:
        return CheckResult("skipped", reason="no-keywords")

    threshold = MATCH_THRESHOLD.get(ctx.embedder.name, 0.5)
    trends = live_trends(conn, a.countries, a.sources, now)
    vectors = ctx.trend_vectors([k for _, k, _ in a.keywords] + sorted({t.term for t in trends}))
    own, population = raw_history(conn, a.id, a.countries, now)

    def to_percentile(sig: Signal, keyword: str, country: str, raw: float | None) -> int | None:
        if raw is None:
            return None
        mine = own.get((keyword, country, sig), [])
        if len(mine) >= OWN_HISTORY_MIN:
            return percentile(raw, mine)
        pool = population.get((country, sig), [])
        if len(pool) >= POPULATION_MIN:
            return percentile(raw, pool)
        return anchor(sig, raw)

    lookups: list[dict[str, str]] = []
    keywords_out: list[dict[str, Any]] = []
    used: set[str] = set()
    best_trends: list[TrendCandidate] = []
    for rank, keyword, normalized in a.keywords:
        per_country: dict[str, dict[str, Any]] = {}
        best: tuple[int, str] | None = None
        for c in a.countries:
            # Trend match.
            raw_trend: float | None = None
            match: LiveTrend | None = None
            match_fit = 0.0
            mine = [t for t in trends if t.country == c]
            if mine:
                used.update("x" if t.source == "x" else "google" for t in mine)
                scored = [
                    (trend_fit(cosine(vectors[keyword], vectors[t.term]), threshold), t)
                    for t in mine
                ]
                fit, match = max(scored, key=lambda p: p[0] * (0.7 + 0.3 * p[1].volume_rank))
                match_fit = fit
                raw_trend = round(fit * (0.7 + 0.3 * match.volume_rank), 4)
            # Search interest.
            raw_search: float | None = None
            change: float | None = None
            if "search" in a.sources:
                hit = cache_get(keyword_cache_key(c, normalized))
                if hit:
                    try:
                        change = interest_change(json.loads(hit).get("points", []))
                    except (ValueError, TypeError):
                        change = None
                    raw_search = change
                    if change is not None:
                        used.add("search")
                elif reserve_lookup(a.user_id):
                    lookups.append(
                        {
                            "term": keyword,
                            "country": c,
                            "jobId": keyword_job_id(c, normalized, now),
                        }
                    )
            # News.
            raw_news: float | None = None
            if "news" in a.sources:
                recent, hourly = headline_counts(conn, c, keyword, now)
                raw_news = round(recent / max(6 * hourly, 0.5), 3)
                used.add("news")
            raws: dict[Signal, float | None] = {
                "trend": raw_trend,
                "search": raw_search,
                "news": raw_news,
            }
            pcts: dict[str, int | None] = {
                sig: to_percentile(sig, keyword, c, v) for sig, v in raws.items()
            }
            k_score = combine(pcts)
            per_country[c] = {
                "score": k_score,
                "raw": raws,
                "signals": pcts,
                "trend": (
                    {
                        "term": match.term,
                        "source": match.source,
                        "country": match.country,
                        "volume": match.volume,
                        "fit": round(match_fit, 3),
                    }
                    if match and match_fit >= 0.5
                    else None
                ),
                "momentum": momentum(change),
            }
            if best is None or k_score > best[0]:
                best = (k_score, c)
            if match and match_fit >= 0.5:
                best_trends.append(TrendCandidate(match.term, match.country, round(match_fit, 3)))
        top = per_country[best[1]] if best else None
        keywords_out.append(
            {
                "keyword": keyword,
                "rank": rank,
                "score": best[0] if best else 0,
                "country": best[1] if best else None,
                "trend": top["trend"] if top else None,
                "signals": top["signals"] if top else {"trend": None, "search": None, "news": None},
                "raw": top["raw"] if top else {"trend": None, "search": None, "news": None},
                "momentum": top["momentum"] if top else None,
                "perCountry": per_country,
            }
        )

    score = alert_score([(k["rank"], k["score"]) for k in keywords_out])

    # Sensitivity: only asked again when the matched trends change.
    previous = last_check(conn, a.id)
    terms = sorted({t.term for t in best_trends})
    if previous and previous.get("trendTerms") == terms:
        sensitive, reason = previous["sensitive"], previous.get("sensitiveReason")
    elif best_trends:
        flags, _ = ctx.llm.flags(a.post_text, a.topics, best_trends[:10])
        sensitive, reason = flags.sensitive, flags.sensitive_reason
    else:
        sensitive, reason = False, None

    top_kw = max(keywords_out, key=lambda k: k["score"], default=None)
    with conn.cursor() as cur:
        cur.execute(
            """insert into alert_checks
                   (alert_id, checked_at, score, breakdown, sources_used, sensitive)
               values (%s, %s, %s, %s, %s, %s)
               on conflict (alert_id, checked_at) do nothing""",
            (
                a.id,
                now,
                score,
                json.dumps(
                    {"keywords": keywords_out, "sensitiveReason": reason, "trendTerms": terms}
                ),
                sorted(used),
                sensitive,
            ),
        )
        cur.execute(
            """update alerts set last_score = %s, last_checked_at = %s, updated_at = %s
                where id = %s""",
            (score, now, now, a.id),
        )
        before = previous["score"] if previous else None
        if before is None or abs(score - before) >= NOTABLE_MOVE:
            cur.execute(
                """insert into alert_events (alert_id, user_id, at, kind, data)
                   values (%s, %s, %s, 'checked', %s)""",
                (
                    a.id,
                    a.user_id,
                    now,
                    json.dumps(
                        {
                            "from": before,
                            "score": score,
                            "keyword": top_kw["keyword"] if top_kw else None,
                        }
                    ),
                ),
            )
        actions = evaluate_triggers(cur, a, score, now, sensitive, reason, keywords_out)
    conn.commit()
    log.info("alert %s: score %d, %d action(s)", a.id, score, len(actions))
    return CheckResult("checked", score=score, actions=actions, keyword_lookups=lookups)


def last_check(conn: psycopg.Connection[Any], alert_id: str) -> dict[str, Any] | None:
    with conn.cursor() as cur:
        cur.execute(
            """select score, sensitive, breakdown from alert_checks
                where alert_id = %s order by checked_at desc limit 1""",
            (alert_id,),
        )
        r = cur.fetchone()
    if not r:
        return None
    breakdown = r[2] or {}
    return {
        "score": int(r[0]),
        "sensitive": bool(r[1]),
        "sensitiveReason": breakdown.get("sensitiveReason"),
        "trendTerms": breakdown.get("trendTerms"),
    }


def evaluate_triggers(
    cur: psycopg.Cursor[Any],
    a: AlertRow,
    score: int,
    now: datetime,
    sensitive: bool,
    sensitive_reason: str | None,
    keywords: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Fire triggers whose condition held for their run of checks (this one included)."""
    if a.post_due is not None and now >= a.post_due:
        return []  # nothing to act on once the post's time has come
    cur.execute(
        """select score from alert_checks where alert_id = %s
            order by checked_at desc limit 3""",
        (a.id,),
    )
    recent = [int(r[0]) for r in cur.fetchall()]  # newest first, this check included
    top = max(keywords, key=lambda k: k["score"], default=None)
    actions: list[dict[str, Any]] = []
    for t in a.triggers:
        rising = t["direction"] == "rising"
        threshold = int(t["threshold"])

        def met(s: int, rising: bool = rising, threshold: int = threshold) -> bool:
            return s >= threshold if rising else s < threshold

        if not t["armed"]:
            # Re-arm a repeating trigger once its cooldown passed and the score came back.
            repeat = t["repeat_after_minutes"]
            cooled = (
                repeat is not None
                and t["last_fired_at"] is not None
                and now - t["last_fired_at"] >= timedelta(minutes=int(repeat))
            )
            back = score < threshold - HYSTERESIS if rising else score >= threshold + HYSTERESIS
            if cooled and back:
                cur.execute("update alert_triggers set armed = true where id = %s", (t["id"],))
            continue
        needed = int(t["consecutive"])
        if len(recent) < needed or not all(met(s) for s in recent[:needed]):
            continue
        cur.execute(
            "update alert_triggers set armed = false, last_fired_at = %s where id = %s",
            (now, t["id"]),
        )
        cur.execute(
            """insert into alert_events (alert_id, user_id, at, kind, data, trigger_id)
               values (%s, %s, %s, 'fired', %s, %s)""",
            (
                a.id,
                a.user_id,
                now,
                json.dumps(
                    {
                        "score": score,
                        "threshold": threshold,
                        "direction": t["direction"],
                        "keyword": top["keyword"] if top else None,
                    }
                ),
                t["id"],
            ),
        )
        for action in t["actions"]:
            if action == "hold_warning" and not sensitive and rising:
                continue  # a hold warning only goes out when something's sensitive
            actions.append(
                {
                    "alertId": a.id,
                    "triggerId": t["id"],
                    "checkedAt": now.isoformat(),
                    "action": action,
                    "score": score,
                    "keyword": top["keyword"] if top else None,
                    "trend": top["trend"]["term"] if top and top["trend"] else None,
                    "country": top["country"] if top else None,
                    "sensitiveReason": sensitive_reason,
                }
            )
    return actions
