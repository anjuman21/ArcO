import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { sendMessage } from "@/lib/orchestrator";
import { listMessages } from "@/lib/server/services/rooms";
import { messageCreate } from "@/lib/server/validators";

type P = Params<{ roomId: string }>;

export const GET = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req);
  return Response.json(await listMessages(ownerId, (await params).roomId));
});

/** One user message → one round → one request per enabled participant. */
export const POST = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req, "message");
  const body = await parseJson(req, messageCreate);
  const result = await sendMessage(ownerId, (await params).roomId, body);
  return Response.json(result, { status: result.duplicate ? 200 : 202 });
});
