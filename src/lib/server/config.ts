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
  get toolApprovalTimeoutMs() {
    return int("TOOL_APPROVAL_TIMEOUT_MS", 5 * 60_000);
  },
  /**
   * Wall-clock budget for one background job (a round, a retry or a synthesis), counted from the
   * request that started it. On Vercel it must end before the function's maxDuration (300 s), so
   * the default there is 280 s; elsewhere it is unlimited unless ARCO_MAX_RUN_SECONDS is set.
   */
  get maxRunMs() {
    const s = int("ARCO_MAX_RUN_SECONDS", 0);
    if (s) return s * 1000;
    return process.env.VERCEL ? 280_000 : Number.POSITIVE_INFINITY;
  },
  /** How often running work writes its heartbeat and checks for a Stop request. */
  heartbeatMs: 2_000,
  /** Work whose heartbeat is older than this is treated as dead (its server instance stopped). */
  staleAfterMs: 45_000,
};
