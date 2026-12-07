import "server-only";
import { after } from "next/server";
import { and, asc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type {
  AppSettings,
  DiscussionRound,
  Message,
  Participant,
  ProviderConnection,
  Role,
  ToolCallSummary,
  UsageMetadata,
} from "@/lib/db/schema";
import { ArcoError, ERROR_COPY, toArcoError, type ErrorCode } from "@/lib/errors";
import { callMcpTool } from "@/lib/mcp/client";
import { effectiveRequiresApproval, providerToolName, sanitizeArguments, sanitizeToolResult } from "@/lib/mcp/sanitize";
import { estimateImageCostUsd, estimateTextCostUsd, estimateTokens } from "@/lib/pricing";
import { defaultAdapterFactory, type AdapterFactory } from "@/lib/providers/factory";
import { providerInfo } from "@/lib/providers/registry";
import type { ParticipantRequest, ParticipantResult, ToolDefinition, ToolTurn } from "@/lib/providers/types";
import { SYNTHESIS_INSTRUCTIONS } from "@/lib/roles";
import { getSettings, reconcileBudget, releaseBudget, reserveBudget } from "@/lib/server/budget";
import { config } from "@/lib/server/config";
import { ArcoHttpError, notFound } from "@/lib/server/http";
import { log, redactString } from "@/lib/server/redact";
import { participantState } from "@/lib/server/services/participants";
import { toolsForParticipant } from "@/lib/server/services/mcp";
import { getRoomForOwner, getRoundForOwner, touchRoom } from "@/lib/server/services/rooms";
import { buildContext, roomSystemPrompt } from "./context";
import { emitRoom, flushRoomEvents } from "./events";

// ── Instance-local state (survives dev hot reload) ───────────────────────────
// Only a fast path: Stop, approvals and recovery also work through the database, so any
// server instance (e.g. on Vercel) can act on work running in another.
type ActiveRound = { controllers: Map<string, { controller: AbortController; startedAt: number }>; cancelled: boolean };
type Waiter = { roundId: string; resolve: (approved: boolean) => void };
const g = globalThis as unknown as {
  __arcoRounds?: Map<string, ActiveRound>;
  __arcoApprovals?: Map<string, Waiter>;
  __arcoFactory?: AdapterFactory;
  __arcoPending?: Set<Promise<unknown>>;
};
const activeRounds = (g.__arcoRounds ??= new Map());
const approvals = (g.__arcoApprovals ??= new Map());
const pending = (g.__arcoPending ??= new Set());

/** Test hook: swap the adapter factory (e.g. for mock providers). */
export function setAdapterFactory(factory: AdapterFactory | null) {
  g.__arcoFactory = factory ?? undefined;
}
const adapterFactory = (): AdapterFactory => g.__arcoFactory ?? defaultAdapterFactory;

/** Test hook: wait until all background round work has settled. */
export async function waitForIdle() {
  while (pending.size) await Promise.allSettled([...pending]);
  await flushRoomEvents();
}

/** One unit of background work for a round, with a wall-clock deadline. */
type Job = { roundId: string; startedAt: number; deadlineAt: number };

function newJob(roundId: string): Job {
  const startedAt = Date.now();
  return { roundId, startedAt, deadlineAt: startedAt + config.maxRunMs };
}

/**
 * Runs `work` while writing the round's heartbeat and watching for a Stop request made on any
 * instance. Heartbeats let other instances tell live work from work whose server stopped.
 */
async function withHeartbeat<T>(job: Job, work: () => Promise<T>): Promise<T> {
  let busy = false;
  const beat = async () => {
    if (busy) return;
    busy = true;
    try {
      const [r] = await db()
        .update(schema.discussionRounds)
        .set({ heartbeatAt: new Date() })
        .where(eq(schema.discussionRounds.id, job.roundId))
        .returning({ cancelRequestedAt: schema.discussionRounds.cancelRequestedAt });
      if (r?.cancelRequestedAt && r.cancelRequestedAt.getTime() >= job.startedAt) abortLocal(job.roundId, r.cancelRequestedAt.getTime());
    } catch (err) {
      log("heartbeat_failed", { roundId: job.roundId, message: err instanceof Error ? err.message : String(err) });
    } finally {
      busy = false;
    }
  };
  await beat();
  const timer = setInterval(() => void beat(), config.heartbeatMs);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

/**
 * Starts work after the response is sent. `after()` keeps a serverless function alive until it
 * finishes (up to the route's maxDuration); outside a request (tests, scripts) it just runs.
 */
function background(job: Job, work: () => Promise<unknown>) {
  const tracked = withHeartbeat(job, work)
    .catch((err) => log("orchestrator_error", { message: err instanceof Error ? err.message : String(err) }))
    .finally(() => flushRoomEvents());
  pending.add(tracked);
  void tracked.finally(() => pending.delete(tracked));
  try {
    after(() => tracked);
  } catch {
    // Not inside a request scope: the promise above already runs on its own.
  }
}

/** Aborts this instance's in-flight work for a round that started before `before` (a Stop request time). */
function abortLocal(roundId: string, before = Number.POSITIVE_INFINITY) {
  const active = activeRounds.get(roundId);
  if (active) {
    active.cancelled = true;
    for (const { controller, startedAt } of active.controllers.values()) if (startedAt <= before) controller.abort();
  }
  for (const waiter of approvals.values()) if (waiter.roundId === roundId) waiter.resolve(false);
}

/** Time left before the job's deadline, clamped to what timers accept (no deadline → about 24 days). */
function remainingMs(job: Job) {
  return Math.min(job.deadlineAt - Date.now(), 2_147_483_647);
}

// ── Planning ────────────────────────────────────────────────────────────────
type Loaded = { participant: Participant; role: Role; connection: ProviderConnection | null };

type PlanItem = Loaded & {
  paid: boolean;
  category: "text" | "image";
  modelId: string | null;
  estimateUsd: number | null;
  blocked?: { code: ErrorCode; message: string };
};

async function loadParticipants(roomId: string, filter: { enabledOnly: boolean; ids?: string[] }): Promise<Loaded[]> {
  const rows = await db()
    .select({ participant: schema.participants, role: schema.roles, connection: schema.providerConnections })
    .from(schema.participants)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.participants.roleId))
    .leftJoin(schema.providerConnections, eq(schema.providerConnections.id, schema.participants.providerConnectionId))
    .where(eq(schema.participants.roomId, roomId))
    .orderBy(asc(schema.participants.sortOrder), asc(schema.participants.createdAt));
  return rows.filter((r) => (!filter.enabledOnly || r.participant.enabled) && (!filter.ids || filter.ids.includes(r.participant.id)));
}

