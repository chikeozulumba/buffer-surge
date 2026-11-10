"""The forecast pipeline end to end against Postgres, offline LLM and hash embeddings."""

import json
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import psycopg
import pytest

from surge_ml.dataset import build_examples
from surge_ml.embeddings import HashEmbedder
from surge_ml.llm import OfflineLlm
from surge_ml.models import backtest, promote
from surge_ml.pipeline import PipelineContext, forecast_post
from surge_ml.synthetic import generate
from surge_ml.train import run_training

NOW = datetime(2026, 11, 4, 12, 0, tzinfo=UTC)
CURVE = [400, 620, 730, 800, 850, 880, 910, 930]


class World:
    """Rows for one test user; removed (with cascades) afterwards."""

    def __init__(self, conn: psycopg.Connection) -> None:
        self.conn = conn
        self.user_id = f"ml-test-{uuid.uuid4().hex[:12]}"
        self.trends: list[str] = []
        with conn.cursor() as cur:
            cur.execute(
                "insert into \"user\" (id, name, email) values (%s, 'ML Test', %s)",
                (self.user_id, f"{self.user_id}@ml-test.surge.dev"),
            )
        conn.commit()

    def channel(self, service: str = "instagram", tz: str = "Europe/London") -> str:
        with self.conn.cursor() as cur:
            cur.execute(
                """insert into buffer_channels (user_id, buffer_channel_id, organization_id, name,
                       service, timezone) values (%s, %s, 'org', 'studio', %s, %s)
                   returning id::text""",
                (self.user_id, uuid.uuid4().hex, service, tz),
            )
            row = cur.fetchone()
        assert row
        return str(row[0])

    def post(
        self,
        channel_id: str,
        *,
        text: str,
        status: str = "scheduled",
        at: datetime = NOW + timedelta(days=1),
        assets: str = "[]",
        curve: list[float] | None = None,
        total: float | None = None,
    ) -> str:
        sent = at if status == "sent" else None
        with self.conn.cursor() as cur:
            cur.execute(
                """insert into posts (user_id, channel_id, buffer_post_id, organization_id, status,
                       service, text, assets, due_at, sent_at, buffer_created_at, buffer_updated_at,
                       content_hash)
                   select %s, %s, %s, 'org', %s, c.service, %s, %s::jsonb, %s, %s, %s, %s, 'hash'
                     from buffer_channels c where c.id = %s
                   returning id::text""",
                (
                    self.user_id,
                    channel_id,
                    uuid.uuid4().hex,
                    status,
                    text,
                    assets,
                    at,
                    sent,
                    at - timedelta(days=1),
                    at,
                    channel_id,
                ),
            )
            row = cur.fetchone()
            assert row
            post_id = str(row[0])
            if total is not None:
                # Only the latest total, as the daily backfill reads it from Buffer.
                cur.execute(
                    """update posts set metrics = %s::jsonb where id = %s""",
                    (
                        json.dumps(
                            [
                                {
                                    "name": "impressions",
                                    "type": "impressions",
                                    "unit": "count",
                                    "value": total,
                                }
                            ]
                        ),
                        post_id,
                    ),
                )
            for day, value in enumerate(curve or []):
                cur.execute(
                    """insert into post_metrics_daily (post_id, user_id, day, metric, type, unit,
                           value, captured_at, synced_at)
                       values (%s, %s, %s, 'impressions', 'impressions', 'count', %s, %s, %s)""",
                    (post_id, self.user_id, day, value, at, at),
                )
        self.conn.commit()
        return post_id

    def targets(self, countries: list[str]) -> None:
        with self.conn.cursor() as cur:
            cur.execute(
                "insert into user_preferences (user_id, target_countries) values (%s, %s)",
                (self.user_id, countries),
            )
        self.conn.commit()

    def trend(self, term: str, country: str = "GB") -> None:
        with self.conn.cursor() as cur:
            cur.execute(
                """insert into trends (source, country, term, normalized_term, approx_traffic,
                       started_at, first_seen_at, last_seen_at, expires_at)
                   values ('ml-test', %s, %s, %s, 500, %s, %s, %s, %s)""",
                (
                    country,
                    term,
                    f"ml-test {uuid.uuid4().hex[:6]} {term}",
                    NOW,
                    NOW,
                    NOW,
                    NOW + timedelta(hours=2),
                ),
            )
        self.conn.commit()

    def forecast(self, post_id: str) -> dict:
        with self.conn.cursor() as cur:
            cur.execute(
                """select method, model_version, target_metric, days, drivers, explanation, topics,
                          sensitive, sensitive_reason, trend_relevance, matched_trends, llm_mode,
                          reason, country_matches, best_slots, due_at, country_scores
                     from forecasts where post_id = %s order by created_at desc limit 1""",
                (post_id,),
            )
            r = cur.fetchone()
            assert cur.description is not None
            assert r, "no forecast written"
            return dict(zip([d.name for d in cur.description], r, strict=True))

    def cleanup(self) -> None:
        with self.conn.cursor() as cur:
            cur.execute("delete from trends where source = 'ml-test'")
            cur.execute('delete from "user" where id = %s', (self.user_id,))
        self.conn.commit()


