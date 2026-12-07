import { ArcoError } from "@/lib/errors";
import { type StreamPayload, mergeAlternating, parseSse, providerFetch, safeJson } from "./http";
import type { AdapterEvent, ModelOption, ParticipantRequest, ProviderAdapter, RequestedToolCall } from "./types";

const UNSUPPORTED_SCHEMA_KEYS = new Set(["$schema", "$id", "$ref", "$defs", "definitions", "additionalProperties", "examples", "default", "const", "title"]);

/** Gemini's function declarations accept an OpenAPI subset of JSON Schema. */
export function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED_SCHEMA_KEYS.has(k)) continue;
    if (k === "type" && Array.isArray(v)) {
      const nonNull = v.filter((t) => t !== "null");
      out.type = nonNull[0] ?? "string";
      if (v.includes("null")) out.nullable = true;
      continue;
    }
    if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
      continue;
    }
    out[k] = toGeminiSchema(v);
  }
  return out;
}

/** Gemini Developer API adapter (https://ai.google.dev/gemini-api/docs). */
export class GeminiAdapter implements ProviderAdapter {
  readonly provider = "gemini";
  readonly simulated = false;
  constructor(
    private apiKey: string,
    private baseUrl = "https://generativelanguage.googleapis.com",
  ) {}

  private headers() {
    return { "content-type": "application/json", "x-goog-api-key": this.apiKey };
  }

  async listModels(): Promise<ModelOption[]> {
    const res = await providerFetch(`${this.baseUrl}/v1beta/models?pageSize=200`, { headers: this.headers(), timeoutMs: 15_000 });
    const json = (await res.json()) as {
      models?: Array<{ name: string; displayName?: string; supportedGenerationMethods?: string[] }>;
    };
    return (json.models ?? [])
      .filter((m) => m.supportedGenerationMethods?.includes("generateContent") && /gemini/i.test(m.name) && !/embedding|aqa|tts|image|live/i.test(m.name))
      .map((m) => ({
        id: m.name.replace(/^models\//, ""),
        label: m.displayName ?? m.name,
        provider: this.provider,
        capabilities: { text: true, streaming: true, tools: true, imageInput: true },
      }));
  }

  async testConnection() {
    const models = await this.listModels();
    return { ok: true, message: `Connected. ${models.length} Gemini text models available to this key.` };
  }

  buildBody(req: ParticipantRequest) {
    type Part = Record<string, unknown>;
    const contents: Array<{ role: "user" | "model"; parts: Part[] }> = mergeAlternating([
      ...req.context,
      { role: "user" as const, content: req.currentUserMessage },
    ]).map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content }] }));
    for (const turn of req.toolTurns ?? []) {
      if (turn.role === "assistant") {
        const parts: Part[] = [];
        if (turn.content) parts.push({ text: turn.content });
        for (const c of turn.toolCalls) {
          parts.push({
            functionCall: { name: c.name, args: c.arguments },
            ...(c.providerMeta?.thoughtSignature ? { thoughtSignature: c.providerMeta.thoughtSignature } : {}),
          });
        }
        contents.push({ role: "model", parts });
      } else {
        const part = { functionResponse: { name: turn.name, response: turn.isError ? { error: turn.content } : { content: turn.content } } };
        const prev = contents[contents.length - 1];
        if (prev?.role === "user" && prev.parts.every((p) => "functionResponse" in p)) prev.parts.push(part);
        else contents.push({ role: "user", parts: [part] });
      }
    }
    if (contents[0]?.role !== "user") contents.unshift({ role: "user", parts: [{ text: "(Room conversation continues.)" }] });
    const tools: Array<Record<string, unknown>> = [];
    if (req.tools?.length) {
      tools.push({
        functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: toGeminiSchema(t.inputSchema) })),
      });
    } else if (req.options?.googleSearchGrounding) {
      tools.push({ google_search: {} });
    }
    return {
      systemInstruction: { parts: [{ text: req.systemInstructions }] },
      contents,
      generationConfig: { maxOutputTokens: req.maxOutputTokens ?? 1500 },
      ...(tools.length ? { tools } : {}),
    };
  }

  async *generate(req: ParticipantRequest): AsyncIterable<AdapterEvent> {
    if (req.tools?.length && req.options?.googleSearchGrounding) {
      yield { type: "tool_status", status: "Google Search grounding is skipped while MCP tools are attached." };
    }
    const url = `${this.baseUrl}/v1beta/models/${encodeURIComponent(req.modelId)}:streamGenerateContent?alt=sse`;
    const res = await providerFetch(url, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(req)),
      signal: req.signal,
    });
    let content = "";
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    const citations = new Map<string, { title: string; url: string }>();
    const requestedToolCalls: RequestedToolCall[] = [];
    let blocked: string | null = null;
    for await (const ev of parseSse(res.body, req.signal)) {
      const data = safeJson<StreamPayload>(ev.data);
      if (!data) continue;
      if (data.error) throw new ArcoError("unknown_error", String(data.error.message ?? "Provider stream error").slice(0, 240));
      if (data.promptFeedback?.blockReason) blocked = data.promptFeedback.blockReason;
      const cand = data.candidates?.[0];
      for (const part of cand?.content?.parts ?? []) {
        if (part.thought) continue; // never forward hidden reasoning
        if (typeof part.text === "string" && part.text) {
          content += part.text;
          yield { type: "text_delta", text: part.text };
        }
        if (part.functionCall) {
          requestedToolCalls.push({
            id: part.functionCall.id ?? `gemini_${requestedToolCalls.length}_${Date.now()}`,
            name: part.functionCall.name,
            arguments: part.functionCall.args ?? {},
            providerMeta: part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : undefined,
          });
        }
      }
      for (const chunk of cand?.groundingMetadata?.groundingChunks ?? []) {
        if (chunk.web?.uri) citations.set(chunk.web.uri, { title: chunk.web.title ?? chunk.web.uri, url: chunk.web.uri });
      }
      if (cand?.finishReason && ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT"].includes(cand.finishReason)) {
        blocked = cand.finishReason;
      }
      if (data.usageMetadata) {
        inputTokens = data.usageMetadata.promptTokenCount ?? inputTokens;
        outputTokens = (data.usageMetadata.candidatesTokenCount ?? 0) + (data.usageMetadata.thoughtsTokenCount ?? 0) || outputTokens;
      }
    }
    if (!content && !requestedToolCalls.length && blocked) {
      throw new ArcoError("permission_denied", `Gemini declined to answer (${blocked}).`);
    }
    yield {
      type: "completed",
      result: {
        content,
        provider: this.provider,
        modelId: req.modelId,
        citations: [...citations.values()],
        requestedToolCalls,
        usage: { inputTokens, outputTokens },
      },
    };
  }
}
