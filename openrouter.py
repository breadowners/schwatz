"""Unified, connection-pooled OpenRouter client for STT, streamed LLM, and TTS."""
import asyncio
import base64
from collections import OrderedDict
import json
import os
import time

from fastapi import HTTPException
import httpx

BASE_URL = "https://openrouter.ai/api/v1/"
DEFAULT_CHAT_MODEL = os.environ.get("SPEAK_MODEL", "anthropic/claude-haiku-5.5")
DEFAULT_STT_MODEL = os.environ.get("SPEAK_STT_MODEL", "elevenlabs/scribe-v2")
DEFAULT_TTS_MODEL = os.environ.get("SPEAK_TTS_MODEL", "elevenlabs/eleven-v4-turbo")
DEFAULT_VOICE = os.environ.get("SPEAK_VOICE", "alice")

CURATED_MODELS = [
    {"id": "anthropic/claude-haiku-5.5", "name": "Claude Haiku 5.5 · Best value"},
    {"id": "openai/gpt-6-luna", "name": "GPT-6 Luna · Fast"},
    {"id": "google/gemini-3.1-flash-lite", "name": "Gemini 3.1 Flash-Lite"},
    {"id": "mistralai/mistral-large-4-0", "name": "Mistral Large 4.0"},
    {"id": "google/gemini-3.8-flash", "name": "Gemini 3.8 Flash"},
]

MEDIA_FORMATS = {
    "audio/webm": "webm",
    "video/webm": "webm",
    "audio/mp4": "mp4",
    "audio/m4a": "mp4",
    "audio/x-m4a": "mp4",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
}

VOICE_CACHE_BYTES = 16 * 1024 * 1024
VOICE_CACHE_ENTRIES = 64


def available_models():
    """Return configured models, ensuring SPEAK_MODEL is first."""
    models = list(CURATED_MODELS)
    if not any(m["id"] == DEFAULT_CHAT_MODEL for m in models):
        models.insert(0, {"id": DEFAULT_CHAT_MODEL, "name": DEFAULT_CHAT_MODEL})
    return models


def media_format(content_type: str) -> str:
    mime = (content_type or "").split(";")[0].strip().lower()
    fmt = MEDIA_FORMATS.get(mime)
    if not fmt:
        raise HTTPException(415, "Unsupported audio format. Please record again.")
    return fmt


def check_response(response: httpx.Response):
    if response.status_code in (401, 403):
        raise HTTPException(401, "OpenRouter rejected the API key. Check OPENROUTER_API_KEY or your key in Settings.")
    if response.status_code == 402:
        raise HTTPException(402, "OpenRouter credit limit reached. Check your account balance.")
    if response.status_code == 429:
        raise HTTPException(429, "OpenRouter rate limit reached. Wait a moment and retry.")
    if not response.is_success:
        # Never return raw provider bodies; they may include sensitive details.
        raise HTTPException(502, "OpenRouter could not complete this request. Please retry.")


def extract_json_string_field(buffer: str, field: str):
    """Extract a complete JSON string value for `field` from a partial JSON stream.

    Returns the decoded string as soon as the closing unescaped quote arrives,
    or None if the field is not yet complete in `buffer`.
    """
    marker = f'"{field}"'
    pos = buffer.find(marker)
    if pos == -1:
        return None
    idx = pos + len(marker)
    length = len(buffer)
    while idx < length and buffer[idx] in " \t\r\n":
        idx += 1
    if idx >= length or buffer[idx] != ":":
        return None
    idx += 1
    while idx < length and buffer[idx] in " \t\r\n":
        idx += 1
    if idx >= length or buffer[idx] != '"':
        return None
    start = idx
    idx += 1
    escaped = False
    while idx < length:
        ch = buffer[idx]
        if escaped:
            escaped = False
        elif ch == "\\":
            escaped = True
        elif ch == '"':
            try:
                return json.loads(buffer[start:idx + 1])
            except ValueError:
                return None
        idx += 1
    return None


def extract_json_object(text: str) -> str:
    """Strip markdown fences and extract the JSON object even if wrapped in prose."""
    text = text.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if len(lines) >= 2 and lines[-1].strip() == "```":
            text = "\n".join(lines[1:-1]).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        return text[start:end + 1].strip()
    return text


