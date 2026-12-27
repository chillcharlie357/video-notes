from __future__ import annotations

import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tests.mock_gateway import MockGateway
from video_notes.cli import main
from video_notes.config import Settings
from video_notes.pipeline import run_pipeline
from video_notes.summarize import _split_transcript

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def make_settings(gateway: MockGateway, **overrides: object) -> Settings:
    values: dict[str, object] = {
        "base_url": gateway.base_url,
        "api_key": "magpie",
        "model": "mock-chat",
        "timeout": 10.0,
    }
    values.update(overrides)
    return Settings(**values)  # type: ignore[arg-type]


class PipelineTests(unittest.TestCase):
    def test_transcript_end_to_end_writes_markdown_and_html(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            output_dir = Path(temp) / "notes"
            result = run_pipeline(
                str(FIXTURES / "sample-transcript.txt"),
                settings=make_settings(gateway),
                output_dir=output_dir,
                formats="both",
            )
            self.assertTrue(result["ok"])
            self.assertEqual(result["source_type"], "transcript_file")
            self.assertEqual(result["transcript_source"], "file:.txt")
            self.assertEqual(result["model"], "mock-chat")
            self.assertEqual(result["usage"]["requests"], 1)
            self.assertEqual(result["usage"]["total_tokens"], 120)
            for key in ("markdown", "html", "transcript"):
                path = Path(result["files"][key])
                self.assertTrue(path.exists(), key)
                self.assertEqual(path.parent, output_dir.resolve())
            markdown_text = Path(result["files"]["markdown"]).read_text(encoding="utf-8")
            self.assertIn("# sample-transcript", markdown_text)
            self.assertIn("这是第 1 次模拟摘要", markdown_text)
            transcript_text = Path(result["files"]["transcript"]).read_text(encoding="utf-8")
            self.assertIn("转写来源: file:.txt", transcript_text)
            self.assertIn("[00:01] 大家好", transcript_text)
            chat_payload = json.loads(gateway.chat_requests[0]["body"])
            self.assertEqual(chat_payload["model"], "mock-chat")
            self.assertEqual(chat_payload["messages"][0]["role"], "system")
            self.assertIn("字幕优先", chat_payload["messages"][1]["content"])
            self.assertIn("笔记语言：简体中文", chat_payload["messages"][1]["content"])

    def test_long_transcript_is_chunked_then_merged(self) -> None:
        text = "第一句讲的是字幕优先和音频兜底。" * 120
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            transcript = Path(temp) / "long.txt"
            transcript.write_text(text, encoding="utf-8")
            result = run_pipeline(
                str(transcript),
                settings=make_settings(gateway, max_transcript_chars=1200),
                output_dir=Path(temp) / "out",
                formats="md",
            )
            prompts = [
                json.loads(request["body"])["messages"][1]["content"]
                for request in gateway.chat_requests
            ]
        self.assertEqual(len(gateway.chat_requests), 3)
        self.assertEqual(result["usage"]["requests"], 3)
        self.assertEqual(result["usage"]["prompt_tokens"], 300)
        self.assertEqual(result["usage"]["completion_tokens"], 60)
        self.assertIn("第 1/2 段", prompts[0])
        self.assertIn("第 2/2 段", prompts[1])
        self.assertIn("部分笔记 1", prompts[2])
        self.assertIn("部分笔记 2", prompts[2])

    def test_split_transcript_chunks_cover_text_and_respect_size(self) -> None:
        self.assertEqual(_split_transcript("short", 30000), ["short"])
        text = "字" * 2500
        chunks = _split_transcript(text, 1200)
        self.assertGreaterEqual(len(chunks), 3)
        self.assertTrue(all(0 < len(chunk) <= 1200 for chunk in chunks))
        self.assertTrue(text.startswith(chunks[0]))
        self.assertTrue(chunks[-1].endswith(text[-50:]))


class CliTests(unittest.TestCase):
    def _run_cli(self, argv: list[str]) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = main(argv)
        return code, stdout.getvalue(), stderr.getvalue()

    def test_run_json_output(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            env = {"OPENAI_BASE_URL": gateway.base_url, "OPENAI_API_KEY": "magpie"}
            with patch.dict(os.environ, env, clear=True):
                code, stdout, stderr = self._run_cli(
                    [
                        "run",
                        str(FIXTURES / "sample-transcript.txt"),
                        "-o",
                        str(Path(temp) / "notes"),
                        "--model",
                        "mock-chat",
                        "--json",
                        "-q",
                    ]
                )
            self.assertEqual(code, 0, stderr)
            payload = json.loads(stdout)
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["model"], "mock-chat")
            self.assertTrue(Path(payload["files"]["markdown"]).exists())
            self.assertTrue(Path(payload["files"]["html"]).exists())
            self.assertEqual(stderr, "")

    def test_run_prompt_file_and_format_html(self) -> None:
        with MockGateway() as gateway, tempfile.TemporaryDirectory() as temp:
            prompt_file = Path(temp) / "prompt.txt"
            prompt_file.write_text("请用表格列出关键概念。", encoding="utf-8")
            env = {
                "OPENAI_BASE_URL": gateway.base_url,
                "OPENAI_API_KEY": "magpie",
                "VIDEO_NOTES_MODEL": "mock-chat",
            }
            with patch.dict(os.environ, env, clear=True):
                code, stdout, stderr = self._run_cli(
                    [
                        "run",
                        str(FIXTURES / "sample-transcript.txt"),
                        "-o",
                        str(Path(temp) / "notes"),
                        "--format",
                        "html",
                        "--prompt-file",
                        str(prompt_file),
                        "--json",
                        "-q",
                    ]
                )
            request = gateway.chat_requests[0]
            self.assertEqual(code, 0, stderr)
            payload = json.loads(stdout)
            self.assertIsNone(payload["files"]["markdown"])
            self.assertTrue(Path(payload["files"]["html"]).exists())
            prompt = json.loads(request["body"])["messages"][1]["content"]
            self.assertIn("请用表格列出关键概念。", prompt)

    def test_run_requires_model_and_reports_json_error(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            with patch.dict(os.environ, {}, clear=True):
                code, stdout, _ = self._run_cli(
                    [
                        "run",
                        str(FIXTURES / "sample-transcript.txt"),
                        "-o",
                        str(Path(temp) / "notes"),
                        "--base-url",
                        "http://127.0.0.1:1/v1",
                        "--json",
                        "-q",
                    ]
                )
        self.assertEqual(code, 1)
        payload = json.loads(stdout)
        self.assertFalse(payload["ok"])
        self.assertIn("No chat model configured", payload["error"])

    def test_prompt_and_prompt_file_conflict(self) -> None:
        code, _, stderr = self._run_cli(
            ["run", "x.txt", "--prompt", "a", "--prompt-file", "b.txt"]
        )
        self.assertEqual(code, 1)
        self.assertIn("use either --prompt or --prompt-file", stderr)

    def test_models_command_json(self) -> None:
        with MockGateway() as gateway:
            code, stdout, stderr = self._run_cli(
                [
                    "models",
                    "--base-url",
                    gateway.base_url,
                    "--api-key",
                    "magpie",
                    "--json",
                ]
            )
        self.assertEqual(code, 0, stderr)
        payload = json.loads(stdout)
        self.assertEqual(payload["models"], ["mock-chat", "mock-stt"])

    def test_doctor_check_api(self) -> None:
        with MockGateway() as gateway:
            code, stdout, stderr = self._run_cli(
                [
                    "doctor",
                    "--base-url",
                    gateway.base_url,
                    "--api-key",
                    "magpie",
                    "--model",
                    "mock-chat",
                    "--check-api",
                    "--json",
                ]
            )
            self.assertEqual(code, 0, stdout + stderr)
            payload = json.loads(stdout)
            gateway_check = payload["checks"][-1]
            self.assertEqual(gateway_check["name"], "gateway")
            self.assertTrue(gateway_check["ok"])
            self.assertIn("found", gateway_check["detail"])

            code, stdout, _ = self._run_cli(
                [
                    "doctor",
                    "--base-url",
                    gateway.base_url,
                    "--api-key",
                    "magpie",
                    "--model",
                    "missing-model",
                    "--check-api",
                    "--json",
                ]
            )
        self.assertEqual(code, 1)
        payload = json.loads(stdout)
        gateway_check = payload["checks"][-1]
        self.assertFalse(gateway_check["ok"])
        self.assertIn("NOT found", gateway_check["detail"])


if __name__ == "__main__":
    unittest.main()
