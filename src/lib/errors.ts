/** User-facing error codes (spec §15). Shared by server and client. */
export const ERROR_CODES = [
  "invalid_credentials",
  "permission_denied",
  "unsupported_model",
  "rate_limited",
  "quota_exceeded",
  "timeout",
  "network_error",
  "provider_unavailable",
  "tool_approval_required",
  "tool_execution_failed",
  "setup_required",
  "paid_requests_disabled",
  "budget_exceeded",
  "cancelled",
  "unknown_error",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_COPY: Record<ErrorCode, { title: string; action: string; retryable: boolean }> = {
  invalid_credentials: { title: "Invalid credentials", action: "Check the API key in Participants → Providers.", retryable: false },
  permission_denied: { title: "Permission denied", action: "The key cannot use this model or feature. Check the provider dashboard.", retryable: false },
  unsupported_model: { title: "Model not available", action: "Pick another model in the participant settings.", retryable: false },
  rate_limited: { title: "Rate limited", action: "Wait a moment, then retry.", retryable: true },
  quota_exceeded: { title: "Quota exceeded", action: "The provider quota or credit is used up. Check your provider account.", retryable: false },
  timeout: { title: "Timed out", action: "Retry, or reduce the request size.", retryable: true },
  network_error: { title: "Network error", action: "Check connectivity, then retry.", retryable: true },
  provider_unavailable: { title: "Provider unavailable", action: "The provider had a server error. Retry shortly.", retryable: true },
  tool_approval_required: { title: "Tool approval required", action: "Approve or deny the pending tool call.", retryable: false },
  tool_execution_failed: { title: "Tool failed", action: "Check the MCP server in Integrations.", retryable: true },
  setup_required: { title: "Setup required", action: "Connect a provider for this participant.", retryable: false },
  paid_requests_disabled: { title: "Paid requests are off", action: "Enable paid requests in Settings and on the provider connection.", retryable: true },
  budget_exceeded: { title: "Budget limit reached", action: "Raise the budget or request limit in Settings.", retryable: true },
  cancelled: { title: "Cancelled", action: "Retry this participant if you still need it.", retryable: true },
  unknown_error: { title: "Something went wrong", action: "Retry. If it keeps failing, test the connection.", retryable: true },
};

export class ArcoError extends Error {
  constructor(
    public code: ErrorCode,
    message?: string,
    public httpStatus?: number,
  ) {
    super(message ?? ERROR_COPY[code].title);
  }
}

/** Maps an HTTP status from a provider API to a user-facing error code. */
export function errorCodeFromStatus(status: number, bodyText = ""): ErrorCode {
  const body = bodyText.toLowerCase();
  if (status === 401) return "invalid_credentials";
  if (status === 403) return body.includes("quota") || body.includes("billing") ? "quota_exceeded" : "permission_denied";
  if (status === 404) return body.includes("model") ? "unsupported_model" : "provider_unavailable";
  if (status === 400 && body.includes("api key")) return "invalid_credentials";
  if (status === 400 && body.includes("model")) return "unsupported_model";
  if (status === 402) return "quota_exceeded";
  if (status === 429) {
    return body.includes("quota") || body.includes("insufficient") || body.includes("billing") || body.includes("credit")
      ? "quota_exceeded"
      : "rate_limited";
  }
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "provider_unavailable";
  return "unknown_error";
}

export function toArcoError(err: unknown): ArcoError {
  if (err instanceof ArcoError) return err;
  if (err && typeof err === "object" && "name" in err) {
    const name = (err as { name?: string }).name;
    if (name === "AbortError") return new ArcoError("cancelled");
    if (name === "TimeoutError") return new ArcoError("timeout");
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|socket/i.test(msg)) return new ArcoError("network_error");
  return new ArcoError("unknown_error");
}
