import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { RoomView } from "@/components/RoomView";
import type { ActionItem, ChatMessage, Decision, Room } from "@/lib/supabase/types";

export default async function RoomPage({ params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/rooms/${roomId}`);

  const { data: room } = await supabase.from("rooms").select("*").eq("id", roomId).maybeSingle();
  if (!room) notFound();

  const [members, messages, decisions, actions] = await Promise.all([
    supabase.from("room_members").select("user_id, role, profiles!inner(display_name)").eq("room_id", roomId),
    supabase.from("chat_messages").select("*").eq("room_id", roomId).order("created_at", { ascending: false }).limit(200),
    supabase.from("decisions").select("*").eq("room_id", roomId).order("created_at"),
    supabase.from("action_items").select("*").eq("room_id", roomId).order("created_at"),
  ]);

  return (
    <RoomView
      me={user.id}
      room={room as Room}
      members={(members.data ?? []).map((m) => ({
        id: m.user_id as string,
        display_name: (m.profiles as unknown as { display_name: string }).display_name,
        role: m.role as string,
      }))}
      initialMessages={((messages.data ?? []) as ChatMessage[]).reverse()}
      initialDecisions={(decisions.data ?? []) as Decision[]}
      initialActions={(actions.data ?? []) as ActionItem[]}
    />
  );
}
