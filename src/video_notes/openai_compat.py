from __future__ import annotations

import json
import mimetypes
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from video_notes import __version__
from video_notes.errors import ApiError

RETRYABLE_STATUS = {408, 409, 425, 429, 500, 502, 503, 504}


@dataclass(frozen=True)
class ChatResult:
    content: str
    usage: dict[str, Any]


class OpenAICompatibleClient:
    def __init__(
        self,
        base_url: str,
        api_key: str | None = None,
        timeout: float = 300.0,
        max_retries: int = 2,
    ) -> None:
        if not base_url.strip():
            raise ValueError("base_url must not be empty")
        self.base_url = base_url.strip().rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self.max_retries = max_retries

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "Accept": "application/json",
            "User-Agent": f"video-notes/{__version__}",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        if extra:
            headers.update(extra)
        return headers

    def _request_bytes(
        self,
        method: str,
        path: str,
        *,
        data: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[bytes, str]:
        url = f"{self.base_url}/{path.lstrip('/')}"
        last_error: Exception | None = None

        for attempt in range(self.max_retries + 1):
            request = urllib.request.Request(
                url,
                data=data,
                method=method,
                headers=self._headers(headers),
            )
            try:
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    body = response.read()
                    content_type = response.headers.get("Content-Type", "")
                    return body, content_type
            except urllib.error.HTTPError as exc:
                error_body = exc.read().decode("utf-8", errors="replace")
                message = f"HTTP {exc.code} from {url}: {error_body[:1500]}"
                if exc.code in RETRYABLE_STATUS and attempt < self.max_retries:
                    last_error = ApiError(message)
                    time.sleep(min(2**attempt, 8))
                    continue
                raise ApiError(message) from exc
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                last_error = exc
                if attempt < self.max_retries:
                    time.sleep(min(2**attempt, 8))
                    continue
                raise ApiError(f"request failed for {url}: {exc}") from exc

        raise ApiError(f"request failed for {url}: {last_error}")

    def _request_json(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        data = None
        headers = None
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers = {"Content-Type": "application/json; charset=utf-8"}
        body, _ = self._request_bytes(method, path, data=data, headers=headers)
        try:
            parsed = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            preview = body[:500].decode("utf-8", errors="replace")
            raise ApiError(f"response from {path} was not JSON: {preview}") from exc
        if not isinstance(parsed, dict):
            raise ApiError(f"response from {path} was not a JSON object")
        return parsed

    def list_models(self) -> list[str]:
        payload = self._request_json("GET", "models")
        data = payload.get("data", [])
        if not isinstance(data, list):
            return []
        model_ids: list[str] = []
        for item in data:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                model_ids.append(item["id"])
            elif isinstance(item, str):
                model_ids.append(item)
        return sorted(dict.fromkeys(model_ids))

    def chat(
        self,
        model: str,
        messages: list[dict[str, str]],
        *,
        temperature: float = 0.2,
    ) -> ChatResult:
        payload = {
            "model": model,
            "messages": messages,
            "temperature": temperature,
        }
        response = self._request_json("POST", "chat/completions", payload)
        choices = response.get("choices")
        if not isinstance(choices, list) or not choices:
            raise ApiError("chat completion response has no choices")
        message = choices[0].get("message") if isinstance(choices[0], dict) else None
        if not isinstance(message, dict):
            raise ApiError("chat completion choice has no message")

        content = message.get("content")
        if isinstance(content, str):
            text = content
        elif isinstance(content, list):
            parts: list[str] = []
            for part in content:
                if isinstance(part, dict) and isinstance(part.get("text"), str):
                    parts.append(part["text"])
            text = "".join(parts)
        else:
            text = ""
        if not text.strip():
            raise ApiError("model returned empty content")

        usage = response.get("usage")
        return ChatResult(content=text.strip(), usage=usage if isinstance(usage, dict) else {})

    def transcribe(
        self,
        audio_path: Path,
        model: str,
        *,
        language: str | None = None,
    ) -> str:
        boundary = f"----video-notes-{uuid.uuid4().hex}"
        parts: list[bytes] = []

        def add_field(name: str, value: str) -> None:
            parts.append(
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode(
                    "utf-8"
                )
            )

        add_field("model", model)
        add_field("response_format", "json")
        if language:
            add_field("language", language)

        content_type = mimetypes.guess_type(audio_path.name)[0] or "application/octet-stream"
        filename = audio_path.name.replace('"', "_")
        file_bytes = audio_path.read_bytes()
        parts.append(
            (
                f"--{boundary}\r\n"
                f"Content-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n"
                f"Content-Type: {content_type}\r\n\r\n"
            ).encode("utf-8")
        )
        parts.append(file_bytes)
        parts.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
        body = b"".join(parts)

        raw, _ = self._request_bytes(
            "POST",
            "audio/transcriptions",
            data=body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        text = raw.decode("utf-8", errors="replace").strip()
        if not text:
            raise ApiError("transcription endpoint returned an empty response")
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            return text
        if isinstance(parsed, dict):
            transcript = parsed.get("text")
            if isinstance(transcript, str):
                return transcript.strip()
        raise ApiError("transcription response did not contain a text field")
