"""HeyGen text-to-speech for the GraceTalk budget voice.

Each sentence is sent to HeyGen's Turbo voice and comes back as raw 24 kHz PCM audio.
Personas use HeyGen public voices, picked by gender and age; set HEYGEN_VOICE_MAP to a
JSON object such as {"rex": "<voice_id>"} to choose specific voices instead.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os

import aiohttp
from livekit.agents import (
    APIConnectionError,
    APIConnectOptions,
    APIStatusError,
    APITimeoutError,
    tts,
    utils,
)
from livekit.agents.types import DEFAULT_API_CONNECT_OPTIONS

logger = logging.getLogger("gracetalk-agent")

HEYGEN_STREAM_URL = "https://api.heygen.com/v3/models/audio/tts/stream"
HEYGEN_VOICES_URL = "https://api.heygen.com/v3/models/audio/voices"
SAMPLE_RATE = 24000

# Persona voice (as stored in GraceTalk) -> (gender, age group, which match to use)
VOICE_PROFILES: dict[str, tuple[str, str, int]] = {
    "aria": ("female", "young", 0),
    "ara": ("female", "young", 0),
    "aurora": ("female", "young", 1),
    "eve": ("female", "middle_aged", 0),
    "cove": ("female", "middle_aged", 1),
    "sal": ("female", "old", 0),
    "leo": ("male", "middle_aged", 0),
    "rex": ("male", "middle_aged", 1),
    "orion": ("male", "middle_aged", 2),
    "vale": ("male", "young", 0),
}

_voice_cache: dict[tuple[str, str], list[dict]] = {}


def _voice_overrides() -> dict[str, str]:
    try:
        raw = json.loads(os.environ.get("HEYGEN_VOICE_MAP", "") or "{}")
        return {str(k).lower(): str(v) for k, v in raw.items()}
    except json.JSONDecodeError:
        logger.warning("HEYGEN_VOICE_MAP is not valid JSON; ignoring it")
        return {}


async def pick_heygen_voice(api_key: str, persona_voice: str) -> str | None:
    """Choose a HeyGen public English voice for this persona (None if none is available)."""
    name = (persona_voice or "").lower()
    override = _voice_overrides().get(name)
    if override:
        return override

    gender, age, index = VOICE_PROFILES.get(name, ("female", "middle_aged", 0))
    key = (gender, age)
    if key not in _voice_cache:
        params = {"type": "public", "language": "en", "gender": gender, "age": age, "limit": "50"}
        try:
            async with aiohttp.ClientSession() as session:
                async with session.get(
                    HEYGEN_VOICES_URL,
                    params=params,
                    headers={"X-Api-Key": api_key},
                    timeout=aiohttp.ClientTimeout(total=10),
                ) as resp:
                    if resp.status != 200:
                        logger.warning("HeyGen voice list failed (%s): %s", resp.status, (await resp.text())[:300])
                        return None
                    data = await resp.json()
        except Exception as exc:
            logger.warning("HeyGen voice list error: %s", exc)
            return None
        voices = [
            v for v in data.get("data", [])
            if v.get("status", "ACTIVE") == "ACTIVE" and v.get("mode") != "professional"
        ]
        us = [v for v in voices if str(v.get("locale", "")).lower().startswith("en-us")]
        voices = sorted(us or voices, key=lambda v: str(v.get("name", "")))
        _voice_cache[key] = voices
        logger.info(
            "HeyGen %s/%s voices: %s", gender, age, ", ".join(str(v.get("name")) for v in voices[:12])
        )

    voices = _voice_cache[key]
    if not voices:
        return None
    chosen = voices[index % len(voices)]
    logger.info("HeyGen voice for persona voice %s: %s (%s)", name, chosen.get("name"), chosen.get("voice_id"))
    return chosen.get("voice_id")


class HeyGenTTS(tts.TTS):
    def __init__(self, *, api_key: str, voice_id: str, model: str | None = None) -> None:
        super().__init__(
            capabilities=tts.TTSCapabilities(streaming=False),
            sample_rate=SAMPLE_RATE,
            num_channels=1,
        )
        self._api_key = api_key
        self._voice_id = voice_id
        self._model = model or os.environ.get("HEYGEN_MODEL", "heygen-voice-1-turbo")

    @property
    def model(self) -> str:
        return self._model

    @property
    def provider(self) -> str:
        return "HeyGen"

    def synthesize(
        self, text: str, *, conn_options: APIConnectOptions = DEFAULT_API_CONNECT_OPTIONS
    ) -> tts.ChunkedStream:
        return _HeyGenStream(tts=self, input_text=text, conn_options=conn_options)


class _HeyGenStream(tts.ChunkedStream):
    def __init__(self, *, tts: HeyGenTTS, input_text: str, conn_options: APIConnectOptions) -> None:
        super().__init__(tts=tts, input_text=input_text, conn_options=conn_options)
        self._heygen = tts

    async def _run(self, output_emitter: tts.AudioEmitter) -> None:
        output_emitter.initialize(
            request_id=utils.shortuuid(),
            sample_rate=SAMPLE_RATE,
            num_channels=1,
            mime_type="audio/pcm",
        )
        body = {
            "model": self._heygen._model,
            "voice_id": self._heygen._voice_id,
            "text": self._input_text,
            "language": "en",
            "output_format": {"encoding": "pcm", "sample_rate_hertz": SAMPLE_RATE},
        }
        try:
            session = utils.http_context.http_session()
            async with session.post(
                HEYGEN_STREAM_URL,
                json=body,
                headers={"X-Api-Key": self._heygen._api_key, "Content-Type": "application/json"},
                timeout=aiohttp.ClientTimeout(total=30, sock_connect=self._conn_options.timeout),
            ) as resp:
                if resp.status != 200:
                    detail = (await resp.text())[:300]
                    logger.warning("HeyGen speech failed (%s): %s", resp.status, detail)
                    raise APIStatusError(message=detail, status_code=resp.status, request_id=None, body=None)
                async for chunk in resp.content.iter_chunked(4800):
                    output_emitter.push(chunk)
            output_emitter.flush()
        except asyncio.TimeoutError:
            raise APITimeoutError() from None
        except APIStatusError:
            raise
        except Exception as exc:
            raise APIConnectionError(f"HeyGen request failed ({type(exc).__name__})") from exc
