import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ArcoError } from "@/lib/errors";
import { periodKey } from "@/lib/pricing";

/**
 * Server-side budget enforcement. A reservation locks the owner's settings row
 * (SELECT … FOR UPDATE), so concurrent paid requests are serialized and cannot
 * overspend the global or per-provider monthly budget. Reservations are reconciled
 * with provider-reported usage after completion; when the final cost cannot be
 * determined, the conservative reservation is kept.
 */

export async function getSettings(ownerId: string) {
  const [row] = await db().select().from(schema.appSettings).where(eq(schema.appSettings.ownerId, ownerId));
  if (row) return row;
  const [created] = await db().insert(schema.appSettings).values({ ownerId }).onConflictDoNothing().returning();
  return created ?? (await db().select().from(schema.appSettings).where(eq(schema.appSettings.ownerId, ownerId)))[0];
}

const spentExpr = sql<string>`coalesce(sum(coalesce(${schema.usageLedger.actualUsd}, ${schema.usageLedger.reservedUsd})), 0)`;

export async function reserveBudget(args: {
  ownerId: string;
  connectionId: string;
  roundId: string | null;
  messageId: string | null;
  amountUsd: number;
  category: "text" | "image";
}): Promise<string> {
  return db().transaction(async (tx) => {
    const [settings] = await tx
      .select()
      .from(schema.appSettings)
      .where(eq(schema.appSettings.ownerId, args.ownerId))
      .for("update");
    if (!settings) throw new ArcoError("budget_exceeded", "Settings are missing.");
    if (settings.paidRequestsKillSwitch) throw new ArcoError("paid_requests_disabled", "The paid-request kill switch is on.");
    if (!settings.allowPaidRequests) throw new ArcoError("paid_requests_disabled", "Paid requests are turned off in Settings.");
    const [conn] = await tx
      .select()
      .from(schema.providerConnections)
      .where(and(eq(schema.providerConnections.id, args.connectionId), eq(schema.providerConnections.ownerId, args.ownerId)));
    if (!conn) throw new ArcoError("setup_required");
    if (!conn.paidRequestsEnabled) throw new ArcoError("paid_requests_disabled", `Paid requests are not enabled for ${conn.label}.`);

    const period = periodKey(new Date(), settings.budgetResetTimezone);
    const active = inArray(schema.usageLedger.status, ["reserved", "committed"]);
    const [global] = await tx
      .select({ spent: spentExpr })
      .from(schema.usageLedger)
      .where(and(eq(schema.usageLedger.ownerId, args.ownerId), eq(schema.usageLedger.periodKey, period), active));
    const [provider] = await tx
      .select({ spent: spentExpr })
      .from(schema.usageLedger)
      .where(
        and(
          eq(schema.usageLedger.ownerId, args.ownerId),
          eq(schema.usageLedger.connectionId, args.connectionId),
          eq(schema.usageLedger.periodKey, period),
          active,
        ),
      );
    const globalSpent = Number(global?.spent ?? 0);
    const providerSpent = Number(provider?.spent ?? 0);
    if (globalSpent + args.amountUsd > Number(settings.globalMonthlyBudgetUsd)) {
      throw new ArcoError(
        "budget_exceeded",
        `Global monthly budget of $${Number(settings.globalMonthlyBudgetUsd).toFixed(2)} would be exceeded.`,
      );
    }
    if (providerSpent + args.amountUsd > Number(conn.monthlyBudgetUsd)) {
      throw new ArcoError(
        "budget_exceeded",
        `${conn.label}'s monthly budget of $${Number(conn.monthlyBudgetUsd).toFixed(2)} would be exceeded.`,
      );
    }
    const [row] = await tx
      .insert(schema.usageLedger)
      .values({
        ownerId: args.ownerId,
        connectionId: args.connectionId,
        roundId: args.roundId,
        messageId: args.messageId,
        category: args.category,
        periodKey: period,
        reservedUsd: args.amountUsd.toFixed(6),
      })
      .returning({ id: schema.usageLedger.id });
    return row.id;
  });
}

/** Records the final cost. Unknown actual cost keeps the reservation as spent (conservative). */
export async function reconcileBudget(ledgerId: string, actualUsd: number | null) {
  await db()
    .update(schema.usageLedger)
    .set(
      actualUsd == null
        ? { status: "committed", costKnown: false }
        : { status: "committed", actualUsd: actualUsd.toFixed(6), costKnown: true },
    )
    .where(eq(schema.usageLedger.id, ledgerId));
}

/** Frees a reservation when the provider was never charged (e.g. rejected before generation). */
export async function releaseBudget(ledgerId: string) {
  await db().update(schema.usageLedger).set({ status: "released" }).where(eq(schema.usageLedger.id, ledgerId));
}

export async function usageSummary(ownerId: string) {
  const settings = await getSettings(ownerId);
  const period = periodKey(new Date(), settings.budgetResetTimezone);
  const rows = await db()
    .select({
      connectionId: schema.usageLedger.connectionId,
      spent: spentExpr,
      known: sql<string>`coalesce(sum(case when ${schema.usageLedger.costKnown} then ${schema.usageLedger.actualUsd} else 0 end), 0)`,
      unknownCount: sql<number>`count(*) filter (where not ${schema.usageLedger.costKnown})`,
      requests: sql<number>`count(*)`,
    })
    .from(schema.usageLedger)
    .where(
      and(
        eq(schema.usageLedger.ownerId, ownerId),
        eq(schema.usageLedger.periodKey, period),
        inArray(schema.usageLedger.status, ["reserved", "committed"]),
      ),
    )
    .groupBy(schema.usageLedger.connectionId);
  const total = rows.reduce((a, r) => a + Number(r.spent), 0);
  return {
    period,
    globalBudgetUsd: Number(settings.globalMonthlyBudgetUsd),
    totalCountedUsd: total,
    byConnection: rows.map((r) => ({
      connectionId: r.connectionId,
      countedUsd: Number(r.spent),
      knownUsd: Number(r.known),
      requestsWithUnknownCost: Number(r.unknownCount),
      requests: Number(r.requests),
    })),
  };
}
