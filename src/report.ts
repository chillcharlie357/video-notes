import { mkdir, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { marked } from "marked";

import type { SourceDocument } from "./media.ts";
import { decodeHtmlEntities, formatTimestamp } from "./subtitles.ts";

const ALLOWED_TAGS = new Set([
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
]);
const VOID_TAGS = new Set(["br", "hr", "img"]);
const DROPPED_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "template",
  "noscript",
]);
const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "title"]),
  img: new Set(["src", "alt", "title"]),
  td: new Set(["align"]),
  th: new Set(["align"]),
  code: new Set(["class"]),
  ol: new Set(["start"]),
  abbr: new Set(["title"]),
};
const SAFE_URL_SCHEMES = new Set(["http", "https", "mailto"]);
const URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.\-]*):/;

export interface ReportFiles {
  markdown: string | null;
  html: string | null;
  transcript: string | null;
}

export type Logger = (message: string) => void;

function escapeHtml(value: string, quote: boolean): string {
  let escaped = value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  if (quote) {
    escaped = escaped.replaceAll('"', "&quot;").replaceAll("'", "&#x27;");
  }
  return escaped;
}

function htmlPage(title: string, lang: string, body: string): string {
  return `<!doctype html>
<html lang="${escapeHtml(lang, true)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title, false)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f8f6f1;
      --panel: #ffffff;
      --fg: #1f2328;
      --muted: #667085;
      --border: #e4dfd5;
      --accent: #9a3f2c;
      --code-bg: #f0ece3;
      --quote-bg: #f3ede3;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #121417;
        --panel: #191c20;
        --fg: #e8e6df;
        --muted: #a6adb8;
        --border: #303640;
        --accent: #e38a6f;
        --code-bg: #242a31;
        --quote-bg: #20252b;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--fg);
      font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI",
        "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif;
      font-size: 16px;
      line-height: 1.78;
    }
    main {
      max-width: 900px;
      margin: 40px auto;
      padding: 48px 56px 72px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 18px;
      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.06);
    }
    h1 { font-size: 2rem; line-height: 1.3; margin: 0 0 1rem; }
    h2 {
      font-size: 1.35rem;
      margin-top: 2.2rem;
      padding-bottom: 0.35rem;
      border-bottom: 2px solid var(--border);
    }
    h3 { font-size: 1.12rem; margin-top: 1.7rem; }
    p { margin: 0.8rem 0; }
    a { color: var(--accent); text-underline-offset: 3px; }
    blockquote {
      margin: 1.25rem 0;
      padding: 0.8rem 1.1rem;
      color: var(--muted);
      background: var(--quote-bg);
      border-left: 4px solid var(--accent);
      border-radius: 0 8px 8px 0;
    }
    blockquote p { margin: 0.25rem 0; }
    code {
      font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
      font-size: 0.9em;
      padding: 0.15em 0.35em;
      background: var(--code-bg);
      border-radius: 5px;
    }
    pre {
      overflow-x: auto;
      padding: 1rem 1.2rem;
      background: var(--code-bg);
      border-radius: 10px;
      line-height: 1.55;
    }
    pre code { padding: 0; background: transparent; }
    table {
      width: 100%;
      margin: 1.2rem 0;
      border-collapse: collapse;
      font-size: 0.95rem;
    }
    th, td { padding: 0.55rem 0.75rem; border: 1px solid var(--border); text-align: left; }
    th { background: var(--quote-bg); }
    hr { border: 0; border-top: 1px solid var(--border); margin: 2rem 0; }
    ul, ol { padding-left: 1.5rem; }
    li { margin: 0.35rem 0; }
    @media (max-width: 720px) {
      main { margin: 0; padding: 28px 20px 48px; border: 0; border-radius: 0; }
    }
    @media print {
      body { background: #fff; color: #000; }
      main { max-width: none; margin: 0; padding: 0; border: 0; box-shadow: none; }
      a { color: inherit; }
    }
  </style>
</head>
<body>
  <main>
${body}
  </main>
</body>
</html>
`;
}

