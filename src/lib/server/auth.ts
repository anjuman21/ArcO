import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { db, schema } from "@/lib/db";
import { ArcoHttpError } from "./http";

/**
 * Single-host authentication (spec §5.1: single-user host experience).
 * - Production: the host signs in with ARCO_OWNER_PASSWORD; an HMAC-signed,
 *   HTTP-only, SameSite=Lax cookie holds the session.
 * - Development without a password: requests run as the local host account.
 */

export const SESSION_COOKIE = "arco_session";
const SESSION_TTL_S = 60 * 60 * 24 * 14;

function secret(): Buffer {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 16) throw new Error("AUTH_SECRET must be set (32+ random bytes).");
  return Buffer.from(s);
}

export function passwordAuthEnabled() {
  return Boolean(process.env.ARCO_OWNER_PASSWORD) || process.env.NODE_ENV === "production";
}

export function signSession(sub: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ sub, exp: Math.floor(now / 1000) + SESSION_TTL_S })).toString("base64url");
  const sig = createHmac("sha256", secret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySession(token: string | undefined, now = Date.now()): string | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  // Compare the exact encoded text: decoding first would accept alternative spellings of the same signature.
  const expected = Buffer.from(createHmac("sha256", secret()).update(payload).digest("base64url"));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString()) as { sub: string; exp: number };
    if (data.exp * 1000 < now) return null;
    return data.sub;
  } catch {
    return null;
  }
}

export function checkPassword(given: string): boolean {
  const expected = process.env.ARCO_OWNER_PASSWORD;
  if (!expected) return false;
  const a = createHmac("sha256", secret()).update(given).digest();
  const b = createHmac("sha256", secret()).update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function ensureUser(authSubject: string): Promise<string> {
  const existing = await db().select().from(schema.users).where(eq(schema.users.authSubject, authSubject));
  if (existing[0]) return existing[0].id;
  const [row] = await db()
    .insert(schema.users)
    .values({ authSubject })
    .onConflictDoUpdate({ target: schema.users.authSubject, set: { updatedAt: new Date() } })
    .returning({ id: schema.users.id });
  await db().insert(schema.appSettings).values({ ownerId: row.id }).onConflictDoNothing();
  return row.id;
}

export const OWNER_SUBJECT = "host";

/** Returns the signed-in owner's user id, or throws 401. */
export async function requireOwner(): Promise<string> {
  if (!passwordAuthEnabled()) return ensureUser(OWNER_SUBJECT);
  const jar = await cookies();
  const sub = verifySession(jar.get(SESSION_COOKIE)?.value);
  if (!sub) throw new ArcoHttpError(401, "Sign in required.");
  return ensureUser(sub);
}

export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: SESSION_TTL_S,
};
