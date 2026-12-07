/**
 * Removes secrets from strings and objects before they are logged or shown.
 * Used for logs, error messages and sanitized tool arguments/results.
 */
const SECRET_PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_\-]{8,}/g,
  /sk-(?:proj-)?[A-Za-z0-9_\-]{16,}/g,
  /pplx-[A-Za-z0-9]{16,}/g,
  /AIza[0-9A-Za-z_\-]{20,}/g,
  /(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=\-]{8,}/gi,
  /(?<=[?&](?:key|api_key|apikey|token|access_token)=)[^&\s"']+/gi,
  /ya29\.[0-9A-Za-z_\-]+/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
];

const SECRET_KEYS = /^(authorization|api[-_]?key|x-api-key|x-goog-api-key|token|access_token|refresh_token|secret|password|cookie|set-cookie)$/i;

export function redactString(input: string): string {
  let out = input;
  for (const p of SECRET_PATTERNS) out = out.replace(p, "[redacted]");
  return out;
}

export function redact<T>(value: T, depth = 0): T {
  if (depth > 8) return "[truncated]" as T;
  if (typeof value === "string") return redactString(value) as T;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEYS.test(k) ? "[redacted]" : redact(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

/** Structured, secret-free log line. Prompt content is never logged. */
export function log(event: string, fields: Record<string, unknown> = {}) {
  if (process.env.NODE_ENV === "test" && !process.env.ARCO_LOG_IN_TESTS) return;
  console.log(JSON.stringify(redact({ t: new Date().toISOString(), event, ...fields })));
}
