import { z } from "zod";

const uuid = z.string().uuid();
const money = z.number().min(0).max(10_000);

export const roomCreate = z.object({ title: z.string().trim().min(1).max(120), description: z.string().max(500).nullish() });
export const roomPatch = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(500).nullish(),
  autoSynthesis: z.boolean().optional(),
});

export const messageCreate = z.object({
  content: z.string().min(1).max(16_000),
  idempotencyKey: z.string().min(8).max(100),
  mutedParticipantIds: z.array(uuid).max(50).optional(),
  requestImage: z.boolean().optional(),
  confirmPaid: z.boolean().optional(),
});

export const confirmBody = z.object({ confirmPaid: z.boolean().optional() });

export const participantCreate = z.object({
  displayName: z.string().trim().min(1).max(60),
  roleId: uuid,
  providerConnectionId: uuid.nullish(),
  modelId: z.string().max(200).nullish(),
  mode: z.enum(["demo", "live"]),
});

export const participantPatch = z.object({
  displayName: z.string().trim().min(1).max(60).optional(),
  enabled: z.boolean().optional(),
  roleId: uuid.optional(),
  roleInstructions: z.string().min(1).max(8000).optional(),
  modelId: z.string().max(200).nullable().optional(),
  providerConnectionId: uuid.nullable().optional(),
  mode: z.enum(["demo", "live"]).optional(),
  toolPermissions: z.array(uuid).max(200).optional(),
  contextSharing: z.enum(["recent", "current_only"]).optional(),
  options: z
    .object({ googleSearchGrounding: z.boolean().optional(), imageModelId: z.string().max(200).nullable().optional() })
    .optional(),
});

export const roleCreate = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().max(300).optional(),
  systemInstructions: z.string().min(1).max(8000),
});

const pricing = z
  .object({
    inputPerMTokUsd: money.nullish(),
    outputPerMTokUsd: money.nullish(),
    imagePerRequestUsd: money.nullish(),
    verifiedAt: z.string().max(40).nullish(),
  })
  .nullish();

export const connectionCreate = z.object({
  provider: z.enum(["anthropic", "openai", "gemini", "perplexity"]),
  label: z.string().max(60).optional(),
  apiKey: z.string().max(500).optional(),
  useEnvKey: z.boolean().optional(),
  billingTier: z.enum(["free", "paid"]),
  monthlyBudgetUsd: money.optional(),
  pricing,
});

export const connectionPatch = z.object({
  label: z.string().max(60).optional(),
  apiKey: z.string().max(500).optional(),
  billingTier: z.enum(["free", "paid"]).optional(),
  paidRequestsEnabled: z.boolean().optional(),
  monthlyBudgetUsd: money.optional(),
  pricing,
});

export const connectionTest = z.object({ allowPaidTest: z.boolean().optional() });

export const mcpServerCreate = z.object({
  displayName: z.string().trim().min(1).max(80),
  serverUrl: z.string().url().max(500),
  transport: z.enum(["streamable_http", "sse"]).default("streamable_http"),
  authType: z.enum(["none", "bearer", "header"]).default("none"),
  authHeaderName: z.string().max(64).optional(),
  secret: z.string().max(2000).optional(),
});

export const toolPatch = z.object({ enabled: z.boolean().optional(), requiresApproval: z.boolean().optional() });
export const toolDecision = z.object({ approve: z.boolean() });

export const settingsPatch = z.object({
  globalMonthlyBudgetUsd: money.optional(),
  maxPaidRequestsPerRound: z.number().int().min(0).max(20).optional(),
  confirmBeforePaidRound: z.boolean().optional(),
  allowFreeTierRequests: z.boolean().optional(),
  allowPaidRequests: z.boolean().optional(),
  paidRequestsKillSwitch: z.boolean().optional(),
  maxInputTokensPerParticipant: z.number().int().min(500).max(200_000).optional(),
  maxOutputTokensPerParticipant: z.number().int().min(64).max(32_000).optional(),
  maxParallelPaidRequests: z.number().int().min(1).max(10).optional(),
  budgetResetTimezone: z
    .string()
    .max(64)
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, "Unknown time zone")
    .optional(),
  unknownCostReservationUsd: z.number().min(0.001).max(100).optional(),
});

export const login = z.object({ password: z.string().min(1).max(200) });
