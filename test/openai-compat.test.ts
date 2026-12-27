import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { ApiError } from "../src/errors.ts";
import { OpenAICompatibleClient } from "../src/openai-compat.ts";
import { withTempDir } from "./helpers.ts";
import { MockGateway } from "./mock-gateway.ts";

async function withGateway<T>(fn: (gateway: MockGateway) => Promise<T>): Promise<T> {
  const gateway = new MockGateway();
  await gateway.start();
  try {
    return await fn(gateway);
  } finally {
    await gateway.close();
  }
}

test("listModels sends auth and returns sorted ids", async () => {
  await withGateway(async (gateway) => {
    gateway.models = ["zeta", "alpha", "alpha"];
    const client = new OpenAICompatibleClient(gateway.baseUrl, {
      apiKey: "magpie",
      timeout: 10,
      maxRetries: 0,
    });
    const models = await client.listModels();
    assert.deepEqual(models, ["alpha", "zeta"]);
    const request = gateway.requests[gateway.requests.length - 1]!;
    assert.equal(request.method, "GET");
    assert.equal(request.path, "/v1/models");
    assert.equal(request.headers.authorization, "Bearer magpie");
  });
});

test("chat completion roundtrip", async () => {
  await withGateway(async (gateway) => {
    gateway.chatReply = () => "## 摘要\n\n- 要点一";
    const client = new OpenAICompatibleClient(gateway.baseUrl, { apiKey: "magpie", timeout: 10 });
    const messages = [
      { role: "system", content: "system" },
      { role: "user", content: "user" },
    ];
    const result = await client.chat("mock-chat", messages, { temperature: 0.1 });
    assert.equal(result.content, "## 摘要\n\n- 要点一");
    assert.equal(result.usage.total_tokens, 120);
    const payload = JSON.parse(gateway.chatRequests[0]!.body.toString("utf8")) as Record<
      string,
      unknown
    >;
    assert.equal(payload.model, "mock-chat");
    assert.deepEqual(payload.messages, messages);
    assert.equal(payload.temperature, 0.1);
  });
});

test("transcribe sends multipart audio", async () => {
  await withGateway(async (gateway) => {
    await withTempDir(async (temp) => {
      const audio = path.join(temp, "audio.mp3");
      await writeFile(audio, Buffer.from("ID3-fake-mp3-bytes"));
      const client = new OpenAICompatibleClient(gateway.baseUrl, { apiKey: "magpie", timeout: 10 });
      const text = await client.transcribe(audio, "mock-stt", { language: "zh" });
      assert.equal(text, "这是模拟转写文本。");
      const request = gateway.requests[gateway.requests.length - 1]!;
      assert.equal(request.path, "/v1/audio/transcriptions");
      const contentType = String(request.headers["content-type"]);
      assert.ok(contentType.startsWith("multipart/form-data; boundary="));
      const body = request.body.toString("utf8");
      assert.ok(body.includes('name="model"'));
      assert.ok(body.includes("mock-stt"));
      assert.ok(body.includes('name="language"'));
      assert.ok(body.includes("zh"));
      assert.ok(body.includes('filename="audio.mp3"'));
      assert.ok(body.includes("ID3-fake-mp3-bytes"));
    });
  });
});

test("retries transient failures", async () => {
  await withGateway(async (gateway) => {
    gateway.failChatTimes = 1;
    const sleeps: number[] = [];
    const client = new OpenAICompatibleClient(gateway.baseUrl, {
      apiKey: "magpie",
      timeout: 10,
      maxRetries: 1,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const result = await client.chat("mock-chat", [{ role: "user", content: "hi" }]);
    assert.ok(result.content.includes("模拟摘要"));
    assert.equal(gateway.chatRequests.length, 2);
    assert.equal(sleeps.length, 1);
  });
});

test("http error raises ApiError", async () => {
  await withGateway(async (gateway) => {
    const client = new OpenAICompatibleClient(gateway.baseUrl, {
      apiKey: "magpie",
      timeout: 10,
      maxRetries: 0,
    });
    await assert.rejects(
      () => client.requestJson("POST", "unknown/path", { x: 1 }),
      (error: unknown) => error instanceof ApiError && error.message.includes("HTTP 404"),
    );
  });
});

test("empty chat content raises", async () => {
  await withGateway(async (gateway) => {
    gateway.chatReply = () => "   ";
    const client = new OpenAICompatibleClient(gateway.baseUrl, { apiKey: "magpie", timeout: 10 });
    await assert.rejects(
      () => client.chat("mock-chat", [{ role: "user", content: "hi" }]),
      ApiError,
    );
  });
});

test("plain text transcription response is accepted", async () => {
  class PlainClient extends OpenAICompatibleClient {
    override async requestBytes(): Promise<{ body: Buffer; contentType: string }> {
      return { body: Buffer.from("纯文本转写结果", "utf8"), contentType: "text/plain" };
    }
  }
  await withTempDir(async (temp) => {
    const audio = path.join(temp, "audio.mp3");
    await writeFile(audio, Buffer.from("123"));
    const client = new PlainClient("http://127.0.0.1:1/v1", { apiKey: "magpie" });
    const text = await client.transcribe(audio, "mock-stt");
    assert.equal(text, "纯文本转写结果");
  });
});
