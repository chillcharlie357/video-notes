from __future__ import annotations

import importlib.util
import shutil
import subprocess
from pathlib import Path
from typing import Callable

from video_notes.config import Settings
from video_notes.errors import MediaError
from video_notes.openai_compat import OpenAICompatibleClient
from video_notes.subtitles import format_timestamp


def has_faster_whisper() -> bool:
    return importlib.util.find_spec("faster_whisper") is not None


def whisper_language(language: str) -> str | None:
    if not language or language.strip().lower() == "auto":
        return None
    return language.strip().replace("_", "-").split("-", 1)[0] or None


def _split_audio(audio_path: Path, workdir: Path, seconds: int) -> list[Path]:
    if seconds <= 0 or not shutil.which("ffmpeg"):
        return [audio_path]
    pattern = workdir / "chunk-%03d.mp3"
    command = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(audio_path),
        "-f",
        "segment",
        "-segment_time",
        str(seconds),
        "-reset_timestamps",
        "1",
        "-c",
        "copy",
        str(pattern),
    ]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise MediaError(f"ffmpeg audio split failed: {result.stderr.strip()[-1000:]}")
    chunks = sorted(workdir.glob("chunk-*.mp3"))
    return chunks or [audio_path]


def _transcribe_openai_compatible(
    audio_path: Path,
    workdir: Path,
    settings: Settings,
    log: Callable[[str], None],
) -> tuple[str, str]:
    if not settings.stt_model:
        raise MediaError(
            "No STT model configured. Pass --stt-model or export VIDEO_NOTES_STT_MODEL."
        )
    client = OpenAICompatibleClient(
        settings.stt_base_url or settings.base_url,
        settings.stt_api_key if settings.stt_api_key else settings.api_key,
        timeout=settings.timeout,
    )
    chunks = _split_audio(audio_path, workdir, settings.stt_chunk_seconds)
    texts: list[str] = []
    language = whisper_language(settings.language)
    for index, chunk in enumerate(chunks, start=1):
        log(
            f"transcribing chunk {index}/{len(chunks)} with OpenAI-compatible "
            f"model {settings.stt_model}"
        )
        text = client.transcribe(chunk, settings.stt_model, language=language)
        if text:
            texts.append(text)
    transcript = "\n\n".join(texts).strip()
    if not transcript:
        raise MediaError("speech-to-text returned an empty transcript")
    return transcript, f"openai:{settings.stt_model}"


def _transcribe_faster_whisper(
    audio_path: Path,
    settings: Settings,
    log: Callable[[str], None],
) -> tuple[str, str]:
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise MediaError(
            "faster-whisper is not installed; run `uv sync` or use --stt-backend openai."
        ) from exc

    log(
        f"transcribing with faster-whisper model={settings.whisper_model} "
        f"device={settings.whisper_device}"
    )
    try:
        samples = _decode_audio_with_ffmpeg(audio_path)
        model = WhisperModel(
            settings.whisper_model,
            device=settings.whisper_device,
            compute_type=settings.whisper_compute_type,
        )
        segments, _ = model.transcribe(
            samples,
            language=whisper_language(settings.language),
            vad_filter=False,
        )
        lines: list[str] = []
        for segment in segments:
            text = segment.text.strip()
            if text:
                lines.append(f"[{format_timestamp(segment.start)}] {text}")
    except Exception as exc:
        raise MediaError(f"faster-whisper transcription failed: {exc}") from exc

    transcript = "\n".join(lines).strip()
    if not transcript:
        raise MediaError("faster-whisper returned an empty transcript")
    return transcript, f"faster-whisper:{settings.whisper_model}"


def _decode_audio_with_ffmpeg(audio_path: Path):
    """Decode audio to 16 kHz mono float32 without relying on faster-whisper's PyAV path."""
    import numpy as np

    if not shutil.which("ffmpeg"):
        raise MediaError("ffmpeg is required to decode audio for faster-whisper")
    result = subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(audio_path),
            "-f",
            "f32le",
            "-ac",
            "1",
            "-ar",
            "16000",
            "pipe:1",
        ],
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        stderr = result.stderr.decode("utf-8", errors="replace").strip()
        raise MediaError(f"ffmpeg audio decode failed: {stderr[-1000:]}")
    samples = np.frombuffer(result.stdout, dtype=np.float32)
    if samples.size == 0:
        raise MediaError("ffmpeg produced no audio samples for faster-whisper")
    return samples


def transcribe_audio(
    audio_path: Path,
    workdir: Path,
    settings: Settings,
    log: Callable[[str], None],
) -> tuple[str, str]:
    backend = settings.stt_backend
    if backend == "auto":
        if settings.stt_model:
            backend = "openai"
        elif has_faster_whisper():
            backend = "faster-whisper"
        else:
            raise MediaError(
                "No transcription backend is available. Install faster-whisper or pass --stt-model."
            )
    if backend == "none":
        raise MediaError("speech-to-text is disabled")
    if backend == "openai":
        return _transcribe_openai_compatible(audio_path, workdir, settings, log)
    if backend == "faster-whisper":
        return _transcribe_faster_whisper(audio_path, settings, log)
    raise MediaError(f"unknown STT backend: {backend}")
