import type { ActionItem, ChatMessage, Decision, Member, Room, RoomState } from "../shared/types.ts";

// D1 stores booleans as 0/1; convert on the way out.
type Raw<T> = { [K in keyof T]: T[K] extends boolean ? number : T[K] };
export const toDecision = (r: Raw<Decision>): Decision => ({ ...r, created_by_ai: !!r.created_by_ai });
export const toActionItem = (r: Raw<ActionItem>): ActionItem => ({ ...r, done: !!r.done, created_by_ai: !!r.created_by_ai });

export const HISTORY_LIMIT = 200;

export async function isMember(db: D1Database, roomId: string, userId: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, userId).first();
  return !!row;
}

export async function loadRoomState(db: D1Database, roomId: string, limit = HISTORY_LIMIT): Promise<RoomState | null> {
  const [room, members, messages, decisions, actions] = await db.batch([
    db.prepare("SELECT * FROM rooms WHERE id = ?").bind(roomId),
    db.prepare(
      `SELECT u.id, u.display_name, m.role FROM room_members m JOIN users u ON u.id = m.user_id
       WHERE m.room_id = ? ORDER BY m.joined_at`,
    ).bind(roomId),
    db.prepare("SELECT * FROM chat_messages WHERE room_id = ? ORDER BY created_at DESC LIMIT ?").bind(roomId, limit),
    db.prepare("SELECT * FROM decisions WHERE room_id = ? ORDER BY created_at").bind(roomId),
    db.prepare("SELECT * FROM action_items WHERE room_id = ? ORDER BY created_at").bind(roomId),
  ]);
  const r = room.results[0] as Room | undefined;
  if (!r) return null;
  return {
    room: r,
    members: members.results as unknown as Member[],
    messages: (messages.results as unknown as ChatMessage[]).reverse(),
    decisions: (decisions.results as unknown as Raw<Decision>[]).map(toDecision),
    actionItems: (actions.results as unknown as Raw<ActionItem>[]).map(toActionItem),
  };
}

export async function insertMessage(db: D1Database, m: ChatMessage): Promise<void> {
  await db
    .prepare(
      `INSERT INTO chat_messages (id, room_id, author_id, kind, content, status, ai_mode, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(m.id, m.room_id, m.author_id, m.kind, m.content, m.status, m.ai_mode, m.created_at)
    .run();
}

export async function updateMessage(db: D1Database, m: ChatMessage): Promise<void> {
  await db.prepare("UPDATE chat_messages SET content = ?, status = ? WHERE id = ?").bind(m.content, m.status, m.id).run();
}

export async function getDecision(db: D1Database, id: string, roomId: string): Promise<Decision | null> {
  const r = await db.prepare("SELECT * FROM decisions WHERE id = ? AND room_id = ?").bind(id, roomId).first<Raw<Decision>>();
  return r ? toDecision(r) : null;
}

export async function getActionItem(db: D1Database, id: string, roomId: string): Promise<ActionItem | null> {
  const r = await db.prepare("SELECT * FROM action_items WHERE id = ? AND room_id = ?").bind(id, roomId).first<Raw<ActionItem>>();
  return r ? toActionItem(r) : null;
}