@pytest.fixture
def world(conn: psycopg.Connection):
    w = World(conn)
    yield w
    w.cleanup()


def ctx(model_dir: Path) -> PipelineContext:
    return PipelineContext(OfflineLlm(), HashEmbedder(), model_dir, now=lambda: NOW)


def assert_valid_forecast(f: dict) -> None:
    days = f["days"]
    assert [d["day"] for d in days] == list(range(8))
    for d in days:
        assert 0 <= d["p10"] <= d["p50"] <= d["p90"]
    for q in ("p10", "p50", "p90"):
        assert all(a[q] <= b[q] for a, b in zip(days, days[1:], strict=False))
    assert f["drivers"] and all(d["label"] for d in f["drivers"])
    assert f["explanation"].startswith("Expect about")
    assert f["llm_mode"] == "offline"


def test_new_channel_gets_a_service_prior_and_matches_trends(world: World, tmp_path: Path):
    channel = world.channel()
    world.trend("autumn knitwear")
    world.trend("knitwear", country="US")  # different country: not matched for a London channel
    post = world.post(
        channel,
        text="Autumn knitwear drops Friday. #autumn #knitwear",
        assets='[{"type":"image","mimeType":"image/jpeg"}]',
    )

    result = forecast_post(world.conn, ctx(tmp_path), post, "new")
    assert result["status"] == "forecast" and result["method"] == "service-prior"

    f = world.forecast(post)
    assert_valid_forecast(f)
    assert f["model_version"] == "baseline-v1"
    assert f["target_metric"] == "impressions"
    assert f["drivers"][0]["label"] == "New channel: based on typical Instagram posts"
    assert f["topics"][:2] == ["autumn", "knitwear"]
    assert [m["term"] for m in f["matched_trends"]] == ["autumn knitwear"]
    assert f["trend_relevance"] > 0.35
    # The map sees every country; the London channel's own matches stay British.
    gb = next(m for m in f["country_matches"] if m["country"] == "GB")
    assert gb["term"] == "autumn knitwear"
    assert len({m["country"] for m in f["country_matches"]}) == len(f["country_matches"])
    assert f["due_at"] == NOW + timedelta(days=1)
    assert isinstance(f["best_slots"], list)

    with world.conn.cursor() as cur:
        cur.execute(
            "select topic, vector_dims(embedding), embedder from post_topics where post_id = %s",
            (post,),
        )
        rows = cur.fetchall()
    assert {r[0] for r in rows} == set(f["topics"])
    assert all(r[1] == 1024 and r[2] == "hash" for r in rows)


def test_channel_with_three_weeks_of_history_uses_its_own_baseline(world: World, tmp_path: Path):
    channel = world.channel()
    for i, scale in enumerate((0.8, 1.0, 1.3)):
        world.post(
            channel,
            text=f"Older post {i}",
            status="sent",
            at=NOW - timedelta(days=20 - i * 3),
            curve=[v * scale for v in CURVE],
        )
    post = world.post(channel, text="Next week's post")
    assert forecast_post(world.conn, ctx(tmp_path), post, "new")["method"] == "channel-baseline"
    f = world.forecast(post)
    assert_valid_forecast(f)
    assert f["drivers"][0]["label"] == "Based on this channel's last 3 posts"
    day7 = f["days"][-1]
    assert 740 <= day7["p50"] <= 1210  # inside the channel's own range


def test_channel_with_history_and_a_promoted_model_uses_lightgbm(world: World, tmp_path: Path):
    bundle, _ = backtest(build_examples(generate(channels=30, posts_per_channel=40)))
    bundle.save(tmp_path)
    promote(tmp_path, bundle.version)

    channel = world.channel(tz="America/New_York")
    for i in range(6):
        world.post(
            channel,
            text=f"Weekly tips #{i} #design",
            status="sent",
            at=NOW - timedelta(days=40 - i * 5),
            curve=[v * (1 + i / 10) for v in CURVE],
        )
    post = world.post(
        channel,
        text="New video: behind the scenes at the studio #design",
        assets='[{"type":"video","mimeType":"video/mp4"}]',
    )

    result = forecast_post(world.conn, ctx(tmp_path), post, "changed")
    assert result["method"] == "lightgbm"
    f = world.forecast(post)
    assert_valid_forecast(f)
    assert f["model_version"] == bundle.version
    assert all(d["feature"] != "history" or d["effect"] != 0 for d in f["drivers"])