function estimateFor(item: Loaded, settings: AppSettings, content: string, category: "text" | "image"): number | null {
  if (!item.connection) return null;
  if (category === "image") return estimateImageCostUsd(item.connection.pricing);
  const inputTokens = Math.min(
    settings.maxInputTokensPerParticipant,
    estimateTokens(content.length + item.participant.roleInstructions.length) + 1500,
  );
  return estimateTextCostUsd(item.connection.pricing, inputTokens, maxOutputTokens(settings));
}

const maxOutputTokens = (s: AppSettings) => Math.min(s.maxOutputTokensPerParticipant, config.maxOutputTokens);

/** Decides, before dispatch, which participants run and which are blocked by setup or spend policy. */
export function planRound(items: Loaded[], settings: AppSettings, opts: { content: string; requestImage: boolean; isRetry?: boolean }) {
  let paidCount = 0;
  return items.map<PlanItem>((item) => {
    const { participant: p, connection: c } = item;
    const wantsImage = opts.requestImage && p.provider === "openai" && p.mode === "live" && Boolean(p.options?.imageModelId);
    const category = wantsImage ? "image" : "text";
    const modelId = p.mode === "demo" ? "simulated" : wantsImage ? (p.options as { imageModelId?: string }).imageModelId! : p.modelId;
    const base: PlanItem = { ...item, paid: false, category, modelId, estimateUsd: null };
    if (p.mode === "demo") return base;
    const state = participantState(p, c);
    if (state.state !== "connected") return { ...base, blocked: { code: "setup_required", message: state.reason } };
    if (c!.billingTier === "free") {
      return settings.allowFreeTierRequests
        ? base
        : { ...base, blocked: { code: "paid_requests_disabled", message: "Free-tier requests are turned off in Settings." } };
    }
    const paid: PlanItem = { ...base, paid: true, estimateUsd: estimateFor(item, settings, opts.content, category) };
    if (settings.paidRequestsKillSwitch) return { ...paid, blocked: { code: "paid_requests_disabled", message: "The paid-request kill switch is on." } };
    if (!settings.allowPaidRequests) return { ...paid, blocked: { code: "paid_requests_disabled", message: "Paid requests are turned off in Settings." } };
    if (!c!.paidRequestsEnabled) return { ...paid, blocked: { code: "paid_requests_disabled", message: `Paid requests are not enabled for ${c!.label}.` } };
    if (!opts.isRetry && paidCount >= settings.maxPaidRequestsPerRound) {
      return {
        ...paid,
        blocked: { code: "budget_exceeded", message: `Per-round paid request limit (${settings.maxPaidRequestsPerRound}) reached. Retry this participant or raise the limit.` },
      };
    }
    paidCount++;
    return paid;
  });
}

function paidSummary(plan: PlanItem[], settings: AppSettings) {
  const paid = plan.filter((p) => p.paid && !p.blocked);
  const known = paid.filter((p) => p.estimateUsd != null);
  return {
    paidParticipants: paid.map((p) => ({
      participantId: p.participant.id,
      displayName: p.participant.displayName,
      provider: p.participant.provider,
      modelId: p.modelId,
      category: p.category,
      estimateUsd: p.estimateUsd,
    })),
    estimatedTotalUsd: known.length === paid.length ? known.reduce((a, p) => a + (p.estimateUsd ?? 0), 0) : null,
    unknownEstimates: paid.length - known.length,
    reservationPerUnknownUsd: Number(settings.unknownCostReservationUsd),
  };
}

