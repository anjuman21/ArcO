import { ArcoError } from "@/lib/errors";
import type { AdapterEvent, ModelOption, ParticipantRequest, ProviderAdapter } from "./types";

export const SIMULATED_MODEL_ID = "simulated";

/**
 * Demo-mode simulator. Output is always labelled as simulated, contains no invented
 * facts or sources, and never claims tools or research were used.
 * Type “#fail <name>” in a message to simulate a failure for that participant.
 */
export class DemoAdapter implements ProviderAdapter {
  readonly provider: string;
  readonly simulated = true;
  constructor(
    private who: { displayName: string; roleName: string; provider: string },
    private opts: { delayMs?: number } = {},
  ) {
    this.provider = who.provider;
  }

  async listModels(): Promise<ModelOption[]> {
    return [{ id: SIMULATED_MODEL_ID, label: "Simulated (demo)", provider: this.provider, capabilities: { text: true, streaming: true } }];
  }

  async testConnection() {
    return { ok: true, message: "Demo mode: simulated responses, no provider is contacted." };
  }

  private replyFor(req: ParticipantRequest): string {
    const topic = req.currentUserMessage.replace(/#fail\s+\S+/gi, "").trim().slice(0, 140) || "your request";
    const intro = `Simulated reply — no provider was called. This shows how ${this.who.displayName} (${this.who.roleName}) would take part.`;
    const byRole: Record<string, string> = {
      Headmaster: `I would wait for each participant's independent answer on “${topic}”, then compare them: where they agree, where they conflict, and what evidence is missing. Turn on auto-synthesis to get that summary as a separate message.`,
      "Research & Fact Checker": `I would research “${topic}” with current primary sources and attach real citations. None are shown here because no search ran.`,
      "Google Data Intelligence": `I would look at Google-connected data for “${topic}” — but only through Google tools you have connected and approved in Integrations. Nothing was accessed.`,
      "Image Generation Specialist": `I would turn “${topic}” into an art direction and a ready-to-use image prompt. Images are only generated when you turn on Generate image with a live OpenAI connection.`,
      "Social Media Specialist": `I would suggest channel-specific angles for “${topic}” and ask which platform and audience you're targeting. My provider isn't chosen yet, so this stays simulated.`,
    };
    const body =
      byRole[this.who.roleName] ??
      `I would respond to “${topic}” from the perspective of my role: ${this.who.roleName}.`;
    return `${intro}\n\n${body}`;
  }

  async *generate(req: ParticipantRequest): AsyncIterable<AdapterEvent> {
    const failMatch = req.currentUserMessage.match(/#fail\s+(\S+)/i);
    const text = req.systemInstructions.startsWith("SYNTHESIS")
      ? `Simulated synthesis — no provider was called.\n\n${req.currentUserMessage.split("\n").filter((l) => l.startsWith("• ")).join("\n") || "No completed replies to compare."}\n\nA live Headmaster would compare agreements, disagreements and evidence gaps here.`
      : this.replyFor(req);
    const words = text.split(/(\s+)/);
    const delay = this.opts.delayMs ?? 18;
    for (let i = 0; i < words.length; i++) {
      if (req.signal?.aborted) throw new ArcoError("cancelled");
      if (failMatch && this.who.displayName.toLowerCase().startsWith(failMatch[1].toLowerCase()) && i === 6) {
        throw new ArcoError("network_error", "Simulated failure (you typed #fail).");
      }
      yield { type: "text_delta", text: words[i] };
      if (delay) await sleep(delay, req.signal);
    }
    yield { type: "completed", result: { content: text, provider: this.provider, modelId: SIMULATED_MODEL_ID } };
  }
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new ArcoError("cancelled"));
      },
      { once: true },
    );
  });
}
