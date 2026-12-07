export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (!process.env.DATABASE_URL) return;
  try {
    const { recoverInterruptedWork } = await import("@/lib/orchestrator");
    await recoverInterruptedWork();
  } catch (err) {
    console.error("ArcO startup recovery failed:", err instanceof Error ? err.message : err);
  }
}
