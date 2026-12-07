import { RoomView } from "@/components/room-view";

export default async function RoomPage({ params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  return <RoomView key={roomId} roomId={roomId} />;
}
