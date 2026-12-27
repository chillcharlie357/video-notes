import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { main, type CliIo } from "../src/cli.ts";
import type { Settings } from "../src/config.ts";
import { runPipeline } from "../src/pipeline.ts";
import { splitTranscript } from "../src/summarize.ts";
import { baseSettings, fixturePath, withEnv, withTempDir } from "./helpers.ts";
import { MockGateway } from "./mock-gateway.ts";

function gatewaySettings(gateway: MockGateway, overrides: Partial<Settings> = {}): Settings {
  return baseSettings({
    baseUrl: gateway.baseUrl,
    apiKey: "magpie",
    model: "mock-chat",
    timeout: 10,
    ...overrides,
  });
}

function captureIo(): { io: CliIo; stdout: () => string; stderr: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

test("transcript end-to-end writes markdown and html", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    await withTempDir(async (temp) => {
      const outputDir = path.join(temp, "notes");
      const result = await runPipeline(fixturePath("sample-transcript.txt"), {
        settings: gatewaySettings(gateway),
        outputDir,
        formats: "both",
      });
      assert.equal(result.ok, true);
      assert.equal(result.source_type, "transcript_file");
      assert.equal(result.transcript_source, "file:.txt");
      assert.equal(result.model, "mock-chat");
      assert.equal(result.usage.requests, 1);
      assert.equal(result.usage.total_tokens, 120);
      for (const key of ["markdown", "html", "transcript"] as const) {
        const filePath = result.files[key];
        assert.ok(filePath, key);
        assert.equal(path.dirname(filePath), path.resolve(outputDir));
        await readFile(filePath, "utf8");
      }
      const markdownText = await readFile(result.files.markdown!, "utf8");
      assert.ok(markdownText.includes("# sample-transcript"));
      assert.ok(markdownText.includes("这是第 1 次模拟摘要"));
      const transcriptText = await readFile(result.files.transcript!, "utf8");
      assert.ok(transcriptText.includes("转写来源: file:.txt"));
      assert.ok(transcriptText.includes("[00:01] 大家好"));
      const chatPayload = JSON.parse(gateway.chatRequests[0]!.body.toString("utf8")) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
      };
      assert.equal(chatPayload.model, "mock-chat");
      assert.equal(chatPayload.messages[0]!.role, "system");
      assert.ok(chatPayload.messages[1]!.content.includes("字幕优先"));
      assert.ok(chatPayload.messages[1]!.content.includes("笔记语言：简体中文"));
    });
  } finally {
    await gateway.close();
  }
});

test("long transcript is chunked then merged", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    await withTempDir(async (temp) => {
      const text = "第一句讲的是字幕优先和音频兜底。".repeat(120);
      const transcript = path.join(temp, "long.txt");
      await writeFile(transcript, text, "utf8");
      const result = await runPipeline(transcript, {
        settings: gatewaySettings(gateway, { maxTranscriptChars: 1200 }),
        outputDir: path.join(temp, "out"),
        formats: "md",
      });
      const prompts = gateway.chatRequests.map(
        (request) =>
          (
            JSON.parse(request.body.toString("utf8")) as {
              messages: Array<{ content: string }>;
            }
          ).messages[1]!.content,
      );
      assert.equal(gateway.chatRequests.length, 3);
      assert.equal(result.usage.requests, 3);
      assert.equal(result.usage.prompt_tokens, 300);
      assert.equal(result.usage.completion_tokens, 60);
      assert.ok(prompts[0]!.includes("第 1/2 段"));
      assert.ok(prompts[1]!.includes("第 2/2 段"));
      assert.ok(prompts[2]!.includes("部分笔记 1"));
      assert.ok(prompts[2]!.includes("部分笔记 2"));
    });
  } finally {
    await gateway.close();
  }
});

test("splitTranscript chunks cover text and respect size", () => {
  assert.deepEqual(splitTranscript("short", 30000), ["short"]);
  const text = "字".repeat(2500);
  const chunks = splitTranscript(text, 1200);
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((chunk) => chunk.length > 0 && chunk.length <= 1200));
  assert.ok(text.startsWith(chunks[0]!));
  assert.ok(chunks[chunks.length - 1]!.endsWith(text.slice(-50)));
});

test("run json output", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    await withTempDir(async (temp) => {
      await withEnv(
        { OPENAI_BASE_URL: gateway.baseUrl, OPENAI_API_KEY: "magpie" },
        async () => {
          const captured = captureIo();
          const code = await main(
            [
              "run",
              fixturePath("sample-transcript.txt"),
              "-o",
              path.join(temp, "notes"),
              "--model",
              "mock-chat",
              "--json",
              "-q",
            ],
            captured.io,
          );
          assert.equal(code, 0, captured.stderr());
          const payload = JSON.parse(captured.stdout()) as {
            ok: boolean;
            model: string;
            files: { markdown: string; html: string };
          };
          assert.equal(payload.ok, true);
          assert.equal(payload.model, "mock-chat");
          await readFile(payload.files.markdown, "utf8");
          await readFile(payload.files.html, "utf8");
          assert.equal(captured.stderr(), "");
        },
      );
    });
  } finally {
    await gateway.close();
  }
});

