import "server-only";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { McpServer } from "@/lib/db/schema";
import { assertSafeUrl, safeFetch } from "@/lib/server/ssrf";
import { resolveCredential } from "@/lib/server/vault";

export type DiscoveredTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
};

async function authHeaders(server: McpServer): Promise<Record<string, string>> {
  if (server.authType === "none") return {};
  const secret = await resolveCredential(server.ownerId, server.credentialReference);
  if (!secret) throw new Error("The credential for this MCP server is missing.");
  if (server.authType === "bearer") return { authorization: `Bearer ${secret}` };
  const name = server.authHeaderName?.trim();
  if (!name || !/^[A-Za-z0-9-]{1,64}$/.test(name)) throw new Error("Invalid auth header name.");
  return { [name]: secret };
}

/** Opens an MCP client session over a supported remote transport, through the SSRF guard. */
export async function connectMcp(server: McpServer, timeoutMs = 20_000): Promise<Client> {
  const url = await assertSafeUrl(server.serverUrl);
  const headers = await authHeaders(server);
  const fetchImpl = (input: string | URL | Request, init?: RequestInit) => safeFetch(input, init, timeoutMs);
  const client = new Client({ name: "ArcO", version: "0.1.0" }, { capabilities: {} });
  const transport =
    server.transport === "sse"
      ? new SSEClientTransport(url, { requestInit: { headers }, fetch: fetchImpl })
      : new StreamableHTTPClientTransport(url, { requestInit: { headers }, fetch: fetchImpl });
  await client.connect(transport, { timeout: timeoutMs });
  return client;
}

export async function discoverTools(server: McpServer) {
  const client = await connectMcp(server);
  try {
    const tools: DiscoveredTool[] = [];
    const caps = client.getServerCapabilities() ?? {};
    if (caps.tools) {
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await client.listTools(cursor ? { cursor } : undefined);
        tools.push(...(res.tools as DiscoveredTool[]));
        cursor = res.nextCursor;
        if (!cursor) break;
      }
    }
    return { tools: tools.slice(0, 200), capabilities: caps as Record<string, unknown>, serverInfo: client.getServerVersion() };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function callMcpTool(server: McpServer, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const client = await connectMcp(server);
  try {
    return await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 60_000 });
  } finally {
    await client.close().catch(() => {});
  }
}
