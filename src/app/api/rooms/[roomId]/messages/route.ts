import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { recoverStaleWorkThrottled, sendMessage } from "@/lib/orchestrator";
import { getRoomForOwner, listMessages } from "@/lib/server/services/rooms";
import { messageCreate } from "@/lib/server/validators";

type P = Params<{ roomId: string }>;

/** The round runs after the response (via after()); on Vercel it may use the function's full duration. */
export const maxDuration = 300;

export const GET = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req);
  const { roomId } = await params;
  await getRoomForOwner(ownerId, roomId);
  // Marks replies whose server instance stopped as failed, so they show Retry instead of spinning.
  await recoverStaleWorkThrottled(roomId);
  return Response.json(await listMessages(ownerId, roomId));
});

/** One user message → one round → one request per enabled participant. */
export const POST = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req, "message");
  const body = await parseJson(req, messageCreate);
  const result = await sendMessage(ownerId, (await params).roomId, body);
  return Response.json(result, { status: result.duplicate ? 200 : 202 });
});
