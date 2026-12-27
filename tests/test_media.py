from __future__ import annotations

import io
import json
import shutil
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from tests.mock_gateway import MockGateway
from video_notes.config import Settings
from video_notes.errors import MediaError
from video_notes.media import resolve_source

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def wav_bytes(seconds: float = 0.3, rate: int = 16000) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * int(rate * seconds))
    return buffer.getvalue()


def make_settings(gateway: MockGateway, **overrides: object) -> Settings:
    values: dict[str, object] = {
        "base_url": gateway.base_url,
        "api_key": "magpie",
        "model": "mock-chat",
        "timeout": 10.0,
        "stt_model": "mock-stt",
        "stt_chunk_seconds": 0,
        "stt_backend": "auto",
    }
    values.update(overrides)
    return Settings(**values)  # type: ignore[arg-type]


def _completed(args: list[str], stdout: str = "") -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(args, 0, stdout=stdout, stderr="")


class TranscriptFileTests(unittest.TestCase):
    def test_txt_and_md_files_are_used_as_transcripts(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            document = resolve_source(
                str(FIXTURES / "sample-transcript.txt"),
                Path(temp),
                make_settings(gateway),
            )
        self.assertEqual(document.source_type, "transcript_file")
        self.assertEqual(document.title, "sample-transcript")
        self.assertEqual(document.transcript_source, "file:.txt")
        self.assertIn("[00:01]", document.transcript)
        self.assertEqual(gateway.requests, [])

    def test_srt_file_is_parsed_into_timestamped_transcript(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            srt = Path(temp) / "talk.srt"
            srt.write_text(
                "1\n00:00:02,000 --> 00:00:04,000\n<i>第一句</i>\n\n"
                "2\n00:00:05,500 --> 00:00:07,000\n第二句\n",
                encoding="utf-8",
            )
            document = resolve_source(str(srt), Path(temp), make_settings(gateway))
        self.assertEqual(document.transcript_source, "file:.srt")
        self.assertEqual(document.transcript, "[00:02] 第一句\n[00:05] 第二句")

    def test_missing_and_empty_inputs_raise_media_error(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            settings = make_settings(gateway)
            with self.assertRaises(MediaError):
                resolve_source(str(Path(temp) / "missing.mp3"), Path(temp), settings)
            empty = Path(temp) / "empty.txt"
            empty.write_text("   \n", encoding="utf-8")
            with self.assertRaises(MediaError):
                resolve_source(str(empty), Path(temp), settings)


class UrlResolutionTests(unittest.TestCase):
    def test_url_uses_manual_subtitles_without_downloading_media(self) -> None:
        info = {
            "id": "BV1test",
            "title": "字幕测试",
            "duration": 125.0,
            "webpage_url": "https://www.bilibili.com/video/BV1test",
            "uploader": "UP主",
            "extractor_key": "BiliBili",
        }
        calls: list[list[str]] = []

        def fake_run(args: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
            calls.append(list(args))
            if "-J" in args:
                return _completed(args, json.dumps(info, ensure_ascii=False))
            template = args[args.index("-o") + 1]
            if "--write-subs" in args:
                target = Path(template.replace("%(ext)s", "zh-Hans.vtt"))
                target.write_text(
                    "WEBVTT\n\n00:01.000 --> 00:02.000\n<i>你好</i>，字幕\n",
                    encoding="utf-8",
                )
            return _completed(args)

        logs: list[str] = []
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            with patch("video_notes.media._run_ytdlp", side_effect=fake_run):
                document = resolve_source(
                    "https://www.bilibili.com/video/BV1test",
                    Path(temp),
                    make_settings(gateway),
                    logs.append,
                )
        self.assertEqual(document.transcript, "[00:01] 你好，字幕")
        self.assertEqual(document.transcript_source, "subtitle:manual:zh-Hans")
        self.assertEqual(document.source_id, "BV1test")
        self.assertEqual(document.title, "字幕测试")
        self.assertEqual(document.duration, 125.0)
        self.assertEqual(document.uploader, "UP主")
        self.assertEqual(len(calls), 2)
        self.assertIn("-J", calls[0])
        self.assertIn("--skip-download", calls[0])
        self.assertIn("--no-playlist", calls[0])
        self.assertIn("--write-subs", calls[1])
        self.assertTrue(any("using manual subtitles" in line for line in logs))

    def test_url_falls_back_to_auto_captions(self) -> None:
        info = {"id": "BV1auto", "title": "自动字幕", "duration": 30.0}
        calls: list[list[str]] = []

        def fake_run(args: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
            calls.append(list(args))
            if "-J" in args:
                return _completed(args, json.dumps(info))
            template = args[args.index("-o") + 1]
            if "--write-auto-subs" in args:
                target = Path(template.replace("%(ext)s", "ai-zh.vtt"))
                target.write_text(
                    "WEBVTT\n\n00:03.000 --> 00:04.000\n自动生成的字幕\n",
                    encoding="utf-8",
                )
            return _completed(args)

        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            with patch("video_notes.media._run_ytdlp", side_effect=fake_run):
                document = resolve_source(
                    "https://example.com/v/auto",
                    Path(temp),
                    make_settings(gateway),
                )
        self.assertEqual(document.transcript_source, "subtitle:auto:ai-zh")
        self.assertEqual(document.transcript, "[00:03] 自动生成的字幕")
        self.assertEqual(len(calls), 3)

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is required")
    def test_url_without_subtitles_downloads_audio_and_transcribes(self) -> None:
        info = {
            "id": "BV1audio",
            "title": "音频回退",
            "duration": 0.3,
            "webpage_url": "https://example.com/v/audio",
            "uploader": "UP主",
        }
        calls: list[list[str]] = []

        def fake_run(args: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
            calls.append(list(args))
            if "-J" in args:
                return _completed(args, json.dumps(info, ensure_ascii=False))
            if "--write-subs" in args or "--write-auto-subs" in args:
                return _completed(args)
            template = args[args.index("-o") + 1]
            Path(template.replace("%(ext)s", "wav")).write_bytes(wav_bytes())
            return _completed(args)

        logs: list[str] = []
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            with patch("video_notes.media._run_ytdlp", side_effect=fake_run):
                document = resolve_source(
                    "https://example.com/v/audio",
                    Path(temp),
                    make_settings(gateway),
                    logs.append,
                )
        self.assertEqual(document.transcript_source, "openai:mock-stt")
        self.assertEqual(document.transcript, "这是模拟转写文本。")
        self.assertTrue(any("downloading audio only" in line for line in logs))
        download_call = [call for call in calls if "-f" in call][0]
        self.assertEqual(download_call[download_call.index("-f") + 1], "bestaudio/best")
        transcription_requests = [
            request
            for request in gateway.requests
            if request["path"] == "/v1/audio/transcriptions"
        ]
        self.assertEqual(len(transcription_requests), 1)

    def test_missing_cookie_file_raises_media_error(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            settings = make_settings(
                gateway, cookies_file=str(Path(temp) / "no-such-cookies.txt")
            )
            with patch("video_notes.media._run_ytdlp") as run:
                with self.assertRaises(MediaError) as ctx:
                    resolve_source("https://example.com/v/1", Path(temp), settings)
                run.assert_not_called()
        self.assertIn("Cookie file does not exist", str(ctx.exception))


@unittest.skipUnless(
    shutil.which("ffmpeg") and shutil.which("ffprobe"),
    "ffmpeg and ffprobe are required",
)
class LocalMediaTests(unittest.TestCase):
    def test_local_wav_is_converted_and_transcribed(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            audio = Path(temp) / "本地录音.wav"
            audio.write_bytes(wav_bytes())
            workdir = Path(temp) / "work"
            workdir.mkdir()
            logs: list[str] = []
            document = resolve_source(
                str(audio), workdir, make_settings(gateway), logs.append
            )
        self.assertEqual(document.source_type, "media_file")
        self.assertEqual(document.title, "本地录音")
        self.assertEqual(document.transcript_source, "openai:mock-stt")
        self.assertEqual(document.transcript, "这是模拟转写文本。")
        self.assertIsNotNone(document.duration)
        self.assertGreater(document.duration or 0, 0)
        self.assertTrue(
            any(request["path"] == "/v1/audio/transcriptions" for request in gateway.requests)
        )

    def test_duration_limit_is_enforced(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            audio = Path(temp) / "long.wav"
            audio.write_bytes(wav_bytes(seconds=0.5))
            workdir = Path(temp) / "work"
            workdir.mkdir()
            settings = make_settings(gateway, max_duration_minutes=0.001)
            with self.assertRaises(MediaError) as ctx:
                resolve_source(str(audio), workdir, settings)
        self.assertIn("exceeds", str(ctx.exception))

    def test_stt_none_rejects_media_files(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            audio = Path(temp) / "a.wav"
            audio.write_bytes(wav_bytes(seconds=0.1))
            settings = make_settings(gateway, stt_backend="none")
            with self.assertRaises(MediaError):
                resolve_source(str(audio), Path(temp), settings)


if __name__ == "__main__":
    unittest.main()
