from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

from video_notes.config import Settings
from video_notes.errors import MediaError
from video_notes.stt import transcribe_audio
from video_notes.subtitles import parse_subtitle_file

DEFAULT_SUB_LANGS = "zh-Hans,zh-CN,zh,zh-Hant,zh-TW,ai-zh,en-US,en-GB,en"
TRANSCRIPT_SUFFIXES = {".txt", ".md", ".srt", ".vtt"}
LANGUAGE_ORDER = [
    "zh-hans",
    "zh-cn",
    "zh",
    "zh-hant",
    "zh-tw",
    "ai-zh",
    "en-us",
    "en-gb",
    "en",
]


@dataclass
class SourceDocument:
    input_value: str
    source_type: str
    source_id: str
    title: str
    webpage_url: str | None
    uploader: str | None
    duration: float | None
    transcript: str
    transcript_source: str
    metadata: dict[str, Any] = field(default_factory=dict)


def _log_if(log: Callable[[str], None] | None, message: str) -> None:
    if log:
        log(message)


def is_url(value: str) -> bool:
    parsed = urlparse(value.strip())
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def _read_text_file(path: Path) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return path.read_text(encoding=encoding)
        except UnicodeDecodeError:
            continue
    return path.read_text(encoding="utf-8", errors="replace")


def _cookie_args(settings: Settings) -> list[str]:
    if settings.cookies_from_browser:
        return ["--cookies-from-browser", settings.cookies_from_browser]
    if settings.cookies_file:
        cookie_path = Path(settings.cookies_file).expanduser()
        if not cookie_path.exists():
            raise MediaError(f"Cookie file does not exist: {cookie_path}")
        return ["--cookies", str(cookie_path)]
    return []


def _run_ytdlp(
    args: list[str],
    *,
    check: bool = True,
) -> subprocess.CompletedProcess[str]:
    command = [sys.executable, "-m", "yt_dlp", *args]
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError as exc:
        raise MediaError("Python module yt_dlp is not available; run `uv sync`.") from exc
    if check and result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()[-1500:]
        raise MediaError(f"yt-dlp failed: {detail}")
    return result


