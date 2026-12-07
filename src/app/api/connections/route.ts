import { handle, parseJson } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { createConnection, listConnections, toConnectionDto } from "@/lib/server/services/connections";
import { connectionCreate } from "@/lib/server/validators";

export const GET = handle(async (req: Request) => {
  const ownerId = await owner(req);
  return Response.json({ connections: await listConnections(ownerId) });
});

export const POST = handle(async (req: Request) => {
  const ownerId = await owner(req, "connection");
  const body = await parseJson(req, connectionCreate);
  const c = await createConnection(ownerId, body);
  return Response.json({ connection: await toConnectionDto(ownerId, c) }, { status: 201 });
});