def test_sensitive_posts_are_flagged(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text="Flash sale! Everything 50% off while the floods clean up")
    forecast_post(world.conn, ctx(tmp_path), post, "new")
    f = world.forecast(post)
    assert f["sensitive"] is True
    assert f["sensitive_reason"] == "Mentions “floods”"
    assert any(d["feature"] == "sensitive" for d in f["drivers"])


def test_missing_posts_are_skipped(conn: psycopg.Connection, tmp_path: Path):
    result = forecast_post(conn, ctx(tmp_path), str(uuid.uuid4()), "new")
    assert result == {"postId": result["postId"], "status": "skipped", "reason": "missing"}


def test_training_waits_for_enough_real_posts(conn: psycopg.Connection, tmp_path: Path):
    result = run_training(conn, tmp_path)
    assert result["status"] in ("skipped", "promoted", "rejected")
    if result["status"] == "skipped":
        assert result["reason"] == "not_enough_data"
        assert not (tmp_path / "current").exists()


def test_drafts_get_best_slots_and_sent_posts_dont(world: World, tmp_path: Path):
    channel = world.channel()
    draft = world.post(channel, text="Ideas for next week", status="draft")
    forecast_post(world.conn, ctx(tmp_path), draft, "new")
    slots = world.forecast(draft)["best_slots"]
    assert 1 <= len(slots) <= 3
    for s in slots:
        at = datetime.fromisoformat(s["at"])
        assert NOW < at <= NOW + timedelta(days=7)
    sent = world.post(channel, text="Out already", status="sent", at=NOW - timedelta(hours=2))
    forecast_post(world.conn, ctx(tmp_path), sent, "new")
    assert world.forecast(sent)["best_slots"] == []


def test_pre_publish_recheck_runs_for_the_current_due_time_only(world: World, tmp_path: Path):
    channel = world.channel()
    due = NOW + timedelta(hours=3)
    post = world.post(channel, text="Launch day", at=due)

    moved = forecast_post(
        world.conn, ctx(tmp_path), post, "pre-publish-recheck", due - timedelta(hours=1)
    )
    assert moved["status"] == "skipped" and moved["reason"] == "stale"
    missing_time = forecast_post(world.conn, ctx(tmp_path), post, "pre-publish-recheck")
    assert missing_time["reason"] == "stale"

    result = forecast_post(world.conn, ctx(tmp_path), post, "pre-publish-recheck", due)
    assert result["status"] == "forecast"
    f = world.forecast(post)
    assert f["reason"] == "pre-publish-recheck" and f["due_at"] == due

    draft = world.post(channel, text="Back to draft", status="draft", at=due)
    gone = forecast_post(world.conn, ctx(tmp_path), draft, "pre-publish-recheck", due)
    assert gone["reason"] == "stale"


def test_target_countries_drive_matching_and_every_country_is_scored(world: World, tmp_path: Path):
    channel = world.channel()  # London timezone
    world.targets(["US"])
    world.trend("autumn knitwear", country="US")
    world.trend("rugby final", country="GB")
    post = world.post(channel, text="Autumn knitwear drops Friday. #autumn #knitwear")
    forecast_post(world.conn, ctx(tmp_path), post, "new")
    f = world.forecast(post)
    # The user's target country wins over the channel's timezone.
    assert [(m["term"], m["country"]) for m in f["matched_trends"]] == [("autumn knitwear", "US")]
    scores = {c["country"]: c for c in f["country_scores"]}
    assert scores["US"]["term"] == "autumn knitwear" and scores["US"]["fit"] >= 0.5
    assert scores["GB"]["term"] is None and scores["GB"]["fit"] < scores["US"]["fit"]
    assert all(0 <= c["fit"] <= 1 for c in f["country_scores"])


