import asyncio
import json

import httpx
import pytest
from fastapi import HTTPException

import byok

KEY_A = "test-only-alpha-1234567890"
KEY_B = "test-only-beta-1234567890"


def model(name="test/free:free", price="0"):
    return {"id": name, "name": name, "pricing": {"prompt": price, "completion": price}}


def transport(monkeypatch, handler):
    client_type = httpx.AsyncClient
    monkeypatch.setattr(byok, "new_client", lambda key: client_type(
        base_url=byok.BASE_URL + "/", headers={"Authorization": "Bearer " + key},
        transport=httpx.MockTransport(handler)))


def test_free_check_fails_closed_for_missing_or_nonzero_prices():
    assert byok.is_free(model())
    for value in ({}, {"pricing": {}}, model(price="0.001"), model(price="unknown"),
                  {**model(), "pricing": {"prompt": "0", "completion": "0", "request": "1"}}):
        assert not byok.is_free(value)


def test_keys_are_request_scoped_and_model_calls_use_only_the_requesting_key(monkeypatch):
    calls = []
    def handler(request):
        calls.append((request.url.path, request.headers["authorization"]))
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [model()]})
        body = json.loads(request.content)
        assert body["model"] == "test/free:free"
        assert body["provider"]["allow_fallbacks"] is False
        assert "models" not in body and "tools" not in body
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"reply":"Moien!"}'}}]})
    transport(monkeypatch, handler)
    async def run():
        for key in (KEY_A, KEY_B):
            assert await byok.generate(key, byok.PREFIX + "test/free:free", True, "Tutor", [], {}) == '{"reply":"Moien!"}'
    asyncio.run(run())
    assert calls == [("/api/v1/models", "Bearer " + KEY_A), ("/api/v1/chat/completions", "Bearer " + KEY_A),
                     ("/api/v1/models", "Bearer " + KEY_B), ("/api/v1/chat/completions", "Bearer " + KEY_B)]


@pytest.mark.parametrize("models", [[], [model(price="0.01")]])
def test_removed_or_newly_paid_model_never_triggers_generation(monkeypatch, models):
    calls = []
    def handler(request):
        calls.append(request.url.path)
        return httpx.Response(200, json={"data": models})
    transport(monkeypatch, handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(byok.generate(KEY_A, byok.PREFIX + "test/free:free", True, "Tutor", [], {}))
    assert error.value.status_code == 409
    assert calls == ["/api/v1/models"]


@pytest.mark.parametrize("status", [401, 403, 402, 429, 500])
def test_provider_errors_never_echo_credentials_or_raw_details(status):
    response = httpx.Response(status, text=KEY_A)
    with pytest.raises(HTTPException) as error:
        byok.check_response(response)
    assert KEY_A not in error.value.detail


def test_connection_checks_key_without_generating_and_filters_paid_models(monkeypatch):
    calls = []
    def handler(request):
        calls.append(request.url.path)
        return httpx.Response(200, json={"data": {"private_account_detail": "hidden"} if request.url.path.endswith("/key") else [model(), model("test/paid", "1")]})
    transport(monkeypatch, handler)
    result = asyncio.run(byok.connect(KEY_A))
    assert result == [{"id": byok.PREFIX + "test/free:free", "name": "test/free:free", "free": True}]
    assert calls == ["/api/v1/key", "/api/v1/models"]


def test_paid_model_needs_explicit_opt_in_and_never_changes_model(monkeypatch):
    calls = []
    def handler(request):
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [model("test/paid", "1")]})
        payload = json.loads(request.content)
        assert KEY_A not in request.content.decode()
        calls.append(payload["model"])
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"reply":"Moien!"}'}}]})
    transport(monkeypatch, handler)
    asyncio.run(byok.generate(KEY_A, byok.PREFIX + "test/paid", False, "Tutor", [], {}))
    assert calls == ["test/paid"]


def deepseek_transport(monkeypatch, handler):
    client_type = httpx.AsyncClient
    monkeypatch.setattr(byok, "deepseek_client", lambda key: client_type(
        base_url=byok.DEEPSEEK_URL + "/", headers={"Authorization": "Bearer " + key},
        transport=httpx.MockTransport(handler)))


