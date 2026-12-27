import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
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
    assert.deepEqual(chunks, [{ path: wavPath, startSeconds: 0 }]);
  });
});

interface Utterance {
  start: number;
  end: number;
  freq: number;
  word: string;
}

function toneWavBytes(utterances: Utterance[], totalSeconds: number, rate = 16000): Buffer {
  const totalSamples = Math.floor(rate * totalSeconds);
  const dataSize = totalSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  for (const utterance of utterances) {
    const from = Math.floor(utterance.start * rate);
    const to = Math.min(totalSamples, Math.floor(utterance.end * rate));
    for (let index = from; index < to; index += 1) {
      const t = index / rate;
      const sample = Math.round(Math.sin(2 * Math.PI * utterance.freq * t) * 0.4 * 32767);
      buffer.writeInt16LE(sample, 44 + index * 2);
    }
  }
  return buffer;
}

function ffprobeDuration(filePath: string): number {
  const result = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      filePath,
    ],
    { encoding: "utf8" },
  );
  return Number.parseFloat((result.stdout ?? "").trim());
}

function extractUploadedFile(body: Buffer): Buffer | null {
  const boundaryEnd = body.indexOf("\r\n");
  if (boundaryEnd === -1) {
    return null;
  }
  const boundary = body.subarray(0, boundaryEnd).toString("latin1");
  const filenameAt = body.indexOf('filename="');
  if (filenameAt === -1) {
    return null;
  }
  const dataStart = body.indexOf("\r\n\r\n", filenameAt);
  if (dataStart === -1) {
    return null;
  }
  const end = body.indexOf(`\r\n${boundary}`, dataStart + 4);
  if (end === -1) {
    return null;
  }
  return body.subarray(dataStart + 4, end);
}

test(
  "stt chunk boundaries land in pauses so words are not cut in half",
  { skip: !hasCommand("ffmpeg") || !hasCommand("ffprobe") },
  async () => {
    await withTempDir(async (temp) => {
      const utterances: Utterance[] = [
        { start: 0.5, end: 10.6, freq: 440, word: "苹果" },
        { start: 11.6, end: 21.5, freq: 550, word: "香蕉" },
        { start: 22.5, end: 31.0, freq: 660, word: "橘子" },
        { start: 32.0, end: 33.5, freq: 770, word: "西瓜" },
      ];
      const wavPath = path.join(temp, "speech.wav");
      const mp3Path = path.join(temp, "speech.mp3");
      writeFileSync(wavPath, toneWavBytes(utterances, 34));
      const encode = spawnSync(
        "ffmpeg",
        ["-y", "-hide_banner", "-loglevel", "error", "-i", wavPath, "-ac", "1", "-ar", "16000", "-b:a", "32k", mp3Path],
        { encoding: "utf8" },
      );
      assert.equal(encode.status, 0, encode.stderr);

      const gateway = new MockGateway();
      await gateway.start();
      try {
        let offset = 0;
        let uploadIndex = 0;
        gateway.transcribeReply = (body) => {
          const file = extractUploadedFile(body);
          assert.ok(file, "uploaded chunk should be present in multipart body");
          uploadIndex += 1;
          const uploadedPath = path.join(temp, `upload-${uploadIndex}.mp3`);
          writeFileSync(uploadedPath, file);
          const duration = ffprobeDuration(uploadedPath);
          const chunkStart = offset;
          const chunkEnd = offset + duration;
          offset = chunkEnd;
          const pieces: string[] = [];
          for (const utterance of utterances) {
            const overlap =
              Math.min(utterance.end, chunkEnd) - Math.max(utterance.start, chunkStart);
            if (overlap <= 0.2) {
              continue;
            }
            const whole =
              utterance.start >= chunkStart + 0.25 && utterance.end <= chunkEnd - 0.25;
            pieces.push(whole ? utterance.word : utterance.word.slice(0, 1));
          }
          return pieces.join("");
        };
        const settings = baseSettings({
          baseUrl: gateway.baseUrl,
          apiKey: "magpie",
          sttModel: "mock-stt",
          sttChunkSeconds: 10,
        });
        const [transcript] = await transcribeAudio(mp3Path, temp, settings, () => {});
        assert.equal(
          transcript,
          "[00:00] 苹果\n\n[00:11] 香蕉\n\n[00:22] 橘子\n\n[00:31] 西瓜",
        );
      } finally {
        await gateway.close();
      }
    });
  },
);
