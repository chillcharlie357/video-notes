from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable


class MockGateway:
    """Tiny in-process OpenAI-compatible server for tests."""

    def __init__(self) -> None:
        self.models = ["mock-chat", "mock-stt"]
        self.requests: list[dict[str, Any]] = []
        self.fail_chat_times = 0
        self._chat_count = 0
        self._lock = threading.Lock()
        self.chat_reply: Callable[[dict[str, Any], int], str] = (
            lambda payload, index: f"## 一句话摘要\n\n这是第 {index} 次模拟摘要。"
        )
        self.transcribe_reply: Callable[[bytes], str] = (
            lambda body: "这是模拟转写文本。"
        )
        gateway = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def _record(self, body: bytes) -> None:
                with gateway._lock:
                    gateway.requests.append(
                        {
                            "method": self.command,
                            "path": self.path,
                            "headers": {k.lower(): v for k, v in self.headers.items()},
                            "body": body,
                        }
                    )

            def _send_json(self, code: int, payload: dict[str, Any]) -> None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:
                self._record(b"")
                if self.path == "/v1/models":
                    self._send_json(
                        200, {"data": [{"id": model} for model in gateway.models]}
                    )
                    return
                self._send_json(404, {"error": "not found"})

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                self._record(body)
                if self.path == "/v1/chat/completions":
                    if gateway.fail_chat_times > 0:
                        gateway.fail_chat_times -= 1
                        self._send_json(503, {"error": "temporary failure"})
                        return
                    payload = json.loads(body.decode("utf-8"))
                    with gateway._lock:
                        gateway._chat_count += 1
                        index = gateway._chat_count
                    reply = gateway.chat_reply(payload, index)
                    self._send_json(
                        200,
                        {
                            "choices": [
                                {"message": {"role": "assistant", "content": reply}}
                            ],
                            "usage": {
                                "prompt_tokens": 100,
                                "completion_tokens": 20,
                                "total_tokens": 120,
                            },
                        },
                    )
                    return
                if self.path == "/v1/audio/transcriptions":
                    self._send_json(200, {"text": gateway.transcribe_reply(body)})
                    return
                self._send_json(404, {"error": "not found"})

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        host, port = self._server.server_address[:2]
        return f"http://{host}:{port}/v1"

    @property
    def chat_requests(self) -> list[dict[str, Any]]:
        return [r for r in self.requests if r["path"] == "/v1/chat/completions"]

    def __enter__(self) -> "MockGateway":
        self._thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)
