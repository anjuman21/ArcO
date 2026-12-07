import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/**
 * Credential vault. Secrets are encrypted with AES-256-GCM using a key that lives
 * outside the database (CREDENTIAL_ENCRYPTION_KEY). Ciphertext is bound to the owner
 * and purpose via additional authenticated data, so a row cannot be swapped onto
 * another owner or connection. Plaintext never leaves the server.
 */

function key(): Buffer {
  const raw = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!raw) {
    throw new VaultError(
      "CREDENTIAL_ENCRYPTION_KEY is not set. Generate one (see .env.example) before storing keys.",
    );
  }
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) throw new VaultError("CREDENTIAL_ENCRYPTION_KEY must be 32 bytes, base64-encoded.");
  return buf;
}

export class VaultError extends Error {}

export function encryptSecret(plaintext: string, aad: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

export function decryptSecret(enc: { ciphertext: string; iv: string; authTag: string }, aad: string) {
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(enc.iv, "base64"));
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(enc.authTag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(enc.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

const aadFor = (ownerId: string, purpose: string) => `arco:v1:${ownerId}:${purpose}`;

export async function storeCredential(ownerId: string, purpose: string, secret: string): Promise<string> {
  const trimmed = secret.trim();
  if (!trimmed) throw new VaultError("Empty secret");
  const enc = encryptSecret(trimmed, aadFor(ownerId, purpose));
  const [row] = await db()
    .insert(schema.credentials)
    .values({ ownerId, purpose, ...enc, hint: trimmed.length >= 8 ? trimmed.slice(-4) : null })
    .returning({ id: schema.credentials.id });
  return row.id;
}

/** Resolves a credential reference ("<uuid>" or "env:NAME") to the secret. Server-side only. */
export async function resolveCredential(ownerId: string, reference: string | null | undefined): Promise<string | null> {
  if (!reference) return null;
  if (reference.startsWith("env:")) {
    const name = reference.slice(4);
    if (!ALLOWED_ENV_KEYS.has(name)) return null;
    return process.env[name]?.trim() || null;
  }
  const [row] = await db()
    .select()
    .from(schema.credentials)
    .where(and(eq(schema.credentials.id, reference), eq(schema.credentials.ownerId, ownerId)));
  if (!row) return null;
  return decryptSecret(row, aadFor(ownerId, row.purpose));
}

export async function credentialHint(ownerId: string, reference: string | null | undefined): Promise<string | null> {
  if (!reference) return null;
  if (reference.startsWith("env:")) return `server env ${reference.slice(4)}`;
  const [row] = await db()
    .select({ hint: schema.credentials.hint })
    .from(schema.credentials)
    .where(and(eq(schema.credentials.id, reference), eq(schema.credentials.ownerId, ownerId)));
  return row?.hint ? `…${row.hint}` : row ? "stored" : null;
}

export async function deleteCredential(ownerId: string, reference: string | null | undefined) {
  if (!reference || reference.startsWith("env:")) return;
  await db()
    .delete(schema.credentials)
    .where(and(eq(schema.credentials.id, reference), eq(schema.credentials.ownerId, ownerId)));
}

export const ALLOWED_ENV_KEYS = new Set([
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "PERPLEXITY_API_KEY",
]);
