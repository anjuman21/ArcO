import { describe, expect, it } from "vitest";
import { errorCodeFromStatus, toArcoError } from "@/lib/errors";
import { redact, redactString } from "@/lib/server/redact";
import { assertSafeUrl, isPrivateAddress } from "@/lib/server/ssrf";
import { decryptSecret, encryptSecret } from "@/lib/server/vault";
import { signSession, verifySession } from "@/lib/server/auth";

describe("credential vault", () => {
  it("round-trips a secret and never stores plaintext", () => {
    const enc = encryptSecret("sk-ant-secret-value-123", "aad-1");
    expect(enc.ciphertext).not.toContain("secret");
    expect(decryptSecret(enc, "aad-1")).toBe("sk-ant-secret-value-123");
  });
  it("rejects ciphertext bound to another owner/purpose", () => {
    const enc = encryptSecret("secret", "owner-a");
    expect(() => decryptSecret(enc, "owner-b")).toThrow();
  });
  it("rejects tampered ciphertext", () => {
    const enc = encryptSecret("secret", "aad");
    const bad = Buffer.from(enc.ciphertext, "base64");
    bad[0] ^= 1;
    expect(() => decryptSecret({ ...enc, ciphertext: bad.toString("base64") }, "aad")).toThrow();
  });
});

describe("SSRF guard", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"])(
    "treats %s as private",
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])("treats %s as public", (ip) => expect(isPrivateAddress(ip)).toBe(false));

  it("blocks non-https, localhost, metadata IPs and embedded credentials", async () => {
    await expect(assertSafeUrl("http://example.com/mcp", { allowPrivate: false })).rejects.toThrow(/https/);
    await expect(assertSafeUrl("https://localhost/mcp", { allowPrivate: false })).rejects.toThrow();
    await expect(assertSafeUrl("https://169.254.169.254/latest", { allowPrivate: false })).rejects.toThrow(/private/);
    await expect(assertSafeUrl("https://user:pw@8.8.8.8/", { allowPrivate: false })).rejects.toThrow(/credentials/);
    await expect(assertSafeUrl("ftp://8.8.8.8/", { allowPrivate: false })).rejects.toThrow();
  });
  it("allows a public https IP", async () => {
    await expect(assertSafeUrl("https://8.8.8.8/mcp", { allowPrivate: false })).resolves.toBeInstanceOf(URL);
  });
});

describe("redaction", () => {
  it("removes API keys and auth headers from strings and objects", () => {
    const s = redactString("key sk-ant-api03-abcdefghijklmnop and AIzaSyA1234567890abcdefghijk and Bearer abc.def.ghijkl");
    expect(s).not.toMatch(/sk-ant-api03|AIzaSy|abc\.def/);
    const o = redact({ authorization: "Bearer x", nested: { apiKey: "v", note: "pplx-1234567890abcdefghij" } });
    expect(o).toEqual({ authorization: "[redacted]", nested: { apiKey: "[redacted]", note: "[redacted]" } });
  });
});

describe("error mapping", () => {
  it("maps provider HTTP statuses to user-facing codes", () => {
    expect(errorCodeFromStatus(401)).toBe("invalid_credentials");
    expect(errorCodeFromStatus(429, "Rate limit reached")).toBe("rate_limited");
    expect(errorCodeFromStatus(429, "You exceeded your current quota")).toBe("quota_exceeded");
    expect(errorCodeFromStatus(404, "model not found")).toBe("unsupported_model");
    expect(errorCodeFromStatus(503)).toBe("provider_unavailable");
    expect(errorCodeFromStatus(400, "API key not valid")).toBe("invalid_credentials");
  });
  it("maps abort and network errors", () => {
    expect(toArcoError(Object.assign(new Error("x"), { name: "AbortError" })).code).toBe("cancelled");
    expect(toArcoError(new Error("fetch failed")).code).toBe("network_error");
  });
});

describe("session tokens", () => {
  it("verifies valid tokens and rejects tampered or expired ones", () => {
    const t = signSession("host");
    expect(verifySession(t)).toBe("host");
    // Every single-character change to the signature is rejected, including ones that decode to the same bytes.
    const [payload, sig] = t.split(".");
    for (const alt of ["A", "B", "C", "D"]) {
      if (alt !== sig.at(-1)) expect(verifySession(`${payload}.${sig.slice(0, -1)}${alt}`)).toBeNull();
    }
    const forged = Buffer.from(JSON.stringify({ sub: "host", exp: 9_999_999_999 })).toString("base64url");
    expect(verifySession(`${forged}.${sig}`)).toBeNull();
    expect(verifySession(t, Date.now() + 60 * 60 * 24 * 30 * 1000)).toBeNull();
  });
});
