import { ArcoError } from "@/lib/errors";
import { type StreamPayload, mergeAlternating, parseSse, providerFetch, safeJson } from "./http";
import type { AdapterEvent, ModelOption, ParticipantRequest, ProviderAdapter, RequestedToolCall } from "./types";

/** Claude Messages API adapter (https://platform.claude.com/docs/en/api/overview). */
export class AnthropicAdapter implements ProviderAdapter {
  readonly provider = "anthropic";
  readonly simulated = false;
  constructor(
    private apiKey: string,
    private baseUrl = "https://api.anthropic.com",
  ) {}

  private headers() {
    return {
      "content-type": "application/json",
      "x-api-key": this.apiKey,
      "anthropic-version": "2023-06-01",
    };
  }

  async listModels(): Promise<ModelOption[]> {
    const res = await providerFetch(`${this.baseUrl}/v1/models?limit=100`, { headers: this.headers(), timeoutMs: 15_000 });
    const json = (await res.json()) as { data?: Array<{ id: string; display_name?: string }> };
    return (json.data ?? []).map((m) => ({
      id: m.id,
      label: m.display_name ?? m.id,
      provider: this.provider,
      capabilities: { text: true, streaming: true, tools: true, imageInput: true },
    }));
  }

  async testConnection() {
    const models = await this.listModels();
    return { ok: true, message: `Connected. ${models.length} models available to this key.` };
  }

  buildBody(req: ParticipantRequest) {
    type Block = Record<string, unknown>;
    const messages: Array<{ role: "user" | "assistant"; content: string | Block[] }> = mergeAlternating([
      ...req.context,
      { role: "user" as const, content: req.currentUserMessage },
    ]);
    for (const turn of req.toolTurns ?? []) {
      if (turn.role === "assistant") {
        const blocks: Block[] = [];
        if (turn.content) blocks.push({ type: "text", text: turn.content });
        for (const c of turn.toolCalls) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.arguments });
        messages.push({ role: "assistant", content: blocks });
      } else {
        const block = { type: "tool_result", tool_use_id: turn.toolCallId, content: turn.content, is_error: !!turn.isError };
        const prev = messages[messages.length - 1];
        if (prev?.role === "user" && Array.isArray(prev.content)) prev.content.push(block);
        else messages.push({ role: "user", content: [block] });
      }
    }
    if (messages[0]?.role !== "user") messages.unshift({ role: "user", content: "(Room conversation continues.)" });
    return {
      model: req.modelId,
      system: req.systemInstructions,
      messages,
      max_tokens: req.maxOutputTokens ?? 1500,
      stream: true,
      ...(req.tools?.length
        ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })) }
        : {}),
    };
  }

  async *generate(req: ParticipantRequest): AsyncIterable<AdapterEvent> {
    const res = await providerFetch(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(req)),
      signal: req.signal,
    });
    let content = "";
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    const toolBlocks = new Map<number, { id: string; name: string; json: string }>();
    for await (const ev of parseSse(res.body, req.signal)) {
      const data = safeJson<StreamPayload>(ev.data);
      if (!data) continue;
      switch (data.type) {
        case "message_start":
          inputTokens = data.message?.usage?.input_tokens;
          outputTokens = data.message?.usage?.output_tokens;
          break;
        case "content_block_start":
          if (data.content_block?.type === "tool_use") {
            toolBlocks.set(data.index, { id: data.content_block.id, name: data.content_block.name, json: "" });
          }
          break;
        case "content_block_delta":
          if (data.delta?.type === "text_delta") {
            content += data.delta.text;
            yield { type: "text_delta", text: data.delta.text };
          } else if (data.delta?.type === "input_json_delta") {
            const b = toolBlocks.get(data.index);
            if (b) b.json += data.delta.partial_json ?? "";
          }
          break;
        case "message_delta":
          if (data.usage?.output_tokens != null) outputTokens = data.usage.output_tokens;
          if (data.usage?.input_tokens != null) inputTokens = data.usage.input_tokens;
          break;
        case "error":
          throw new ArcoError(
            data.error?.type === "overloaded_error" ? "provider_unavailable" : data.error?.type === "rate_limit_error" ? "rate_limited" : "unknown_error",
            String(data.error?.message ?? "Provider stream error").slice(0, 240),
          );
      }
    }
    const requestedToolCalls: RequestedToolCall[] = [...toolBlocks.values()].map((b) => ({
      id: b.id,
      name: b.name,
      arguments: (safeJson<Record<string, unknown>>(b.json || "{}") ?? {}) as Record<string, unknown>,
    }));
    yield {
      type: "completed",
      result: { content, provider: this.provider, modelId: req.modelId, requestedToolCalls, usage: { inputTokens, outputTokens } },
    };
  }
}
