from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tests.mock_gateway import MockGateway
from video_notes.errors import ApiError
from video_notes.openai_compat import OpenAICompatibleClient


class OpenAICompatibleClientTests(unittest.TestCase):
    def setUp(self) -> None:
        self.gateway = MockGateway()
        self.gateway.__enter__()
        self.addCleanup(self.gateway.__exit__)
        self.client = OpenAICompatibleClient(
            self.gateway.base_url, api_key="magpie", timeout=10, max_retries=0
        )

    def test_list_models_sends_auth_and_returns_sorted_ids(self) -> None:
        self.gateway.models = ["zeta", "alpha", "alpha"]
        models = self.client.list_models()
        self.assertEqual(models, ["alpha", "zeta"])
        request = self.gateway.requests[-1]
        self.assertEqual(request["method"], "GET")
        self.assertEqual(request["path"], "/v1/models")
        self.assertEqual(request["headers"]["authorization"], "Bearer magpie")

    def test_chat_completion_roundtrip(self) -> None:
        self.gateway.chat_reply = lambda payload, index: "## 摘要\n\n- 要点一"
        messages = [
            {"role": "system", "content": "system"},
            {"role": "user", "content": "user"},
        ]
        result = self.client.chat("mock-chat", messages, temperature=0.1)
        self.assertEqual(result.content, "## 摘要\n\n- 要点一")
        self.assertEqual(result.usage["total_tokens"], 120)
        payload = json.loads(self.gateway.chat_requests[-1]["body"])
        self.assertEqual(payload["model"], "mock-chat")
        self.assertEqual(payload["messages"], messages)
        self.assertEqual(payload["temperature"], 0.1)

    def test_transcribe_sends_multipart_audio(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            audio = Path(temp_dir) / "audio.mp3"
            audio.write_bytes(b"ID3-fake-mp3-bytes")
            text = self.client.transcribe(audio, "mock-stt", language="zh")
        self.assertEqual(text, "这是模拟转写文本。")
        request = self.gateway.requests[-1]
        self.assertEqual(request["path"], "/v1/audio/transcriptions")
        self.assertTrue(
            request["headers"]["content-type"].startswith("multipart/form-data; boundary=")
        )
        body = request["body"]
        self.assertIn(b'name="model"', body)
        self.assertIn(b"mock-stt", body)
        self.assertIn(b'name="language"', body)
        self.assertIn(b"zh", body)
        self.assertIn(b'filename="audio.mp3"', body)
        self.assertIn(b"ID3-fake-mp3-bytes", body)

    def test_retries_transient_failures(self) -> None:
        self.gateway.fail_chat_times = 1
        client = OpenAICompatibleClient(
            self.gateway.base_url, api_key="magpie", timeout=10, max_retries=1
        )
        with patch("video_notes.openai_compat.time.sleep") as sleep:
            result = client.chat("mock-chat", [{"role": "user", "content": "hi"}])
        self.assertIn("模拟摘要", result.content)
        self.assertEqual(len(self.gateway.chat_requests), 2)
        sleep.assert_called_once()

    def test_http_error_raises_api_error(self) -> None:
        client = OpenAICompatibleClient(
            self.gateway.base_url, api_key="magpie", timeout=10, max_retries=0
        )
        with self.assertRaises(ApiError) as ctx:
            client._request_json("POST", "unknown/path", {"x": 1})
        self.assertIn("HTTP 404", str(ctx.exception))

    def test_empty_chat_content_raises(self) -> None:
        self.gateway.chat_reply = lambda payload, index: "   "
        with self.assertRaises(ApiError):
            self.client.chat("mock-chat", [{"role": "user", "content": "hi"}])

    def test_plain_text_transcription_response_is_accepted(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            audio = Path(temp_dir) / "audio.mp3"
            audio.write_bytes(b"123")
            with patch.object(
                self.client,
                "_request_bytes",
                return_value=("纯文本转写结果".encode("utf-8"), "text/plain"),
            ):
                text = self.client.transcribe(audio, "mock-stt")
        self.assertEqual(text, "纯文本转写结果")


if __name__ == "__main__":
    unittest.main()
