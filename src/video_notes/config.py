from __future__ import annotations

import os
from dataclasses import dataclass


def _env(*names: str) -> str | None:
    for name in names:
        value = os.environ.get(name, "").strip()
        if value:
            return value
    return None


def normalize_base_url(value: str) -> str:
    return value.strip().rstrip("/")


@dataclass(frozen=True)
class Settings:
    base_url: str
    api_key: str | None
    model: str | None
    timeout: float = 300.0
    language: str = "auto"
    sub_langs: str | None = None
    cookies_from_browser: str | None = None
    cookies_file: str | None = None
    stt_backend: str = "auto"
    stt_base_url: str | None = None
    stt_api_key: str | None = None
    stt_model: str | None = None
    stt_chunk_seconds: int = 1200
    whisper_model: str = "small"
    whisper_device: str = "auto"
    whisper_compute_type: str = "default"
    max_duration_minutes: float = 0.0
    max_transcript_chars: int = 30000
    temperature: float = 0.2
    note_language: str = "zh"
    prompt: str | None = None


def resolve_settings(args: object | None = None) -> Settings:
    def arg(name: str, default: object = None) -> object:
        return getattr(args, name, default) if args is not None else default

    base_url = normalize_base_url(
        str(
            arg("base_url")
            or _env("VIDEO_NOTES_BASE_URL", "OPENAI_BASE_URL")
            or "https://api.openai.com/v1"
        )
    )
    api_key = arg("api_key") or _env("VIDEO_NOTES_API_KEY", "OPENAI_API_KEY")
    model = arg("model") or _env("VIDEO_NOTES_MODEL", "OPENAI_MODEL")
    stt_base_url = normalize_base_url(
        str(
            arg("stt_base_url")
            or _env("VIDEO_NOTES_STT_BASE_URL")
            or base_url
        )
    )
    stt_api_key = (
        arg("stt_api_key")
        or _env("VIDEO_NOTES_STT_API_KEY")
        or api_key
    )
    stt_model = arg("stt_model") or _env(
        "VIDEO_NOTES_STT_MODEL", "OPENAI_STT_MODEL"
    )
    whisper_model = (
        arg("whisper_model")
        or _env("VIDEO_NOTES_WHISPER_MODEL")
        or "small"
    )
    whisper_device = (
        arg("whisper_device")
        or _env("VIDEO_NOTES_WHISPER_DEVICE")
        or "auto"
    )
    whisper_compute_type = (
        arg("whisper_compute_type")
        or _env("VIDEO_NOTES_WHISPER_COMPUTE_TYPE")
        or "default"
    )
    max_duration_minutes = float(arg("max_duration_minutes", 0.0) or 0.0)

    return Settings(
        base_url=base_url,
        api_key=str(api_key) if api_key else None,
        model=str(model) if model else None,
        timeout=float(arg("timeout", 300.0) or 300.0),
        language=str(arg("language") or _env("VIDEO_NOTES_LANGUAGE") or "auto"),
        sub_langs=(
            str(arg("sub_langs") or _env("VIDEO_NOTES_SUB_LANGS"))
            if (arg("sub_langs") or _env("VIDEO_NOTES_SUB_LANGS"))
            else None
        ),
        cookies_from_browser=(
            str(arg("cookies_from_browser"))
            if arg("cookies_from_browser")
            else None
        ),
        cookies_file=str(arg("cookies_file")) if arg("cookies_file") else None,
        stt_backend=str(arg("stt_backend") or "auto"),
        stt_base_url=stt_base_url,
        stt_api_key=str(stt_api_key) if stt_api_key else None,
        stt_model=str(stt_model) if stt_model else None,
        stt_chunk_seconds=int(arg("stt_chunk_seconds", 1200) or 0),
        whisper_model=str(whisper_model),
        whisper_device=str(whisper_device),
        whisper_compute_type=str(whisper_compute_type),
        max_duration_minutes=max_duration_minutes,
        max_transcript_chars=int(arg("max_transcript_chars", 30000) or 30000),
        temperature=float(arg("temperature", 0.2) if arg("temperature") is not None else 0.2),
        note_language=str(arg("note_language") or "zh"),
        prompt=str(arg("prompt")) if arg("prompt") else None,
    )

