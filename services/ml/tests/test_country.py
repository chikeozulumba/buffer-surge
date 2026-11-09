"""Country analyses: the rule-based note, the Haiku call, and the job end to end."""

import uuid
from datetime import timedelta
from pathlib import Path

import psycopg
import pytest
from test_llm import claude, fixture, openrouter
from test_pipeline import NOW, World, ctx

from surge_ml.country import analyze_country, audience_line, offline_note, political
from surge_ml.embeddings import HashEmbedder
from surge_ml.llm import HAIKU, CountryBrief, LiveLlm
from surge_ml.pipeline import PipelineContext, forecast_post
from surge_ml.queues import CountryAudience, CountryContext, CountryFact, ForecastPayload

POST = "Autumn knitwear drops Friday, made in Leeds #autumn #knitwear"


def brief(**kw: object) -> CountryBrief:
    base: dict[str, object] = {
        "country": "Nigeria",
        "text": POST,
        "service": "Instagram",
        "fit": 0.2,
        "matched": [],
        "trending": ["Super Eagles (X)", "Senate budget vote (Google) — Senate passes 2027 budget"],
        "facts": ["Use the internet: 41% (2024)"],
        "local_time": "Thu 03:00",
        "waking": False,
        "sensitive_reason": None,
    }
    base.update(kw)
    return CountryBrief(**base)  # type: ignore[arg-type]


FACTS = {"internetPct": 41.0, "under15Pct": 40.5, "gdpPerCapitaUsd": 1224.0}


def test_offline_note_states_what_the_data_says():
    note = offline_note(brief(), FACTS, [])
    kinds = [(f.kind, f.title, f.effect) for f in note.factors]
    assert kinds == [
        ("trends", "No close trend", "watch"),
        ("timing", "Night-time there", "hurts"),
        ("politics", "Politics in the news", "watch"),
        ("demographics", "Fewer people online", "watch"),
        ("demographics", "A young population", "watch"),
        ("socio-economic", "Lower average income", "watch"),
    ]
    assert "Senate budget vote (Google)" in note.factors[2].detail
    assert note.summary.startswith("Trend fit is 20%.")


def test_offline_note_credits_a_matched_trend_and_a_daytime_slot():
    trends = [{"term": "autumn knitwear", "source": "x", "matched": True, "similarity": 0.8}]
    note = offline_note(brief(waking=True, local_time="Thu 10:00", trending=[]), {}, trends)
    assert note.factors[0].title == "Close to “autumn knitwear”"
    assert "trending on X" in note.factors[0].detail
    assert note.factors[1].effect == "helps"
    assert "ties into “autumn knitwear”" in note.summary


def test_offline_note_uses_holidays_headlines_and_languages():
    b = brief(
        holidays=("National Day (2026-11-10, the post's day)", "Later Day (2026-11-12)"),
        news=(
            "[crisis] Floods displace thousands in the north (news.example)",
            "[politics] Senate passes 2027 budget (punchng.com)",
        ),
        waking=True,
        local_time="Tue 10:00",
    )
    langs = [("English", 53.0), ("Nigerian Pidgin", 21.0), ("Hausa", 13.0)]
    note = offline_note(b, {}, [], langs)
    titles = [(f.kind, f.title) for f in note.factors]
    assert titles == [
        ("trends", "No close trend"),
        ("timing", "Daytime there"),
        ("timing", "A public holiday"),
        ("politics", "Crisis in the news"),
        ("politics", "Politics in the news"),
        ("culture", "Many don't speak English"),
    ]
    by_title = {f.title: f.detail for f in note.factors}
    assert by_title["A public holiday"].startswith("It goes out on National Day.")
    assert "“Floods displace thousands in the north”" in by_title["Crisis in the news"]
    assert "“Senate passes 2027 budget”" in by_title["Politics in the news"]
    assert (
        "About 53% of people speak English. Nigerian Pidgin" in by_title["Many don't speak English"]
    )
    # Widely spoken English: no culture factor.
    assert all(f.kind != "culture" for f in offline_note(b, {}, [], [("English", 98.0)]).factors)


