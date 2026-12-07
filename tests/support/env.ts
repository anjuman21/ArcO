import { config } from "dotenv";

/** Loads .env.local, then points the app at the dedicated test database. */
export function loadTestEnv() {
  config({ path: ".env.local", quiet: true });
  const base = process.env.TEST_DATABASE_URL ?? (process.env.DATABASE_URL ?? "postgres://arco:arco@localhost:5432/arco").replace(/\/[^/]+$/, "/arco_test");
  process.env.DATABASE_URL = base;
  process.env.CREDENTIAL_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  process.env.AUTH_SECRET ??= "test-secret-test-secret-test-secret";
  process.env.DEMO_MODE = "true";
}