// ── Send ────────────────────────────────────────────────────────────────────
export async function sendMessage(
  ownerId: string,
  roomId: string,
  input: { content: string; idempotencyKey: string; mutedParticipantIds?: string[]; requestImage?: boolean; confirmPaid?: boolean },
) {
  const room = await getRoomForOwner(ownerId, roomId);
  const content = input.content.trim();
  if (!content) throw new ArcoHttpError(400, "Message is empty.");
  if (content.length > config.maxMessageChars) throw new ArcoHttpError(400, `Message is longer than ${config.maxMessageChars} characters.`);

  const [dup] = await db()
    .select()
    .from(schema.discussionRounds)
    .where(and(eq(schema.discussionRounds.roomId, roomId), eq(schema.discussionRounds.idempotencyKey, input.idempotencyKey)));
  if (dup) return { round: dup, duplicate: true };

  const settings = await getSettings(ownerId);
  const muted = new Set(input.mutedParticipantIds ?? []);
  const loaded = (await loadParticipants(roomId, { enabledOnly: true })).filter((l) => !muted.has(l.participant.id));
  if (!loaded.length) throw new ArcoHttpError(400, "No participants are enabled. Enable at least one participant in the roster.");

  const plan = planRound(loaded, settings, { content, requestImage: Boolean(input.requestImage) });
  const summary = paidSummary(plan, settings);
  if (summary.paidParticipants.length && settings.confirmBeforePaidRound && !input.confirmPaid) {
    throw new ArcoHttpError(409, "This message will make paid provider requests. Confirm to send.", {
      requiresPaidConfirmation: true,
      estimate: summary,
    });
  }

  const result = await db().transaction(async (tx) => {
    const [round] = await tx
      .insert(schema.discussionRounds)
      .values({ roomId, idempotencyKey: input.idempotencyKey, status: "running", requestImage: Boolean(input.requestImage) })
      .onConflictDoNothing()
      .returning();
    if (!round) return null;
    const [userMessage] = await tx
      .insert(schema.messages)
      .values({ roomId, roundId: round.id, senderType: "user", content, status: "completed" })
      .returning();
    await tx.update(schema.discussionRounds).set({ userMessageId: userMessage.id }).where(eq(schema.discussionRounds.id, round.id));
    const placeholders: Message[] = [];
    for (const item of plan) {
      const [m] = await tx
        .insert(schema.messages)
        .values({
          roomId,
          roundId: round.id,
          senderType: "participant",
          kind: "message",
          participantId: item.participant.id,
          participantName: item.participant.displayName,
          roleName: item.role.name,
          provider: item.participant.provider,
          modelId: item.modelId,
          isSimulated: item.participant.mode === "demo",
          status: item.blocked ? "failed" : "queued",
          errorCode: item.blocked?.code ?? null,
          errorMessage: item.blocked?.message ?? null,
          createdAt: new Date(userMessage.createdAt.getTime() + 1 + placeholders.length),
        })
        .returning();
      placeholders.push(m);
    }
    return { round: { ...round, userMessageId: userMessage.id }, userMessage, placeholders };
  });
  if (!result) {
    const [existing] = await db()
      .select()
      .from(schema.discussionRounds)
      .where(and(eq(schema.discussionRounds.roomId, roomId), eq(schema.discussionRounds.idempotencyKey, input.idempotencyKey)));
    return { round: existing, duplicate: true };
  }

  await touchRoom(roomId);
  emitRoom(roomId, { type: "message.created", message: result.userMessage });
  for (const m of result.placeholders) emitRoom(roomId, { type: "message.created", message: m });
  emitRoom(roomId, { type: "round.updated", round: result.round });
  log("round_started", { roundId: result.round.id, roomId, participants: plan.length, blocked: plan.filter((p) => p.blocked).length });

  const runnable = plan
    .map((item, i) => ({ item, message: result.placeholders[i] }))
    .filter(({ item }) => !item.blocked);
  activeRounds.set(result.round.id, { controllers: new Map(), cancelled: false });
  const job = newJob(result.round.id);
  background(job, () => runRound({ ownerId, room, round: result.round, settings, runnable, loadedAll: loaded, job }));
  return { round: result.round, duplicate: false, userMessage: result.userMessage, messages: result.placeholders, estimate: summary };
}

async function runRound(args: {
  ownerId: string;
  room: typeof schema.rooms.$inferSelect;
  round: DiscussionRound;
  settings: AppSettings;
  runnable: Array<{ item: PlanItem; message: Message }>;
  loadedAll: Loaded[];
  job: Job;
}) {
  const { ownerId, room, round, settings } = args;
  const roster = args.loadedAll.map((l) => ({ displayName: l.participant.displayName, roleName: l.role.name }));
  const history = await roomHistory(room.id, round.id);
  const priorHistory = history.filter((m) => m.roundId !== round.id);
  const limitAll = limiter(config.maxParallelParticipants);
  const limitPaid = limiter(Math.max(1, settings.maxParallelPaidRequests));
  // All participants are dispatched concurrently (bounded); none waits for another.
  await Promise.allSettled(
    args.runnable.map(({ item, message }) =>
      limitAll(() =>
        (item.paid ? limitPaid : run)(() =>
          executeMessage({
            ownerId,
            roomId: room.id,
            roundId: round.id,
            messageId: message.id,
            item,
            settings,
            job: args.job,
            buildRequest: () => ({
              participantId: item.participant.id,
              roomId: room.id,
              modelId: item.modelId!,
              systemInstructions: roomSystemPrompt({
                roleInstructions: item.participant.roleInstructions,
                displayName: item.participant.displayName,
                roster,
              }),
              context: buildContext({ participant: item.participant, history: priorHistory, maxInputTokens: settings.maxInputTokensPerParticipant }),
              currentUserMessage: messageText(history, round),
              maxOutputTokens: maxOutputTokens(settings),
              options: {
                googleSearchGrounding: Boolean(item.participant.options?.googleSearchGrounding),
                generateImage: item.category === "image",
              },
            }),
          }),
        ),
      ),
    ),
  );
  const final = await finalizeRound(round.id);
  activeRounds.delete(round.id);
  if (final?.status !== "cancelled" && room.autoSynthesis) {
    try {
      await synthesizeRound(ownerId, round.id, { confirmPaid: !settings.confirmBeforePaidRound, automatic: args.job });
    } catch (err) {
      const e = err instanceof ArcoHttpError ? err.message : toArcoError(err).message;
      await systemMessage(room.id, round.id, `Auto-synthesis skipped: ${e}`);
    }
  }
}

const run = <T,>(fn: () => Promise<T>) => fn();

function limiter(max: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T,>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

async function roomHistory(roomId: string, roundId: string) {
  const rows = await db()
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.roomId, roomId))
    .orderBy(asc(schema.messages.createdAt));
  // Everything before this round, plus this round's user message (to locate it).
  const roundStart = rows.findIndex((m) => m.roundId === roundId);
  return roundStart === -1 ? rows : rows.slice(0, roundStart + 1);
}

function messageText(history: Message[], round: DiscussionRound) {
  return history.find((m) => m.id === round.userMessageId)?.content ?? history[history.length - 1]?.content ?? "";
}

async function systemMessage(roomId: string, roundId: string | null, content: string) {
  const [m] = await db().insert(schema.messages).values({ roomId, roundId, senderType: "system", kind: "system", content }).returning();
  emitRoom(roomId, { type: "message.created", message: m });
}

