from __future__ import annotations

import tempfile
import time
from pathlib import Path
from typing import Any, Callable

from video_notes.config import Settings
from video_notes.errors import VideoNotesError
from video_notes.media import resolve_source
from video_notes.report import write_reports
from video_notes.summarize import summarize_document


def run_pipeline(
    input_value: str,
    *,
    settings: Settings,
    output_dir: Path,
    formats: str,
    log: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    if not settings.model:
        raise VideoNotesError(
            "No chat model configured. Pass --model or export VIDEO_NOTES_MODEL; "
            "run `video-notes models` to inspect available model IDs."
        )
    started = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="video-notes-") as temp_dir:
        document = resolve_source(input_value, Path(temp_dir), settings, log)
        summary = summarize_document(document, settings, settings.model, log or (lambda _: None))
        files = write_reports(
            document,
            summary.body,
            model=settings.model,
            output_dir=output_dir,
            formats=formats,
            note_language=settings.note_language,
            log=log,
        )
    elapsed = round(time.perf_counter() - started, 3)
    return {
        "ok": True,
        "input": input_value,
        "title": document.title,
        "source_type": document.source_type,
        "source_id": document.source_id,
        "webpage_url": document.webpage_url,
        "uploader": document.uploader,
        "duration_seconds": document.duration,
        "transcript_source": document.transcript_source,
        "transcript_chars": len(document.transcript),
        "model": settings.model,
        "base_url": settings.base_url,
        "files": files,
        "usage": summary.usage,
        "elapsed_seconds": elapsed,
    }

