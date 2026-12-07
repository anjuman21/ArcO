/** Cost estimation. Prices are owner-entered per connection; unknown prices stay unknown. */

export type Pricing = {
  inputPerMTokUsd?: number | null;
  outputPerMTokUsd?: number | null;
  imagePerRequestUsd?: number | null;
} | null | undefined;

/** Rough token estimate for budgeting only (≈4 chars per token). */
export const estimateTokens = (chars: number) => Math.ceil(chars / 4);

export function estimateTextCostUsd(pricing: Pricing, inputTokens: number, outputTokens: number): number | null {
  if (pricing?.inputPerMTokUsd == null || pricing?.outputPerMTokUsd == null) return null;
  return (inputTokens * pricing.inputPerMTokUsd + outputTokens * pricing.outputPerMTokUsd) / 1_000_000;
}

export function estimateImageCostUsd(pricing: Pricing): number | null {
  return pricing?.imagePerRequestUsd ?? null;
}

export function formatUsd(v: number | null | undefined): string {
  if (v == null) return "unknown";
  if (v === 0) return "$0.00";
  if (v < 0.01) return `<$0.01 ($${v.toFixed(4)})`;
  return `$${v.toFixed(2)}`;
}

/** Budget period key (YYYY-MM) in the owner's chosen time zone. */
export function periodKey(date: Date, timeZone = "UTC"): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    return `${y}-${m}`;
  } catch {
    return date.toISOString().slice(0, 7);
  }
}
