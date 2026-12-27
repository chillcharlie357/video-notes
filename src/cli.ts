import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { resolveSettings } from "./config.ts";
import { VideoNotesError } from "./errors.ts";
import { OpenAICompatibleClient } from "./openai-compat.ts";
import { runPipeline } from "./pipeline.ts";
import { VERSION } from "./version.ts";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

type OptionType = "string" | "number" | "boolean";

interface OptionSpec {
  type: OptionType;
  short?: string;
}

type OptionValues = Record<string, string | number | boolean | undefined>;

interface ParsedOptions {
  values: OptionValues;
  positionals: string[];
}

class UsageError extends Error {}

function parseNumberArg(name: string, raw: string): number {
  const parsed = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(parsed)) {
    throw new UsageError(`argument --${name}: invalid number: ${raw}`);
  }
  return parsed;
}

function parseOptions(argv: string[], specs: Record<string, OptionSpec>): ParsedOptions {
  const values: OptionValues = {};
  const positionals: string[] = [];
  const shortNames: Record<string, string> = {};
  for (const [name, spec] of Object.entries(specs)) {
    if (spec.short) {
      shortNames[spec.short] = name;
    }
  }

  let index = 0;
  while (index < argv.length) {
    const arg = argv[index]!;
    index += 1;
    if (arg === "--") {
      positionals.push(...argv.slice(index));
      break;
    }
    if (arg.startsWith("--") && arg.length > 2) {
      const equals = arg.indexOf("=");
      const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
      const spec = specs[name];
      if (!spec) {
        throw new UsageError(`unrecognized argument: --${name}`);
      }
      if (spec.type === "boolean") {
        if (equals !== -1) {
          throw new UsageError(`argument --${name}: does not take a value`);
        }
        values[name] = true;
        continue;
      }
      let raw: string;
      if (equals !== -1) {
        raw = arg.slice(equals + 1);
      } else {
        if (index >= argv.length) {
          throw new UsageError(`argument --${name}: expected one argument`);
        }
        raw = argv[index]!;
        index += 1;
      }
      values[name] = spec.type === "number" ? parseNumberArg(name, raw) : raw;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const chars = arg.slice(1);
      let cursor = 0;
      while (cursor < chars.length) {
        const ch = chars[cursor]!;
        const name = shortNames[ch];
        if (!name) {
          throw new UsageError(`unrecognized argument: -${ch}`);
        }
        const spec = specs[name]!;
        if (spec.type === "boolean") {
          values[name] = true;
          cursor += 1;
          continue;
        }
        let raw: string;
        if (cursor + 1 < chars.length) {
          raw = chars.slice(cursor + 1);
        } else {
          if (index >= argv.length) {
            throw new UsageError(`argument -${ch}: expected one argument`);
          }
          raw = argv[index]!;
          index += 1;
        }
        values[name] = spec.type === "number" ? parseNumberArg(name, raw) : raw;
        cursor = chars.length;
      }
      continue;
    }
    positionals.push(arg);
  }
  return { values, positionals };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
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

async function readPromptFile(filePath: string): Promise<string> {
  const expanded = expandHome(filePath);
  try {
    return (await readFile(expanded, "utf8")).trim();
  } catch (error) {
    throw new VideoNotesError(`cannot read prompt file ${expanded}: ${errorMessage(error)}`);
  }
}

function makeLogger(quiet: boolean, io: CliIo): (message: string) => void {
  return (message: string) => {
    if (!quiet) {
      io.stderr(`[video-notes] ${message}\n`);
    }
  };
}

const TOP_HELP = `usage: video-notes [-h] [--version] {run,models,doctor} ...

把视频/音频链接或本地文件转成 Markdown/HTML 笔记。

commands:
  run      turn a URL, local media file, or transcript file into notes
  models   list models exposed by the gateway
  doctor   check local tools and gateway configuration

options:
  -h, --help     show this help message and exit
  --version      show program's version number and exit
`;

const RUN_HELP = `usage: video-notes run [-h] [-o OUTPUT_DIR] [--format {md,html,both}] [--model MODEL]
                        [--base-url BASE_URL] [--api-key API_KEY] [--timeout TIMEOUT]
                        [--language LANGUAGE] [--note-language NOTE_LANGUAGE]
                        [--sub-langs SUB_LANGS] [--cookies-from-browser BROWSER]
                        [--cookies-file FILE] [--stt-backend {auto,openai,none}]
                        [--stt-model STT_MODEL] [--stt-base-url URL] [--stt-api-key KEY]
                        [--stt-chunk-seconds SECONDS] [--max-duration-minutes MINUTES]
                        [--max-transcript-chars CHARS] [--temperature TEMPERATURE]
                        [--prompt PROMPT | --prompt-file FILE] [--json] [-q]
                        input

把视频/音频链接、本地媒体文件或字幕/转写文件整理成 Markdown/HTML 笔记。

options:
  -h, --help                     show this help message and exit
  -o, --output-dir OUTPUT_DIR    output directory (default: notes)
  --format {md,html,both}        output format (default: both)
  --model MODEL                  chat model ID (or VIDEO_NOTES_MODEL / OPENAI_MODEL)
  --base-url BASE_URL            OpenAI-compatible API root (or VIDEO_NOTES_BASE_URL / OPENAI_BASE_URL)
  --api-key API_KEY              API key (or VIDEO_NOTES_API_KEY / OPENAI_API_KEY)
  --timeout TIMEOUT              per-request timeout in seconds (default: 300)
  --language LANGUAGE            audio language (default: auto)
  --note-language NOTE_LANGUAGE  note language (default: zh)
  --sub-langs SUB_LANGS          yt-dlp subtitle languages, e.g. zh-Hans,en
  --cookies-from-browser BROWSER read cookies from a browser, e.g. chrome
  --cookies-file FILE            Netscape-format cookie file
  --stt-backend {auto,openai,none}
                                 speech-to-text backend (default: auto)
  --stt-model STT_MODEL          OpenAI-compatible /audio/transcriptions model ID
  --stt-base-url URL             STT API root (default: reuse --base-url)
  --stt-api-key KEY              STT API key (default: reuse --api-key)
  --stt-chunk-seconds SECONDS    cloud STT chunk length; 0 disables splitting (default: 100)
  --max-duration-minutes MINUTES duration limit; 0 means unlimited (default: 0)
  --max-transcript-chars CHARS   split long transcripts above this size (default: 30000)
  --temperature TEMPERATURE      summary temperature (default: 0.2)
  --prompt PROMPT                extra instructions appended to the default prompt
  --prompt-file FILE             read extra instructions from a file
  --json                         print machine-readable JSON to stdout
  -q, --quiet                    suppress progress logs
`;

const MODELS_HELP = `usage: video-notes models [-h] [--base-url BASE_URL] [--api-key API_KEY]
                         [--timeout TIMEOUT] [--kind KIND] [--json]

列出网关中的模型。

options:
  -h, --help               show this help message and exit
  --base-url BASE_URL      OpenAI-compatible API root
  --api-key API_KEY        API key
  --timeout TIMEOUT        HTTP timeout in seconds (default: 60)
  --kind KIND              optional model kind filter, e.g. transcription
  --json                   print JSON
`;

const DOCTOR_HELP = `usage: video-notes doctor [-h] [--base-url BASE_URL] [--api-key API_KEY]
                         [--model MODEL] [--timeout TIMEOUT] [--check-api] [--json]

检查本地依赖和模型网关配置。

options:
  -h, --help            show this help message and exit
  --base-url BASE_URL   OpenAI-compatible API root
  --api-key API_KEY     API key
  --model MODEL         model ID to verify
  --timeout TIMEOUT     HTTP timeout in seconds (default: 30)
  --check-api           also request GET /models to verify the gateway
  --json                print JSON
`;

const RUN_OPTIONS: Record<string, OptionSpec> = {
  "output-dir": { type: "string", short: "o" },
  format: { type: "string" },
  model: { type: "string" },
  "base-url": { type: "string" },
  "api-key": { type: "string" },
  timeout: { type: "number" },
  language: { type: "string" },
  "note-language": { type: "string" },
  "sub-langs": { type: "string" },
  "cookies-from-browser": { type: "string" },
  "cookies-file": { type: "string" },
  "stt-backend": { type: "string" },
  "stt-model": { type: "string" },
  "stt-base-url": { type: "string" },
  "stt-api-key": { type: "string" },
  "stt-chunk-seconds": { type: "number" },
  "max-duration-minutes": { type: "number" },
  "max-transcript-chars": { type: "number" },
  temperature: { type: "number" },
  prompt: { type: "string" },
  "prompt-file": { type: "string" },
  json: { type: "boolean" },
  quiet: { type: "boolean", short: "q" },
  help: { type: "boolean", short: "h" },
};

const MODELS_OPTIONS: Record<string, OptionSpec> = {
  "base-url": { type: "string" },
  "api-key": { type: "string" },
  timeout: { type: "number" },
  kind: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
};

const DOCTOR_OPTIONS: Record<string, OptionSpec> = {
  "base-url": { type: "string" },
  "api-key": { type: "string" },
  model: { type: "string" },
  timeout: { type: "number" },
  "check-api": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
};

async function cmdRun(argv: string[], io: CliIo): Promise<number> {
  let parsed: ParsedOptions;
  try {
    parsed = parseOptions(argv, RUN_OPTIONS);
  } catch (error) {
    io.stderr(`video-notes run: error: ${errorMessage(error)}\n`);
    return 2;
  }
  if (parsed.values.help === true) {
    io.stdout(RUN_HELP);
    return 0;
  }
  const json = parsed.values.json === true;
  const quiet = parsed.values.quiet === true;
  try {
    if (parsed.positionals.length === 0) {
      throw new UsageError("the following arguments are required: input");
    }
    if (parsed.positionals.length > 1) {
      throw new UsageError(`unrecognized arguments: ${parsed.positionals.slice(1).join(" ")}`);
    }
    const input = parsed.positionals[0]!;
    const format = (parsed.values.format as string | undefined) ?? "both";
    if (!["md", "html", "both"].includes(format)) {
      throw new UsageError(
        `argument --format: invalid choice: '${format}' (choose from 'md', 'html', 'both')`,
      );
    }
    const sttBackend = (parsed.values["stt-backend"] as string | undefined) ?? "auto";
    if (!["auto", "openai", "none"].includes(sttBackend)) {
      throw new UsageError(
        `argument --stt-backend: invalid choice: '${sttBackend}' (choose from 'auto', 'openai', 'none')`,
      );
    }
    let prompt = parsed.values.prompt as string | undefined;
    const promptFile = parsed.values["prompt-file"] as string | undefined;
    if (prompt && promptFile) {
      throw new VideoNotesError("use either --prompt or --prompt-file, not both");
    }
    if (promptFile) {
      prompt = await readPromptFile(promptFile);
    }
    const outputDir = (parsed.values["output-dir"] as string | undefined) ?? "notes";
    const args = {
      base_url: parsed.values["base-url"],
      api_key: parsed.values["api-key"],
      model: parsed.values.model,
      timeout: parsed.values.timeout,
      language: parsed.values.language,
      note_language: parsed.values["note-language"],
      sub_langs: parsed.values["sub-langs"],
      cookies_from_browser: parsed.values["cookies-from-browser"],
      cookies_file: parsed.values["cookies-file"],
      stt_backend: sttBackend,
      stt_model: parsed.values["stt-model"],
      stt_base_url: parsed.values["stt-base-url"],
      stt_api_key: parsed.values["stt-api-key"],
      stt_chunk_seconds: parsed.values["stt-chunk-seconds"],
      max_duration_minutes: parsed.values["max-duration-minutes"],
      max_transcript_chars: parsed.values["max-transcript-chars"],
      temperature: parsed.values.temperature,
      prompt,
    };
    const settings = resolveSettings(args);
    const result = await runPipeline(input, {
      settings,
      outputDir,
      formats: format,
      log: makeLogger(quiet, io),
    });
    if (json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      io.stdout(`完成: ${result.title}\n`);
      if (result.files.markdown) {
        io.stdout(`Markdown: ${result.files.markdown}\n`);
      }
      if (result.files.html) {
        io.stdout(`HTML:     ${result.files.html}\n`);
      }
      if (result.files.transcript) {
        io.stdout(`转写稿:   ${result.files.transcript}\n`);
      }
      io.stdout(`模型:     ${result.model}\n`);
      io.stdout(`耗时:     ${result.elapsed_seconds}s\n`);
    }
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`video-notes run: error: ${error.message}\n`);
      return 2;
    }
    const message = errorMessage(error);
    if (json) {
      io.stdout(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    } else {
      io.stderr(`error: ${message}\n`);
    }
    return 1;
  }
}

