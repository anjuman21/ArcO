import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { retryParticipant } from "@/lib/orchestrator";
import { confirmBody } from "@/lib/server/validators";

/** Work continues after the response (via after()); on Vercel it may use the function's full duration. */
export const maxDuration = 300;

export const POST = handle(async (req: Request, { params }: Params<{ roundId: string; participantId: string }>) => {
  const ownerId = await owner(req, "message");
  const { roundId, participantId } = await params;
  const body = await parseJson(req, confirmBody);
  return Response.json({ message: await retryParticipant(ownerId, roundId, participantId, body) }, { status: 202 });
});
