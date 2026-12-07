import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicAdapter } from "@/lib/providers/anthropic";
import { GeminiAdapter, toGeminiSchema } from "@/lib/providers/gemini";
import { OpenAIAdapter } from "@/lib/providers/openai";
import { PerplexityAdapter } from "@/lib/providers/perplexity";
import { parseSse } from "@/lib/providers/http";
import type { AdapterEvent, ParticipantRequest } from "@/lib/providers/types";

function sse(events: Array<{ event?: string; data: unknown }>) {
  const body = events.map((e) => `${e.event ? `event: ${e.event}\n` : ""}data: ${typeof e.data === "string" ? e.data : JSON.stringify(e.data)}\n\n`).join("");
  // Split into small chunks to exercise buffering.
  const bytes = new TextEncoder().encode(body);
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
      c.close();
    },
  });
}

function mockFetch(status: number, body: ReadableStream | string) {
  const fn = vi.fn<(url: string | URL, init?: RequestInit) => Promise<Response>>(async () => new Response(body, { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

async function collect(it: AsyncIterable<AdapterEvent>) {
  const out: AdapterEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const req: ParticipantRequest = {
  participantId: "p",
  roomId: "r",
  modelId: "m-1",
  systemInstructions: "sys",
  context: [{ role: "assistant", content: "earlier" }],
  currentUserMessage: "hello",
};

afterEach(() => vi.unstubAllGlobals());

describe("SSE parser", () => {
  it("handles chunk boundaries, comments and multi-line data", async () => {
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(": comment\nevent: a\ndata: 1\nda"));
        c.enqueue(new TextEncoder().encode("ta: 2\n\ndata: 3"));
        c.close();
      },
    });
    const events = [];
    for await (const e of parseSse(stream)) events.push(e);
    expect(events).toEqual([{ event: "a", data: "1\n2" }, { event: undefined, data: "3" }]);
  });
});

describe("Anthropic adapter", () => {
  it("streams text, reads usage and collects tool calls", async () => {
    const fetch = mockFetch(
      200,
      sse([
        { data: { type: "message_start", message: { usage: { input_tokens: 12, output_tokens: 1 } } } },
        { data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi " } } },
        { data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "there" } } },
        { data: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu_1", name: "mcp1_search" } } },
        { data: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"q":' } } },
        { data: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"x"}' } } },
        { data: { type: "message_delta", usage: { output_tokens: 40 } } },
      ]),
    );
    const events = await collect(new AnthropicAdapter("sk-ant-test").generate(req));
    const done = events.at(-1);
    expect(events.filter((e) => e.type === "text_delta").map((e) => (e as { text: string }).text).join("")).toBe("Hi there");
    expect(done).toMatchObject({
      type: "completed",
      result: { content: "Hi there", modelId: "m-1", usage: { inputTokens: 12, outputTokens: 40 }, requestedToolCalls: [{ id: "tu_1", name: "mcp1_search", arguments: { q: "x" } }] },
    });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("sk-ant-test");
    expect(JSON.parse(init.body as string).messages[0].role).toBe("user"); // must start with user
  });

  it("maps tool turns to tool_use / tool_result blocks", () => {
    const body = new AnthropicAdapter("k").buildBody({
      ...req,
      toolTurns: [
        { role: "assistant", content: "", toolCalls: [{ id: "t1", name: "x", arguments: { a: 1 } }] },
        { role: "tool", toolCallId: "t1", name: "x", content: "out" },
      ],
    });
    expect(body.messages.at(-2)).toEqual({ role: "assistant", content: [{ type: "tool_use", id: "t1", name: "x", input: { a: 1 } }] });
    expect(body.messages.at(-1)).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "out", is_error: false }] });
  });

  it("maps 401 to invalid_credentials without leaking the key", async () => {
    mockFetch(401, JSON.stringify({ error: { message: "invalid x-api-key sk-ant-test-1234567890" } }));
    await expect(collect(new AnthropicAdapter("sk-ant-test").generate(req))).rejects.toMatchObject({ code: "invalid_credentials" });
    mockFetch(401, JSON.stringify({ error: { message: "invalid x-api-key sk-ant-test-1234567890" } }));
    const err = await collect(new AnthropicAdapter("sk-ant-test").generate(req)).catch((e) => e);
    expect(String(err.message)).not.toContain("sk-ant-test-1234567890");
  });
});

