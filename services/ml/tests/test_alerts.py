"""Alert checks: signals, percentiles, the score, and triggers."""

import json
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import psycopg
import pytest
from test_pipeline import NOW, World

from surge_ml.alerts import (
    alert_score,
    anchor,
    check_alert,
    combine,
    interest_change,
    keyword_job_id,
    normalize_term,
    percentile,
)
from surge_ml.embeddings import HashEmbedder
from surge_ml.llm import OfflineLlm
from surge_ml.pipeline import PipelineContext

# ── Units ────────────────────────────────────────────────────────────────


def test_keyword_cache_ids_match_the_node_side():
    # From keywordJobId in packages/shared for the same input.
    assert (
        keyword_job_id("gb", normalize_term("  Autumn   Knitwear ✨ "), NOW)
        == "kw-GB-YXV0dW1uIGtuaXR3ZWFyIOKcqA-h498276"
    )


def test_percentiles_anchors_and_mixing():
    assert percentile(5, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) == 50
    assert percentile(100, [1, 2, 3]) == 99
    assert anchor("trend", 0.5) == 60
    assert anchor("search", 0.35) == 85
    assert anchor("news", 1.0) == 50
    assert anchor("search", -2) == 0
    # Missing signals drop out and the rest re-weight.
    assert combine({"trend": 80, "search": None, "news": 40}) == round((0.5 * 80 + 0.2 * 40) / 0.7)
    assert combine({"trend": None, "search": None, "news": None}) == 0


def test_alert_score_lets_one_keyword_spike_but_ranks_still_count():
    # Rank 1 spiking alone carries the alert.
    assert alert_score([(1, 90), (2, 10), (3, 10)]) == 90
    # The same spike on rank 9 counts for less.
    assert alert_score([(1, 10), (9, 90)]) < 90
    # Broad momentum: the weighted mean.
    assert alert_score([(1, 60), (2, 60)]) == 60
    assert alert_score([]) == 0


def test_interest_change():
    base = datetime(2026, 11, 4, tzinfo=UTC)
    points = [
        {"ts": (base + timedelta(hours=h)).isoformat(), "value": 10 if h < 48 else 20}
        for h in range(72)
    ]
    assert interest_change(points) == 1.0
    assert interest_change(points[:5]) is None


# ── Checks ───────────────────────────────────────────────────────────────


class Clock:
    def __init__(self) -> None:
        self.at = NOW

    def __call__(self) -> datetime:
        return self.at


@pytest.fixture
def world(conn: psycopg.Connection):
    w = World(conn)
    yield w
    with conn.cursor() as cur:
        cur.execute("delete from news_events where domain = 'test.example'")
    conn.commit()
    w.cleanup()


def make_alert(
    world: World,
    post_id: str,
    keywords: list[str],
    triggers: list[dict],
    *,
    sources: tuple[str, ...] = ("google", "x", "search", "news"),
    status: str = "active",
) -> str:
    with world.conn.cursor() as cur:
        cur.execute(
            """insert into alerts (user_id, post_id, status, interval_minutes, countries, sources)
               values (%s, %s, %s, 30, %s, %s) returning id::text""",
            (world.user_id, post_id, status, ["GB"], list(sources)),
        )
        row = cur.fetchone()
        assert row
        alert_id = str(row[0])
        for i, k in enumerate(keywords):
            cur.execute(
                """insert into alert_keywords (alert_id, rank, keyword, normalized, origin)
                   values (%s, %s, %s, %s, 'user')""",
                (alert_id, i + 1, k, normalize_term(k)),
            )
        for t in triggers:
            cur.execute(
                """insert into alert_triggers (alert_id, direction, threshold, consecutive,
                       repeat_after_minutes, actions)
                   values (%s, %s, %s, %s, %s, %s)""",
                (
                    alert_id,
                    t.get("direction", "rising"),
                    t["threshold"],
                    t.get("consecutive", 1),
                    t.get("repeat"),
                    json.dumps(t.get("actions", ["email", "in_app"])),
                ),
            )
    world.conn.commit()
    return alert_id


def headline(world: World, title: str, at: datetime) -> None:
    with world.conn.cursor() as cur:
        cur.execute(
            """insert into news_events (country, category, title, url, domain, language,
                   seen_at, fetched_at)
               values ('GB', 'crisis', %s, %s, 'test.example', 'en', %s, %s)""",
            (title, f"https://test.example/{uuid.uuid4()}", at, at),
        )
    world.conn.commit()


def ctx_at(clock: Clock, tmp_path: Path) -> PipelineContext:
    return PipelineContext(OfflineLlm(), HashEmbedder(), tmp_path, now=clock)


def events(world: World, alert_id: str) -> list[tuple[str, dict]]:
    with world.conn.cursor() as cur:
        cur.execute(
            "select kind, data from alert_events where alert_id = %s order by at, kind", (alert_id,)
        )
        return [(str(r[0]), r[1]) for r in cur.fetchall()]


