import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { testConnection, toConnectionDto } from "@/lib/server/services/connections";
import { connectionTest } from "@/lib/server/validators";

export const POST = handle(async (req: Request, { params }: Params<{ connectionId: string }>) => {
  const ownerId = await owner(req, "connection");
  const body = await parseJson(req, connectionTest);
  const c = await testConnection(ownerId, (await params).connectionId, body);
  return Response.json({ connection: await toConnectionDto(ownerId, c) });
});
