import { handle, parseJson } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { createRole, listRoles } from "@/lib/server/services/participants";
import { roleCreate } from "@/lib/server/validators";

export const GET = handle(async (req: Request) => {
  const ownerId = await owner(req);
  return Response.json({ roles: await listRoles(ownerId) });
});

export const POST = handle(async (req: Request) => {
  const ownerId = await owner(req);
  return Response.json({ role: await createRole(ownerId, await parseJson(req, roleCreate)) }, { status: 201 });
});
