import "server-only";
import { ZodError, type ZodType } from "zod";
import { ArcoError } from "@/lib/errors";
import { log } from "./redact";
import { SsrfError } from "./ssrf";
import { VaultError } from "./vault";

export class ArcoHttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function parseJson<T>(req: Request, schema: ZodType<T>, maxBytes = 64_000): Promise<T> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > maxBytes) throw new ArcoHttpError(413, "Request body too large.");
  const text = await req.text();
  if (text.length > maxBytes) throw new ArcoHttpError(413, "Request body too large.");
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new ArcoHttpError(400, "Invalid JSON.");
  }
  return schema.parse(body);
}

/** Wraps a route handler: consistent JSON errors, no stack traces or secrets to the client. */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof ArcoHttpError) {
        return Response.json({ error: err.message, ...err.details }, { status: err.status });
      }
      if (err instanceof ZodError) {
        return Response.json(
          { error: "Invalid input.", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) },
          { status: 400 },
        );
      }
      if (err instanceof SsrfError) return Response.json({ error: err.message }, { status: 400 });
      if (err instanceof VaultError) return Response.json({ error: err.message }, { status: 500 });
      if (err instanceof ArcoError) return Response.json({ error: err.message, code: err.code }, { status: 400 });
      log("route_error", { message: err instanceof Error ? err.message : String(err) });
      return Response.json({ error: "Internal error." }, { status: 500 });
    }
  };
}

export const notFound = () => new ArcoHttpError(404, "Not found.");

export type Params<T> = { params: Promise<T> };
