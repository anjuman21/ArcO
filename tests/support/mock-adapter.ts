import { ArcoError, type ErrorCode } from "@/lib/errors";
import type { AdapterFactory } from "@/lib/providers/factory";
import type { AdapterEvent, ParticipantRequest, ProviderAdapter } from "@/lib/providers/types";

export type MockBehaviour = {
  delayMs?: number;
  fail?: ErrorCode;
  /** Custom turn logic (e.g. request tool calls). */
  turn?: (req: ParticipantRequest) => AdapterEvent[];
};

export type Call = { participantId: string; modelId: string; req: ParticipantRequest; start: number; end?: number };

/** Mock provider used to test orchestration without paid API calls. */
export function mockFactory(behaviours: Record<string, MockBehaviour>, calls: Call[]): AdapterFactory {
  return async ({ participant }) => {
    const b = behaviours[participant.displayName] ?? {};
    const adapter: ProviderAdapter = {
      provider: participant.provider,
      simulated: false,
      listModels: async () => [],
      testConnection: async () => ({ ok: true, message: "mock" }),
      async *generate(req) {
        const call: Call = { participantId: participant.id, modelId: req.modelId, req, start: Date.now() };
        calls.push(call);
        try {
          if (b.delayMs) {
            await new Promise<void>((resolve, reject) => {
              const t = setTimeout(resolve, b.delayMs);
              req.signal?.addEventListener("abort", () => {
                clearTimeout(t);
                reject(new ArcoError("cancelled"));
              });
            });
          }
          if (b.fail) throw new ArcoError(b.fail, `mock ${b.fail}`);
          if (b.turn) {
            for (const ev of b.turn(req)) yield ev;
            return;
          }
          const text = `reply from ${participant.displayName}`;
          yield { type: "text_delta", text };
          yield {
            type: "completed",
            result: { content: text, provider: participant.provider, modelId: req.modelId, usage: { inputTokens: 100, outputTokens: 50 } },
          };
        } finally {
          call.end = Date.now();
        }
      },
    };
    return adapter;
  };
}
