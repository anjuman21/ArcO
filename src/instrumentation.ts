export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) return;
  try {
    const { recoverStaleWork } = await import("@/lib/orchestrator");
    await recoverStaleWork();
  } catch (err) {
    console.error("ArcO startup recovery failed:", err instanceof Error ? err.message : err);
  }
}
