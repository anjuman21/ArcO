import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { db, schema } from "@/lib/db";
import { recoverStaleWork, sendMessage, setAdapterFactory, waitForIdle } from "@/lib/orchestrator";
import { emitRoom, flushRoomEvents, subscribeRoom, type RoomEvent } from "@/lib/orchestrator/events";
import { mockFactory, type Call } from "../support/mock-adapter";
import { messagesOfRound, newOwner, newRoom, roundOf } from "../support/fixtures";

/**
 * Behaviour needed when ArcO runs as several short-lived instances (e.g. Vercel): live events,
 * Stop and recovery must work through the database, not process memory.
 */
const idem = () => `dist-${Date.now()}-${Math.random()}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slow = (ms: number) => ({ Claude: { delayMs: ms }, Perplexity: { delayMs: ms }, Gemini: { delayMs: ms }, ChatGPT: { delayMs: ms }, Muse: { delayMs: ms } });

afterEach(async () => {
  await waitForIdle();
  setAdapterFactory(null);
  delete process.env.ARCO_MAX_RUN_SECONDS;
});

describe("room events outbox", () => {
  it("delivers events written by any instance, in order, with text deltas batched", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    const got: RoomEvent[] = [];
    const stop = subscribeRoom(room.id, (e) => got.push(e), { fastMs: 50, idleMs: 50 });
    await sleep(150); // initial cursor
    emitRoom(room.id, { type: "participants.changed" });
    emitRoom(room.id, { type: "message.delta", messageId: "m1", text: "Hel" });
    emitRoom(room.id, { type: "message.delta", messageId: "m1", text: "lo" });
    emitRoom(room.id, { type: "participants.changed" });
    await flushRoomEvents();
    for (let i = 0; i < 40 && got.length < 3; i++) await sleep(50);
    stop();
    expect(got).toEqual([
      { type: "participants.changed" },
      { type: "message.delta", messageId: "m1", text: "Hello" },
      { type: "participants.changed" },
    ]);
  });
});

describe("work across instances", () => {
  it("a Stop recorded by another instance aborts in-flight work at the next heartbeat", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    setAdapterFactory(mockFactory(slow(8_000), [] as Call[]));
    const res = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() });
    await sleep(150);
    const t0 = Date.now();
    // What cancelRound does on a different instance: only the database changes.
    const now = new Date();
    await db().update(schema.discussionRounds).set({ status: "cancelled", completedAt: now, cancelRequestedAt: now }).where(eq(schema.discussionRounds.id, res.round.id));
    await waitForIdle();
    expect(Date.now() - t0).toBeLessThan(4_000); // heartbeat every 2 s, not the 8 s provider delay
    const replies = (await messagesOfRound(res.round.id)).filter((m) => m.senderType === "participant");
    expect(replies.every((m) => m.status === "cancelled")).toBe(true);
    expect((await roundOf(res.round.id)).status).toBe("cancelled");
  });

  it("running work keeps a fresh heartbeat, so recovery from another instance leaves it alone", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    setAdapterFactory(mockFactory(slow(600), [] as Call[]));
    const res = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() });
    await sleep(100);
    await recoverStaleWork();
    await waitForIdle();
    expect((await roundOf(res.round.id)).heartbeatAt).not.toBeNull();
    const replies = (await messagesOfRound(res.round.id)).filter((m) => m.senderType === "participant");
    expect(replies.every((m) => m.status === "completed")).toBe(true);
  });

  it("marks replies as failed only when their round's heartbeat has stopped", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    const old = new Date(Date.now() - 5 * 60_000);
    const mk = async (heartbeatAt: Date, createdAt: Date) => {
      const [round] = await db()
        .insert(schema.discussionRounds)
        .values({ roomId: room.id, idempotencyKey: idem(), status: "running", startedAt: createdAt, heartbeatAt })
        .returning();
      const [msg] = await db()
        .insert(schema.messages)
        .values({ roomId: room.id, roundId: round.id, senderType: "participant", status: "streaming", createdAt })
        .returning();
      return { round, msg };
    };
    const dead = await mk(old, old);
    const alive = await mk(new Date(), old);
    await recoverStaleWork(room.id);
    const [deadMsg] = await db().select().from(schema.messages).where(eq(schema.messages.id, dead.msg.id));
    const [aliveMsg] = await db().select().from(schema.messages).where(eq(schema.messages.id, alive.msg.id));
    expect(deadMsg.status).toBe("failed");
    expect(deadMsg.errorMessage).toMatch(/Retry/);
    expect((await roundOf(dead.round.id)).status).toBe("failed");
    expect(aliveMsg.status).toBe("streaming");
    expect((await roundOf(alive.round.id)).status).toBe("running");
  });

  it("fails a reply clearly instead of starting it when the run deadline is too close", async () => {
    process.env.ARCO_MAX_RUN_SECONDS = "3"; // less than the 5 s minimum needed to start a request
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    const calls: Call[] = [];
    setAdapterFactory(mockFactory({}, calls));
    const res = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() });
    await waitForIdle();
    expect(calls).toHaveLength(0);
    const replies = (await messagesOfRound(res.round.id)).filter((m) => m.senderType === "participant");
    expect(replies.every((m) => m.status === "failed" && m.errorCode === "timeout")).toBe(true);
  });
});
