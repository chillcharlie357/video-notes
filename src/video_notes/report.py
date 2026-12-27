from __future__ import annotations

import html
import re
import unicodedata
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable

import markdown as markdown_lib

from video_notes.config import Settings
from video_notes.media import SourceDocument
from video_notes.subtitles import format_timestamp

ALLOWED_TAGS = {
    "a",
    "abbr",
    "blockquote",
    "br",
    "code",
    "dd",
    "del",
    "div",
    "dl",
    "dt",
    "em",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "img",
    "li",
    "ol",
    "p",
    "pre",
    "span",
    "strong",
    "sub",
    "sup",
    "table",
    "tbody",
    "td",
    "th",
    "thead",
    "tr",
    "ul",
}
VOID_TAGS = {"br", "hr", "img"}
DROPPED_CONTENT_TAGS = {"script", "style", "iframe", "object", "embed", "template", "noscript"}
ALLOWED_ATTRS = {
    "a": {"href", "title"},
    "img": {"src", "alt", "title"},
    "td": {"align"},
    "th": {"align"},
    "code": {"class"},
    "ol": {"start"},
    "abbr": {"title"},
}
SAFE_URL_SCHEMES = {"http", "https", "mailto"}
URL_SCHEME_RE = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.\-]*):")

HTML_TEMPLATE = """<!doctype html>
<html lang="{lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{title}</title>
  <style>
    :root {{
      color-scheme: light dark;
      --bg: #f8f6f1;
      --panel: #ffffff;
      --fg: #1f2328;
      --muted: #667085;
      --border: #e4dfd5;
      --accent: #9a3f2c;
      --code-bg: #f0ece3;
      --quote-bg: #f3ede3;
    }}
    @media (prefers-color-scheme: dark) {{
      :root {{
        --bg: #121417;
        --panel: #191c20;
        --fg: #e8e6df;
        --muted: #a6adb8;
        --border: #303640;
        --accent: #e38a6f;
        --code-bg: #242a31;
        --quote-bg: #20252b;
      }}
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      background: var(--bg);
      color: var(--fg);
      font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI",
        "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif;
      font-size: 16px;
      line-height: 1.78;
    }}
    main {{
      max-width: 900px;
      margin: 40px auto;
      padding: 48px 56px 72px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 18px;
      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.06);
    }}
    h1 {{ font-size: 2rem; line-height: 1.3; margin: 0 0 1rem; }}
    h2 {{
      font-size: 1.35rem;
      margin-top: 2.2rem;
      padding-bottom: 0.35rem;
      border-bottom: 2px solid var(--border);
    }}
    h3 {{ font-size: 1.12rem; margin-top: 1.7rem; }}
    p {{ margin: 0.8rem 0; }}
    a {{ color: var(--accent); text-underline-offset: 3px; }}
    blockquote {{
      margin: 1.25rem 0;
      padding: 0.8rem 1.1rem;
      color: var(--muted);
      background: var(--quote-bg);
      border-left: 4px solid var(--accent);
      border-radius: 0 8px 8px 0;
    }}
    blockquote p {{ margin: 0.25rem 0; }}
    code {{
      font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
      font-size: 0.9em;
      padding: 0.15em 0.35em;
      background: var(--code-bg);
      border-radius: 5px;
    }}
    pre {{
      overflow-x: auto;
      padding: 1rem 1.2rem;
      background: var(--code-bg);
      border-radius: 10px;
      line-height: 1.55;
    }}
    pre code {{ padding: 0; background: transparent; }}
    table {{
      width: 100%;
      margin: 1.2rem 0;
      border-collapse: collapse;
      font-size: 0.95rem;
    }}
    th, td {{ padding: 0.55rem 0.75rem; border: 1px solid var(--border); text-align: left; }}
    th {{ background: var(--quote-bg); }}
    hr {{ border: 0; border-top: 1px solid var(--border); margin: 2rem 0; }}
    ul, ol {{ padding-left: 1.5rem; }}
    li {{ margin: 0.35rem 0; }}
    @media (max-width: 720px) {{
      main {{ margin: 0; padding: 28px 20px 48px; border: 0; border-radius: 0; }}
    }}
    @media print {{
      body {{ background: #fff; color: #000; }}
      main {{ max-width: none; margin: 0; padding: 0; border: 0; box-shadow: none; }}
      a {{ color: inherit; }}
    }}
  </style>
</head>
<body>
  <main>
{body}
  </main>
</body>
</html>
"""


def safe_filename_part(value: str, max_len: int = 56) -> str:
    normalized = unicodedata.normalize("NFKC", value)
    normalized = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "-", normalized)
    normalized = re.sub(r"\s+", "-", normalized)
    normalized = re.sub(r"-+", "-", normalized).strip("-._ ")
    if not normalized:
        return ""
    return normalized[:max_len].rstrip("-._ ")


def build_file_stem(document: SourceDocument) -> str:
    id_part = safe_filename_part(document.source_id, 32) or "source"
    title_part = safe_filename_part(document.title, 56) or "note"
    if title_part.lower() == id_part.lower():
        return id_part[:96]
    return f"{id_part}-{title_part}"[:96].rstrip("-._ ")


def _strip_model_wrapping(text: str) -> str:
    body = text.strip()
    if body.startswith("```") and body.endswith("```"):
        lines = body.splitlines()
        if len(lines) >= 2 and lines[-1].strip() == "```":
            body = "\n".join(lines[1:-1]).strip()
    lines = body.splitlines()
    for index, line in enumerate(lines):
        if not line.strip():
            continue
        if line.lstrip().startswith("# "):
            lines = lines[index + 1 :]
        break
    return "\n".join(lines).strip()


