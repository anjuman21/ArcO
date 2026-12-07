import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { owner } from "@/lib/server/guard";
import { handle, notFound, type Params } from "@/lib/server/http";

/** Serves a generated asset only to its owner. */
export const GET = handle(async (req: Request, { params }: Params<{ assetId: string }>) => {
  const ownerId = await owner(req);
  const { assetId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(assetId)) throw notFound();
  const [a] = await db().select().from(schema.assets).where(and(eq(schema.assets.id, assetId), eq(schema.assets.ownerId, ownerId)));
  if (!a) throw notFound();
  return new Response(new Uint8Array(a.data), {
    headers: { "content-type": a.mimeType, "cache-control": "private, max-age=86400", "content-security-policy": "default-src 'none'" },
  });
});
