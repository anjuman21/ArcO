"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { mutate } from "swr";
import { Icon, type IconName } from "./icons";
import { Logo } from "./logo";
import { Button, cx, IconButton, useToast } from "./ui";
import { api, useApi, type RoomT } from "@/lib/ui/api";

const NAV: Array<{ href: string; label: string; icon: IconName }> = [
  { href: "/workspace", label: "Workspace", icon: "forum" },
  { href: "/rooms", label: "Rooms", icon: "chat_bubble" },
  { href: "/participants", label: "Participants", icon: "group" },
  { href: "/integrations", label: "Integrations", icon: "hub" },
  { href: "/settings", label: "Settings", icon: "settings" },
];

export async function createRoomAndOpen(router: ReturnType<typeof useRouter>, title = "New room") {
  const { room } = await api<{ room: RoomT }>("POST", "/api/rooms", { title });
  await mutate("/api/rooms");
  router.push(`/workspace/${room.id}`);
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const { data } = useApi<{ rooms: RoomT[] }>("/api/rooms");
  const [creating, setCreating] = useState(false);
  const rooms = data?.rooms ?? [];
  return (
    <div className="flex h-full flex-col gap-8 p-4">
      <div className="flex items-center justify-between px-2 pt-2">
        <Link href="/" aria-label="ArcO home" onClick={onNavigate}>
          <Logo />
        </Link>
      </div>
      <Button
        variant="primary"
        icon="add"
        loading={creating}
        onClick={async () => {
          setCreating(true);
          try {
            await createRoomAndOpen(router);
            onNavigate?.();
          } catch {
            toast("Could not create a room.", "error");
          } finally {
            setCreating(false);
          }
        }}
      >
        New room
      </Button>
      <nav aria-label="Main" className="flex flex-col gap-1">
        {NAV.map((n) => {
          const active = n.href === "/workspace" ? pathname.startsWith("/workspace") : pathname.startsWith(n.href);
          return (
            <Link
              key={n.href}
              href={n.href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cx(
                "flex h-12 items-center gap-4 rounded-input px-4 text-body font-medium transition-colors",
                active ? "bg-neutral-0 text-brand-700" : "text-neutral-600 hover:bg-neutral-200/60 hover:text-neutral-900",
              )}
            >
              <Icon name={n.icon} size={20} />
              {n.label}
            </Link>
          );
        })}
      </nav>
      <section aria-labelledby="recent-rooms" className="flex min-h-0 flex-1 flex-col gap-2">
        <h2 id="recent-rooms" className="px-4 text-meta font-medium tracking-wide text-neutral-500 uppercase">
          Recent rooms
        </h2>
        <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
          {rooms.length === 0 && <li className="px-4 text-support text-neutral-500">No rooms yet.</li>}
          {rooms.slice(0, 12).map((r) => {
            const active = pathname === `/workspace/${r.id}`;
            return (
              <li key={r.id}>
                <Link
                  href={`/workspace/${r.id}`}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cx(
                    "block truncate rounded-input px-4 py-2 text-support transition-colors",
                    active ? "bg-brand-50 font-medium text-brand-800" : "text-neutral-700 hover:bg-neutral-200/60",
                  )}
                >
                  {r.title}
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex h-dvh">
      <aside className="hidden w-72 shrink-0 lg:block">
        <Sidebar />
      </aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button type="button" aria-label="Close navigation" className="absolute inset-0 bg-neutral-900/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-80 max-w-[85vw] bg-neutral-100">
            <Sidebar onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-16 shrink-0 items-center gap-2 px-2 lg:hidden">
          <IconButton icon="menu" label="Open navigation" onClick={() => setOpen(true)} />
          <Logo />
        </div>
        <main className="min-h-0 flex-1 lg:py-2 lg:pr-2">{children}</main>
      </div>
    </div>
  );
}
