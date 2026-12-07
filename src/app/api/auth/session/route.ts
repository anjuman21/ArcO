import { passwordAuthEnabled, requireOwner } from "@/lib/server/auth";
import { handle } from "@/lib/server/http";

export const GET = handle(async () => {
  try {
    await requireOwner();
    return Response.json({ signedIn: true, passwordAuth: passwordAuthEnabled() });
  } catch {
    return Response.json({ signedIn: false, passwordAuth: passwordAuthEnabled() });
  }
});
