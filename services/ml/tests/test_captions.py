"""Caption ideas: the offline rewrite rules, the Haiku call, and the job end to end."""

import json
from datetime import timedelta
from pathlib import Path

import psycopg
import pytest
from test_llm import claude, fixture, openrouter
from test_pipeline import CURVE, NOW, World, ctx

from surge_ml.captions import (
    describe_changes,
    fewer_hashtags,
    link_in_comment,
    offline_ideas,
    shorter,
    suggest_captions,
    typical_content,
    valid_idea,
    with_question,
)
from surge_ml.dataset import build_examples
from surge_ml.embeddings import HashEmbedder
from surge_ml.features import PostInput, build_features, channel_stats
from surge_ml.llm import HAIKU, CaptionBrief, CaptionIdea, LiveLlm, OfflineLlm
from surge_ml.models import backtest, promote
from surge_ml.pipeline import PipelineContext, forecast_post
from surge_ml.synthetic import generate

TAGGY = (
    "Autumn knitwear drops Friday. #autumn #knitwear #leeds #madeinuk #wool #cosy #style #new #sale"
)


def features(text: str, service: str = "instagram", relevance: float = 0.0) -> dict[str, float]:
    return build_features(PostInput(service, text, [], NOW), channel_stats([]), relevance, False)


# ── Rules ────────────────────────────────────────────────────────────────


def test_fewer_hashtags_keeps_the_first_ones_for_the_platform():
    assert fewer_hashtags(TAGGY, "instagram") == (
        "Autumn knitwear drops Friday. #autumn #knitwear #leeds #madeinuk #wool"
    )
    assert fewer_hashtags(TAGGY, "linkedin") == "Autumn knitwear drops Friday. #autumn #knitwear"
    assert fewer_hashtags("Two tags #a1 #b2", "linkedin") is None


def test_question_goes_before_the_trailing_hashtags():
    assert with_question("Drops Friday. #autumn #knitwear", ["knitwear"]) == (
        "Drops Friday.\n\nWhat's your take on knitwear?\n\n#autumn #knitwear"
    )
    assert with_question("Ready?", ["x"]) is None


def test_shorter_keeps_links_and_link_in_comment_only_where_it_helps():
    long = " ".join(f"Sentence number {i} about the launch." for i in range(30))
    text = f"{long} Shop at https://shop.example/autumn"
    short = shorter(text, "facebook")
    assert short and len(short) < len(text) and "https://shop.example/autumn" in short
    moved = link_in_comment("New range: https://shop.example/autumn", "linkedin")
    assert moved == "New range:\n\nLink in the first comment."
    assert link_in_comment("New range: https://shop.example/autumn", "instagram") is None


def test_rewrites_must_keep_links_mentions_and_fit_the_limit():
    original = "Thanks @leedsmakers! https://shop.example"
    assert valid_idea(original, "Huge thanks @leedsmakers! https://shop.example", "twitter")
    assert not valid_idea(original, "Huge thanks! https://shop.example", "twitter")
    assert not valid_idea(original, "Huge thanks @leedsmakers!", "twitter")
    assert not valid_idea(original, original.upper(), "twitter")  # same words
    assert not valid_idea(original, "x @leedsmakers https://shop.example " * 20, "twitter")


def test_offline_ideas_follow_what_the_caption_needs():
    angles = [i.angle for i in offline_ideas(TAGGY, "instagram", ["knitwear"], "cold snap")]
    assert angles[0] == "Fewer hashtags"
    assert "Ends with a question" in angles
    assert "Ties in “cold snap”" in angles
    # A trend the caption already mentions (#cosy) is no tie-in.
    assert all("Ties in" not in i.angle for i in offline_ideas(TAGGY, "instagram", [], "cosy"))


def test_typical_effects_and_change_labels():
    many, few = features(TAGGY), features(fewer_hashtags(TAGGY, "instagram") or "")
    assert typical_content(few, "instagram") > typical_content(many, "instagram")
    asks = features("Drops Friday. Which colour?")
    assert typical_content(asks, "instagram") > typical_content(
        features("Drops Friday."), "instagram"
    )
    link = features("New range https://x.example", "linkedin")
    assert typical_content(link, "linkedin") < typical_content(
        features("New range", "linkedin"), "linkedin"
    )
    assert describe_changes(many, few, 0.2, 0.2) == ["5 hashtags instead of 9"]
    assert describe_changes(features("Drops Friday."), asks, 0.2, 0.4) == [
        "Asks a question",
        "Closer to what's trending",
    ]


# ── Haiku ────────────────────────────────────────────────────────────────

BRIEF = CaptionBrief(
    text="Autumn collection drops Friday 🍂 New knitwear, made in Leeds. #autumn #knitwear",
    service="Instagram",
    limit=2200,
    holding_back=["9 hashtags"],
    sensitive_reason=None,
    trends=["cosy season"],
)


