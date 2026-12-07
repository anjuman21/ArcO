import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { decideToolCall } from "@/lib/orchestrator";
import { toolDecision } from "@/lib/server/validators";

/** Host approves or denies one pending tool call. */
export const POST = handle(async (req: Request, { params }: Params<{ toolCallId: string }>) => {
  const ownerId = await owner(req);
  const { approve } = await parseJson(req, toolDecision);
  return Response.json(await decideToolCall(ownerId, (await params).toolCallId, approve));
});
