import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { loadTestEnv } from "./env";

export default async function setup() {
  loadTestEnv();
  const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  // Fresh schema for every run.
  await client.unsafe("drop schema if exists public cascade; create schema public; drop schema if exists drizzle cascade;");
  await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
  await client.end();
}