describe("OpenAI adapter", () => {
  it("streams Responses API text, function calls and usage", async () => {
    mockFetch(
      200,
      sse([
        { data: { type: "response.output_text.delta", delta: "Hello" } },
        { data: { type: "response.output_item.done", item: { type: "function_call", call_id: "c1", name: "mcp1_echo", arguments: '{"t":1}' } } },
        { data: { type: "response.completed", response: { usage: { input_tokens: 9, output_tokens: 3 } } } },
      ]),
    );
    const events = await collect(new OpenAIAdapter("sk-x").generate(req));
    expect(events.at(-1)).toMatchObject({
      type: "completed",
      result: { content: "Hello", usage: { inputTokens: 9, outputTokens: 3 }, requestedToolCalls: [{ id: "c1", name: "mcp1_echo", arguments: { t: 1 } }] },
    });
  });

  it("only calls the Images API when an image is explicitly requested", async () => {
    const fetch = mockFetch(200, JSON.stringify({ data: [{ b64_json: "aGVsbG8=" }], usage: { input_tokens: 5, output_tokens: 100 } }));
    const events = await collect(new OpenAIAdapter("sk-x").generate({ ...req, modelId: "gpt-image-1", options: { generateImage: true } }));
    expect(fetch.mock.calls[0][0]).toBe("https://api.openai.com/v1/images/generations");
    expect(events.at(-1)).toMatchObject({ type: "completed", result: { generatedAssets: [{ type: "image", base64: "aGVsbG8=" }] } });
  });
});

describe("Gemini adapter", () => {
  it("streams text, grounding citations and function calls with thought signatures", async () => {
    mockFetch(
      200,
      sse([
        { data: { candidates: [{ content: { parts: [{ text: "thinking", thought: true }, { text: "Answer" }] } }] } },
        {
          data: {
            candidates: [
              {
                content: { parts: [{ functionCall: { name: "mcp1_q", args: { a: 1 } }, thoughtSignature: "sig" }] },
                groundingMetadata: { groundingChunks: [{ web: { uri: "https://ex.com", title: "Ex" } }] },
              },
            ],
            usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 4 },
          },
        },
      ]),
    );
    const events = await collect(new GeminiAdapter("AIza-test").generate(req));
    const done = events.at(-1) as Extract<AdapterEvent, { type: "completed" }>;
    expect(done.result.content).toBe("Answer"); // hidden thoughts are never forwarded
    expect(done.result.citations).toEqual([{ title: "Ex", url: "https://ex.com" }]);
    expect(done.result.requestedToolCalls?.[0]).toMatchObject({ name: "mcp1_q", arguments: { a: 1 }, providerMeta: { thoughtSignature: "sig" } });
    expect(done.result.usage).toEqual({ inputTokens: 7, outputTokens: 4 });
  });

  it("converts JSON Schema to Gemini's subset and maps roles", () => {
    expect(toGeminiSchema({ $schema: "x", type: "object", additionalProperties: false, properties: { a: { type: ["string", "null"] } } })).toEqual({
      type: "object",
      properties: { a: { type: "string", nullable: true } },
    });
    const body = new GeminiAdapter("k").buildBody(req);
    expect(body.contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
  });
});

describe("Perplexity adapter", () => {
  it("streams text and returns citations and provider-reported cost", async () => {
    mockFetch(
      200,
      sse([
        { data: { choices: [{ delta: { content: "Fact." } }] } },
        { data: { choices: [{ delta: {} }], search_results: [{ title: "Src", url: "https://src.org" }], citations: ["https://src.org", "https://b.org"], usage: { prompt_tokens: 10, completion_tokens: 2, cost: { total_cost: 0.0061 } } } },
        { data: "[DONE]" },
      ]),
    );
    const events = await collect(new PerplexityAdapter("pplx-x").generate(req));
    expect(events.at(-1)).toMatchObject({
      type: "completed",
      result: {
        content: "Fact.",
        citations: [{ title: "Src", url: "https://src.org" }, { title: "https://b.org", url: "https://b.org" }],
        usage: { inputTokens: 10, outputTokens: 2, providerReportedCostUsd: 0.0061 },
      },
    });
  });
  it("starts with a user turn after the system message", () => {
    const body = new PerplexityAdapter("k").buildBody(req);
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
  });
});