test("run prompt file and format html", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    await withTempDir(async (temp) => {
      const promptFile = path.join(temp, "prompt.txt");
      await writeFile(promptFile, "请用表格列出关键概念。", "utf8");
      await withEnv(
        {
          OPENAI_BASE_URL: gateway.baseUrl,
          OPENAI_API_KEY: "magpie",
          VIDEO_NOTES_MODEL: "mock-chat",
        },
        async () => {
          const captured = captureIo();
          const code = await main(
            [
              "run",
              fixturePath("sample-transcript.txt"),
              "-o",
              path.join(temp, "notes"),
              "--format",
              "html",
              "--prompt-file",
              promptFile,
              "--json",
              "-q",
            ],
            captured.io,
          );
          assert.equal(code, 0, captured.stderr());
          const payload = JSON.parse(captured.stdout()) as {
            files: { markdown: string | null; html: string };
          };
          assert.equal(payload.files.markdown, null);
          await readFile(payload.files.html, "utf8");
          const request = gateway.chatRequests[0]!;
          const prompt = (
            JSON.parse(request.body.toString("utf8")) as {
              messages: Array<{ content: string }>;
            }
          ).messages[1]!.content;
          assert.ok(prompt.includes("请用表格列出关键概念。"));
        },
      );
    });
  } finally {
    await gateway.close();
  }
});

test("run requires model and reports json error", async () => {
  await withTempDir(async (temp) => {
    await withEnv({}, async () => {
      const captured = captureIo();
      const code = await main(
        [
          "run",
          fixturePath("sample-transcript.txt"),
          "-o",
          path.join(temp, "notes"),
          "--base-url",
          "http://127.0.0.1:1/v1",
          "--json",
          "-q",
        ],
        captured.io,
      );
      assert.equal(code, 1);
      const payload = JSON.parse(captured.stdout()) as { ok: boolean; error: string };
      assert.equal(payload.ok, false);
      assert.ok(payload.error.includes("No chat model configured"));
    });
  });
});

test("prompt and prompt-file conflict", async () => {
  const captured = captureIo();
  const code = await main(
    ["run", "x.txt", "--prompt", "a", "--prompt-file", "b.txt"],
    captured.io,
  );
  assert.equal(code, 1);
  assert.ok(captured.stderr().includes("use either --prompt or --prompt-file"));
});

test("models command json", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    const captured = captureIo();
    const code = await main(
      [
        "models",
        "--base-url",
        gateway.baseUrl,
        "--api-key",
        "magpie",
        "--json",
      ],
      captured.io,
    );
    assert.equal(code, 0, captured.stderr());
    const payload = JSON.parse(captured.stdout()) as { models: string[] };
    assert.deepEqual(payload.models, ["mock-chat", "mock-stt"]);
  } finally {
    await gateway.close();
  }
});

test("doctor check api", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    const captured = captureIo();
    const code = await main(
      [
        "doctor",
        "--base-url",
        gateway.baseUrl,
        "--api-key",
        "magpie",
        "--model",
        "mock-chat",
        "--check-api",
        "--json",
      ],
      captured.io,
    );
    assert.equal(code, 0, captured.stdout() + captured.stderr());
    const payload = JSON.parse(captured.stdout()) as {
      checks: Array<{ name: string; ok: boolean; detail: string }>;
    };
    const gatewayCheck = payload.checks[payload.checks.length - 1]!;
    assert.equal(gatewayCheck.name, "gateway");
    assert.equal(gatewayCheck.ok, true);
    assert.ok(gatewayCheck.detail.includes("found"));

    const captured2 = captureIo();
    const code2 = await main(
      [
        "doctor",
        "--base-url",
        gateway.baseUrl,
        "--api-key",
        "magpie",
        "--model",
        "missing-model",
        "--check-api",
        "--json",
      ],
      captured2.io,
    );
    assert.equal(code2, 1);
    const payload2 = JSON.parse(captured2.stdout()) as {
      checks: Array<{ name: string; ok: boolean; detail: string }>;
    };
    const gatewayCheck2 = payload2.checks[payload2.checks.length - 1]!;
    assert.equal(gatewayCheck2.ok, false);
    assert.ok(gatewayCheck2.detail.includes("NOT found"));
  } finally {
    await gateway.close();
  }
});
