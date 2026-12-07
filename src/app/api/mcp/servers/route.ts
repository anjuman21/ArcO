import { handle, parseJson } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { addServer, connectAndDiscover, listServers } from "@/lib/server/services/mcp";
import { mcpServerCreate } from "@/lib/server/validators";

export const GET = handle(async (req: Request) => {
  const ownerId = await owner(req);
  return Response.json({ servers: await listServers(ownerId) });
});

export const POST = handle(async (req: Request) => {
  const ownerId = await owner(req, "mcp");
  const body = await parseJson(req, mcpServerCreate);
  const server = await addServer(ownerId, body);
  return Response.json({ server: await connectAndDiscover(ownerId, server.id) }, { status: 201 });
});
