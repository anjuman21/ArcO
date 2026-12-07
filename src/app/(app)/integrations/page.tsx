"use client";

import { useState } from "react";
import { mutate } from "swr";
import { Icon } from "@/components/icons";
import { PageFrame } from "@/components/page-frame";
import { RiskChip } from "@/components/participants";
import { Button, Chip, ConfirmDialog, Dialog, EmptyState, Field, Input, Notice, PageHeader, Panel, Select, Skeleton, Switch, useToast } from "@/components/ui";
import { api, ApiError, useApi, type McpServerT, type McpToolT } from "@/lib/ui/api";

const KEY = "/api/mcp/servers";

const PRESETS = [
  {
    id: "custom",
    label: "Custom MCP server",
    displayName: "",
    serverUrl: "",
    authType: "none" as const,
    note: "Any remote MCP server that speaks Streamable HTTP (or legacy SSE).",
  },
  {
    id: "perplexity",
    label: "Perplexity (official)",
    displayName: "Perplexity",
    serverUrl: "https://api.perplexity.ai/mcp",
    authType: "bearer" as const,
    note: "Official Perplexity MCP server, authenticated with a Perplexity API Platform key (billed per request). Verify the URL at docs.perplexity.ai/guides/mcp-server.",
  },
];

export default function IntegrationsPage() {
  const { data, isLoading } = useApi<{ servers: McpServerT[] }>(KEY);
  const [adding, setAdding] = useState(false);
  const servers = data?.servers ?? [];
  return (
    <PageFrame>
      <PageHeader
        title="Integrations"
        description="MCP servers give participants tools and data. They are separate from model providers: an MCP server doesn't answer messages by itself."
        action={
          <Button variant="primary" icon="add" onClick={() => setAdding(true)}>
            Add MCP server
          </Button>
        }
      />
      <Notice tone="info" title="How tool access works">
        New tools start disabled. Enable the ones you trust, then assign them to specific participants in each participant's settings. Tools that can write always ask
        you before each call. Tool output is treated as untrusted data and can't change a participant's instructions.
      </Notice>
      {isLoading ? (
        <Skeleton className="h-48" />
      ) : servers.length === 0 ? (
        <EmptyState icon="hub" title="No MCP servers yet" body="Add a server to discover its tools." action={<Button icon="add" onClick={() => setAdding(true)}>Add MCP server</Button>} />
      ) : (
        servers.map((s) => <ServerPanel key={s.id} s={s} />)
      )}
      {adding && <AddServerDialog onClose={() => setAdding(false)} />}
    </PageFrame>
  );
}