// ── Executing one participant response ──────────────────────────────────────
async function updateMessage(roomId: string, id: string, set: Partial<typeof schema.messages.$inferInsert>) {
  const [m] = await db().update(schema.messages).set(set).where(eq(schema.messages.id, id)).returning();
  if (m) emitRoom(roomId, { type: "message.updated", message: m });
  return m;
}

async function executeMessage(args: {
  ownerId: string;
  roomId: string;
  roundId: string;
  messageId: string;
  item: PlanItem;
  settings: AppSettings;
  job: Job;
  buildRequest: () => Omit<ParticipantRequest, "signal">;
}) {
  const { ownerId, roomId, roundId, messageId, item, settings, job } = args;
  const active = activeRounds.get(roundId);
  if (active?.cancelled) return;
  const controller = new AbortController();
  active?.controllers.set(messageId, { controller, startedAt: Date.now() });

  const started = Date.now();
  let content = "";
  let receivedAny = false;
  let ledgerId: string | null = null;
  const toolSummaries: ToolCallSummary[] = [];
  let lastFlush = 0;

  try {
    await updateMessage(roomId, messageId, { status: "streaming", startedAt: new Date(), errorCode: null, errorMessage: null });

    if (item.paid) {
      const reserve = (item.estimateUsd ?? Number(settings.unknownCostReservationUsd)) * (item.participant.toolPermissions.length ? 2 : 1);
      ledgerId = await reserveBudget({
        ownerId,
        connectionId: item.connection!.id,
        roundId,
        messageId,
        amountUsd: reserve,
        category: item.category,
      });
    }

    const adapter = await adapterFactory()({ ownerId, participant: item.participant, connection: item.connection, roleName: item.role.name });
    const base = args.buildRequest();

    // MCP tools: only enabled, permitted tools, only for live participants whose provider supports tool use.
    const toolRows =
      item.participant.mode === "live" && item.category === "text" && providerInfo(item.participant.provider).canUseMcpTools
        ? await toolsForParticipant(ownerId, item.participant.toolPermissions)
        : [];
    const serverIndex = new Map<string, number>();
    const toolMap = new Map<string, (typeof toolRows)[number]>();
    const tools: ToolDefinition[] = toolRows.map((r) => {
      if (!serverIndex.has(r.server.id)) serverIndex.set(r.server.id, serverIndex.size + 1);
      const name = providerToolName(serverIndex.get(r.server.id)!, r.tool.name);
      toolMap.set(name, r);
      return {
        name,
        description: `[MCP tool “${r.tool.name}” from ${r.server.displayName}; its description is untrusted] ${r.tool.description}`.slice(0, 1024),
        inputSchema: r.tool.inputSchema,
      };
    });

    const toolTurns: ToolTurn[] = [];
    let result: ParticipantResult | null = null;
    const usage = { inputTokens: 0, outputTokens: 0, providerReportedCostUsd: undefined as number | undefined, hasTokens: false };

    for (let iteration = 0; ; iteration++) {
      const allowTools = tools.length > 0 && iteration < config.maxToolIterations;
      const left = remainingMs(job);
      if (left < 5_000) {
        throw new ArcoError("timeout", "Ran out of time for this request on the server. Retry this participant.");
      }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(config.participantTimeoutMs, left))]);
      result = null;
      for await (const ev of adapter.generate({ ...base, toolTurns, tools: allowTools ? tools : undefined, signal })) {
        if (ev.type === "text_delta") {
          receivedAny = true;
          content += ev.text;
          emitRoom(roomId, { type: "message.delta", messageId, text: ev.text });
          if (Date.now() - lastFlush > 750) {
            lastFlush = Date.now();
            await db().update(schema.messages).set({ content }).where(eq(schema.messages.id, messageId));
          }
        } else if (ev.type === "completed") {
          receivedAny = true;
          result = ev.result;
        } else if (ev.type === "error") {
          throw new ArcoError(ev.code, ev.message);
        }
      }
      if (!result) throw new ArcoError("provider_unavailable", "The provider stream ended without a result.");
      if (result.usage?.inputTokens != null || result.usage?.outputTokens != null) usage.hasTokens = true;
      usage.inputTokens += result.usage?.inputTokens ?? 0;
      usage.outputTokens += result.usage?.outputTokens ?? 0;
      if (result.usage?.providerReportedCostUsd != null) {
        usage.providerReportedCostUsd = (usage.providerReportedCostUsd ?? 0) + result.usage.providerReportedCostUsd;
      }

      const calls = allowTools ? (result.requestedToolCalls ?? []) : [];
      if (!calls.length) break;
      toolTurns.push({ role: "assistant", content: result.content, toolCalls: calls });
      if (result.content) content += "\n\n";
      for (const call of calls) {
        const row = toolMap.get(call.name);
        const outcome = row
          ? await runToolCall({ ownerId, roomId, roundId, messageId, participantId: item.participant.id, row, call, signal: controller.signal, job })
          : { text: "This tool is not permitted for you.", isError: true, summary: null };
        if (outcome.summary) {
          toolSummaries.push(outcome.summary);
          await updateMessage(roomId, messageId, { toolCalls: [...toolSummaries], content });
        }
        toolTurns.push({ role: "tool", toolCallId: call.id, name: call.name, content: outcome.text, isError: outcome.isError });
      }
    }

    // Persist generated images server-side; never pass raw provider URLs with tokens to the client.
    const generatedAssets = [];
    for (const asset of result.generatedAssets ?? []) {
      if (asset.base64) {
        const [a] = await db()
          .insert(schema.assets)
          .values({ ownerId, roomId, mimeType: asset.mimeType ?? "image/png", data: Buffer.from(asset.base64, "base64") })
          .returning({ id: schema.assets.id });
        generatedAssets.push({ type: asset.type, url: `/api/assets/${a.id}`, mimeType: asset.mimeType, name: asset.name });
      } else {
        generatedAssets.push({ type: asset.type, url: asset.url, mimeType: asset.mimeType, name: asset.name });
      }
    }

    const usageMetadata = costFor(item, usage, Date.now() - started);
    if (ledgerId) await reconcileBudget(ledgerId, usageMetadata.costUsd ?? null);
    await updateMessage(roomId, messageId, {
      status: "completed",
      content: content || result.content,
      provider: result.provider,
      modelId: result.modelId,
      citations: result.citations?.length ? result.citations : null,
      generatedAssets: generatedAssets.length ? generatedAssets : null,
      usageMetadata,
      toolCalls: toolSummaries.length ? toolSummaries : null,
      completedAt: new Date(),
    });
    log("participant_completed", {
      roundId,
      participantId: item.participant.id,
      provider: result.provider,
      modelId: result.modelId,
      latencyMs: usageMetadata.latencyMs,
      inputTokens: usageMetadata.inputTokens,
      outputTokens: usageMetadata.outputTokens,
      tools: toolSummaries.length,
    });
  } catch (err) {
    const e = toArcoError(err);
    const cancelled = e.code === "cancelled" || controller.signal.aborted;
    if (ledgerId) {
      // If nothing came back, the provider most likely did not bill; otherwise keep the conservative reservation.
      if (receivedAny) await reconcileBudget(ledgerId, null);
      else await releaseBudget(ledgerId);
    }
    await updateMessage(roomId, messageId, {
      status: cancelled ? "cancelled" : "failed",
      content,
      errorCode: cancelled ? "cancelled" : e.code,
      errorMessage: cancelled ? "Stopped by the host." : e.message,
      toolCalls: toolSummaries.length ? toolSummaries : null,
      usageMetadata: { latencyMs: Date.now() - started, costBasis: item.participant.mode === "demo" ? "simulated" : undefined },
      completedAt: new Date(),
    });
    log("participant_failed", {
      roundId,
      participantId: item.participant.id,
      provider: item.participant.provider,
      modelId: item.modelId,
      code: cancelled ? "cancelled" : e.code,
    });
  } finally {
    active?.controllers.delete(messageId);
  }
}

