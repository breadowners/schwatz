import asyncio
import base64
import json
import sys
from pathlib import Path

from fastapi import HTTPException, Request
from fastapi.testclient import TestClient
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import openrouter
import server
from content import SCENARIOS, VAULT, scenario_context, vocabulary


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-v1-" + "a" * 40)
    monkeypatch.delenv("SCHWATZ_ACCESS_CODE", raising=False)
    monkeypatch.delenv("SPEAK_ACCESS_CODE", raising=False)
    with TestClient(server.app) as c:
        yield c


def test_health_and_status_with_server_key(client):
    assert client.get("/api/health").json() == {"ok": True}
    status = client.get("/api/status").json()
    assert status["api_mode"] is True
    assert status["server_key_configured"] is True
    assert status["speech_ready"] is True
    assert status["conversation_ready"] is True
    assert status["auth_required"] is False
    assert status["authenticated"] is True
    assert openrouter.DEFAULT_CHAT_MODEL in status["models"]


def test_passcode_protects_api_and_sets_cookie(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-v1-" + "a" * 40)
    monkeypatch.setenv("SCHWATZ_ACCESS_CODE", "letzebuerg-2026")
    async def fake_speak(key, text, voice=openrouter.DEFAULT_VOICE):
        return b"mp3-bytes"
    monkeypatch.setattr(server.router, "speak", fake_speak)

    with TestClient(server.app) as c:
        st = c.get("/api/status").json()
        assert st["auth_required"] is True and st["authenticated"] is False
        assert c.post("/api/speak", json={"text": "Moien"}).status_code == 401
        assert c.post("/api/auth", json={"code": "wrong"}).status_code == 401
        ok = c.post("/api/auth", json={"code": "letzebuerg-2026"})
        assert ok.status_code == 200 and ok.json()["authenticated"] is True
        assert server.ACCESS_COOKIE in ok.cookies
        assert c.get("/api/status").json()["authenticated"] is True
        assert c.post("/api/speak", json={"text": "Moien"}).status_code == 200
        c.post("/api/auth/logout")
        assert c.post("/api/speak", json={"text": "Moien"}).status_code == 401


def test_cross_origin_and_unknown_host_blocked(client):
    assert client.post("/api/speak", headers={"Origin": "https://unrelated.example"}, json={"text": "Moien"}).status_code == 403
    assert client.get("/api/status", headers={"Host": "unrelated.example"}).status_code == 400
    assert client.post("/api/speak", headers={"Sec-Fetch-Site": "cross-site"}, json={"text": "Moien"}).status_code == 403


def test_source_scope_excludes_raw_transcripts_and_provisional_answers(tmp_path, monkeypatch):
    import content
    monkeypatch.setattr(content, "VAULT", tmp_path)
    for key in ("restaurant", "transport"):
        path = tmp_path / SCENARIOS[key]["source"]
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("# Original live capture\nPrivate raw capture.\n" + "\n".join(
            "## " + heading + "\nGenerated practice: Hutt Dir scho gewielt?"
            for heading in SCENARIOS[key]["sections"]))
    restaurant = scenario_context(SCENARIOS["restaurant"])
    transport = scenario_context(SCENARIOS["transport"])
    assert "Hutt Dir scho gewielt?" in restaurant
    assert "Original live capture" not in transport
    assert "Generated practice" in transport


def test_reference_inventory_and_bounds(client, monkeypatch):
    items = vocabulary()
    assert items
    async def fake_speak(key, text, voice=openrouter.DEFAULT_VOICE):
        return b"synthetic-mp3"
    monkeypatch.setattr(server.router, "speak", fake_speak)
    response = client.get("/api/reference-audio/0")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert client.get("/api/reference-audio/-1").status_code == 404
    assert client.get(f"/api/reference-audio/{len(items)}").status_code == 404


def test_interrupted_recording_upload_is_retriable_without_logging_audio(caplog):
    messages = iter([
        {"type": "http.request", "body": b"private-audio-payload", "more_body": True},
        {"type": "http.disconnect"},
    ])
    async def receive():
        return next(messages)
    request = Request({"type": "http", "method": "POST", "scheme": "http", "server": ("localhost", 80),
                       "path": "/api/transcribe", "query_string": b"", "headers": [(b"content-type", b"audio/webm")]}, receive)
    with pytest.raises(HTTPException) as error:
        asyncio.run(server.read_audio(request))
    assert error.value.status_code == 408
    assert "endpoint=/api/transcribe" in caplog.text
    assert "private-audio-payload" not in caplog.text


def test_turn_streams_llm_and_returns_inline_tts_audio(client, monkeypatch):
    spoken_calls = []
    async def fake_streamed(key, model, instructions, messages, schema, on_field=None, watch_field="spoken", max_tokens=500):
        payload = {
            "spoken": "Quick tip: say 'Ech wëll ee Kaffi'. Gär! Wëllt Dir Mëllech dobäi?",
            "translation": "Sure! Would you like milk with that?",
            "better_sentence": "Ech wëll ee Kaffi.",
            "feedback": "Use 'Ech wëll' instead of 'Ech wëllen'.",
        }
        if on_field:
            res = on_field(payload["spoken"])
            if asyncio.iscoroutine(res):
                await res
        return json.dumps(payload)

    async def fake_speak(key, text, voice=openrouter.DEFAULT_VOICE):
        spoken_calls.append(text)
        return b"mp3-audio-bytes"

    monkeypatch.setattr(server.router, "generate_streamed", fake_streamed)
    monkeypatch.setattr(server.router, "speak", fake_speak)

    res = client.post("/api/turn", json={
        "scenario": "restaurant",
        "messages": [{"role": "user", "content": "Ech wëllen ee Kaffi."}],
        "model": "byok/openrouter/google/gemini-3.1-flash-lite",
        "speak": True,
    })
    assert res.status_code == 200
    body = res.json()
    assert body["spoken"].startswith("Quick tip:")
    assert body["reply"] == body["spoken"]
    assert body["better_sentence"] == "Ech wëll ee Kaffi."
    assert base64.b64decode(body["audio"]) == b"mp3-audio-bytes"
    assert len(spoken_calls) == 1


def test_voice_turn_streams_transcript_reply_text_and_audio(client, monkeypatch):
    async def fake_stt(key, audio_b64, fmt):
        assert fmt == "webm"
        return {"text": "Ech hätt gär eng Kaffi.", "seconds": 0.42, "language": "lb", "provider": "test"}

    async def fake_streamed(key, model, instructions, messages, schema, on_field=None, watch_field="spoken", max_tokens=500):
        assert messages[-1] == {"role": "user", "content": "Ech hätt gär eng Kaffi."}
        spoken = "Quick tip: Kaffi is masculine, so 'ee Kaffi'. Gär! Nach eppes?"
        if on_field:
            res = on_field(spoken)
            if asyncio.iscoroutine(res):
                await res
        return json.dumps({
            "spoken": spoken,
            "translation": "Sure! Anything else?",
            "better_sentence": "Ech hätt gär ee Kaffi.",
            "feedback": "Kaffi is masculine: 'ee Kaffi'.",
        })

    async def fake_speak(key, text, voice=openrouter.DEFAULT_VOICE):
        return b"voice-mp3"

    monkeypatch.setattr(server.router, "transcribe_base64", fake_stt)
    monkeypatch.setattr(server.router, "generate_streamed", fake_streamed)
    monkeypatch.setattr(server.router, "speak", fake_speak)

    res = client.post("/api/voice-turn", json={
        "audio": base64.b64encode(b"a" * 600).decode("ascii"),
        "format": "webm",
        "scenario": "restaurant",
        "messages": [{"role": "assistant", "content": "Moien!"}],
        "speak": True,
    })
    assert res.status_code == 200
    events = [json.loads(line) for line in res.text.strip().splitlines()]
    assert [e["type"] for e in events] == ["transcript", "reply_text", "done"]
    assert events[0]["text"] == "Ech hätt gär eng Kaffi."
    assert events[1]["spoken"].startswith("Quick tip:")
    assert base64.b64decode(events[2]["audio"]) == b"voice-mp3"
    assert events[2]["better_sentence"] == "Ech hätt gär ee Kaffi."


def test_listening_answers_and_translation(client, tmp_path, monkeypatch):
    import listening
    episode = listening.EPISODES["chores"]
    detail = client.get("/api/listening/chores").json()
    assert "answer" not in detail["questions"][0]
    result = client.post("/api/listening/chores/check", json={"question_id": 0, "choice": episode["questions"][0]["answer"]}).json()
    assert result["correct"] and result["explanation"]

    async def fake_generate(key, model, instructions, messages, schema, max_tokens=900):
        return '{"translation": "I like washing dishes."}'
    monkeypatch.setattr(server.router, "generate", fake_generate)
    tr = client.post("/api/listening/translate", json={"text": "Ech spulle gär."})
    assert tr.status_code == 200 and tr.json() == {"translation": "I like washing dishes.", "generated": True}


def test_tutor_prompt_orders_correction_before_spoken_for_every_turn():
    fields = list(server.TutorReply.model_fields.keys())
    assert fields == ["better_sentence", "feedback", "spoken", "translation"]
    prompt = server.tutor_prompt(SCENARIOS["restaurant"])
    assert "EVERY turn" in prompt
    assert "ALL sentences" in prompt
    assert "better_sentence, feedback, spoken, translation" in prompt


def test_personal_key_fallback_when_no_server_key(monkeypatch):
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    monkeypatch.delenv("SCHWATZ_ACCESS_CODE", raising=False)
    verified = []
    async def fake_verify(key):
        verified.append(key)
        return True
    monkeypatch.setattr(server.router, "verify_key", fake_verify)
    with TestClient(server.app) as c:
        assert c.get("/api/status").json()["server_key_configured"] is False
        assert c.post("/api/speak", json={"text": "Moien"}).status_code == 401
        res = c.post("/api/key/verify", headers={"X-Provider-Key": "sk-or-v1-" + "b" * 40})
        assert res.status_code == 200 and res.json()["connected"] is True
        assert verified == ["sk-or-v1-" + "b" * 40]
