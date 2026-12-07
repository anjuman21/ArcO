import "server-only";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;

const globalForDb = globalThis as unknown as { __arcoSql?: postgres.Sql; __arcoDb?: Db };

function createDb(): Db {
  // POSTGRES_URL is what Vercel's Supabase integration sets; Neon's sets DATABASE_URL.
  const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set. Copy .env.example to .env.local and configure it.");
  }
  const serverless = Boolean(process.env.VERCEL);
  const client = postgres(url, {
    // Serverless instances are many and short-lived: keep few connections and close idle ones.
    max: serverless ? 3 : 10,
    idle_timeout: serverless ? 10 : undefined,
    // Prepared statements break behind transaction-mode poolers (Neon/Supabase pooled URLs, PgBouncer).
    prepare: false,
    onnotice: () => {},
  });
  globalForDb.__arcoSql = client;
  return drizzle(client, { schema });
}

/** Lazily-created, process-wide database handle (survives dev hot reloads). */
export function db(): Db {
  if (!globalForDb.__arcoDb) globalForDb.__arcoDb = createDb();
  return globalForDb.__arcoDb;
}

export async function closeDb() {
  await globalForDb.__arcoSql?.end({ timeout: 5 });
  globalForDb.__arcoSql = undefined;
  globalForDb.__arcoDb = undefined;
}

export { schema };