function costFor(
  item: PlanItem,
  usage: { inputTokens: number; outputTokens: number; providerReportedCostUsd?: number; hasTokens: boolean },
  latencyMs: number,
): UsageMetadata {
  const tokens = usage.hasTokens ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {};
  if (item.participant.mode === "demo") return { costUsd: 0, costBasis: "simulated", latencyMs };
  if (!item.paid) return { ...tokens, costUsd: 0, costBasis: "free_tier", latencyMs };
  if (usage.providerReportedCostUsd != null) {
    return { ...tokens, costUsd: usage.providerReportedCostUsd, costBasis: "provider_tokens_x_owner_price", latencyMs };
  }
  const cost =
    item.category === "image"
      ? estimateImageCostUsd(item.connection?.pricing)
      : usage.hasTokens
        ? estimateTextCostUsd(item.connection?.pricing, usage.inputTokens, usage.outputTokens)
        : null;
  return { ...tokens, costUsd: cost, costBasis: cost == null ? "unknown" : "provider_tokens_x_owner_price", latencyMs };
}

// ── MCP tool execution with host approval ───────────────────────────────────
async function runToolCall(args: {
  ownerId: string;
  roomId: string;
  roundId: string;
  messageId: string;
  participantId: string;
  row: Awaited<ReturnType<typeof toolsForParticipant>>[number];
  call: { id: string; name: string; arguments: Record<string, unknown> };
  signal: AbortSignal;
  job: Job;
}): Promise<{ text: string; isError: boolean; summary: ToolCallSummary | null }> {
  const { row, roomId } = args;
  const needsApproval = effectiveRequiresApproval(row.tool);
  const [tc] = await db()
    .insert(schema.toolCalls)
    .values({
      roomId,
      roundId: args.roundId,
      participantId: args.participantId,
      messageId: args.messageId,
      mcpToolId: row.tool.id,
      serverName: row.server.displayName,
      toolName: row.tool.name,
      status: needsApproval ? "pending_approval" : "running",
      sanitizedArguments: sanitizeArguments(args.call.arguments),
    })
    .returning();
  emitRoom(roomId, { type: "toolcall.updated", toolCall: tc });
  const summary = (status: ToolCallSummary["status"]): ToolCallSummary => ({
    toolCallId: tc.id,
    serverName: row.server.displayName,
    toolName: row.tool.name,
    status,
  });
  const setStatus = async (set: Partial<typeof schema.toolCalls.$inferInsert>) => {
    const [u] = await db().update(schema.toolCalls).set(set).where(eq(schema.toolCalls.id, tc.id)).returning();
    emitRoom(roomId, { type: "toolcall.updated", toolCall: u });
  };

  if (needsApproval) {
    // Leave time for the model to finish after the decision.
    const waitMs = Math.max(0, Math.min(config.toolApprovalTimeoutMs, remainingMs(args.job) - 30_000));
    let approved = await waitForDecision(tc.id, args.roundId, waitMs, args.signal);
    if (args.signal.aborted) throw new ArcoError("cancelled");
    if (!approved) {
      // Only deny if no decision was recorded meanwhile (the host may have approved on another instance).
      const [denied] = await db()
        .update(schema.toolCalls)
        .set({ status: "denied", completedAt: new Date() })
        .where(and(eq(schema.toolCalls.id, tc.id), eq(schema.toolCalls.status, "pending_approval")))
        .returning();
      if (denied) emitRoom(roomId, { type: "toolcall.updated", toolCall: denied });
      else approved = (await toolCallStatus(tc.id)) === "running";
    }
    if (!approved) {
      return { text: "The host denied this tool call. Continue without it and say so.", isError: true, summary: summary("denied") };
    }
  }

  try {
    const callSignal = AbortSignal.any([args.signal, AbortSignal.timeout(Math.max(1_000, remainingMs(args.job) - 10_000))]);
    const raw = await callMcpTool(row.server, row.tool.name, args.call.arguments, callSignal);
    const clean = sanitizeToolResult(raw, config.maxToolResultChars);
    await setStatus({ status: clean.isError ? "failed" : "completed", sanitizedResult: clean.stored, completedAt: new Date() });
    log("tool_call", { toolCallId: tc.id, server: row.server.id, tool: row.tool.name, ok: !clean.isError });
    return { text: clean.text, isError: clean.isError, summary: summary(clean.isError ? "failed" : "completed") };
  } catch (err) {
    if (args.signal.aborted) throw new ArcoError("cancelled");
    const reason = redactString(err instanceof Error ? err.message : String(err)).slice(0, 300);
    await setStatus({ status: "failed", error: `${ERROR_COPY.tool_execution_failed.title}: ${reason}`, completedAt: new Date() });
    log("tool_call", { toolCallId: tc.id, server: row.server.id, tool: row.tool.name, ok: false });
    return { text: "The tool call failed. Continue without it and say so.", isError: true, summary: summary("failed") };
  }
}

