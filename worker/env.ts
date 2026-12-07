import type { RoomHub } from "./room.ts";

export interface Env {
  DB: D1Database;
  ROOMS: DurableObjectNamespace<RoomHub>;
  ASSETS: Fetcher;
  KREUU_MODEL: string;
  ANTHROPIC_API_KEY?: string;
  /** "1" = answer with canned text instead of calling Claude (local demos without a key). */
  KREUU_MOCK_AI?: string;
}