def test_user_forecasts_take_a_timeline_and_sources(world: World, tmp_path: Path):
    channel = world.channel()
    world.trend("autumn knitwear")
    post = world.post(channel, text="Autumn knitwear drops Friday. #autumn #knitwear")
    result = forecast_post(
        world.conn, ctx(tmp_path), post, "user", horizon_days=14, sources=["channel_history"]
    )
    assert result["status"] == "forecast"
    with world.conn.cursor() as cur:
        cur.execute(
            """select horizon_days, sources, requested_by, days, matched_trends, explanation
                 from forecasts where post_id = %s""",
            (post,),
        )
        horizon, sources, by, days, matched, explanation = cur.fetchone()
    assert (horizon, sources, by) == (14, ["channel_history"], "user")
    assert [d["day"] for d in days] == list(range(15))
    assert matched == []  # Google Trends left out
    assert "first 14 days" in explanation


def test_pre_publish_checks_follow_the_users_settings(world: World, tmp_path: Path):
    channel = world.channel()
    due = NOW + timedelta(hours=3)
    post = world.post(channel, text="Launch day", at=due)
    with world.conn.cursor() as cur:
        cur.execute(
            """insert into user_preferences (user_id, target_countries, recheck_lead_minutes)
               values (%s, %s, 60)""",
            (world.user_id, ["GB"]),
        )
    world.conn.commit()
    old_lead = forecast_post(
        world.conn, ctx(tmp_path), post, "pre-publish-recheck", due, lead_minutes=30
    )
    assert old_lead["reason"] == "stale"
    ok = forecast_post(world.conn, ctx(tmp_path), post, "pre-publish-recheck", due, lead_minutes=60)
    assert ok["status"] == "forecast"
    with world.conn.cursor() as cur:
        cur.execute(
            "update user_preferences set recheck_enabled = false where user_id = %s",
            (world.user_id,),
        )
    world.conn.commit()
    off = forecast_post(
        world.conn, ctx(tmp_path), post, "pre-publish-recheck", due, lead_minutes=60
    )
    assert off["reason"] == "disabled"


def test_older_posts_known_only_by_their_totals_give_a_channel_baseline(
    world: World, tmp_path: Path
):
    channel = world.channel()
    for i, total in enumerate([2000.0, 2400.0, 2200.0]):
        world.post(
            channel,
            text=f"Older post {i}",
            status="sent",
            at=NOW - timedelta(days=20 + i),
            total=total,
        )
    # Sent 3 days ago: not settled yet, so it doesn't count.
    world.post(channel, text="Recent", status="sent", at=NOW - timedelta(days=3), total=99999.0)
    post = world.post(channel, text="Autumn knitwear drops Friday #autumn")
    forecast_post(world.conn, ctx(tmp_path), post, "new")
    f = world.forecast(post)
    assert f["method"] == "channel-baseline"
    assert f["target_metric"] == "impressions"
    d7 = f["days"][-1]
    assert d7["p10"] <= 2200 <= d7["p90"]
    assert 1800 < d7["p50"] < 2600


def test_baseline_forecasts_differ_by_post_content_media_and_time(world: World, tmp_path: Path):
    channel = world.channel(service="linkedin")
    plain = world.post(
        channel,
        text="Our autumn report is out https://report.example #retail #data #autumn #report #uk",
        at=NOW.replace(hour=2) + timedelta(days=1),
    )
    better = world.post(
        channel,
        text="Our autumn report is out. What surprised you?",
        at=NOW.replace(hour=10) + timedelta(days=1),
        assets='[{"mimeType": "video/mp4"}]',
    )
    for p in (plain, better):
        forecast_post(world.conn, ctx(tmp_path), p, "new")
    a, b = world.forecast(plain), world.forecast(better)
    assert a["method"] == b["method"] == "service-prior"
    assert b["days"][-1]["p50"] > a["days"][-1]["p50"]
    labels_a = {d["label"]: d["effect"] for d in a["drivers"]}
    labels_b = {d["label"]: d["effect"] for d in b["drivers"]}
    assert labels_a["A link in the caption"] < 0
    assert labels_a["5 hashtags (more than 2)"] < 0
    assert labels_b["Asks a question"] > 0 and labels_b["A video"] > 0
    assert any(k.startswith("Posting at 10:00") for k in labels_b)


def test_one_result_moves_the_typical_estimate_toward_the_channel(world: World, tmp_path: Path):
    channel = world.channel()
    world.post(channel, text="Older", status="sent", at=NOW - timedelta(days=20), total=20000.0)
    post = world.post(channel, text="Next post")
    forecast_post(world.conn, ctx(tmp_path), post, "new")
    f = world.forecast(post)
    assert f["method"] == "service-prior"
    assert "moved toward its first 1 result" in f["drivers"][0]["label"]
    # A third of the way (in log terms) from the typical 900 toward 20k.
    assert 1500 < f["days"][-1]["p50"] < 3500
