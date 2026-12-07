/**
 * Provider capability registry (spec §2.3). Shared by server and client — no secrets.
 *
 * A capability is listed as implemented only if ArcO's adapter implements it.
 * `verification` says honestly how each entry was checked and when. Model lists are
 * fetched live from the provider when a connection is tested; `fallbackModels` is used
 * only where the provider has no model-listing endpoint.
 */

export type ProviderId = "anthropic" | "openai" | "gemini" | "perplexity" | "unresolved";

export type ProviderCapabilities = {
  id: ProviderId;
  name: string;
  /** Default participant role in ArcO (user-assignable; roles are independent). */
  defaultRolePreset: string;
  canGenerateText: boolean;
  canGenerateImages: boolean;
  /** Tool use via ArcO's application-managed MCP client (provider function calling). */
  canUseMcpTools: boolean;
  /** Provider itself hosts an official MCP server that ArcO can add as a tool source. */
  canHostMcpServer: boolean;
  officialMcpServerUrl?: string;
  supportsOAuthForInference: boolean;
  supportsApiKeyInference: boolean;
  supportedTransports: string[];
  supportsModelListing: boolean;
  fallbackModels: Array<{ id: string; label: string }>;
  envKey?: string;
  keyPrefixHint?: string;
  documentationUrl: string;
  pricingUrl: string;
  keysUrl?: string;
  billingNote: string;
  freeTierNote: string;
  lastVerifiedAt: string;
  verification: string;
  knownLimitations: string[];
};

