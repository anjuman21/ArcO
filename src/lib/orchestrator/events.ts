import "server-only";
import { EventEmitter } from "node:events";
import type { DiscussionRound, Message, ToolCall } from "@/lib/db/schema";

/** In-process room event bus feeding the SSE stream (single-process deployment). */
export type RoomEvent =
  | { type: "message.created"; message: Message }
  | { type: "message.updated"; message: Message }
  | { type: "message.delta"; messageId: string; text: string }
  | { type: "round.updated"; round: DiscussionRound }
  | { type: "toolcall.updated"; toolCall: ToolCall }
  | { type: "participants.changed" };

const g = globalThis as unknown as { __arcoBus?: EventEmitter };
const bus = (g.__arcoBus ??= new EventEmitter().setMaxListeners(1000));

export function emitRoom(roomId: string, event: RoomEvent) {
  bus.emit(`room:${roomId}`, event);
}

export function subscribeRoom(roomId: string, fn: (e: RoomEvent) => void) {
  bus.on(`room:${roomId}`, fn);
  return () => bus.off(`room:${roomId}`, fn);
}
