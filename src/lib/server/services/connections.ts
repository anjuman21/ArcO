import "server-only";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ProviderConnection } from "@/lib/db/schema";
import { ArcoError, toArcoError } from "@/lib/errors";
import { adapterForProvider } from "@/lib/providers/factory";
import { LIVE_PROVIDERS, PROVIDERS, type ProviderId } from "@/lib/providers/registry";
import { ArcoHttpError, notFound } from "../http";
import { log } from "../redact";
import { ALLOWED_ENV_KEYS, credentialHint, deleteCredential, resolveCredential, storeCredential } from "../vault";

export async function getConnectionForOwner(ownerId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const [row] = await db()
    .select()
    .from(schema.providerConnections)
    .where(and(eq(schema.providerConnections.id, id), eq(schema.providerConnections.ownerId, ownerId)));
  if (!row) throw notFound();
  return row;
}

/** Client-safe view of a connection. Never includes the secret. */
export async function toConnectionDto(ownerId: string, c: ProviderConnection) {
  return {
    id: c.id,
    provider: c.provider,
    label: c.label,
    authType: c.authType,
    keyHint: await credentialHint(ownerId, c.credentialReference),
    status: c.status,
    billingTier: c.billingTier,
    paidRequestsEnabled: c.paidRequestsEnabled,
    monthlyBudgetUsd: Number(c.monthlyBudgetUsd),
    pricing: c.pricing ?? null,
    models: c.metadata?.models ?? [],
    modelsFetchedAt: c.metadata?.modelsFetchedAt ?? null,
    lastTestOk: c.metadata?.lastTestOk ?? null,
    lastTestMessage: c.metadata?.lastTestMessage ?? null,
    lastTestedAt: c.metadata?.lastTestedAt ?? null,
    createdAt: c.createdAt,
  };
}

export async function listConnections(ownerId: string) {
  const rows = await db().select().from(schema.providerConnections).where(eq(schema.providerConnections.ownerId, ownerId));
  return Promise.all(rows.map((r) => toConnectionDto(ownerId, r)));
}

export function availableEnvKeys() {
  return LIVE_PROVIDERS.filter((p) => {
    const name = PROVIDERS[p].envKey;
    return name && ALLOWED_ENV_KEYS.has(name) && Boolean(process.env[name]?.trim());
  });
}

export async function createConnection(
  ownerId: string,
  input: {
    provider: ProviderId;
    label?: string;
    apiKey?: string;
    useEnvKey?: boolean;
    billingTier: "free" | "paid";
    monthlyBudgetUsd?: number;
    pricing?: ProviderConnection["pricing"];
  },
) {
  if (!LIVE_PROVIDERS.includes(input.provider)) throw new ArcoHttpError(400, "Unsupported provider.");
  const info = PROVIDERS[input.provider];
  let credentialReference: string;
  let authType: string;
  if (input.useEnvKey) {
    if (!availableEnvKeys().includes(input.provider)) throw new ArcoHttpError(400, `${info.envKey} is not set on the server.`);
    credentialReference = `env:${info.envKey}`;
    authType = "env_key";
  } else {
    if (!input.apiKey?.trim()) throw new ArcoHttpError(400, "An API key is required.");
    credentialReference = await storeCredential(ownerId, `provider:${input.provider}`, input.apiKey);
    authType = "api_key";
  }
  const [row] = await db()
    .insert(schema.providerConnections)
    .values({
      ownerId,
      provider: input.provider,
      label: input.label?.trim() || info.name,
      authType,
      credentialReference,
      status: "disconnected",
      billingTier: input.billingTier,
      paidRequestsEnabled: false, // never enabled automatically (spec §2.6 rule 5)
      monthlyBudgetUsd: String(input.monthlyBudgetUsd ?? 2),
      pricing: input.pricing ?? null,
    })
    .returning();
  return row;
}

