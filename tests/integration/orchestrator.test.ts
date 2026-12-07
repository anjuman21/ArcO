import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { db, schema } from "@/lib/db";
import { cancelRound, retryParticipant, sendMessage, setAdapterFactory, synthesizeRound, waitForIdle } from "@/lib/orchestrator";
import { reserveBudget } from "@/lib/server/budget";
import { getParticipantForOwner, updateParticipant } from "@/lib/server/services/participants";
import { getRoomForOwner, listMessages } from "@/lib/server/services/rooms";
import { mockFactory, type Call } from "../support/mock-adapter";
import { fakeConnection, messagesOfRound, newOwner, newRoom, onlyEnable, roundOf } from "../support/fixtures";

let key = 0;
const idem = () => `test-key-${Date.now()}-${key++}`;

afterEach(async () => {
  await waitForIdle();
  setAdapterFactory(null);
});

describe("shared round dispatch", () => {
  it("sends one message to every enabled participant, concurrently, in one timeline", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    const calls: Call[] = [];
    setAdapterFactory(mockFactory({ Claude: { delayMs: 300 }, Perplexity: { delayMs: 300 }, Gemini: { delayMs: 300 }, ChatGPT: { delayMs: 300 }, Muse: { delayMs: 300 } }, calls));
    const t0 = Date.now();
    const res = await sendMessage(owner, room.id, { content: "Plan a launch", idempotencyKey: idem() });
    await waitForIdle();
    const elapsed = Date.now() - t0;

    expect(calls).toHaveLength(5); // one request per enabled participant
    expect(elapsed).toBeLessThan(1200); // 5 × 300 ms sequential would be ≥ 1500 ms
    const maxStart = Math.max(...calls.map((c) => c.start));
    const minEnd = Math.min(...calls.map((c) => c.end!));
    expect(maxStart).toBeLessThan(minEnd); // all were in flight at the same time

    const msgs = await messagesOfRound(res.round.id);
    expect(msgs.filter((m) => m.senderType === "user")).toHaveLength(1); // persisted once
    const replies = msgs.filter((m) => m.senderType === "participant");
    expect(replies).toHaveLength(5);
    expect(replies.every((m) => m.status === "completed" && m.roomId === room.id)).toBe(true);
    expect(new Set(replies.map((m) => m.participantName))).toEqual(new Set(["Claude", "Perplexity", "Gemini", "ChatGPT", "Muse"]));
    expect((await roundOf(res.round.id)).status).toBe("completed");
  });

  it("skips disabled and muted participants", async () => {
    const owner = await newOwner();
    const { room, byName } = await newRoom(owner);
    await onlyEnable(room.id, ["Claude", "Gemini", "Muse"]);
    const calls: Call[] = [];
    setAdapterFactory(mockFactory({}, calls));
    const res = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem(), mutedParticipantIds: [byName.Muse.id] });
    await waitForIdle();
    expect(calls.map((c) => c.participantId).sort()).toEqual([byName.Claude.id, byName.Gemini.id].sort());
    expect((await messagesOfRound(res.round.id)).filter((m) => m.senderType === "participant")).toHaveLength(2);
  });

  it("is idempotent: the same key never creates a second round", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    const calls: Call[] = [];
    setAdapterFactory(mockFactory({}, calls));
    const k = idem();
    const a = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: k });
    const b = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: k });
    await waitForIdle();
    expect(b.duplicate).toBe(true);
    expect(b.round.id).toBe(a.round.id);
    expect(calls).toHaveLength(5);
  });
});

