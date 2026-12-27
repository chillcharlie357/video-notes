import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import type { SourceDocument } from "../src/media.ts";
import {
  buildFileStem,
  buildMarkdown,
  renderHtml,
  safeFilenamePart,
  writeReports,
} from "../src/report.ts";
import { withTempDir } from "./helpers.ts";

function makeDocument(overrides: Partial<SourceDocument> = {}): SourceDocument {
  return {
    inputValue: "https://www.bilibili.com/video/BV1xx411c7mD",
    sourceType: "url",
    sourceId: "BV1xx411c7mD",
    title: "如何把长视频变成笔记",
    webpageUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
    uploader: "测试UP主",
    duration: 754.0,
    transcript: "[00:01] 大家好\n[00:12] 第一步是拿字幕",
    transcriptSource: "subtitle:manual:zh-Hans",
    ...overrides,
  };
}

test("safeFilenamePart strips forbidden characters", () => {
  const cleaned = safeFilenamePart(' a/b:c*d?"e<f>g|h ');
  for (const char of '\\/:*?"<>|') {
    assert.ok(!cleaned.includes(char));
  }
  assert.equal(cleaned, "a-b-c-d-e-f-g-h");
});

test("safeFilenamePart keeps chinese and truncates", () => {
  assert.equal(safeFilenamePart("中文 标题"), "中文-标题");
  assert.ok(Array.from(safeFilenamePart("长".repeat(200))).length <= 56);
  assert.equal(safeFilenamePart("..."), "");
});

test("buildFileStem combines id and title", () => {
  assert.equal(buildFileStem(makeDocument()), "BV1xx411c7mD-如何把长视频变成笔记");
  assert.equal(buildFileStem(makeDocument({ sourceId: "same", title: "same" })), "same");
});

test("buildMarkdown contains metadata and strips model h1", () => {
  const body = "# 模型自己加的标题\n\n## 一句话摘要\n\n- 要点";
  const markdownText = buildMarkdown(makeDocument(), body, {
    model: "mock-chat",
    createdAt: "2026-12-27 00:00 UTC",
  });
  assert.ok(markdownText.startsWith("# 如何把长视频变成笔记\n"));
  assert.ok(
    markdownText.includes(
      "**来源**：[原始链接](https://www.bilibili.com/video/BV1xx411c7mD)",
    ),
  );
  assert.ok(markdownText.includes("**作者**：测试UP主"));
  assert.ok(markdownText.includes("**时长**：12:34"));
  assert.ok(markdownText.includes("**转写**：subtitle:manual:zh-Hans"));
  assert.ok(markdownText.includes("**模型**：`mock-chat`"));
  assert.ok(!markdownText.includes("# 模型自己加的标题"));
  assert.ok(markdownText.includes("## 一句话摘要"));
});

test("buildMarkdown strips outer code fence", () => {
  const markdownText = buildMarkdown(
    makeDocument(),
    "```markdown\n## 摘要\n\n正文\n```",
    { model: "m" },
  );
  assert.ok(markdownText.includes("## 摘要"));
  assert.ok(!markdownText.includes("```"));
});

function pageBody(markdownText: string): string {
  const page = renderHtml(markdownText, { title: "测试", lang: "zh-CN" });
  return page.split("<main>", 2)[1]!.split("</main>", 1)[0]!;
}

