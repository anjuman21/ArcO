import { owner } from "@/lib/server/guard";
import { handle } from "@/lib/server/http";
import { PROVIDERS } from "@/lib/providers/registry";
import { availableEnvKeys } from "@/lib/server/services/connections";

/** Capability registry plus which providers have a server environment key available. */
export const GET = handle(async (req: Request) => {
  await owner(req);
  return Response.json({ providers: Object.values(PROVIDERS), envKeysAvailable: availableEnvKeys() });
});
