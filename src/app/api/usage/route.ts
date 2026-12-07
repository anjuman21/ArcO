import { owner } from "@/lib/server/guard";
import { handle } from "@/lib/server/http";
import { usageSummary } from "@/lib/server/budget";

export const GET = handle(async (req: Request) => {
  const ownerId = await owner(req);
  return Response.json(await usageSummary(ownerId));
});