def test_deepseek_connection_lists_current_models_without_generation_and_requires_paid_opt_in(monkeypatch):
    calls = []
    def handler(request):
        calls.append(request.url.path)
        return httpx.Response(200, json={"data": [{"id": "deepseek-v4-pro"}, {"id": "deepseek-flash"},
            {"id": "other-provider"}, {"id": "deepseek-audio", "output_modalities": ["audio"]}, None]})
    deepseek_transport(monkeypatch, handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(byok.connect(KEY_A, provider="deepseek"))
    assert error.value.status_code == 409 and calls == []
    models = asyncio.run(byok.connect(KEY_A, False, provider="deepseek"))
    assert [m["id"] for m in models] == [byok.DEEPSEEK_PREFIX + "deepseek-flash", byok.DEEPSEEK_PREFIX + "deepseek-v4-pro"]
    assert all(m["free"] is False for m in models)
    assert calls == ["/models"]


def test_deepseek_uses_only_the_exact_model_and_requesting_key_with_json_and_no_thinking(monkeypatch):
    calls = []
    def handler(request):
        assert request.url.host == "api.deepseek.com"
        calls.append((request.url.path, request.headers["authorization"]))
        if request.url.path == "/models":
            return httpx.Response(200, json={"data": [{"id": "deepseek-flash"}]})
        payload = json.loads(request.content)
        assert payload["model"] == "deepseek-flash"
        assert payload["response_format"] == {"type": "json_object"}
        assert payload["thinking"] == {"type": "disabled"}
        assert "JSON" in payload["messages"][0]["content"]
        assert payload["messages"][1:] == [{"role": "user", "content": "Moien!"}]
        assert all(key not in request.content.decode() for key in (KEY_A, KEY_B))
        assert "provider" not in payload and "tools" not in payload
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"reply":"Moien!"}'}, "finish_reason": "stop"}]})
    deepseek_transport(monkeypatch, handler)
    for key in (KEY_A, KEY_B):
        result = asyncio.run(byok.generate(key, byok.DEEPSEEK_PREFIX + "deepseek-flash", False,
            "Tutor", [{"role": "user", "content": "Moien!"}], {}))
        assert result == '{"reply":"Moien!"}'
    assert calls == [("/models", "Bearer " + KEY_A), ("/chat/completions", "Bearer " + KEY_A),
                     ("/models", "Bearer " + KEY_B), ("/chat/completions", "Bearer " + KEY_B)]


@pytest.mark.parametrize("free_only,selected", [(True, "deepseek-flash"), (False, "deepseek-removed")])
def test_deepseek_never_generates_without_paid_permission_or_when_model_is_removed(monkeypatch, free_only, selected):
    calls = []
    def handler(request):
        calls.append(request.url.path)
        assert request.method == "GET"
        return httpx.Response(200, json={"data": [{"id": "deepseek-flash"}]})
    deepseek_transport(monkeypatch, handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(byok.generate(KEY_A, byok.DEEPSEEK_PREFIX + selected, free_only, "Tutor", [], {}))
    assert error.value.status_code == 409
    assert calls == ([] if free_only else ["/models"])


@pytest.mark.parametrize("content,finish", [("   ", "stop"), ('{"reply":"cut', "length"), (None, "stop")])
def test_deepseek_rejects_blank_or_incomplete_replies(monkeypatch, content, finish):
    def handler(request):
        if request.url.path == "/models":
            return httpx.Response(200, json={"data": [{"id": "deepseek-flash"}]})
        return httpx.Response(200, json={"choices": [{"message": {"content": content}, "finish_reason": finish}]})
    deepseek_transport(monkeypatch, handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(byok.generate(KEY_A, byok.DEEPSEEK_PREFIX + "deepseek-flash", False, "Tutor", [], {}))
    assert error.value.status_code == 502


@pytest.mark.parametrize("supports_reasoning", [False, True])
def test_flash_lite_prefers_low_latency_and_only_requests_supported_minimal_reasoning(monkeypatch, supports_reasoning):
    calls=[]
    def respond(request):
        if request.url.path.endswith('/models'):
            item=model('google/gemini-3.1-flash-lite','0.000001')
            item['supported_parameters']=['reasoning'] if supports_reasoning else []
            return httpx.Response(200,json={'data':[item]})
        body=json.loads(request.content); calls.append(body)
        assert body['provider']=={'allow_fallbacks':False,'sort':'latency'}
        assert body['model']=='google/gemini-3.1-flash-lite'
        if supports_reasoning:assert body['reasoning']=={'effort':'minimal'}
        else:assert 'reasoning' not in body
        return httpx.Response(200,json={'choices':[{'message':{'content':'{"reply":"Moien!"}'}}]})
    transport(monkeypatch,respond)
    asyncio.run(byok.generate(KEY_A,byok.PREFIX+'google/gemini-3.1-flash-lite',False,'Tutor',[],{}))
    assert len(calls)==1
