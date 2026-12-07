import { owner } from "@/lib/server/guard";
import { handle } from "@/lib/server/http";
import { deleteAllCredentials } from "@/lib/server/services/connections";

/** Data deletion path: removes every stored API key, token and provider connection. */
export const DELETE = handle(async (req: Request) => {
  const ownerId = await owner(req, "connection");
  await deleteAllCredentials(ownerId);
  return Response.json({ ok: true });
});
