"""One post's analysis for one country, made on demand from the post's summary.

It scores the country's live trends (Google Trends and, when set up, X)
against the post, then writes a short note on how the post could land there:
Haiku in live mode, rules otherwise. The country's public facts (World Bank)
and the post's local time come from the API with the job.

The note speaks about the country's public context only. Buffer doesn't say
who sees a post, so nothing here describes the post's audience.
"""

import logging
from datetime import datetime
from typing import Any

import psycopg

from surge_ml import data
from surge_ml.embeddings import cosine
from surge_ml.llm import CountryBrief, CountryFactor, CountryNote
from surge_ml.pipeline import MATCH_THRESHOLD, SERVICE_NAMES, PipelineContext
from surge_ml.queues import CountryAudience, CountryContext, CountryFact, CountryHoliday
from surge_ml.text import words

log = logging.getLogger("surge_ml.country")

# Trends shown per source, closest first.
PER_SOURCE = 4
# The country's biggest trends given to the note, for what's in the news there.
TOP_TRENDS = 8

POLITICAL_WORDS = frozenset(
    """election elections vote votes voting ballot poll polls president presidential minister
    parliament senate congress government governor policy protest protests strike strikes
    referendum campaign party coalition opposition tax taxes budget sanctions court""".split()
)


# The country analysis lists every source's trends, each under its own name.
SOURCE_NAMES = {
    "google": "Google",
    "x": "X",
    "youtube": "YouTube",
    "wikipedia": "Wikipedia",
    "mastodon": "Mastodon",
}


def source_of(raw: str) -> str:
    return raw if raw in SOURCE_NAMES else "google"


def source_name(source: str) -> str:
    return SOURCE_NAMES.get(source, "Google")


def fact_line(f: CountryFact) -> str:
    if f.format == "percent":
        value = f"{f.value:.0f}%"
    elif f.format == "usd":
        value = f"${f.value:,.0f}"
    elif f.format == "count":
        value = f"{f.value / 1e6:.1f} million" if f.value >= 1e6 else f"{f.value:,.0f}"
    else:
        value = f"{f.value:.1f}"
    return f"{f.label}: {value} ({f.year})"


ON_POST_DAY = ", the post's day)"


def holiday_line(h: CountryHoliday) -> str:
    """ "Christmas Day (2026-12-25, the post's day)"."""
    return f"{h.name} ({h.date}" + (ON_POST_DAY if h.on_post_day else ")")


def platform_name(platform: str) -> str:
    return "Instagram" if platform == "instagram" else "YouTube"


def audience_line(a: CountryAudience) -> str:
    """ "Instagram @studio: 18% of your followers are here (2nd biggest), most are 25-34, …"."""
    platform = platform_name(a.platform)
    whom = "followers" if a.basis == "followers" else "views"
    rank = {1: "your biggest country", 2: "2nd biggest", 3: "3rd biggest"}.get(
        a.rank or 0, f"{a.rank}th biggest" if a.rank else "not among your top countries"
    )
    parts = [f"{a.share:.0%} of your {whom} are here ({rank})"]
    if a.top_age:
        parts.append(f"most are {a.top_age.key}")
    if a.genders:
        parts.append(f"{a.genders[0].share:.0%} {a.genders[0].key}")
    return f"{platform} {a.account_name}: " + ", ".join(parts)


def headline(news: str) -> str:
    """ "[politics] Senate passes budget (punchng.com)" → "“Senate passes budget”"."""
    title = news.split("] ", 1)[-1].rsplit(" (", 1)[0]
    return f"“{title}”"


def political(text: str) -> bool:
    return bool(POLITICAL_WORDS & set(words(text.lower())))


