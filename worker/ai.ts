import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { renderRoomContext } from "../shared/context.ts";
import { buildUserTurn, EXTRACTION_INSTRUCTIONS, SYSTEM_PROMPT } from "../shared/prompts.ts";
import type { AiMode, ChatMessage, Decision, RoomEvent } from "../shared/types.ts";
import { HISTORY_LIMIT, insertMessage, loadRoomState, toActionItem, toDecision, updateMessage } from "./db.ts";
import type { Env } from "./env.ts";

type LoadedState = NonNullable<Awaited<ReturnType<typeof loadRoomState>>>;
import { newId, now } from "./http.ts";

const BROADCAST_INTERVAL_MS = 120;
// Server-side refusal fallback: if a safety classifier declines, the API
// re-runs the request on a suitable fallback model inside the same call.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

const ExtractionSchema = z.object({
  decisions: z.array(
    z.object({
      title: z.string(),
      rationale: z.string(),
      status: z.enum(["proposed", "agreed", "rejected"]),
      owner: z.string().nullable(),
    }),
  ),
  action_items: z.array(
    z.object({
      description: z.string(),
      owner: z.string().nullable(),
      due: z.string().nullable(),
    }),
  ),
});
type Extraction = z.infer<typeof ExtractionSchema>;

export interface TurnParams {
  env: Env;
  roomId: string;
  mode: AiMode;
  prompt: string;
  invokedBy: string;
  triggerMessageId: string;
  broadcast: (event: RoomEvent) => void;
}

/**
 * One KREUU turn: post a placeholder, stream the answer to every connected
 * member over WebSockets, then persist it. Summaries also update the room's
 * memory and the tracker; /decisions writes straight to the tracker.
 */
export async function runTurn(p: TurnParams): Promise<void> {
  const db = p.env.DB;
  const state = await loadRoomState(db, p.roomId, HISTORY_LIMIT);
  if (!state) return;
  const roomContext = renderRoomContext({
    room: state.room,
    members: state.members,
    messages: state.messages,
    decisions: state.decisions,
    actionItems: state.actionItems,
  });

  const message: ChatMessage = {
    id: newId(),
    room_id: p.roomId,
    author_id: null,
    kind: "ai",
    content: p.mode === "decisions" ? "Reviewing the conversation for decisions…" : "",
    status: "streaming",
    ai_mode: p.mode,
    created_at: now(),
  };
  await insertMessage(db, message);
  p.broadcast({ type: "message", message: { ...message } });

  const brain = p.env.KREUU_MOCK_AI === "1" ? mockBrain(state) : claudeBrain(p.env);

  try {
    if (!brain) {
      message.content =
        "I'm not connected to Claude yet. The person who deployed KREUU needs to set the `ANTHROPIC_API_KEY` secret.";
      message.status = "error";
      return;
    }

    if (p.mode === "decisions") {
      const extraction = await brain.extract(roomContext, p.invokedBy, p.prompt);
      const recorded = await recordExtraction(p, state, extraction);
      message.content = describeRecorded(recorded);
      message.status = "done";
      return;
    }

    let last = 0;
    const text = await brain.stream(roomContext, p, (soFar) => {
      message.content = soFar;
      const t = Date.now();
      if (t - last >= BROADCAST_INTERVAL_MS) {
        last = t;
        p.broadcast({ type: "message", message: { ...message } });
      }
    });
    message.content = text;
    message.status = "done";

    if (p.mode === "summarize") {
      const updatedAt = now();
      await db.prepare("UPDATE rooms SET summary = ?, summary_updated_at = ? WHERE id = ?").bind(text, updatedAt, p.roomId).run();
      p.broadcast({ type: "room", room: { ...state.room, summary: text, summary_updated_at: updatedAt } });
      // A summary is a natural checkpoint: quietly refresh the tracker too.
      const extraction = await brain.extract(roomContext, p.invokedBy, "");
      await recordExtraction(p, state, extraction);
    }
  } catch (err) {
    console.error("[kreuu] AI turn failed", err);
    message.content = friendlyError(err);
    message.status = "error";
  } finally {
    if (message.status === "streaming") message.status = "done";
    await updateMessage(db, message);
    p.broadcast({ type: "message", message: { ...message } });
  }
}