function ServerPanel({ s }: { s: McpServerT }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const enabled = s.tools.filter((t) => t.enabled).length;
  return (
    <Panel
      title={s.displayName}
      description={
        <span className="break-all">
          {s.serverUrl} · {s.transport === "sse" ? "SSE (legacy)" : "Streamable HTTP"} · {s.authType === "none" ? "no auth" : s.hasCredential ? `${s.authType === "bearer" ? "bearer token" : s.authHeaderName} stored` : "credential missing"}
        </span>
      }
      action={
        <div className="flex flex-wrap items-center gap-2">
          {s.status === "connected" ? (
            <Chip tone="success" icon="check_circle">Connected</Chip>
          ) : s.status === "error" ? (
            <Chip tone="error" icon="error">Connection failed</Chip>
          ) : (
            <Chip icon="cloud_off">Disconnected</Chip>
          )}
          <Button
            size="sm"
            icon="sync"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api("POST", `/api/mcp/servers/${s.id}/discover`);
                await mutate(KEY);
              } catch (err) {
                toast(err instanceof ApiError ? err.message : "Reconnect failed.", "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            Reconnect & discover
          </Button>
          <Button size="sm" variant="danger" icon="delete" onClick={() => setConfirm(true)}>
            Disconnect
          </Button>
        </div>
      }
    >
      <div className="flex flex-wrap gap-2 text-meta text-neutral-500">
        <span>
          {s.tools.length} tool{s.tools.length === 1 ? "" : "s"} · {enabled} enabled
        </span>
        {s.serverInfo?.name && <span>· Server reports “{s.serverInfo.name}” {s.serverInfo.version}</span>}
        {s.lastTestedAt && <span>· Last checked {new Date(s.lastTestedAt).toLocaleString()}</span>}
      </div>
      {s.lastError && (
        <Notice tone="error" title="Last connection attempt failed">
          {s.lastError}
        </Notice>
      )}
      {s.tools.length > 0 && (
        <ul className="flex flex-col gap-2">
          {s.tools.map((t) => (
            <ToolRow key={t.id} t={t} />
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Disconnect ${s.displayName}?`}
        body="The server, its stored credential and every participant's access to its tools are removed."
        confirmLabel="Disconnect and revoke"
        danger
        onConfirm={async () => {
          await api("DELETE", `/api/mcp/servers/${s.id}`);
          await mutate(KEY);
        }}
      />
    </Panel>
  );
}

function ToolRow({ t }: { t: McpToolT }) {
  const toast = useToast();
  const [schema, setSchema] = useState(false);
  const patch = async (body: Record<string, unknown>) => {
    try {
      await api("PATCH", `/api/mcp/tools/${t.id}`, body);
      await mutate(KEY);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not update tool.", "error");
    }
  };
  return (
    <li className="flex flex-col gap-4 rounded-tile bg-neutral-0 p-4">
      <div className="flex items-start gap-4">
        <Icon name="build" size={20} className="mt-1 shrink-0 text-neutral-400" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-mono text-support font-medium">{t.name}</p>
            <RiskChip risk={t.riskLevel} />
          </div>
          <p className="text-support text-neutral-500">{t.description || "No description provided."}</p>
        </div>
        <Switch hideLabel label={`Enable ${t.name}`} checked={t.enabled} onChange={(v) => patch({ enabled: v })} />
      </div>
      {t.riskLevel === "write" && t.enabled && (
        <Notice tone="warning" title="Write-capable tool">
          Every call needs your approval in the conversation before it runs.
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <Switch
          label="Ask before each call"
          description={t.riskLevel === "write" ? "Always on for write-capable tools." : t.riskLevel === "unknown" ? "Recommended: the server doesn't say whether this tool is read-only." : undefined}
          checked={t.requiresApproval}
          disabled={t.riskLevel === "write"}
          onChange={(v) => patch({ requiresApproval: v })}
        />
        <Button size="sm" variant="ghost" icon={schema ? "keyboard_arrow_up" : "keyboard_arrow_down"} aria-expanded={schema} onClick={() => setSchema(!schema)}>
          Input schema
        </Button>
      </div>
      {schema && <pre className="max-h-64 overflow-auto rounded-input bg-neutral-100 p-4 font-mono text-meta">{JSON.stringify(t.inputSchema, null, 2)}</pre>}
    </li>
  );
}

function AddServerDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [preset, setPreset] = useState(PRESETS[0]);
  const [form, setForm] = useState({ displayName: "", serverUrl: "", transport: "streamable_http", authType: "none", authHeaderName: "", secret: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Add MCP server"
      description="ArcO connects, runs MCP initialization and lists the server's tools. Nothing is enabled until you choose."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!form.displayName.trim() || !form.serverUrl.trim()}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const { server } = await api<{ server: McpServerT }>("POST", KEY, {
                  ...form,
                  authHeaderName: form.authType === "header" ? form.authHeaderName : undefined,
                  secret: form.authType === "none" ? undefined : form.secret,
                });
                await mutate(KEY);
                toast(server.status === "connected" ? `Connected. Found ${server.tools.length} tools.` : "Saved, but the connection failed. See details.", server.status === "connected" ? "success" : "error");
                onClose();
              } catch (err) {
                setError(err instanceof ApiError ? err.message : "Could not add server.");
              } finally {
                setBusy(false);
              }
            }}
          >
            Connect
          </Button>
        </>
      }
    >
      <Field label="Server">
        {(id) => (
          <Select
            id={id}
            value={preset.id}
            onChange={(e) => {
              const p = PRESETS.find((x) => x.id === e.target.value)!;
              setPreset(p);
              setForm({ ...form, displayName: p.displayName, serverUrl: p.serverUrl, authType: p.authType });
            }}
          >
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <p className="-mt-4 text-support text-neutral-500">{preset.note}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">{(id) => <Input id={id} value={form.displayName} maxLength={80} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />}</Field>
        <Field label="Transport">
          {(id) => (
            <Select id={id} value={form.transport} onChange={(e) => setForm({ ...form, transport: e.target.value })}>
              <option value="streamable_http">Streamable HTTP</option>
              <option value="sse">SSE (legacy)</option>
            </Select>
          )}
        </Field>
      </div>
      <Field label="Server URL" helper="https only. Private and internal network addresses are blocked." error={error}>
        {(id) => <Input id={id} type="url" inputMode="url" placeholder="https://example.com/mcp" value={form.serverUrl} onChange={(e) => setForm({ ...form, serverUrl: e.target.value })} />}
      </Field>
      <section className="flex flex-col gap-4 rounded-tile bg-neutral-100 p-4">
        <Field label="Authentication" helper="OAuth-based MCP servers aren't supported in this version.">
          {(id) => (
            <Select id={id} value={form.authType} onChange={(e) => setForm({ ...form, authType: e.target.value })}>
              <option value="none">None</option>
              <option value="bearer">Bearer token</option>
              <option value="header">API key header</option>
            </Select>
          )}
        </Field>
        {form.authType === "header" && (
          <Field label="Header name">{(id) => <Input id={id} placeholder="X-API-Key" value={form.authHeaderName} onChange={(e) => setForm({ ...form, authHeaderName: e.target.value })} />}</Field>
        )}
        {form.authType !== "none" && (
          <Field label={form.authType === "bearer" ? "Token" : "Key"} helper="Encrypted on the server and sent only to this server's URL.">
            {(id) => <Input id={id} type="password" autoComplete="off" spellCheck={false} value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} />}
          </Field>
        )}
      </section>
    </Dialog>
  );
}
