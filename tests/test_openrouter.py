import asyncio
import base64
import json

from fastapi import HTTPException
import httpx
import pytest

import openrouter


def make_client(handler):
    router = openrouter.OpenRouterClient()
    router._client = httpx.AsyncClient(
        base_url=openrouter.BASE_URL,
        transport=httpx.MockTransport(handler),
    )
    return router


def test_extract_json_string_field_handles_partials_escapes_and_luxembourgish():
    assert openrouter.extract_json_string_field('{"spoken": "Moien', "spoken") is None
    assert openrouter.extract_json_string_field('{"spoken": "Moien! Wéi geet et?"', "spoken") == "Moien! Wéi geet et?"
    escaped = '{"spoken": "Quick tip: say \\"Ech wëll\\", not \\"Ech wëllen\\". Gär!", "translation": "Sure!"'
    assert openrouter.extract_json_string_field(escaped, "spoken") == 'Quick tip: say "Ech wëll", not "Ech wëllen". Gär!'
    assert openrouter.extract_json_string_field('{"other": 1, "spoken": "Ech si midd."}', "spoken") == "Ech si midd."


def test_transcribe_passes_compressed_audio_directly_with_lb():
    calls = []
    def handler(request):
        calls.append(request)
        assert request.url.path == "/api/v1/audio/transcriptions"
        assert request.headers["authorization"] == "Bearer test-key"
        body = json.loads(request.content)
        assert body["model"] == openrouter.DEFAULT_STT_MODEL
        assert body["language"] == "lb"
        assert body["input_audio"]["format"] == "webm"
        assert base64.b64decode(body["input_audio"]["data"]) == b"x" * 600
        return httpx.Response(200, json={"text": "Ech hätt gär ee Kaffi."})

    router = make_client(handler)
    result = asyncio.run(router.transcribe("test-key", b"x" * 600, "audio/webm;codecs=opus"))
    assert len(calls) == 1
    assert result["text"] == "Ech hätt gär ee Kaffi."
    assert result["language"] == "lb"


def test_transcribe_rejects_short_or_unsupported_recordings():
    router = make_client(lambda req: httpx.Response(200, json={"text": "Moien"}))
    with pytest.raises(HTTPException) as short_err:
        asyncio.run(router.transcribe("test-key", b"tiny", "audio/webm"))
    assert short_err.value.status_code == 400
    with pytest.raises(HTTPException) as fmt_err:
        asyncio.run(router.transcribe("test-key", b"x" * 600, "text/plain"))
    assert fmt_err.value.status_code == 415


def test_speak_caches_audio_and_pins_luxembourgish():
    calls = []
    def handler(request):
        calls.append(request)
        assert request.url.path == "/api/v1/audio/speech"
        body = json.loads(request.content)
        assert body["model"] == openrouter.DEFAULT_TTS_MODEL
        assert body["input"] == "Moien!"
        assert body["response_format"] == "mp3"
        assert body["provider"]["options"]["elevenlabs"]["language_code"] == "lb"
        return httpx.Response(200, content=b"mp3-audio", headers={"Content-Type": "audio/mpeg"})

    router = make_client(handler)
    assert asyncio.run(router.speak("test-key", "Moien!")) == b"mp3-audio"
    assert asyncio.run(router.speak("test-key", "Moien!")) == b"mp3-audio"
    assert len(calls) == 1


def test_generate_streamed_triggers_callback_before_stream_ends():
    events = [
        'data: {"choices":[{"delta":{"content":"{\\"spoken\\": \\"Moien! Wéi"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":" geet et?\\", \\"trans"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"lation\\": \\"Hello! How are you?\\", \\"better_sentence\\": \\"\\", \\"feedback\\": \\"\\"}"}}]}\n\n',
        'data: [DONE]\n\n',
    ]
    seen = []

    def handler(request):
        body = json.loads(request.content)
        assert body["stream"] is True
        assert body["provider"]["sort"] == "latency"
        assert body["provider"]["require_parameters"] is True
        assert body["response_format"]["type"] == "json_schema"
        assert body["response_format"]["json_schema"]["strict"] is True
        assert body["response_format"]["json_schema"]["schema"]["additionalProperties"] is False
        assert body["reasoning"] == {"effort": "low"}
        assert "temperature" not in body
        assert body["messages"][0]["content"][0]["cache_control"] == {"type": "ephemeral"}
        return httpx.Response(200, content="".join(events).encode("utf-8"), headers={"Content-Type": "text/event-stream"})

    router = make_client(handler)
    raw = asyncio.run(router.generate_streamed(
        "test-key", "anthropic/claude-haiku-5.5", "System", [{"role": "user", "content": "Moien"}],
        {"type": "object", "properties": {"spoken": {"type": "string"}, "translation": {"type": "string"}}},
        on_field=lambda val: seen.append(val), watch_field="spoken",
    ))
    assert seen == ["Moien! Wéi geet et?"]
    assert json.loads(raw)["translation"] == "Hello! How are you?"


def test_extract_json_object_handles_fences_and_prose():
    wrapped = 'Sure, here is the JSON:\n```json\n{"spoken": "Moien!"}\n```\n'
    assert openrouter.extract_json_object(wrapped) == '{"spoken": "Moien!"}'


@pytest.mark.parametrize("status", [401, 402, 429, 502])
def test_provider_errors_never_leak_raw_body(status):
    router = make_client(lambda req: httpx.Response(status, json={"error": "secret-provider-detail"}))
    with pytest.raises(HTTPException) as err:
        asyncio.run(router.speak("test-key", "Moien"))
    assert err.value.status_code == status
    assert "secret-provider-detail" not in err.value.detail
