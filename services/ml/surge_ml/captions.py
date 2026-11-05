"""Caption ideas for an unsent post: up to three rewrites, each scored against
the original caption.

Rewrites come from Haiku 5.5 when live (any it gets wrong are dropped), else
from built-in rules: fewer hashtags, a closing question, a shorter caption,
the link moved to the first comment, a tie-in to a close trend.

Every caption, the original included, goes through the same scoring: its
embedding against live trends in the user's countries, the sensitive and
trend flags, then features. The score is the LightGBM day-7 median when the
channel has a model; otherwise a mild built-in "typical" estimate of content
effects (the baselines don't look at text). Only the difference between a
rewrite and the original is used: its lift is applied to the post's default
forecast for the expected total.
"""

import logging
import math
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from surge_ml import data
from surge_ml.embeddings import cosine
from surge_ml.features import PostInput, build_features, channel_stats
from surge_ml.llm import CaptionBrief, CaptionIdea, TrendCandidate
from surge_ml.models import MIN_HISTORY_FOR_MODEL
from surge_ml.pipeline import (
    MATCH_THRESHOLD,
    SERVICE_NAMES,
    UNSENT_STATUSES,
    PipelineContext,
    trend_countries,
    trend_fit,
)
from surge_ml.text import HASHTAG, URL, hashtags, mentions, normalize, urls, words

log = logging.getLogger("surge_ml.captions")

MAX_VARIANTS = 3

# Mirrors CAPTION_LIMITS in packages/shared/src/captions.ts.
CAPTION_LIMITS = {
    "twitter": 280,
    "threads": 500,
    "linkedin": 3000,
    "instagram": 2200,
    "facebook": 63206,
    "tiktok": 2200,
}
DEFAULT_LIMIT = 2200

# Past this many characters, a caption reads as long on the platform (feeds truncate it).
SOFT_LENGTH = {
    "twitter": 200,
    "threads": 300,
    "linkedin": 1300,
    "instagram": 600,
    "facebook": 300,
    "tiktok": 300,
}
# Hashtag counts that tend to do best, per platform.
HASHTAG_RANGE = {"instagram": (3, 5), "tiktok": (3, 5)}
DEFAULT_HASHTAG_RANGE = (1, 2)
# Platforms where a link in the caption tends to cut reach.
LINK_PENALTY = frozenset({"linkedin", "facebook", "twitter", "threads"})


def limit_for(service: str) -> int:
    return CAPTION_LIMITS.get(service, DEFAULT_LIMIT)


# ── Typical content effects (no model yet) ───────────────────────────────


def typical_content(f: dict[str, float], service: str) -> float:
    """A mild log-scale estimate of how a caption's content moves reach, from
    patterns common across platforms. Only differences between captions matter."""
    s = 0.0
    tags = f["hashtag_count"]
    low, high = HASHTAG_RANGE.get(service, DEFAULT_HASHTAG_RANGE)
    if tags == 0 and service in HASHTAG_RANGE:
        s -= 0.03
    elif tags > high:
        s -= min(0.03 * (tags - high), 0.15)
    if f["is_question"]:
        s += 0.04
    if f["url_count"] and service in LINK_PENALTY:
        s -= 0.06
    soft = SOFT_LENGTH.get(service, 600)
    over = f["text_len"] - soft
    if over > 0:
        s -= min(0.02 + 0.05 * over / soft, 0.08)
    if 1 <= f["emoji_count"] <= 3:
        s += 0.01
    elif f["emoji_count"] > 6:
        s -= 0.03
    s += 0.12 * f["trend_relevance"]
    if f["sensitive"]:
        s -= 0.15
    return s


# ── What changed ─────────────────────────────────────────────────────────


def _count(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else (many or one + 's')}"


def describe_changes(
    before: dict[str, float], after: dict[str, float], fit_before: float, fit_after: float
) -> list[str]:
    """Plain-language differences between two captions' features, biggest first."""
    out: list[str] = []
    b, a = int(before["hashtag_count"]), int(after["hashtag_count"])
    if a != b:
        out.append(f"{_count(a, 'hashtag')} instead of {b}" if a else f"No hashtags (was {b})")
    if after["is_question"] != before["is_question"]:
        out.append("Asks a question" if after["is_question"] else "No longer asks a question")
    if after["url_count"] != before["url_count"]:
        out.append("No link in the caption" if not after["url_count"] else "Adds a link")
    wb, wa = int(before["word_count"]), int(after["word_count"])
    if wb and abs(wa - wb) >= max(5, 0.15 * wb):
        out.append(f"{'Shorter' if wa < wb else 'Longer'}: {wa} words instead of {wb}")
    if after["mention_count"] != before["mention_count"]:
        ma, mb = int(after["mention_count"]), int(before["mention_count"])
        out.append(f"{_count(ma, 'mention')} instead of {mb}")
    eb, ea = int(before["emoji_count"]), int(after["emoji_count"])
    if ea != eb:
        out.append(f"{_count(ea, 'emoji', 'emoji')} instead of {eb}")
    if after["sensitive"] != before["sensitive"]:
        out.append(
            "Touches a sensitive moment"
            if after["sensitive"]
            else "Steers clear of the sensitive moment"
        )
    if fit_after - fit_before >= 0.1:
        out.append("Closer to what's trending")
    elif fit_before - fit_after >= 0.1:
        out.append("Further from what's trending")
    return out


