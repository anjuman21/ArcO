import { handle, parseJson } from "@/lib/server/http";
import { owner } from "@/lib/server/guard";
import { createRoom, listRooms } from "@/lib/server/services/rooms";
import { roomCreate } from "@/lib/server/validators";

export const GET = handle(async (req: Request) => {
  const ownerId = await owner(req);
  return Response.json({ rooms: await listRooms(ownerId) });
});

export const POST = handle(async (req: Request) => {
  const ownerId = await owner(req);
  const body = await parseJson(req, roomCreate);
  return Response.json({ room: await createRoom(ownerId, body) }, { status: 201 });
});
