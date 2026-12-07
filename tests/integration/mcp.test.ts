import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, schema } from "@/lib/db";
import { decideToolCall, sendMessage, setAdapterFactory, waitForIdle } from "@/lib/orchestrator";
import type { AdapterEvent, ParticipantRequest } from "@/lib/providers/types";
import { addServer, connectAndDiscover, deleteServer, listServers, updateTool } from "@/lib/server/services/mcp";
import { getParticipantForOwner, updateParticipant } from "@/lib/server/services/participants";
import { mockFactory, type Call } from "../support/mock-adapter";
import { fakeConnection, newOwner, newRoom, onlyEnable } from "../support/fixtures";
import { startTestMcpServer } from "../support/mcp-server";

let mcp: Awaited<ReturnType<typeof startTestMcpServer>>;
beforeAll(async () => {
  mcp = await startTestMcpServer({ token: "test-token-123" });
});
afterAll(async () => {
  await mcp.close();
});
afterEach(async () => {
  await waitForIdle();
  setAdapterFactory(null);
  delete process.env.ARCO_ALLOW_PRIVATE_MCP;
});

const idem = () => `mcp-${Date.now()}-${Math.random()}`;

/** Mock model that calls one tool on its first turn, then answers with the tool output. */
const callsTool = (suffix: string, args: Record<string, unknown>) => (req: ParticipantRequest): AdapterEvent[] => {
  if (!req.toolTurns?.length) {
    const tool = req.tools?.find((t) => t.name.endsWith(suffix));
    if (!tool) return [{ type: "completed", result: { content: "no tool available", provider: "anthropic", modelId: req.modelId } }];
    return [{ type: "completed", result: { content: "", provider: "anthropic", modelId: req.modelId, requestedToolCalls: [{ id: "call-1", name: tool.name, arguments: args }] } }];
  }
  const out = req.toolTurns.find((t) => t.role === "tool") as { content: string };
  return [
    { type: "text_delta", text: `Tool said: ${out.content.slice(0, 200)}` },
    { type: "completed", result: { content: `Tool said: ${out.content.slice(0, 200)}`, provider: "anthropic", modelId: req.modelId } },
  ];
};

async function setup() {
  process.env.ARCO_ALLOW_PRIVATE_MCP = "true"; // trusted local mode for the loopback test server
  const owner = await newOwner();
  const server = await addServer(owner, { displayName: "Test MCP", serverUrl: mcp.url, transport: "streamable_http", authType: "bearer", secret: "test-token-123" });
  const discovered = await connectAndDiscover(owner, server.id);
  const tool = (n: string) => discovered.tools.find((t) => t.name === n)!;
  const conn = await fakeConnection(owner, { provider: "anthropic" });
  const { room, byName } = await newRoom(owner);
  await onlyEnable(room.id, ["Claude", "Gemini"]);
  await updateParticipant(owner, byName.Claude.id, { mode: "live", providerConnectionId: conn.id, modelId: "model-a" });
  return { owner, server, discovered, tool, room, byName };
}

