import { after, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { parseInvocation } from "@/lib/ai/commands";
import { runParticipant } from "@/lib/ai/participant";

export const maxDuration = 300;

/**
 * POST /api/rooms/:roomId/ai  { messageId }
 * Called by a client right after it posts a message that mentions @kreuu or
 * starts with a command. Returns immediately; the answer arrives through
 * Realtime as KREUU's message streams in.
 */
export async function POST(request: Request, ctx: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await ctx.params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { messageId?: unknown } | null;
  if (!body || typeof body.messageId !== "string") {
    return NextResponse.json({ error: "messageId is required" }, { status: 400 });
  }

  // Read through the user's own client: RLS guarantees they are a member.
  const { data: message } = await supabase
    .from("chat_messages")
    .select("id, room_id, author_id, content")
    .eq("id", body.messageId)
    .eq("room_id", roomId)
    .maybeSingle();
  if (!message || message.author_id !== user.id) {
    return NextResponse.json({ error: "Message not found" }, { status: 404 });
  }

  const invocation = parseInvocation(message.content);
  if (!invocation) return NextResponse.json({ error: "Message does not invoke KREUU" }, { status: 400 });

  const db = createAdminClient();

  // One AI turn at a time per room keeps the conversation coherent and costs bounded.
  const since = new Date(Date.now() - 2 * 60_000).toISOString();
  const { count } = await db
    .from("chat_messages")
    .select("id", { count: "exact", head: true })
    .eq("room_id", roomId)
    .eq("kind", "ai")
    .eq("status", "streaming")
    .gte("created_at", since);
  if (count) return NextResponse.json({ error: "KREUU is already responding in this room" }, { status: 409 });

  const { data: profile } = await supabase.from("profiles").select("display_name").eq("id", user.id).single();

  after(() =>
    runParticipant({
      db,
      roomId,
      mode: invocation.mode,
      prompt: invocation.prompt,
      invokedBy: profile?.display_name ?? "A participant",
      triggerMessageId: message.id,
    }).catch((err) => console.error("[kreuu] participant crashed", err)),
  );

  return NextResponse.json({ ok: true, mode: invocation.mode }, { status: 202 });
}
