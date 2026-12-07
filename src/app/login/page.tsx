"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Logo } from "@/components/logo";
import { Button, Field, Input } from "@/components/ui";
import { api, ApiError } from "@/lib/ui/api";

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next") ?? "/workspace";
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex w-full max-w-md flex-col gap-8 rounded-card bg-neutral-0 p-8"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await api("POST", "/api/auth/login", { password });
          router.replace(next.startsWith("/") ? next : "/workspace");
        } catch (err) {
          setError(err instanceof ApiError ? err.message : "Sign-in failed.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="flex flex-col gap-4">
        <Logo />
        <div className="flex flex-col gap-1">
          <h1 className="text-title font-semibold">Sign in</h1>
          <p className="text-support text-neutral-500">ArcO is a single-host workspace. Use the host password set on the server.</p>
        </div>
      </div>
      <Field label="Host password" error={error}>
        {(id) => <Input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />}
      </Field>
      <Button type="submit" variant="primary" loading={busy}>
        Sign in
      </Button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <Suspense>
        <LoginForm />
      </Suspense>
    </main>
  );
}
