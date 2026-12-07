import type { Message, Participant } from "@/lib/db/schema";
import type { ContextTurn } from "@/lib/providers/types";

const MAX_RECENT_MESSAGES = 12;
const MAX_CHARS_PER_MESSAGE = 4000;

/**
 * Builds bounded shared context for one participant (spec §11 step 6):
 * recent user-visible room messages only — never hidden reasoning or private tool output.
 * The participant's own replies become assistant turns; other participants' replies are
 * quoted as labelled room transcript. Simulated replies are not sent to live models.
 */
export function buildContext(opts: {
  participant: Pick<Participant, "id" | "contextSharing" | "mode">;
  history: Message[];
  maxInputTokens: number;
}): ContextTurn[] {
  if (opts.participant.contextSharing === "current_only") return [];
  const usable = opts.history.filter(
    (m) =>
      m.status === "completed" &&
      m.content.trim() &&
      (m.senderType === "user" || m.senderType === "participant") &&
      (opts.participant.mode === "demo" || !m.isSimulated),
  );
  const recent = usable.slice(-MAX_RECENT_MESSAGES);
  const turns: ContextTurn[] = recent.map((m) => {
    const text = m.content.length > MAX_CHARS_PER_MESSAGE ? `${m.content.slice(0, MAX_CHARS_PER_MESSAGE)} […]` : m.content;
    if (m.senderType === "user") return { role: "user", content: text };
    if (m.participantId === opts.participant.id && m.kind === "message") return { role: "assistant", content: text };
    const label = m.kind === "synthesis" ? `${m.participantName} — Headmaster synthesis` : `${m.participantName} — ${m.roleName}`;
    return { role: "user", content: `[Room transcript: ${label} said]\n${text}` };
  });
  // Drop oldest turns until within the character budget (≈4 chars/token).
  const budget = Math.max(2000, opts.maxInputTokens * 4 - 4000);
  let total = turns.reduce((a, t) => a + t.content.length, 0);
  while (turns.length && total > budget) total -= turns.shift()!.content.length;
  return turns;
}

export function roomSystemPrompt(opts: {
  roleInstructions: string;
  displayName: string;
  roster: Array<{ displayName: string; roleName: string }>;
}) {
  const others = opts.roster.filter((r) => r.displayName !== opts.displayName);
  return `${opts.roleInstructions}

You are “${opts.displayName}” in an ArcO room. ${
    others.length ? `Other participants: ${others.map((o) => `${o.displayName} (${o.roleName})`).join(", ")}. ` : ""
  }They answer independently and in parallel; you cannot see their replies to the current message.
Current date: ${new Date().toISOString().slice(0, 10)}.`;
}