def strict_json_schema(schema: dict, name: str = "response") -> dict:
    """Build a provider-compatible strict JSON schema (Anthropic/OpenAI/Google/Mistral)."""
    props = {}
    for key, spec in (schema.get("properties") or {}).items():
        props[key] = {"type": spec.get("type", "string")}
    return {
        "name": name,
        "strict": True,
        "schema": {
            "type": "object",
            "properties": props,
            "required": list(props.keys()),
            "additionalProperties": False,
        },
    }


class OpenRouterClient:
    """Connection-pooled OpenRouter client with bounded in-memory TTS cache."""

    def __init__(self):
        self._client: httpx.AsyncClient | None = None
        self._voice_cache: OrderedDict[tuple[str, str], bytes] = OrderedDict()
        self._voice_cache_bytes = 0
        self._voice_lock = asyncio.Lock()

    async def start(self):
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                base_url=BASE_URL,
                timeout=httpx.Timeout(60.0, connect=10.0),
                limits=httpx.Limits(max_keepalive_connections=12, max_connections=24, keepalive_expiry=60.0),
                trust_env=False,
                follow_redirects=False,
            )

    async def close(self):
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
        self._client = None

    async def _http(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            await self.start()
        return self._client

    @staticmethod
    def _headers(key: str) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {key}",
            "X-Title": "Schwatz Luxembourgish",
        }

    async def verify_key(self, key: str) -> bool:
        client = await self._http()
        response = await client.get("key", headers=self._headers(key))
        check_response(response)
        return True

    async def transcribe(self, key: str, audio_bytes: bytes, content_type: str = "audio/webm") -> dict:
        if len(audio_bytes) < 512:
            raise HTTPException(400, "The recording is too short. Please say a sentence.")
        fmt = media_format(content_type)
        return await self.transcribe_base64(key, base64.b64encode(audio_bytes).decode("ascii"), fmt)

    async def transcribe_base64(self, key: str, audio_b64: str, fmt: str) -> dict:
        if fmt not in set(MEDIA_FORMATS.values()):
            raise HTTPException(415, "Unsupported audio format. Please record again.")
        started = time.monotonic()
        client = await self._http()
        try:
            response = await client.post(
                "audio/transcriptions",
                headers=self._headers(key),
                json={
                    "model": DEFAULT_STT_MODEL,
                    "input_audio": {"data": audio_b64, "format": fmt},
                    "language": "lb",
                    "response_format": "json",
                    "provider": {"allow_fallbacks": False},
                },
            )
            check_response(response)
            text = response.json().get("text")
            if not isinstance(text, str) or not text.strip():
                raise HTTPException(422, "I didn't catch any speech. Please try speaking again.")
            if len(text) > 2000:
                raise HTTPException(422, "That reply was a bit too long. Try a shorter sentence.")
            return {
                "text": text.strip(),
                "seconds": round(time.monotonic() - started, 2),
                "language": "lb",
                "provider": f"OpenRouter · {DEFAULT_STT_MODEL}",
            }
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(504, "Speech recognition timed out. Please retry.") from None
        except (httpx.HTTPError, ValueError, TypeError, AttributeError):
            raise HTTPException(502, "Speech recognition could not finish. Please retry.") from None

    async def speak(self, key: str, text: str, voice: str = DEFAULT_VOICE) -> bytes:
        text = text.strip()
        if not text:
            raise HTTPException(400, "Nothing to speak.")
        cache_key = (text, voice)
        async with self._voice_lock:
            cached = self._voice_cache.get(cache_key)
            if cached is not None:
                self._voice_cache.move_to_end(cache_key)
                return cached
        client = await self._http()
        try:
            response = await client.post(
                "audio/speech",
                headers=self._headers(key),
                json={
                    "model": DEFAULT_TTS_MODEL,
                    "input": text,
                    "voice": voice,
                    "response_format": "mp3",
                    "provider": {
                        "allow_fallbacks": False,
                        "options": {"elevenlabs": {"language_code": "lb"}},
                    },
                },
            )
            check_response(response)
            content_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
            if not response.content or not content_type.startswith("audio/"):
                raise HTTPException(502, "Voice synthesis returned no playable audio. Please retry.")
            data = response.content
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(504, "Voice synthesis timed out. Please retry.") from None
        except httpx.HTTPError:
            raise HTTPException(502, "Voice synthesis could not finish. Please retry.") from None

        if len(data) <= VOICE_CACHE_BYTES:
            async with self._voice_lock:
                self._voice_cache[cache_key] = data
                self._voice_cache_bytes += len(data)
                while (len(self._voice_cache) > VOICE_CACHE_ENTRIES
                       or self._voice_cache_bytes > VOICE_CACHE_BYTES):
                    _, removed = self._voice_cache.popitem(last=False)
                    self._voice_cache_bytes -= len(removed)
        return data

    def _chat_payload(self, model: str, instructions: str, messages: list[dict], schema: dict,
                      stream: bool, max_tokens: int = 1200) -> dict:
        strict = strict_json_schema(schema)
        prompt = instructions + "\nReturn raw JSON only (no markdown fences) matching:\n" + json.dumps(strict["schema"])
        if model.startswith("anthropic/"):
            system_msg = {
                "role": "system",
                "content": [{"type": "text", "text": prompt, "cache_control": {"type": "ephemeral"}}],
            }
        else:
            system_msg = {"role": "system", "content": prompt}
        payload = {
            "model": model,
            "messages": [system_msg] + messages,
            "stream": stream,
            "max_tokens": max_tokens,
            "response_format": {"type": "json_schema", "json_schema": strict},
            "provider": {"sort": "latency", "require_parameters": True, "allow_fallbacks": False},
        }
        if model.startswith("anthropic/claude-haiku-5") or model.startswith("anthropic/claude-sonnet-5"):
            payload["reasoning"] = {"effort": "low"}
        elif model.startswith("openai/gpt-6"):
            payload["reasoning"] = {"effort": "minimal"}
        elif model.startswith("google/gemini-3") or model.startswith("google/gemini-2.5"):
            payload["temperature"] = 0.4
            payload["reasoning"] = {"effort": "minimal"}
        else:
            payload["temperature"] = 0.4
        return payload

    async def generate(self, key: str, model: str, instructions: str, messages: list[dict],
                       schema: dict, max_tokens: int = 1200) -> str:
        client = await self._http()
        payload = self._chat_payload(model, instructions, messages, schema, stream=False, max_tokens=max_tokens)
        try:
            response = await client.post("chat/completions", headers=self._headers(key), json=payload)
            check_response(response)
            result = response.json()
            if "error" in result:
                raise HTTPException(502, "The conversation model could not finish this reply. Please retry.")
            text = result["choices"][0]["message"]["content"]
            if not isinstance(text, str) or not text.strip():
                raise HTTPException(502, "The conversation model returned an empty reply. Please retry.")
            return extract_json_object(text)
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(504, "The conversation model took too long. Please retry.") from None
        except (httpx.HTTPError, KeyError, IndexError, ValueError, TypeError):
            raise HTTPException(502, "The conversation model could not produce a valid reply. Please retry.") from None

    async def generate_streamed(self, key: str, model: str, instructions: str, messages: list[dict],
                                schema: dict, on_field=None, watch_field: str = "spoken",
                                max_tokens: int = 1200) -> str:
        """Stream LLM JSON and fire `on_field(value)` as soon as `watch_field` closes."""
        client = await self._http()
        payload = self._chat_payload(model, instructions, messages, schema, stream=True, max_tokens=max_tokens)
        chunks: list[str] = []
        notified = False
        try:
            async with client.stream("POST", "chat/completions", headers=self._headers(key), json=payload) as response:
                if not response.is_success:
                    await response.aread()
                    check_response(response)
                async for line in response.aiter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    raw = line[5:].strip()
                    if raw == "[DONE]":
                        break
                    try:
                        event = json.loads(raw)
                    except ValueError:
                        continue
                    if "error" in event:
                        raise HTTPException(502, "The conversation model could not finish this reply. Please retry.")
                    choices = event.get("choices") or []
                    if not choices:
                        continue
                    delta = choices[0].get("delta") or {}
                    piece = delta.get("content")
                    if not isinstance(piece, str) or not piece:
                        continue
                    chunks.append(piece)
                    if on_field and not notified:
                        value = extract_json_string_field("".join(chunks), watch_field)
                        if value is not None:
                            notified = True
                            result = on_field(value)
                            if asyncio.iscoroutine(result):
                                await result
            text = extract_json_object("".join(chunks))
            if not text:
                raise HTTPException(502, "The conversation model returned an empty reply. Please retry.")
            return text
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(504, "The conversation model took too long. Please retry.") from None
        except (httpx.HTTPError, ValueError, TypeError):
            raise HTTPException(502, "The conversation model could not finish this reply. Please retry.") from None