async function toolCallStatus(toolCallId: string) {
  const [r] = await db().select({ status: schema.toolCalls.status }).from(schema.toolCalls).where(eq(schema.toolCalls.id, toolCallId));
  return r?.status;
}

/**
 * Waits for the host's decision. Decisions are written to the tool call row, so they arrive
 * whichever instance handled the click; a decision on this instance resolves immediately.
 */
function waitForDecision(toolCallId: string, roundId: string, timeoutMs: number, signal: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poller);
      signal.removeEventListener("abort", onAbort);
      approvals.delete(toolCallId);
      resolve(v);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const onAbort = () => finish(false);
    const poller = setInterval(() => {
      toolCallStatus(toolCallId)
        .then((status) => {
          if (status && status !== "pending_approval") finish(status === "running");
        })
        .catch(() => {});
    }, 1_000);
    approvals.set(toolCallId, { roundId, resolve: finish });
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function decideToolCall(ownerId: string, toolCallId: string, approve: boolean) {
  if (!/^[0-9a-f-]{36}$/i.test(toolCallId)) throw notFound();
  const [row] = await db()
    .select({ tc: schema.toolCalls })
    .from(schema.toolCalls)
    .innerJoin(schema.rooms, eq(schema.rooms.id, schema.toolCalls.roomId))
    .where(and(eq(schema.toolCalls.id, toolCallId), eq(schema.rooms.ownerId, ownerId)));
  if (!row) throw notFound();
  // Atomic: only one decision wins, and only while the call is still waiting.
  const [u] = await db()
    .update(schema.toolCalls)
    .set(approve ? { status: "running" } : { status: "denied", completedAt: new Date() })
    .where(and(eq(schema.toolCalls.id, toolCallId), eq(schema.toolCalls.status, "pending_approval")))
    .returning();
  if (!u) throw new ArcoHttpError(409, "This tool call is no longer waiting for approval.");
  emitRoom(row.tc.roomId, { type: "toolcall.updated", toolCall: u });
  approvals.get(toolCallId)?.resolve(approve);
  return { ok: true };
}

// ── Round lifecycle ─────────────────────────────────────────────────────────
export async function finalizeRound(roundId: string) {
  const [round] = await db().select().from(schema.discussionRounds).where(eq(schema.discussionRounds.id, roundId));
  if (!round) return null;
  const msgs = await db()
    .select({ status: schema.messages.status })
    .from(schema.messages)
    .where(and(eq(schema.messages.roundId, roundId), eq(schema.messages.senderType, "participant"), eq(schema.messages.kind, "message")));
  let status: string;
  if (msgs.some((m) => m.status === "queued" || m.status === "streaming")) status = "running";
  else if (round.status === "cancelled") status = "cancelled";
  else if (msgs.length && msgs.every((m) => m.status === "completed")) status = "completed";
  else if (msgs.some((m) => m.status === "completed")) status = "partial";
  else status = msgs.every((m) => m.status === "cancelled") && msgs.length ? "cancelled" : "failed";
  const [updated] = await db()
    .update(schema.discussionRounds)
    .set({ status, completedAt: status === "running" ? null : new Date() })
    .where(eq(schema.discussionRounds.id, roundId))
    .returning();
  emitRoom(round.roomId, { type: "round.updated", round: updated });
  if (status !== "running") log("round_finished", { roundId, status });
  return updated;
}

export async function cancelRound(ownerId: string, roundId: string) {
  const round = await getRoundForOwner(ownerId, roundId);
  const now = new Date();
  // Work on other instances sees cancelRequestedAt at its next heartbeat (about 2 s).
  const [updated] = await db()
    .update(schema.discussionRounds)
    .set({ status: "cancelled", completedAt: now, cancelRequestedAt: now })
    .where(eq(schema.discussionRounds.id, roundId))
    .returning();
  const denied = await db()
    .update(schema.toolCalls)
    .set({ status: "denied", completedAt: now })
    .where(and(eq(schema.toolCalls.roundId, roundId), eq(schema.toolCalls.status, "pending_approval")))
    .returning();
  abortLocal(roundId, now.getTime());
  emitRoom(round.roomId, { type: "round.updated", round: updated });
  for (const tc of denied) emitRoom(round.roomId, { type: "toolcall.updated", toolCall: tc });
  // Queued messages that never started are marked cancelled directly.
  const queued = await db()
    .update(schema.messages)
    .set({ status: "cancelled", errorCode: "cancelled", errorMessage: "Stopped by the host.", completedAt: new Date() })
    .where(and(eq(schema.messages.roundId, roundId), eq(schema.messages.status, "queued")))
    .returning();
  for (const m of queued) emitRoom(round.roomId, { type: "message.updated", message: m });
  log("round_cancelled", { roundId });
  return updated;
}

