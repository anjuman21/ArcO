import { handle, parseJson } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSettings } from "@/lib/server/budget";
import { config } from "@/lib/server/config";
import { settingsPatch } from "@/lib/server/validators";

function dto(s: typeof schema.appSettings.$inferSelect) {
  return {
    ...s,
    globalMonthlyBudgetUsd: Number(s.globalMonthlyBudgetUsd),
    unknownCostReservationUsd: Number(s.unknownCostReservationUsd),
    server: {
      demoMode: config.demoMode,
      maxParallelParticipants: config.maxParallelParticipants,
      participantTimeoutMs: config.participantTimeoutMs,
      maxOutputTokens: config.maxOutputTokens,
      allowPrivateMcp: config.allowPrivateMcp,
    },
  };
}

export const GET = handle(async (req: Request) => {
  const ownerId = await owner(req);
  return Response.json({ settings: dto(await getSettings(ownerId)) });
});

export const PATCH = handle(async (req: Request) => {
  const ownerId = await owner(req);
  const body = await parseJson(req, settingsPatch);
  await getSettings(ownerId);
  const set: Record<string, unknown> = { ...body };
  if (body.globalMonthlyBudgetUsd !== undefined) set.globalMonthlyBudgetUsd = String(body.globalMonthlyBudgetUsd);
  if (body.unknownCostReservationUsd !== undefined) set.unknownCostReservationUsd = String(body.unknownCostReservationUsd);
  const [row] = await db().update(schema.appSettings).set(set).where(eq(schema.appSettings.ownerId, ownerId)).returning();
  return Response.json({ settings: dto(row) });
});
