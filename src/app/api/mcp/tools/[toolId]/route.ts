import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { updateTool } from "@/lib/server/services/mcp";
import { toolPatch } from "@/lib/server/validators";

export const PATCH = handle(async (req: Request, { params }: Params<{ toolId: string }>) => {
  const ownerId = await owner(req, "mcp");
  const body = await parseJson(req, toolPatch);
  return Response.json({ tool: await updateTool(ownerId, (await params).toolId, body) });
});
