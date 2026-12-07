import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { emitRoom } from "@/lib/orchestrator/events";
import { addParticipant, listParticipants } from "@/lib/server/services/participants";
import { participantCreate } from "@/lib/server/validators";

type P = Params<{ roomId: string }>;

export const GET = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req);
  return Response.json({ participants: await listParticipants(ownerId, (await params).roomId) });
});

export const POST = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req);
  const { roomId } = await params;
  const body = await parseJson(req, participantCreate);
  const p = await addParticipant(ownerId, roomId, body);
  emitRoom(roomId, { type: "participants.changed" });
  return Response.json({ participant: p }, { status: 201 });
});
