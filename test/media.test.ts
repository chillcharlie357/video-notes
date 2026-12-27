import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import type { Settings } from "../src/config.ts";
import { MediaError } from "../src/errors.ts";
import { resolveSource, type YtdlpRunner } from "../src/media.ts";
import { baseSettings, fixturePath, hasCommand, wavBytes, withTempDir } from "./helpers.ts";
import { MockGateway } from "./mock-gateway.ts";

function gatewaySettings(gateway: MockGateway, overrides: Partial<Settings> = {}): Settings {
  return baseSettings({
    baseUrl: gateway.baseUrl,
    apiKey: "magpie",
    model: "mock-chat",
    timeout: 10,
    sttModel: "mock-stt",
    sttChunkSeconds: 0,
    sttBackend: "auto",
    ...overrides,
  });
}

test("txt and md files are used as transcripts", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    await withTempDir(async (temp) => {
      const document = await resolveSource(
        fixturePath("sample-transcript.txt"),
        temp,
        gatewaySettings(gateway),
      );
      assert.equal(document.sourceType, "transcript_file");
      assert.equal(document.title, "sample-transcript");
      assert.equal(document.transcriptSource, "file:.txt");
      assert.ok(document.transcript.includes("[00:01]"));
      assert.equal(gateway.requests.length, 0);
    });
  } finally {
    await gateway.close();
  }
});

test("srt file is parsed into timestamped transcript", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    await withTempDir(async (temp) => {
      const srt = path.join(temp, "talk.srt");
      await writeFile(
        srt,
        "1\n00:00:02,000 --> 00:00:04,000\n<i>第一句</i>\n\n" +
          "2\n00:00:05,500 --> 00:00:07,000\n第二句\n",
        "utf8",
      );
      const document = await resolveSource(srt, temp, gatewaySettings(gateway));
      assert.equal(document.transcriptSource, "file:.srt");
      assert.equal(document.transcript, "[00:02] 第一句\n[00:05] 第二句");
    });
  } finally {
    await gateway.close();
  }
});

test("missing and empty inputs raise media error", async () => {
  await withTempDir(async (temp) => {
    const settings = baseSettings({ model: "mock-chat" });
    await assert.rejects(
      () => resolveSource(path.join(temp, "missing.mp3"), temp, settings),
      MediaError,
    );
    const empty = path.join(temp, "empty.txt");
    await writeFile(empty, "   \n", "utf8");
    await assert.rejects(() => resolveSource(empty, temp, settings), MediaError);
  });
});

test("url uses manual subtitles without downloading media", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    await withTempDir(async (temp) => {
      const info = {
        id: "BV1test",
        title: "字幕测试",
        duration: 125.0,
        webpage_url: "https://www.bilibili.com/video/BV1test",
        uploader: "UP主",
        extractor_key: "BiliBili",
      };
      const calls: string[][] = [];
      const fakeRun: YtdlpRunner = (args) => {
        calls.push([...args]);
        if (args.includes("-J")) {
          return { status: 0, stdout: JSON.stringify(info), stderr: "" };
        }
        if (args.includes("--write-subs")) {
          const template = args[args.indexOf("-o") + 1]!;
          const target = template.replace("%(ext)s", "zh-Hans.vtt");
          writeFileSync(
            target,
            "WEBVTT\n\n00:01.000 --> 00:02.000\n<i>你好</i>，字幕\n",
            "utf8",
          );
        }
        return { status: 0, stdout: "", stderr: "" };
      };
      const logs: string[] = [];
      const document = await resolveSource(
        "https://www.bilibili.com/video/BV1test",
        temp,
        gatewaySettings(gateway),
        { log: (message) => logs.push(message), runYtdlp: fakeRun },
      );
      assert.equal(document.transcript, "[00:01] 你好，字幕");
      assert.equal(document.transcriptSource, "subtitle:manual:zh-Hans");
      assert.equal(document.sourceId, "BV1test");
      assert.equal(document.title, "字幕测试");
      assert.equal(document.duration, 125.0);
      assert.equal(document.uploader, "UP主");
      assert.equal(calls.length, 2);
      assert.ok(calls[0]!.includes("-J"));
      assert.ok(calls[0]!.includes("--skip-download"));
      assert.ok(calls[0]!.includes("--no-playlist"));
      assert.ok(calls[1]!.includes("--write-subs"));
      assert.ok(logs.some((line) => line.includes("using manual subtitles")));
    });
  } finally {
    await gateway.close();
  }
});

test("url falls back to auto captions", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    await withTempDir(async (temp) => {
      const info = { id: "BV1auto", title: "自动字幕", duration: 30.0 };
      const calls: string[][] = [];
      const fakeRun: YtdlpRunner = (args) => {
        calls.push([...args]);
        if (args.includes("-J")) {
          return { status: 0, stdout: JSON.stringify(info), stderr: "" };
        }
        if (args.includes("--write-auto-subs")) {
          const template = args[args.indexOf("-o") + 1]!;
          const target = template.replace("%(ext)s", "ai-zh.vtt");
          writeFileSync(
            target,
            "WEBVTT\n\n00:03.000 --> 00:04.000\n自动生成的字幕\n",
            "utf8",
          );
        }
        return { status: 0, stdout: "", stderr: "" };
      };
      const document = await resolveSource(
        "https://example.com/v/auto",
        temp,
        gatewaySettings(gateway),
        { runYtdlp: fakeRun },
      );
      assert.equal(document.transcriptSource, "subtitle:auto:ai-zh");
      assert.equal(document.transcript, "[00:03] 自动生成的字幕");
      assert.equal(calls.length, 3);
    });
  } finally {
    await gateway.close();
  }
});

