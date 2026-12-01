import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest

import benchmark_openrouter as benchmark
import byok


@pytest.mark.parametrize("data", [
    {},
    {"limit": None, "limit_remaining": None, "limit_reset": None},
    {"limit": 20, "limit_remaining": 20, "limit_reset": None},
    {"limit": 1, "limit_remaining": 1, "limit_reset": "daily"},
    {"limit": 1, "limit_remaining": 1},
    {"limit": 1, "limit_remaining": 0, "limit_reset": None},
    {"limit": "NaN", "limit_remaining": 1, "limit_reset": None},
    {"limit": 1, "limit_remaining": 2, "limit_reset": None},
])
def test_paid_benchmark_rejects_unbounded_resetting_exhausted_or_unknown_key(monkeypatch, data):
    client_type = httpx.AsyncClient
    calls = []
    def handler(request):
        calls.append(request.url.path)
        return httpx.Response(200, json={"data": data})
    monkeypatch.setattr(byok, "new_client", lambda key: client_type(
        base_url=byok.BASE_URL + "/", transport=httpx.MockTransport(handler)))
    with pytest.raises(SystemExit, match="lifetime"):
        asyncio.run(benchmark.require_capped_paid_key("test-only-key"))
    assert calls == ["/api/v1/key"]


def test_paid_benchmark_uses_only_explicit_model_and_does_not_save_key(tmp_path, monkeypatch):
    key = "sk-or-v1-" + "a" * 64  # Synthetic, never a real credential.
    monkeypatch.setenv("OPENROUTER_API_KEY", key)
    monkeypatch.setattr(benchmark, "__file__", str(tmp_path / "benchmark_openrouter.py"))
    monkeypatch.setattr(benchmark, "CASES", benchmark.CASES[:1])
    requests = []
    model = {"id": "test/paid", "pricing": {"prompt": "0.000001", "completion": "0.000001"}}
    def handler(request):
        requests.append(request)
        if request.url.path.endswith("/key"):
            return httpx.Response(200, json={"data": {"limit": 1, "limit_remaining": .95, "limit_reset": None}})
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [model]})
        body = json.loads(request.content)
        assert body["model"] == "test/paid" and body["provider"]["allow_fallbacks"] is False
        assert body["max_tokens"] == 800
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({
            "reply": "Moien!", "translation": "Hello!", "feedback": "", "better_sentence": ""})}}]})
    client_type = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client_type(
        transport=httpx.MockTransport(handler), **kwargs))
    args = SimpleNamespace(models=["test/paid"], allow_paid=True, list=False, repeats=1, output="results.json")
    asyncio.run(benchmark.run(args))
    report = (tmp_path / ".cache/results.json").read_text()
    assert key not in report and "limit_remaining" not in report
    assert json.loads(report)["runs"][0]["protocol_valid"]
    assert len([r for r in requests if r.method == "POST"]) == 1
    assert len([r for r in requests if r.url.path.endswith("/key")]) == 3


def test_paid_mode_never_selects_models_implicitly():
    with pytest.raises(SystemExit, match="explicit model IDs"):
        asyncio.run(benchmark.run(SimpleNamespace(models=[], allow_paid=True)))


@pytest.mark.parametrize("failure", [503, "network"])
def test_cap_check_retries_only_read_requests_and_recovers(monkeypatch, failure):
    calls = []
    def handler(request):
        calls.append((request.method, request.url.path))
        if len(calls) == 1:
            if failure == "network":
                raise httpx.ConnectError("private-provider-details", request=request)
            return httpx.Response(failure, text="private-provider-details")
        return httpx.Response(200, json={"data": {"limit": 1, "limit_remaining": .9, "limit_reset": None}})
    client_type = httpx.AsyncClient
    monkeypatch.setattr(byok, "new_client", lambda key: client_type(
        base_url=byok.BASE_URL + "/", transport=httpx.MockTransport(handler)))
    async def no_wait(seconds):
        pass
    monkeypatch.setattr(benchmark.asyncio, "sleep", no_wait)
    asyncio.run(benchmark.require_capped_paid_key("test-only-key"))
    assert calls == [("GET", "/api/v1/key")] * 2