export function safeFilenamePart(value: string, maxLen = 56): string {
  let normalized = value.normalize("NFKC");
  normalized = normalized.replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-");
  normalized = normalized.replace(/\s+/g, "-");
  normalized = normalized.replace(/-+/g, "-").replace(/^[-._ ]+|[-._ ]+$/g, "");
  if (!normalized) {
    return "";
  }
  const chars = Array.from(normalized);
  return chars.slice(0, maxLen).join("").replace(/[-._ ]+$/g, "");
}

export function buildFileStem(document: SourceDocument): string {
  const idPart = safeFilenamePart(document.sourceId, 32) || "source";
  const titlePart = safeFilenamePart(document.title, 56) || "note";
  if (titlePart.toLowerCase() === idPart.toLowerCase()) {
    return idPart.slice(0, 96);
  }
  return `${idPart}-${titlePart}`.slice(0, 96).replace(/[-._ ]+$/g, "");
}

function stripModelWrapping(text: string): string {
  let body = text.trim();
  if (body.startsWith("```") && body.endsWith("```")) {
    const lines = body.split("\n");
    if (lines.length >= 2 && lines[lines.length - 1]!.trim() === "```") {
      body = lines.slice(1, -1).join("\n").trim();
    }
  }
  const lines = body.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (!line.trim()) {
      continue;
    }
    if (line.trimStart().startsWith("# ")) {
      body = lines.slice(index + 1).join("\n");
    }
    break;
  }
  return body.trim();
}

function markdownLink(url: string): string {
  return url.trim().replaceAll(" ", "%20").replaceAll(")", "%29");
}

export function buildMarkdown(
  document: SourceDocument,
  summaryBody: string,
  options: { model: string; createdAt?: string },
): string {
  const title = document.title.split("\n").join(" ").trim() || "视频笔记";
  const createdAt =
    options.createdAt ??
    `${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const metaParts: string[] = [];
  if (document.webpageUrl) {
    metaParts.push(`**来源**：[原始链接](${markdownLink(document.webpageUrl)})`);
  } else {
    metaParts.push(`**来源**：\`${path.basename(document.inputValue)}\``);
  }
  if (document.uploader) {
    metaParts.push(`**作者**：${document.uploader}`);
  }
  if (document.duration !== null) {
    metaParts.push(`**时长**：${formatTimestamp(document.duration)}`);
  }
  metaParts.push(`**转写**：${document.transcriptSource}`);
  metaParts.push(`**模型**：\`${options.model}\``);
  metaParts.push(`**生成时间**：${createdAt}`);
  const body = stripModelWrapping(summaryBody);
  return [`# ${title}`, "", `> ${metaParts.join(" · ")}`, "", body, ""].join("\n");
}

export function sanitizeMarkdownForHtml(text: string): string {
  return text.replaceAll("\u0000", "");
}

function isSafeUrl(value: string): boolean {
  const decoded = decodeHtmlEntities(value);
  const compact = decoded.replace(/[\x00-\x20\x7f]+/g, "");
  if (!compact || compact.startsWith("#") || compact.startsWith("/")) {
    return true;
  }
  const match = URL_SCHEME_RE.exec(compact);
  if (match === null) {
    return true;
  }
  return SAFE_URL_SCHEMES.has(match[1]!.toLowerCase());
}

interface ParsedAttr {
  name: string;
  value: string | null;
}

type HtmlToken =
  | { kind: "comment"; end: number }
  | { kind: "decl"; end: number }
  | { kind: "endtag"; tag: string; end: number }
  | { kind: "starttag"; tag: string; attrs: ParsedAttr[]; selfClosing: boolean; end: number };

function isAsciiLetter(ch: string | undefined): boolean {
  return ch !== undefined && /[a-zA-Z]/.test(ch);
}

