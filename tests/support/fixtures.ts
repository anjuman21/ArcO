import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ensureUser } from "@/lib/server/auth";
import { createRoom } from "@/lib/server/services/rooms";

let counter = 0;

export async function newOwner() {
  return ensureUser(`test-${Date.now()}-${counter++}`);
}

/** A room with the default roster (all demo). */
export async function newRoom(ownerId: string, title = "Test room") {
  const room = await createRoom(ownerId, { title });
  const participants = await db().select().from(schema.participants).where(eq(schema.participants.roomId, room.id));
  const byName = Object.fromEntries(participants.map((p) => [p.displayName, p]));
  return { room, participants, byName };
}

export async function onlyEnable(roomId: string, names: string[]) {
  const ps = await db().select().from(schema.participants).where(eq(schema.participants.roomId, roomId));
  for (const p of ps) await db().update(schema.participants).set({ enabled: names.includes(p.displayName) }).where(eq(schema.participants.id, p.id));
}

/** Creates a tested-looking connection without calling a provider. */
export async function fakeConnection(ownerId: string, o: { provider?: string; billingTier?: string; paidEnabled?: boolean; models?: string[]; budget?: string } = {}) {
  const [c] = await db()
    .insert(schema.providerConnections)
    .values({
      ownerId,
      provider: o.provider ?? "anthropic",
      label: `Test ${o.provider ?? "anthropic"}`,
      authType: "api_key",
      credentialReference: null,
      status: "connected",
      billingTier: o.billingTier ?? "free",
      paidRequestsEnabled: o.paidEnabled ?? false,
      monthlyBudgetUsd: o.budget ?? "2",
      pricing: { inputPerMTokUsd: 1, outputPerMTokUsd: 5 },
      metadata: { models: (o.models ?? ["model-a", "model-b"]).map((id) => ({ id, label: id, capabilities: { text: true } })) },
    })
    .returning();
  return c;
}

export async function messagesOfRound(roundId: string) {
  return db().select().from(schema.messages).where(eq(schema.messages.roundId, roundId));
}

export async function roundOf(roundId: string) {
  return (await db().select().from(schema.discussionRounds).where(eq(schema.discussionRounds.id, roundId)))[0];
}
