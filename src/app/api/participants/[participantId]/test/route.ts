import { handle, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { testParticipant } from "@/lib/server/services/participants";

export const POST = handle(async (req: Request, { params }: Params<{ participantId: string }>) => {
  const ownerId = await owner(req, "connection");
  return Response.json(await testParticipant(ownerId, (await params).participantId));
});
