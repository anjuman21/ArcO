import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Participant, ProviderConnection, Role } from "@/lib/db/schema";
import { toArcoError } from "@/lib/errors";
import { adapterForConnection } from "@/lib/providers/factory";
import { providerInfo } from "@/lib/providers/registry";
import { ArcoHttpError, notFound } from "../http";
import { getConnectionForOwner } from "./connections";
import { ensurePresetRoles, getRoomForOwner } from "./rooms";

export type ParticipantState = "simulated" | "connected" | "setup_required" | "needs_attention" | "unsupported";

export function participantState(p: Participant, conn: ProviderConnection | null): { state: ParticipantState; reason: string } {
  if (p.mode === "demo") return { state: "simulated", reason: "Demo mode: replies are simulated." };
  if (p.provider === "unresolved" && !conn) {
    return { state: "setup_required", reason: "Provider connection required. Muse's service has not been identified yet." };
  }
  if (!conn) return { state: "setup_required", reason: `Connect ${providerInfo(p.provider).name} in Participants → Providers.` };
  if (conn.status !== "connected") return { state: "needs_attention", reason: "The provider connection has not passed a test." };
  if (!p.modelId) return { state: "setup_required", reason: "Choose a model." };
  return { state: "connected", reason: conn.billingTier === "free" ? "Connected (free tier)" : "Connected (paid API)" };
}

export async function getParticipantForOwner(ownerId: string, participantId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(participantId)) throw notFound();
  const [row] = await db()
    .select({ p: schema.participants })
    .from(schema.participants)
    .innerJoin(schema.rooms, eq(schema.rooms.id, schema.participants.roomId))
    .where(and(eq(schema.participants.id, participantId), eq(schema.rooms.ownerId, ownerId)));
  if (!row) throw notFound();
  return row.p;
}

export async function participantDto(p: Participant, role: Role | undefined, conn: ProviderConnection | null) {
  const { state, reason } = participantState(p, conn);
  return {
    id: p.id,
    roomId: p.roomId,
    displayName: p.displayName,
    provider: p.provider,
    providerName: providerInfo(p.provider).name,
    roleId: p.roleId,
    roleName: role?.name ?? "Custom role",
    roleInstructions: p.roleInstructions,
    modelId: p.modelId,
    enabled: p.enabled,
    mode: p.mode,
    isHeadmaster: p.isHeadmaster,
    providerConnectionId: p.providerConnectionId,
    connectionLabel: conn?.label ?? null,
    billingTier: conn?.billingTier ?? null,
    toolPermissions: p.toolPermissions,
    contextSharing: p.contextSharing,
    options: p.options,
    state,
    stateReason: reason,
    availableModels: conn?.metadata?.models ?? [],
    sortOrder: p.sortOrder,
  };
}
export type ParticipantDto = Awaited<ReturnType<typeof participantDto>>;

export async function listParticipants(ownerId: string, roomId: string) {
  await getRoomForOwner(ownerId, roomId);
  const rows = await db()
    .select({ p: schema.participants, role: schema.roles, conn: schema.providerConnections })
    .from(schema.participants)
    .leftJoin(schema.roles, eq(schema.roles.id, schema.participants.roleId))
    .leftJoin(schema.providerConnections, eq(schema.providerConnections.id, schema.participants.providerConnectionId))
    .where(eq(schema.participants.roomId, roomId))
    .orderBy(asc(schema.participants.sortOrder), asc(schema.participants.createdAt));
  return Promise.all(rows.map((r) => participantDto(r.p, r.role ?? undefined, r.conn)));
}

export async function listRoles(ownerId: string) {
  await ensurePresetRoles();
  const rows = await db().select().from(schema.roles);
  return rows.filter((r) => r.ownerId === null || r.ownerId === ownerId);
}

export async function createRole(ownerId: string, input: { name: string; description?: string; systemInstructions: string }) {
  const [row] = await db()
    .insert(schema.roles)
    .values({ ownerId, name: input.name, description: input.description ?? "", systemInstructions: input.systemInstructions })
    .returning();
  return row;
}

async function roleForOwner(ownerId: string, roleId: string) {
  const [role] = await db().select().from(schema.roles).where(eq(schema.roles.id, roleId));
  if (!role || (role.ownerId !== null && role.ownerId !== ownerId)) throw new ArcoHttpError(400, "Unknown role.");
  return role;
}

export async function addParticipant(
  ownerId: string,
  roomId: string,
  input: { displayName: string; roleId: string; providerConnectionId?: string | null; modelId?: string | null; mode: "demo" | "live" },
) {
  await getRoomForOwner(ownerId, roomId);
  const role = await roleForOwner(ownerId, input.roleId);
  let provider = "unresolved";
  if (input.providerConnectionId) {
    const conn = await getConnectionForOwner(ownerId, input.providerConnectionId);
    provider = conn.provider;
    if (input.modelId) assertModelAvailable(conn, input.modelId);
  }
  const existing = await db().select({ s: schema.participants.sortOrder }).from(schema.participants).where(eq(schema.participants.roomId, roomId));
  const [p] = await db()
    .insert(schema.participants)
    .values({
      roomId,
      displayName: input.displayName,
      provider,
      roleId: role.id,
      roleInstructions: role.systemInstructions,
      providerConnectionId: input.providerConnectionId ?? null,
      modelId: input.mode === "live" ? (input.modelId ?? null) : null,
      mode: input.mode,
      enabled: input.mode === "demo" || Boolean(input.providerConnectionId && input.modelId),
      sortOrder: Math.max(-1, ...existing.map((e) => e.s)) + 1,
    })
    .returning();
  return p;
}

