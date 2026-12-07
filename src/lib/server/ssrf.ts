import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { config } from "./config";

/**
 * SSRF protection for user-provided URLs (MCP servers).
 * - Only https (http only in trusted local mode).
 * - Resolves DNS and blocks private, loopback, link-local, CGNAT, multicast and
 *   reserved ranges unless ARCO_ALLOW_PRIVATE_MCP=true.
 * - Redirects are followed manually and every hop is re-validated.
 * - Connection timeout on every request.
 *
 * Residual risk: DNS can change between validation and connect (rebinding).
 * Deploy behind an egress firewall for defence in depth.
 */

export class SsrfError extends Error {}

function ipv4ToInt(ip: string) {
  return ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

const V4_BLOCKS: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    const n = ipv4ToInt(ip);
    return V4_BLOCKS.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (n & mask) === (ipv4ToInt(base) & mask);
    });
  }
  if (family === 6) {
    const lower = ip.toLowerCase().replace(/^\[|\]$/g, "");
    if (lower === "::" || lower === "::1") return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(lower)) return true; // hex-form mapped v4: block conservatively
    const first = Number.parseInt(lower.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (lower.startsWith("64:ff9b:")) return true; // NAT64
    if (lower.startsWith("2001:db8")) return true; // documentation
    return false;
  }
  return true; // not an IP: treat as unsafe
}

export async function assertSafeUrl(raw: string, opts: { allowPrivate?: boolean } = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfError("Not a valid URL.");
  }
  const allowPrivate = opts.allowPrivate ?? config.allowPrivateMcp;
  if (url.protocol !== "https:" && !(allowPrivate && url.protocol === "http:")) {
    throw new SsrfError("Only https:// URLs are allowed.");
  }
  if (url.username || url.password) throw new SsrfError("URLs with embedded credentials are not allowed.");
  if (allowPrivate) return url;

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    throw new SsrfError("Local and internal hostnames are blocked.");
  }
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true }).catch(() => {
    throw new SsrfError("The hostname could not be resolved.");
  });
  if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new SsrfError("This URL resolves to a private or reserved network address.");
  }
  return url;
}

const MAX_REDIRECTS = 3;

/** fetch() for user-supplied endpoints: validates every hop, bounded time. */
export async function safeFetch(input: string | URL | Request, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response> {
  let target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let currentInit: RequestInit = input instanceof Request ? { ...requestToInit(input), ...init } : init;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafeUrl(target);
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = currentInit.signal ? AbortSignal.any([currentInit.signal, timeout]) : timeout;
    const res = await fetch(target, { ...currentInit, signal, redirect: "manual" });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      const next = new URL(res.headers.get("location")!, target);
      if (next.origin !== new URL(target).origin) {
        // Never forward credentials to another origin.
        const headers = new Headers(currentInit.headers);
        headers.delete("authorization");
        for (const h of [...headers.keys()]) if (/key|token|auth/i.test(h)) headers.delete(h);
        currentInit = { ...currentInit, headers };
      }
      target = next.href;
      continue;
    }
    return res;
  }
  throw new SsrfError("Too many redirects.");
}

function requestToInit(req: Request): RequestInit {
  return { method: req.method, headers: req.headers, body: req.body, signal: req.signal, duplex: "half" } as RequestInit;
}
