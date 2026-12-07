import { owner } from "@/lib/server/guard";
import { handle, type Params } from "@/lib/server/http";
import { subscribeRoom } from "@/lib/orchestrator/events";
import { getRoomForOwner } from "@/lib/server/services/rooms";

/** Server-Sent Events stream of live room activity (deltas, status changes, tool calls). */
export const GET = handle(async (req: Request, { params }: Params<{ roomId: string }>) => {
  const ownerId = await owner(req);
  const { roomId } = await params;
  await getRoomForOwner(ownerId, roomId);
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const send = (data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };
      send({ type: "ready" });
      const unsubscribe = subscribeRoom(roomId, send);
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, 15_000);
      cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe();
      };
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
});
