"""The forecast pipeline end to end against Postgres, offline LLM and hash embeddings."""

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
            for day, value in enumerate(curve or []):
                cur.execute(
                    """insert into post_metrics_daily (post_id, user_id, day, metric, type, unit,
                           value, captured_at, synced_at)
                       values (%s, %s, %s, 'impressions', 'impressions', 'count', %s, %s, %s)""",
                    (post_id, self.user_id, day, value, at, at),
                )
        self.conn.commit()
        return post_id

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
                          sensitive, sensitive_reason, trend_relevance, matched_trends, llm_mode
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
