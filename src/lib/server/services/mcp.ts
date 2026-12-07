import "server-only";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { discoverTools } from "@/lib/mcp/client";
import { classifyTool, effectiveRequiresApproval, sanitizeDescription } from "@/lib/mcp/sanitize";
import { ArcoHttpError, notFound } from "../http";
import { log, redactString } from "../redact";
import { assertSafeUrl } from "../ssrf";
import { deleteCredential, storeCredential } from "../vault";

export async function getServerForOwner(ownerId: string, serverId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(serverId)) throw notFound();
  const [row] = await db()
    .select()
    .from(schema.mcpServers)
    .where(and(eq(schema.mcpServers.id, serverId), eq(schema.mcpServers.ownerId, ownerId)));
  if (!row) throw notFound();
  return row;
}

export async function getToolForOwner(ownerId: string, toolId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(toolId)) throw notFound();
  const [row] = await db()
    .select({ tool: schema.mcpTools, server: schema.mcpServers })
    .from(schema.mcpTools)
    .innerJoin(schema.mcpServers, eq(schema.mcpServers.id, schema.mcpTools.serverId))
    .where(and(eq(schema.mcpTools.id, toolId), eq(schema.mcpServers.ownerId, ownerId)));
  if (!row) throw notFound();
  return row;
}

