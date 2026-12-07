"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { mutate } from "swr";
import { createRoomAndOpen } from "@/components/app-shell";
import { Icon } from "@/components/icons";
import { PageFrame } from "@/components/page-frame";
import { Button, ConfirmDialog, Dialog, EmptyState, Field, IconButton, Input, PageHeader, Skeleton, useToast } from "@/components/ui";
import { api, ApiError, useApi, type RoomT } from "@/lib/ui/api";

export default function RoomsPage() {
  const router = useRouter();
  const toast = useToast();
  const { data, isLoading } = useApi<{ rooms: RoomT[] }>("/api/rooms");
  const [renaming, setRenaming] = useState<RoomT | null>(null);
  const [title, setTitle] = useState("");
  const [deleting, setDeleting] = useState<RoomT | null>(null);
  const rooms = data?.rooms ?? [];
  return (
    <PageFrame>
      <PageHeader
        title="Rooms"
        description="Each room keeps its own conversation and participant roster."
        action={
          <Button variant="primary" icon="add" onClick={() => createRoomAndOpen(router).catch(() => toast("Could not create a room.", "error"))}>
            New room
          </Button>
        }
      />
      {isLoading ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : rooms.length === 0 ? (
        <EmptyState icon="chat_bubble" title="No rooms yet" body="Create a room to start a shared conversation." />
      ) : (
        <ul className="flex flex-col gap-2 rounded-card bg-neutral-100 p-2">
          {rooms.map((r) => (
            <li key={r.id} className="flex items-center gap-4 rounded-tile bg-neutral-0 p-4">
              <span className="flex size-10 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                <Icon name="forum" size={20} />
              </span>
              <Link href={`/workspace/${r.id}`} className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="truncate text-body font-semibold hover:text-brand-700">{r.title}</span>
                <span className="text-meta text-neutral-500">Updated {new Date(r.updatedAt).toLocaleString()}</span>
              </Link>
              <IconButton icon="edit" label={`Rename ${r.title}`} onClick={() => { setRenaming(r); setTitle(r.title); }} />
              <IconButton icon="delete" label={`Delete ${r.title}`} onClick={() => setDeleting(r)} />
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={Boolean(renaming)}
        onClose={() => setRenaming(null)}
        title="Rename room"
        footer={
          <>
            <Button onClick={() => setRenaming(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!title.trim()}
              onClick={async () => {
                try {
                  await api("PATCH", `/api/rooms/${renaming!.id}`, { title });
                  await mutate("/api/rooms");
                  setRenaming(null);
                } catch (err) {
                  toast(err instanceof ApiError ? err.message : "Could not rename.", "error");
                }
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <Field label="Room name">{(id) => <Input id={id} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} autoFocus />}</Field>
      </Dialog>
      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title={`Delete “${deleting?.title}”?`}
        body="This permanently deletes the room, its messages, rounds and generated images. Provider connections are kept."
        confirmLabel="Delete room"
        danger
        onConfirm={async () => {
          await api("DELETE", `/api/rooms/${deleting!.id}`);
          await mutate("/api/rooms");
        }}
      />
    </PageFrame>
  );
}