def offline_note(
    brief: CountryBrief,
    facts: dict[str, float],
    trends: list[dict[str, Any]],
    languages: list[tuple[str, float]] | None = None,
    audience: list[CountryAudience] | None = None,
) -> CountryNote:
    """The rule-based note: what the data says, without judgement calls."""
    languages = languages or []
    audience = audience or []
    factors: list[CountryFactor] = []
    matched = [t for t in trends if t["matched"]]
    if matched:
        best = matched[0]
        factors.append(
            CountryFactor(
                "trends",
                f"Close to “{best['term']}”",
                f"It's trending on {source_name(best['source'])} there now, and this post "
                "touches the same topic.",
                "helps",
            )
        )
    else:
        factors.append(
            CountryFactor(
                "trends",
                "No close trend",
                "None of the country's live trends are close to this post, so it relies on "
                "your channel's usual reach there.",
                "watch",
            )
        )
    for a in audience:
        detail = audience_line(a).split(": ", 1)[1]
        factors.append(
            CountryFactor(
                "demographics",
                "Your audience is here" if a.share >= 0.1 else "Few of your audience here",
                f"On {platform_name(a.platform)}, {detail}.",
                "helps" if a.share >= 0.1 else "watch",
            )
        )
    if brief.search_interest and abs(brief.search_interest[1]) >= 0.2:
        term, change = brief.search_interest
        rising = change > 0
        factors.append(
            CountryFactor(
                "trends",
                "Searches rising" if rising else "Searches falling",
                f"Google searches for “{term}” there are {'up' if rising else 'down'} "
                f"{abs(change):.0%} in the last day against the week before.",
                "helps" if rising else "watch",
            )
        )
    if brief.waking is not None and brief.local_time:
        factors.append(
            CountryFactor(
                "timing",
                "Daytime there" if brief.waking else "Night-time there",
                f"It goes out at {brief.local_time} local time"
                + ("." if brief.waking else ", when most people there are asleep."),
                "helps" if brief.waking else "hurts",
            )
        )
    internet = facts.get("internetPct")
    if internet is not None:
        if internet < 60:
            factors.append(
                CountryFactor(
                    "demographics",
                    "Fewer people online",
                    f"About {internet:.0f}% of people use the internet, so the reachable "
                    "audience is a smaller share of the population.",
                    "watch",
                )
            )
        elif internet >= 90:
            factors.append(
                CountryFactor(
                    "demographics",
                    "Almost everyone is online",
                    f"About {internet:.0f}% of people use the internet.",
                    "helps",
                )
            )
    young = facts.get("under15Pct")
    old = facts.get("over65Pct")
    if young is not None and young >= 35:
        factors.append(
            CountryFactor(
                "demographics",
                "A young population",
                f"{young:.0f}% of people are under 15, so the adult audience skews young.",
                "watch",
            )
        )
    elif old is not None and old >= 20:
        factors.append(
            CountryFactor(
                "demographics",
                "An older population",
                f"{old:.0f}% of people are 65 or over.",
                "watch",
            )
        )
    gdp = facts.get("gdpPerCapitaUsd")
    youth = facts.get("youthUnemploymentPct")
    if gdp is not None and gdp < 5000:
        factors.append(
            CountryFactor(
                "socio-economic",
                "Lower average income",
                f"GDP per person is about ${gdp:,.0f}; prices and offers may land differently "
                "than at home.",
                "watch",
            )
        )
    elif youth is not None and youth >= 20:
        factors.append(
            CountryFactor(
                "socio-economic",
                "High youth unemployment",
                f"About {youth:.0f}% of 15 to 24 year olds looking for work can't find it.",
                "watch",
            )
        )
    on_day = [h for h in brief.holidays if h.endswith(ON_POST_DAY)]
    if on_day:
        factors.append(
            CountryFactor(
                "timing",
                "A public holiday",
                f"It goes out on {on_day[0].split(' (')[0]}. Many people are off work, which "
                "can mean more scrolling or less, depending on the day.",
                "watch",
            )
        )
    crisis = [n for n in brief.news if n.startswith("[crisis]")]
    politics_news = [n for n in brief.news if n.startswith("[politics]")]
    politics = [t for t in brief.trending if political(t)]
    if brief.sensitive_reason:
        factors.append(
            CountryFactor("politics", "Sensitive moment", brief.sensitive_reason, "hurts")
        )
    if crisis:
        factors.append(
            CountryFactor(
                "politics",
                "Crisis in the news",
                f"{headline(crisis[0])} is in the news there. An upbeat or promotional post "
                "may read badly while it is.",
                "watch",
            )
        )
    if politics_news or politics:
        what = (
            f"{headline(politics_news[0])} is in the news"
            if politics_news
            else f"“{politics[0].split(' — ')[0]}” is trending"
        )
        factors.append(
            CountryFactor(
                "politics",
                "Politics in the news",
                f"{what} there. Check the post doesn't read as taking a side.",
                "watch",
            )
        )
    english = next((pct for name, pct in languages if name == "English"), None)
    others = [(name, pct) for name, pct in languages if name != "English"]
    # No language data (CLDR doesn't cover the country): say nothing.
    if languages and (english is None or english < 60):
        top = f" {others[0][0]} is spoken by about {others[0][1]:.0f}%." if others else ""
        factors.append(
            CountryFactor(
                "culture",
                "Many don't speak English" if english is not None else "Little English spoken",
                (
                    f"About {english:.0f}% of people speak English.{top}"
                    if english is not None
                    else f"English isn't widely spoken.{top}"
                )
                + " A post in English reaches fewer people here.",
                "watch",
            )
        )
    fit = "" if brief.fit is None else f"Trend fit is {round(brief.fit * 100)}%. "
    lead = (
        f"It ties into “{matched[0]['term']}”, which is trending in {brief.country} now."
        if matched
        else f"It doesn't tie into anything trending in {brief.country} right now."
    )
    order = ["trends", "timing", "politics", "culture", "demographics", "socio-economic"]
    factors.sort(key=lambda f: order.index(f.kind))
    return CountryNote(f"{fit}{lead}", factors[:7])


