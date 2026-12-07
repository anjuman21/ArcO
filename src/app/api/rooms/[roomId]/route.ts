import { handle, parseJson, type Params } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { deleteRoom, getRoomForOwner, updateRoom } from "@/lib/server/services/rooms";
import { roomPatch } from "@/lib/server/validators";

type P = Params<{ roomId: string }>;

export const GET = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req);
  return Response.json({ room: await getRoomForOwner(ownerId, (await params).roomId) });
});

export const PATCH = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req);
  const body = await parseJson(req, roomPatch);
  return Response.json({ room: await updateRoom(ownerId, (await params).roomId, body) });
});

export const DELETE = handle(async (req: Request, { params }: P) => {
  const ownerId = await owner(req);
  await deleteRoom(ownerId, (await params).roomId);
  return Response.json({ ok: true });
});
