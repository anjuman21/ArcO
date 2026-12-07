"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { mutate } from "swr";
import { Icon } from "./icons";
import { Button, Chip, ConfirmDialog, cx, Dialog, Field, IconButton, Input, Notice, Select, Switch, Textarea, useToast } from "./ui";
import { api, ApiError, useApi, type ConnectionT, type McpServerT, type ParticipantT, type RoleT } from "@/lib/ui/api";

// ── Identity ────────────────────────────────────────────────────────────────
export function Avatar({ name, headmaster, size = 40 }: { name: string; headmaster?: boolean; size?: 32 | 40 }) {
  const initials = name.trim().slice(0, 2).toUpperCase() || "?";
  return (
    <span
      aria-hidden
      className={cx(
        "relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold",
        size === 40 ? "size-10 text-support" : "size-8 text-meta",
        headmaster ? "bg-brand-600 text-white" : "bg-neutral-200 text-neutral-700",
      )}
    >
      {initials}
      {headmaster && (
        <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-neutral-0 text-brand-600">
          <Icon name="stars" size={16} />
        </span>
      )}
    </span>
  );
}

export function ParticipantStateChip({ p }: { p: Pick<ParticipantT, "state" | "billingTier"> }) {
  switch (p.state) {
    case "simulated":
      return <Chip tone="warning" icon="science">Simulated</Chip>;
    case "connected":
      return (
        <Chip tone="success" icon="check_circle">
          {p.billingTier === "free" ? "Connected · free tier" : "Connected · paid"}
        </Chip>
      );
    case "needs_attention":
      return <Chip tone="error" icon="error">Needs attention</Chip>;
    case "unsupported":
      return <Chip tone="neutral" icon="block">Unsupported</Chip>;
    default:
      return <Chip tone="neutral" icon="link">Setup required</Chip>;
  }
}

