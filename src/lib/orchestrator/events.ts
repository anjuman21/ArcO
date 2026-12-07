import "server-only";
import { and, asc, eq, gt, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { DiscussionRound, Message, ToolCall } from "@/lib/db/schema";
import { log } from "@/lib/server/redact";

/**
 * Room events go through a Postgres outbox (`room_events`) instead of process memory, so a
 * browser connected to one server instance sees work running on another (e.g. on Vercel).
 */
export type RoomEvent =
  | { type: "message.created"; message: Message }
  | { type: "message.updated"; message: Message }
  | { type: "message.delta"; messageId: string; text: string }
  | { type: "round.updated"; round: DiscussionRound }
  | { type: "toolcall.updated"; toolCall: ToolCall }
  | { type: "participants.changed" };

type Row = { roomId: string; payload: RoomEvent };

const DELTA_FLUSH_MS = 200;
/** Events this old are re-read on every poll, so rows that committed out of id order are not skipped. */
const LOOKBACK_MS = 3_000;
const RETENTION_MS = 15 * 60_000;

type OutboxState = {
  queue: Row[];
  deltas: Map<string, { roomId: string; text: string }>;
  timer: ReturnType<typeof setTimeout> | null;
  writing: Promise<void>;
  writes: number;
};
const g = globalThis as unknown as { __arcoEvents?: OutboxState };
const state: OutboxState = (g.__arcoEvents ??= { queue: [], deltas: new Map(), timer: null, writing: Promise.resolve(), writes: 0 });

/** Queues an event. Text deltas are batched per message; every other event flushes pending deltas first to keep order. */
export function emitRoom(roomId: string, event: RoomEvent) {
  if (event.type === "message.delta") {
    const d = state.deltas.get(event.messageId);
    if (d) d.text += event.text;
    else state.deltas.set(event.messageId, { roomId, text: event.text });
    state.timer ??= setTimeout(() => void flushRoomEvents(), DELTA_FLUSH_MS);
    return;
  }
  moveDeltasToQueue();
  state.queue.push({ roomId, payload: event });
  void flushRoomEvents();
}

function moveDeltasToQueue() {
  for (const [messageId, d] of state.deltas) state.queue.push({ roomId: d.roomId, payload: { type: "message.delta", messageId, text: d.text } });
  state.deltas.clear();
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
}

/** Writes everything queued, in order. Resolves once it is stored. */
export function flushRoomEvents(): Promise<void> {
  moveDeltasToQueue();
  state.writing = state.writing.then(async () => {
    const rows = state.queue.splice(0);
    if (!rows.length) return;
    try {
      await db().insert(schema.roomEvents).values(rows);
      if (++state.writes % 200 === 0) {
        await db().delete(schema.roomEvents).where(lt(schema.roomEvents.createdAt, new Date(Date.now() - RETENTION_MS)));
      }
    } catch (err) {
      // Live updates are best-effort: clients re-sync from the database on reconnect.
      log("room_event_write_failed", { message: err instanceof Error ? err.message : String(err), count: rows.length });
    }
  });
  return state.writing;
}

/**
 * Polls the outbox for a room and calls `fn` for each new event. Polls fast while events flow
 * and backs off when the room is quiet. Returns an unsubscribe function.
 */
export function subscribeRoom(roomId: string, fn: (e: RoomEvent) => void, opts: { fastMs?: number; idleMs?: number } = {}) {
  const fastMs = opts.fastMs ?? 300;
  const idleMs = opts.idleMs ?? 1_500;
  let stopped = false;
  let lowWater: number | null = null; // every event with id <= lowWater has been delivered or is older than the lookback
  const sent = new Set<number>();
  let quietPolls = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const poll = async () => {
    if (stopped) return;
    try {
      if (lowWater === null) {
        const [r] = await db()
          .select({ max: sql<string | null>`max(${schema.roomEvents.id})` })
          .from(schema.roomEvents)
          .where(eq(schema.roomEvents.roomId, roomId));
        lowWater = Number(r?.max ?? 0);
      } else {
        const rows = await db()
          .select()
          .from(schema.roomEvents)
          .where(and(eq(schema.roomEvents.roomId, roomId), gt(schema.roomEvents.id, lowWater)))
          .orderBy(asc(schema.roomEvents.id))
          .limit(500);
        let delivered = 0;
        const settledBefore = Date.now() - LOOKBACK_MS;
        let newLow = lowWater;
        let contiguous = true;
        for (const row of rows) {
          if (!sent.has(row.id)) {
            sent.add(row.id);
            delivered++;
            if (!stopped) fn(row.payload as RoomEvent);
          }
          if (contiguous && row.createdAt.getTime() < settledBefore) newLow = row.id;
          else contiguous = false;
        }
        lowWater = newLow;
        for (const id of sent) if (id <= lowWater) sent.delete(id);
        quietPolls = delivered ? 0 : quietPolls + 1;
      }
    } catch (err) {
      log("room_event_poll_failed", { message: err instanceof Error ? err.message : String(err) });
    }
    if (!stopped) timer = setTimeout(poll, quietPolls > 10 ? idleMs : fastMs);
  };
  void poll();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