test("dangerous markup is removed", () => {
  const body = pageBody(
    "<script>alert('x')</script>\n" +
      "<img src=x onerror=\"alert(1)\">\n" +
      '<a href="javascript:alert(3)" onclick="evil()">raw</a>\n' +
      "\n" +
      "[a](javascript:alert)\n" +
      "[b](JaVaScRiPt:alert)\n" +
      "[c](data:text/html;base64,PHNjcmlwdD4=)\n" +
      "[d](vbscript:msgbox)\n" +
      "<javascript:alert(1)>\n",
  );
  const lowered = body.toLowerCase();
  assert.ok(!lowered.includes("<script"));
  assert.ok(!lowered.includes("onerror"));
  assert.ok(!lowered.includes("onclick"));
  assert.ok(!lowered.includes('href="javascript:'));
  assert.ok(!lowered.includes('href="vbscript:'));
  assert.ok(!lowered.includes('href="data:text/html'));
  assert.ok(!lowered.includes('src="javascript:'));
  assert.ok(body.includes('<a href="#">a</a>'));
  assert.ok(body.includes('<a href="#">b</a>'));
  assert.ok(body.includes('<a href="#">c</a>'));
  assert.ok(body.includes('<a href="#">d</a>'));
  assert.ok(body.includes('<a href="#">javascript:alert(1)</a>'));
});

test("safe links and code blocks survive", () => {
  const body = pageBody(
    "[链接](https://example.com/a?b=1&c=2)\n\n" +
      "```html\n<script>alert('code')</script>\n```\n",
  );
  assert.ok(body.includes('<a href="https://example.com/a?b=1&amp;c=2">链接</a>'));
  assert.ok(body.includes("&lt;script&gt;alert('code')&lt;/script&gt;"));
  assert.ok(!body.toLowerCase().includes("<script"));
});

test("title and lang are escaped", () => {
  const page = renderHtml("# 标题", { title: '<T & "x">', lang: "en" });
  assert.ok(page.includes('<html lang="en">'));
  assert.ok(page.includes('<title>&lt;T &amp; "x"&gt;</title>'));
  assert.ok(!page.includes("<T &"));
});

test("writeReports creates markdown html and transcript", async () => {
  await withTempDir(async (temp) => {
    const outputDir = path.join(temp, "notes");
    const files = await writeReports(makeDocument(), "## 一句话摘要\n\n- 要点一", {
      model: "mock-chat",
      outputDir,
      formats: "both",
      noteLanguage: "en",
    });
    assert.ok(files.markdown && files.html && files.transcript);
    const mdPath = files.markdown;
    const htmlPath = files.html;
    const transcriptPath = files.transcript;
    assert.equal(path.basename(mdPath, ".md"), "BV1xx411c7mD-如何把长视频变成笔记");
    assert.ok((await readFile(mdPath, "utf8")).includes("## 一句话摘要"));
    const htmlText = await readFile(htmlPath, "utf8");
    assert.ok(htmlText.includes("<!doctype html>"));
    assert.ok(htmlText.includes('<html lang="en">'));
    assert.ok(htmlText.includes("一句话摘要"));
    const transcriptText = await readFile(transcriptPath, "utf8");
    assert.ok(transcriptText.includes("转写来源: subtitle:manual:zh-Hans"));
    assert.ok(transcriptText.includes("[00:01] 大家好"));
  });
});

test("markdown-only format skips html", async () => {
  await withTempDir(async (temp) => {
    const files = await writeReports(makeDocument(), "## 摘要", {
      model: "m",
      outputDir: temp,
      formats: "md",
    });
    assert.notEqual(files.markdown, null);
    assert.equal(files.html, null);
    const entries = await readdir(temp);
    assert.equal(entries.filter((name) => name.endsWith(".html")).length, 0);
  });
});

test("rewrite replaces file atomically", async () => {
  await withTempDir(async (temp) => {
    await writeReports(makeDocument(), "## 第一版", {
      model: "m",
      outputDir: temp,
      formats: "md",
    });
    const files = await writeReports(makeDocument(), "## 第二版", {
      model: "m",
      outputDir: temp,
      formats: "md",
    });
    const content = await readFile(files.markdown!, "utf8");
    assert.ok(content.includes("## 第二版"));
    assert.ok(!content.includes("## 第一版"));
    const entries = await readdir(temp);
    assert.equal(entries.filter((name) => name.endsWith(".tmp")).length, 0);
  });
});
