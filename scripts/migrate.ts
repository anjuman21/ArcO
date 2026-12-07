import { config } from "dotenv";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

config({ path: ".env.local" });
config();

async function main() {
  // Prefer a direct (unpooled) connection for migrations; names as set by Vercel's Neon / Supabase integrations.
  const url =
    process.env.DATABASE_URL_UNPOOLED ?? process.env.POSTGRES_URL_NON_POOLING ?? process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  if (!url) {
    console.error(
      "No database is configured (DATABASE_URL is not set).\n" +
        "Locally: copy .env.example to .env.local and set DATABASE_URL.\n" +
        "On Vercel: open the project → Storage → Create Database (e.g. Neon), connect it to this project, then redeploy.",
    );
    process.exit(1);
  }
  const client = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
  await client.end();
  console.log("Migrations applied.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
