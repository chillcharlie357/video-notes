import type { Settings } from "./config.ts";
import type { SourceDocument } from "./media.ts";
import { OpenAICompatibleClient, type ChatMessage } from "./openai-compat.ts";
import { formatTimestamp } from "./subtitles.ts";

export const SYSTEM_PROMPT = `你是严谨的视频/音频笔记编辑。你的任务是把转写稿整理成高信息密度、可检索、可复习的 Markdown 笔记。

要求：
1. 只依据转写稿中实际出现的信息，不要补全、猜测或编造事实；不确定的地方明确标注。
2. 保留关键结论、论证过程、数字、定义、例子、步骤、风险、限制、行动项和值得回看的时间戳。
3. 如果转写稿带有 [MM:SS] 或 [HH:MM:SS] 标记，在对应要点或章节标题后保留这些标记。
4. 不要输出总标题（不要以 # 开头），不要用代码块包裹整篇回答，不要输出 HTML。
5. 使用 Markdown 二级标题（##）和三级标题（###）组织笔记，不要用纯文本行当标题。建议板块：## 一句话摘要、## 核心要点、## 章节笔记、## 关键概念与事实、## 行动项、## 待验证的问题、## 重要原话（没有内容的板块可省略）。
6. 删除口头禅、重复寒暄和无意义语气词，但不要改变原意。
`;

export interface SummaryResult {
  body: string;
  usage: Record<string, number>;
}

export type Logger = (message: string) => void;

function noteLanguageName(value: string): string {
  const normalized = value.trim().toLowerCase();
  const mapping: Record<string, string> = {
    zh: "简体中文",
    "zh-cn": "简体中文",
    "zh-hans": "简体中文",
    "zh-hant": "繁体中文",
    "zh-tw": "繁体中文",
    en: "English",
    ja: "日本語",
  };
  return mapping[normalized] ?? (value.trim() || "简体中文");
}

function addUsage(total: Record<string, number>, usage: Record<string, unknown>): void {
  total.requests = (total.requests ?? 0) + 1;
  for (const key of ["prompt_tokens", "completion_tokens", "total_tokens"]) {
    const value = usage[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      total[key] = Math.trunc((total[key] ?? 0) + value);
    }
  }
}

function rfindFrom(window: string, separator: string, from: number): number {
  let index = window.indexOf(separator, from);
  let last = -1;
  while (index >= 0) {
    last = index;
    index = window.indexOf(separator, index + 1);
  }
  return last;
}

export function splitTranscript(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) {
    return [text];
  }
  const chunkSize = Math.max(1000, Math.min(maxChars, 12000));
  const overlap = Math.min(600, Math.floor(chunkSize / 4));
  const chunks: string[] = [];
  let start = 0;
  const length = text.length;
  while (start < length) {
    const end = Math.min(length, start + chunkSize);
    const window = text.slice(start, end);
    let best = 0;
    if (end < length) {
      for (const separator of ["\n\n", "\n", "。", "！", "？", ". ", "! ", "? "]) {
        const pos = rfindFrom(window, separator, Math.floor(window.length * 0.55));
        if (pos >= 0) {
          best = Math.max(best, pos + separator.length);
        }
      }
    }
    if (best <= 0) {
      best = window.length;
    }
    const piece = text.slice(start, start + best).trim();
    if (piece) {
      chunks.push(piece);
    }
    if (end >= length) {
      break;
    }
    let nextStart = start + best - overlap;
    if (nextStart <= start) {
      nextStart = start + best;
    }
    start = Math.min(nextStart, length - 1);
  }
  return chunks;
}

function metadataBlock(document: SourceDocument): string {
  const lines = [`标题：${document.title}`, `转写来源：${document.transcriptSource}`];
  if (document.uploader) {
    lines.push(`作者：${document.uploader}`);
  }
  if (document.duration !== null) {
    lines.push(`时长：${formatTimestamp(document.duration)}`);
  }
  if (document.webpageUrl) {
    lines.push(`来源链接：${document.webpageUrl}`);
  }
  return lines.join("\n");
}