def test_a_check_scores_keywords_from_trends_search_and_news(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text="Autumn knitwear drops Friday #autumn")
    world.trend("autumn knitwear")
    world.trend("snooker final")
    headline(world, "Shops report autumn knitwear rush", NOW - timedelta(hours=1))
    alert = make_alert(world, post, ["autumn knitwear", "garden tools"], [{"threshold": 95}])
    rising = json.dumps(
        {
            "points": [
                {
                    "ts": (NOW - timedelta(hours=71 - h)).isoformat(),
                    "value": 10 if h < 48 else 30,
                }
                for h in range(72)
            ]
        }
    )
    clock = Clock()
    lookups: list[str] = []
    result = check_alert(
        world.conn,
        ctx_at(clock, tmp_path),
        alert,
        cache_get=lambda key: rising if "autumn knitwear" in key else None,
        reserve_lookup=lambda user: lookups.append(user) is None,
    )
    assert result.status == "checked"
    assert result.score is not None and result.score >= 80
    # The keyword with no cached interest asks for it, against the user's cap.
    assert [k["term"] for k in result.keyword_lookups] == ["garden tools"]
    assert lookups == [world.user_id]
    with world.conn.cursor() as cur:
        cur.execute(
            "select score, breakdown, sources_used from alert_checks where alert_id = %s",
            (alert,),
        )
        score, breakdown, used = cur.fetchone()  # type: ignore[misc]
    assert score == result.score
    top, other = breakdown["keywords"]
    assert top["keyword"] == "autumn knitwear" and top["rank"] == 1
    assert top["trend"]["term"] == "autumn knitwear"
    assert top["momentum"] == "rising"
    assert top["signals"]["trend"] >= 90 and top["signals"]["search"] >= 90
    assert top["signals"]["news"] > 50
    assert other["score"] < top["score"]
    assert set(used) == {"google", "search", "news"}
    # The first check is in the feed.
    assert events(world, alert)[0] == (
        "checked",
        {"from": None, "score": result.score, "keyword": "autumn knitwear"},
    )


def test_triggers_wait_for_their_run_of_checks_then_fire_once(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text="Autumn knitwear drops Friday")
    world.trend("autumn knitwear")
    alert = make_alert(
        world,
        post,
        ["autumn knitwear"],
        [{"threshold": 50, "consecutive": 2, "actions": ["email", "in_app", "hold_warning"]}],
        sources=("google",),
    )
    clock = Clock()
    ctx = ctx_at(clock, tmp_path)
    first = check_alert(world.conn, ctx, alert)
    assert first.score is not None and first.score >= 50 and first.actions == []
    clock.at += timedelta(minutes=30)
    second = check_alert(world.conn, ctx, alert)
    # Fires on the second check in a row; the hold warning only goes out when sensitive.
    assert [a["action"] for a in second.actions] == ["email", "in_app"]
    assert second.actions[0]["keyword"] == "autumn knitwear"
    assert second.actions[0]["trend"] == "autumn knitwear"
    clock.at += timedelta(minutes=30)
    third = check_alert(world.conn, ctx, alert)
    assert third.actions == []  # once
    kinds = [k for k, _ in events(world, alert)]
    assert kinds.count("fired") == 1


def test_a_falling_trigger_and_repeat_after_a_dip(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text="Garden tools sale")
    alert = make_alert(
        world,
        post,
        ["garden tools"],
        [{"direction": "falling", "threshold": 30, "consecutive": 1, "repeat": 60}],
        sources=("google",),
    )
    clock = Clock()
    ctx = ctx_at(clock, tmp_path)
    first = check_alert(world.conn, ctx, alert)  # nothing trending: score 0
    assert first.score == 0 and len(first.actions) == 2
    clock.at += timedelta(minutes=30)
    assert check_alert(world.conn, ctx, alert).actions == []  # not armed again yet
    # A trend arrives (score back above 40) after the cooldown: re-armed …
    world.trend("garden tools")
    clock.at += timedelta(minutes=60)
    rearm = check_alert(world.conn, ctx, alert)
    assert rearm.score is not None and rearm.score >= 40 and rearm.actions == []
    # … and fires again when it falls.
    with world.conn.cursor() as cur:
        cur.execute("delete from trends where source = 'ml-test'")
    world.conn.commit()
    clock.at += timedelta(minutes=30)
    assert len(check_alert(world.conn, ctx, alert).actions) == 2


def test_paused_alerts_and_posts_that_went_out_are_skipped(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text="x")
    paused = make_alert(world, post, ["x y"], [{"threshold": 1}], status="paused")
    ctx = ctx_at(Clock(), tmp_path)
    assert check_alert(world.conn, ctx, paused).reason == "paused"
    sent = world.post(channel, text="y", status="sent", at=NOW - timedelta(hours=1))
    gone = make_alert(world, sent, ["x y"], [{"threshold": 1}])
    assert check_alert(world.conn, ctx, gone).reason == "post-gone"
    assert check_alert(world.conn, ctx, str(uuid.uuid4())).reason == "missing"
