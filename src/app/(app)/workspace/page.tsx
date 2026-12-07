"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, EmptyState, Spinner } from "@/components/ui";
import { api, type RoomT } from "@/lib/ui/api";

/** Opens the most recent room, or creates the first one. */
export default function WorkspaceIndex() {
  const router = useRouter();
  const [error, setError] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const { rooms } = await api<{ rooms: RoomT[] }>("GET", "/api/rooms");
        if (rooms[0]) return router.replace(`/workspace/${rooms[0].id}`);
        const { room } = await api<{ room: RoomT }>("POST", "/api/rooms", { title: "My first room" });
        router.replace(`/workspace/${room.id}`);
      } catch {
        setError(true);
      }
    })();
  }, [router]);
  return (
    <div className="flex h-full items-center justify-center bg-neutral-0 lg:rounded-card">
      {error ? (
        <EmptyState
          icon="cloud_off"
          title="Can't reach the workspace"
          body="Check that the database is running and migrations are applied (see README)."
          action={<Button onClick={() => location.reload()}>Try again</Button>}
        />
      ) : (
        <Spinner size={32} label="Opening your room" />
      )}
    </div>
  );
}
