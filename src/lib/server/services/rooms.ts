import "server-only";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { DEFAULT_ROSTER, ROLE_PRESETS } from "@/lib/roles";
import { config } from "../config";
import { ArcoHttpError, notFound } from "../http";

/** Upserts built-in role presets and returns them keyed by preset key. */
export async function ensurePresetRoles() {
  const existing = await db().select().from(schema.roles).where(isNull(schema.roles.ownerId));
  const byKey = new Map(existing.filter((r) => r.presetKey).map((r) => [r.presetKey!, r]));
  for (const preset of ROLE_PRESETS) {
    if (!byKey.has(preset.key)) {
      const [row] = await db()
        .insert(schema.roles)
        .values({ presetKey: preset.key, name: preset.name, description: preset.description, systemInstructions: preset.systemInstructions, isPreset: true })
        .onConflictDoNothing()
        .returning();
      if (row) byKey.set(preset.key, row);
    }
  }
  if (byKey.size < ROLE_PRESETS.length) {
    const again = await db().select().from(schema.roles).where(isNull(schema.roles.ownerId));
    for (const r of again) if (r.presetKey) byKey.set(r.presetKey, r);
  }
  return byKey;
}

export async function getRoomForOwner(ownerId: string, roomId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(roomId)) throw notFound();
  const [room] = await db()
    .select()
    .from(schema.rooms)
    .where(and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, ownerId)));
  if (!room) throw notFound();
  return room;
}

export async function listRooms(ownerId: string) {
  return db().select().from(schema.rooms).where(eq(schema.rooms.ownerId, ownerId)).orderBy(desc(schema.rooms.updatedAt));
}

export async function createRoom(ownerId: string, input: { title: string; description?: string | null }) {
  const presets = await ensurePresetRoles();
  const conns = await db()
    .select()
    .from(schema.providerConnections)
    .where(and(eq(schema.providerConnections.ownerId, ownerId), eq(schema.providerConnections.status, "connected")))
    .orderBy(asc(schema.providerConnections.createdAt));
  return db().transaction(async (tx) => {
    const [room] = await tx
      .insert(schema.rooms)
      .values({ ownerId, title: input.title, description: input.description ?? null })
      .returning();
    let order = 0;
    for (const d of DEFAULT_ROSTER) {
      const role = presets.get(d.rolePreset)!;
      const conn = conns.find((c) => c.provider === d.provider);
      const defaultModel = conn?.metadata?.models?.[0]?.id ?? null;
      const live = Boolean(conn && defaultModel);
      await tx.insert(schema.participants).values({
        roomId: room.id,
        displayName: d.displayName,
        provider: d.provider,
        roleId: role.id,
        roleInstructions: role.systemInstructions,
        isHeadmaster: d.isHeadmaster,
        providerConnectionId: conn?.id ?? null,
        modelId: live ? defaultModel : null,
        mode: live ? "live" : config.demoMode ? "demo" : "live",
        // Live participants without a working connection stay off until set up.
        enabled: live || config.demoMode,
        sortOrder: order++,
      });
    }
    return room;
  });
}

export async function updateRoom(ownerId: string, roomId: string, patch: { title?: string; description?: string | null; autoSynthesis?: boolean }) {
  await getRoomForOwner(ownerId, roomId);
  const [room] = await db().update(schema.rooms).set(patch).where(eq(schema.rooms.id, roomId)).returning();
  return room;
}

export async function deleteRoom(ownerId: string, roomId: string) {
  await getRoomForOwner(ownerId, roomId);
  await db().delete(schema.rooms).where(eq(schema.rooms.id, roomId));
}

export async function touchRoom(roomId: string) {
  await db().update(schema.rooms).set({ updatedAt: new Date() }).where(eq(schema.rooms.id, roomId));
}

export async function listMessages(ownerId: string, roomId: string, limit = 200) {
  await getRoomForOwner(ownerId, roomId);
  const rows = await db()
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.roomId, roomId))
    .orderBy(desc(schema.messages.createdAt))
    .limit(limit);
  const msgs = rows.reverse();
  const roundIds = [...new Set(msgs.map((m) => m.roundId).filter(Boolean))] as string[];
  const rounds = roundIds.length
    ? await db().select().from(schema.discussionRounds).where(inArray(schema.discussionRounds.id, roundIds))
    : [];
  const calls = roundIds.length
    ? await db().select().from(schema.toolCalls).where(inArray(schema.toolCalls.roundId, roundIds))
    : [];
  return { messages: msgs, rounds, toolCalls: calls };
}

export async function getRoundForOwner(ownerId: string, roundId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(roundId)) throw notFound();
  const [row] = await db()
    .select({ round: schema.discussionRounds })
    .from(schema.discussionRounds)
    .innerJoin(schema.rooms, eq(schema.rooms.id, schema.discussionRounds.roomId))
    .where(and(eq(schema.discussionRounds.id, roundId), eq(schema.rooms.ownerId, ownerId)));
  if (!row) throw notFound();
  return row.round;
}

export function assertTitle(title: string) {
  if (!title.trim()) throw new ArcoHttpError(400, "Title is required.");
}