# ── Offline rewrites ─────────────────────────────────────────────────────

_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def _tidy(text: str) -> str:
    lines = [re.sub(r"[ \t]{2,}", " ", line).strip() for line in text.splitlines()]
    out = "\n".join(lines)
    return re.sub(r"\n{3,}", "\n\n", out).strip()


def _split_tail_tags(text: str) -> tuple[str, str]:
    """The caption body and its trailing block of hashtags (if any)."""
    m = re.search(r"((?:\s*#\w{2,})+)\s*$", text)
    if not m:
        return text.rstrip(), ""
    return text[: m.start()].rstrip(), m.group(1).strip()


def _hashtag(term: str) -> str:
    parts = [p for p in re.split(r"[^\w]+", term) if p]
    return "#" + "".join(p[:1].upper() + p[1:] for p in parts)


def fewer_hashtags(text: str, service: str) -> str | None:
    _, high = HASHTAG_RANGE.get(service, DEFAULT_HASHTAG_RANGE)
    tags = HASHTAG.findall(text)
    if len(tags) <= high:
        return None
    keep = {t.lower() for t in tags[:high]}
    kept: set[str] = set()

    def drop(m: re.Match[str]) -> str:
        tag = m.group(1).lower()
        if tag in keep and tag not in kept:
            kept.add(tag)
            return m.group(0)
        return ""

    return _tidy(HASHTAG.sub(drop, text))


def add_hashtags(text: str, service: str, topics: list[str]) -> str | None:
    if service not in HASHTAG_RANGE or hashtags(text) or not topics:
        return None
    low, _ = HASHTAG_RANGE[service]
    tags = [_hashtag(t) for t in topics[:low] if _hashtag(t) != "#"]
    return f"{text.rstrip()}\n\n{' '.join(tags)}" if tags else None


def with_question(text: str, topics: list[str]) -> str | None:
    if "?" in text:
        return None
    body, tags = _split_tail_tags(text)
    question = f"What's your take on {topics[0]}?" if topics else "What do you think?"
    joined = f"{body.rstrip()}\n\n{question}"
    return f"{joined}\n\n{tags}" if tags else joined


def shorter(text: str, service: str) -> str | None:
    soft = SOFT_LENGTH.get(service, 600)
    if len(text) <= soft:
        return None
    body, tags = _split_tail_tags(text)
    links = urls(body)
    out = ""
    for sentence in _SENTENCE.split(body):
        candidate = f"{out} {sentence}".strip()
        if len(candidate) > soft * 0.8 and out:
            break
        out = candidate
    # Keep any link that was in a dropped sentence.
    missing = [u for u in links if u not in out]
    if missing:
        out = f"{out} {' '.join(missing)}"
    result = f"{out}\n\n{tags}" if tags else out
    return result if len(result) < len(text) else None


def link_in_comment(text: str, service: str) -> str | None:
    if service not in ("linkedin", "facebook") or not urls(text):
        return None
    return _tidy(f"{URL.sub('', text)}\n\nLink in the first comment.")


def trend_tie_in(text: str, trend: str | None) -> str | None:
    if not trend or set(words(trend)) & set(words(text)):
        return None
    body, tags = _split_tail_tags(text)
    tag = _hashtag(trend)
    return f"{body}\n\n{tags} {tag}".rstrip() if tags else f"{body}\n\n{tag}"


def offline_ideas(
    text: str, service: str, topics: list[str], trend: str | None
) -> list[CaptionIdea]:
    candidates = [
        (fewer_hashtags(text, service), "Fewer hashtags"),
        (shorter(text, service), "Shorter caption"),
        (link_in_comment(text, service), "Link in the first comment"),
        (with_question(text, topics), "Ends with a question"),
        (add_hashtags(text, service, topics), "Adds hashtags"),
        (trend_tie_in(text, trend), f"Ties in “{trend}”"),
    ]
    return [CaptionIdea(t, angle) for t, angle in candidates if t]


def valid_idea(original: str, idea: str, service: str, *, allow_link_move: bool = False) -> bool:
    """A rewrite we can show: different, within the limit, keeping links and @mentions."""
    if not idea.strip() or len(idea) > limit_for(service):
        return False
    if normalize(idea).split() == normalize(original).split():
        return False
    if not allow_link_move and not set(urls(original)) <= set(urls(idea)):
        return False
    return set(mentions(original)) <= set(mentions(idea))


# ── Scoring ──────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Scored:
    text: str
    score: float
    features: dict[str, float]
    fit: float
    sensitive: bool
    sensitive_reason: str | None
    live: bool


