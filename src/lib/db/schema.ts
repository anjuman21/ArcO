import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ── Users ────────────────────────────────────────────────────
export const users = pgTable("users", {
  id: id(),
  authSubject: text("auth_subject").notNull().unique(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ── Credential vault (AES-256-GCM ciphertext only) ──────────
export const credentials = pgTable("credentials", {
  id: id(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  purpose: text("purpose").notNull(), // e.g. "provider:gemini", "mcp:<serverId>"
  ciphertext: text("ciphertext").notNull(),
  iv: text("iv").notNull(),
  authTag: text("auth_tag").notNull(),
  keyVersion: integer("key_version").notNull().default(1),
  // Last 4 characters only, for recognising which key is stored.
  hint: text("hint"),
  createdAt: createdAt(),
});

// ── Owner-level settings, incl. cost controls (spec §2.6) ───
export const appSettings = pgTable("app_settings", {
  ownerId: uuid("owner_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  globalMonthlyBudgetUsd: numeric("global_monthly_budget_usd", { precision: 12, scale: 4 })
    .notNull()
    .default("5"),
  maxPaidRequestsPerRound: integer("max_paid_requests_per_round").notNull().default(1),
  confirmBeforePaidRound: boolean("confirm_before_paid_round").notNull().default(true),
  allowFreeTierRequests: boolean("allow_free_tier_requests").notNull().default(true),
  allowPaidRequests: boolean("allow_paid_requests").notNull().default(false),
  paidRequestsKillSwitch: boolean("paid_requests_kill_switch").notNull().default(false),
  maxInputTokensPerParticipant: integer("max_input_tokens_per_participant").notNull().default(8000),
  maxOutputTokensPerParticipant: integer("max_output_tokens_per_participant").notNull().default(1500),
  maxParallelPaidRequests: integer("max_parallel_paid_requests").notNull().default(2),
  budgetResetTimezone: text("budget_reset_timezone").notNull().default("UTC"),
  // Fallback reservation when a request's cost cannot be estimated.
  unknownCostReservationUsd: numeric("unknown_cost_reservation_usd", { precision: 12, scale: 4 })
    .notNull()
    .default("0.05"),
  updatedAt: updatedAt(),
});

// ── Provider connections (model inference) ─────────────────
export const providerConnections = pgTable(
  "provider_connections",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(), // anthropic | openai | gemini | perplexity
    label: text("label").notNull(),
    authType: text("auth_type").notNull(), // api_key | env_key | oauth | mcp_tool_only | mock
    credentialReference: text("credential_reference"), // credentials.id or "env:NAME" — never a raw secret
    status: text("status").notNull().default("disconnected"), // connected | disconnected | needs_attention | unsupported | mock
    // What the owner says this key's billing is. "free" means the owner confirmed a free tier.
    billingTier: text("billing_tier").notNull().default("paid"), // free | paid
    // Explicit opt-in per connection, on top of the global allowPaidRequests.
    paidRequestsEnabled: boolean("paid_requests_enabled").notNull().default(false),
    monthlyBudgetUsd: numeric("monthly_budget_usd", { precision: 12, scale: 4 }).notNull().default("2"),
    // Owner-entered prices (USD). Null means unknown — costs show as "unknown".
    pricing: jsonb("pricing").$type<{
      inputPerMTokUsd?: number | null;
      outputPerMTokUsd?: number | null;
      imagePerRequestUsd?: number | null;
      verifiedAt?: string | null;
    }>(),
    metadata: jsonb("metadata")
      .$type<{
        models?: Array<{ id: string; label: string; capabilities: Record<string, boolean> }>;
        modelsFetchedAt?: string;
        lastTestOk?: boolean;
        lastTestMessage?: string;
        lastTestedAt?: string;
      }>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("provider_connections_owner_idx").on(t.ownerId)],
);

// ── Roles (independent of provider and model) ──────────────
export const roles = pgTable("roles", {
  id: id(),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }), // null = built-in preset
  presetKey: text("preset_key").unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  systemInstructions: text("system_instructions").notNull(),
  isPreset: boolean("is_preset").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ── Rooms ───────────────────────────────────────────────────
export const rooms = pgTable(
  "rooms",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    autoSynthesis: boolean("auto_synthesis").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("rooms_owner_idx").on(t.ownerId)],
);

// ── Participants ────────────────────────────────────────────
export const participants = pgTable(
  "participants",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    providerConnectionId: uuid("provider_connection_id").references(() => providerConnections.id, {
      onDelete: "set null",
    }),
    displayName: text("display_name").notNull(),
    provider: text("provider").notNull(), // anthropic | openai | gemini | perplexity | unresolved
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    modelId: text("model_id"),
    enabled: boolean("enabled").notNull().default(true),
    // "demo" runs the clearly labelled simulator; "live" calls the provider connection.
    mode: text("mode").notNull().default("demo"),
    isHeadmaster: boolean("is_headmaster").notNull().default(false),
    roleInstructions: text("role_instructions").notNull(),
    // MCP tool ids this participant may call (least privilege; empty by default).
    toolPermissions: jsonb("tool_permissions").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    contextSharing: text("context_sharing").notNull().default("recent"), // recent | current_only
    options: jsonb("options")
      .$type<{ googleSearchGrounding?: boolean; imageModelId?: string | null }>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("participants_room_idx").on(t.roomId)],
);

// ── Discussion rounds ───────────────────────────────────────
export const discussionRounds = pgTable(
  "discussion_rounds",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    userMessageId: uuid("user_message_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").notNull().default("queued"), // queued | running | completed | partial | failed | cancelled
    requestImage: boolean("request_image").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /** Written every few seconds by the instance running this round's work; lets any instance detect dead work. */
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    /** Set by Stop. Work started before this time aborts, wherever it runs. */
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("rounds_room_idem_idx").on(t.roomId, t.idempotencyKey)],
);

// ── Room event outbox ───────────────────────────────────────
/** Live room events, read by every open SSE stream so updates reach clients on any server instance. Short-lived. */
export const roomEvents = pgTable(
  "room_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    roomId: uuid("room_id").notNull(),
    payload: jsonb("payload").$type<unknown>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("room_events_room_idx").on(t.roomId, t.id), index("room_events_created_idx").on(t.createdAt)],
);

