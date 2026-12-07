import { handle, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { cancelRound } from "@/lib/orchestrator";

export const POST = handle(async (req: Request, { params }: Params<{ roundId: string }>) => {
  const ownerId = await owner(req);
  return Response.json({ round: await cancelRound(ownerId, (await params).roundId) });
});
