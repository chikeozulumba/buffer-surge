"""LLM steps against recorded-shape fixtures: no live keys, no network."""

import json
from pathlib import Path

import anthropic
import httpx
import httpx2

from surge_ml.llm import (
    HAIKU,
    JEV,
    ExplainInput,
    LiveLlm,
    OfflineLlm,
    TrendCandidate,
    offline_flags,
    offline_topics,
)
from surge_ml.settings import SettingsError, load_settings

FIXTURES = Path(__file__).parent / "fixtures"


def fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text())


def claude(responses: list[dict], seen: list[dict]) -> anthropic.Anthropic:
    queue = list(responses)

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(json.loads(request.content))
        body = queue.pop(0)
        status = body.pop("__status", 200)
        return httpx2.Response(status, json=body)

    return anthropic.Anthropic(
        api_key="test-key",
        max_retries=0,
        http_client=anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(handler)),
    )


def openrouter(body: dict | str, seen: list[dict], status: int = 200) -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(
            {
                "url": str(request.url),
                "auth": request.headers.get("authorization"),
                "body": json.loads(request.content),
            }
        )
        if isinstance(body, str):
            return httpx.Response(status, text=body)
        return httpx.Response(status, json=body)

    return httpx.Client(transport=httpx.MockTransport(handler))


POST = "Autumn collection drops Friday 🍂 New knitwear, made in Leeds. #autumn #knitwear"
EXPLAIN = ExplainInput(
    "impressions", 1100, 2400, 4800, ["Includes a video", "Posting at 10:00"], "lightgbm"
)


def test_live_topics_use_haiku_with_structured_output_and_low_effort():
    seen: list[dict] = []
    llm = LiveLlm(claude([fixture("anthropic_topics.json")], seen), "or-key", openrouter({}, []))
    topics, live = llm.topics(POST)
    assert live is True
    assert topics == ["autumn collection", "product launch", "knitwear"]
    req = seen[0]
    assert req["model"] == HAIKU == "claude-haiku-5-5"
    assert req["output_config"]["effort"] == "low"
    assert req["output_config"]["format"]["type"] == "json_schema"
    assert POST in req["messages"][0]["content"]
    assert "thinking" not in req and "temperature" not in req


def test_refusal_and_api_errors_fall_back_to_offline_topics():
    for response in (
        fixture("anthropic_refusal.json"),
        {"__status": 500, "type": "error", "error": {"type": "api_error", "message": "boom"}},
    ):
        llm = LiveLlm(claude([response], []), "or-key", openrouter({}, []))
        topics, live = llm.topics(POST)
        assert live is False
        assert topics == offline_topics(POST)


def test_live_explanation_reads_text_blocks_only():
    seen: list[dict] = []
    llm = LiveLlm(
        claude([fixture("anthropic_explanation.json")], seen), "or-key", openrouter({}, [])
    )
    text, live = llm.explain(EXPLAIN)
    assert live is True
    assert text.startswith("Expect about 2.4k impressions")
    assert "2.4k" in seen[0]["messages"][0]["content"]


def test_jev_flags_via_openrouter_decisions():
    seen: list[dict] = []
    llm = LiveLlm(claude([], []), "or-key", openrouter(fixture("openrouter_jev_flags.json"), seen))
    trends = [TrendCandidate("leeds floods", "GB", 0.41)]
    flags, live = llm.flags(POST, ["knitwear"], trends)
    assert live is True
    # Recorded: a sale post next to flood coverage reads as sensitive, and isn't about the trend.
    assert flags.sensitive is True
    assert flags.sensitive_reason == "Touches a disaster in the news"
    assert flags.trend_relevance == 0.003  # score 0.01 of 4 levels
    assert seen[0]["url"] == "https://openrouter.ai/api/alpha/decisions"
    assert seen[0]["auth"] == "Bearer or-key"
    body = seen[0]["body"]
    assert body["model"] == JEV == "typesafe/jev-1.13"
    assert body["state"]["current_trends"] == ["leeds floods (GB)"]
    assert body["questions"]["sensitive"]["type"] == "noul"
    assert body["questions"]["trend_relevance"]["type"] == "score"


def test_jev_bad_answers_fall_back_to_offline_flags():
    trends = [TrendCandidate("knitwear", "GB", 0.5)]
    wrong_type = {
        "answers": {
            "sensitive": {"type": "choice", "choice": "yes"},
            "sensitive_kind": {"type": "choice", "choice": "none"},
            "trend_relevance": {"type": "score", "score": 2},
        }
    }
    missing = {"answers": {"sensitive": {"type": "noul", "noul": 0.1}}}
    for client in (
        openrouter(wrong_type, []),
        openrouter(missing, []),
        openrouter({"error": {"message": "nope"}}, [], status=400),
        openrouter("upstream down", [], status=502),
    ):
        flags, live = LiveLlm(claude([], []), "k", client).flags(POST, [], trends)
        assert live is False
        assert flags == offline_flags(POST, trends)


def test_offline_rules():
    assert offline_topics(POST)[:2] == ["autumn", "knitwear"]
    calm = offline_flags(POST, [TrendCandidate("knitwear", "GB", 0.5)])
    assert calm.sensitive is False and calm.trend_relevance == 0.5
    grim = offline_flags("Our thoughts are with the flood victims today", [])
    assert grim.sensitive is True
    assert grim.sensitive_reason == "Mentions “flood”"
    text, live = OfflineLlm().explain(EXPLAIN)
    assert live is False
    assert text == (
        "Expect about 2.4k impressions in the first 7 days (likely 1.1k–4.8k). "
        "Biggest factors: includes a video, posting at 10:00."
    )


def test_live_mode_requires_both_keys():
    assert load_settings({}).llm_mode == "offline"
    try:
        load_settings({"SURGE_LLM_MODE": "live", "ANTHROPIC_API_KEY": "a"})
        raise AssertionError("expected SettingsError")
    except SettingsError:
        pass
    s = load_settings(
        {"SURGE_LLM_MODE": "live", "ANTHROPIC_API_KEY": "a", "OPENROUTER_API_KEY": "b"}
    )
    assert s.llm_mode == "live"


def test_settings_fill_gaps_from_the_repo_env(tmp_path, monkeypatch):
    from surge_ml import settings as s

    env = tmp_path / ".env"
    env.write_text(
        '# local\nDATABASE_URL="postgres://x@localhost:5433/surge"\nSURGE_EMBEDDER=hash\n'
    )
    assert s.dotenv(env) == {
        "DATABASE_URL": "postgres://x@localhost:5433/surge",
        "SURGE_EMBEDDER": "hash",
    }
    monkeypatch.setattr(s, "REPO_ENV", env)
    monkeypatch.setenv("SURGE_EMBEDDER", "hash")
    monkeypatch.delenv("DATABASE_URL", raising=False)
    assert s.load_settings().database_url == "postgres://x@localhost:5433/surge"
    monkeypatch.setenv("DATABASE_URL", "postgres://real/env")
    assert s.load_settings().database_url == "postgres://real/env"  # the environment wins


def test_repo_env_is_optional_outside_the_repo():
    from surge_ml.settings import repo_env

    # The Docker image: /app/surge_ml/settings.py has no repo root above it.
    assert repo_env(Path("/app/surge_ml/settings.py")) is None
    assert repo_env(Path("/r/services/ml/surge_ml/settings.py")) == Path("/r/.env")
