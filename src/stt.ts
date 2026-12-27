import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";

import type { Settings } from "./config.ts";
import { MediaError } from "./errors.ts";
import { OpenAICompatibleClient } from "./openai-compat.ts";

export type Logger = (message: string) => void;

export function normalizeSttLanguage(language: string): string | null {
  if (!language || language.trim().toLowerCase() === "auto") {
    return null;
  }
  const part = language
    .trim()
    .replaceAll("_", "-")
    .split("-")[0];
  return part ? part : null;
}

function hasFfmpeg(): boolean {
  const result = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
  return !result.error && result.status === 0;
}

export function splitAudio(
  audioPath: string,
  workdir: string,
  seconds: number,
): string[] {
  if (seconds <= 0 || !hasFfmpeg()) {
    return [audioPath];
  }
  const pattern = path.join(workdir, "chunk-%03d.mp3");
  const result = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      audioPath,
      "-f",
      "segment",
      "-segment_time",
      String(seconds),
      "-reset_timestamps",
      "1",
      "-c",
      "copy",
      pattern,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim().slice(-1000);
    throw new MediaError(`ffmpeg audio split failed: ${stderr}`);
  }
  const chunks = readdirSync(workdir)
    .filter((name) => name.startsWith("chunk-") && name.endsWith(".mp3"))
    .sort()
    .map((name) => path.join(workdir, name));
  return chunks.length > 0 ? chunks : [audioPath];
}

async function transcribeOpenAiCompatible(
  audioPath: string,
  workdir: string,
  settings: Settings,
  log: Logger,
): Promise<[string, string]> {
  if (!settings.sttModel) {
    throw new MediaError(
      "No STT model configured. Pass --stt-model or export VIDEO_NOTES_STT_MODEL.",
    );
  }
  const client = new OpenAICompatibleClient(settings.sttBaseUrl || settings.baseUrl, {
    apiKey: settings.sttApiKey || settings.apiKey,
    timeout: settings.timeout,
  });
  const chunks = splitAudio(audioPath, workdir, settings.sttChunkSeconds);
  const texts: string[] = [];
  const language = normalizeSttLanguage(settings.language);
  for (let index = 0; index < chunks.length; index += 1) {
    log(
      `transcribing chunk ${index + 1}/${chunks.length} with OpenAI-compatible ` +
        `model ${settings.sttModel}`,
    );
    const text = await client.transcribe(chunks[index]!, settings.sttModel, { language });
    if (text) {
      texts.push(text);
    }
  }
  const transcript = texts.join("\n\n").trim();
  if (!transcript) {
    throw new MediaError(
      "speech-to-text returned an empty transcript; if the audio contains speech, " +
        "try a smaller --stt-chunk-seconds (e.g. 60) or another --stt-model",
    );
  }
  return [transcript, `openai:${settings.sttModel}`];
}

export async function transcribeAudio(
  audioPath: string,
  workdir: string,
  settings: Settings,
  log: Logger,
): Promise<[string, string]> {
  let backend = settings.sttBackend;
  if (backend === "auto") {
    if (settings.sttModel) {
      backend = "openai";
    } else {
      throw new MediaError(
        "No transcription backend is available. Pass --stt-model or export " +
          "VIDEO_NOTES_STT_MODEL (for Magpie: e.g. codex/codex-transcribe).",
      );
    }
  }
  if (backend === "none") {
    throw new MediaError("speech-to-text is disabled");
  }
  if (backend === "openai") {
    return transcribeOpenAiCompatible(audioPath, workdir, settings, log);
  }
  throw new MediaError(`unknown STT backend: ${String(backend)}`);
}