async function cmdModels(argv: string[], io: CliIo): Promise<number> {
  let parsed: ParsedOptions;
  try {
    parsed = parseOptions(argv, MODELS_OPTIONS);
  } catch (error) {
    io.stderr(`video-notes models: error: ${errorMessage(error)}\n`);
    return 2;
  }
  if (parsed.values.help === true) {
    io.stdout(MODELS_HELP);
    return 0;
  }
  const json = parsed.values.json === true;
  try {
    if (parsed.positionals.length > 0) {
      throw new UsageError(`unrecognized arguments: ${parsed.positionals.join(" ")}`);
    }
    const kind = parsed.values.kind as string | undefined;
    if (kind !== undefined && !kind.trim()) {
      throw new UsageError("argument --kind: expected a non-empty value");
    }
    const settings = resolveSettings({
      base_url: parsed.values["base-url"],
      api_key: parsed.values["api-key"],
      timeout: parsed.values.timeout ?? 60,
    });
    const client = new OpenAICompatibleClient(settings.baseUrl, {
      apiKey: settings.apiKey,
      timeout: settings.timeout,
      maxRetries: 0,
    });
    const modelIds = await client.listModels(kind);
    if (json) {
      io.stdout(
        `${JSON.stringify(
          { ok: true, base_url: settings.baseUrl, models: modelIds },
          null,
          2,
        )}\n`,
      );
    } else {
      io.stdout(`Gateway: ${settings.baseUrl}\n`);
      if (modelIds.length === 0) {
        io.stdout("No models returned.\n");
      }
      for (const modelId of modelIds) {
        io.stdout(`${modelId}\n`);
      }
    }
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`video-notes models: error: ${error.message}\n`);
      return 2;
    }
    const message = errorMessage(error);
    if (json) {
      io.stdout(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    } else {
      io.stderr(`error: ${message}\n`);
    }
    return 1;
  }
}

