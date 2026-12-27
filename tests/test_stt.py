from __future__ import annotations

import shutil
import tempfile
import unittest
import wave
from pathlib import Path

from tests.mock_gateway import MockGateway
from video_notes.config import Settings
from video_notes.errors import MediaError
from video_notes.stt import (
    _decode_audio_with_ffmpeg,
    transcribe_audio,
    whisper_language,
)


def _write_wav(path: Path, seconds: float = 0.2) -> None:
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16000)
        handle.writeframes(b"\x00\x00" * int(16000 * seconds))


class SttHelperTests(unittest.TestCase):
    def test_whisper_language_normalizes_values(self) -> None:
        self.assertIsNone(whisper_language("auto"))
        self.assertIsNone(whisper_language(""))
        self.assertEqual(whisper_language("zh-CN"), "zh")
        self.assertEqual(whisper_language("en_US"), "en")

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is required")
    def test_ffmpeg_decode_produces_float32_mono_samples(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            wav_path = Path(temp) / "tone.wav"
            _write_wav(wav_path, seconds=0.2)
            samples = _decode_audio_with_ffmpeg(wav_path)
        self.assertEqual(samples.dtype.name, "float32")
        self.assertEqual(samples.ndim, 1)
        self.assertAlmostEqual(samples.shape[0] / 16000, 0.2, delta=0.05)

    def test_openai_backend_requires_model(self) -> None:
        settings = Settings(
            base_url="http://127.0.0.1:1/v1",
            api_key=None,
            model="chat",
            stt_backend="openai",
            stt_model=None,
        )
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaises(MediaError) as ctx:
                transcribe_audio(
                    Path(temp) / "audio.mp3", Path(temp), settings, lambda _: None
                )
        self.assertIn("No STT model configured", str(ctx.exception))

    def test_unknown_and_none_backends_raise(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            for backend, message in (
                ("none", "speech-to-text is disabled"),
                ("mystery", "unknown STT backend"),
            ):
                settings = Settings(
                    base_url="http://127.0.0.1:1/v1",
                    api_key=None,
                    model="chat",
                    stt_backend=backend,
                )
                with self.assertRaises(MediaError) as ctx:
                    transcribe_audio(
                        Path(temp) / "audio.mp3", Path(temp), settings, lambda _: None
                    )
                self.assertIn(message, str(ctx.exception))

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is required")
    def test_openai_backend_reports_empty_transcript(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            gateway.transcribe_reply = lambda body: "   "
            wav_path = Path(temp) / "clip.wav"
            _write_wav(wav_path)
            settings = Settings(
                base_url=gateway.base_url,
                api_key="magpie",
                model="mock-chat",
                stt_model="mock-stt",
                stt_chunk_seconds=0,
                timeout=10.0,
            )
            with self.assertRaises(MediaError) as ctx:
                transcribe_audio(wav_path, Path(temp), settings, lambda _: None)
        self.assertIn("empty transcript", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