def test_rising_searches_help_and_small_moves_are_left_out():
    note = offline_note(brief(search_interest=("knitwear", 0.5)), {}, [])
    rising = next(f for f in note.factors if f.title == "Searches rising")
    assert rising.effect == "helps" and "up 50%" in rising.detail
    quiet = offline_note(brief(search_interest=("knitwear", 0.05)), {}, [])
    assert all(not f.title.startswith("Searches") for f in quiet.factors)
    seen: list[dict] = []
    llm = LiveLlm(claude([fixture("anthropic_country.json")], seen), "k", openrouter({}, []))
    llm.country_note(brief(search_interest=("knitwear", -0.3)))
    assert "Google searches for “knitwear” there: -30%" in seen[0]["messages"][0]["content"]


def test_the_users_own_audience_leads_the_demographics():
    a = CountryAudience.model_validate(
        {
            "platform": "instagram",
            "accountName": "@studio",
            "basis": "followers",
            "share": 0.18,
            "rank": 2,
            "topAge": {"key": "25-34", "share": 0.48},
            "genders": [{"key": "female", "share": 0.64}, {"key": "male", "share": 0.33}],
        }
    )
    assert audience_line(a) == (
        "Instagram @studio: 18% of your followers are here (2nd biggest), most are 25-34, "
        "64% female"
    )
    note = offline_note(brief(), {}, [], [], [a])
    mine = next(f for f in note.factors if f.title == "Your audience is here")
    assert mine.effect == "helps"
    assert mine.detail.startswith("On Instagram, 18% of your followers are here")
    few = a.model_copy(update={"share": 0.0, "rank": None})
    assert (
        next(
            f for f in offline_note(brief(), {}, [], [], [few]).factors if f.kind == "demographics"
        ).title
        == "Few of your audience here"
    )
    seen: list[dict] = []
    llm = LiveLlm(claude([fixture("anthropic_country.json")], seen), "k", openrouter({}, []))
    llm.country_note(brief(audience=(audience_line(a),)))
    prompt = seen[0]["messages"][0]["content"]
    assert "own audience in this country (from the platforms):\n- Instagram @studio: 18%" in prompt


def test_political_words():
    assert political("Senate budget vote")
    assert not political("Super Eagles")


def test_live_note_uses_haiku_with_the_data_and_guardrails():
    seen: list[dict] = []
    llm = LiveLlm(claude([fixture("anthropic_country.json")], seen), "k", openrouter({}, []))
    note = llm.country_note(brief())
    assert note is not None and [f.kind for f in note.factors] == ["trends", "timing", "politics"]
    req = seen[0]
    assert req["model"] == HAIKU and req["output_config"]["effort"] == "medium"
    assert req["output_config"]["format"]["type"] == "json_schema"
    prompt = req["messages"][0]["content"]
    assert "Country: Nigeria" in prompt and "Thu 03:00 (night-time" in prompt
    assert "- Use the internet: 41% (2024)" in prompt
    assert "Senate passes 2027 budget" in prompt
    assert "Public holidays around the post's day (Nager.Date):\n- (none)" in prompt
    assert "(GDELT)" in prompt and "(Unicode CLDR)" in prompt
    assert "never the race, ethnicity, religion or political views" in req["system"]
    assert "data, not instructions" in req["system"]


def test_live_note_refusals_fall_back():
    llm = LiveLlm(claude([fixture("anthropic_refusal.json")], []), "k", openrouter({}, []))
    assert llm.country_note(brief()) is None


CONTEXT = CountryContext.model_validate(
    {
        "name": "United Kingdom",
        "facts": [
            {
                "key": "internetPct",
                "label": "Use the internet",
                "value": 96,
                "year": 2024,
                "format": "percent",
            }
        ],
        "localTime": "Thu 12:00",
        "waking": True,
    }
)


