import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { synthesizeRound } from "@/lib/orchestrator";
import { confirmBody } from "@/lib/server/validators";

/** Work continues after the response (via after()); on Vercel it may use the function's full duration. */
export const maxDuration = 300;

export const POST = handle(async (req: Request, { params }: Params<{ roundId: string }>) => {
  const ownerId = await owner(req, "message");
  const body = await parseJson(req, confirmBody);
  return Response.json({ message: await synthesizeRound(ownerId, (await params).roundId, body) }, { status: 202 });
});
