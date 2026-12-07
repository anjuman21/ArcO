import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/lib/db";
import * as connections from "@/app/api/connections/route";
import * as connectionTest from "@/app/api/connections/[connectionId]/test/route";
import * as rooms from "@/app/api/rooms/route";
import * as messages from "@/app/api/rooms/[roomId]/messages/route";
import * as settings from "@/app/api/settings/route";

const SECRET = "sk-ant-api03-THIS-IS-A-FAKE-TEST-KEY-1234567890";
const req = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/x", {
    method,
    headers: { host: "localhost:3000", "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });

describe("API routes", () => {
  it("stores API keys encrypted and never returns them", async () => {
    const res = await connections.POST(req("POST", { provider: "anthropic", apiKey: SECRET, billingTier: "paid" }));
    expect(res.status).toBe(201);
    const created = await res.text();
    expect(created).not.toContain(SECRET);
    const { connection } = JSON.parse(created);
    expect(connection.keyHint).toBe("…7890");
    expect(connection.paidRequestsEnabled).toBe(false); // never enabled automatically
    expect(connection.status).toBe("disconnected"); // not "connected" until tested

    const list = await (await connections.GET(req("GET"))).text();
    expect(list).not.toContain(SECRET);
    const rows = await db().select().from(schema.credentials);
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    const conn = (await db().select().from(schema.providerConnections).where(eq(schema.providerConnections.id, connection.id)))[0];
    expect(conn.credentialReference).not.toContain(SECRET);
  });

  it("does not mark a connection connected when the provider rejects the key", async () => {
    const { connection } = await (await connections.POST(req("POST", { provider: "gemini", apiKey: "AIza-not-a-real-key-000000000", billingTier: "free" }))).json();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status: 400 })) as typeof fetch;
    try {
      const res = await connectionTest.POST(req("POST", {}), { params: Promise.resolve({ connectionId: connection.id }) });
      const body = await res.json();
      expect(body.connection.status).toBe("needs_attention");
      expect(body.connection.lastTestOk).toBe(false);
      expect(body.connection.lastTestMessage).toMatch(/invalid_credentials/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("asks for confirmation before a billed Perplexity connection test", async () => {
    const { connection } = await (await connections.POST(req("POST", { provider: "perplexity", apiKey: "pplx-0000000000000000000000", billingTier: "paid" }))).json();
    const res = await connectionTest.POST(req("POST", {}), { params: Promise.resolve({ connectionId: connection.id }) });
    expect(res.status).toBe(409);
    expect((await res.json()).requiresPaidTestConfirmation).toBe(true);
  });

  it("validates input and rejects malformed JSON", async () => {
    expect((await rooms.POST(req("POST", { title: "" }))).status).toBe(400);
    expect((await rooms.POST(req("POST", "{not json"))).status).toBe(400);
    expect((await connections.POST(req("POST", { provider: "made-up-ai", apiKey: "x", billingTier: "paid" }))).status).toBe(400);
    expect((await settings.PATCH(req("PATCH", { budgetResetTimezone: "Mars/Olympus" }))).status).toBe(400);
    const { room } = await (await rooms.POST(req("POST", { title: "R" }))).json();
    const tooLong = await messages.POST(req("POST", { content: "x".repeat(16_001), idempotencyKey: "abcdefgh1" }), { params: Promise.resolve({ roomId: room.id }) });
    expect(tooLong.status).toBe(400);
    const badRoom = await messages.GET(req("GET"), { params: Promise.resolve({ roomId: "not-a-uuid" }) });
    expect(badRoom.status).toBe(404);
  });

  it("blocks cross-origin state changes", async () => {
    const res = await rooms.POST(req("POST", { title: "x" }, { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
  });
});
