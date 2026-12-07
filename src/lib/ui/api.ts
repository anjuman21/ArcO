"use client";

import useSWR, { type SWRConfiguration } from "swr";
import type { Message, DiscussionRound, ToolCall, Room, Role } from "@/lib/db/schema";
import type { ProviderCapabilities } from "@/lib/providers/registry";
import type { ParticipantDto } from "@/lib/server/services/participants";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined" && !location.pathname.startsWith("/login")) {
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload on expired session
      location.assign(`/login?next=${encodeURIComponent(location.pathname)}`); // full reload: session expired
    }
    throw new ApiError(res.status, String(json.error ?? `Request failed (${res.status})`), json);
  }
  return json as T;
}

const fetcher = (url: string) => api("GET", url);
export function useApi<T>(url: string | null, config?: SWRConfiguration) {
  return useSWR<T>(url, fetcher as (u: string) => Promise<T>, { revalidateOnFocus: false, ...config });
}

// Wire types (JSON-serialised dates become strings; components treat them as strings).
export type Json<T> = { [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K] };
export type RoomT = Json<Room>;
export type MessageT = Json<Message>;
export type RoundT = Json<DiscussionRound>;
export type ToolCallT = Json<ToolCall>;
export type RoleT = Json<Role>;
export type ParticipantT = ParticipantDto;
export type ProviderT = ProviderCapabilities;

export type ConnectionT = {
  id: string;
  provider: string;
  label: string;
  authType: string;
  keyHint: string | null;
  status: string;
  billingTier: "free" | "paid";
  paidRequestsEnabled: boolean;
  monthlyBudgetUsd: number;
  pricing: { inputPerMTokUsd?: number | null; outputPerMTokUsd?: number | null; imagePerRequestUsd?: number | null; verifiedAt?: string | null } | null;
  models: Array<{ id: string; label: string; capabilities: Record<string, boolean> }>;
  modelsFetchedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  lastTestedAt: string | null;
};

export type McpToolT = {
  id: string;
  serverId: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  riskLevel: "read" | "write" | "unknown";
  requiresApproval: boolean;
};
export type McpServerT = {
  id: string;
  displayName: string;
  serverUrl: string;
  transport: string;
  authType: string;
  authHeaderName: string | null;
  hasCredential: boolean;
  status: string;
  serverInfo: { name?: string; version?: string } | null;
  lastError: string | null;
  createdAt: string;
  lastTestedAt: string | null;
  tools: McpToolT[];
};

export type SettingsT = {
  globalMonthlyBudgetUsd: number;
  maxPaidRequestsPerRound: number;
  confirmBeforePaidRound: boolean;
  allowFreeTierRequests: boolean;
  allowPaidRequests: boolean;
  paidRequestsKillSwitch: boolean;
  maxInputTokensPerParticipant: number;
  maxOutputTokensPerParticipant: number;
  maxParallelPaidRequests: number;
  budgetResetTimezone: string;
  unknownCostReservationUsd: number;
  server: { demoMode: boolean; maxParallelParticipants: number; participantTimeoutMs: number; maxOutputTokens: number; allowPrivateMcp: boolean };
};

export type PaidEstimate = {
  paidParticipants: Array<{ participantId: string; displayName: string; provider: string; modelId: string | null; category: string; estimateUsd: number | null }>;
  estimatedTotalUsd: number | null;
  unknownEstimates: number;
  reservationPerUnknownUsd: number;
};

export const newIdempotencyKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
