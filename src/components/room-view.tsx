"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { mutate } from "swr";
import { ERROR_COPY, type ErrorCode } from "@/lib/errors";
import { formatUsd } from "@/lib/pricing";
import {
  api,
  ApiError,
  newIdempotencyKey,
  useApi,
  type MessageT,
  type PaidEstimate,
  type ParticipantT,
  type RoomT,
  type RoundT,
  type ToolCallT,
} from "@/lib/ui/api";
import { Icon } from "./icons";
import { Avatar, RosterPanel } from "./participants";
import { Button, Chip, cx, Dialog, EmptyState, IconButton, Notice, Skeleton, Switch, useToast, type Tone } from "./ui";

// ── Live room state ─────────────────────────────────────────────────────────
type State = { loaded: boolean; messages: Record<string, MessageT>; rounds: Record<string, RoundT>; toolCalls: Record<string, ToolCallT> };
type Action =
  | { type: "load"; messages: MessageT[]; rounds: RoundT[]; toolCalls: ToolCallT[] }
  | { type: "message"; message: MessageT }
  | { type: "delta"; messageId: string; text: string }
  | { type: "round"; round: RoundT }
  | { type: "toolcall"; toolCall: ToolCallT };

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case "load":
      return {
        loaded: true,
        messages: Object.fromEntries(a.messages.map((m) => [m.id, m])),
        rounds: Object.fromEntries(a.rounds.map((r) => [r.id, r])),
        toolCalls: Object.fromEntries(a.toolCalls.map((t) => [t.id, t])),
      };
    case "message": {
      const prev = s.messages[a.message.id];
      // While streaming, keep locally accumulated text if the persisted copy is behind.
      const keepLocal = prev && a.message.status === "streaming" && prev.content.length > a.message.content.length;
      return { ...s, messages: { ...s.messages, [a.message.id]: keepLocal ? { ...a.message, content: prev.content } : a.message } };
    }
    case "delta": {
      const m = s.messages[a.messageId];
      if (!m || m.status === "completed" || m.status === "failed") return s;
      return { ...s, messages: { ...s.messages, [m.id]: { ...m, status: "streaming", content: m.content + a.text } } };
    }
    case "round":
      return { ...s, rounds: { ...s.rounds, [a.round.id]: a.round } };
    case "toolcall":
      return { ...s, toolCalls: { ...s.toolCalls, [a.toolCall.id]: a.toolCall } };
  }
}

function useRoomStream(roomId: string) {
  const [state, dispatch] = useReducer(reducer, { loaded: false, messages: {}, rounds: {}, toolCalls: {} });
  const [connected, setConnected] = useState(false);
  const load = useCallback(async () => {
    const data = await api<{ messages: MessageT[]; rounds: RoundT[]; toolCalls: ToolCallT[] }>("GET", `/api/rooms/${roomId}/messages`);
    dispatch({ type: "load", ...data });
  }, [roomId]);
  useEffect(() => {
    const es = new EventSource(`/api/rooms/${roomId}/events`);
    es.onmessage = (ev) => {
      const e = JSON.parse(ev.data);
      if (e.type === "ready") {
        setConnected(true);
        void load(); // (re)sync after connect or reconnect
      } else if (e.type === "message.created" || e.type === "message.updated") dispatch({ type: "message", message: e.message });
      else if (e.type === "message.delta") dispatch({ type: "delta", messageId: e.messageId, text: e.text });
      else if (e.type === "round.updated") dispatch({ type: "round", round: e.round });
      else if (e.type === "toolcall.updated") dispatch({ type: "toolcall", toolCall: e.toolCall });
      else if (e.type === "participants.changed") void mutate(`/api/rooms/${roomId}/participants`);
    };
    es.onerror = () => setConnected(false);
    return () => es.close();
  }, [roomId, load]);
  return { state, connected, dispatch };
}

// ── Paid confirmation ───────────────────────────────────────────────────────
type PaidPrompt = { message: string; estimate: PaidEstimate; proceed: () => Promise<void> };