def suggest_captions(
    conn: psycopg.Connection[Any], ctx: PipelineContext, post_id: str
) -> dict[str, Any]:
    post = data.load_post(conn, post_id)
    if post is None or post.deleted:
        return {"postId": post_id, "status": "skipped", "reason": "missing"}
    if post.sent_at is not None or post.status not in UNSENT_STATUSES:
        return {"postId": post_id, "status": "skipped", "reason": "sent"}
    base = data.latest_forecast(conn, post.id)
    if base is None:
        return {"postId": post_id, "status": "skipped", "reason": "no-forecast"}

    now: datetime = ctx.now()
    at = post.due_at or now
    history, _ = data.channel_history(conn, post.channel_id, before=at)
    stats = channel_stats(history)
    bundle = ctx.bundle()
    use_model = bundle is not None and stats.n >= MIN_HISTORY_FOR_MODEL

    countries = post.target_countries or trend_countries(post.timezone)
    live_trends = data.live_trends(conn, countries, now)
    trend_vecs = ctx.trend_vectors([t.term for t in live_trends])
    threshold = MATCH_THRESHOLD.get(ctx.embedder.name, 0.5)
    topics = base.topics

    def score_all(texts: list[str]) -> list[Scored]:
        vectors = ctx.embedder.embed(texts)
        rows: list[tuple[str, dict[str, float], float, Any, bool]] = []
        for text, v in zip(texts, vectors, strict=True):
            cands = sorted(
                (
                    TrendCandidate(t.term, t.country, round(cosine(v, trend_vecs[t.term]), 3))
                    for t in live_trends
                ),
                key=lambda c: -c.similarity,
            )[:10]
            flags, live = ctx.llm.flags(text, topics, cands)
            f = build_features(
                PostInput(post.service, text, post.asset_types, at, post.timezone),
                stats,
                flags.trend_relevance,
                flags.sensitive,
            )
            best = cands[0].similarity if cands else 0.0
            rows.append((text, f, trend_fit(best, threshold), flags, live))
        if use_model and bundle is not None:
            scores = bundle.day7_median_logs([r[1] for r in rows])
        else:
            scores = [typical_content(r[1], post.service) for r in rows]
        return [
            Scored(text, s, f, fit, flags.sensitive, flags.sensitive_reason, live)
            for (text, f, fit, flags, live), s in zip(rows, scores, strict=True)
        ]

    # The closest trend in the user's countries, for the offline tie-in and the prompt.
    [post_vec] = ctx.embedder.embed([post.text])
    near = sorted(
        ((cosine(post_vec, trend_vecs[t.term]), t.term) for t in live_trends), reverse=True
    )
    tie_in = near[0][1] if near and near[0][0] >= threshold * 0.8 else None

    service_name = SERVICE_NAMES.get(post.service, post.service.title())
    brief = CaptionBrief(
        text=post.text,
        service=service_name,
        limit=limit_for(post.service),
        holding_back=base.driver_labels,
        sensitive_reason=base.sensitive_reason,
        trends=[term for _, term in near[:5]],
    )
    ideas, live_ideas = ctx.llm.captions(brief)
    ideas = [i for i in ideas if valid_idea(post.text, i.text, post.service)]
    if not ideas:
        live_ideas = False
        ideas = [
            i
            for i in offline_ideas(post.text, post.service, topics, tie_in)
            if valid_idea(post.text, i.text, post.service, allow_link_move=True)
        ]
    seen: set[str] = set()
    unique: list[CaptionIdea] = []
    for i in ideas:
        key = " ".join(normalize(i.text).split())
        if key not in seen:
            seen.add(key)
            unique.append(i)

    scored = score_all([post.text, *[i.text for i in unique]])
    original, rest = scored[0], scored[1:]
    variants: list[dict[str, Any]] = []
    for idea, s in zip(unique, rest, strict=True):
        lift = round(math.expm1(s.score - original.score), 3)
        # A rewrite that does worse isn't an idea, unless it steers clear of a sensitive moment.
        if lift < 0 and not (original.sensitive and not s.sensitive):
            continue
        variants.append(
            {
                "text": idea.text,
                "angle": idea.angle,
                "changes": describe_changes(original.features, s.features, original.fit, s.fit),
                "lift": lift,
                "p10": round(base.day7["p10"] * (1 + lift), 1),
                "p50": round(base.day7["p50"] * (1 + lift), 1),
                "p90": round(base.day7["p90"] * (1 + lift), 1),
                "sensitive": s.sensitive,
                "sensitiveReason": s.sensitive_reason,
                "trendFit": s.fit,
            }
        )
    variants.sort(key=lambda v: (v["sensitive"], -v["lift"]))
    variants = variants[:MAX_VARIANTS]

    live = [live_ideas, *(s.live for s in scored)]
    captions_id = data.save_captions(
        conn,
        {
            "post_id": post.id,
            "user_id": post.user_id,
            "content_hash": post.content_hash,
            "forecast_id": base.id,
            "target_metric": base.target_metric,
            "original": base.day7,
            "variants": variants,
            "basis": "model" if use_model else "typical",
            "llm_mode": "live" if all(live) else "partial" if any(live) else "offline",
        },
    )
    conn.commit()
    log.info(
        "captions %s: %d ideas (%s)", post.id, len(variants), "model" if use_model else "typical"
    )
    return {"postId": post.id, "status": "captions", "captionsId": captions_id}