def _markdown_link(url: str) -> str:
    return url.strip().replace(" ", "%20").replace(")", "%29")


def build_markdown(
    document: SourceDocument,
    summary_body: str,
    *,
    model: str,
    created_at: str | None = None,
) -> str:
    title = " ".join(document.title.splitlines()).strip() or "视频笔记"
    created_at = created_at or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    meta_parts: list[str] = []
    if document.webpage_url:
        meta_parts.append(f"**来源**：[原始链接]({_markdown_link(document.webpage_url)})")
    else:
        meta_parts.append(f"**来源**：`{Path(document.input_value).name}`")
    if document.uploader:
        meta_parts.append(f"**作者**：{document.uploader}")
    if document.duration is not None:
        meta_parts.append(f"**时长**：{format_timestamp(document.duration)}")
    meta_parts.append(f"**转写**：{document.transcript_source}")
    meta_parts.append(f"**模型**：`{model}`")
    meta_parts.append(f"**生成时间**：{created_at}")
    body = _strip_model_wrapping(summary_body)
    return "\n".join(
        [
            f"# {title}",
            "",
            "> " + " · ".join(meta_parts),
            "",
            body,
            "",
        ]
    )


def sanitize_markdown_for_html(text: str) -> str:
    """Drop NUL bytes before handing model output to the Markdown renderer."""
    return text.replace("\x00", "")


def _is_safe_url(value: str) -> bool:
    decoded = html.unescape(value)
    compact = re.sub(r"[\x00-\x20\x7f]+", "", decoded)
    if not compact or compact.startswith(("#", "/")):
        return True
    match = URL_SCHEME_RE.match(compact)
    if match is None:
        return True
    return match.group(1).lower() in SAFE_URL_SCHEMES


class _HTMLSanitizer(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag in DROPPED_CONTENT_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth or tag not in ALLOWED_TAGS:
            return
        self.parts.append(self._start(tag, attrs, self_closing=tag in VOID_TAGS))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if self._skip_depth or tag not in ALLOWED_TAGS:
            return
        self.parts.append(self._start(tag, attrs, self_closing=True))

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag in DROPPED_CONTENT_TAGS:
            if self._skip_depth:
                self._skip_depth -= 1
            return
        if self._skip_depth or tag not in ALLOWED_TAGS or tag in VOID_TAGS:
            return
        self.parts.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        self.parts.append(html.escape(data, quote=False))

    def handle_comment(self, data: str) -> None:
        return

    def handle_decl(self, decl: str) -> None:
        return

    def handle_pi(self, data: str) -> None:
        return

    def _start(
        self,
        tag: str,
        attrs: list[tuple[str, str | None]],
        *,
        self_closing: bool,
    ) -> str:
        allowed = ALLOWED_ATTRS.get(tag, set())
        rendered: list[str] = []
        for name, value in attrs:
            name = (name or "").lower()
            if name not in allowed:
                continue
            raw_value = "" if value is None else value
            if name in {"href", "src"}:
                if not _is_safe_url(raw_value):
                    if name == "href":
                        raw_value = "#"
                    else:
                        continue
            rendered.append(f' {name}="{html.escape(raw_value, quote=True)}"')
        closing = " /" if self_closing else ""
        return f"<{tag}{''.join(rendered)}{closing}>"


def sanitize_rendered_html(fragment: str) -> str:
    parser = _HTMLSanitizer()
    parser.feed(fragment)
    parser.close()
    return "".join(parser.parts)


def render_html(markdown_text: str, *, title: str, lang: str = "zh-CN") -> str:
    safe_markdown = sanitize_markdown_for_html(markdown_text)
    rendered = markdown_lib.markdown(
        safe_markdown,
        extensions=["extra", "sane_lists"],
        output_format="html5",
    )
    body = sanitize_rendered_html(rendered)
    return HTML_TEMPLATE.format(
        lang=html.escape(lang, quote=True),
        title=html.escape(title, quote=False),
        body=body,
    )


def _atomic_write(path: Path, content: str) -> None:
    temporary = path.with_name(f".{path.name}.tmp")
    temporary.write_text(content, encoding="utf-8")
    temporary.replace(path)


def write_reports(
    document: SourceDocument,
    summary_body: str,
    *,
    model: str,
    output_dir: Path,
    formats: str,
    note_language: str = "zh",
    log: Callable[[str], None] | None = None,
) -> dict[str, str | None]:
    output_dir = output_dir.expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    stem = build_file_stem(document)
    markdown_text = build_markdown(document, summary_body, model=model)
    files: dict[str, str | None] = {
        "markdown": None,
        "html": None,
        "transcript": None,
    }

    transcript_path = output_dir / f"{stem}.transcript.txt"
    _atomic_write(
        transcript_path,
        f"{document.title}\n"
        f"来源: {document.webpage_url or Path(document.input_value).name}\n"
        f"转写来源: {document.transcript_source}\n"
        f"{'-' * 72}\n\n"
        f"{document.transcript}\n",
    )
    files["transcript"] = str(transcript_path)

    if formats in {"md", "both"}:
        markdown_path = output_dir / f"{stem}.md"
        _atomic_write(markdown_path, markdown_text)
        files["markdown"] = str(markdown_path)
    if formats in {"html", "both"}:
        html_path = output_dir / f"{stem}.html"
        lang = "zh-CN" if note_language.strip().lower().startswith("zh") else "en"
        _atomic_write(html_path, render_html(markdown_text, title=document.title, lang=lang))
        files["html"] = str(html_path)
    if log:
        written = [value for key, value in files.items() if value]
        log(f"wrote {len(written)} file(s) to {output_dir}")
    return files