describe("partial failure, cancellation and retry", () => {
  it("keeps successful replies when one provider fails and marks only that one failed", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    setAdapterFactory(mockFactory({ Perplexity: { fail: "rate_limited" } }, []));
    const res = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() });
    await waitForIdle();
    const replies = (await messagesOfRound(res.round.id)).filter((m) => m.senderType === "participant");
    const failed = replies.filter((m) => m.status === "failed");
    expect(failed.map((m) => m.participantName)).toEqual(["Perplexity"]);
    expect(failed[0].errorCode).toBe("rate_limited");
    expect(replies.filter((m) => m.status === "completed")).toHaveLength(4);
    expect((await roundOf(res.round.id)).status).toBe("partial");
  });

  it("marks the round failed when every participant fails", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    await onlyEnable(room.id, ["Claude", "Gemini"]);
    setAdapterFactory(mockFactory({ Claude: { fail: "timeout" }, Gemini: { fail: "invalid_credentials" } }, []));
    const res = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() });
    await waitForIdle();
    expect((await roundOf(res.round.id)).status).toBe("failed");
  });

  it("cancels an active round and stops in-flight requests", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    const calls: Call[] = [];
    setAdapterFactory(mockFactory({ Claude: { delayMs: 5000 }, Perplexity: { delayMs: 5000 }, Gemini: { delayMs: 5000 }, ChatGPT: { delayMs: 5000 }, Muse: { delayMs: 5000 } }, calls));
    const res = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() });
    await new Promise((r) => setTimeout(r, 150));
    const t0 = Date.now();
    await cancelRound(owner, res.round.id);
    await waitForIdle();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect((await roundOf(res.round.id)).status).toBe("cancelled");
    const replies = (await messagesOfRound(res.round.id)).filter((m) => m.senderType === "participant");
    expect(replies.every((m) => m.status === "cancelled" && m.errorCode === "cancelled")).toBe(true);
  });

  it("retries only the failed participant, without repeating successful requests", async () => {
    const owner = await newOwner();
    const { room, byName } = await newRoom(owner);
    const calls: Call[] = [];
    const behaviours: Record<string, { fail?: "provider_unavailable" }> = { Gemini: { fail: "provider_unavailable" } };
    setAdapterFactory(mockFactory(behaviours, calls));
    const res = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() });
    await waitForIdle();
    const before = await messagesOfRound(res.round.id);
    const okBefore = before.filter((m) => m.status === "completed" && m.senderType === "participant");

    delete behaviours.Gemini; // provider recovers
    await retryParticipant(owner, res.round.id, byName.Gemini.id);
    await waitForIdle();

    expect(calls).toHaveLength(6); // 5 originals + 1 retry
    expect(calls.at(-1)!.participantId).toBe(byName.Gemini.id);
    const after = await messagesOfRound(res.round.id);
    const gem = after.find((m) => m.participantId === byName.Gemini.id)!;
    expect(gem.status).toBe("completed");
    expect(gem.retryCount).toBe(1);
    for (const m of okBefore) expect(after.find((x) => x.id === m.id)!.updatedAt.getTime()).toBe(m.updatedAt.getTime());
    expect((await roundOf(res.round.id)).status).toBe("completed");
    await expect(retryParticipant(owner, res.round.id, byName.Claude.id)).rejects.toThrow(/Only failed/);
  });
});

describe("Claude Headmaster model switching", () => {
  it("changes only modelId; identity, role, membership and history are preserved", async () => {
    const owner = await newOwner();
    const conn = await fakeConnection(owner, { provider: "anthropic", models: ["claude-model-a", "claude-model-b"] });
    const { room, byName } = await newRoom(owner);
    await onlyEnable(room.id, ["Claude"]);
    const claude = byName.Claude;
    expect(claude.isHeadmaster).toBe(true);
    await updateParticipant(owner, claude.id, { mode: "live", providerConnectionId: conn.id, modelId: "claude-model-a" });
    const before = await getParticipantForOwner(owner, claude.id);

    const calls: Call[] = [];
    setAdapterFactory(mockFactory({}, calls));
    const r1 = await sendMessage(owner, room.id, { content: "first", idempotencyKey: idem() });
    await waitForIdle();

    await updateParticipant(owner, claude.id, { modelId: "claude-model-b" });
    const after = await getParticipantForOwner(owner, claude.id);
    expect(after.id).toBe(before.id);
    expect(after.roleId).toBe(before.roleId);
    expect(after.roleInstructions).toBe(before.roleInstructions);
    expect(after.roomId).toBe(before.roomId);
    expect(after.isHeadmaster).toBe(true);
    expect(after.providerConnectionId).toBe(before.providerConnectionId);
    expect(after.modelId).toBe("claude-model-b");

    const r2 = await sendMessage(owner, room.id, { content: "second", idempotencyKey: idem() });
    await waitForIdle();
    expect(calls.map((c) => c.modelId)).toEqual(["claude-model-a", "claude-model-b"]);
    const old = (await messagesOfRound(r1.round.id)).find((m) => m.participantId === claude.id)!;
    const neu = (await messagesOfRound(r2.round.id)).find((m) => m.participantId === claude.id)!;
    expect(old.modelId).toBe("claude-model-a"); // history keeps the original model
    expect(old.roleName).toBe("Headmaster");
    expect(neu.modelId).toBe("claude-model-b");
    // Second request still carries the Headmaster role and the earlier exchange.
    expect(calls[1].req.systemInstructions).toContain("Headmaster");
    expect(calls[1].req.context.some((t) => t.role === "assistant" && t.content.includes("reply from Claude"))).toBe(true);
  });

  it("rejects models that are not in the verified list", async () => {
    const owner = await newOwner();
    const conn = await fakeConnection(owner, { models: ["only-this"] });
    const { byName } = await newRoom(owner);
    await expect(updateParticipant(owner, byName.Claude.id, { mode: "live", providerConnectionId: conn.id, modelId: "made-up" })).rejects.toThrow(/verified model list/);
  });

  it("synthesizes as a separate Headmaster message built from visible replies", async () => {
    const owner = await newOwner();
    const { room } = await newRoom(owner);
    const calls: Call[] = [];
    setAdapterFactory(mockFactory({ Muse: { fail: "network_error" } }, calls));
    const res = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() });
    await waitForIdle();
    const synth = await synthesizeRound(owner, res.round.id);
    await waitForIdle();
    const req = calls.at(-1)!.req;
    expect(req.systemInstructions).toMatch(/SYNTHESIS/);
    expect(req.currentUserMessage).toMatch(/reply from Perplexity/);
    expect(req.currentUserMessage).toMatch(/No reply from: Muse/);
    const stored = (await messagesOfRound(res.round.id)).find((m) => m.id === synth.id)!;
    expect(stored.kind).toBe("synthesis");
    expect(stored.status).toBe("completed");
  });
});