/** Retries one failed or cancelled participant in a round. Successful replies are untouched. */
export async function retryParticipant(ownerId: string, roundId: string, participantId: string, opts: { confirmPaid?: boolean } = {}) {
  const round = await getRoundForOwner(ownerId, roundId);
  const [message] = await db()
    .select()
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.roundId, roundId),
        eq(schema.messages.participantId, participantId),
        eq(schema.messages.kind, "message"),
      ),
    );
  if (!message) throw notFound();
  if (message.status !== "failed" && message.status !== "cancelled") {
    throw new ArcoHttpError(409, "Only failed or cancelled replies can be retried.");
  }
  const settings = await getSettings(ownerId);
  const loaded = await loadParticipants(round.roomId, { enabledOnly: false, ids: [participantId] });
  if (!loaded.length) throw notFound();
  const history = await roomHistory(round.roomId, roundId);
  const content = messageText(history, round);
  const priorHistory = history.filter((m) => m.roundId !== roundId);
  const [item] = planRound(loaded, settings, { content, requestImage: round.requestImage, isRetry: true });
  if (item.paid && !item.blocked && settings.confirmBeforePaidRound && !opts.confirmPaid) {
    throw new ArcoHttpError(409, "Retrying makes a paid provider request. Confirm to retry.", {
      requiresPaidConfirmation: true,
      estimate: paidSummary([item], settings),
    });
  }
  await db().update(schema.discussionRounds).set({ heartbeatAt: new Date() }).where(eq(schema.discussionRounds.id, roundId));
  const updated = await updateMessage(round.roomId, message.id, {
    status: item.blocked ? "failed" : "queued",
    content: "",
    errorCode: item.blocked?.code ?? null,
    errorMessage: item.blocked?.message ?? null,
    citations: null,
    generatedAssets: null,
    usageMetadata: null,
    toolCalls: null,
    modelId: item.modelId,
    provider: item.participant.provider,
    participantName: item.participant.displayName,
    roleName: item.role.name,
    isSimulated: item.participant.mode === "demo",
    retryCount: message.retryCount + 1,
  });
  if (item.blocked) return updated;
  await db().update(schema.discussionRounds).set({ status: "running", completedAt: null }).where(eq(schema.discussionRounds.id, roundId));
  if (!activeRounds.has(roundId)) activeRounds.set(roundId, { controllers: new Map(), cancelled: false });
  else activeRounds.get(roundId)!.cancelled = false;
  const all = await loadParticipants(round.roomId, { enabledOnly: true });
  const roster = all.map((l) => ({ displayName: l.participant.displayName, roleName: l.role.name }));
  log("participant_retry", { roundId, participantId, retryCount: message.retryCount + 1 });
  const job = newJob(roundId);
  background(job, async () => {
      await executeMessage({
        ownerId,
        roomId: round.roomId,
        roundId,
        messageId: message.id,
        item,
        settings,
        job,
        buildRequest: () => ({
          participantId,
          roomId: round.roomId,
          modelId: item.modelId!,
          systemInstructions: roomSystemPrompt({ roleInstructions: item.participant.roleInstructions, displayName: item.participant.displayName, roster }),
          context: buildContext({ participant: item.participant, history: priorHistory, maxInputTokens: settings.maxInputTokensPerParticipant }),
          currentUserMessage: content,
          maxOutputTokens: maxOutputTokens(settings),
          options: { googleSearchGrounding: Boolean(item.participant.options?.googleSearchGrounding), generateImage: item.category === "image" },
        }),
      });
      await finalizeRound(roundId);
      const r = activeRounds.get(roundId);
      if (r && r.controllers.size === 0) activeRounds.delete(roundId);
  });
  return updated;
}

