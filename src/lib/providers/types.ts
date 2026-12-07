import type { ErrorCode } from "@/lib/errors";

/** Provider-neutral adapter contract (spec §10.4), extended for app-managed MCP tool use. */

export type ModelOption = {
  id: string;
  label: string;
  provider: string;
  capabilities: {
    text: boolean;
    imageInput?: boolean;
    imageOutput?: boolean;
    streaming?: boolean;
    tools?: boolean;
  };
};

export type ToolDefinition = {
  /** Provider-safe function name (mapped back to the MCP tool by the orchestrator). */
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type RequestedToolCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Opaque provider data that must be echoed back (e.g. Gemini thought signatures). */
  providerMeta?: Record<string, unknown>;
};

export type ContextTurn = { role: "user" | "assistant"; content: string };

/** Turns appended after the current user message during a tool-use loop. */
export type ToolTurn =
  | { role: "assistant"; content: string; toolCalls: RequestedToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string; isError?: boolean };

export type ParticipantRequest = {
  participantId: string;
  roomId: string;
  modelId: string;
  systemInstructions: string;
  context: ContextTurn[];
  currentUserMessage: string;
  toolTurns?: ToolTurn[];
  tools?: ToolDefinition[];
  maxOutputTokens?: number;
  signal?: AbortSignal;
  options?: { googleSearchGrounding?: boolean; generateImage?: boolean };
};

export type ParticipantResult = {
  content: string;
  provider: string;
  modelId: string;
  citations?: Array<{ title: string; url: string }>;
  generatedAssets?: Array<{ type: "image" | "file"; url: string; mimeType?: string; name?: string; base64?: string }>;
  /** Tool calls the model asked for at the end of this turn (executed by the orchestrator). */
  requestedToolCalls?: RequestedToolCall[];
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    /** Only set when the provider itself reports a cost. */
    providerReportedCostUsd?: number;
  };
};

export type AdapterEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_status"; status: string; toolName?: string }
  | { type: "completed"; result: ParticipantResult }
  | { type: "error"; code: ErrorCode; message: string; retryable?: boolean };

export interface ProviderAdapter {
  readonly provider: string;
  readonly simulated: boolean;
  listModels(): Promise<ModelOption[]>;
  testConnection(): Promise<{ ok: boolean; message: string }>;
  generate(request: ParticipantRequest): AsyncIterable<AdapterEvent>;
}