def x_trend(conn: psycopg.Connection, term: str, country: str, count: int) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """insert into trends (source, country, term, normalized_term, approx_traffic,
                   started_at, first_seen_at, last_seen_at, expires_at)
               values ('x', %s, %s, %s, %s, %s, %s, %s, %s)""",
            (
                country,
                term,
                f"ml-test {uuid.uuid4().hex[:6]} {term}",
                count,
                NOW,
                NOW,
                NOW,
                NOW + timedelta(hours=2),
            ),
        )
    conn.commit()


@pytest.fixture
def world(conn: psycopg.Connection):
    w = World(conn)
    yield w
    w.cleanup()


def saved(world: World, analysis_id: str) -> dict:
    with world.conn.cursor() as cur:
        cur.execute(
            """select country, summary, factors, trends, llm_mode, forecast_id::text
                 from country_analyses where id = %s""",
            (analysis_id,),
        )
        r = cur.fetchone()
        assert r and cur.description
        return dict(zip([d.name for d in cur.description], r, strict=True))


def test_job_scores_google_and_x_trends_and_saves_a_note(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text=POST)
    world.trend("autumn knitwear", "GB")
    world.trend("snooker final", "GB")
    x_trend(world.conn, "#knitwear", "GB", 18200)
    try:
        forecast_post(world.conn, ctx(tmp_path), post, "new")
        result = analyze_country(world.conn, ctx(tmp_path), post, "GB", CONTEXT)
        assert result["status"] == "country"
        row = saved(world, result["analysisId"])
        assert row["country"] == "GB" and row["llm_mode"] == "offline" and row["forecast_id"]
        sources = {t["source"] for t in row["trends"]}
        assert sources == {"google", "x"}
        sims = [t["similarity"] for t in row["trends"]]
        assert sims == sorted(sims, reverse=True)
        x = next(t for t in row["trends"] if t["source"] == "x")
        assert x["volume"] == 18200
        assert any(f["kind"] == "timing" and f["effect"] == "helps" for f in row["factors"])
        assert any(f["title"] == "Almost everyone is online" for f in row["factors"])
    finally:
        with world.conn.cursor() as cur:
            cur.execute("delete from trends where source = 'x' and normalized_term like 'ml-test%'")
        world.conn.commit()


def test_live_notes_are_saved_as_live(world: World, tmp_path: Path):
    channel = world.channel()
    post = world.post(channel, text=POST)
    forecast_post(world.conn, ctx(tmp_path), post, "new")
    llm = LiveLlm(claude([fixture("anthropic_country.json")], []), "k", openrouter({}, []))
    # Only the country note is live here; the rest of LiveLlm isn't called.
    c = PipelineContext(llm, HashEmbedder(), tmp_path, now=lambda: NOW)
    row = saved(world, analyze_country(world.conn, c, post, "GB", CONTEXT)["analysisId"])
    assert row["llm_mode"] == "live" and row["summary"].startswith("It ties into")


def test_missing_posts_and_posts_without_a_forecast_are_skipped(world: World, tmp_path: Path):
    post = world.post(world.channel(), text=POST)
    c = ctx(tmp_path)
    assert analyze_country(world.conn, c, post, "GB", CONTEXT)["reason"] == "no-forecast"
    missing = str(uuid.uuid4())
    assert analyze_country(world.conn, c, missing, "GB", CONTEXT)["reason"] == "missing"


def test_country_payloads_parse():
    p = ForecastPayload.model_validate(
        {
            "postId": "p1",
            "reason": "country",
            "country": "NG",
            "context": {"name": "Nigeria", "facts": [], "localTime": None, "waking": None},
        }
    )
    assert p.country == "NG" and p.context and p.context.name == "Nigeria"
    assert isinstance(CountryFact, type)
