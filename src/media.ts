import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  statSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { Settings } from "./config.ts";
import { MediaError } from "./errors.ts";
import { transcribeAudio, type Logger } from "./stt.ts";
import { parseSubtitleFile } from "./subtitles.ts";

export const DEFAULT_SUB_LANGS =
  "zh-Hans,zh-CN,zh,zh-Hant,zh-TW,ai-zh,en-US,en-GB,en";
const TRANSCRIPT_SUFFIXES = new Set([".txt", ".md", ".srt", ".vtt"]);
const LANGUAGE_ORDER = [
  "zh-hans",
  "zh-cn",
  "zh",
  "zh-hant",
  "zh-tw",
  "ai-zh",
  "en-us",
  "en-gb",
  "en",
];

export interface SourceDocument {
  inputValue: string;
  sourceType: "url" | "transcript_file" | "media_file";
  sourceId: string;
  title: string;
  webpageUrl: string | null;
  uploader: string | null;
  duration: number | null;
  transcript: string;
  transcriptSource: string;
  metadata?: Record<string, unknown>;
}

export interface YtdlpResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type YtdlpRunner = (
  args: string[],
  options?: { check?: boolean },
) => YtdlpResult;

export interface ResolveOptions {
  log?: Logger;
  runYtdlp?: YtdlpRunner;
}

function logIf(log: Logger | undefined, message: string): void {
  if (log) {
    log(message);
  }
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

export function isUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

async function readTextFile(filePath: string): Promise<string> {
  const buffer = await readFile(filePath);
  for (const encoding of ["utf-8", "gb18030"]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(buffer);
    } catch {
      // try the next encoding
    }
  }
  return new TextDecoder("utf-8").decode(buffer);
}

function cookieArgs(settings: Settings): string[] {
  if (settings.cookiesFromBrowser) {
    return ["--cookies-from-browser", settings.cookiesFromBrowser];
  }
  if (settings.cookiesFile) {
    const cookiePath = expandHome(settings.cookiesFile);
    if (!existsSync(cookiePath)) {
      throw new MediaError(`Cookie file does not exist: ${cookiePath}`);
    }
    return ["--cookies", cookiePath];
  }
  return [];
}

export const runYtdlp: YtdlpRunner = (args, options = {}) => {
  const binary = process.env.VIDEO_NOTES_YTDLP?.trim() || "yt-dlp";
  const result = spawnSync(binary, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new MediaError(
        `yt-dlp is not installed or not on PATH (tried "${binary}"). ` +
          "Install it with `brew install yt-dlp` or set VIDEO_NOTES_YTDLP.",
      );
    }
    throw new MediaError(`failed to run yt-dlp: ${result.error.message}`);
  }
  const response: YtdlpResult = {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
  if ((options.check ?? true) && response.status !== 0) {
    const detail = (response.stderr || response.stdout).trim().slice(-1500);
    throw new MediaError(`yt-dlp failed: ${detail}`);
  }
  return response;
};

function parseInfoStdout(stdout: string): Record<string, unknown> {
  const text = stdout.trim();
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to line-by-line parsing
  }
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!.trim();
    if (!line.startsWith("{")) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      continue;
    }
  }
  throw new MediaError("yt-dlp returned metadata that was not valid JSON");
}

function extractInfo(
  url: string,
  settings: Settings,
  runner: YtdlpRunner,
): Record<string, unknown> {
  const args = [
    "-J",
    "--skip-download",
    "--no-playlist",
    "--no-warnings",
    ...cookieArgs(settings),
    "--",
    url,
  ];
  const result = runner(args);
  const info = parseInfoStdout(result.stdout);
  const entries = info.entries;
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
        return entry as Record<string, unknown>;
      }
    }
  }
  return info;
}

export function subtitleLangs(settings: Settings): string {
  if (settings.subLangs) {
    return settings.subLangs;
  }
  const language = settings.language.trim();
  if (!language || language.toLowerCase() === "auto") {
    return DEFAULT_SUB_LANGS;
  }
  return `${language}.*,${language}`;
}

function languageScore(language: string): number {
  const key = language.toLowerCase().replaceAll("_", "-");
  for (let index = 0; index < LANGUAGE_ORDER.length; index += 1) {
    const preferred = LANGUAGE_ORDER[index]!;
    if (key === preferred || key.startsWith(`${preferred}-`)) {
      return index;
    }
  }
  return 999;
}

function subtitleLanguage(filePath: string): string {
  const base = path.basename(filePath, path.extname(filePath));
  const dot = base.indexOf(".");
  return dot === -1 ? "unknown" : base.slice(dot + 1);
}