// ── Roster panel ────────────────────────────────────────────────────────────
export function RosterPanel({ roomId, onClose }: { roomId: string; onClose?: () => void }) {
  const key = `/api/rooms/${roomId}/participants`;
  const { data, isLoading } = useApi<{ participants: ParticipantT[] }>(key);
  const toast = useToast();
  const [editing, setEditing] = useState<ParticipantT | null>(null);
  const [adding, setAdding] = useState(false);
  const participants = data?.participants ?? [];
  const enabledCount = participants.filter((p) => p.enabled).length;

  return (
    <div className="flex h-full flex-col gap-6 p-4">
      <header className="flex items-center justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-section font-semibold">Participants</h2>
          <p className="text-support text-neutral-500">
            {enabledCount} of {participants.length} will answer
          </p>
        </div>
        <div className="flex items-center gap-1">
          <IconButton icon="add" label="Add participant" onClick={() => setAdding(true)} />
          {onClose && <IconButton icon="close" label="Close participants" onClick={onClose} />}
        </div>
      </header>
      <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto" aria-busy={isLoading}>
        {isLoading && [0, 1, 2].map((i) => <li key={i} className="h-24 animate-pulse rounded-tile bg-neutral-0/70" />)}
        {participants.map((p) => (
          <li key={p.id} className={cx("flex flex-col gap-4 rounded-tile bg-neutral-0 p-4", !p.enabled && "opacity-70")}>
            <div className="flex items-start gap-4">
              <Avatar name={p.displayName} headmaster={p.isHeadmaster} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="truncate text-body font-semibold">{p.displayName}</p>
                <p className="truncate text-support text-neutral-500">{p.roleName}</p>
              </div>
              <Switch
                hideLabel
                label={`${p.displayName} answers in this room`}
                checked={p.enabled}
                onChange={async (v) => {
                  try {
                    await api("PATCH", `/api/participants/${p.id}`, { enabled: v });
                    await mutate(key);
                  } catch (err) {
                    toast(err instanceof ApiError ? err.message : "Could not update participant.", "error");
                    if (err instanceof ApiError && v) setEditing(p);
                  }
                }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ParticipantStateChip p={p} />
              <span className="truncate text-meta text-neutral-500">
                {p.mode === "demo" ? "No model · simulated" : p.modelId ?? "No model selected"}
              </span>
            </div>
            {p.state !== "connected" && p.state !== "simulated" && <p className="text-support text-neutral-500">{p.stateReason}</p>}
            <Button size="sm" icon="tune" onClick={() => setEditing(p)} className="self-start">
              Configure
            </Button>
          </li>
        ))}
      </ul>
      {editing && (
        <ParticipantDialog
          participant={participants.find((p) => p.id === editing.id) ?? editing}
          onClose={() => setEditing(null)}
          onSaved={() => mutate(key)}
        />
      )}
      {adding && <AddParticipantDialog roomId={roomId} onClose={() => setAdding(false)} onSaved={() => mutate(key)} />}
    </div>
  );
}

// ── Participant settings ────────────────────────────────────────────────────
export function ParticipantDialog({ participant: p, onClose, onSaved }: { participant: ParticipantT; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { data: rolesData } = useApi<{ roles: RoleT[] }>("/api/roles");
  const { data: connData } = useApi<{ connections: ConnectionT[] }>("/api/connections");
  const { data: mcpData } = useApi<{ servers: McpServerT[] }>("/api/mcp/servers");
  const roles = rolesData?.roles ?? [];
  const connections = (connData?.connections ?? []).filter((c) => p.provider === "unresolved" || c.provider === p.provider);

  const [form, setForm] = useState({
    displayName: p.displayName,
    mode: p.mode as "demo" | "live",
    providerConnectionId: p.providerConnectionId,
    modelId: p.modelId,
    roleId: p.roleId,
    roleInstructions: p.roleInstructions,
    contextSharing: p.contextSharing as "recent" | "current_only",
    toolPermissions: p.toolPermissions,
    googleSearchGrounding: Boolean(p.options?.googleSearchGrounding),
    imageModelId: (p.options as { imageModelId?: string | null })?.imageModelId ?? null,
  });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const conn = connections.find((c) => c.id === form.providerConnectionId) ?? null;
  const textModels = (conn?.models ?? []).filter((m) => m.capabilities.text !== false);
  const imageModels = (conn?.models ?? []).filter((m) => m.capabilities.imageOutput);
  const enabledTools = useMemo(
    () => (mcpData?.servers ?? []).flatMap((s) => s.tools.filter((t) => t.enabled).map((t) => ({ ...t, serverName: s.displayName }))),
    [mcpData],
  );
  const provider = conn?.provider ?? p.provider;
  const modelChanged = form.modelId !== p.modelId;

  const save = async () => {
    setBusy(true);
    try {
      // Send only what changed: a model switch sends modelId alone.
      const patch: Record<string, unknown> = {};
      if (form.displayName !== p.displayName) patch.displayName = form.displayName;
      if (form.mode !== p.mode) patch.mode = form.mode;
      if (form.providerConnectionId !== p.providerConnectionId) patch.providerConnectionId = form.providerConnectionId;
      if (modelChanged || form.providerConnectionId !== p.providerConnectionId) patch.modelId = form.modelId;
      if (form.roleId !== p.roleId) patch.roleId = form.roleId;
      if (form.roleInstructions !== p.roleInstructions) patch.roleInstructions = form.roleInstructions;
      if (form.contextSharing !== p.contextSharing) patch.contextSharing = form.contextSharing;
      if (JSON.stringify(form.toolPermissions) !== JSON.stringify(p.toolPermissions)) patch.toolPermissions = form.toolPermissions;
      const oldImage = (p.options as { imageModelId?: string | null })?.imageModelId ?? null;
      if (form.googleSearchGrounding !== Boolean(p.options?.googleSearchGrounding) || form.imageModelId !== oldImage) {
        patch.options = { googleSearchGrounding: form.googleSearchGrounding, imageModelId: form.imageModelId };
      }
      if (Object.keys(patch).length) await api("PATCH", `/api/participants/${p.id}`, patch);
      onSaved();
      toast(modelChanged && p.isHeadmaster ? "Model changed. Role and history are unchanged." : "Participant saved.", "success");
      onClose();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not save.", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={`${p.displayName} settings`}
      description={`${p.roleName} · ${p.providerName}`}
      footer={
        <>
          <Button variant="danger" icon="delete" onClick={() => setConfirmRemove(true)} className="mr-auto">
            Remove
          </Button>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      {/* Group · Identity */}
      <section className="flex flex-col gap-4">
        <Field label="Display name" helper="Renaming doesn't change the provider.">
          {(id) => <Input id={id} value={form.displayName} maxLength={60} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />}
        </Field>
      </section>

      {/* Group · Connection and model */}
      <section className="flex flex-col gap-4 rounded-tile bg-neutral-100 p-4">
        <h3 className="text-body font-semibold">Connection and model</h3>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Response source">
          {(["demo", "live"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={form.mode === m}
              onClick={() => setForm({ ...form, mode: m })}
              className={cx(
                "flex flex-col gap-1 rounded-tile p-4 text-left transition-colors",
                form.mode === m ? "bg-brand-600 text-white" : "bg-neutral-0 text-neutral-800 hover:bg-brand-50",
              )}
            >
              <span className="text-body font-semibold">{m === "demo" ? "Demo (simulated)" : "Live provider"}</span>
              <span className={cx("text-support", form.mode === m ? "text-brand-100" : "text-neutral-500")}>
                {m === "demo" ? "Labelled simulated replies. No API calls." : "Real replies from a connected API."}
              </span>
            </button>
          ))}
        </div>
        {form.mode === "live" && (
          <>
            {p.provider === "unresolved" && (
              <Notice tone="warning" title="Muse's provider isn't identified">
                ArcO doesn't guess an endpoint for “Muse”. You can run this role on any provider you've connected, or tell the project owner which service
                Muse is so a dedicated adapter can be added.
              </Notice>
            )}
            {connections.length === 0 ? (
              <Notice tone="info" title="No connection yet" action={<Link href="/participants" className="text-support font-semibold text-brand-700 underline">Connect</Link>}>
                Add a {p.provider === "unresolved" ? "provider" : p.providerName} API key in Participants → Providers, then test it.
              </Notice>
            ) : (
              <>
                <Field label="Provider connection">
                  {(id) => (
                    <Select
                      id={id}
                      value={form.providerConnectionId ?? ""}
                      onChange={(e) => setForm({ ...form, providerConnectionId: e.target.value || null, modelId: null, imageModelId: null })}
                    >
                      <option value="">Choose a connection…</option>
                      {connections.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label} — {c.status === "connected" ? "connected" : "not tested"} · {c.billingTier === "free" ? "free tier" : "paid"}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field
                  label="Model"
                  helper={
                    p.isHeadmaster
                      ? "Changing the model affects future responses. Your Headmaster role and room history remain unchanged."
                      : conn?.modelsFetchedAt
                        ? `From the provider's model list, fetched ${new Date(conn.modelsFetchedAt).toLocaleString()}.`
                        : "Test the connection to load the verified model list."
                  }
                >
                  {(id) => (
                    <Select id={id} value={form.modelId ?? ""} disabled={!conn || textModels.length === 0} onChange={(e) => setForm({ ...form, modelId: e.target.value || null })}>
                      <option value="">{textModels.length ? "Choose a model…" : "No verified models yet"}</option>
                      {textModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label === m.id ? m.id : `${m.label} (${m.id})`}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                {modelChanged && p.modelId && (
                  <Notice tone="info" title="Only the model changes">
                    {p.modelId} → {form.modelId ?? "none"}. Earlier replies keep the model that wrote them.
                  </Notice>
                )}
                {provider === "openai" && (
                  <Field label="Image model" helper="Used only when you turn on Generate image for a message. Billed as a separate image cost.">
                    {(id) => (
                      <Select id={id} value={form.imageModelId ?? ""} disabled={!imageModels.length} onChange={(e) => setForm({ ...form, imageModelId: e.target.value || null })}>
                        <option value="">{imageModels.length ? "No image generation" : "No image models on this key"}</option>
                        {imageModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.id}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                )}
                {provider === "gemini" && (
                  <Switch
                    label="Google Search grounding"
                    description="Lets Gemini search Google and cite sources. May be billed separately from the free tier."
                    checked={form.googleSearchGrounding}
                    onChange={(v) => setForm({ ...form, googleSearchGrounding: v })}
                  />
                )}
              </>
            )}
          </>
        )}
        <div className="flex flex-wrap items-center gap-4">
          <Button
            size="sm"
            icon="sync"
            loading={testing}
            onClick={async () => {
              setTesting(true);
              try {
                setTestResult(await api("POST", `/api/participants/${p.id}/test`));
              } catch (err) {
                setTestResult({ ok: false, message: err instanceof ApiError ? err.message : "Test failed." });
              } finally {
                setTesting(false);
              }
            }}
          >
            Test saved settings
          </Button>
          {testResult && (
            <Chip tone={testResult.ok ? "success" : "error"} icon={testResult.ok ? "check_circle" : "error"} className="h-auto py-1 whitespace-normal">
              {testResult.message}
            </Chip>
          )}
        </div>
      </section>

      {/* Group · Role */}
      <section className="flex flex-col gap-4">
        <h3 className="text-body font-semibold">Role</h3>
        <Field label="Role" helper={p.isHeadmaster ? "This participant is the room's Headmaster. It keeps that position whatever model or role text you choose." : undefined}>
          {(id) => (
            <Select
              id={id}
              value={form.roleId}
              onChange={(e) => {
                const role = roles.find((r) => r.id === e.target.value);
                setForm({ ...form, roleId: e.target.value, roleInstructions: role?.systemInstructions ?? form.roleInstructions });
              }}
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.isPreset ? "" : " (custom)"}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Role instructions" helper="Sent as this participant's system instructions. Editing here doesn't change the preset.">
          {(id) => <Textarea id={id} rows={8} value={form.roleInstructions} onChange={(e) => setForm({ ...form, roleInstructions: e.target.value })} />}
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            onClick={() => {
              const role = roles.find((r) => r.id === form.roleId);
              if (role) setForm({ ...form, roleInstructions: role.systemInstructions });
            }}
          >
            Reset to role preset
          </Button>
          <Button
            size="sm"
            icon="content_copy"
            onClick={async () => {
              const role = roles.find((r) => r.id === form.roleId);
              try {
                const res = await api<{ role: RoleT }>("POST", "/api/roles", {
                  name: `${role?.name ?? "Role"} (copy)`,
                  description: role?.description ?? "",
                  systemInstructions: form.roleInstructions,
                });
                await mutate("/api/roles");
                setForm({ ...form, roleId: res.role.id });
                toast("Role duplicated.", "success");
              } catch {
                toast("Could not duplicate role.", "error");
              }
            }}
          >
            Save as new role
          </Button>
        </div>
      </section>

      {/* Group · Context and tools */}
      <section className="flex flex-col gap-4 rounded-tile bg-neutral-100 p-4">
        <h3 className="text-body font-semibold">Context and tools</h3>
        <Field label="Context shared with this participant">
          {(id) => (
            <Select id={id} value={form.contextSharing} onChange={(e) => setForm({ ...form, contextSharing: e.target.value as "recent" | "current_only" })}>
              <option value="recent">Recent room messages + the current message</option>
              <option value="current_only">Only the current message</option>
            </Select>
          )}
        </Field>
        <div className="flex flex-col gap-2">
          <p className="text-support font-medium text-neutral-700">MCP tools this participant may call</p>
          {form.mode === "demo" ? (
            <p className="text-support text-neutral-500">Demo participants never call tools.</p>
          ) : !["anthropic", "openai", "gemini"].includes(provider) ? (
            <p className="text-support text-neutral-500">This provider doesn't take ArcO's MCP tools.</p>
          ) : enabledTools.length === 0 ? (
            <p className="text-support text-neutral-500">
              No enabled tools. Add an MCP server and enable tools in <Link href="/integrations" className="font-medium text-brand-700 underline">Integrations</Link>.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {enabledTools.map((t) => {
                const checked = form.toolPermissions.includes(t.id);
                return (
                  <li key={t.id}>
                    <label className="flex cursor-pointer items-center gap-4 rounded-input bg-neutral-0 px-4 py-2">
                      <input
                        type="checkbox"
                        className="size-4 accent-brand-600"
                        checked={checked}
                        onChange={() =>
                          setForm({
                            ...form,
                            toolPermissions: checked ? form.toolPermissions.filter((x) => x !== t.id) : [...form.toolPermissions, t.id],
                          })
                        }
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-support font-medium">{t.name}</span>
                        <span className="truncate text-meta text-neutral-500">{t.serverName}</span>
                      </span>
                      <RiskChip risk={t.riskLevel} />
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
      <ConfirmDialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        title={`Remove ${p.displayName}?`}
        body="The participant leaves this room. Its earlier replies stay in the conversation."
        confirmLabel="Remove participant"
        danger
        onConfirm={async () => {
          await api("DELETE", `/api/participants/${p.id}`);
          onSaved();
          onClose();
        }}
      />
    </Dialog>
  );
}

export function RiskChip({ risk }: { risk: string }) {
  if (risk === "read") return <Chip tone="success" icon="visibility">Read-only</Chip>;
  if (risk === "write") return <Chip tone="error" icon="edit">Can write</Chip>;
  return <Chip tone="warning" icon="warning">Unknown risk</Chip>;
}

function AddParticipantDialog({ roomId, onClose, onSaved }: { roomId: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { data: rolesData } = useApi<{ roles: RoleT[] }>("/api/roles");
  const { data: connData } = useApi<{ connections: ConnectionT[] }>("/api/connections");
  const roles = rolesData?.roles ?? [];
  const conns = (connData?.connections ?? []).filter((c) => c.status === "connected");
  const [displayName, setDisplayName] = useState("");
  const [pickedRoleId, setRoleId] = useState("");
  const roleId = pickedRoleId || roles[0]?.id || "";
  const [connectionId, setConnectionId] = useState("");
  const [modelId, setModelId] = useState("");
  const [busy, setBusy] = useState(false);
  const conn = conns.find((c) => c.id === connectionId);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add participant"
      description="Participant, role, provider and model are separate. Pick each one."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!displayName.trim() || !roleId}
            onClick={async () => {
              setBusy(true);
              try {
                await api("POST", `/api/rooms/${roomId}/participants`, {
                  displayName,
                  roleId,
                  providerConnectionId: connectionId || null,
                  modelId: modelId || null,
                  mode: connectionId ? "live" : "demo",
                });
                onSaved();
                onClose();
              } catch (err) {
                toast(err instanceof ApiError ? err.message : "Could not add participant.", "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            Add
          </Button>
        </>
      }
    >
      <Field label="Display name">{(id) => <Input id={id} value={displayName} maxLength={60} onChange={(e) => setDisplayName(e.target.value)} autoFocus />}</Field>
      <Field label="Role">
        {(id) => (
          <Select id={id} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Provider connection" helper="Leave empty to add a simulated demo participant.">
        {(id) => (
          <Select id={id} value={connectionId} onChange={(e) => { setConnectionId(e.target.value); setModelId(""); }}>
            <option value="">Demo (simulated)</option>
            {conns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {conn && (
        <Field label="Model">
          {(id) => (
            <Select id={id} value={modelId} onChange={(e) => setModelId(e.target.value)}>
              <option value="">Choose a model…</option>
              {conn.models.filter((m) => m.capabilities.text !== false).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </Dialog>
  );
}
