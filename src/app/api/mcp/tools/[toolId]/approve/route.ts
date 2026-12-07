import { handle, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { updateTool } from "@/lib/server/services/mcp";

/** Approves a discovered tool for use (enables it). Write tools keep per-call approval. */
export const POST = handle(async (req: Request, { params }: Params<{ toolId: string }>) => {
  const ownerId = await owner(req, "mcp");
  return Response.json({ tool: await updateTool(ownerId, (await params).toolId, { enabled: true }) });
});