export const PROVIDERS: Record<ProviderId, ProviderCapabilities> = {
  anthropic: {
    id: "anthropic",
    name: "Anthropic (Claude)",
    defaultRolePreset: "headmaster",
    canGenerateText: true,
    canGenerateImages: false,
    canUseMcpTools: true,
    canHostMcpServer: false,
    supportsOAuthForInference: false,
    supportsApiKeyInference: true,
    supportedTransports: ["https (Messages API, SSE streaming)"],
    supportsModelListing: true,
    fallbackModels: [],
    envKey: "ANTHROPIC_API_KEY",
    keyPrefixHint: "sk-ant-",
    documentationUrl: "https://platform.claude.com/docs/en/api/overview",
    pricingUrl: "https://platform.claude.com/docs/en/about-claude/pricing",
    keysUrl: "https://platform.claude.com/settings/keys",
    billingNote:
      "The Claude API is billed separately from Claude Pro/Max/Team plans. A Claude subscription is not an API key.",
    freeTierNote:
      "No self-serve free tier is assumed: new Claude API accounts need prepaid credits. Check your Console balance.",
    lastVerifiedAt: "2026-12-07",
    verification:
      "Endpoint reachability checked from the build environment (GET /v1/models → 401 without a key). Not tested with a real key. Model list is fetched live from GET /v1/models when you test a connection.",
    knownLimitations: [
      "Requires a funded Claude API account; consumer plans do not include API access.",
      "MCP tools run through ArcO's own MCP client (Claude tool use), not the Claude API MCP connector.",
    ],
  },
  openai: {
    id: "openai",
    name: "OpenAI (ChatGPT)",
    defaultRolePreset: "image_specialist",
    canGenerateText: true,
    canGenerateImages: true,
    canUseMcpTools: true,
    canHostMcpServer: false,
    supportsOAuthForInference: false,
    supportsApiKeyInference: true,
    supportedTransports: ["https (Responses API, SSE streaming)", "https (Images API)"],
    supportsModelListing: true,
    fallbackModels: [],
    envKey: "OPENAI_API_KEY",
    keyPrefixHint: "sk-",
    documentationUrl: "https://developers.openai.com/api/docs/guides/image-generation",
    pricingUrl: "https://developers.openai.com/api/docs/pricing",
    keysUrl: "https://platform.openai.com/api-keys",
    billingNote:
      "OpenAI API usage is billed separately from ChatGPT Free/Plus/Go. Some plans include API credits — check your account.",
    freeTierNote: "Treated as paid unless your OpenAI dashboard shows applicable API credits.",
    lastVerifiedAt: "2026-12-07",
    verification:
      "Not reachable from the build environment (network policy). Implemented against the documented Responses and Images APIs; not tested with a real key. Model list is fetched live from GET /v1/models.",
    knownLimitations: [
      "Image generation runs only when you turn on “Generate image” for a message; it is billed as a separate image cost.",
      "Some image models require organization verification on the OpenAI platform.",
    ],
  },
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    defaultRolePreset: "google_data",
    canGenerateText: true,
    canGenerateImages: false,
    canUseMcpTools: true,
    canHostMcpServer: false,
    supportsOAuthForInference: false,
    supportsApiKeyInference: true,
    supportedTransports: ["https (Gemini Developer API, SSE streaming)"],
    supportsModelListing: true,
    fallbackModels: [],
    envKey: "GEMINI_API_KEY",
    keyPrefixHint: "AIza",
    documentationUrl: "https://ai.google.dev/gemini-api/docs",
    pricingUrl: "https://ai.google.dev/gemini-api/docs/pricing",
    keysUrl: "https://aistudio.google.com/apikey",
    billingNote:
      "A Gemini app subscription (Google One AI) is not a Gemini API key. Create a key in Google AI Studio.",
    freeTierNote:
      "Google documents a Gemini Developer API free tier for selected models, with rate limits and different data-use terms. Mark the connection as free tier only if your key is on it.",
    lastVerifiedAt: "2026-12-07",
    verification:
      "Endpoint reachability checked from the build environment (GET /v1beta/models → 403 without a key). Not tested with a real key. Model list is fetched live.",
    knownLimitations: [
      "Private Google data (Gmail, Drive, Calendar) needs a Google MCP server added in Integrations; the Gemini API alone does not access it.",
      "Google Search grounding is optional per participant, may be billed separately, and is not combined with MCP tools in the same request.",
    ],
  },
  perplexity: {
    id: "perplexity",
    name: "Perplexity",
    defaultRolePreset: "research",
    canGenerateText: true,
    canGenerateImages: false,
    canUseMcpTools: false,
    canHostMcpServer: true,
    officialMcpServerUrl: "https://api.perplexity.ai/mcp",
    supportsOAuthForInference: false,
    supportsApiKeyInference: true,
    supportedTransports: ["https (Sonar chat completions, SSE streaming)"],
    supportsModelListing: false,
    fallbackModels: [
      { id: "sonar", label: "Sonar" },
      { id: "sonar-pro", label: "Sonar Pro" },
      { id: "sonar-reasoning-pro", label: "Sonar Reasoning Pro" },
    ],
    envKey: "PERPLEXITY_API_KEY",
    keyPrefixHint: "pplx-",
    documentationUrl: "https://docs.perplexity.ai/",
    pricingUrl: "https://docs.perplexity.ai/getting-started/pricing",
    keysUrl: "https://www.perplexity.ai/account/api",
    billingNote:
      "The Perplexity API Platform is pay-as-you-go and separate from Perplexity Pro. Its help center says no complimentary API credits are included.",
    freeTierNote: "No free tier assumed. Stays off until you add a key and enable paid requests.",
    lastVerifiedAt: "2026-12-07",
    verification:
      "Not reachable from the build environment (network policy). Implemented against the documented chat completions API; not tested with a real key. No model-listing endpoint is used, so the model allowlist must be re-checked against Perplexity's docs.",
    knownLimitations: [
      "Sonar models do not take ArcO's MCP tools; Perplexity searches the web itself and returns citations.",
      "Testing the connection sends one minimal request, which Perplexity bills.",
    ],
  },
  unresolved: {
    id: "unresolved",
    name: "Provider not chosen",
    defaultRolePreset: "social_media",
    canGenerateText: false,
    canGenerateImages: false,
    canUseMcpTools: false,
    canHostMcpServer: false,
    supportsOAuthForInference: false,
    supportsApiKeyInference: false,
    supportedTransports: [],
    supportsModelListing: false,
    fallbackModels: [],
    documentationUrl: "",
    pricingUrl: "",
    billingNote: "",
    freeTierNote: "",
    lastVerifiedAt: "2026-12-07",
    verification: "Muse's provider has not been identified. No endpoint is invented.",
    knownLimitations: [
      "Tell ArcO which service “Muse” is, or assign this participant to a connected provider in its settings.",
    ],
  },
};

export const LIVE_PROVIDERS: ProviderId[] = ["anthropic", "openai", "gemini", "perplexity"];

export function providerInfo(id: string): ProviderCapabilities {
  return PROVIDERS[(id as ProviderId) in PROVIDERS ? (id as ProviderId) : "unresolved"];
}