/** Runs an action; if the server asks for paid confirmation, shows the estimate first. */
function usePaidAction(setPrompt: (p: PaidPrompt | null) => void) {
  const toast = useToast();
  return useCallback(
    async (run: (confirmPaid: boolean) => Promise<unknown>) => {
      try {
        await run(false);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.details.requiresPaidConfirmation) {
          setPrompt({
            message: err.message,
            estimate: err.details.estimate as PaidEstimate,
            proceed: async () => {
              try {
                await run(true);
              } catch (e) {
                toast(e instanceof ApiError ? e.message : "Request failed.", "error");
              }
            },
          });
          return;
        }
        toast(err instanceof ApiError ? err.message : "Request failed.", "error");
      }
    },
    [setPrompt, toast],
  );
}

function PaidConfirmDialog({ prompt, onClose }: { prompt: PaidPrompt | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!prompt) return null;
  const e = prompt.estimate;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Confirm paid requests"
      description={prompt.message}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await prompt.proceed();
              setBusy(false);
              onClose();
            }}
          >
            Confirm and send
          </Button>
        </>
      }
    >
      <ul className="flex flex-col gap-1 rounded-tile bg-neutral-100 p-2">
        {e.paidParticipants.map((p) => (
          <li key={p.participantId} className="flex items-center justify-between gap-4 rounded-input bg-neutral-0 px-4 py-2">
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-support font-medium">{p.displayName}</span>
              <span className="truncate text-meta text-neutral-500">
                {p.modelId} · {p.category === "image" ? "image" : "text"}
              </span>
            </span>
            <span className="text-support font-medium">{p.estimateUsd == null ? "Estimate unknown" : `≈ ${formatUsd(p.estimateUsd)}`}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-1 text-support text-neutral-600">
        <p>
          Estimated total: <strong className="text-neutral-900">{e.estimatedTotalUsd == null ? "unknown" : formatUsd(e.estimatedTotalUsd)}</strong>
        </p>
        {e.unknownEstimates > 0 && (
          <p>
            No price is set for {e.unknownEstimates} {e.unknownEstimates === 1 ? "connection" : "connections"}, so {formatUsd(e.reservationPerUnknownUsd)} per request is reserved
            against your budget.
          </p>
        )}
        <p>Estimates use your entered prices and can differ from the provider's final charge.</p>
      </div>
    </Dialog>
  );
}

// ── Message rendering ───────────────────────────────────────────────────────
const MESSAGE_STATUS: Record<string, { tone: Tone; icon: Parameters<typeof Chip>[0]["icon"]; label: string; spin?: boolean }> = {
  queued: { tone: "neutral", icon: "schedule", label: "Waiting" },
  streaming: { tone: "info", icon: "progress_activity", label: "Responding", spin: true },
  completed: { tone: "success", icon: "check_circle", label: "Done" },
  failed: { tone: "error", icon: "error", label: "Failed" },
  cancelled: { tone: "neutral", icon: "do_not_disturb_on", label: "Stopped" },
};

const ROUND_STATUS: Record<string, { tone: Tone; label: string }> = {
  queued: { tone: "neutral", label: "Queued" },
  running: { tone: "info", label: "In progress" },
  completed: { tone: "success", label: "All replied" },
  partial: { tone: "warning", label: "Partly answered" },
  failed: { tone: "error", label: "No replies" },
  cancelled: { tone: "neutral", label: "Stopped" },
};

function time(iso: string | null) {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
}

function ParticipantCard({
  m,
  toolCalls,
  headmaster,
  onRetry,
  onDecide,
}: {
  m: MessageT;
  toolCalls: ToolCallT[];
  headmaster: boolean;
  onRetry: () => void;
  onDecide: (id: string, approve: boolean) => void;
}) {
  const toast = useToast();
  const [details, setDetails] = useState(false);
  const status = MESSAGE_STATUS[m.status] ?? MESSAGE_STATUS.queued;
  const synthesis = m.kind === "synthesis";
  const err = m.errorCode ? ERROR_COPY[m.errorCode as ErrorCode] ?? ERROR_COPY.unknown_error : null;
  const usage = m.usageMetadata;
  return (
    <article
      aria-label={`${m.participantName}${synthesis ? " synthesis" : ""}`}
      aria-busy={m.status === "streaming" || m.status === "queued"}
      className={cx("flex flex-col gap-4 rounded-tile p-4 sm:p-6", synthesis ? "bg-brand-50" : "bg-neutral-100")}
    >
      {/* Header: identity + provenance + status */}
      <header className="flex items-start gap-4">
        <Avatar name={m.participantName ?? "?"} headmaster={headmaster} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-body font-semibold">{m.participantName}</h3>
            <span className="text-support text-neutral-500">{synthesis ? "Headmaster synthesis" : m.roleName}</span>
          </div>
          <p className="truncate text-meta font-medium text-neutral-500">
            {m.isSimulated ? "Demo · no provider called" : `${m.provider} · ${m.modelId ?? "no model"}`} · {time(m.createdAt)}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          {m.isSimulated && (
            <Chip tone="warning" icon="science">
              Simulated
            </Chip>
          )}
          <Chip tone={status.tone} icon={status.icon} spin={status.spin}>
            {status.label}
          </Chip>
        </div>
      </header>

      {/* Body */}
      {m.status === "queued" && !m.content && (
        <div className="flex flex-col gap-2" aria-hidden>
          <Skeleton className="h-4 w-3/4 rounded-chip" />
          <Skeleton className="h-4 w-1/2 rounded-chip" />
        </div>
      )}
      {m.content && (
        <div className="text-body whitespace-pre-wrap break-words text-neutral-800">
          {m.content}
          {m.status === "streaming" && <span aria-hidden className="ml-1 inline-block h-4 w-2 animate-pulse rounded-sm bg-brand-500 align-middle" />}
        </div>
      )}

      {toolCalls.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Tool activity">
          {toolCalls.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-2 rounded-input bg-neutral-0 px-4 py-2">
              <Icon name="build" size={20} className="text-neutral-500" />
              <span className="min-w-0 flex-1 text-support">
                <span className="font-medium">{t.toolName}</span> <span className="text-neutral-500">· {t.serverName}</span>
              </span>
              {t.status === "pending_approval" ? (
                <span className="flex gap-1">
                  <Button size="sm" variant="primary" icon="check" onClick={() => onDecide(t.id, true)}>
                    Approve
                  </Button>
                  <Button size="sm" variant="danger" icon="block" onClick={() => onDecide(t.id, false)}>
                    Deny
                  </Button>
                </span>
              ) : (
                <Chip
                  tone={t.status === "completed" ? "success" : t.status === "running" ? "info" : t.status === "denied" ? "neutral" : "error"}
                  icon={t.status === "completed" ? "check_circle" : t.status === "running" ? "progress_activity" : t.status === "denied" ? "block" : "error"}
                  spin={t.status === "running"}
                >
                  {t.status === "completed" ? "Tool ran" : t.status === "running" ? "Running" : t.status === "denied" ? "Denied" : "Tool failed"}
                </Chip>
              )}
            </li>
          ))}
        </ul>
      )}
      {toolCalls.some((t) => t.status === "pending_approval") && (
        <Notice tone="warning" title="Approval needed">
          {m.participantName} wants to run a tool that may change data. Review the arguments in Details before approving.
        </Notice>
      )}

      {m.generatedAssets && m.generatedAssets.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {m.generatedAssets.map((a, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={i} src={a.url} alt={`Image generated by ${m.participantName}`} className="w-full rounded-tile bg-neutral-0" />
          ))}
        </div>
      )}

      {m.citations && m.citations.length > 0 && (
        <section className="flex flex-col gap-2">
          <h4 className="text-meta font-medium tracking-wide text-neutral-500 uppercase">Sources</h4>
          <ol className="flex flex-col gap-1">
            {m.citations.map((c, i) => (
              <li key={c.url + i} className="flex gap-2 text-support">
                <span className="text-neutral-400">{i + 1}.</span>
                <a href={c.url} target="_blank" rel="noopener noreferrer nofollow" className="min-w-0 truncate font-medium text-brand-700 underline-offset-2 hover:underline">
                  {c.title}
                </a>
              </li>
            ))}
          </ol>
        </section>
      )}

      {err && (m.status === "failed" || m.status === "cancelled") && (
        <Notice
          tone={m.status === "cancelled" ? "neutral" : "error"}
          className={m.status === "cancelled" ? "bg-neutral-0" : undefined}
          title={err.title}
          action={
            <Button size="sm" icon="refresh" onClick={onRetry}>
              Retry
            </Button>
          }
        >
          {m.errorMessage && m.errorMessage !== err.title ? `${m.errorMessage} ` : ""}
          {err.action}
        </Notice>
      )}

      {/* Footer: actions + metadata */}
      {(m.status === "completed" || details) && (
        <footer className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              icon="content_copy"
              onClick={async () => {
                await navigator.clipboard.writeText(m.content);
                toast("Copied.", "success");
              }}
            >
              Copy
            </Button>
            <Button size="sm" variant="ghost" icon={details ? "keyboard_arrow_up" : "keyboard_arrow_down"} aria-expanded={details} onClick={() => setDetails(!details)}>
              Details
            </Button>
            {m.toolCalls && m.toolCalls.length > 0 && <Chip icon="build">Used {m.toolCalls.length} tool call{m.toolCalls.length > 1 ? "s" : ""}</Chip>}
          </div>
          {details && (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-input bg-neutral-0 p-4 text-support sm:grid-cols-4">
              <Meta k="Provider" v={m.isSimulated ? "none (simulated)" : m.provider} />
              <Meta k="Model" v={m.modelId} />
              <Meta k="Input tokens" v={usage?.inputTokens ?? "—"} />
              <Meta k="Output tokens" v={usage?.outputTokens ?? "—"} />
              <Meta k="Cost" v={usage?.costBasis === "simulated" ? "$0 (simulated)" : usage?.costBasis === "free_tier" ? "$0 (free tier)" : formatUsd(usage?.costUsd)} />
              <Meta k="Latency" v={usage?.latencyMs ? `${(usage.latencyMs / 1000).toFixed(1)}s` : "—"} />
              <Meta k="Retries" v={m.retryCount} />
              <Meta k="Message" v={m.id.slice(0, 8)} />
              {toolCalls.map((t) => (
                <div key={t.id} className="col-span-full flex flex-col gap-1">
                  <dt className="text-meta text-neutral-500">Tool arguments · {t.toolName}</dt>
                  <dd className="overflow-x-auto rounded-chip bg-neutral-100 p-2 font-mono text-meta">{JSON.stringify(t.sanitizedArguments)}</dd>
                </div>
              ))}
            </dl>
          )}
        </footer>
      )}
    </article>
  );
}