function assertModelAvailable(conn: ProviderConnection, modelId: string) {
  const models = conn.metadata?.models ?? [];
  if (!models.some((m) => m.id === modelId)) {
    throw new ArcoHttpError(400, "That model is not in the verified model list for this connection. Test the connection to refresh it.");
  }
}

export type ParticipantPatch = {
  displayName?: string;
  enabled?: boolean;
  roleId?: string;
  roleInstructions?: string;
  modelId?: string | null;
  providerConnectionId?: string | null;
  mode?: "demo" | "live";
  toolPermissions?: string[];
  contextSharing?: "recent" | "current_only";
  options?: { googleSearchGrounding?: boolean; imageModelId?: string | null };
};

/**
 * Updates a participant. A model change touches only `modelId`: the participant id,
 * role, role instructions, room membership and message history are unchanged.
 */
export async function updateParticipant(ownerId: string, participantId: string, patch: ParticipantPatch) {
  const current = await getParticipantForOwner(ownerId, participantId);
  const set: Partial<typeof schema.participants.$inferInsert> = {};
  if (patch.displayName !== undefined) set.displayName = patch.displayName;
  if (patch.contextSharing !== undefined) set.contextSharing = patch.contextSharing;
  if (patch.mode !== undefined) set.mode = patch.mode;
  if (patch.roleId !== undefined && patch.roleId !== current.roleId) {
    const role = await roleForOwner(ownerId, patch.roleId);
    set.roleId = role.id;
    set.roleInstructions = patch.roleInstructions ?? role.systemInstructions;
  } else if (patch.roleInstructions !== undefined) {
    set.roleInstructions = patch.roleInstructions;
  }
  let conn: ProviderConnection | null = null;
  const connId = patch.providerConnectionId !== undefined ? patch.providerConnectionId : current.providerConnectionId;
  if (connId) conn = await getConnectionForOwner(ownerId, connId);
  if (patch.providerConnectionId !== undefined) {
    set.providerConnectionId = patch.providerConnectionId;
    if (conn) {
      if (current.provider !== "unresolved" && conn.provider !== current.provider) {
        throw new ArcoHttpError(400, `This participant uses ${providerInfo(current.provider).name}. Add a new participant for another provider.`);
      }
      set.provider = conn.provider;
    }
    if (patch.modelId === undefined) set.modelId = null;
  }
  if (patch.modelId !== undefined) {
    if (patch.modelId !== null) {
      if (!conn) throw new ArcoHttpError(400, "Connect a provider before choosing a model.");
      assertModelAvailable(conn, patch.modelId);
    }
    set.modelId = patch.modelId;
  }
  if (patch.options !== undefined) {
    if (patch.options.imageModelId && conn) assertModelAvailable(conn, patch.options.imageModelId);
    set.options = { ...current.options, ...patch.options };
  }
  if (patch.toolPermissions !== undefined) {
    const ids = [...new Set(patch.toolPermissions)];
    if (ids.length) {
      const owned = await db()
        .select({ id: schema.mcpTools.id })
        .from(schema.mcpTools)
        .innerJoin(schema.mcpServers, eq(schema.mcpServers.id, schema.mcpTools.serverId))
        .where(and(inArray(schema.mcpTools.id, ids), eq(schema.mcpServers.ownerId, ownerId), eq(schema.mcpTools.enabled, true)));
      if (owned.length !== ids.length) throw new ArcoHttpError(400, "Only enabled tools from your MCP servers can be assigned.");
    }
    set.toolPermissions = ids;
  }
  if (patch.enabled !== undefined) set.enabled = patch.enabled;
  const next = { ...current, ...set } as Participant;
  if (set.enabled ?? current.enabled) {
    if (next.mode === "live" && (!next.providerConnectionId || !next.modelId)) {
      if (patch.enabled) throw new ArcoHttpError(400, "Connect a provider and choose a model before enabling this participant.");
      set.enabled = false;
    }
  }
  if (Object.keys(set).length === 0) return current;
  const [row] = await db().update(schema.participants).set(set).where(eq(schema.participants.id, participantId)).returning();
  return row;
}

export async function deleteParticipant(ownerId: string, participantId: string) {
  await getParticipantForOwner(ownerId, participantId);
  await db().delete(schema.participants).where(eq(schema.participants.id, participantId));
}

export async function testParticipant(ownerId: string, participantId: string) {
  const p = await getParticipantForOwner(ownerId, participantId);
  if (p.mode === "demo") return { ok: true, message: "Demo mode: no provider is contacted." };
  if (!p.providerConnectionId) return { ok: false, message: "No provider connection." };
  const conn = await getConnectionForOwner(ownerId, p.providerConnectionId);
  try {
    const adapter = await adapterForConnection(ownerId, conn);
    const models = await adapter.listModels();
    if (p.modelId && !models.some((m) => m.id === p.modelId)) {
      return { ok: false, message: `Model ${p.modelId} is no longer available to this key.` };
    }
    return { ok: true, message: `Reachable. Model ${p.modelId ?? "(none chosen)"} is available.` };
  } catch (err) {
    const e = toArcoError(err);
    return { ok: false, message: `${e.code}: ${e.message}` };
  }
}
