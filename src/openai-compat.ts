import { readFile } from "node:fs/promises";
import path from "node:path";

import { ApiError } from "./errors.ts";
import { VERSION } from "./version.ts";

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

const CONTENT_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

export interface ChatMessage {
  role: string;
  content: string;
}

export interface ChatResult {
  content: string;
  usage: Record<string, unknown>;
}

export interface ClientOptions {
  apiKey?: string | null;
  timeout?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RawResponse {
  body: Buffer;
  contentType: string;
}

interface RequestOptions {
  body?: RequestInit["body"];
  headers?: Record<string, string>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message) {
      return `${error.message} (${cause.message})`;
    }
    return error.message;
  }
  return String(error);
}

function contentTypeFor(filename: string): string {
  return CONTENT_TYPES[path.extname(filename).toLowerCase()] ?? "application/octet-stream";
}

export class OpenAICompatibleClient {
  readonly baseUrl: string;
  readonly apiKey: string | null;
  readonly timeout: number;
  readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(baseUrl: string, options: ClientOptions = {}) {
    if (!baseUrl.trim()) {
      throw new Error("base_url must not be empty");
    }
    this.baseUrl = baseUrl.trim().replace(/\/+$/, "");
    this.apiKey = options.apiKey ?? null;
    this.timeout = options.timeout ?? 300;
    this.maxRetries = options.maxRetries ?? 2;
    this.sleep = options.sleep ?? defaultSleep;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": `video-notes/${VERSION}`,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    if (extra) {
      Object.assign(headers, extra);
    }
    return headers;
  }

  async requestBytes(
    method: string,
    requestPath: string,
    options: RequestOptions = {},
  ): Promise<RawResponse> {
    const url = `${this.baseUrl}/${requestPath.replace(/^\/+/, "")}`;
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let response: Response;
      try {
        response = await fetch(url, {
          method,
          headers: this.headers(options.headers),
          body: options.body,
          signal: AbortSignal.timeout(this.timeout * 1000),
        });
      } catch (error) {
        lastError = error;
        if (attempt < this.maxRetries) {
          await this.sleep(Math.min(2 ** attempt, 8) * 1000);
          continue;
        }
        throw new ApiError(`request failed for ${url}: ${describeError(error)}`);
      }

      if (!response.ok) {
        const errorBody = await response.text().catch(() => "");
        const message = `HTTP ${response.status} from ${url}: ${errorBody.slice(0, 1500)}`;
        if (RETRYABLE_STATUS.has(response.status) && attempt < this.maxRetries) {
          lastError = new ApiError(message);
          await this.sleep(Math.min(2 ** attempt, 8) * 1000);
          continue;
        }
        throw new ApiError(message);
      }

      const arrayBuffer = await response.arrayBuffer();
      return {
        body: Buffer.from(arrayBuffer),
        contentType: response.headers.get("content-type") ?? "",
      };
    }

    throw new ApiError(`request failed for ${url}: ${describeError(lastError)}`);
  }

  async requestJson(
    method: string,
    requestPath: string,
    payload?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    let body: RequestInit["body"];
    let headers: Record<string, string> | undefined;
    if (payload !== undefined) {
      body = JSON.stringify(payload);
      headers = { "Content-Type": "application/json; charset=utf-8" };
    }
    const raw = await this.requestBytes(method, requestPath, { body, headers });
    const text = raw.body.toString("utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ApiError(`response from ${requestPath} was not JSON: ${text.slice(0, 500)}`);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ApiError(`response from ${requestPath} was not a JSON object`);
    }
    return parsed as Record<string, unknown>;
  }

  async listModels(kind?: string): Promise<string[]> {
    const query = kind ? `models?kind=${encodeURIComponent(kind)}` : "models";
    const payload = await this.requestJson("GET", query);
    const data = payload.data;
    if (!Array.isArray(data)) {
      return [];
    }
    const ids: string[] = [];
    for (const item of data) {
      if (item !== null && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
        ids.push((item as { id: string }).id);
      } else if (typeof item === "string") {
        ids.push(item);
      }
    }
    return [...new Set(ids)].sort();
  }

  async chat(
    model: string,
    messages: ChatMessage[],
    options: { temperature?: number } = {},
  ): Promise<ChatResult> {
    const payload: Record<string, unknown> = {
      model,
      messages,
      temperature: options.temperature ?? 0.2,
    };
    const response = await this.requestJson("POST", "chat/completions", payload);
    const choices = response.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new ApiError("chat completion response has no choices");
    }
    const first = choices[0];
    const message =
      first !== null && typeof first === "object"
        ? (first as { message?: unknown }).message
        : undefined;
    if (message === null || typeof message !== "object") {
      throw new ApiError("chat completion choice has no message");
    }

    const content = (message as { content?: unknown }).content;
    let text = "";
    if (typeof content === "string") {
      text = content;
    } else if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const part of content) {
        if (part !== null && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          parts.push((part as { text: string }).text);
        }
      }
      text = parts.join("");
    }
    if (!text.trim()) {
      throw new ApiError("model returned empty content");
    }

    const usage = response.usage;
    return {
      content: text.trim(),
      usage: usage !== null && typeof usage === "object" && !Array.isArray(usage)
        ? (usage as Record<string, unknown>)
        : {},
    };
  }

  async transcribe(
    audioPath: string,
    model: string,
    options: { language?: string | null } = {},
  ): Promise<string> {
    const form = new FormData();
    form.append("model", model);
    form.append("response_format", "json");
    if (options.language) {
      form.append("language", options.language);
    }
    const filename = path.basename(audioPath).replaceAll('"', "_");
    const bytes = await readFile(audioPath);
    const blob = new Blob([new Uint8Array(bytes)], { type: contentTypeFor(filename) });
    form.append("file", blob, filename);

    const raw = await this.requestBytes("POST", "audio/transcriptions", { body: form });
    const text = raw.body.toString("utf8").trim();
    if (!text) {
      throw new ApiError("transcription endpoint returned an empty response");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return text;
    }
    if (parsed !== null && typeof parsed === "object" && typeof (parsed as { text?: unknown }).text === "string") {
      return (parsed as { text: string }).text.trim();
    }
    throw new ApiError("transcription response did not contain a text field");
  }
}