function extraInstructions(settings: Settings): string {
  if (!settings.prompt) {
    return "";
  }
  return `\n额外要求：\n${settings.prompt.trim()}\n`;
}

function noteLanguageSpec(settings: Settings): string {
  if (settings.noteLanguage.trim().toLowerCase() === "auto") {
    return "与转写稿主要语言一致；关键术语保留原文";
  }
  return noteLanguageName(settings.noteLanguage);
}

function singlePrompt(document: SourceDocument, settings: Settings): string {
  return (
    `${metadataBlock(document)}\n` +
    `笔记语言：${noteLanguageSpec(settings)}\n` +
    `${extraInstructions(settings)}\n` +
    "请根据下面的转写稿生成最终笔记正文。不要重复输出总标题。\n\n" +
    "<transcript>\n" +
    `${document.transcript}\n` +
    "</transcript>"
  );
}

function chunkPrompt(
  document: SourceDocument,
  chunk: string,
  index: number,
  total: number,
  settings: Settings,
): string {
  return (
    `${metadataBlock(document)}\n` +
    `笔记语言：${noteLanguageSpec(settings)}\n` +
    `${extraInstructions(settings)}\n` +
    `这是转写稿的第 ${index}/${total} 段。请提取这一段中的事实、观点、论证、` +
    "数字、定义、例子、行动项和重要原话，保留已有时间戳；不要写总标题，" +
    "不要补全未出现的信息。\n\n" +
    "<transcript-chunk>\n" +
    `${chunk}\n` +
    "</transcript-chunk>"
  );
}

function finalMergePrompt(
  document: SourceDocument,
  partialNotes: string[],
  settings: Settings,
): string {
  const numbered = partialNotes
    .map((note, index) => `### 部分笔记 ${index + 1}\n${note}`)
    .join("\n\n");
  return (
    `${metadataBlock(document)}\n` +
    `笔记语言：${noteLanguageSpec(settings)}\n` +
    `${extraInstructions(settings)}\n` +
    "下面是对同一份长转写稿分段提取的笔记。请合并去重、梳理逻辑、保留关键" +
    "时间戳和重要细节，输出最终笔记正文。不要输出总标题，不要添加原稿没有" +
    "出现的信息。\n\n" +
    `${numbered}`
  );
}

export async function summarizeDocument(
  document: SourceDocument,
  settings: Settings,
  model: string,
  log: Logger,
): Promise<SummaryResult> {
  const client = new OpenAICompatibleClient(settings.baseUrl, {
    apiKey: settings.apiKey,
    timeout: settings.timeout,
  });
  const totalUsage: Record<string, number> = { requests: 0 };
  const chunks = splitTranscript(document.transcript, settings.maxTranscriptChars);

  if (chunks.length === 1) {
    log(`summarizing with model ${model}`);
    const result = await client.chat(
      model,
      [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: singlePrompt(document, settings) },
      ],
      { temperature: settings.temperature },
    );
    addUsage(totalUsage, result.usage);
    return { body: result.content, usage: totalUsage };
  }

  const partialNotes: string[] = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index]!;
    log(`summarizing chunk ${index + 1}/${chunks.length} with model ${model}`);
    const messages: ChatMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content: chunkPrompt(document, chunk, index + 1, chunks.length, settings),
      },
    ];
    const result = await client.chat(model, messages, { temperature: settings.temperature });
    addUsage(totalUsage, result.usage);
    partialNotes.push(result.content);
  }

  log(`merging ${partialNotes.length} partial notes with model ${model}`);
  const merged = await client.chat(
    model,
    [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: finalMergePrompt(document, partialNotes, settings) },
    ],
    { temperature: settings.temperature },
  );
  addUsage(totalUsage, merged.usage);
  return { body: merged.content, usage: totalUsage };
}