function subtitleCandidates(workdir: string): string[] {
  const files = readdirSync(workdir)
    .filter((name) => {
      if (!name.startsWith("subtitle")) {
        return false;
      }
      const ext = path.extname(name).toLowerCase();
      return ext === ".vtt" || ext === ".srt";
    })
    .map((name) => path.join(workdir, name));
  return files.sort((a, b) => {
    const scoreDiff = languageScore(subtitleLanguage(a)) - languageScore(subtitleLanguage(b));
    if (scoreDiff !== 0) {
      return scoreDiff;
    }
    return path.basename(a) < path.basename(b) ? -1 : path.basename(a) > path.basename(b) ? 1 : 0;
  });
}

async function trySubtitles(
  url: string,
  workdir: string,
  settings: Settings,
  runner: YtdlpRunner,
  log: Logger | undefined,
): Promise<[string, string] | null> {
  const langs = subtitleLangs(settings);
  const modes: Array<[string, string]> = [
    ["manual", "--write-subs"],
    ["auto", "--write-auto-subs"],
  ];
  for (const [mode, flag] of modes) {
    const args = [
      "--skip-download",
      "--no-playlist",
      "--no-progress",
      "--no-warnings",
      flag,
      "--sub-langs",
      langs,
      "--sub-format",
      "vtt/srt/best",
      "-o",
      path.join(workdir, "subtitle.%(ext)s"),
      ...cookieArgs(settings),
      "--",
      url,
    ];
    const result = runner(args, { check: false });
    for (const candidate of subtitleCandidates(workdir)) {
      const transcript = await parseSubtitleFile(candidate);
      if (transcript.trim()) {
        const language = subtitleLanguage(candidate);
        logIf(log, `using ${mode} subtitles (${language})`);
        return [transcript, `subtitle:${mode}:${language}`];
      }
    }
    if (mode === "manual" && result.status !== 0) {
      logIf(log, "manual subtitle lookup failed; trying automatic captions");
    }
  }
  return null;
}

function hasCommand(binary: string): boolean {
  const result = spawnSync(binary, ["-version"], { encoding: "utf8" });
  return !result.error && result.status === 0;
}

function requireFfmpeg(): void {
  if (!hasCommand("ffmpeg")) {
    throw new MediaError("ffmpeg is required for audio extraction; install it and retry");
  }
}

function toMp3(inputPath: string, outputPath: string): string {
  requireFfmpeg();
  const result = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-b:a",
      "32k",
      outputPath,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim().slice(-1000);
    throw new MediaError(`ffmpeg audio extraction failed: ${stderr}`);
  }
  let size = 0;
  try {
    size = statSync(outputPath).size;
  } catch {
    size = 0;
  }
  if (size === 0) {
    throw new MediaError("ffmpeg did not produce an audio file");
  }
  return outputPath;
}

function downloadAudio(
  url: string,
  workdir: string,
  settings: Settings,
  runner: YtdlpRunner,
  log: Logger | undefined,
): string {
  const template = path.join(workdir, "source-audio.%(ext)s");
  const args = [
    "--no-playlist",
    "--no-progress",
    "--no-warnings",
    "-f",
    "bestaudio/best",
    "-o",
    template,
    ...cookieArgs(settings),
    "--",
    url,
  ];
  logIf(log, "no usable subtitles found; downloading audio only");
  runner(args);
  const candidates = readdirSync(workdir)
    .filter((name) => name.startsWith("source-audio."))
    .filter((name) => !name.endsWith(".part") && !name.endsWith(".ytdl") && !name.endsWith(".temp"))
    .map((name) => path.join(workdir, name))
    .filter((filePath) => {
      try {
        if (!statSync(filePath).isFile()) {
          return false;
        }
      } catch {
        return false;
      }
      const ext = path.extname(filePath).toLowerCase();
      return ext !== ".json" && ext !== ".vtt" && ext !== ".srt";
    });
  if (candidates.length === 0) {
    throw new MediaError("yt-dlp finished without an audio file");
  }
  const downloaded = candidates.sort((a, b) => statSync(b).size - statSync(a).size)[0]!;
  return toMp3(downloaded, path.join(workdir, "audio.mp3"));
}

function probeDuration(filePath: string): number | null {
  if (!hasCommand("ffprobe")) {
    return null;
  }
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
  if (result.status !== 0) {
    return null;
  }
  const duration = Number.parseFloat((result.stdout ?? "").trim());
  return Number.isFinite(duration) ? duration : null;
}

function checkDuration(duration: number | null, settings: Settings): void {
  if (
    duration !== null &&
    settings.maxDurationMinutes > 0 &&
    duration > settings.maxDurationMinutes * 60
  ) {
    throw new MediaError(
      `source duration ${duration.toFixed(1)}s exceeds --max-duration-minutes ` +
        `${settings.maxDurationMinutes}`,
    );
  }
}