function readToken(source: string, start: number): HtmlToken | null {
  const next = source[start + 1];
  if (source.startsWith("<!--", start)) {
    const close = source.indexOf("-->", start + 4);
    return { kind: "comment", end: close === -1 ? source.length : close + 3 };
  }
  if (next === "!" || next === "?") {
    const close = source.indexOf(">", start + 2);
    return { kind: "decl", end: close === -1 ? source.length : close + 1 };
  }
  if (next === "/") {
    if (!isAsciiLetter(source[start + 2])) {
      return null;
    }
    let index = start + 2;
    while (index < source.length && /[a-zA-Z0-9:-]/.test(source[index]!)) {
      index += 1;
    }
    const tag = source.slice(start + 2, index).toLowerCase();
    const close = source.indexOf(">", index);
    return { kind: "endtag", tag, end: close === -1 ? source.length : close + 1 };
  }
  if (!isAsciiLetter(next)) {
    return null;
  }

  let index = start + 1;
  while (index < source.length && /[a-zA-Z0-9:-]/.test(source[index]!)) {
    index += 1;
  }
  const tag = source.slice(start + 1, index).toLowerCase();
  const attrs: ParsedAttr[] = [];
  let selfClosing = false;

  while (index < source.length) {
    const ch = source[index]!;
    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }
    if (ch === ">") {
      return { kind: "starttag", tag, attrs, selfClosing, end: index + 1 };
    }
    if (ch === "/") {
      if (source[index + 1] === ">") {
        selfClosing = true;
        return { kind: "starttag", tag, attrs, selfClosing, end: index + 2 };
      }
      index += 1;
      continue;
    }

    const nameStart = index;
    while (
      index < source.length &&
      !/\s/.test(source[index]!) &&
      source[index] !== "=" &&
      source[index] !== ">" &&
      source[index] !== "/"
    ) {
      index += 1;
    }
    const name = source.slice(nameStart, index).toLowerCase();
    if (!name) {
      index += 1;
      continue;
    }

    while (index < source.length && /\s/.test(source[index]!)) {
      index += 1;
    }
    let value: string | null = null;
    if (source[index] === "=") {
      index += 1;
      while (index < source.length && /\s/.test(source[index]!)) {
        index += 1;
      }
      const quote = source[index];
      if (quote === '"' || quote === "'") {
        index += 1;
        const valueEnd = source.indexOf(quote, index);
        if (valueEnd === -1) {
          return null;
        }
        value = decodeHtmlEntities(source.slice(index, valueEnd));
        index = valueEnd + 1;
      } else {
        const valueStart = index;
        while (
          index < source.length &&
          !/\s/.test(source[index]!) &&
          source[index] !== ">"
        ) {
          index += 1;
        }
        value = decodeHtmlEntities(source.slice(valueStart, index));
      }
    }
    attrs.push({ name, value });
  }
  return null;
}

function renderStartTag(
  tag: string,
  attrs: ParsedAttr[],
  selfClosing: boolean,
): string {
  const allowed = ALLOWED_ATTRS[tag] ?? new Set<string>();
  const rendered: string[] = [];
  for (const attr of attrs) {
    if (!allowed.has(attr.name)) {
      continue;
    }
    let value = attr.value ?? "";
    if (attr.name === "href" || attr.name === "src") {
      if (!isSafeUrl(value)) {
        if (attr.name === "href") {
          value = "#";
        } else {
          continue;
        }
      }
    }
    rendered.push(` ${attr.name}="${escapeHtml(value, true)}"`);
  }
  const closing = selfClosing || VOID_TAGS.has(tag) ? " /" : "";
  return `<${tag}${rendered.join("")}${closing}>`;
}

