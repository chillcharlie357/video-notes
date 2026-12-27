import { spawnSync } from "node:child_process";
import path from "node:path";

import type { Settings } from "./config.ts";
import { MediaError } from "./errors.ts";
import { OpenAICompatibleClient } from "./openai-compat.ts";
import { formatTimestamp } from "./subtitles.ts";

export type Logger = (message: string) => void;

export interface AudioChunk {
  path: string;
  startSeconds: number;
}

interface SilenceInterval {
  start: number;
  end: number;
}

const SILENCE_THRESHOLDS_DB = [-30, -25, -20];
const SILENCE_MIN_DURATION_SECONDS = 0.3;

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

function probeDuration(audioPath: string): number | null {
  const probe = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      audioPath,
    ],
    { encoding: "utf8" },
  );
  if (!probe.error && probe.status === 0) {
    const value = Number.parseFloat((probe.stdout ?? "").trim());
    if (Number.isFinite(value) && value > 0) {
      return value;
    }
  }

  const scan = spawnSync("ffmpeg", ["-hide_banner", "-i", audioPath], {
    encoding: "utf8",
  });
  const match = (scan.stderr ?? "").match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) {
    return null;
  }
  const value =
    Number(match[1]) * 3600 + Number(match[2]) * 60 + Number.parseFloat(match[3]!);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function detectSilences(audioPath: string, thresholdDb: number): SilenceInterval[] {
  const result = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-i",
      audioPath,
      "-af",
      `silencedetect=noise=${thresholdDb}dB:d=${SILENCE_MIN_DURATION_SECONDS}`,
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error || result.status !== 0) {
    return [];
  }

  const intervals: SilenceInterval[] = [];
  let pendingStart: number | null = null;
  for (const line of (result.stderr ?? "").split(/\r?\n/)) {
    const startMatch = line.match(/silence_start:\s*(-?[\d.]+)/);
    if (startMatch) {
      const value = Number.parseFloat(startMatch[1]!);
      pendingStart = Number.isFinite(value) ? Math.max(0, value) : null;
      continue;
    }
    const endMatch = line.match(/silence_end:\s*(-?[\d.]+)/);
    if (endMatch && pendingStart !== null) {
      const end = Number.parseFloat(endMatch[1]!);
      if (Number.isFinite(end) && end > pendingStart) {
        intervals.push({ start: pendingStart, end });
      }
      pendingStart = null;
    }
  }
  return intervals;
}

function planCutBoundaries(
  audioPath: string,
  duration: number,
  seconds: number,
): number[] {
  const minTail = Math.min(2, Math.max(0.5, seconds * 0.1));
  const targets: number[] = [];
  for (let target = seconds; target < duration - minTail; target += seconds) {
    targets.push(target);
  }
  if (targets.length === 0) {
    return [];
  }

  const tolerance = Math.min(10, seconds * 0.4, Math.max(2, seconds * 0.25));
  const minGap = Math.min(0.5, seconds * 0.2);
  const boundaries = [...targets];
  const resolved = new Set<number>();

  for (const threshold of SILENCE_THRESHOLDS_DB) {
    if (resolved.size === targets.length) {
      break;
    }
    const silences = detectSilences(audioPath, threshold);
    if (silences.length === 0) {
      continue;
    }
    for (let index = 0; index < targets.length; index += 1) {
      if (resolved.has(index)) {
        continue;
      }
      const target = targets[index]!;
      const previous = index === 0 ? 0 : boundaries[index - 1]!;
      let best: number | null = null;
      let bestDistance = tolerance + Number.EPSILON;
      for (const silence of silences) {
        const midpoint = (silence.start + silence.end) / 2;
        if (midpoint <= previous + minGap || midpoint > duration - minTail) {
          continue;
        }
        const distance = Math.abs(midpoint - target);
        if (distance <= tolerance && distance < bestDistance) {
          best = midpoint;
          bestDistance = distance;
        }
      }
      if (best !== null) {
        boundaries[index] = best;
        resolved.add(index);
      }
    }
  }

  return boundaries.map((value) => Math.round(value * 1000) / 1000);
}

function cutChunk(
  audioPath: string,
  chunkPath: string,
  startSeconds: number,
  endSeconds: number,
): void {
  const result = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      startSeconds.toFixed(3),
      "-i",
      audioPath,
      "-t",
      Math.max(0.05, endSeconds - startSeconds).toFixed(3),
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-b:a",
      "32k",
      chunkPath,
    ],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error) {
    throw new MediaError(`ffmpeg audio split failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim().slice(-1000);
    throw new MediaError(`ffmpeg audio split failed: ${stderr}`);
  }
}

export function splitAudio(
  audioPath: string,
  workdir: string,
  seconds: number,
): AudioChunk[] {
  if (seconds <= 0 || !hasFfmpeg()) {
    return [{ path: audioPath, startSeconds: 0 }];
  }
  const duration = probeDuration(audioPath);
  if (duration === null) {
    throw new MediaError(`could not determine audio duration: ${audioPath}`);
  }
  const boundaries = planCutBoundaries(audioPath, duration, seconds);
  if (boundaries.length === 0) {
    return [{ path: audioPath, startSeconds: 0 }];
  }

  const cutPoints = [...boundaries, duration];
  const chunks: AudioChunk[] = [];
  let startSeconds = 0;
  for (let index = 0; index < cutPoints.length; index += 1) {
    const endSeconds = cutPoints[index]!;
    if (endSeconds - startSeconds < 0.05) {
      continue;
    }
    const chunkPath = path.join(workdir, `chunk-${String(index).padStart(3, "0")}.mp3`);
    cutChunk(audioPath, chunkPath, startSeconds, endSeconds);
    chunks.push({ path: chunkPath, startSeconds });
    startSeconds = endSeconds;
  }
  return chunks.length > 0 ? chunks : [{ path: audioPath, startSeconds: 0 }];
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
    const chunk = chunks[index]!;
    log(
      `transcribing chunk ${index + 1}/${chunks.length} with OpenAI-compatible ` +
        `model ${settings.sttModel}`,
    );
    const text = await client.transcribe(chunk.path, settings.sttModel, { language });
    if (text) {
      const labelled =
        chunks.length > 1 ? `[${formatTimestamp(chunk.startSeconds)}] ${text}` : text;
      texts.push(labelled);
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
