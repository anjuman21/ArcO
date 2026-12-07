import { ArcoError, errorCodeFromStatus, toArcoError } from "@/lib/errors";
import { redactString } from "@/lib/server/redact";

/** POST/GET JSON to a provider; maps non-2xx to a user-facing error without leaking secrets. */
export async function providerFetch(url: string, init: RequestInit & { timeoutMs?: number }): Promise<Response> {
  const timeout = AbortSignal.timeout(init.timeoutMs ?? 90_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (err) {
    if (init.signal?.aborted) throw new ArcoError("cancelled");
    if (timeout.aborted) throw new ArcoError("timeout");
    throw toArcoError(err);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const code = errorCodeFromStatus(res.status, body);
    throw new ArcoError(code, providerErrorMessage(res.status, body), res.status);
  }
  return res;
}

/** Extracts a short, secret-free message from a provider error body. */
export function providerErrorMessage(status: number, body: string): string {
  let msg = "";
  try {
    const j = JSON.parse(body);
    msg = j?.error?.message ?? j?.message ?? j?.detail ?? (typeof j?.error === "string" ? j.error : "");
  } catch {
    msg = "";
  }
  const clean = redactString(String(msg)).replace(/\s+/g, " ").slice(0, 240);
  return clean ? `HTTP ${status}: ${clean}` : `HTTP ${status}`;
}

export type SseEvent = { event?: string; data: string };

/** Parses a text/event-stream response body into events. */
export async function* parseSse(body: ReadableStream<Uint8Array> | null, signal?: AbortSignal): AsyncGenerator<SseEvent> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event: string | undefined;
  let data: string[] = [];
  const flush = (): SseEvent | null => {
    if (data.length === 0) {
      event = undefined;
      return null;
    }
    const out = { event, data: data.join("\n") };
    event = undefined;
    data = [];
    return out;
  };
  try {
    while (true) {
      if (signal?.aborted) throw new ArcoError("cancelled");
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.search(/\r?\n/)) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + (buffer[idx] === "\r" ? 2 : 1));
        if (line === "") {
          const ev = flush();
          if (ev) yield ev;
        } else if (line.startsWith(":")) {
          continue;
        } else {
          const colon = line.indexOf(":");
          const field = colon === -1 ? line : line.slice(0, colon);
          const val = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
          if (field === "event") event = val;
          else if (field === "data") data.push(val);
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        else if (line.startsWith("event:")) event = line.slice(6).trim();
      }
    }
    const last = flush();
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

export function safeJson<T = unknown>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** Merges consecutive same-role turns (required by APIs that enforce alternation). */
export function mergeAlternating<T extends { role: string; content: string }>(turns: T[]): T[] {
  const out: T[] = [];
  for (const t of turns) {
    const prev = out[out.length - 1];
    if (prev && prev.role === t.role) prev.content = `${prev.content}\n\n${t.content}`;
    else out.push({ ...t });
  }
  return out;
}

/** Provider stream payloads are untyped JSON; adapters read them defensively. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StreamPayload = Record<string, any>;
