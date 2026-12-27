from __future__ import annotations

import os
import unittest
from argparse import Namespace
from unittest.mock import patch

from video_notes.config import normalize_base_url, resolve_settings


class ConfigTests(unittest.TestCase):
    def test_defaults_when_env_is_empty(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            settings = resolve_settings(Namespace())
        self.assertEqual(settings.base_url, "https://api.openai.com/v1")
        self.assertIsNone(settings.api_key)
        self.assertIsNone(settings.model)
        self.assertIsNone(settings.stt_model)
        self.assertEqual(settings.stt_chunk_seconds, 1200)
        self.assertEqual(settings.note_language, "zh")
        self.assertEqual(settings.max_transcript_chars, 30000)

    def test_openai_compatible_env_and_magpie_defaults(self) -> None:
        env = {
            "OPENAI_BASE_URL": "http://127.0.0.1:3425/v1/",
            "OPENAI_API_KEY": "magpie",
            "OPENAI_MODEL": "chat-model",
            "OPENAI_STT_MODEL": "stt-model",
        }
        with patch.dict(os.environ, env, clear=True):
            settings = resolve_settings(Namespace())
        self.assertEqual(settings.base_url, "http://127.0.0.1:3425/v1")
        self.assertEqual(settings.api_key, "magpie")
        self.assertEqual(settings.model, "chat-model")
        self.assertEqual(settings.stt_model, "stt-model")
        self.assertEqual(settings.stt_base_url, "http://127.0.0.1:3425/v1")
        self.assertEqual(settings.stt_api_key, "magpie")

    def test_video_notes_env_overrides_openai_env(self) -> None:
        env = {
            "OPENAI_BASE_URL": "http://old/v1",
            "OPENAI_API_KEY": "old-key",
            "OPENAI_MODEL": "old-model",
            "VIDEO_NOTES_BASE_URL": "http://new/v1",
            "VIDEO_NOTES_API_KEY": "new-key",
            "VIDEO_NOTES_MODEL": "new-model",
            "VIDEO_NOTES_STT_BASE_URL": "http://stt/v1",
            "VIDEO_NOTES_STT_API_KEY": "stt-key",
            "VIDEO_NOTES_STT_MODEL": "stt-model",
        }
        with patch.dict(os.environ, env, clear=True):
            settings = resolve_settings(Namespace())
        self.assertEqual(settings.base_url, "http://new/v1")
        self.assertEqual(settings.api_key, "new-key")
        self.assertEqual(settings.model, "new-model")
        self.assertEqual(settings.stt_base_url, "http://stt/v1")
        self.assertEqual(settings.stt_api_key, "stt-key")
        self.assertEqual(settings.stt_model, "stt-model")

    def test_cli_args_override_environment(self) -> None:
        env = {
            "OPENAI_BASE_URL": "http://env/v1",
            "OPENAI_API_KEY": "env-key",
            "OPENAI_MODEL": "env-model",
        }
        args = Namespace(
            base_url="http://arg/v1/",
            api_key="arg-key",
            model="arg-model",
            temperature=0.0,
            max_transcript_chars=0,
            stt_chunk_seconds=0,
        )
        with patch.dict(os.environ, env, clear=True):
            settings = resolve_settings(args)
        self.assertEqual(settings.base_url, "http://arg/v1")
        self.assertEqual(settings.api_key, "arg-key")
        self.assertEqual(settings.model, "arg-model")
        self.assertEqual(settings.temperature, 0.0)
        self.assertEqual(settings.max_transcript_chars, 30000)
        self.assertEqual(settings.stt_chunk_seconds, 0)

    def test_missing_attributes_on_args_object_use_defaults(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            settings = resolve_settings(object())
        self.assertEqual(settings.stt_backend, "auto")
        self.assertEqual(settings.whisper_model, "small")

    def test_normalize_base_url(self) -> None:
        self.assertEqual(normalize_base_url(" http://x/v1/// "), "http://x/v1")


if __name__ == "__main__":
    unittest.main()
