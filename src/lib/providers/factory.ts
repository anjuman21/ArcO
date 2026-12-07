import "server-only";
import { ArcoError } from "@/lib/errors";
import type { Participant, ProviderConnection } from "@/lib/db/schema";
import { resolveCredential } from "@/lib/server/vault";
import { AnthropicAdapter } from "./anthropic";
import { DemoAdapter } from "./demo";
import { GeminiAdapter } from "./gemini";
import { OpenAIAdapter } from "./openai";
import { PerplexityAdapter } from "./perplexity";
import type { ProviderAdapter } from "./types";

export function adapterForProvider(provider: string, apiKey: string): ProviderAdapter {
  switch (provider) {
    case "anthropic":
      return new AnthropicAdapter(apiKey);
    case "openai":
      return new OpenAIAdapter(apiKey);
    case "gemini":
      return new GeminiAdapter(apiKey);
    case "perplexity":
      return new PerplexityAdapter(apiKey);
    default:
      throw new ArcoError("setup_required", "No supported provider is configured for this participant.");
  }
}

export async function adapterForConnection(ownerId: string, conn: ProviderConnection): Promise<ProviderAdapter> {
  const key = await resolveCredential(ownerId, conn.credentialReference);
  if (!key) throw new ArcoError("invalid_credentials", "No API key is stored for this connection.");
  return adapterForProvider(conn.provider, key);
}

export type AdapterFactory = (args: {
  ownerId: string;
  participant: Participant;
  connection: ProviderConnection | null;
  roleName: string;
}) => Promise<ProviderAdapter>;

export const defaultAdapterFactory: AdapterFactory = async ({ ownerId, participant, connection, roleName }) => {
  if (participant.mode === "demo") {
    return new DemoAdapter({ displayName: participant.displayName, roleName, provider: participant.provider });
  }
  if (!connection) throw new ArcoError("setup_required");
  return adapterForConnection(ownerId, connection);
};