describe("ownership and budgets", () => {
  it("never exposes one owner's rooms or participants to another", async () => {
    const a = await newOwner();
    const b = await newOwner();
    const { room, byName } = await newRoom(a);
    await expect(getRoomForOwner(b, room.id)).rejects.toThrow(/Not found/);
    await expect(listMessages(b, room.id)).rejects.toThrow(/Not found/);
    await expect(getParticipantForOwner(b, byName.Claude.id)).rejects.toThrow(/Not found/);
    await expect(sendMessage(b, room.id, { content: "x", idempotencyKey: idem() })).rejects.toThrow(/Not found/);
  });

  it("reserves budget atomically under concurrency", async () => {
    const owner = await newOwner();
    await db().update(schema.appSettings).set({ allowPaidRequests: true, globalMonthlyBudgetUsd: "5" }).where(eq(schema.appSettings.ownerId, owner));
    const conn = await fakeConnection(owner, { billingTier: "paid", paidEnabled: true, budget: "100" });
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => reserveBudget({ ownerId: owner, connectionId: conn.id, roundId: null, messageId: null, amountUsd: 1, category: "text" })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    expect(results.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason.code === "budget_exceeded")).toBe(true);
  });

  it("requires confirmation before a paid round, and blocks paid calls when paid requests are off", async () => {
    const owner = await newOwner();
    const conn = await fakeConnection(owner, { billingTier: "paid", paidEnabled: true });
    const { room, byName } = await newRoom(owner);
    await onlyEnable(room.id, ["Claude"]);
    await updateParticipant(owner, byName.Claude.id, { mode: "live", providerConnectionId: conn.id, modelId: "model-a" });
    const calls: Call[] = [];
    setAdapterFactory(mockFactory({}, calls));

    // Paid requests are off by default → blocked without calling the provider.
    const blocked = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() });
    await waitForIdle();
    expect(calls).toHaveLength(0);
    expect((await messagesOfRound(blocked.round.id)).find((m) => m.participantId)!.errorCode).toBe("paid_requests_disabled");

    await db().update(schema.appSettings).set({ allowPaidRequests: true }).where(eq(schema.appSettings.ownerId, owner));
    await expect(sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem() })).rejects.toMatchObject({ status: 409, details: { requiresPaidConfirmation: true } });
    expect(calls).toHaveLength(0);

    const ok = await sendMessage(owner, room.id, { content: "hi", idempotencyKey: idem(), confirmPaid: true });
    await waitForIdle();
    expect(calls).toHaveLength(1);
    const ledger = await db().select().from(schema.usageLedger).where(eq(schema.usageLedger.roundId, ok.round.id));
    expect(ledger).toHaveLength(1);
    expect(ledger[0].status).toBe("committed");
    expect(ledger[0].costKnown).toBe(true); // 100 in × $1/M + 50 out × $5/M
    expect(Number(ledger[0].actualUsd)).toBeCloseTo((100 * 1 + 50 * 5) / 1_000_000, 8);
  });
});