export async function updateConnection(
  ownerId: string,
  id: string,
  patch: {
    label?: string;
    apiKey?: string;
    billingTier?: "free" | "paid";
    paidRequestsEnabled?: boolean;
    monthlyBudgetUsd?: number;
    pricing?: ProviderConnection["pricing"];
  },
) {
  const conn = await getConnectionForOwner(ownerId, id);
  const set: Partial<typeof schema.providerConnections.$inferInsert> = {};
  if (patch.label !== undefined) set.label = patch.label;
  if (patch.billingTier !== undefined) set.billingTier = patch.billingTier;
  if (patch.paidRequestsEnabled !== undefined) set.paidRequestsEnabled = patch.paidRequestsEnabled;
  if (patch.monthlyBudgetUsd !== undefined) set.monthlyBudgetUsd = String(patch.monthlyBudgetUsd);
  if (patch.pricing !== undefined) set.pricing = patch.pricing;
  if (patch.apiKey?.trim()) {
    const ref = await storeCredential(ownerId, `provider:${conn.provider}`, patch.apiKey);
    await deleteCredential(ownerId, conn.credentialReference);
    set.credentialReference = ref;
    set.authType = "api_key";
    set.status = "disconnected"; // must be re-tested
  }
  const [row] = await db().update(schema.providerConnections).set(set).where(eq(schema.providerConnections.id, id)).returning();
  return row;
}

/** Tests a connection with a real request and stores the verified model list. */
export async function testConnection(ownerId: string, id: string, opts: { allowPaidTest?: boolean } = {}) {
  const conn = await getConnectionForOwner(ownerId, id);
  if (conn.provider === "perplexity" && !opts.allowPaidTest) {
    throw new ArcoHttpError(409, "Testing Perplexity sends one minimal billed request. Confirm to continue.", {
      requiresPaidTestConfirmation: true,
    });
  }
  const now = new Date().toISOString();
  let metadata = { ...conn.metadata };
  let status = "connected";
  try {
    const key = await resolveCredential(ownerId, conn.credentialReference);
    if (!key) throw new ArcoError("invalid_credentials", "No API key is stored for this connection.");
    const adapter = adapterForProvider(conn.provider, key);
    const result = await adapter.testConnection();
    const models = await adapter.listModels();
    metadata = {
      ...metadata,
      models: models.map((m) => ({ id: m.id, label: m.label, capabilities: m.capabilities as Record<string, boolean> })),
      modelsFetchedAt: now,
      lastTestOk: true,
      lastTestMessage: result.message,
      lastTestedAt: now,
    };
    log("connection_test", { provider: conn.provider, connectionId: id, ok: true, models: models.length });
  } catch (err) {
    const e = toArcoError(err);
    status = "needs_attention";
    metadata = { ...metadata, lastTestOk: false, lastTestMessage: `${e.code}: ${e.message}`, lastTestedAt: now };
    log("connection_test", { provider: conn.provider, connectionId: id, ok: false, code: e.code });
  }
  const [row] = await db()
    .update(schema.providerConnections)
    .set({ status, metadata })
    .where(eq(schema.providerConnections.id, id))
    .returning();
  return row;
}

export async function deleteConnection(ownerId: string, id: string) {
  const conn = await getConnectionForOwner(ownerId, id);
  await db().transaction(async (tx) => {
    // Participants that used it return to an honest setup-required state.
    await tx
      .update(schema.participants)
      .set({ providerConnectionId: null, enabled: false })
      .where(eq(schema.participants.providerConnectionId, id));
    await tx.delete(schema.providerConnections).where(eq(schema.providerConnections.id, id));
  });
  await deleteCredential(ownerId, conn.credentialReference);
}

/** Deletes all stored credentials and provider connections (data deletion path). */
export async function deleteAllCredentials(ownerId: string) {
  const conns = await db().select().from(schema.providerConnections).where(eq(schema.providerConnections.ownerId, ownerId));
  for (const c of conns) await deleteConnection(ownerId, c.id);
  await db().update(schema.mcpServers).set({ credentialReference: null, status: "disconnected" }).where(eq(schema.mcpServers.ownerId, ownerId));
  await db().delete(schema.credentials).where(eq(schema.credentials.ownerId, ownerId));
}
