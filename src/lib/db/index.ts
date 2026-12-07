import "server-only";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;

const globalForDb = globalThis as unknown as { __arcoSql?: postgres.Sql; __arcoDb?: Db };

function createDb(): Db {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set. Copy .env.example to .env.local and configure it.");
  }
  const client = postgres(url, { max: 10, onnotice: () => {} });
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
