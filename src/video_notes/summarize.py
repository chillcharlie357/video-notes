from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from video_notes.config import Settings
from video_notes.media import SourceDocument
from video_notes.openai_compat import OpenAICompatibleClient
from video_notes.subtitles import format_timestamp

SYSTEM_PROMPT = """你是严谨的视频/音频笔记编辑。你的任务是把转写稿整理成高信息密度、可检索、可复习的 Markdown 笔记。

要求：
1. 只依据转写稿中实际出现的信息，不要补全、猜测或编造事实；不确定的地方明确标注。
2. 保留关键结论、论证过程、数字、定义、例子、步骤、风险、限制、行动项和值得回看的时间戳。
3. 如果转写稿带有 [MM:SS] 或 [HH:MM:SS] 标记，在对应要点或章节标题后保留这些标记。
4. 不要输出总标题（不要以 # 开头），不要用代码块包裹整篇回答，不要输出 HTML。
5. 使用 Markdown 二级标题（##）和三级标题（###）组织笔记，不要用纯文本行当标题。建议板块：## 一句话摘要、## 核心要点、## 章节笔记、## 关键概念与事实、## 行动项、## 待验证的问题、## 重要原话（没有内容的板块可省略）。
6. 删除口头禅、重复寒暄和无意义语气词，但不要改变原意。
"""


def _note_language_name(value: str) -> str:
    normalized = value.strip().lower()
    mapping = {
        "zh": "简体中文",
        "zh-cn": "简体中文",
        "zh-hans": "简体中文",
        "zh-hant": "繁体中文",
        "zh-tw": "繁体中文",
        "en": "English",
        "ja": "日本語",
    }
    return mapping.get(normalized, value.strip() or "简体中文")


@dataclass(frozen=True)
class SummaryResult:
    body: str
    usage: dict[str, Any]


def _add_usage(total: dict[str, Any], usage: dict[str, Any]) -> None:
    total["requests"] = int(total.get("requests", 0)) + 1
    for key in ("prompt_tokens", "completion_tokens", "total_tokens"):
        value = usage.get(key)
        if isinstance(value, (int, float)):
            total[key] = int(total.get(key, 0) + value)


def _split_transcript(text: str, max_chars: int) -> list[str]:
    if len(text) <= max_chars:
        return [text]
    chunk_size = max(1000, min(max_chars, 12000))
    overlap = min(600, chunk_size // 4)
    chunks: list[str] = []
    start = 0
    length = len(text)
    while start < length:
        end = min(length, start + chunk_size)
        window = text[start:end]
        best = 0
        if end < length:
            for separator in ("\n\n", "\n", "。", "！", "？", ". ", "! ", "? "):
                pos = window.rfind(separator, int(len(window) * 0.55))
                if pos >= 0:
                    best = max(best, pos + len(separator))
        if best <= 0:
            best = len(window)
        piece = text[start : start + best].strip()
        if piece:
            chunks.append(piece)
        if end >= length:
            break
        next_start = start + best - overlap
        if next_start <= start:
            next_start = start + best
        start = min(next_start, length - 1)
    return chunks


def _metadata_block(document: SourceDocument) -> str:
    lines = [
        f"标题：{document.title}",
        f"转写来源：{document.transcript_source}",
    ]
    if document.uploader:
        lines.append(f"作者：{document.uploader}")
    if document.duration is not None:
        lines.append(f"时长：{format_timestamp(document.duration)}")
    if document.webpage_url:
        lines.append(f"来源链接：{document.webpage_url}")
    return "\n".join(lines)


def _extra_instructions(settings: Settings) -> str:
    if not settings.prompt:
        return ""
    return f"\n额外要求：\n{settings.prompt.strip()}\n"


def _note_language_spec(settings: Settings) -> str:
    if settings.note_language.strip().lower() == "auto":
        return "与转写稿主要语言一致；关键术语保留原文"
    return _note_language_name(settings.note_language)


def _single_prompt(document: SourceDocument, settings: Settings) -> str:
    return (
        f"{_metadata_block(document)}\n"
        f"笔记语言：{_note_language_spec(settings)}\n"
        f"{_extra_instructions(settings)}\n"
        "请根据下面的转写稿生成最终笔记正文。不要重复输出总标题。\n\n"
        "<transcript>\n"
        f"{document.transcript}\n"
        "</transcript>"
    )


def _chunk_prompt(
    document: SourceDocument,
    chunk: str,
    index: int,
    total: int,
    settings: Settings,
) -> str:
    return (
        f"{_metadata_block(document)}\n"
        f"笔记语言：{_note_language_spec(settings)}\n"
        f"{_extra_instructions(settings)}\n"
        f"这是转写稿的第 {index}/{total} 段。请提取这一段中的事实、观点、论证、"
        "数字、定义、例子、行动项和重要原话，保留已有时间戳；不要写总标题，"
        "不要补全未出现的信息。\n\n"
        "<transcript-chunk>\n"
        f"{chunk}\n"
        "</transcript-chunk>"
    )


def _final_merge_prompt(
    document: SourceDocument,
    partial_notes: list[str],
    settings: Settings,
) -> str:
    numbered = "\n\n".join(
        f"### 部分笔记 {index}\n{note}" for index, note in enumerate(partial_notes, start=1)
    )
    return (
        f"{_metadata_block(document)}\n"
        f"笔记语言：{_note_language_spec(settings)}\n"
        f"{_extra_instructions(settings)}\n"
        "下面是对同一份长转写稿分段提取的笔记。请合并去重、梳理逻辑、保留关键"
        "时间戳和重要细节，输出最终笔记正文。不要输出总标题，不要添加原稿没有"
        "出现的信息。\n\n"
        f"{numbered}"
    )


def summarize_document(
    document: SourceDocument,
    settings: Settings,
    model: str,
    log: Callable[[str], None],
) -> SummaryResult:
    client = OpenAICompatibleClient(
        settings.base_url,
        settings.api_key,
        timeout=settings.timeout,
    )
    total_usage: dict[str, Any] = {"requests": 0}
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": _single_prompt(document, settings)},
    ]
    chunks = _split_transcript(document.transcript, settings.max_transcript_chars)

    if len(chunks) == 1:
        log(f"summarizing with model {model}")
        result = client.chat(
            model,
            messages,
            temperature=settings.temperature,
        )
        _add_usage(total_usage, result.usage)
        return SummaryResult(body=result.content, usage=total_usage)

    partial_notes: list[str] = []
    for index, chunk in enumerate(chunks, start=1):
        log(f"summarizing chunk {index}/{len(chunks)} with model {model}")
        result = client.chat(
            model,
            [
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": _chunk_prompt(document, chunk, index, len(chunks), settings),
                },
            ],
            temperature=settings.temperature,
        )
        _add_usage(total_usage, result.usage)
        partial_notes.append(result.content)

    log(f"merging {len(partial_notes)} partial notes with model {model}")
    result = client.chat(
        model,
        [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": _final_merge_prompt(document, partial_notes, settings),
            },
        ],
        temperature=settings.temperature,
    )
    _add_usage(total_usage, result.usage)
    return SummaryResult(body=result.content, usage=total_usage)