function sha1Short(value: string): string {
  return createHash("sha1").update(value, "utf8").digest("hex").slice(0, 8);
}

async function resolveUrl(
  url: string,
  workdir: string,
  settings: Settings,
  runner: YtdlpRunner,
  log: Logger | undefined,
): Promise<SourceDocument> {
  logIf(log, "resolving metadata with yt-dlp");
  const info = extractInfo(url, settings, runner);
  const durationValue = info.duration;
  const duration =
    typeof durationValue === "number" && Number.isFinite(durationValue)
      ? durationValue
      : null;
  checkDuration(duration, settings);
  const title = String(info.title ?? info.id ?? url).trim();
  const sourceId = String(info.id ?? sha1Short(url));
  const webpageUrl = String(info.webpage_url ?? url);
  const uploaderValue = info.uploader ?? info.channel;
  const uploader = uploaderValue ? String(uploaderValue) : null;

  let transcript: string;
  let transcriptSource: string;
  const subtitles = await trySubtitles(url, workdir, settings, runner, log);
  if (subtitles) {
    [transcript, transcriptSource] = subtitles;
  } else {
    if (settings.sttBackend === "none") {
      throw new MediaError("no usable subtitles were found and speech-to-text is disabled");
    }
    const audioPath = downloadAudio(url, workdir, settings, runner, log);
    [transcript, transcriptSource] = await transcribeAudio(
      audioPath,
      workdir,
      settings,
      log ?? (() => {}),
    );
  }

  return {
    inputValue: url,
    sourceType: "url",
    sourceId,
    title,
    webpageUrl,
    uploader,
    duration,
    transcript: transcript.trim(),
    transcriptSource,
    metadata: {
      extractor: info.extractor_key ?? info.extractor ?? null,
      description: info.description ?? null,
    },
  };
}

async function resolveTranscriptFile(filePath: string): Promise<SourceDocument> {
  const suffix = path.extname(filePath).toLowerCase();
  const raw = await readTextFile(filePath);
  let transcript: string;
  let source: string;
  if (suffix === ".srt" || suffix === ".vtt") {
    transcript = await parseSubtitleFile(filePath);
    source = `file:${suffix}`;
  } else {
    transcript = raw.trim();
    source = `file:${suffix || ".txt"}`;
  }
  if (!transcript.trim()) {
    throw new MediaError(`transcript file is empty: ${filePath}`);
  }
  const resolved = path.resolve(filePath);
  const digest = sha1Short(resolved);
  const title = path.basename(filePath, path.extname(filePath));
  return {
    inputValue: filePath,
    sourceType: "transcript_file",
    sourceId: `${title}-${digest}`,
    title,
    webpageUrl: null,
    uploader: null,
    duration: null,
    transcript: transcript.trim(),
    transcriptSource: source,
  };
}

async function resolveMediaFile(
  filePath: string,
  workdir: string,
  settings: Settings,
  log: Logger | undefined,
): Promise<SourceDocument> {
  if (settings.sttBackend === "none") {
    throw new MediaError("speech-to-text is disabled; pass a transcript file instead");
  }
  const duration = probeDuration(filePath);
  checkDuration(duration, settings);
  const audioPath = toMp3(filePath, path.join(workdir, "audio.mp3"));
  const [transcript, transcriptSource] = await transcribeAudio(
    audioPath,
    workdir,
    settings,
    log ?? (() => {}),
  );
  const resolved = path.resolve(filePath);
  const digest = sha1Short(resolved);
  const title = path.basename(filePath, path.extname(filePath));
  return {
    inputValue: filePath,
    sourceType: "media_file",
    sourceId: `${title}-${digest}`,
    title,
    webpageUrl: null,
    uploader: null,
    duration,
    transcript: transcript.trim(),
    transcriptSource,
  };
}

export async function resolveSource(
  inputValue: string,
  workdir: string,
  settings: Settings,
  options: ResolveOptions = {},
): Promise<SourceDocument> {
  const value = inputValue.trim();
  if (!value) {
    throw new MediaError("input must be a URL or a local file path");
  }
  const runner = options.runYtdlp ?? runYtdlp;
  if (isUrl(value)) {
    return resolveUrl(value, workdir, settings, runner, options.log);
  }

  const filePath = expandHome(value);
  if (!existsSync(filePath)) {
    throw new MediaError(`local input does not exist: ${filePath}`);
  }
  if (!statSync(filePath).isFile()) {
    throw new MediaError(`local input is not a file: ${filePath}`);
  }
  if (TRANSCRIPT_SUFFIXES.has(path.extname(filePath).toLowerCase())) {
    return resolveTranscriptFile(filePath);
  }
  return resolveMediaFile(filePath, workdir, settings, options.log);
}