// ── Messages ────────────────────────────────────────────────
export type Citation = { title: string; url: string };
export type GeneratedAsset = { type: "image" | "file"; url: string; mimeType?: string; name?: string };
export type UsageMetadata = {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number | null; // null = unknown
  costBasis?: "provider_tokens_x_owner_price" | "free_tier" | "unknown" | "simulated";
  reservedUsd?: number;
  latencyMs?: number;
};
export type ToolCallSummary = {
  toolCallId: string;
  serverName: string;
  toolName: string;
  status: "completed" | "failed" | "denied" | "pending_approval";
};

export const messages = pgTable(
  "messages",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    roundId: uuid("round_id").references(() => discussionRounds.id, { onDelete: "cascade" }),
    senderType: text("sender_type").notNull(), // user | participant | system
    kind: text("kind").notNull().default("message"), // message | synthesis | system
    participantId: uuid("participant_id").references(() => participants.id, { onDelete: "set null" }),
    // Snapshots so history stays accurate after renames, role or model changes.
    participantName: text("participant_name"),
    roleName: text("role_name"),
    content: text("content").notNull().default(""),
    status: text("status").notNull().default("completed"), // queued | streaming | completed | failed | cancelled
    provider: text("provider"),
    modelId: text("model_id"),
    isSimulated: boolean("is_simulated").notNull().default(false),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    citations: jsonb("citations").$type<Citation[]>(),
    generatedAssets: jsonb("generated_assets").$type<GeneratedAsset[]>(),
    usageMetadata: jsonb("usage_metadata").$type<UsageMetadata>(),
    toolCalls: jsonb("tool_calls").$type<ToolCallSummary[]>(),
    retryCount: integer("retry_count").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("messages_room_created_idx").on(t.roomId, t.createdAt),
    index("messages_round_idx").on(t.roundId),
  ],
);

