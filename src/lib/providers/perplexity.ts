import { ArcoError } from "@/lib/errors";
import { PROVIDERS } from "./registry";
import { type StreamPayload, mergeAlternating, parseSse, providerFetch, safeJson } from "./http";
import type { AdapterEvent, ModelOption, ParticipantRequest, ProviderAdapter } from "./types";

/** Perplexity Sonar API adapter (OpenAI-compatible chat completions with citations). */
export class PerplexityAdapter implements ProviderAdapter {
  readonly provider = "perplexity";
  readonly simulated = false;
  constructor(
    private apiKey: string,
    private baseUrl = "https://api.perplexity.ai",
  ) {}

  private headers() {
    return { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` };
  }

  /** Perplexity has no model-listing endpoint; uses the documented allowlist. */
  async listModels(): Promise<ModelOption[]> {
    return PROVIDERS.perplexity.fallbackModels.map((m) => ({
      ...m,
      provider: this.provider,
      capabilities: { text: true, streaming: true, tools: false },
    }));
  }

  /** Sends one minimal request (billed by Perplexity). */
  async testConnection() {
    await providerFetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ model: "sonar", messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
      timeoutMs: 30_000,
    });
    return { ok: true, message: "Connected. One minimal test request was sent." };
  }

  buildBody(req: ParticipantRequest) {
    const turns = mergeAlternating([...req.context, { role: "user" as const, content: req.currentUserMessage }]);
    if (turns[0]?.role !== "user") turns.unshift({ role: "user", content: "(Room conversation continues.)" });
    return {
      model: req.modelId,
      messages: [{ role: "system", content: req.systemInstructions }, ...turns],
      max_tokens: req.maxOutputTokens ?? 1500,
      stream: true,
    };
  }

  async *generate(req: ParticipantRequest): AsyncIterable<AdapterEvent> {
    const res = await providerFetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(req)),
      signal: req.signal,
    });
    let content = "";
    let usage: { inputTokens?: number; outputTokens?: number; providerReportedCostUsd?: number } = {};
    const citations = new Map<string, { title: string; url: string }>();
    for await (const ev of parseSse(res.body, req.signal)) {
      if (ev.data === "[DONE]") break;
      const data = safeJson<StreamPayload>(ev.data);
      if (!data) continue;
      if (data.error) throw new ArcoError("unknown_error", String(data.error.message ?? "Provider stream error").slice(0, 240));
      const delta = data.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta) {
        content += delta;
        yield { type: "text_delta", text: delta };
      }
      for (const r of data.search_results ?? []) if (r?.url) citations.set(r.url, { title: r.title ?? r.url, url: r.url });
      for (const url of data.citations ?? []) if (typeof url === "string" && !citations.has(url)) citations.set(url, { title: url, url });
      if (data.usage) {
        const cost = data.usage.cost?.total_cost;
        usage = {
          inputTokens: data.usage.prompt_tokens,
          outputTokens: data.usage.completion_tokens,
          providerReportedCostUsd: typeof cost === "number" ? cost : undefined,
        };
      }
    }
    yield {
      type: "completed",
      result: { content, provider: this.provider, modelId: req.modelId, citations: [...citations.values()], usage },
    };
  }
}
