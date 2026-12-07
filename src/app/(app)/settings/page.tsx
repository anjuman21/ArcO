"use client";

import { useState } from "react";
import { mutate } from "swr";
import { PageFrame } from "@/components/page-frame";
import { Button, Chip, ConfirmDialog, Field, Input, Notice, PageHeader, Panel, Skeleton, Switch, Tile, useToast } from "@/components/ui";
import { formatUsd } from "@/lib/pricing";
import { api, ApiError, useApi, type ConnectionT, type SettingsT } from "@/lib/ui/api";

type Usage = {
  period: string;
  globalBudgetUsd: number;
  totalCountedUsd: number;
  byConnection: Array<{ connectionId: string | null; countedUsd: number; knownUsd: number; requestsWithUnknownCost: number; requests: number }>;
};

export default function SettingsPage() {
  const toast = useToast();
  const { data, isLoading } = useApi<{ settings: SettingsT }>("/api/settings");
  const { data: usage } = useApi<Usage>("/api/usage", { refreshInterval: 15_000 });
  const { data: conns } = useApi<{ connections: ConnectionT[] }>("/api/connections");
  const { data: session } = useApi<{ passwordAuth: boolean }>("/api/auth/session");
  const [draft, setDraft] = useState<Partial<SettingsT>>({});
  const [confirmWipe, setConfirmWipe] = useState(false);
  const s = data?.settings;
  const v = <K extends keyof SettingsT>(k: K): SettingsT[K] | undefined => (draft[k] ?? s?.[k]) as SettingsT[K] | undefined;

  const save = async (patch: Partial<SettingsT>) => {
    try {
      await api("PATCH", "/api/settings", patch);
      setDraft({});
      await mutate("/api/settings");
      await mutate("/api/usage");
      toast("Settings saved.", "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not save.", "error");
    }
  };

  if (isLoading || !s) {
    return (
      <PageFrame>
        <Skeleton className="h-12 w-64" />
        <Skeleton className="h-64" />
      </PageFrame>
    );
  }

  const pct = usage ? Math.min(100, (usage.totalCountedUsd / Math.max(usage.globalBudgetUsd, 0.0001)) * 100) : 0;
  const numberField = (k: keyof SettingsT, label: string, helper: string, step = "1") => (
    <Field label={label} helper={helper}>
      {(id) => <Input id={id} type="number" min={0} step={step} value={String(v(k) ?? "")} onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })} />}
    </Field>
  );
  const dirty = Object.keys(draft).length > 0;

  return (
    <PageFrame>
      <PageHeader title="Settings" description="Spending controls, limits and data. Enforced on the server, not just in this page." />

      {/* Zone · Spend */}
      <Panel title="Spending" description="Free tiers first. Paid requests are off until you turn them on.">
        <Tile>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-col gap-1">
              <p className="text-support text-neutral-500">Counted this month ({usage?.period ?? "…"})</p>
              <p className="text-title font-semibold">
                {formatUsd(usage?.totalCountedUsd ?? 0)} <span className="text-body font-normal text-neutral-500">of {formatUsd(s.globalMonthlyBudgetUsd)}</span>
              </p>
            </div>
            {s.paidRequestsKillSwitch ? (
              <Chip tone="error" icon="block">Kill switch on</Chip>
            ) : s.allowPaidRequests ? (
              <Chip tone="warning" icon="bolt">Paid requests allowed</Chip>
            ) : (
              <Chip tone="success" icon="lock">Paid requests off</Chip>
            )}
          </div>
          <div
            className="h-2 overflow-hidden rounded-full bg-neutral-100"
            role="progressbar"
            aria-label="Monthly budget used"
            aria-valuenow={Math.round(pct)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className={pct > 90 ? "h-full bg-error-600" : pct > 70 ? "h-full bg-warning-600" : "h-full bg-brand-600"} style={{ width: `${pct}%` }} />
          </div>
          <p className="text-support text-neutral-500">
            Counted = provider-reported or price-based costs, plus conservative reservations where the final cost is unknown. It can differ from your provider's invoice.
          </p>
          {usage && usage.byConnection.length > 0 && (
            <ul className="flex flex-col gap-1">
              {usage.byConnection.map((u) => {
                const c = conns?.connections.find((x) => x.id === u.connectionId);
                return (
                  <li key={u.connectionId ?? "deleted"} className="flex flex-wrap items-center justify-between gap-2 rounded-input bg-neutral-100 px-4 py-2 text-support">
                    <span className="font-medium">{c?.label ?? "Deleted connection"}</span>
                    <span className="text-neutral-600">
                      {formatUsd(u.countedUsd)} · {u.requests} request{u.requests === 1 ? "" : "s"}
                      {u.requestsWithUnknownCost ? ` · ${u.requestsWithUnknownCost} with unknown cost` : ""}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Tile>

        <Tile>
          <Switch
            label="Kill switch: block all paid requests"
            description="Immediately blocks every paid request, whatever else is enabled."
            checked={s.paidRequestsKillSwitch}
            onChange={(val) => save({ paidRequestsKillSwitch: val })}
          />
          <div className="h-0.5 bg-neutral-100" aria-hidden />
          <Switch
            label="Allow paid requests"
            description="Each paid connection must also be enabled on the Participants page."
            checked={s.allowPaidRequests}
            onChange={(val) => save({ allowPaidRequests: val })}
          />
          <div className="h-0.5 bg-neutral-100" aria-hidden />
          <Switch
            label="Confirm before a paid round"
            description="Shows the estimate and asks before any message that makes paid requests."
            checked={s.confirmBeforePaidRound}
            onChange={(val) => save({ confirmBeforePaidRound: val })}
          />
          <div className="h-0.5 bg-neutral-100" aria-hidden />
          <Switch label="Allow free-tier requests" description="Requests through connections you marked as free tier." checked={s.allowFreeTierRequests} onChange={(val) => save({ allowFreeTierRequests: val })} />
        </Tile>

        <Tile>
          <div className="grid gap-6 sm:grid-cols-2">
            {numberField("globalMonthlyBudgetUsd", "Global monthly budget (USD)", "All paid requests together.", "0.5")}
            {numberField("maxPaidRequestsPerRound", "Paid requests per message", "Extra paid participants are skipped; you can retry them.")}
            {numberField("maxParallelPaidRequests", "Paid requests in parallel", "Limits concurrent paid calls in a round.")}
            {numberField("unknownCostReservationUsd", "Reserve when cost is unknown (USD)", "Held against the budget when no price is set.", "0.01")}
            {numberField("maxInputTokensPerParticipant", "Max input tokens per participant", "Bounds the shared context sent to each model.", "500")}
            {numberField("maxOutputTokensPerParticipant", "Max output tokens per participant", `Server cap: ${s.server.maxOutputTokens}.`, "100")}
            <Field label="Budget reset time zone" helper="Monthly budgets reset at the start of the month here.">
              {(id) => <Input id={id} value={String(v("budgetResetTimezone") ?? "")} onChange={(e) => setDraft({ ...draft, budgetResetTimezone: e.target.value })} />}
            </Field>
          </div>
          <div className="flex gap-2">
            <Button variant="primary" disabled={!dirty} onClick={() => save(draft)}>
              Save limits
            </Button>
            {dirty && <Button onClick={() => setDraft({})}>Discard</Button>}
          </div>
        </Tile>
      </Panel>

      {/* Zone · Server */}
      <Panel title="Server configuration" description="Set with environment variables. Shown read-only.">
        <Tile>
          <dl className="grid gap-4 text-support sm:grid-cols-3">
            <Info k="Demo mode for new rooms" v={s.server.demoMode ? "On" : "Off"} />
            <Info k="Participants in parallel" v={String(s.server.maxParallelParticipants)} />
            <Info k="Timeout per participant" v={`${Math.round(s.server.participantTimeoutMs / 1000)}s`} />
            <Info k="Private-network MCP servers" v={s.server.allowPrivateMcp ? "Allowed (trusted local mode)" : "Blocked"} />
          </dl>
        </Tile>
      </Panel>

      {/* Zone · Data */}
      <Panel title="Data and privacy">
        <Tile>
          <div className="flex flex-col gap-1">
            <p className="text-body font-semibold">Delete all stored credentials</p>
            <p className="text-support text-neutral-500">Removes every API key and MCP token, and all provider connections. Rooms and messages stay. To delete a room, use Rooms.</p>
          </div>
          <Button variant="danger" icon="delete" className="self-start" onClick={() => setConfirmWipe(true)}>
            Delete credentials
          </Button>
        </Tile>
        {session?.passwordAuth ? (
          <Button
            icon="logout"
            className="self-start"
            onClick={async () => {
              await api("POST", "/api/auth/logout");
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload clears client state
              location.assign("/login"); // full reload clears client state after sign-out
            }}
          >
            Sign out
          </Button>
        ) : (
          <Notice tone="warning" title="Local development sign-in">
            No host password is set, so this workspace signs you in automatically. Set ARCO_OWNER_PASSWORD before exposing it on a network.
          </Notice>
        )}
      </Panel>

      <ConfirmDialog
        open={confirmWipe}
        onClose={() => setConfirmWipe(false)}
        title="Delete all credentials?"
        body="Every provider connection and stored key or token is deleted. Live participants switch to “Setup required”. This can't be undone."
        confirmLabel="Delete everything"
        danger
        onConfirm={async () => {
          await api("DELETE", "/api/data/credentials");
          await mutate("/api/connections");
          await mutate("/api/mcp/servers");
          toast("All credentials deleted.", "success");
        }}
      />
    </PageFrame>
  );
}

function Info({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-neutral-500">{k}</dt>
      <dd className="font-medium">{v}</dd>
    </div>
  );
}
