import { handle, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { connectAndDiscover } from "@/lib/server/services/mcp";

/** Connects, runs MCP initialization and (re)discovers tools. */
export const POST = handle(async (req: Request, { params }: Params<{ serverId: string }>) => {
  const ownerId = await owner(req, "mcp");
  return Response.json({ server: await connectAndDiscover(ownerId, (await params).serverId) });
});