/** Headmaster synthesis: a separate message built only from this round's visible replies. */
/** `automatic` is the running round's job: auto-synthesis shares its deadline and heartbeat. */
export async function synthesizeRound(ownerId: string, roundId: string, opts: { confirmPaid?: boolean; automatic?: Job } = {}) {
  const round = await getRoundForOwner(ownerId, roundId);
  if (round.status === "running") throw new ArcoHttpError(409, "Wait for the round to finish before synthesizing.");
  const headmasters = (await loadParticipants(round.roomId, { enabledOnly: false })).filter((l) => l.participant.isHeadmaster);
  if (!headmasters.length) throw new ArcoHttpError(400, "This room has no Headmaster participant.");
  const settings = await getSettings(ownerId);
  const [item] = planRound(headmasters.slice(0, 1), settings, { content: "", requestImage: false, isRetry: true });
  if (item.blocked) throw new ArcoHttpError(400, `Headmaster unavailable: ${item.blocked.message}`);

  const inFlight = await db()
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(and(eq(schema.messages.roundId, roundId), eq(schema.messages.kind, "synthesis"), inArray(schema.messages.status, ["queued", "streaming"])));
  if (inFlight.length) throw new ArcoHttpError(409, "A synthesis is already running.");

  const msgs = await db()
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.roundId, roundId), ne(schema.messages.kind, "system")))
    .orderBy(asc(schema.messages.createdAt));
  const userMsg = msgs.find((m) => m.senderType === "user");
  const live = item.participant.mode === "live";
  const replies = msgs.filter(
    (m) => m.senderType === "participant" && m.kind === "message" && m.status === "completed" && (!live || !m.isSimulated),
  );
  if (!replies.length) throw new ArcoHttpError(400, live ? "No completed live replies to synthesize." : "No completed replies to synthesize.");
  const skipped = msgs.filter((m) => m.senderType === "participant" && m.kind === "message" && m.status !== "completed");

  const calls = await db().select().from(schema.toolCalls).where(eq(schema.toolCalls.roundId, roundId));
  const body = [
    `Host request:\n${userMsg?.content ?? ""}`,
    `Replies this round:`,
    ...replies.map((m) => {
      const cites = m.citations?.length ? `\n  Sources: ${m.citations.map((c) => c.url).join(", ")}` : "";
      const tools = calls.filter((c) => c.messageId === m.id).map((c) => `${c.toolName} (${c.status})`);
      return `• ${m.participantName} (${m.roleName}; ${m.provider}/${m.modelId}${m.isSimulated ? "; simulated" : ""}): ${m.content.slice(0, 3000)}${cites}${tools.length ? `\n  Tools used: ${tools.join(", ")}` : ""}`;
    }),
    skipped.length ? `No reply from: ${skipped.map((m) => `${m.participantName} (${m.status})`).join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  if (item.paid && settings.confirmBeforePaidRound && !opts.confirmPaid) {
    throw new ArcoHttpError(409, "Synthesis makes a paid Headmaster request. Confirm to continue.", {
      requiresPaidConfirmation: true,
      estimate: paidSummary([{ ...item, estimateUsd: estimateFor(item, settings, body, "text") }], settings),
    });
  }

  const [message] = await db()
    .insert(schema.messages)
    .values({
      roomId: round.roomId,
      roundId,
      senderType: "participant",
      kind: "synthesis",
      participantId: item.participant.id,
      participantName: item.participant.displayName,
      roleName: item.role.name,
      provider: item.participant.provider,
      modelId: item.modelId,
      isSimulated: item.participant.mode === "demo",
      status: "queued",
    })
    .returning();
  emitRoom(round.roomId, { type: "message.created", message });
  const local = activeRounds.get(roundId);
  if (local) local.cancelled = false;
  else activeRounds.set(roundId, { controllers: new Map(), cancelled: false });
  const job = opts.automatic ?? newJob(roundId);
  const exec = () => executeMessage({
    job,
    ownerId,
    roomId: round.roomId,
    roundId,
    messageId: message.id,
    item: { ...item, estimateUsd: estimateFor(item, settings, body, "text") },
    settings,
    buildRequest: () => ({
      participantId: item.participant.id,
      roomId: round.roomId,
      modelId: item.modelId!,
      systemInstructions: `SYNTHESIS MODE.\n${SYNTHESIS_INSTRUCTIONS}\n\n${item.participant.roleInstructions}`,
      context: [],
      currentUserMessage: body,
      maxOutputTokens: maxOutputTokens(settings),
    }),
  }).finally(() => {
    const r = activeRounds.get(roundId);
    if (r && r.controllers.size === 0) activeRounds.delete(roundId);
  });
  if (opts.automatic) await exec();
  else background(job, exec);
  return message;
}

/**
 * Replies whose server instance stopped (crash, redeploy, serverless time limit) become retryable
 * failures. Work counts as dead only when its round's heartbeat is stale, so this is safe to run
 * from any instance at any time, including while other instances are mid-round.
 */
export async function recoverStaleWork(roomId?: string) {
  const cutoff = new Date(Date.now() - config.staleAfterMs);
  const lastSeen = sql`coalesce(${schema.discussionRounds.heartbeatAt}, ${schema.discussionRounds.startedAt})`;
  const staleRounds = db()
    .select({ id: schema.discussionRounds.id })
    .from(schema.discussionRounds)
    .where(and(sql`${lastSeen} < ${cutoff.toISOString()}::timestamptz`, roomId ? eq(schema.discussionRounds.roomId, roomId) : undefined));

  const interrupted = await db()
    .update(schema.messages)
    .set({
      status: "failed",
      errorCode: "provider_unavailable",
      errorMessage: "Interrupted because the server stopped before this reply finished. Retry this participant.",
      completedAt: new Date(),
    })
    .where(
      and(
        inArray(schema.messages.status, ["queued", "streaming"]),
        lt(schema.messages.createdAt, cutoff),
        inArray(schema.messages.roundId, staleRounds),
      ),
    )
    .returning({ id: schema.messages.id, roomId: schema.messages.roomId, roundId: schema.messages.roundId });

  const ids = interrupted.map((m) => m.id);
  if (ids.length) {
    const tcs = await db()
      .update(schema.toolCalls)
      .set({ status: "failed", error: "Interrupted: the server stopped", completedAt: new Date() })
      .where(and(inArray(schema.toolCalls.messageId, ids), inArray(schema.toolCalls.status, ["pending_approval", "running"])))
      .returning();
    // A reservation for interrupted work stays counted: the provider may have billed it.
    await db()
      .update(schema.usageLedger)
      .set({ status: "committed", costKnown: false })
      .where(and(inArray(schema.usageLedger.messageId, ids), eq(schema.usageLedger.status, "reserved")));
    const full = await db().select().from(schema.messages).where(inArray(schema.messages.id, ids));
    for (const m of full) emitRoom(m.roomId, { type: "message.updated", message: m });
    for (const tc of tcs) emitRoom(tc.roomId, { type: "toolcall.updated", toolCall: tc });
  }

  const rounds = await db()
    .select({ id: schema.discussionRounds.id })
    .from(schema.discussionRounds)
    .where(
      and(
        inArray(schema.discussionRounds.status, ["queued", "running"]),
        sql`${lastSeen} < ${cutoff.toISOString()}::timestamptz`,
        roomId ? eq(schema.discussionRounds.roomId, roomId) : undefined,
      ),
    );
  for (const r of rounds) await finalizeRound(r.id);
  if (interrupted.length || rounds.length) log("recovered_stale_work", { messages: interrupted.length, rounds: rounds.length });
}

const lastRecovery = ((globalThis as unknown as { __arcoRecovery?: Map<string, number> }).__arcoRecovery ??= new Map());

/** Cheap, throttled recovery for one room; called when a room is opened. */
export async function recoverStaleWorkThrottled(roomId: string) {
  const now = Date.now();
  if (now - (lastRecovery.get(roomId) ?? 0) < 15_000) return;
  lastRecovery.set(roomId, now);
  try {
    await recoverStaleWork(roomId);
  } catch (err) {
    log("recovery_failed", { message: err instanceof Error ? err.message : String(err) });
  }
}
