from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from video_notes.media import SourceDocument
from video_notes.report import (
    build_file_stem,
    build_markdown,
    render_html,
    safe_filename_part,
    write_reports,
)


def make_document(**overrides: object) -> SourceDocument:
    values: dict[str, object] = {
        "input_value": "https://www.bilibili.com/video/BV1xx411c7mD",
        "source_type": "url",
        "source_id": "BV1xx411c7mD",
        "title": "如何把长视频变成笔记",
        "webpage_url": "https://www.bilibili.com/video/BV1xx411c7mD",
        "uploader": "测试UP主",
        "duration": 754.0,
        "transcript": "[00:01] 大家好\n[00:12] 第一步是拿字幕",
        "transcript_source": "subtitle:manual:zh-Hans",
    }
    values.update(overrides)
    return SourceDocument(**values)  # type: ignore[arg-type]


class FilenameTests(unittest.TestCase):
    def test_safe_filename_part_strips_forbidden_characters(self) -> None:
        cleaned = safe_filename_part(' a/b:c*d?"e<f>g|h ')
        for char in '\\/:*?"<>|':
            self.assertNotIn(char, cleaned)
        self.assertEqual(cleaned, "a-b-c-d-e-f-g-h")

    def test_safe_filename_part_keeps_chinese_and_truncates(self) -> None:
        self.assertEqual(safe_filename_part("中文 标题"), "中文-标题")
        self.assertLessEqual(len(safe_filename_part("长" * 200)), 56)
        self.assertEqual(safe_filename_part("..."), "")

    def test_build_file_stem_combines_id_and_title(self) -> None:
        document = make_document()
        self.assertEqual(build_file_stem(document), "BV1xx411c7mD-如何把长视频变成笔记")
        same = make_document(source_id="same", title="same")
        self.assertEqual(build_file_stem(same), "same")


class MarkdownTests(unittest.TestCase):
    def test_build_markdown_contains_metadata_and_strips_model_h1(self) -> None:
        document = make_document()
        body = "# 模型自己加的标题\n\n## 一句话摘要\n\n- 要点"
        markdown_text = build_markdown(
            document, body, model="mock-chat", created_at="2026-12-27 00:00 UTC"
        )
        self.assertTrue(markdown_text.startswith("# 如何把长视频变成笔记\n"))
        self.assertIn("**来源**：[原始链接](https://www.bilibili.com/video/BV1xx411c7mD)", markdown_text)
        self.assertIn("**作者**：测试UP主", markdown_text)
        self.assertIn("**时长**：12:34", markdown_text)
        self.assertIn("**转写**：subtitle:manual:zh-Hans", markdown_text)
        self.assertIn("**模型**：`mock-chat`", markdown_text)
        self.assertNotIn("# 模型自己加的标题", markdown_text)
        self.assertIn("## 一句话摘要", markdown_text)

    def test_build_markdown_strips_outer_code_fence(self) -> None:
        markdown_text = build_markdown(
            make_document(), "```markdown\n## 摘要\n\n正文\n```", model="m"
        )
        self.assertIn("## 摘要", markdown_text)
        self.assertNotIn("```", markdown_text)


class HtmlSanitizationTests(unittest.TestCase):
    def _body(self, markdown_text: str) -> str:
        page = render_html(markdown_text, title="测试", lang="zh-CN")
        return page.split("<main>", 1)[1].split("</main>", 1)[0]

    def test_dangerous_markup_is_removed(self) -> None:
        body = self._body(
            "<script>alert('x')</script>\n"
            "<img src=x onerror=\"alert(1)\">\n"
            "<a href=\"javascript:alert(3)\" onclick=\"evil()\">raw</a>\n"
            "[a](javascript:alert(1))\n"
            "[b](JaVaScRiPt:alert(2))\n"
            "[c](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)\n"
        )
        lowered = body.lower()
        self.assertNotIn("<script", lowered)
        self.assertNotIn("onerror", lowered)
        self.assertNotIn("onclick", lowered)
        self.assertNotIn("javascript:", lowered)
        self.assertNotIn("data:text/html", lowered)
        self.assertIn('<a href="#">a</a>', body)
        self.assertIn('<a href="#">b</a>', body)
        self.assertIn('<a href="#">c</a>', body)

    def test_safe_links_and_code_blocks_survive(self) -> None:
        body = self._body(
            "[链接](https://example.com/a?b=1&c=2)\n\n"
            "```html\n<script>alert('code')</script>\n```\n"
        )
        self.assertIn('<a href="https://example.com/a?b=1&amp;c=2">链接</a>', body)
        self.assertIn("&lt;script&gt;alert('code')&lt;/script&gt;", body)
        self.assertNotIn("<script", body.lower())

    def test_title_and_lang_are_escaped(self) -> None:
        page = render_html("# 标题", title='<T & "x">', lang="en")
        self.assertIn('<html lang="en">', page)
        self.assertIn('<title>&lt;T &amp; "x"&gt;</title>', page)
        self.assertNotIn("<T &", page)


class WriteReportsTests(unittest.TestCase):
    def test_write_reports_creates_markdown_html_and_transcript(self) -> None:
        document = make_document()
        with tempfile.TemporaryDirectory() as temp_dir:
            output_dir = Path(temp_dir) / "notes"
            files = write_reports(
                document,
                "## 一句话摘要\n\n- 要点一",
                model="mock-chat",
                output_dir=output_dir,
                formats="both",
                note_language="en",
            )
            md_path = Path(files["markdown"] or "")
            html_path = Path(files["html"] or "")
            transcript_path = Path(files["transcript"] or "")
            self.assertTrue(md_path.exists())
            self.assertTrue(html_path.exists())
            self.assertTrue(transcript_path.exists())
            self.assertEqual(md_path.stem, "BV1xx411c7mD-如何把长视频变成笔记")
            self.assertIn("## 一句话摘要", md_path.read_text(encoding="utf-8"))
            html_text = html_path.read_text(encoding="utf-8")
            self.assertIn("<!doctype html>", html_text)
            self.assertIn('<html lang="en">', html_text)
            self.assertIn("一句话摘要", html_text)
            transcript_text = transcript_path.read_text(encoding="utf-8")
            self.assertIn("转写来源: subtitle:manual:zh-Hans", transcript_text)
            self.assertIn("[00:01] 大家好", transcript_text)

    def test_markdown_only_format_skips_html(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            files = write_reports(
                make_document(),
                "## 摘要",
                model="m",
                output_dir=Path(temp_dir),
                formats="md",
            )
            self.assertIsNotNone(files["markdown"])
            self.assertIsNone(files["html"])
            self.assertEqual(len(list(Path(temp_dir).glob("*.html"))), 0)

    def test_rewrite_replaces_file_atomically(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output_dir = Path(temp_dir)
            write_reports(
                make_document(), "## 第一版", model="m", output_dir=output_dir, formats="md"
            )
            files = write_reports(
                make_document(), "## 第二版", model="m", output_dir=output_dir, formats="md"
            )
            content = Path(files["markdown"] or "").read_text(encoding="utf-8")
            self.assertIn("## 第二版", content)
            self.assertNotIn("## 第一版", content)
            self.assertEqual(list(output_dir.glob("*.tmp")), [])
            self.assertEqual(list(output_dir.glob(".*.tmp")), [])


if __name__ == "__main__":
    unittest.main()
