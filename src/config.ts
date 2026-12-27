export type SttBackend = "auto" | "openai" | "none";

export interface Settings {
  baseUrl: string;
  apiKey: string | null;
  model: string | null;
  timeout: number;
  language: string;
  subLangs: string | null;
  cookiesFromBrowser: string | null;
  cookiesFile: string | null;
  sttBackend: SttBackend;
  sttBaseUrl: string;
  sttApiKey: string | null;
  sttModel: string | null;
  sttChunkSeconds: number;
  maxDurationMinutes: number;
  maxTranscriptChars: number;
  temperature: number;
  noteLanguage: string;
  prompt: string | null;
}

type Env = Record<string, string | undefined>;

export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function envValue(env: Env, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) {
      return value;
    }
  }
  return undefined;
}

function argString(args: object, name: string): string | undefined {
  const value = (args as Record<string, unknown>)[name];
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function argNumber(args: object, name: string, fallback: number): number {
  const value = (args as Record<string, unknown>)[name];
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

export function resolveSettings(
  args: object = {},
  env: Env = process.env,
): Settings {
  const baseUrl = normalizeBaseUrl(
    argString(args, "base_url") ??
      envValue(env, "VIDEO_NOTES_BASE_URL", "OPENAI_BASE_URL") ??
      "https://api.openai.com/v1",
  );
  const apiKey =
    argString(args, "api_key") ??
    envValue(env, "VIDEO_NOTES_API_KEY", "OPENAI_API_KEY") ??
    null;
  const model =
    argString(args, "model") ??
    envValue(env, "VIDEO_NOTES_MODEL", "OPENAI_MODEL") ??
    null;
  const sttBaseUrl = normalizeBaseUrl(
    argString(args, "stt_base_url") ??
      envValue(env, "VIDEO_NOTES_STT_BASE_URL") ??
      baseUrl,
  );
  const sttApiKey =
    argString(args, "stt_api_key") ??
    envValue(env, "VIDEO_NOTES_STT_API_KEY") ??
    apiKey;
  const sttModel =
    argString(args, "stt_model") ??
    envValue(env, "VIDEO_NOTES_STT_MODEL", "OPENAI_STT_MODEL") ??
    null;

  const timeoutRaw = argNumber(args, "timeout", 300);
  const maxTranscriptRaw = argNumber(args, "max_transcript_chars", 30000);
  const maxDurationRaw = argNumber(args, "max_duration_minutes", 0);

  return {
    baseUrl,
    apiKey,
    model,
    timeout: timeoutRaw || 300,
    language:
      argString(args, "language") ??
      envValue(env, "VIDEO_NOTES_LANGUAGE") ??
      "auto",
    subLangs:
      argString(args, "sub_langs") ??
      envValue(env, "VIDEO_NOTES_SUB_LANGS") ??
      null,
    cookiesFromBrowser: argString(args, "cookies_from_browser") ?? null,
    cookiesFile: argString(args, "cookies_file") ?? null,
    sttBackend: (argString(args, "stt_backend") ?? "auto") as SttBackend,
    sttBaseUrl,
    sttApiKey,
    sttModel,
    sttChunkSeconds: argNumber(args, "stt_chunk_seconds", 100),
    maxDurationMinutes: maxDurationRaw,
    maxTranscriptChars: maxTranscriptRaw || 30000,
    temperature: argNumber(args, "temperature", 0.2),
    noteLanguage: argString(args, "note_language") ?? "zh",
    prompt: argString(args, "prompt") ?? null,
  };
}