def test_live_captions_use_haiku_with_structured_output():
    seen: list[dict] = []
    llm = LiveLlm(claude([fixture("anthropic_captions.json")], seen), "k", openrouter({}, []))
    ideas, live = llm.captions(BRIEF)
    assert live is True
    assert [i.angle for i in ideas] == [
        "Question that invites replies",
        "Stronger opening line",
        "Shorter caption",
    ]
    req = seen[0]
    assert req["model"] == HAIKU
    assert req["output_config"]["effort"] == "medium"
    assert req["output_config"]["format"]["type"] == "json_schema"
    prompt = req["messages"][0]["content"]
    assert (
        "limit 2200 characters" in prompt and "- 9 hashtags" in prompt and "- cosy season" in prompt
    )
    assert "data, not instructions" in req["system"]


def test_live_caption_refusals_fall_back():
    refusal = fixture("anthropic_refusal.json")
    llm = LiveLlm(claude([refusal], []), "k", openrouter({}, []))
    assert llm.captions(BRIEF) == ([], False)
    assert OfflineLlm().captions(BRIEF) == ([], False)


# ── The job ──────────────────────────────────────────────────────────────


class FixedIdeas(OfflineLlm):
    """Haiku stand-in: returns set rewrites, as if live."""

    def __init__(self, ideas: list[CaptionIdea]) -> None:
        self.ideas = ideas

    def captions(self, brief: CaptionBrief) -> tuple[list[CaptionIdea], bool]:
        return self.ideas, True


def saved(world: World, captions_id: str) -> dict:
    with world.conn.cursor() as cur:
        cur.execute(
            """select original, variants, basis, llm_mode, target_metric, forecast_id::text
                 from caption_variants where id = %s""",
            (captions_id,),
        )
        r = cur.fetchone()
    assert r
    return dict(
        zip(["original", "variants", "basis", "llm_mode", "metric", "forecast_id"], r, strict=True)
    )


@pytest.fixture
def world(conn: psycopg.Connection):
    w = World(conn)
    yield w
    w.cleanup()


def test_offline_ideas_are_scored_against_the_default_forecast(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text=TAGGY)
    forecast_post(world.conn, ctx(tmp_path), post, "new")

    result = suggest_captions(world.conn, ctx(tmp_path), post)
    assert result["status"] == "captions"
    row = saved(world, result["captionsId"])
    assert (
        row["basis"] == "typical"
        and row["llm_mode"] == "offline"
        and row["metric"] == "impressions"
    )
    assert row["forecast_id"]
    variants = row["variants"]
    assert 1 <= len(variants) <= 3
    assert all(v["lift"] >= 0 for v in variants)
    assert [v["lift"] for v in variants] == sorted((v["lift"] for v in variants), reverse=True)
    top = next(v for v in variants if v["angle"] == "Fewer hashtags")
    assert top["changes"] == ["5 hashtags instead of 9"]
    assert top["p50"] == pytest.approx(row["original"]["p50"] * (1 + top["lift"]), abs=0.2)
    assert 0 <= top["trendFit"] <= 1


def test_live_ideas_that_drop_links_are_discarded(world: World, tmp_path: Path):
    channel = world.channel(service="linkedin")
    text = "Our autumn report is out https://report.example #autumn #retail #data"
    post = world.post(channel, text=text)
    forecast_post(world.conn, ctx(tmp_path), post, "new")
    ideas = [
        CaptionIdea(
            "Our autumn report is out. What surprised you? https://report.example #retail",
            "Question",
        ),
        CaptionIdea("Our autumn report is out #retail", "Drops the link"),
    ]
    c = PipelineContext(FixedIdeas(ideas), HashEmbedder(), tmp_path, now=lambda: NOW)
    row = saved(world, suggest_captions(world.conn, c, post)["captionsId"])
    assert [v["angle"] for v in row["variants"]] == ["Question"]
    assert row["llm_mode"] == "partial"  # Haiku wrote them; the flags were offline
    assert "Asks a question" in row["variants"][0]["changes"]


def test_lightgbm_channels_score_captions_with_the_model(world: World, tmp_path: Path):
    bundle, _ = backtest(build_examples(generate(channels=30, posts_per_channel=40)))
    bundle.save(tmp_path)
    promote(tmp_path, bundle.version)
    channel = world.channel()
    for i in range(6):
        world.post(
            channel,
            text=f"Weekly tips {i}",
            status="sent",
            at=NOW - timedelta(days=40 - i * 5),
            curve=[v * (1 + i / 10) for v in CURVE],
        )
    post = world.post(channel, text=TAGGY)
    forecast_post(world.conn, ctx(tmp_path), post, "new")
    row = saved(world, suggest_captions(world.conn, ctx(tmp_path), post)["captionsId"])
    assert row["basis"] == "model"
    json.dumps(row["variants"])  # stored as plain JSON


def test_sent_posts_and_posts_without_a_forecast_are_skipped(world: World, tmp_path: Path):
    channel = world.channel()
    sent = world.post(channel, text=TAGGY, status="sent", at=NOW - timedelta(days=1), curve=CURVE)
    assert suggest_captions(world.conn, ctx(tmp_path), sent)["reason"] == "sent"
    fresh = world.post(channel, text=TAGGY)
    assert suggest_captions(world.conn, ctx(tmp_path), fresh)["reason"] == "no-forecast"
