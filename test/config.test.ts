import assert from "node:assert/strict";
import test from "node:test";

import { normalizeBaseUrl, resolveSettings } from "../src/config.ts";

test("defaults when env is empty", () => {
  const settings = resolveSettings({}, {});
  assert.equal(settings.baseUrl, "https://api.openai.com/v1");
  assert.equal(settings.apiKey, null);
  assert.equal(settings.model, null);
  assert.equal(settings.sttModel, null);
  assert.equal(settings.sttChunkSeconds, 100);
  assert.equal(settings.noteLanguage, "zh");
  assert.equal(settings.maxTranscriptChars, 30000);
});

test("openai-compatible env and magpie defaults", () => {
  const settings = resolveSettings(
    {},
    {
      OPENAI_BASE_URL: "http://127.0.0.1:3425/v1/",
      OPENAI_API_KEY: "magpie",
      OPENAI_MODEL: "chat-model",
      OPENAI_STT_MODEL: "stt-model",
    },
  );
  assert.equal(settings.baseUrl, "http://127.0.0.1:3425/v1");
  assert.equal(settings.apiKey, "magpie");
  assert.equal(settings.model, "chat-model");
  assert.equal(settings.sttModel, "stt-model");
  assert.equal(settings.sttBaseUrl, "http://127.0.0.1:3425/v1");
  assert.equal(settings.sttApiKey, "magpie");
});

test("video-notes env overrides openai env", () => {
  const settings = resolveSettings(
    {},
    {
      OPENAI_BASE_URL: "http://old/v1",
      OPENAI_API_KEY: "old-key",
      OPENAI_MODEL: "old-model",
      VIDEO_NOTES_BASE_URL: "http://new/v1",
      VIDEO_NOTES_API_KEY: "new-key",
      VIDEO_NOTES_MODEL: "new-model",
      VIDEO_NOTES_STT_BASE_URL: "http://stt/v1",
      VIDEO_NOTES_STT_API_KEY: "stt-key",
      VIDEO_NOTES_STT_MODEL: "stt-model",
    },
  );
  assert.equal(settings.baseUrl, "http://new/v1");
  assert.equal(settings.apiKey, "new-key");
  assert.equal(settings.model, "new-model");
  assert.equal(settings.sttBaseUrl, "http://stt/v1");
  assert.equal(settings.sttApiKey, "stt-key");
  assert.equal(settings.sttModel, "stt-model");
});

test("cli args override environment", () => {
  const settings = resolveSettings(
    {
      base_url: "http://arg/v1/",
      api_key: "arg-key",
      model: "arg-model",
      temperature: 0.0,
      max_transcript_chars: 0,
      stt_chunk_seconds: 0,
    },
    {
      OPENAI_BASE_URL: "http://env/v1",
      OPENAI_API_KEY: "env-key",
      OPENAI_MODEL: "env-model",
    },
  );
  assert.equal(settings.baseUrl, "http://arg/v1");
  assert.equal(settings.apiKey, "arg-key");
  assert.equal(settings.model, "arg-model");
  assert.equal(settings.temperature, 0);
  assert.equal(settings.maxTranscriptChars, 30000);
  assert.equal(settings.sttChunkSeconds, 0);
});

test("missing attributes on args object use defaults", () => {
  const settings = resolveSettings({}, {});
  assert.equal(settings.sttBackend, "auto");
  assert.equal(settings.temperature, 0.2);
});

test("normalizeBaseUrl trims trailing slashes", () => {
  assert.equal(normalizeBaseUrl(" http://x/v1/// "), "http://x/v1");
});
