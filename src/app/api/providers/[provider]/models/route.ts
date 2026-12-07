import { handle, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** Verified models: the lists fetched from the provider when the owner's connections were tested. */
export const GET = handle(async (req: Request, { params }: Params<{ provider: string }>) => {
  const ownerId = await owner(req);
  const { provider } = await params;
  const conns = await db()
    .select()
    .from(schema.providerConnections)
    .where(and(eq(schema.providerConnections.ownerId, ownerId), eq(schema.providerConnections.provider, provider)));
  return Response.json({
    models: conns.flatMap((c) => (c.metadata?.models ?? []).map((m) => ({ ...m, connectionId: c.id, fetchedAt: c.metadata?.modelsFetchedAt }))),
  });
});