interface Brain {
  stream(roomContext: string, p: TurnParams, onText: (soFar: string) => void): Promise<string>;
  extract(roomContext: string, invokedBy: string, request: string): Promise<Extraction>;
}

function claudeBrain(env: Env): Brain | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const model = env.KREUU_MODEL || "claude-opus-5-5";
  const system = [{ type: "text" as const, text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" as const } }];

  return {
    async stream(roomContext, p, onText) {
      const stream = client.beta.messages.stream({
        model,
        max_tokens: 8000,
        betas: [FALLBACK_BETA],
        fallbacks: "default",
        // Chat replies at low effort stay quick; summaries and brainstorms get more room.
        output_config: { effort: p.mode === "reply" ? "low" : "medium" },
        system,
        messages: [{ role: "user", content: buildUserTurn(roomContext, p.mode, p.invokedBy, p.prompt) }],
      });
      let text = "";
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          text += event.delta.text;
          onText(text);
        }
      }
      const final = await stream.finalMessage();
      if (final.stop_reason === "refusal") {
        return "I can't help with that one. Try rephrasing, or ask me something else about the discussion.";
      }
      if (final.stop_reason === "max_tokens") text += "\n\n_(cut short — ask me to continue)_";
      return text;
    },

    async extract(roomContext, invokedBy, request) {
      const response = await client.beta.messages.parse({
        model,
        max_tokens: 8000,
        betas: [FALLBACK_BETA],
        fallbacks: "default",
        output_config: { effort: "medium", format: betaZodOutputFormat(ExtractionSchema) },
        system,
        messages: [
          {
            role: "user",
            content: `${buildUserTurn(roomContext, "decisions", invokedBy, request)}\n\n${EXTRACTION_INSTRUCTIONS}`,
          },
        ],
      });
      if (response.stop_reason === "refusal" || !response.parsed_output) return { decisions: [], action_items: [] };
      return response.parsed_output;
    },
  };
}

