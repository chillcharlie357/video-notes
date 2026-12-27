from __future__ import annotations

import html
import re
from pathlib import Path

TAG_RE = re.compile(r"<[^>]+>")


def parse_timestamp(value: str) -> float | None:
    token = value.strip().split()[0].replace(",", ".")
    parts = token.split(":")
    if len(parts) == 3:
        hours, minutes, seconds = parts
    elif len(parts) == 2:
        hours, minutes, seconds = "0", parts[0], parts[1]
    else:
        return None
    try:
        return int(hours) * 3600 + int(minutes) * 60 + float(seconds)
    except ValueError:
        return None


def format_timestamp(seconds: float) -> str:
    total = max(0, int(seconds))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def _clean_caption_line(line: str) -> str:
    cleaned = html.unescape(TAG_RE.sub("", line)).replace("\xa0", " ")
    return " ".join(cleaned.split())


def parse_subtitle_text(text: str) -> str:
    normalized = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    segments: list[tuple[float | None, str]] = []
    current_start: float | None = None
    current_lines: list[str] = []
    has_timing = False

    def flush() -> None:
        nonlocal current_start, current_lines, has_timing
        if has_timing and current_start is not None and current_lines:
            caption = " ".join(current_lines).strip()
            if caption and (not segments or segments[-1][1] != caption):
                segments.append((current_start, caption))
        current_start = None
        current_lines = []
        has_timing = False

    for raw_line in normalized.split("\n"):
        stripped = raw_line.strip()
        if "-->" in stripped:
            flush()
            left = stripped.split("-->", 1)[0].strip()
            current_start = parse_timestamp(left)
            current_lines = []
            has_timing = current_start is not None
            continue
        if not has_timing:
            continue
        if not stripped:
            flush()
            continue
        cleaned = _clean_caption_line(stripped)
        if cleaned:
            current_lines.append(cleaned)
    flush()

    if not segments:
        return ""
    lines = [
        f"[{format_timestamp(start)}] {caption}"
        for start, caption in segments
    ]
    return "\n".join(lines)


def parse_subtitle_file(path: Path) -> str:
    text = path.read_text(encoding="utf-8-sig", errors="replace")
    return parse_subtitle_text(text)

