export type MessageKind = "user" | "ai" | "system";
export type MessageStatus = "streaming" | "done" | "error";
export type AiMode = "reply" | "summarize" | "brainstorm" | "decisions";
export type DecisionStatus = "proposed" | "agreed" | "rejected" | "superseded";

export interface Profile {
  id: string;
  display_name: string;
}

export interface Room {
  id: string;
  name: string;
  purpose: string;
  invite_code: string;
  summary: string;
  summary_updated_at: string | null;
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
