"use client";

import { useState } from "react";
import { mutate } from "swr";
import { Icon } from "@/components/icons";
import { PageFrame } from "@/components/page-frame";
import { RosterPanel } from "@/components/participants";
import {
  Button,
  Chip,
  ConfirmDialog,
  cx,
  Dialog,
  Field,
  Input,
  Notice,
  PageHeader,
  Panel,
  Select,
  Skeleton,
  Switch,
  useToast,
} from "@/components/ui";
import { formatUsd } from "@/lib/pricing";
import { api, ApiError, useApi, type ConnectionT, type ProviderT, type RoomT } from "@/lib/ui/api";

const CONN_KEY = "/api/connections";

export default function ParticipantsPage() {
  const { data: provData } = useApi<{ providers: ProviderT[]; envKeysAvailable: string[] }>("/api/providers");
  const { data: connData, isLoading } = useApi<{ connections: ConnectionT[] }>(CONN_KEY);
  const { data: roomData } = useApi<{ rooms: RoomT[] }>("/api/rooms");
  const [pickedRoomId, setRoomId] = useState("");
  const roomId = pickedRoomId || roomData?.rooms[0]?.id || "";
  const [connecting, setConnecting] = useState<ProviderT | null>(null);
  const providers = provData?.providers ?? [];
  const connections = connData?.connections ?? [];

  return (
    <PageFrame>
      <PageHeader
        title="Participants"
        description="Connect model providers, then decide which participants answer in each room. A provider connection is separate from the role it plays."
      />

      <Panel
        title="Providers"
        description="ArcO uses each provider's official API. Consumer subscriptions (ChatGPT Plus, Claude Pro, Gemini, Perplexity Pro) are not API keys. Keys are encrypted on the server and never sent back to your browser."
      >
        <div className="flex flex-col gap-4">
          {providers.length === 0 && [0, 1].map((i) => <Skeleton key={i} className="h-40 bg-neutral-0/70" />)}
          {providers.map((p) => {
            const conns = connections.filter((c) => c.provider === p.id);
            if (p.id === "unresolved") {
              return (
                <article key={p.id} className="flex flex-col gap-4 rounded-tile bg-neutral-0 p-6">
                  <ProviderHeading p={{ ...p, name: "Muse" }} subtitle="Social Media Specialist" />
                  <Notice tone="warning" title="Provider connection required">
                    “Muse” is a participant name, not an identified service, so ArcO has no Muse endpoint and won't invent one. Until the project owner names the exact
                    service, Muse runs in demo mode, or you can point it at any connected provider in its room settings.
                  </Notice>
                </article>
              );
            }
            return (
              <article key={p.id} className="flex flex-col gap-6 rounded-tile bg-neutral-0 p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <ProviderHeading p={p} subtitle={`Default role: ${ROLE_LABEL[p.defaultRolePreset] ?? p.defaultRolePreset}`} />
                  <Button variant={conns.length ? "secondary" : "primary"} icon="key" onClick={() => setConnecting(p)}>
                    {conns.length ? "Add another key" : "Connect"}
                  </Button>
                </div>
                <div className="flex flex-col gap-2 text-support text-neutral-600">
                  <p className="flex gap-2">
                    <Icon name="info" size={20} className="shrink-0 text-neutral-400" /> {p.billingNote}
                  </p>
                  <p className="flex gap-2">
                    <Icon name="bolt" size={20} className="shrink-0 text-neutral-400" /> {p.freeTierNote}
                  </p>
                </div>
                <details className="group rounded-input bg-neutral-100 px-4 py-2">
                  <summary className="cursor-pointer text-support font-medium text-neutral-700">Capabilities, limitations and verification</summary>
                  <div className="flex flex-col gap-4 py-4 text-support text-neutral-600">
                    <div className="flex flex-wrap gap-1">
                      <Cap on={p.canGenerateText} label="Text" />
                      <Cap on={p.canGenerateImages} label="Images" />
                      <Cap on={p.canUseMcpTools} label="Uses MCP tools" />
                      <Cap on={p.canHostMcpServer} label="Official MCP server" />
                      <Cap on={p.supportsOAuthForInference} label="OAuth for inference" />
                    </div>
                    <ul className="flex list-disc flex-col gap-1 pl-6">
                      {p.knownLimitations.map((l) => (
                        <li key={l}>{l}</li>
                      ))}
                    </ul>
                    <p>
                      <span className="font-medium text-neutral-700">Verified {p.lastVerifiedAt}:</span> {p.verification}
                    </p>
                    <p className="flex flex-wrap gap-4">
                      <ExtLink href={p.documentationUrl}>Docs</ExtLink>
                      <ExtLink href={p.pricingUrl}>Pricing</ExtLink>
                      {p.keysUrl && <ExtLink href={p.keysUrl}>Get an API key</ExtLink>}
                    </p>
                  </div>
                </details>
                {isLoading ? (
                  <Skeleton className="h-24" />
                ) : conns.length === 0 ? (
                  <p className="flex items-center gap-2 text-support text-neutral-500">
                    <Icon name="link" size={20} /> Not connected. Participants using {p.name} show “Setup required”.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {conns.map((c) => (
                      <ConnectionCard key={c.id} c={c} provider={p} />
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </Panel>

      <Panel
        title="Room roster"
        description="Enable, configure and change models for the participants of one room."
        action={
          roomData?.rooms.length ? (
            <div className="w-64">
              <Select aria-label="Room" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
                {roomData.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </Select>
            </div>
          ) : null
        }
      >
        {roomId ? (
          <div className="-m-4 max-h-[720px]">
            <RosterPanel key={roomId} roomId={roomId} />
          </div>
        ) : (
          <p className="text-support text-neutral-500">Create a room first.</p>
        )}
      </Panel>

      {connecting && <ConnectDialog provider={connecting} envAvailable={provData?.envKeysAvailable.includes(connecting.id) ?? false} onClose={() => setConnecting(null)} />}
    </PageFrame>
  );
}

const ROLE_LABEL: Record<string, string> = {
  headmaster: "Headmaster",
  research: "Research & Fact Checker",
  google_data: "Google Data Intelligence",
  image_specialist: "Image Generation Specialist",
  social_media: "Social Media Specialist",
};

function ProviderHeading({ p, subtitle }: { p: ProviderT; subtitle: string }) {
  return (
    <div className="flex items-center gap-4">
      <span className={cx("flex size-12 items-center justify-center rounded-full", p.id === "anthropic" ? "bg-brand-600 text-white" : "bg-neutral-100 text-neutral-700")}>
        <Icon name={p.id === "unresolved" ? "person" : "smart_toy"} />
      </span>
      <div className="flex flex-col gap-1">
        <h3 className="text-section font-semibold">{p.name}</h3>
        <p className="text-support text-neutral-500">{subtitle}</p>
      </div>
    </div>
  );
}

function Cap({ on, label }: { on: boolean; label: string }) {
  return (
    <Chip tone={on ? "success" : "neutral"} icon={on ? "check" : "block"}>
      {label}
    </Chip>
  );
}

function ExtLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-700 underline-offset-2 hover:underline">
      {children} ↗
    </a>
  );
}

function ConnectionCard({ c, provider }: { c: ConnectionT; provider: ProviderT }) {
  const toast = useToast();
  const [testing, setTesting] = useState(false);
  const [confirmPaidTest, setConfirmPaidTest] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rotate, setRotate] = useState(false);
  const [budget, setBudget] = useState(String(c.monthlyBudgetUsd));
  const [prices, setPrices] = useState({
    input: c.pricing?.inputPerMTokUsd?.toString() ?? "",
    output: c.pricing?.outputPerMTokUsd?.toString() ?? "",
    image: c.pricing?.imagePerRequestUsd?.toString() ?? "",
  });
  const patch = async (body: Record<string, unknown>, ok = "Saved.") => {
    try {
      await api("PATCH", `/api/connections/${c.id}`, body);
      await mutate(CONN_KEY);
      toast(ok, "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not save.", "error");
    }
  };
  const test = async (allowPaidTest = false) => {
    setTesting(true);
    try {
      await api("POST", `/api/connections/${c.id}/test`, { allowPaidTest });
      await mutate(CONN_KEY);
    } catch (err) {
      if (err instanceof ApiError && err.details.requiresPaidTestConfirmation) setConfirmPaidTest(true);
      else toast(err instanceof ApiError ? err.message : "Test failed.", "error");
    } finally {
      setTesting(false);
    }
  };
  const num = (v: string) => (v.trim() === "" ? null : Number(v));

  return (
    <section className="flex flex-col gap-6 rounded-tile bg-neutral-100 p-4" aria-label={c.label}>
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-body font-semibold">{c.label}</p>
          <p className="text-meta text-neutral-500">
            Key {c.keyHint ?? "missing"} · {c.models.length} verified model{c.models.length === 1 ? "" : "s"}
            {c.lastTestedAt ? ` · tested ${new Date(c.lastTestedAt).toLocaleString()}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {c.status === "connected" ? (
            <Chip tone="success" icon="check_circle">Connected</Chip>
          ) : c.status === "needs_attention" ? (
            <Chip tone="error" icon="error">Needs attention</Chip>
          ) : (
            <Chip icon="pending">Not tested</Chip>
          )}
          <Button size="sm" icon="sync" loading={testing} onClick={() => test(false)}>
            Test connection
          </Button>
        </div>
      </div>
      {c.lastTestMessage && (
        <Notice tone={c.lastTestOk ? "success" : "error"} title={c.lastTestOk ? "Last test passed" : "Last test failed"}>
          {c.lastTestMessage}
        </Notice>
      )}

      {/* Group · Billing */}
      <div className="grid gap-4 rounded-tile bg-neutral-0 p-4 sm:grid-cols-2">
        <Field label="Billing" helper="Choose Free tier only if your provider dashboard shows this key is on a free tier.">
          {(id) => (
            <Select id={id} value={c.billingTier} onChange={(e) => patch({ billingTier: e.target.value })}>
              <option value="paid">Paid API usage</option>
              <option value="free">Free tier</option>
            </Select>
          )}
        </Field>
        <Field label="Monthly budget for this key (USD)" helper="Requests that would exceed it are blocked server-side.">
          {(id) => (
            <div className="flex gap-2">
              <Input id={id} type="number" min={0} step="0.5" value={budget} onChange={(e) => setBudget(e.target.value)} />
              <Button onClick={() => patch({ monthlyBudgetUsd: Number(budget) })}>Save</Button>
            </div>
          )}
        </Field>
        {c.billingTier === "paid" && (
          <div className="sm:col-span-2">
            <Switch
              label="Allow paid requests with this key"
              description="Off by default. Paid requests also need “Allow paid requests” in Settings, and the kill switch off."
              checked={c.paidRequestsEnabled}
              onChange={(v) => patch({ paidRequestsEnabled: v }, v ? "Paid requests enabled for this key." : "Paid requests disabled for this key.")}
            />
          </div>
        )}
      </div>

      {/* Group · Pricing */}
      {c.billingTier === "paid" && (
        <div className="flex flex-col gap-4 rounded-tile bg-neutral-0 p-4">
          <div className="flex flex-col gap-1">
            <p className="text-body font-semibold">Prices for cost estimates</p>
            <p className="text-support text-neutral-500">
              Copy current prices from the <ExtLink href={provider.pricingUrl}>pricing page</ExtLink>. Prices change, so ArcO doesn't hard-code them. Leave empty and costs show
              as “unknown”.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Input, per 1M tokens">{(id) => <Input id={id} type="number" min={0} step="0.01" value={prices.input} onChange={(e) => setPrices({ ...prices, input: e.target.value })} />}</Field>
            <Field label="Output, per 1M tokens">{(id) => <Input id={id} type="number" min={0} step="0.01" value={prices.output} onChange={(e) => setPrices({ ...prices, output: e.target.value })} />}</Field>
            {provider.canGenerateImages && (
              <Field label="Per image">{(id) => <Input id={id} type="number" min={0} step="0.001" value={prices.image} onChange={(e) => setPrices({ ...prices, image: e.target.value })} />}</Field>
            )}
          </div>
          <Button
            className="self-start"
            onClick={() =>
              patch({
                pricing: { inputPerMTokUsd: num(prices.input), outputPerMTokUsd: num(prices.output), imagePerRequestUsd: num(prices.image), verifiedAt: new Date().toISOString().slice(0, 10) },
              })
            }
          >
            Save prices
          </Button>
          {c.pricing?.verifiedAt && <p className="text-meta text-neutral-500">Prices entered {c.pricing.verifiedAt}. Example: 1,000 output tokens ≈ {formatUsd(c.pricing.outputPerMTokUsd != null ? c.pricing.outputPerMTokUsd / 1000 : null)}</p>}
        </div>
      )}

      {/* Footer */}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon="key" onClick={() => setRotate(true)}>
          Replace key
        </Button>
        <Button size="sm" variant="danger" icon="delete" onClick={() => setConfirmDelete(true)}>
          Disconnect and delete key
        </Button>
      </div>

      <ConfirmDialog
        open={confirmPaidTest}
        onClose={() => setConfirmPaidTest(false)}
        title="Send a billed test request?"
        body={`${provider.name} has no free test endpoint. Testing sends one minimal request (1 output token), which ${provider.name} bills — typically a fraction of a cent.`}
        confirmLabel="Send test request"
        onConfirm={() => test(true)}
      />
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Disconnect ${c.label}?`}
        body="The encrypted key is deleted. Participants using this connection are disabled and show “Setup required”. Past replies are kept."
        confirmLabel="Disconnect"
        danger
        onConfirm={async () => {
          await api("DELETE", `/api/connections/${c.id}`);
          await mutate(CONN_KEY);
        }}
      />
      {rotate && <RotateKeyDialog c={c} onClose={() => setRotate(false)} />}
    </section>
  );
}

function RotateKeyDialog({ c, onClose }: { c: ConnectionT; onClose: () => void }) {
  const toast = useToast();
  const [key, setKey] = useState("");
  return (
    <Dialog
      open
      onClose={onClose}
      title="Replace API key"
      description="The old key is deleted. Test the connection again afterwards."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!key.trim()}
            onClick={async () => {
              try {
                await api("PATCH", `/api/connections/${c.id}`, { apiKey: key });
                await mutate(CONN_KEY);
                onClose();
              } catch (err) {
                toast(err instanceof ApiError ? err.message : "Could not replace key.", "error");
              }
            }}
          >
            Replace key
          </Button>
        </>
      }
    >
      <Field label="New API key">{(id) => <Input id={id} type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />}</Field>
    </Dialog>
  );
}

function ConnectDialog({ provider, envAvailable, onClose }: { provider: ProviderT; envAvailable: boolean; onClose: () => void }) {
  const toast = useToast();
  const [source, setSource] = useState<"key" | "env">(envAvailable ? "env" : "key");
  const [apiKey, setApiKey] = useState("");
  const [billingTier, setBillingTier] = useState<"free" | "paid">("paid");
  const [budget, setBudget] = useState("2");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyLooksOff = provider.keyPrefixHint && apiKey.trim() && !apiKey.trim().startsWith(provider.keyPrefixHint);
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={`Connect ${provider.name}`}
      description="Read how billing works before adding a key."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={source === "key" && !apiKey.trim()}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const { connection } = await api<{ connection: ConnectionT }>("POST", "/api/connections", {
                  provider: provider.id,
                  apiKey: source === "key" ? apiKey : undefined,
                  useEnvKey: source === "env",
                  billingTier,
                  monthlyBudgetUsd: Number(budget) || 0,
                });
                // Test straight away where testing is free; Perplexity asks first.
                if (provider.id !== "perplexity") await api("POST", `/api/connections/${connection.id}/test`, {}).catch(() => {});
                await mutate(CONN_KEY);
                toast(`${provider.name} added. Check the test result.`, "success");
                onClose();
              } catch (err) {
                setError(err instanceof ApiError ? err.message : "Could not connect.");
              } finally {
                setBusy(false);
              }
            }}
          >
            {provider.id === "perplexity" ? "Save key" : "Save and test"}
          </Button>
        </>
      }
    >
      {/* Group · What you need to know */}
      <section className="flex flex-col gap-2">
        <Notice tone="info" title="Billing is separate from consumer plans">
          {provider.billingNote}
        </Notice>
        <Notice tone="neutral" icon="bolt" title="Free tier">
          {provider.freeTierNote}
        </Notice>
        <p className="text-support text-neutral-500">
          ArcO never asks for account passwords or browser cookies. {provider.keysUrl && <ExtLink href={provider.keysUrl}>Create an API key</ExtLink>}
        </p>
      </section>

      {/* Group · Credential */}
      <section className="flex flex-col gap-4">
        {envAvailable && (
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Key source">
            {(["env", "key"] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={source === s}
                onClick={() => setSource(s)}
                className={cx("rounded-tile p-4 text-left text-support font-medium", source === s ? "bg-brand-600 text-white" : "bg-neutral-100 hover:bg-brand-50")}
              >
                {s === "env" ? `Use server key (${provider.envKey})` : "Enter a key"}
              </button>
            ))}
          </div>
        )}
        {source === "key" && (
          <Field
            label="API key"
            error={error}
            helper={keyLooksOff ? `${provider.name} keys usually start with “${provider.keyPrefixHint}”. Check you copied the API key.` : "Encrypted with AES-256-GCM on the server. It is never shown again."}
          >
            {(id) => <Input id={id} type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={`${provider.keyPrefixHint ?? ""}…`} />}
          </Field>
        )}
        {source === "env" && error && <Notice tone="error">{error}</Notice>}
      </section>

      {/* Group · Spending */}
      <section className="grid gap-4 rounded-tile bg-neutral-100 p-4 sm:grid-cols-2">
        <Field label="Billing" helper="Free tier: no budget is reserved. Paid: requests stay off until you enable them.">
          {(id) => (
            <Select id={id} value={billingTier} onChange={(e) => setBillingTier(e.target.value as "free" | "paid")}>
              <option value="paid">Paid API usage</option>
              <option value="free">Free tier (I've confirmed it)</option>
            </Select>
          )}
        </Field>
        <Field label="Monthly budget (USD)">{(id) => <Input id={id} type="number" min={0} step="0.5" value={budget} onChange={(e) => setBudget(e.target.value)} />}</Field>
      </section>
    </Dialog>
  );
}
