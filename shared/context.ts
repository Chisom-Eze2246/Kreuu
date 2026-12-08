import type { ActionItem, ChatMessage, Decision, Room } from "./types.ts";

export interface RoomContext {
  room: Pick<Room, "name" | "purpose" | "summary"> & { ai_instructions?: string };
  members: { id: string; display_name: string }[];
  messages: ChatMessage[]; // oldest first
  decisions: Decision[];
  actionItems: ActionItem[];
}

export const AI_NAME = "KREUU";

/** Renders chat history as a plain transcript the model can read. */
export function renderTranscript(
  messages: ChatMessage[],
  names: Map<string, string>,
): string {
  return messages
    .filter((m) => m.kind !== "system" && m.content.trim() && m.status !== "streaming")
    .map((m) => {
      const who = m.kind === "ai" ? AI_NAME : (m.author_id && names.get(m.author_id)) || "Unknown";
      const time = new Date(m.created_at).toISOString().slice(0, 16).replace("T", " ");
      return `[${time}] ${who}: ${m.content}`;
    })
    .join("\n");
}

/** Everything KREUU knows about the room, as one block of context. */
export function renderRoomContext(ctx: RoomContext): string {
  const names = new Map(ctx.members.map((m) => [m.id, m.display_name]));
  const parts: string[] = [];

  parts.push(`<room name="${escapeAttr(ctx.room.name)}">`);
  if (ctx.room.purpose) parts.push(`Purpose: ${ctx.room.purpose}`);
  parts.push(`Participants: ${ctx.members.map((m) => m.display_name).join(", ") || "(none)"}`);
  parts.push(`</room>`);

  if (ctx.room.ai_instructions?.trim()) {
    parts.push(`<room_instructions>\nThe room owner configured how you should work here:\n${ctx.room.ai_instructions.trim()}\n</room_instructions>`);
  }

  if (ctx.room.summary) {
    parts.push(`<earlier_summary>\n${ctx.room.summary}\n</earlier_summary>`);
  }

  const live = ctx.decisions.filter((d) => d.status === "proposed" || d.status === "agreed");
  if (live.length) {
    parts.push(
      `<decision_log>\n${live
        .map((d) => `- [${d.status}] ${d.title}${d.owner ? ` (owner: ${d.owner})` : ""}${d.rationale ? ` — ${d.rationale}` : ""}`)
        .join("\n")}\n</decision_log>`,
    );
  }

  const open = ctx.actionItems.filter((a) => !a.done);
  if (open.length) {
    parts.push(
      `<open_action_items>\n${open
        .map((a) => `- ${a.description}${a.owner_name ? ` (owner: ${a.owner_name})` : ""}${a.due ? ` (due: ${a.due})` : ""}`)
        .join("\n")}\n</open_action_items>`,
    );
  }

  parts.push(`<transcript>\n${renderTranscript(ctx.messages, names) || "(no messages yet)"}\n</transcript>`);
  return parts.join("\n\n");
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, "&quot;");
}
