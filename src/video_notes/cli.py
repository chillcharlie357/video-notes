from __future__ import annotations

import argparse
import json
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

from video_notes import __version__
from video_notes.config import resolve_settings
from video_notes.errors import VideoNotesError
from video_notes.openai_compat import OpenAICompatibleClient
from video_notes.pipeline import run_pipeline


def _build_run_parser(subparsers: argparse._SubParsersAction[argparse.ArgumentParser]) -> None:
    parser = subparsers.add_parser(
        "run",
        help="turn a URL, local media file, or transcript file into notes",
        description="把视频/音频链接、本地媒体文件或字幕/转写文件整理成 Markdown/HTML 笔记。",
    )
    parser.add_argument("input", help="视频 URL、本地音频/视频文件，或 .txt/.md/.srt/.vtt 转写文件")
    parser.add_argument("-o", "--output-dir", default="notes", help="输出目录（默认: notes）")
    parser.add_argument(
        "--format",
        choices=["md", "html", "both"],
        default="both",
        help="输出格式（默认: both）",
    )
    parser.add_argument("--model", help="对话模型 ID；默认读取 VIDEO_NOTES_MODEL 或 OPENAI_MODEL")
    parser.add_argument("--base-url", help="OpenAI-compatible API 根地址，如 http://127.0.0.1:3425/v1")
    parser.add_argument("--api-key", help="API key；建议用 OPENAI_API_KEY 环境变量")
    parser.add_argument("--timeout", type=float, default=300.0, help="单次 HTTP 请求超时秒数")
    parser.add_argument("--language", default="auto", help="音视频语言（默认: auto）")
    parser.add_argument("--note-language", default="zh", help="笔记语言，zh/en/auto 等（默认: zh）")
    parser.add_argument("--sub-langs", help="yt-dlp 字幕语言列表，如 zh-Hans,en")
    parser.add_argument("--cookies-from-browser", help="例如 chrome、firefox；从浏览器读取 Cookie")
    parser.add_argument("--cookies-file", help="Netscape 格式 Cookie 文件路径")
    parser.add_argument(
        "--stt-backend",
        choices=["auto", "faster-whisper", "openai", "none"],
        default="auto",
        help="音频转写后端（默认: auto）",
    )
    parser.add_argument("--stt-model", help="OpenAI-compatible /audio/transcriptions 模型 ID")
    parser.add_argument("--stt-base-url", help="STT API 根地址；默认复用 --base-url")
    parser.add_argument("--stt-api-key", help="STT API key；默认复用 --api-key")
    parser.add_argument(
        "--stt-chunk-seconds",
        type=int,
        default=1200,
        help="云端 STT 分片秒数；0 表示不分片（默认: 1200）",
    )
    parser.add_argument("--whisper-model", help="faster-whisper 模型，默认 small")
    parser.add_argument("--whisper-device", help="faster-whisper device，默认 auto")
    parser.add_argument("--whisper-compute-type", help="faster-whisper compute_type，默认 default")
    parser.add_argument("--max-duration-minutes", type=float, default=0.0, help="最长时长限制，0 表示不限")
    parser.add_argument(
        "--max-transcript-chars",
        type=int,
        default=30000,
        help="超过该字符数时自动分段归纳（默认: 30000）",
    )
    parser.add_argument("--temperature", type=float, default=0.2, help="摘要温度（默认: 0.2）")
    parser.add_argument("--prompt", help="附加到默认提示词的额外要求")
    parser.add_argument("--prompt-file", help="从文件读取额外要求")
    parser.add_argument("--json", action="store_true", help="向 stdout 输出机器可读 JSON")
    parser.add_argument("-q", "--quiet", action="store_true", help="不输出进度日志")


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="video-notes",
        description="把视频/音频链接或本地文件转成 Markdown/HTML 笔记。",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    subparsers = parser.add_subparsers(dest="command", required=True)

    _build_run_parser(subparsers)

    models = subparsers.add_parser("models", help="列出网关中的模型")
    models.add_argument("--base-url", help="OpenAI-compatible API 根地址")
    models.add_argument("--api-key", help="API key；建议使用环境变量")
    models.add_argument("--timeout", type=float, default=60.0, help="HTTP 超时秒数")
    models.add_argument("--json", action="store_true", help="输出 JSON")

    doctor = subparsers.add_parser("doctor", help="检查本地依赖和模型网关配置")
    doctor.add_argument("--base-url", help="OpenAI-compatible API 根地址")
    doctor.add_argument("--api-key", help="API key；建议使用环境变量")
    doctor.add_argument("--model", help="待检查的模型 ID")
    doctor.add_argument("--timeout", type=float, default=30.0, help="HTTP 超时秒数")
    doctor.add_argument("--check-api", action="store_true", help="同时请求 GET /models 验证网关")
    doctor.add_argument("--json", action="store_true", help="输出 JSON")
    return parser


def _logger(quiet: bool):
    def log(message: str) -> None:
        if not quiet:
            print(f"[video-notes] {message}", file=sys.stderr, flush=True)

    return log


