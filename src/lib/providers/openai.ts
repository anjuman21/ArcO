import { ArcoError } from "@/lib/errors";
import { type StreamPayload, parseSse, providerFetch, safeJson } from "./http";
import type { AdapterEvent, ModelOption, ParticipantRequest, ProviderAdapter, RequestedToolCall } from "./types";

const NON_CHAT = /(embedding|whisper|tts|audio|realtime|transcribe|moderation|dall-e|davinci|babbage|search|computer-use|codex)/i;

/** OpenAI adapter: Responses API for text + tools, Images API for explicit image requests. */
export class OpenAIAdapter implements ProviderAdapter {
  readonly provider = "openai";
  readonly simulated = false;
  constructor(
    private apiKey: string,
    private baseUrl = "https://api.openai.com",
  ) {}

  private headers() {
    return { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` };
  }

  async listModels(): Promise<ModelOption[]> {
    const res = await providerFetch(`${this.baseUrl}/v1/models`, { headers: this.headers(), timeoutMs: 15_000 });
    const json = (await res.json()) as { data?: Array<{ id: string }> };
    return (json.data ?? [])
      .filter((m) => /^(gpt-|o\d|chatgpt-)/.test(m.id) && !NON_CHAT.test(m.id))
      .map((m) => {
        const isImage = /image/i.test(m.id);
        return {
          id: m.id,
          label: m.id,
          provider: this.provider,
          capabilities: isImage
            ? { text: false, imageOutput: true }
            : { text: true, streaming: true, tools: true, imageInput: true },
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async testConnection() {
    const models = await this.listModels();
    return { ok: true, message: `Connected. ${models.length} chat/image models available to this key.` };
  }

  buildBody(req: ParticipantRequest) {
    const input: Array<Record<string, unknown>> = [
      ...req.context.map((t) => ({ role: t.role, content: t.content })),
      { role: "user", content: req.currentUserMessage },
    ];
    for (const turn of req.toolTurns ?? []) {
      if (turn.role === "assistant") {
        if (turn.content) input.push({ role: "assistant", content: turn.content });
        for (const c of turn.toolCalls) {
          input.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.arguments) });
        }
      } else {
        input.push({ type: "function_call_output", call_id: turn.toolCallId, output: turn.content });
      }
    }
    return {
      model: req.modelId,
      instructions: req.systemInstructions,
      input,
      max_output_tokens: req.maxOutputTokens ?? 1500,
      stream: true,
      store: false,
      ...(req.tools?.length
        ? {
            tools: req.tools.map((t) => ({
              type: "function",
              name: t.name,
              description: t.description,
              parameters: t.inputSchema,
              strict: false,
            })),
          }
        : {}),
    };
  }

  async *generate(req: ParticipantRequest): AsyncIterable<AdapterEvent> {
    if (req.options?.generateImage) {
      yield* this.generateImage(req);
      return;
    }
    const res = await providerFetch(`${this.baseUrl}/v1/responses`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(req)),
      signal: req.signal,
    });
    let content = "";
    let usage: { inputTokens?: number; outputTokens?: number } = {};
    const citations: Array<{ title: string; url: string }> = [];
    const requestedToolCalls: RequestedToolCall[] = [];
    for await (const ev of parseSse(res.body, req.signal)) {
      if (ev.data === "[DONE]") break;
      const data = safeJson<StreamPayload>(ev.data);
      if (!data) continue;
      switch (data.type) {
        case "response.output_text.delta":
          content += data.delta ?? "";
          yield { type: "text_delta", text: data.delta ?? "" };
          break;
        case "response.output_text.annotation.added":
          if (data.annotation?.type === "url_citation" && data.annotation.url) {
            citations.push({ title: data.annotation.title ?? data.annotation.url, url: data.annotation.url });
          }
          break;
        case "response.output_item.done":
          if (data.item?.type === "function_call") {
            requestedToolCalls.push({
              id: data.item.call_id,
              name: data.item.name,
              arguments: safeJson<Record<string, unknown>>(data.item.arguments || "{}") ?? {},
            });
          }
          break;
        case "response.completed":
        case "response.incomplete":
          usage = {
            inputTokens: data.response?.usage?.input_tokens,
            outputTokens: data.response?.usage?.output_tokens,
          };
          break;
        case "response.failed":
        case "error": {
          const msg = data.response?.error?.message ?? data.error?.message ?? data.message ?? "Provider stream error";
          throw new ArcoError(/rate/i.test(msg) ? "rate_limited" : "unknown_error", String(msg).slice(0, 240));
        }
      }
    }
    yield {
      type: "completed",
      result: { content, provider: this.provider, modelId: req.modelId, citations, requestedToolCalls, usage },
    };
  }

  /** Images API. Only reached when the host explicitly asked for an image on this message. */
  private async *generateImage(req: ParticipantRequest): AsyncIterable<AdapterEvent> {
    yield { type: "tool_status", status: "Generating image…" };
    const res = await providerFetch(`${this.baseUrl}/v1/images/generations`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ model: req.modelId, prompt: req.currentUserMessage.slice(0, 4000), n: 1, size: "1024x1024" }),
      signal: req.signal,
      timeoutMs: 180_000,
    });
    const json = (await res.json()) as {
      data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const first = json.data?.[0];
    if (!first?.b64_json && !first?.url) throw new ArcoError("unknown_error", "The provider returned no image.");
    const content = `Image generated with ${req.modelId}.${first.revised_prompt ? `\n\nRevised prompt: ${first.revised_prompt}` : ""}`;
    yield { type: "text_delta", text: content };
    yield {
      type: "completed",
      result: {
        content,
        provider: this.provider,
        modelId: req.modelId,
        generatedAssets: [
          first.b64_json
            ? { type: "image", url: "", mimeType: "image/png", name: "generated.png", base64: first.b64_json }
            : { type: "image", url: first.url!, mimeType: "image/png", name: "generated.png" },
        ],
        usage: { inputTokens: json.usage?.input_tokens, outputTokens: json.usage?.output_tokens },
      },
    };
  }
}