test(
  "url without subtitles downloads audio and transcribes",
  { skip: !hasCommand("ffmpeg") },
  async () => {
    const gateway = new MockGateway();
    await gateway.start();
    try {
      await withTempDir(async (temp) => {
        const info = {
          id: "BV1audio",
          title: "音频回退",
          duration: 0.3,
          webpage_url: "https://example.com/v/audio",
          uploader: "UP主",
        };
        const calls: string[][] = [];
        const fakeRun: YtdlpRunner = (args) => {
          calls.push([...args]);
          if (args.includes("-J")) {
            return { status: 0, stdout: JSON.stringify(info), stderr: "" };
          }
          if (args.includes("--write-subs") || args.includes("--write-auto-subs")) {
            return { status: 0, stdout: "", stderr: "" };
          }
          const template = args[args.indexOf("-o") + 1]!;
          writeFileSync(
            template.replace("%(ext)s", "wav"),
            wavBytes(0.3),
          );
          return { status: 0, stdout: "", stderr: "" };
        };
        const logs: string[] = [];
        const document = await resolveSource(
          "https://example.com/v/audio",
          temp,
          gatewaySettings(gateway),
          { log: (message) => logs.push(message), runYtdlp: fakeRun },
        );
        assert.equal(document.transcriptSource, "openai:mock-stt");
        assert.equal(document.transcript, "这是模拟转写文本。");
        assert.ok(logs.some((line) => line.includes("downloading audio only")));
        const downloadCall = calls.find((call) => call.includes("-f"))!;
        assert.equal(downloadCall[downloadCall.indexOf("-f") + 1], "bestaudio/best");
        const transcriptionRequests = gateway.requests.filter(
          (request) => request.path === "/v1/audio/transcriptions",
        );
        assert.equal(transcriptionRequests.length, 1);
      });
    } finally {
      await gateway.close();
    }
  },
);

test("missing cookie file raises media error", async () => {
  await withTempDir(async (temp) => {
    const settings = baseSettings({ cookiesFile: path.join(temp, "no-such-cookies.txt") });
    let called = false;
    const runner: YtdlpRunner = () => {
      called = true;
      return { status: 0, stdout: "", stderr: "" };
    };
    await assert.rejects(
      () =>
        resolveSource("https://example.com/v/1", temp, settings, { runYtdlp: runner }),
      (error: unknown) =>
        error instanceof MediaError && error.message.includes("Cookie file does not exist"),
    );
    assert.equal(called, false);
  });
});

test(
  "local wav is converted and transcribed",
  { skip: !hasCommand("ffmpeg") || !hasCommand("ffprobe") },
  async () => {
    const gateway = new MockGateway();
    await gateway.start();
    try {
      await withTempDir(async (temp) => {
        const audio = path.join(temp, "本地录音.wav");
        await writeFile(audio, wavBytes(0.3));
        const workdir = path.join(temp, "work");
        await mkdir(workdir);
        const logs: string[] = [];
        const document = await resolveSource(
          audio,
          workdir,
          gatewaySettings(gateway),
          { log: (message) => logs.push(message) },
        );
        assert.equal(document.sourceType, "media_file");
        assert.equal(document.title, "本地录音");
        assert.equal(document.transcriptSource, "openai:mock-stt");
        assert.equal(document.transcript, "这是模拟转写文本。");
        assert.ok(document.duration !== null && document.duration > 0);
        assert.ok(gateway.requests.some((request) => request.path === "/v1/audio/transcriptions"));
      });
    } finally {
      await gateway.close();
    }
  },
);

test(
  "duration limit is enforced",
  { skip: !hasCommand("ffmpeg") || !hasCommand("ffprobe") },
  async () => {
    const gateway = new MockGateway();
    await gateway.start();
    try {
      await withTempDir(async (temp) => {
        const audio = path.join(temp, "long.wav");
        await writeFile(audio, wavBytes(0.5));
        const workdir = path.join(temp, "work");
        await mkdir(workdir);
        const settings = gatewaySettings(gateway, { maxDurationMinutes: 0.001 });
        await assert.rejects(
          () => resolveSource(audio, workdir, settings),
          (error: unknown) => error instanceof MediaError && error.message.includes("exceeds"),
        );
      });
    } finally {
      await gateway.close();
    }
  },
);

test("stt none rejects media files", async () => {
  await withTempDir(async (temp) => {
    const audio = path.join(temp, "a.wav");
    await writeFile(audio, wavBytes(0.1));
    const settings = baseSettings({ sttBackend: "none" });
    await assert.rejects(() => resolveSource(audio, temp, settings), MediaError);
  });
});
