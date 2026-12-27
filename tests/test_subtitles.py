from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from video_notes.subtitles import (
    format_timestamp,
    parse_subtitle_file,
    parse_subtitle_text,
    parse_timestamp,
)


class TimestampTests(unittest.TestCase):
    def test_parse_timestamp_supports_hours_and_minutes(self) -> None:
        self.assertEqual(parse_timestamp("00:00:01,500"), 1.5)
        self.assertEqual(parse_timestamp("01:02:03.250"), 3723.25)
        self.assertEqual(parse_timestamp("02:03.5"), 123.5)
        self.assertIsNone(parse_timestamp("not-a-time"))
        self.assertIsNone(parse_timestamp("1"))

    def test_format_timestamp(self) -> None:
        self.assertEqual(format_timestamp(0), "00:00")
        self.assertEqual(format_timestamp(65), "01:05")
        self.assertEqual(format_timestamp(3725), "01:02:05")
        self.assertEqual(format_timestamp(-5), "00:00")


class SubtitleParsingTests(unittest.TestCase):
    SRT = (
        "\ufeff1\r\n"
        "00:00:01,500 --> 00:00:04,000\r\n"
        "<i>你好</i> 世界\r\n\r\n"
        "2\r\n"
        "00:00:04,000 --> 00:00:06,000\r\n"
        "第二句\r\n"
        "&amp; 第二行\r\n\r\n"
    )

    VTT = (
        "WEBVTT\n\n"
        "NOTE 这是注释\n\n"
        "cue-1\n"
        "00:01.000 --> 00:02.500 align:start position:0%\n"
        "<c.color>自动字幕</c>\n\n"
        "00:03.000 --> 00:04.000\n"
        "自动字幕\n\n"
        "00:05.000 --> 00:06.000\n"
        "下一句\n"
    )

    def test_srt_parsing_with_html_entities_and_multiline(self) -> None:
        transcript = parse_subtitle_text(self.SRT)
        self.assertEqual(
            transcript,
            "[00:01] 你好 世界\n[00:04] 第二句 & 第二行",
        )

    def test_vtt_parsing_skips_notes_and_deduplicates(self) -> None:
        transcript = parse_subtitle_text(self.VTT)
        self.assertEqual(transcript, "[00:01] 自动字幕\n[00:05] 下一句")

    def test_plain_text_without_cues_returns_empty(self) -> None:
        self.assertEqual(parse_subtitle_text("just some text\nno timing"), "")

    def test_parse_subtitle_file_reads_utf8_bom(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "sample.srt"
            path.write_text(self.SRT, encoding="utf-8")
            self.assertTrue(parse_subtitle_file(path).startswith("[00:01] 你好"))


if __name__ == "__main__":
    unittest.main()