describe("MCP server management", () => {
  it("connects with bearer auth, initializes and discovers tools disabled by default with risk levels", async () => {
    const { discovered, tool } = await setup();
    expect(discovered.status).toBe("connected");
    expect(discovered.serverInfo).toMatchObject({ name: "arco-test-server" });
    expect(discovered.tools.map((t) => t.name).sort()).toEqual(["create_note", "echo", "mystery"]);
    expect(discovered.tools.every((t) => !t.enabled)).toBe(true);
    expect(tool("echo")).toMatchObject({ riskLevel: "read", requiresApproval: false });
    expect(tool("create_note")).toMatchObject({ riskLevel: "write", requiresApproval: true });
    expect(tool("mystery")).toMatchObject({ riskLevel: "unknown", requiresApproval: true });
    expect(discovered.hasCredential).toBe(true);
    expect(JSON.stringify(discovered)).not.toContain("test-token-123"); // secret never returned
  });

  it("reports a failed connection honestly when auth is wrong", async () => {
    process.env.ARCO_ALLOW_PRIVATE_MCP = "true";
    const owner = await newOwner();
    const s = await addServer(owner, { displayName: "Bad", serverUrl: mcp.url, transport: "streamable_http", authType: "bearer", secret: "wrong" });
    const r = await connectAndDiscover(owner, s.id);
    expect(r.status).toBe("error");
    expect(r.tools).toHaveLength(0);
  });

  it("blocks private-network URLs unless trusted local mode is on (SSRF)", async () => {
    const owner = await newOwner();
    await expect(addServer(owner, { displayName: "x", serverUrl: "https://127.0.0.1/mcp", transport: "streamable_http", authType: "none" })).rejects.toThrow(/private/);
    await expect(addServer(owner, { displayName: "x", serverUrl: mcp.url, transport: "streamable_http", authType: "none" })).rejects.toThrow(/https/);
  });

  it("never lets write tools skip approval, and only enabled tools can be assigned", async () => {
    const { owner, tool, byName } = await setup();
    await expect(updateTool(owner, tool("create_note").id, { requiresApproval: false })).rejects.toThrow(/always require approval/);
    await expect(updateParticipant(owner, byName.Claude.id, { toolPermissions: [tool("echo").id] })).rejects.toThrow(/Only enabled tools/);
    await updateTool(owner, tool("echo").id, { enabled: true });
    await updateParticipant(owner, byName.Claude.id, { toolPermissions: [tool("echo").id] });
    expect((await getParticipantForOwner(owner, byName.Claude.id)).toolPermissions).toEqual([tool("echo").id]);
    // Another owner cannot assign it.
    const other = await newOwner();
    const { byName: otherRoster } = await newRoom(other);
    await expect(updateParticipant(other, otherRoster.Claude.id, { toolPermissions: [tool("echo").id] })).rejects.toThrow(/Only enabled tools/);
  });
});

