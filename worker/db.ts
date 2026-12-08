import type { ActionItem, AiUsage, ChatMessage, Decision, Member, Room, RoomState } from "../shared/types.ts";

// D1 stores booleans as 0/1; convert on the way out.
type Raw<T> = { [K in keyof T]: T[K] extends boolean ? number : T[K] };
export const toDecision = (r: Raw<Decision>): Decision => ({ ...r, created_by_ai: !!r.created_by_ai });
export const toRoom = (r: Raw<Room>): Room => ({ ...r, ai_enabled: !!r.ai_enabled });
export const toActionItem = (r: Raw<ActionItem>): ActionItem => ({ ...r, done: !!r.done, created_by_ai: !!r.created_by_ai });

export const HISTORY_LIMIT = 200;

export async function memberRole(db: D1Database, roomId: string, userId: string): Promise<Member["role"] | null> {
  const row = await db.prepare("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, userId).first<{ role: Member["role"] }>();
  return row?.role ?? null;
}

const startOfUtcDay = () => new Date().toISOString().slice(0, 10) + "T00:00:00.000Z";

/** KREUU replies posted today (UTC), in one room and across the deployment. */
export async function aiRepliesToday(db: D1Database, roomId: string): Promise<{ room: number; global: number }> {
  const since = startOfUtcDay();
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM chat_messages WHERE kind = 'ai' AND created_at >= ?1 AND room_id = ?2) AS room,
         (SELECT COUNT(*) FROM chat_messages WHERE kind = 'ai' AND created_at >= ?1) AS global`,
    )
    .bind(since, roomId)
    .first<{ room: number; global: number }>();
  return row ?? { room: 0, global: 0 };
}

export async function roomAiUsage(db: D1Database, room: Room): Promise<AiUsage> {
  const { room: today } = await aiRepliesToday(db, room.id);
  return { today, limit: room.daily_ai_limit };
}

export async function loadRoomState(
  db: D1Database,
  roomId: string,
  limit = HISTORY_LIMIT,
): Promise<Omit<RoomState, "myRole" | "aiUsage"> | null> {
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
  const r = room.results[0] as Raw<Room> | undefined;
  if (!r) return null;
  return {
    room: toRoom(r),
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
