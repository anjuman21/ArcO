import { handle, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { deleteServer } from "@/lib/server/services/mcp";

export const DELETE = handle(async (req: Request, { params }: Params<{ serverId: string }>) => {
  const ownerId = await owner(req, "mcp");
  await deleteServer(ownerId, (await params).serverId);
  return Response.json({ ok: true });
});
