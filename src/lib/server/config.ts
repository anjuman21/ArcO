import "server-only";

function int(name: string, fallback: number): number {
  const v = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export const config = {
  get isProduction() {
    return process.env.NODE_ENV === "production";
  },
  get demoMode() {
    return (process.env.DEMO_MODE ?? "true") !== "false";
  },
  get maxParallelParticipants() {
    return int("MAX_PARALLEL_PARTICIPANTS", 5);
  },
  get participantTimeoutMs() {
    return int("PARTICIPANT_TIMEOUT_MS", 90_000);
  },
  get maxOutputTokens() {
    return int("MAX_OUTPUT_TOKENS", 3000);
  },
  get allowPrivateMcp() {
    return process.env.ARCO_ALLOW_PRIVATE_MCP === "true";
  },
  /** Max characters accepted in one user message. */
  maxMessageChars: 16_000,
  /** Max characters of a single MCP tool result passed back to a model. */
  maxToolResultChars: 12_000,
  /** Max tool-call iterations a participant may make in one response. */
  maxToolIterations: 4,
  /** How long a write-capable tool call waits for the host's approval. */
  toolApprovalTimeoutMs: 5 * 60_000,
};