def analyze_country(
    conn: psycopg.Connection[Any],
    ctx: PipelineContext,
    post_id: str,
    country: str | None,
    context: CountryContext | None,
) -> dict[str, Any]:
    post = data.load_post(conn, post_id)
    if post is None or post.deleted:
        return {"postId": post_id, "status": "skipped", "reason": "missing"}
    if not country or context is None:
        return {"postId": post_id, "status": "skipped", "reason": "no-country"}
    base = data.latest_forecast(conn, post.id)
    if base is None:
        return {"postId": post_id, "status": "skipped", "reason": "no-forecast"}

    now: datetime = ctx.now()
    live = data.country_trends(conn, country, now)
    threshold = MATCH_THRESHOLD.get(ctx.embedder.name, 0.5)
    trends: list[dict[str, Any]] = []
    if live:
        [post_vec] = ctx.embedder.embed([post.text])
        vecs = ctx.trend_vectors([t.term for t in live])
        scored = sorted(
            ((round(cosine(post_vec, vecs[t.term]), 3), t) for t in live),
            key=lambda s: -s[0],
        )
        for source in SOURCE_NAMES:
            trends += [
                {
                    "term": t.term,
                    "source": source,
                    "volume": t.volume,
                    "similarity": max(0.0, sim),
                    "matched": sim >= threshold,
                }
                for sim, t in [s for s in scored if source_of(s[1].source) == source][:PER_SOURCE]
            ]
        trends.sort(key=lambda t: -t["similarity"])

    facts = {f.key: f.value for f in context.facts}
    brief = CountryBrief(
        country=context.name,
        text=post.text,
        service=SERVICE_NAMES.get(post.service, post.service.title()),
        fit=data.country_fit(conn, base.id, country),
        matched=[f"{t['term']} ({source_name(t['source'])})" for t in trends if t["matched"]],
        trending=[
            f"{t.term} ({source_name(source_of(t.source))})"
            + (f" — {t.headline}" if t.headline else "")
            for t in live[:TOP_TRENDS]
        ],
        facts=[fact_line(f) for f in context.facts],
        local_time=context.local_time,
        waking=context.waking,
        sensitive_reason=base.sensitive_reason,
        holidays=tuple(holiday_line(h) for h in context.holidays),
        languages=tuple(
            f"{lang.name}: {lang.percent:g}%" + (", official" if lang.official else "")
            for lang in context.languages
        ),
        news=tuple(f"[{n.category}] {n.title} ({n.domain})" for n in context.news),
        audience=tuple(audience_line(a) for a in context.audience),
        search_interest=(
            (context.search_interest.term, context.search_interest.change)
            if context.search_interest and context.search_interest.change is not None
            else None
        ),
    )
    note = ctx.llm.country_note(brief)
    llm_mode = "live" if note is not None else "offline"
    if note is None:
        note = offline_note(
            brief,
            facts,
            trends,
            [(lang.name, lang.percent) for lang in context.languages],
            context.audience,
        )

    analysis_id = data.save_country_analysis(
        conn,
        {
            "post_id": post.id,
            "user_id": post.user_id,
            "country": country,
            "content_hash": post.content_hash,
            "forecast_id": base.id,
            "summary": note.summary,
            "factors": [
                {"kind": f.kind, "title": f.title, "detail": f.detail, "effect": f.effect}
                for f in note.factors
            ],
            "trends": trends,
            "llm_mode": llm_mode,
        },
    )
    conn.commit()
    log.info("country %s for %s: %d trends, %s", country, post.id, len(trends), llm_mode)
    return {"postId": post.id, "status": "country", "analysisId": analysis_id}
