import { test } from "node:test";
import assert from "node:assert/strict";
import { renderRoomContext } from "./context.ts";
import type { ChatMessage, Decision } from "./types.ts";

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: crypto.randomUUID(), room_id: "r", author_id: "u1", kind: "user", content: "hi",
  status: "done", ai_mode: null, created_at: "2026-12-07T10:00:00Z", ...over,
});

test("renders participants, decisions, and transcript with names", () => {
  const out = renderRoomContext({
    room: { name: "Launch", purpose: "Plan the beta", summary: "" },
    members: [{ id: "u1", display_name: "Ada" }, { id: "u2", display_name: "Lin" }],
    messages: [
      msg({ content: "We should launch in March" }),
      msg({ author_id: "u2", content: "Agreed" }),
      msg({ author_id: null, kind: "ai", content: "Noted." }),
      msg({ kind: "system", content: "Room created" }),
      msg({ author_id: null, kind: "ai", status: "streaming", content: "partial" }),
    ],
    decisions: [
      { id: "d", title: "Launch in March", rationale: "", status: "agreed" } as Decision,
      { id: "e", title: "Old idea", rationale: "", status: "rejected" } as Decision,
    ],
    actionItems: [],
  });
  assert.match(out, /Participants: Ada, Lin/);
  assert.match(out, /Purpose: Plan the beta/);
  assert.match(out, /\[agreed\] Launch in March/);
  assert.doesNotMatch(out, /Old idea/);
  assert.match(out, /Ada: We should launch in March/);
  assert.match(out, /Lin: Agreed/);
  assert.match(out, /KREUU: Noted\./);
  assert.doesNotMatch(out, /Room created|partial/);
});

test("includes owner instructions and decision owners when set", () => {
  const out = renderRoomContext({
    room: { name: "R", purpose: "", summary: "", ai_instructions: "Be blunt. Focus on pricing." },
    members: [],
    messages: [],
    decisions: [{ id: "d", title: "Ship v1", rationale: "", status: "agreed", owner: "Ada" } as Decision],
    actionItems: [],
  });
  assert.match(out, /<room_instructions>[\s\S]*Be blunt\. Focus on pricing\.[\s\S]*<\/room_instructions>/);
  assert.match(out, /\[agreed\] Ship v1 \(owner: Ada\)/);
  const none = renderRoomContext({ room: { name: "R", purpose: "", summary: "" }, members: [], messages: [], decisions: [], actionItems: [] });
  assert.doesNotMatch(none, /room_instructions/);
});