export function sanitizeRenderedHtml(fragment: string): string {
  const parts: string[] = [];
  let index = 0;
  let skipDepth = 0;

  const appendText = (raw: string): void => {
    parts.push(escapeHtml(decodeHtmlEntities(raw), false));
  };

  while (index < fragment.length) {
    const lt = fragment.indexOf("<", index);
    if (lt === -1) {
      appendText(fragment.slice(index));
      break;
    }
    if (lt > index) {
      appendText(fragment.slice(index, lt));
    }
    const token = readToken(fragment, lt);
    if (token === null) {
      appendText("<");
      index = lt + 1;
      continue;
    }
    index = token.end;

    if (token.kind === "comment" || token.kind === "decl") {
      continue;
    }
    if (token.kind === "endtag") {
      if (DROPPED_CONTENT_TAGS.has(token.tag)) {
        if (skipDepth > 0) {
          skipDepth -= 1;
        }
        continue;
      }
      if (skipDepth > 0 || !ALLOWED_TAGS.has(token.tag) || VOID_TAGS.has(token.tag)) {
        continue;
      }
      parts.push(`</${token.tag}>`);
      continue;
    }

    if (DROPPED_CONTENT_TAGS.has(token.tag)) {
      if (!token.selfClosing) {
        skipDepth += 1;
      }
      continue;
    }
    if (skipDepth > 0 || !ALLOWED_TAGS.has(token.tag)) {
      continue;
    }
    parts.push(renderStartTag(token.tag, token.attrs, token.selfClosing));
  }

  return parts.join("");
}

export function renderHtml(
  markdownText: string,
  options: { title: string; lang?: string },
): string {
  const safeMarkdown = sanitizeMarkdownForHtml(markdownText);
  const rendered = marked.parse(safeMarkdown, { gfm: true, async: false }) as string;
  const body = sanitizeRenderedHtml(rendered);
  return htmlPage(options.title, options.lang ?? "zh-CN", body);
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
  const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.tmp`);
  await writeFile(temporary, content, "utf8");
  await rename(temporary, filePath);
}

function expandHome(value: string): string {
  if (value === "~") {
    return os.homedir();
  }
  if (value.startsWith("~/")) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

export async function writeReports(
  document: SourceDocument,
  summaryBody: string,
  options: {
    model: string;
    outputDir: string;
    formats: string;
    noteLanguage?: string;
    log?: Logger;
  },
): Promise<ReportFiles> {
  const outputDir = path.resolve(expandHome(options.outputDir));
  await mkdir(outputDir, { recursive: true });
  const stem = buildFileStem(document);
  const markdownText = buildMarkdown(document, summaryBody, { model: options.model });
  const files: ReportFiles = { markdown: null, html: null, transcript: null };

  const transcriptPath = path.join(outputDir, `${stem}.transcript.txt`);
  await atomicWrite(
    transcriptPath,
    `${document.title}\n` +
      `来源: ${document.webpageUrl ?? path.basename(document.inputValue)}\n` +
      `转写来源: ${document.transcriptSource}\n` +
      `${"-".repeat(72)}\n\n` +
      `${document.transcript}\n`,
  );
  files.transcript = transcriptPath;

  if (options.formats === "md" || options.formats === "both") {
    const markdownPath = path.join(outputDir, `${stem}.md`);
    await atomicWrite(markdownPath, markdownText);
    files.markdown = markdownPath;
  }
  if (options.formats === "html" || options.formats === "both") {
    const htmlPath = path.join(outputDir, `${stem}.html`);
    const noteLanguage = options.noteLanguage ?? "zh";
    const lang = noteLanguage.trim().toLowerCase().startsWith("zh") ? "zh-CN" : "en";
    await atomicWrite(htmlPath, renderHtml(markdownText, { title: document.title, lang }));
    files.html = htmlPath;
  }
  if (options.log) {
    const written = Object.values(files).filter((value): value is string => Boolean(value));
    options.log(`wrote ${written.length} file(s) to ${outputDir}`);
  }
  return files;
}