/** Canned behaviour for trying the app without an API key (KREUU_MOCK_AI=1). */
function mockBrain(state: LoadedState): Brain {
  const people = state.messages.filter((m) => m.kind === "user");
  return {
    async stream(_ctx, p, onText) {
      const lines: Record<AiMode, string> = {
        reply: `*(demo mode — no API key set)* Hi ${p.invokedBy}! I can see ${people.length} messages in this room. With a Claude API key I'd answer: “${p.prompt || "your question"}”.`,
        summarize: `*(demo mode)* **Summary**\n- ${people.length} messages so far in **${state.room.name}**.\n- Latest: “${people.at(-1)?.content ?? "nothing yet"}”\n- Open action items: ${state.actionItems.filter((a) => !a.done).length}`,
        brainstorm: `*(demo mode)* Ideas for **${p.prompt || state.room.name}**:\n1. Start with the smallest version that proves the idea\n2. Ask five users what they'd pay for\n3. Pair the boldest idea with the safest one\n\nWhich of these is closest to what you want?`,
        decisions: "",
      };
      let out = "";
      for (const word of lines[p.mode].split(/(?<= )/)) {
        out += word;
        onText(out);
        await new Promise((r) => setTimeout(r, 40));
      }
      return out;
    },
    async extract() {
      const decisions = people
        .filter((m) => /^(let'?s|we('ll| will)|agreed|decided)\b/i.test(m.content.trim()))
        .map((m) => ({ title: m.content.trim().slice(0, 120), rationale: "", status: "agreed" as const, owner: null }));
      const action_items = people
        .filter((m) => /\b(i'?ll|i will|todo)\b/i.test(m.content))
        .map((m) => ({ description: m.content.trim().slice(0, 200), owner: null, due: null }));
      return { decisions, action_items };
    },
  };
}

interface Recorded {
  newDecisions: string[];
  updatedDecisions: string[];
  newActions: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

async function recordExtraction(p: TurnParams, state: LoadedState, extraction: Extraction): Promise<Recorded> {
  const db = p.env.DB;
  const out: Recorded = { newDecisions: [], updatedDecisions: [], newActions: [] };
  const byTitle = new Map(state.decisions.map((d) => [norm(d.title), d]));

  for (const d of extraction.decisions) {
    const title = d.title.trim().slice(0, 300);
    if (!title) continue;
    const existing = byTitle.get(norm(title));
    const t = now();
    if (existing) {
      if (existing.status !== d.status || (d.owner && !existing.owner)) {
        const updated: Decision = {
          ...existing, status: d.status, rationale: d.rationale || existing.rationale, owner: existing.owner || d.owner, updated_at: t,
        };
        await db.prepare("UPDATE decisions SET status = ?, rationale = ?, owner = ?, updated_at = ? WHERE id = ?")
          .bind(updated.status, updated.rationale, updated.owner, t, existing.id).run();
        byTitle.set(norm(title), updated);
        p.broadcast({ type: "decision", decision: updated });
        out.updatedDecisions.push(`${title} → ${d.status}`);
      }
      continue;
    }
    const row = {
      id: newId(), room_id: p.roomId, title, rationale: d.rationale, status: d.status, owner: d.owner || null,
      source_message_id: p.triggerMessageId, created_by_ai: 1, created_at: t, updated_at: t,
    };
    await db.prepare(
      `INSERT INTO decisions (id, room_id, title, rationale, status, owner, source_message_id, created_by_ai, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(row.id, row.room_id, row.title, row.rationale, row.status, row.owner, row.source_message_id, row.created_by_ai, row.created_at, row.updated_at).run();
    const decision = toDecision(row);
    byTitle.set(norm(title), decision);
    p.broadcast({ type: "decision", decision });
    out.newDecisions.push(`${title} (${d.status})`);
  }

  const seen = new Set(state.actionItems.map((a) => norm(a.description)));
  for (const a of extraction.action_items) {
    const description = a.description.trim().slice(0, 500);
    if (!description || seen.has(norm(description))) continue;
    seen.add(norm(description));
    const row = {
      id: newId(), room_id: p.roomId, description, owner_name: a.owner || null, due: a.due || null,
      done: 0, decision_id: null, created_by_ai: 1, created_at: now(),
    };
    await db.prepare(
      `INSERT INTO action_items (id, room_id, description, owner_name, due, done, decision_id, created_by_ai, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(row.id, row.room_id, row.description, row.owner_name, row.due, row.done, row.decision_id, row.created_by_ai, row.created_at).run();
    p.broadcast({ type: "action_item", actionItem: toActionItem(row) });
    out.newActions.push(`${description}${a.owner ? ` — ${a.owner}` : ""}${a.due ? ` (${a.due})` : ""}`);
  }
  return out;
}

function describeRecorded(r: Recorded): string {
  if (!r.newDecisions.length && !r.updatedDecisions.length && !r.newActions.length) {
    return "I didn't find any new decisions or action items since the tracker was last updated.";
  }
  const lines: string[] = ["Updated the decision tracker:"];
  if (r.newDecisions.length) lines.push("", "**New decisions**", ...r.newDecisions.map((d) => `- ${d}`));
  if (r.updatedDecisions.length) lines.push("", "**Status changes**", ...r.updatedDecisions.map((d) => `- ${d}`));
  if (r.newActions.length) lines.push("", "**Action items**", ...r.newActions.map((a) => `- ${a}`));
  return lines.join("\n");
}

function friendlyError(err: unknown): string {
  if (err instanceof Anthropic.RateLimitError) return "I'm getting too many requests right now. Try again in a moment.";
  if (err instanceof Anthropic.AuthenticationError) return "My API key is invalid. Ask whoever deployed KREUU to check the `ANTHROPIC_API_KEY` secret.";
  if (err instanceof Anthropic.APIError) return `Something went wrong on my side (${err.status ?? "network"}). Try again.`;
  return "Something went wrong on my side. Try again.";
}
