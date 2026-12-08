import type { RoomHub } from "./room.ts";

export interface Env {
  DB: D1Database;
  ROOMS: DurableObjectNamespace<RoomHub>;
  ASSETS: Fetcher;
  KREUU_MODEL: string;
  /** Max KREUU replies per UTC day across the whole deployment (protects your API bill). */
  KREUU_GLOBAL_DAILY_LIMIT?: string;
  ANTHROPIC_API_KEY?: string;
  /** "1" = answer with canned text instead of calling Claude (local demos without a key). */
  KREUU_MOCK_AI?: string;
}
