import "server-only";
import { requireOwner } from "./auth";
import { ArcoHttpError } from "./http";

/** Simple per-owner, per-bucket token bucket (single-process). */
const g = globalThis as unknown as { __arcoBuckets?: Map<string, { tokens: number; at: number }> };
const buckets = (g.__arcoBuckets ??= new Map());

const LIMITS: Record<string, { perMinute: number }> = {
  default: { perMinute: 240 },
  message: { perMinute: 30 },
  connection: { perMinute: 20 },
  mcp: { perMinute: 30 },
  auth: { perMinute: 10 },
};

export function rateLimit(key: string, bucket: keyof typeof LIMITS) {
  const { perMinute } = LIMITS[bucket];
  const id = `${bucket}:${key}`;
  const now = Date.now();
  const b = buckets.get(id) ?? { tokens: perMinute, at: now };
  b.tokens = Math.min(perMinute, b.tokens + ((now - b.at) / 60_000) * perMinute);
  b.at = now;
  if (b.tokens < 1) {
    buckets.set(id, b);
    throw new ArcoHttpError(429, "Too many requests. Please wait a moment.");
  }
  b.tokens -= 1;
  buckets.set(id, b);
}

/**
 * Authenticates the host, rejects cross-origin state changes (CSRF defence on top of
 * SameSite cookies) and applies rate limits. Returns the owner id.
 */
export async function owner(req: Request, bucket: keyof typeof LIMITS = "default"): Promise<string> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    const origin = req.headers.get("origin");
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    if (origin && host && new URL(origin).host !== host) throw new ArcoHttpError(403, "Cross-origin request blocked.");
  }
  const ownerId = await requireOwner();
  rateLimit(ownerId, bucket);
  return ownerId;
}
