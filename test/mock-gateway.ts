import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function sendJson(
  response: import("node:http").ServerResponse,
  status: number,
  payload: unknown,
): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
  });
  response.end(body);
}

export class MockGateway {
  models = ["mock-chat", "mock-stt"];
  requests: RecordedRequest[] = [];
  failChatTimes = 0;
  private chatCount = 0;
  chatReply: (payload: Record<string, unknown>, index: number) => string = (_payload, index) =>
    `## 一句话摘要\n\n这是第 ${index} 次模拟摘要。`;
  transcribeReply: (body: Buffer) => string = () => "这是模拟转写文本。";
  private readonly server: Server;

  constructor() {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks);
        const headers: Record<string, string | string[] | undefined> = {};
        for (const [key, value] of Object.entries(request.headers)) {
          headers[key.toLowerCase()] = value;
        }
        const method = request.method ?? "GET";
        const requestPath = request.url ?? "";
        this.requests.push({ method, path: requestPath, headers, body });

        if (method === "GET" && requestPath === "/v1/models") {
          sendJson(response, 200, { data: this.models.map((id) => ({ id })) });
          return;
        }
        if (method === "POST" && requestPath === "/v1/chat/completions") {
          if (this.failChatTimes > 0) {
            this.failChatTimes -= 1;
            sendJson(response, 503, { error: "temporary failure" });
            return;
          }
          const payload = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
          this.chatCount += 1;
          const reply = this.chatReply(payload, this.chatCount);
          sendJson(response, 200, {
            choices: [{ message: { role: "assistant", content: reply } }],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          });
          return;
        }
        if (method === "POST" && requestPath === "/v1/audio/transcriptions") {
          sendJson(response, 200, { text: this.transcribeReply(body) });
          return;
        }
        sendJson(response, 404, { error: "not found" });
      });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => resolve());
    });
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  get baseUrl(): string {
    const address = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}/v1`;
  }

  get chatRequests(): RecordedRequest[] {
    return this.requests.filter((request) => request.path === "/v1/chat/completions");
  }
}
