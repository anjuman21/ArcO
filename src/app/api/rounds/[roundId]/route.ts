import { handle, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getRoundForOwner } from "@/lib/server/services/rooms";

export const GET = handle(async (req: Request, { params }: Params<{ roundId: string }>) => {
  const ownerId = await owner(req);
  const round = await getRoundForOwner(ownerId, (await params).roundId);
  const messages = await db().select().from(schema.messages).where(and(eq(schema.messages.roundId, round.id)));
  const toolCalls = await db().select().from(schema.toolCalls).where(eq(schema.toolCalls.roundId, round.id));
  return Response.json({ round, messages, toolCalls });
});