function Meta({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-meta text-neutral-500">{k}</dt>
      <dd className="truncate font-medium text-neutral-800">{v ?? "—"}</dd>
    </div>
  );
}

// ── Room view ───────────────────────────────────────────────────────────────
export function RoomView({ roomId }: { roomId: string }) {
  const toast = useToast();
  const { data: roomData, error: roomError, mutate: mutateRoom } = useApi<{ room: RoomT }>(`/api/rooms/${roomId}`);
  const { data: partData } = useApi<{ participants: ParticipantT[] }>(`/api/rooms/${roomId}/participants`);
  const { state, connected } = useRoomStream(roomId);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [paidPrompt, setPaidPrompt] = useState<PaidPrompt | null>(null);
  const paidAction = usePaidAction(setPaidPrompt);
  const room = roomData?.room;
  const participants = useMemo(() => partData?.participants ?? [], [partData]);
  const headmasterIds = new Set(participants.filter((p) => p.isHeadmaster).map((p) => p.id));

  const ordered = useMemo(
    () => Object.values(state.messages).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    [state.messages],
  );
  const groups = useMemo(() => {
    const out: Array<{ roundId: string | null; items: MessageT[] }> = [];
    for (const m of ordered) {
      const last = out[out.length - 1];
      if (last && last.roundId === m.roundId && m.roundId) last.items.push(m);
      else out.push({ roundId: m.roundId, items: [m] });
    }
    return out;
  }, [ordered]);
  const activeRound = Object.values(state.rounds).find((r) => r.status === "running" || r.status === "queued");

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [ordered]);

  if (roomError) {
    return (
      <div className="flex h-full items-center justify-center bg-neutral-0 lg:rounded-card">
        <EmptyState icon="error" title="Room not found" body="It may have been deleted." />
      </div>
    );
  }

  const anySimulated = participants.some((p) => p.enabled && p.mode === "demo");
  const enabled = participants.filter((p) => p.enabled);

  return (
    <div className="flex h-full gap-2">
      <section className="flex min-w-0 flex-1 flex-col bg-neutral-0 lg:rounded-card" aria-label="Conversation">
        {/* Header */}
        <header className="flex flex-wrap items-center gap-4 px-4 py-4 sm:px-6">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h1 className="truncate text-section font-semibold">{room?.title ?? "…"}</h1>
            <p className="flex items-center gap-2 text-meta text-neutral-500">
              <span className={cx("inline-block size-2 rounded-full", connected ? "bg-success-600" : "bg-neutral-400")} aria-hidden />
              {connected ? "Live" : "Reconnecting…"} · {enabled.length} participant{enabled.length === 1 ? "" : "s"} answering
            </p>
          </div>
          {room && (
            <div className="hidden sm:block">
              <Switch
                label="Auto-synthesis"
                checked={room.autoSynthesis}
                onChange={async (v) => {
                  await api("PATCH", `/api/rooms/${roomId}`, { autoSynthesis: v });
                  await mutateRoom();
                }}
              />
            </div>
          )}
          <Button icon="group" onClick={() => setRosterOpen(true)} className="xl:hidden" aria-label="Show participants">
            <span className="hidden sm:inline">Participants</span>
          </Button>
        </header>
        {anySimulated && (
          <div className="px-4 sm:px-6">
            <Notice tone="warning" icon="science" title="Demo mode is on for some participants">
              Replies marked Simulated are not from real providers. Connect a provider in Participants to get live answers.
            </Notice>
          </div>
        )}

        {/* Timeline */}
        <div
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6"
          role="log"
          aria-live="polite"
          aria-relevant="additions"
        >
          {!state.loaded ? (
            <div className="mx-auto flex max-w-3xl flex-col gap-4">
              <Skeleton className="ml-auto h-12 w-2/3" />
              <Skeleton className="h-32" />
              <Skeleton className="h-32" />
            </div>
          ) : groups.length === 0 ? (
            <EmptyState
              icon="forum"
              title="Start the conversation"
              body={
                enabled.length
                  ? `Your message goes to all ${enabled.length} enabled participants at once. Each answers from its own role.`
                  : "No participants are enabled yet. Open Participants to enable or connect some."
              }
            />
          ) : (
            <div className="mx-auto flex max-w-3xl flex-col gap-12">
              {groups.map((g) => {
                const round = g.roundId ? state.rounds[g.roundId] : null;
                const roundCalls = Object.values(state.toolCalls).filter((t) => t.roundId === g.roundId);
                return (
                  <section key={g.roundId ?? g.items[0].id} className="flex flex-col gap-4" aria-label="Discussion round">
                    {g.items.map((m) =>
                      m.senderType === "user" ? (
                        <div key={m.id} className="flex justify-end">
                          <div className="flex max-w-[85%] flex-col gap-1 rounded-card rounded-br-chip bg-brand-600 px-4 py-2 text-white">
                            <p className="text-body whitespace-pre-wrap break-words">{m.content}</p>
                            <span className="self-end text-meta text-brand-100">You · {time(m.createdAt)}</span>
                          </div>
                        </div>
                      ) : m.senderType === "system" ? (
                        <p key={m.id} className="flex items-center justify-center gap-2 text-support text-neutral-500">
                          <Icon name="info" size={16} /> {m.content}
                        </p>
                      ) : (
                        <ParticipantCard
                          key={m.id}
                          m={m}
                          headmaster={Boolean(m.participantId && headmasterIds.has(m.participantId)) || m.kind === "synthesis"}
                          toolCalls={roundCalls.filter((t) => t.messageId === m.id)}
                          onRetry={() =>
                            paidAction((confirmPaid) =>
                              m.kind === "synthesis"
                                ? api("POST", `/api/rounds/${m.roundId}/synthesize`, { confirmPaid })
                                : api("POST", `/api/rounds/${m.roundId}/participants/${m.participantId}/retry`, { confirmPaid }),
                            )
                          }
                          onDecide={async (id, approve) => {
                            try {
                              await api("POST", `/api/tool-calls/${id}/decision`, { approve });
                            } catch (err) {
                              toast(err instanceof ApiError ? err.message : "Could not record decision.", "error");
                            }
                          }}
                        />
                      ),
                    )}
                    {round && (
                      <RoundBar
                        round={round}
                        hasHeadmaster={headmasterIds.size > 0}
                        hasSynthesis={g.items.some((m) => m.kind === "synthesis")}
                        onStop={async () => {
                          try {
                            await api("POST", `/api/rounds/${round.id}/cancel`);
                          } catch (err) {
                            toast(err instanceof ApiError ? err.message : "Could not stop.", "error");
                          }
                        }}
                        onSynthesize={() => paidAction((confirmPaid) => api("POST", `/api/rounds/${round.id}/synthesize`, { confirmPaid }))}
                      />
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>

        <Composer
          roomId={roomId}
          participants={participants}
          running={Boolean(activeRound)}
          onStop={() => activeRound && api("POST", `/api/rounds/${activeRound.id}/cancel`).catch(() => toast("Could not stop.", "error"))}
          paidAction={paidAction}
          onSent={() => (pinned.current = true)}
        />
      </section>

      {/* Roster: right panel on wide screens, sheet on smaller ones */}
      <aside className="hidden w-80 shrink-0 rounded-card bg-neutral-200/50 xl:block" aria-label="Participants">
        <RosterPanel roomId={roomId} />
      </aside>
      {rosterOpen && (
        <div className="fixed inset-0 z-40 xl:hidden" role="dialog" aria-modal="true" aria-label="Participants">
          <button type="button" aria-label="Close participants" className="absolute inset-0 bg-neutral-900/40" onClick={() => setRosterOpen(false)} />
          <div className="absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-hidden rounded-t-card bg-neutral-100 sm:inset-y-0 sm:right-0 sm:left-auto sm:max-h-none sm:w-96 sm:rounded-none">
            <RosterPanel roomId={roomId} onClose={() => setRosterOpen(false)} />
          </div>
        </div>
      )}
      <PaidConfirmDialog prompt={paidPrompt} onClose={() => setPaidPrompt(null)} />
    </div>
  );
}

function RoundBar({
  round,
  hasHeadmaster,
  hasSynthesis,
  onStop,
  onSynthesize,
}: {
  round: RoundT;
  hasHeadmaster: boolean;
  hasSynthesis: boolean;
  onStop: () => void;
  onSynthesize: () => void;
}) {
  const s = ROUND_STATUS[round.status] ?? ROUND_STATUS.queued;
  const running = round.status === "running" || round.status === "queued";
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Chip tone={s.tone} icon={running ? "progress_activity" : undefined} spin={running}>
        Round · {s.label}
      </Chip>
      {running ? (
        <Button size="sm" variant="ghost" icon="stop" onClick={onStop}>
          Stop round
        </Button>
      ) : (
        hasHeadmaster &&
        !hasSynthesis &&
        (round.status === "completed" || round.status === "partial") && (
          <Button size="sm" variant="ghost" icon="stars" onClick={onSynthesize}>
            Ask Headmaster to synthesize
          </Button>
        )
      )}
    </div>
  );
}

function Composer({
  roomId,
  participants,
  running,
  onStop,
  paidAction,
  onSent,
}: {
  roomId: string;
  participants: ParticipantT[];
  running: boolean;
  onStop: () => void;
  paidAction: (run: (confirmPaid: boolean) => Promise<unknown>) => Promise<void>;
  onSent: () => void;
}) {
  const [text, setText] = useState("");
  const [muted, setMuted] = useState<string[]>([]);
  const [image, setImage] = useState(false);
  const [busy, setBusy] = useState(false);
  const enabled = participants.filter((p) => p.enabled);
  const imageCapable = enabled.some(
    (p) => p.mode === "live" && p.provider === "openai" && p.state === "connected" && Boolean((p.options as { imageModelId?: string | null })?.imageModelId),
  );
  const answering = enabled.filter((p) => !muted.includes(p.id));

  const send = async () => {
    const content = text.trim();
    if (!content || busy || answering.length === 0) return;
    setBusy(true);
    const idempotencyKey = newIdempotencyKey(); // reused if the host confirms a paid round
    await paidAction(async (confirmPaid) => {
      await api("POST", `/api/rooms/${roomId}/messages`, { content, idempotencyKey, mutedParticipantIds: muted, requestImage: image, confirmPaid });
      setText("");
      setMuted([]);
      setImage(false);
      onSent();
      void mutate("/api/rooms");
    });
    setBusy(false);
  };

  return (
    <form
      className="flex flex-col gap-2 p-4 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 rounded-card bg-neutral-100 p-2">
        {enabled.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 px-2 pt-2" role="group" aria-label="Who answers this message">
            {enabled.map((p) => {
              const on = !muted.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={on}
                  title={on ? `Mute ${p.displayName} for this message` : `Include ${p.displayName}`}
                  onClick={() => setMuted(on ? [...muted, p.id] : muted.filter((x) => x !== p.id))}
                  className={cx(
                    "inline-flex h-8 items-center gap-1 rounded-full px-2 text-meta font-medium transition-colors",
                    on ? "bg-neutral-0 text-neutral-800" : "bg-transparent text-neutral-400 line-through",
                  )}
                >
                  <Icon name={on ? "check" : "do_not_disturb_on"} size={16} />
                  {p.displayName}
                </button>
              );
            })}
          </div>
        )}
        <label htmlFor="composer" className="sr-only">
          Message to the room
        </label>
        <textarea
          id="composer"
          rows={2}
          value={text}
          maxLength={16000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={answering.length ? `Message ${answering.length} participant${answering.length === 1 ? "" : "s"}…` : "Enable a participant to send"}
          className="max-h-48 min-h-12 w-full resize-none bg-transparent px-2 py-2 text-body placeholder:text-neutral-400 focus:outline-none"
        />
        <div className="flex items-center gap-2 px-1 pb-1">
          <button
            type="button"
            aria-pressed={image}
            disabled={!imageCapable}
            onClick={() => setImage(!image)}
            title={imageCapable ? "Ask ChatGPT to generate an image for this message" : "Needs a live OpenAI participant with an image model"}
            className={cx(
              "inline-flex h-8 items-center gap-1 rounded-full px-2 text-meta font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              image ? "bg-brand-600 text-white" : "bg-neutral-0 text-neutral-700 hover:bg-brand-50",
            )}
          >
            <Icon name="image" size={16} /> Generate image
          </button>
          <span className="flex-1" />
          {running && (
            <IconButton icon="stop" label="Stop the active round" onClick={onStop} className="bg-neutral-0" />
          )}
          <button
            type="submit"
            disabled={!text.trim() || busy || answering.length === 0}
            aria-label="Send to all selected participants"
            className="inline-flex size-12 items-center justify-center rounded-input bg-brand-600 text-white transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-neutral-300"
          >
            {busy ? <Icon name="progress_activity" className="animate-spin" /> : <Icon name="send" />}
          </button>
        </div>
      </div>
      <p className="mx-auto w-full max-w-3xl px-2 text-meta text-neutral-500">
        Enter to send · Shift+Enter for a new line · Tap a name to mute it for this message
      </p>
    </form>
  );
}