describe("MCP tool execution in a round", () => {
  it("runs a permitted read tool, records it, and passes output as untrusted data", async () => {
    const { owner, tool, room, byName } = await setup();
    await updateTool(owner, tool("echo").id, { enabled: true });
    await updateParticipant(owner, byName.Claude.id, { toolPermissions: [tool("echo").id] });
    const calls: Call[] = [];
    setAdapterFactory(mockFactory({ Claude: { turn: callsTool("echo", { text: "hello" }) } }, calls));
    const res = await sendMessage(owner, room.id, { content: "use the tool", idempotencyKey: idem() });
    await waitForIdle();

    // Only Claude was given tools; Gemini (no permission) and demo participants get none.
    const claudeCalls = calls.filter((c) => c.participantId === byName.Claude.id);
    expect(claudeCalls[0].req.tools?.map((t) => t.name)).toEqual(["mcp1_echo"]);
    expect(calls.filter((c) => c.participantId === byName.Gemini.id).every((c) => !c.req.tools)).toBe(true);

    const tc = await db().select().from(schema.toolCalls).where(eq(schema.toolCalls.roundId, res.round.id));
    expect(tc).toHaveLength(1);
    expect(tc[0]).toMatchObject({ toolName: "echo", serverName: "Test MCP", status: "completed", sanitizedArguments: { text: "hello" } });
    const toolTurn = claudeCalls[1].req.toolTurns!.find((t) => t.role === "tool") as { content: string };
    expect(toolTurn.content).toMatch(/^<tool_output untrusted="true">/);
    expect(toolTurn.content).toContain("echo: hello");
    const msg = (await db().select().from(schema.messages).where(eq(schema.messages.roundId, res.round.id))).find((m) => m.participantId === byName.Claude.id)!;
    expect(msg.status).toBe("completed");
    expect(msg.toolCalls).toEqual([expect.objectContaining({ toolName: "echo", status: "completed" })]);
  });

  it("waits for host approval before a write tool runs, and respects a denial", async () => {
    const { owner, tool, room, byName } = await setup();
    await updateTool(owner, tool("create_note").id, { enabled: true });
    await updateParticipant(owner, byName.Claude.id, { toolPermissions: [tool("create_note").id] });
    setAdapterFactory(mockFactory({ Claude: { turn: callsTool("create_note", { body: "hi" }) } }, []));

    const notesBefore = mcp.notes.length;
    const r1 = await sendMessage(owner, room.id, { content: "write", idempotencyKey: idem() });
    const pending = await waitFor(async () => (await db().select().from(schema.toolCalls).where(eq(schema.toolCalls.roundId, r1.round.id))).find((t) => t.status === "pending_approval"));
    expect(mcp.notes.length).toBe(notesBefore); // nothing ran yet
    await decideToolCall(owner, pending.id, true);
    await waitForIdle();
    expect(mcp.notes.length).toBe(notesBefore + 1);

    const r2 = await sendMessage(owner, room.id, { content: "write again", idempotencyKey: idem() });
    const pending2 = await waitFor(async () => (await db().select().from(schema.toolCalls).where(eq(schema.toolCalls.roundId, r2.round.id))).find((t) => t.status === "pending_approval"));
    const stranger = await newOwner();
    await expect(decideToolCall(stranger, pending2.id, true)).rejects.toThrow(/Not found/);
    await decideToolCall(owner, pending2.id, false);
    await waitForIdle();
    expect(mcp.notes.length).toBe(notesBefore + 1); // denied call never ran
    const denied = (await db().select().from(schema.toolCalls).where(eq(schema.toolCalls.id, pending2.id)))[0];
    expect(denied.status).toBe("denied");
  });

  it("picks up an approval recorded by another server instance", async () => {
    const { owner, tool, room, byName } = await setup();
    await updateTool(owner, tool("create_note").id, { enabled: true });
    await updateParticipant(owner, byName.Claude.id, { toolPermissions: [tool("create_note").id] });
    setAdapterFactory(mockFactory({ Claude: { turn: callsTool("create_note", { body: "from another instance" }) } }, []));
    const notesBefore = mcp.notes.length;
    const r = await sendMessage(owner, room.id, { content: "write", idempotencyKey: idem() });
    const pending = await waitFor(async () => (await db().select().from(schema.toolCalls).where(eq(schema.toolCalls.roundId, r.round.id))).find((t) => t.status === "pending_approval"));
    // What decideToolCall does on a different instance: only the database row changes, no in-memory waiter is resolved.
    await db().update(schema.toolCalls).set({ status: "running" }).where(eq(schema.toolCalls.id, pending.id));
    await waitForIdle();
    expect(mcp.notes.length).toBe(notesBefore + 1);
    expect((await db().select().from(schema.toolCalls).where(eq(schema.toolCalls.id, pending.id)))[0].status).toBe("completed");
    await expect(decideToolCall(owner, pending.id, false)).rejects.toThrow(/no longer waiting/);
  });

  it("disconnecting a server revokes participant access and deletes its credential", async () => {
    const { owner, server, tool, byName } = await setup();
    await updateTool(owner, tool("echo").id, { enabled: true });
    await updateParticipant(owner, byName.Claude.id, { toolPermissions: [tool("echo").id] });
    const credRef = (await db().select().from(schema.mcpServers).where(eq(schema.mcpServers.id, server.id)))[0].credentialReference!;
    await deleteServer(owner, server.id);
    expect((await getParticipantForOwner(owner, byName.Claude.id)).toolPermissions).toEqual([]);
    expect(await db().select().from(schema.credentials).where(eq(schema.credentials.id, credRef))).toHaveLength(0);
    expect(await listServers(owner)).toHaveLength(0);
  });
});

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 5000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out waiting");
}
