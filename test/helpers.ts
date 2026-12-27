import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { Settings } from "../src/config.ts";

export function wavBytes(seconds = 0.3, rate = 16000): Buffer {
  const samples = Math.floor(rate * seconds);
  const dataSize = samples * 2;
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
  return buffer;
}

export async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "video-notes-test-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function hasCommand(name: string): boolean {
  const result = spawnSync(name, ["-version"], { encoding: "utf8" });
  return !result.error && result.status === 0;
}

export function fixturePath(name: string): string {
  return path.join(import.meta.dirname, "fixtures", name);
}

export async function withEnv<T>(
  env: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const key of Object.keys(process.env)) {
    if (
      key.startsWith("OPENAI_") ||
      key.startsWith("VIDEO_NOTES_")
    ) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("OPENAI_") || key.startsWith("VIDEO_NOTES_")) {
        delete process.env[key];
      }
    }
    for (const [key, value] of saved) {
      if (value !== undefined) {
        process.env[key] = value;
      }
    }
  }
}

export function baseSettings(overrides: Partial<Settings> = {}): Settings {
  const baseUrl = overrides.baseUrl ?? "http://127.0.0.1:1/v1";
  const settings: Settings = {
    baseUrl,
    apiKey: null,
    model: "mock-chat",
    timeout: 10,
    language: "auto",
    subLangs: null,
    cookiesFromBrowser: null,
    cookiesFile: null,
    sttBackend: "auto",
    sttBaseUrl: baseUrl,
    sttApiKey: null,
    sttModel: null,
    sttChunkSeconds: 100,
    maxDurationMinutes: 0,
    maxTranscriptChars: 30000,
    temperature: 0.2,
    noteLanguage: "zh",
    prompt: null,
    ...overrides,
  };
  if (overrides.sttBaseUrl === undefined && overrides.baseUrl !== undefined) {
    settings.sttBaseUrl = overrides.baseUrl;
  }
  return settings;
}
