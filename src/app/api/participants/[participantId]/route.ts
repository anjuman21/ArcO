import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { emitRoom } from "@/lib/orchestrator/events";
import { deleteParticipant, getParticipantForOwner, updateParticipant } from "@/lib/server/services/participants";
import { participantPatch } from "@/lib/server/validators";

type P = Params<{ participantId: string }>;

export const PATCH = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req);
  const body = await parseJson(req, participantPatch);
  const p = await updateParticipant(ownerId, (await params).participantId, body);
  emitRoom(p.roomId, { type: "participants.changed" });
  return Response.json({ participant: p });
});

export const DELETE = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req);
  const { participantId } = await params;
  const p = await getParticipantForOwner(ownerId, participantId);
  await deleteParticipant(ownerId, participantId);
  emitRoom(p.roomId, { type: "participants.changed" });
  return Response.json({ ok: true });
});
