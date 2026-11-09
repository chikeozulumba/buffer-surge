"""Compare: a post scored against trends the user picked, against its own forecast."""

import uuid
from pathlib import Path

import psycopg
import pytest
from test_pipeline import World, ctx

from surge_ml.compare import compare_trends
from surge_ml.pipeline import forecast_post

TEXT = "Autumn knitwear drops Friday. New wool jumpers, made in Leeds. #autumn #knitwear"


@pytest.fixture
def world(conn: psycopg.Connection):
    w = World(conn)
    yield w
    w.cleanup()


def trend_id(world: World, term: str) -> str:
    with world.conn.cursor() as cur:
        cur.execute("select id::text from trends where source = 'ml-test' and term = %s", (term,))
        r = cur.fetchone()
    assert r
    return str(r[0])


def saved(world: World, comparison_id: str) -> dict:
    with world.conn.cursor() as cur:
        cur.execute(
            """select base, combined, trends, basis, llm_mode, target_metric, forecast_id::text,
                      trend_ids::text[]
                 from trend_comparisons where id = %s""",
            (comparison_id,),
        )
        r = cur.fetchone()
        assert cur.description is not None
    assert r
    names = ["base", "combined", "trends", "basis", "llm_mode", "metric", "forecast_id", "ids"]
    return dict(zip(names, r, strict=True))


def test_trends_closer_than_the_forecast_assumed_lift_it(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text=TEXT)
    world.trend("election results")
    forecast_post(world.conn, ctx(tmp_path), post, "new")  # only a far trend was live
    world.trend("autumn knitwear")
    far, near = trend_id(world, "election results"), trend_id(world, "autumn knitwear")

    result = compare_trends(world.conn, ctx(tmp_path), post, [far, near])
    assert result["status"] == "compared"
    row = saved(world, result["comparisonId"])
    assert row["basis"] == "typical" and row["llm_mode"] == "offline"
    assert row["metric"] == "impressions" and row["forecast_id"]
    trends = row["trends"]
    # Best fit first, whatever order they were picked in.
    assert [t["term"] for t in trends] == ["autumn knitwear", "election results"]
    assert row["ids"] == [near, far]
    close, other = trends
    assert close["fit"] > other["fit"] and close["similarity"] > other["similarity"]
    assert close["lift"] > 0 >= other["lift"] - 0.001
    assert close["source"] == "ml-test" and close["country"] == "GB"
    assert close["approxTraffic"] == 500
    combined = row["combined"]
    # Together they're as good as the closest one; figures scale the forecast's range.
    assert combined["lift"] == pytest.approx(close["lift"])
    assert combined["p50"] == pytest.approx(row["base"]["p50"] * (1 + combined["lift"]), abs=0.2)
    assert combined["p10"] <= combined["p50"] <= combined["p90"]
    assert combined["sensitive"] is False


def test_skips_without_a_forecast_or_known_trends(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text=TEXT)
    world.trend("autumn knitwear")
    near = trend_id(world, "autumn knitwear")
    assert compare_trends(world.conn, ctx(tmp_path), post, [near])["reason"] == "no-forecast"
    forecast_post(world.conn, ctx(tmp_path), post, "new")
    unknown = str(uuid.uuid4())
    assert compare_trends(world.conn, ctx(tmp_path), post, [unknown])["reason"] == "no-trends"
    missing = str(uuid.uuid4())
    assert compare_trends(world.conn, ctx(tmp_path), missing, [near])["reason"] == "missing"
