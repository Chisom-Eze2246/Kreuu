export type MessageKind = "user" | "ai" | "system";
export type MessageStatus = "streaming" | "done" | "error";
export type AiMode = "reply" | "summarize" | "brainstorm" | "decisions";
export type DecisionStatus = "proposed" | "agreed" | "rejected" | "superseded";

export interface User {
  id: string;
  email: string;
  display_name: string;
}

export interface Member {
  id: string;
  display_name: string;
  role: "owner" | "member";
}

export interface Room {
  id: string;
  name: string;
  purpose: string;
  invite_code: string;
  summary: string;
  summary_updated_at: string | null;
  ai_enabled: boolean;
  /** Owner-written guidance for KREUU in this room (tone, role, focus). */
  ai_instructions: string;
  daily_ai_limit: number;
  created_by: string;
  created_at: string;
}

export interface ChatMessage {
  id: string;
  room_id: string;
  author_id: string | null;
  kind: MessageKind;
  content: string;
  status: MessageStatus;
  ai_mode: AiMode | null;
  created_at: string;
}

export interface Decision {
  id: string;
  room_id: string;
  title: string;
  rationale: string;
  status: DecisionStatus;
  owner: string | null;
  source_message_id: string | null;
  created_by_ai: boolean;
  created_at: string;
  updated_at: string;
}

export interface ActionItem {
  id: string;
  room_id: string;
  description: string;
  owner_name: string | null;
  due: string | null;
  done: boolean;
  decision_id: string | null;
  created_by_ai: boolean;
  created_at: string;
}

export interface AiUsage {
  today: number;
  limit: number;
}

export interface RoomState {
  room: Room;
  myRole: Member["role"];
  aiUsage: AiUsage;
  members: Member[];
  messages: ChatMessage[];
  decisions: Decision[];
  actionItems: ActionItem[];
}

/** Events the room's Durable Object pushes to every connected browser. */
export type RoomEvent =
  | { type: "message"; message: ChatMessage }
  | { type: "message_deleted"; id: string }
  | { type: "decision"; decision: Decision }
  | { type: "action_item"; actionItem: ActionItem }
  | { type: "room"; room: Room }
  | { type: "ai_usage"; aiUsage: AiUsage }
  | { type: "member"; member: Member }
  | { type: "presence"; online: string[] };