def _read_prompt_file(path_str: str) -> str:
    path = Path(path_str).expanduser()
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError as exc:
        raise VideoNotesError(f"cannot read prompt file {path}: {exc}") from exc


def _cmd_run(args: argparse.Namespace) -> int:
    if args.prompt and args.prompt_file:
        raise VideoNotesError("use either --prompt or --prompt-file, not both")
    if args.prompt_file:
        args.prompt = _read_prompt_file(args.prompt_file)
    settings = resolve_settings(args)
    result = run_pipeline(
        args.input,
        settings=settings,
        output_dir=Path(args.output_dir),
        formats=args.format,
        log=_logger(args.quiet),
    )
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"完成: {result['title']}")
        if result["files"].get("markdown"):
            print(f"Markdown: {result['files']['markdown']}")
        if result["files"].get("html"):
            print(f"HTML:     {result['files']['html']}")
        if result["files"].get("transcript"):
            print(f"转写稿:   {result['files']['transcript']}")
        print(f"模型:     {result['model']}")
        print(f"耗时:     {result['elapsed_seconds']}s")
    return 0


def _cmd_models(args: argparse.Namespace) -> int:
    settings = resolve_settings(args)
    client = OpenAICompatibleClient(
        settings.base_url,
        settings.api_key,
        timeout=settings.timeout,
        max_retries=0,
    )
    model_ids = client.list_models()
    if args.json:
        print(
            json.dumps(
                {
                    "ok": True,
                    "base_url": settings.base_url,
                    "models": model_ids,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        print(f"Gateway: {settings.base_url}")
        if not model_ids:
            print("No models returned.")
        for model_id in model_ids:
            print(model_id)
    return 0


def _version_of(package: str) -> str | None:
    try:
        from importlib.metadata import version

        return version(package)
    except Exception:
        return None


def _doctor_checks(args: argparse.Namespace) -> list[dict[str, Any]]:
    settings = resolve_settings(args)
    checks: list[dict[str, Any]] = []

    def add(name: str, ok: bool, detail: str, *, required: bool = True) -> None:
        checks.append(
            {
                "name": name,
                "ok": ok,
                "required": required,
                "detail": detail,
            }
        )

    python_version = platform.python_version()
    add("python", sys.version_info >= (3, 11), python_version)
    yt_version = _version_of("yt-dlp")
    add("yt-dlp", yt_version is not None, yt_version or "not installed")
    ffmpeg = shutil.which("ffmpeg")
    ffmpeg_detail = ffmpeg or "not found"
    if ffmpeg:
        result = subprocess.run(
            [ffmpeg, "-version"], capture_output=True, text=True, check=False
        )
        first_line = (result.stdout or result.stderr).splitlines()
        if first_line:
            ffmpeg_detail = first_line[0]
    add("ffmpeg", bool(ffmpeg), ffmpeg_detail)
    whisper_version = _version_of("faster-whisper")
    add(
        "faster-whisper",
        whisper_version is not None,
        whisper_version or "optional; install with uv sync",
        required=False,
    )
    add("OPENAI_BASE_URL/base_url", bool(settings.base_url), settings.base_url)
    add(
        "api_key",
        bool(settings.api_key),
        "set" if settings.api_key else "not set (ok for gateways without auth)",
        required=False,
    )
    add(
        "model",
        bool(settings.model),
        settings.model or "not set; pass --model or export VIDEO_NOTES_MODEL",
        required=False,
    )
    if settings.stt_model:
        add(
            "stt_model",
            True,
            f"{settings.stt_model} via {settings.stt_base_url or settings.base_url}",
        )

    if args.check_api:
        try:
            client = OpenAICompatibleClient(
                settings.base_url,
                settings.api_key,
                timeout=settings.timeout,
                max_retries=0,
            )
            model_ids = client.list_models()
            detail = f"reachable; {len(model_ids)} model(s) returned"
            gateway_ok = True
            if settings.model:
                found = settings.model in model_ids
                detail += "; configured model " + ("found" if found else "NOT found")
                if model_ids and not found:
                    gateway_ok = False
            add("gateway", gateway_ok, detail)
        except Exception as exc:
            add("gateway", False, str(exc))
    return checks


def _cmd_doctor(args: argparse.Namespace) -> int:
    checks = _doctor_checks(args)
    ok = all(check["ok"] for check in checks if check["required"])
    if args.json:
        print(json.dumps({"ok": ok, "checks": checks}, ensure_ascii=False, indent=2))
    else:
        for check in checks:
            marker = "OK" if check["ok"] else ("FAIL" if check["required"] else "WARN")
            print(f"[{marker:4}] {check['name']}: {check['detail']}")
    return 0 if ok else 1


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "run":
            return _cmd_run(args)
        if args.command == "models":
            return _cmd_models(args)
        if args.command == "doctor":
            return _cmd_doctor(args)
        parser.error(f"unknown command: {args.command}")
        return 2
    except (VideoNotesError, OSError, ValueError) as exc:
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        else:
            print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
