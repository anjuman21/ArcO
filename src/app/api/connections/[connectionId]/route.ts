import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { deleteConnection, toConnectionDto, updateConnection } from "@/lib/server/services/connections";
import { connectionPatch } from "@/lib/server/validators";

type P = Params<{ connectionId: string }>;

export const PATCH = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req, "connection");
  const body = await parseJson(req, connectionPatch);
  const c = await updateConnection(ownerId, (await params).connectionId, body);
  return Response.json({ connection: await toConnectionDto(ownerId, c) });
});

export const DELETE = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req, "connection");
  await deleteConnection(ownerId, (await params).connectionId);
  return Response.json({ ok: true });
});