def _parse_info_stdout(stdout: str) -> dict[str, Any]:
    text = stdout.strip()
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    for line in reversed(text.splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                parsed = json.loads(line)
                if isinstance(parsed, dict):
                    return parsed
            except json.JSONDecodeError:
                continue
    raise MediaError("yt-dlp returned metadata that was not valid JSON")


def _extract_info(url: str, settings: Settings) -> dict[str, Any]:
    command = [
        "-J",
        "--skip-download",
        "--no-playlist",
        "--no-warnings",
        *_cookie_args(settings),
        "--",
        url,
    ]
    result = _run_ytdlp(command)
    info = _parse_info_stdout(result.stdout)
    entries = info.get("entries")
    if isinstance(entries, list):
        for entry in entries:
            if isinstance(entry, dict):
                return entry
    return info


def subtitle_langs(settings: Settings) -> str:
    if settings.sub_langs:
        return settings.sub_langs
    language = settings.language.strip()
    if not language or language.lower() == "auto":
        return DEFAULT_SUB_LANGS
    return f"{language}.*,{language}"


def _language_score(language: str) -> int:
    key = language.lower().replace("_", "-")
    for index, preferred in enumerate(LANGUAGE_ORDER):
        if key == preferred or key.startswith(f"{preferred}-"):
            return index
    return 999


def _subtitle_language(path: Path) -> str:
    parts = path.stem.split(".", 1)
    return parts[1] if len(parts) > 1 else "unknown"


def _subtitle_candidates(workdir: Path) -> list[Path]:
    files = [
        path
        for path in workdir.glob("subtitle*")
        if path.suffix.lower() in {".vtt", ".srt"}
    ]
    return sorted(files, key=lambda path: (_language_score(_subtitle_language(path)), path.name))


def _try_subtitles(
    url: str,
    workdir: Path,
    settings: Settings,
    log: Callable[[str], None] | None,
) -> tuple[str, str] | None:
    langs = subtitle_langs(settings)
    for mode, flag in (("manual", "--write-subs"), ("auto", "--write-auto-subs")):
        command = [
            "--skip-download",
            "--no-playlist",
            "--no-progress",
            "--no-warnings",
            flag,
            "--sub-langs",
            langs,
            "--sub-format",
            "vtt/srt/best",
            "-o",
            str(workdir / "subtitle.%(ext)s"),
            *_cookie_args(settings),
            "--",
            url,
        ]
        result = _run_ytdlp(command, check=False)
        for path in _subtitle_candidates(workdir):
            transcript = parse_subtitle_file(path)
            if transcript.strip():
                language = _subtitle_language(path)
                _log_if(log, f"using {mode} subtitles ({language})")
                return transcript, f"subtitle:{mode}:{language}"
        if mode == "manual" and result.returncode != 0:
            _log_if(log, "manual subtitle lookup failed; trying automatic captions")
    return None


def _require_ffmpeg() -> None:
    if not shutil.which("ffmpeg"):
        raise MediaError("ffmpeg is required for audio extraction; install it and retry")


def _to_mp3(input_path: Path, output_path: Path) -> Path:
    _require_ffmpeg()
    command = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(input_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "32k",
        str(output_path),
    ]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise MediaError(f"ffmpeg audio extraction failed: {result.stderr.strip()[-1000:]}")
    if not output_path.exists() or output_path.stat().st_size == 0:
        raise MediaError("ffmpeg did not produce an audio file")
    return output_path


def _download_audio(
    url: str,
    workdir: Path,
    settings: Settings,
    log: Callable[[str], None] | None,
) -> Path:
    template = workdir / "source-audio.%(ext)s"
    command = [
        "--no-playlist",
        "--no-progress",
        "--no-warnings",
        "-f",
        "bestaudio/best",
        "-o",
        str(template),
        *_cookie_args(settings),
        "--",
        url,
    ]
    _log_if(log, "no usable subtitles found; downloading audio only")
    _run_ytdlp(command)
    candidates = [
        path
        for path in workdir.glob("source-audio.*")
        if path.is_file()
        and not path.name.endswith((".part", ".ytdl", ".temp"))
        and path.suffix.lower() not in {".json", ".vtt", ".srt"}
    ]
    if not candidates:
        raise MediaError("yt-dlp finished without an audio file")
    downloaded = max(candidates, key=lambda path: path.stat().st_size)
    return _to_mp3(downloaded, workdir / "audio.mp3")


def _probe_duration(path: Path) -> float | None:
    if not shutil.which("ffprobe"):
        return None
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nw=1:nk=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        return None
    try:
        return float(result.stdout.strip())
    except ValueError:
        return None


def _check_duration(duration: float | None, settings: Settings) -> None:
    if (
        duration is not None
        and settings.max_duration_minutes > 0
        and duration > settings.max_duration_minutes * 60
    ):
        raise MediaError(
            f"source duration {duration:.1f}s exceeds --max-duration-minutes "
            f"{settings.max_duration_minutes:g}"
        )


def _resolve_url(
    url: str,
    workdir: Path,
    settings: Settings,
    log: Callable[[str], None] | None,
) -> SourceDocument:
    _log_if(log, "resolving metadata with yt-dlp")
    info = _extract_info(url, settings)
    duration_value = info.get("duration")
    duration = float(duration_value) if isinstance(duration_value, (int, float)) else None
    _check_duration(duration, settings)
    title = str(info.get("title") or info.get("id") or url).strip()
    source_id = str(info.get("id") or hashlib.sha1(url.encode("utf-8")).hexdigest()[:8])
    webpage_url = str(info.get("webpage_url") or url)
    uploader = info.get("uploader") or info.get("channel")

    subtitles = _try_subtitles(url, workdir, settings, log)
    if subtitles:
        transcript, transcript_source = subtitles
    else:
        if settings.stt_backend == "none":
            raise MediaError(
                "no usable subtitles were found and speech-to-text is disabled"
            )
        audio_path = _download_audio(url, workdir, settings, log)
        transcript, transcript_source = transcribe_audio(audio_path, workdir, settings, log)

    return SourceDocument(
        input_value=url,
        source_type="url",
        source_id=source_id,
        title=title,
        webpage_url=webpage_url,
        uploader=str(uploader) if uploader else None,
        duration=duration,
        transcript=transcript.strip(),
        transcript_source=transcript_source,
        metadata={
            "extractor": info.get("extractor_key") or info.get("extractor"),
            "description": info.get("description"),
        },
    )


def _resolve_transcript_file(path: Path) -> SourceDocument:
    suffix = path.suffix.lower()
    raw = _read_text_file(path)
    if suffix in {".srt", ".vtt"}:
        transcript = parse_subtitle_file(path)
        source = f"file:{suffix}"
    else:
        transcript = raw.strip()
        source = f"file:{suffix or '.txt'}"
    if not transcript.strip():
        raise MediaError(f"transcript file is empty: {path}")
    digest = hashlib.sha1(str(path.resolve()).encode("utf-8")).hexdigest()[:8]
    return SourceDocument(
        input_value=str(path),
        source_type="transcript_file",
        source_id=f"{path.stem}-{digest}",
        title=path.stem,
        webpage_url=None,
        uploader=None,
        duration=None,
        transcript=transcript.strip(),
        transcript_source=source,
    )


def _resolve_media_file(
    path: Path,
    workdir: Path,
    settings: Settings,
    log: Callable[[str], None] | None,
) -> SourceDocument:
    if settings.stt_backend == "none":
        raise MediaError("speech-to-text is disabled; pass a transcript file instead")
    duration = _probe_duration(path)
    _check_duration(duration, settings)
    audio_path = _to_mp3(path, workdir / "audio.mp3")
    transcript, transcript_source = transcribe_audio(audio_path, workdir, settings, log)
    digest = hashlib.sha1(str(path.resolve()).encode("utf-8")).hexdigest()[:8]
    return SourceDocument(
        input_value=str(path),
        source_type="media_file",
        source_id=f"{path.stem}-{digest}",
        title=path.stem,
        webpage_url=None,
        uploader=None,
        duration=duration,
        transcript=transcript.strip(),
        transcript_source=transcript_source,
    )


def resolve_source(
    input_value: str,
    workdir: Path,
    settings: Settings,
    log: Callable[[str], None] | None = None,
) -> SourceDocument:
    value = input_value.strip()
    if not value:
        raise MediaError("input must be a URL or a local file path")
    if is_url(value):
        return _resolve_url(value, workdir, settings, log)

    path = Path(value).expanduser()
    if not path.exists():
        raise MediaError(f"local input does not exist: {path}")
    if not path.is_file():
        raise MediaError(f"local input is not a file: {path}")

    if path.suffix.lower() in TRANSCRIPT_SUFFIXES:
        return _resolve_transcript_file(path)
    return _resolve_media_file(path, workdir, settings, log)