@pytest.mark.parametrize("status,expected_calls", [(503, 3), (401, 1), (429, 1)])
def test_cap_check_stops_cleanly_and_does_not_echo_provider_body(monkeypatch, status, expected_calls):
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(status, text="private-provider-details")
    client_type = httpx.AsyncClient
    monkeypatch.setattr(byok, "new_client", lambda key: client_type(
        base_url=byok.BASE_URL + "/", transport=httpx.MockTransport(handler)))
    async def no_wait(seconds):
        pass
    monkeypatch.setattr(benchmark.asyncio, "sleep", no_wait)
    with pytest.raises(SystemExit, match=f"HTTP {status}") as error:
        asyncio.run(benchmark.require_capped_paid_key("test-only-key"))
    assert "private-provider-details" not in str(error.value)
    assert len(calls) == expected_calls
    assert all(r.method == "GET" and r.url.path == "/api/v1/key" for r in calls)


@pytest.mark.parametrize("body", ["invalid-json", [], {"data": None}, {"data": []}])
def test_cap_check_fails_closed_on_malformed_response(monkeypatch, body):
    client_type = httpx.AsyncClient
    def handler(request):
        return httpx.Response(200, json=body)
    monkeypatch.setattr(byok, "new_client", lambda key: client_type(
        base_url=byok.BASE_URL + "/", transport=httpx.MockTransport(handler)))
    with pytest.raises(SystemExit, match="unreadable spending cap"):
        asyncio.run(benchmark.require_capped_paid_key("test-only-key"))


@pytest.mark.parametrize("wrapper", ["{}", " '{}' ", '"{}"', "Bearer {}", "OPENROUTER_API_KEY='{}'", 'export OPENROUTER_API_KEY="{}"',
                                     "\x1b[200~{}\x1b[201~", "\x1b[200~Bearer {}\x1b[201~",
                                     "\ufeff{}\u200b"])
def test_key_input_accepts_common_paste_wrappers(wrapper):
    key = "sk-or-v1-" + "a" * 64
    assert benchmark.normalize_api_key(wrapper.format(key)) == key


@pytest.mark.parametrize("value", ["", "my-test-key", "a" * 64, "sk-or-v1-...123", "sk-or-v1-short",
                                       "sk-or-v1-" + "a" * 64 + "\x1b[201~", "sk-or-v1-" + "a" * 32 + " b" * 32])
def test_invalid_paste_is_rejected_without_echoing_input(value):
    with pytest.raises(ValueError) as exc:
        benchmark.normalize_api_key(value)
    if value:
        assert value not in str(exc.value)


def test_hidden_prompt_can_correct_bad_input_without_network_or_secret_output(monkeypatch, capsys):
    key = "sk-or-v1-" + "b" * 64
    values = iter(["my-key-name", key])
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    monkeypatch.setattr(benchmark.sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(benchmark.getpass, "getpass", lambda prompt: next(values))
    assert benchmark.read_api_key() == key
    output = capsys.readouterr().out
    assert "complete OpenRouter" in output and key not in output and "my-key-name" not in output


@pytest.mark.parametrize("body,expected", [
    ({"error": {"message": "Invalid API key: private-details"}}, "did not recognize"),
    ({"error": {"message": "Missing Authentication header private-details"}}, "authentication header"),
    ({"error": {"message": "unknown private-details"}}, "specific cause could not be identified"),
    (None, "specific cause could not be identified"),
])
def test_bad_request_diagnosis_uses_fixed_messages_only(body, expected):
    message = benchmark.key_check_error(httpx.Response(400, json=body))
    assert expected in message
    assert "HTTP 400" in message and "private-details" not in message
