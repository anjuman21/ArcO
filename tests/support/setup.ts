import { afterAll } from "vitest";
import { loadTestEnv } from "./env";

loadTestEnv();

afterAll(async () => {
  const { closeDb } = await import("@/lib/db");
  await closeDb();
});