export async function listServers(ownerId: string) {
  const servers = await db().select().from(schema.mcpServers).where(eq(schema.mcpServers.ownerId, ownerId));
  const ids = servers.map((s) => s.id);
  const tools = ids.length ? await db().select().from(schema.mcpTools).where(inArray(schema.mcpTools.serverId, ids)) : [];
  return servers.map((s) => ({
    id: s.id,
    displayName: s.displayName,
    serverUrl: s.serverUrl,
    transport: s.transport,
    authType: s.authType,
    authHeaderName: s.authHeaderName,
    hasCredential: Boolean(s.credentialReference),
    status: s.status,
    serverInfo: s.serverInfo,
    capabilities: s.capabilities,
    lastError: s.lastError,
    createdAt: s.createdAt,
    lastTestedAt: s.lastTestedAt,
    tools: tools
      .filter((t) => t.serverId === s.id)
      .map((t) => ({ ...t, requiresApproval: effectiveRequiresApproval(t) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }));
}

export async function addServer(
  ownerId: string,
  input: {
    displayName: string;
    serverUrl: string;
    transport: "streamable_http" | "sse";
    authType: "none" | "bearer" | "header";
    authHeaderName?: string;
    secret?: string;
  },
) {
  await assertSafeUrl(input.serverUrl);
  if (input.authType !== "none" && !input.secret?.trim()) throw new ArcoHttpError(400, "This auth type needs a token or key.");
  if (input.authType === "header" && !/^[A-Za-z0-9-]{1,64}$/.test(input.authHeaderName ?? "")) {
    throw new ArcoHttpError(400, "Enter a valid header name, e.g. X-API-Key.");
  }
  const [server] = await db()
    .insert(schema.mcpServers)
    .values({
      ownerId,
      displayName: input.displayName,
      serverUrl: input.serverUrl,
      transport: input.transport,
      authType: input.authType,
      authHeaderName: input.authType === "header" ? input.authHeaderName : null,
    })
    .returning();
  if (input.authType !== "none") {
    const ref = await storeCredential(ownerId, `mcp:${server.id}`, input.secret!);
    await db().update(schema.mcpServers).set({ credentialReference: ref }).where(eq(schema.mcpServers.id, server.id));
  }
  return server;
}

/** Connects, initializes and discovers tools. New tools start disabled (least privilege). */
export async function connectAndDiscover(ownerId: string, serverId: string) {
  const server = await getServerForOwner(ownerId, serverId);
  try {
    const found = await discoverTools(server);
    const names = found.tools.map((t) => t.name);
    for (const t of found.tools) {
      const cls = classifyTool(t.annotations);
      await db()
        .insert(schema.mcpTools)
        .values({
          serverId,
          name: t.name.slice(0, 128),
          description: sanitizeDescription(t.description),
          inputSchema: (t.inputSchema ?? { type: "object" }) as Record<string, unknown>,
          annotations: t.annotations ?? null,
          riskLevel: cls.riskLevel,
          requiresApproval: cls.requiresApproval,
          enabled: false,
        })
        .onConflictDoUpdate({
          target: [schema.mcpTools.serverId, schema.mcpTools.name],
          set: {
            description: sanitizeDescription(t.description),
            inputSchema: (t.inputSchema ?? { type: "object" }) as Record<string, unknown>,
            annotations: t.annotations ?? null,
            riskLevel: cls.riskLevel,
            // Re-classified as write → approval forced on again.
            requiresApproval: cls.riskLevel === "write" ? true : sql`${schema.mcpTools.requiresApproval}`,
            discoveredAt: new Date(),
          },
        });
    }
    // Tools the server no longer offers are removed.
    await db()
      .delete(schema.mcpTools)
      .where(names.length ? and(eq(schema.mcpTools.serverId, serverId), notInArray(schema.mcpTools.name, names)) : eq(schema.mcpTools.serverId, serverId));
    await db()
      .update(schema.mcpServers)
      .set({ status: "connected", capabilities: found.capabilities, serverInfo: found.serverInfo ?? null, lastError: null, lastTestedAt: new Date() })
      .where(eq(schema.mcpServers.id, serverId));
    log("mcp_discover", { serverId, ok: true, tools: names.length });
  } catch (err) {
    const message = redactString(err instanceof Error ? err.message : String(err)).slice(0, 300);
    await db()
      .update(schema.mcpServers)
      .set({ status: "error", lastError: message, lastTestedAt: new Date() })
      .where(eq(schema.mcpServers.id, serverId));
    log("mcp_discover", { serverId, ok: false });
  }
  return (await listServers(ownerId)).find((s) => s.id === serverId)!;
}

export async function updateTool(ownerId: string, toolId: string, patch: { enabled?: boolean; requiresApproval?: boolean }) {
  const { tool } = await getToolForOwner(ownerId, toolId);
  const set: Partial<typeof schema.mcpTools.$inferInsert> = {};
  if (patch.enabled !== undefined) set.enabled = patch.enabled;
  if (patch.requiresApproval !== undefined) {
    if (tool.riskLevel === "write" && !patch.requiresApproval) {
      throw new ArcoHttpError(400, "Write-capable tools always require approval.");
    }
    set.requiresApproval = patch.requiresApproval;
  }
  const [row] = await db().update(schema.mcpTools).set(set).where(eq(schema.mcpTools.id, toolId)).returning();
  if (patch.enabled === false) await revokeToolFromParticipants(ownerId, [toolId]);
  return row;
}

async function revokeToolFromParticipants(ownerId: string, toolIds: string[]) {
  const rows = await db()
    .select({ p: schema.participants })
    .from(schema.participants)
    .innerJoin(schema.rooms, eq(schema.rooms.id, schema.participants.roomId))
    .where(eq(schema.rooms.ownerId, ownerId));
  for (const { p } of rows) {
    const next = p.toolPermissions.filter((id) => !toolIds.includes(id));
    if (next.length !== p.toolPermissions.length) {
      await db().update(schema.participants).set({ toolPermissions: next }).where(eq(schema.participants.id, p.id));
    }
  }
}

/** Disconnects the server, revokes its credential and every participant's access to its tools. */
export async function deleteServer(ownerId: string, serverId: string) {
  const server = await getServerForOwner(ownerId, serverId);
  const tools = await db().select({ id: schema.mcpTools.id }).from(schema.mcpTools).where(eq(schema.mcpTools.serverId, serverId));
  await revokeToolFromParticipants(ownerId, tools.map((t) => t.id));
  await db().delete(schema.mcpServers).where(eq(schema.mcpServers.id, serverId));
  await deleteCredential(ownerId, server.credentialReference);
}

/** Enabled, permitted tools on connected servers for one participant. */
export async function toolsForParticipant(ownerId: string, permittedToolIds: string[]) {
  if (!permittedToolIds.length) return [];
  return db()
    .select({ tool: schema.mcpTools, server: schema.mcpServers })
    .from(schema.mcpTools)
    .innerJoin(schema.mcpServers, eq(schema.mcpServers.id, schema.mcpTools.serverId))
    .where(
      and(
        inArray(schema.mcpTools.id, permittedToolIds),
        eq(schema.mcpTools.enabled, true),
        eq(schema.mcpServers.ownerId, ownerId),
        eq(schema.mcpServers.status, "connected"),
      ),
    );
}
