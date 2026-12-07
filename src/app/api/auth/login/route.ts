import { cookies } from "next/headers";
import { checkPassword, ensureUser, OWNER_SUBJECT, passwordAuthEnabled, SESSION_COOKIE, sessionCookieOptions, signSession } from "@/lib/server/auth";
import { rateLimit } from "@/lib/server/guard";
import { ArcoHttpError, handle, parseJson } from "@/lib/server/http";
import { login } from "@/lib/server/validators";

export const POST = handle(async (req: Request) => {
  rateLimit(req.headers.get("x-forwarded-for") ?? "local", "auth");
  if (!passwordAuthEnabled()) return Response.json({ ok: true, mode: "local" });
  const { password } = await parseJson(req, login);
  if (!process.env.ARCO_OWNER_PASSWORD) throw new ArcoHttpError(500, "ARCO_OWNER_PASSWORD is not configured on the server.");
  if (!checkPassword(password)) throw new ArcoHttpError(401, "Incorrect password.");
  await ensureUser(OWNER_SUBJECT);
  (await cookies()).set(SESSION_COOKIE, signSession(OWNER_SUBJECT), sessionCookieOptions);
  return Response.json({ ok: true });
});