interface DoctorCheck {
  name: string;
  ok: boolean;
  required: boolean;
  detail: string;
}

function nodeVersionOk(): boolean {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 18);
}

function cmdDoctor(argv: string[], io: CliIo): Promise<number> {
  return (async () => {
    let parsed: ParsedOptions;
    try {
      parsed = parseOptions(argv, DOCTOR_OPTIONS);
    } catch (error) {
      io.stderr(`video-notes doctor: error: ${errorMessage(error)}\n`);
      return 2;
    }
    if (parsed.values.help === true) {
      io.stdout(DOCTOR_HELP);
      return 0;
    }
    const json = parsed.values.json === true;
    try {
      if (parsed.positionals.length > 0) {
        throw new UsageError(`unrecognized arguments: ${parsed.positionals.join(" ")}`);
      }
      const settings = resolveSettings({
        base_url: parsed.values["base-url"],
        api_key: parsed.values["api-key"],
        model: parsed.values.model,
        timeout: parsed.values.timeout ?? 30,
      });
      const checks: DoctorCheck[] = [];
      const add = (
        name: string,
        ok: boolean,
        detail: string,
        required = true,
      ): void => {
        checks.push({ name, ok, required, detail });
      };

      add("node", nodeVersionOk(), process.versions.node);

      const ytdlpBinary = process.env.VIDEO_NOTES_YTDLP?.trim() || "yt-dlp";
      const ytdlp = spawnSync(ytdlpBinary, ["--version"], { encoding: "utf8" });
      const ytdlpOk = !ytdlp.error && ytdlp.status === 0;
      add(
        "yt-dlp",
        ytdlpOk,
        ytdlpOk
          ? (ytdlp.stdout ?? "").trim().split("\n")[0] || "ok"
          : "not installed (brew install yt-dlp)",
      );

      const ffmpeg = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
      const ffmpegOk = !ffmpeg.error && ffmpeg.status === 0;
      const ffmpegFirstLine = ((ffmpeg.stdout || ffmpeg.stderr) ?? "").split("\n")[0]?.trim();
      add("ffmpeg", ffmpegOk, ffmpegOk ? ffmpegFirstLine || "ok" : "not found");

      add("OPENAI_BASE_URL/base_url", Boolean(settings.baseUrl), settings.baseUrl);
      add(
        "api_key",
        Boolean(settings.apiKey),
        settings.apiKey ? "set" : "not set (ok for gateways without auth)",
        false,
      );
      add(
        "model",
        Boolean(settings.model),
        settings.model ?? "not set; pass --model or export VIDEO_NOTES_MODEL",
        false,
      );
      if (settings.sttModel) {
        add("stt_model", true, `${settings.sttModel} via ${settings.sttBaseUrl}`);
      }

      if (parsed.values["check-api"] === true) {
        try {
          const client = new OpenAICompatibleClient(settings.baseUrl, {
            apiKey: settings.apiKey,
            timeout: settings.timeout,
            maxRetries: 0,
          });
          const modelIds = await client.listModels();
          let detail = `reachable; ${modelIds.length} model(s) returned`;
          let gatewayOk = true;
          if (settings.model) {
            const found = modelIds.includes(settings.model);
            detail += `; configured model ${found ? "found" : "NOT found"}`;
            if (modelIds.length > 0 && !found) {
              gatewayOk = false;
            }
          }
          add("gateway", gatewayOk, detail);
        } catch (error) {
          add("gateway", false, errorMessage(error));
        }
      }

      const ok = checks.every((check) => !check.required || check.ok);
      if (json) {
        io.stdout(`${JSON.stringify({ ok, checks }, null, 2)}\n`);
      } else {
        for (const check of checks) {
          const marker = check.ok ? "OK" : check.required ? "FAIL" : "WARN";
          io.stdout(`[${marker.padEnd(4)}] ${check.name}: ${check.detail}\n`);
        }
      }
      return ok ? 0 : 1;
    } catch (error) {
      if (error instanceof UsageError) {
        io.stderr(`video-notes doctor: error: ${error.message}\n`);
        return 2;
      }
      const message = errorMessage(error);
      if (json) {
        io.stdout(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
      } else {
        io.stderr(`error: ${message}\n`);
      }
      return 1;
    }
  })();
}

export async function main(
  argv: string[] = process.argv.slice(2),
  io: CliIo = defaultIo,
): Promise<number> {
  if (argv.length === 0) {
    io.stderr("usage: video-notes [-h] [--version] {run,models,doctor} ...\n");
    return 2;
  }
  const [command, ...rest] = argv;
  if (command === "--version" || command === "-V") {
    io.stdout(`video-notes ${VERSION}\n`);
    return 0;
  }
  if (command === "--help" || command === "-h") {
    io.stdout(TOP_HELP);
    return 0;
  }
  if (command === "run") {
    return cmdRun(rest, io);
  }
  if (command === "models") {
    return cmdModels(rest, io);
  }
  if (command === "doctor") {
    return cmdDoctor(rest, io);
  }
  io.stderr(`video-notes: error: unknown command: ${command}\n`);
  return 2;
}
