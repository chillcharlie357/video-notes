import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import type { SttBackend } from "../src/config.ts";
import { MediaError } from "../src/errors.ts";
import { normalizeSttLanguage, splitAudio, transcribeAudio } from "../src/stt.ts";
import { baseSettings, hasCommand, wavBytes, withTempDir } from "./helpers.ts";
import { MockGateway } from "./mock-gateway.ts";

test("normalizeSttLanguage normalizes values", () => {
  assert.equal(normalizeSttLanguage("auto"), null);
  assert.equal(normalizeSttLanguage(""), null);
  assert.equal(normalizeSttLanguage("zh-CN"), "zh");
  assert.equal(normalizeSttLanguage("en_US"), "en");
});

test("openai backend requires model", async () => {
  await withTempDir(async (temp) => {
    const settings = baseSettings({ sttBackend: "openai", sttModel: null });
    await assert.rejects(
      () => transcribeAudio(path.join(temp, "audio.mp3"), temp, settings, () => {}),
      (error: unknown) =>
        error instanceof MediaError && error.message.includes("No STT model configured"),
    );
  });
});

test("unknown and none backends raise", async () => {
  await withTempDir(async (temp) => {
    for (const [backend, message] of [
      ["none", "speech-to-text is disabled"],
      ["mystery", "unknown STT backend"],
    ] as Array<[string, string]>) {
      const settings = baseSettings({ sttBackend: backend as SttBackend });
      await assert.rejects(
        () => transcribeAudio(path.join(temp, "audio.mp3"), temp, settings, () => {}),
        (error: unknown) => error instanceof MediaError && error.message.includes(message),
      );
    }
  });
});

test("openai backend reports empty transcript", async () => {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    await withTempDir(async (temp) => {
      gateway.transcribeReply = () => "   ";
      const wavPath = path.join(temp, "clip.wav");
      await writeFile(wavPath, wavBytes(0.2));
      const settings = baseSettings({
        baseUrl: gateway.baseUrl,
        apiKey: "magpie",
        sttModel: "mock-stt",
        sttChunkSeconds: 0,
      });
      await assert.rejects(
        () => transcribeAudio(wavPath, temp, settings, () => {}),
        (error: unknown) =>
          error instanceof MediaError && error.message.includes("empty transcript"),
      );
    });
  } finally {
    await gateway.close();
  }
});

test("splitAudio keeps single chunk for tiny clips", { skip: !hasCommand("ffmpeg") }, async () => {
  await withTempDir(async (temp) => {
    const wavPath = path.join(temp, "clip.wav");
    await writeFile(wavPath, wavBytes(0.2));
    const chunks = splitAudio(wavPath, temp, 0);
    assert.deepEqual(chunks, [wavPath]);
  });
});