// ── Generated assets (images), served with an ownership check ─
export const assets = pgTable("assets", {
  id: id(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").references(() => rooms.id, { onDelete: "cascade" }),
  mimeType: text("mime_type").notNull(),
  data: bytea("data").notNull(),
  createdAt: createdAt(),
});

// ── MCP servers and tools ───────────────────────────────────
export const mcpServers = pgTable("mcp_servers", {
  id: id(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  displayName: text("display_name").notNull(),
  serverUrl: text("server_url").notNull(),
  transport: text("transport").notNull().default("streamable_http"), // streamable_http | sse
  authType: text("auth_type").notNull().default("none"), // none | bearer | header
  authHeaderName: text("auth_header_name"),
  credentialReference: text("credential_reference"),
  status: text("status").notNull().default("disconnected"), // connected | disconnected | error
  capabilities: jsonb("capabilities").$type<Record<string, unknown>>(),
  serverInfo: jsonb("server_info").$type<{ name?: string; version?: string }>(),
  lastError: text("last_error"),
  createdAt: createdAt(),
  lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
});

export const mcpTools = pgTable(
  "mcp_tools",
  {
    id: id(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    inputSchema: jsonb("input_schema").$type<Record<string, unknown>>().notNull(),
    annotations: jsonb("annotations").$type<Record<string, unknown>>(),
    enabled: boolean("enabled").notNull().default(false),
    riskLevel: text("risk_level").notNull().default("unknown"), // read | write | unknown
    requiresApproval: boolean("requires_approval").notNull().default(true),
    discoveredAt: timestamp("discovered_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("mcp_tools_server_name_idx").on(t.serverId, t.name)],
);

export const toolCalls = pgTable(
  "tool_calls",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    roundId: uuid("round_id").references(() => discussionRounds.id, { onDelete: "cascade" }),
    participantId: uuid("participant_id").references(() => participants.id, { onDelete: "set null" }),
    messageId: uuid("message_id").references(() => messages.id, { onDelete: "cascade" }),
    mcpToolId: uuid("mcp_tool_id").references(() => mcpTools.id, { onDelete: "set null" }),
    serverName: text("server_name").notNull(),
    toolName: text("tool_name").notNull(),
    status: text("status").notNull(), // pending_approval | running | completed | failed | denied
    sanitizedArguments: jsonb("sanitized_arguments").$type<unknown>(),
    sanitizedResult: jsonb("sanitized_result").$type<unknown>(),
    error: text("error"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("tool_calls_round_idx").on(t.roundId)],
);

// ── Usage ledger: budget reservations and reconciliation ────
export const usageLedger = pgTable(
  "usage_ledger",
  {
    id: id(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id").references(() => providerConnections.id, { onDelete: "set null" }),
    roundId: uuid("round_id").references(() => discussionRounds.id, { onDelete: "set null" }),
    messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
    category: text("category").notNull().default("text"), // text | image
    periodKey: text("period_key").notNull(), // YYYY-MM in the owner's budget timezone
    reservedUsd: numeric("reserved_usd", { precision: 12, scale: 6 }).notNull(),
    actualUsd: numeric("actual_usd", { precision: 12, scale: 6 }),
    // reserved → committed (final cost known or conservatively kept) | released (not spent)
    status: text("status").notNull().default("reserved"),
    costKnown: boolean("cost_known").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("usage_ledger_owner_period_idx").on(t.ownerId, t.periodKey)],
);

export type Room = typeof rooms.$inferSelect;
export type Participant = typeof participants.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Role = typeof roles.$inferSelect;
export type ProviderConnection = typeof providerConnections.$inferSelect;
export type McpServer = typeof mcpServers.$inferSelect;
export type McpTool = typeof mcpTools.$inferSelect;
export type ToolCall = typeof toolCalls.$inferSelect;
export type AppSettings = typeof appSettings.$inferSelect;
export type DiscussionRound = typeof discussionRounds.$inferSelect;
