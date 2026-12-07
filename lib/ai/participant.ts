import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ActionItem, AiMode, ChatMessage, Decision, Room } from "../supabase/types.ts";
import { renderRoomContext, type RoomContext } from "./context.ts";
import { buildUserTurn, EXTRACTION_INSTRUCTIONS, SYSTEM_PROMPT } from "./prompts.ts";

const MODEL = process.env.KREUU_MODEL || "claude-opus-5-5";
const HISTORY_LIMIT = 120;
const FLUSH_INTERVAL_MS = 350;
// Server-side refusal fallback: if a safety classifier declines, the API
// re-runs the request on a suitable fallback model inside the same call.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

const anthropic = new Anthropic();

const ExtractionSchema = z.object({
  decisions: z.array(
    z.object({
      title: z.string(),
      rationale: z.string(),
      status: z.enum(["proposed", "agreed", "rejected"]),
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

export interface RunParams {
  db: SupabaseClient; // service-role client; caller has already checked membership
  roomId: string;
  mode: AiMode;
  prompt: string;
  invokedBy: string; // display name
  triggerMessageId: string | null;
}

async function loadContext(db: SupabaseClient, roomId: string): Promise<RoomContext> {
  const [room, members, messages, decisions, actions] = await Promise.all([
    db.from("rooms").select("name, purpose, summary").eq("id", roomId).single(),
    db.from("room_members").select("user_id, profiles!inner(id, display_name)").eq("room_id", roomId),
    db
      .from("chat_messages")
      .select("*")
      .eq("room_id", roomId)
      .order("created_at", { ascending: false })
      .limit(HISTORY_LIMIT),
    db.from("decisions").select("*").eq("room_id", roomId).order("created_at"),
    db.from("action_items").select("*").eq("room_id", roomId).order("created_at"),
  ]);
  if (room.error) throw room.error;

  return {
    room: room.data as Pick<Room, "name" | "purpose" | "summary">,
    members: (members.data ?? []).map((m) => {
      const p = m.profiles as unknown as { id: string; display_name: string };
      return { id: p.id, display_name: p.display_name };
    }),
    messages: ((messages.data ?? []) as ChatMessage[]).reverse(),
    decisions: (decisions.data ?? []) as Decision[],
    actionItems: (actions.data ?? []) as ActionItem[],
  };
}

/**
 * Runs one KREUU turn in a room: posts a placeholder message, streams Claude's
 * answer into it (every member sees it live through Supabase Realtime), and
 * for summaries / decision requests updates the room's memory and tracker.
 */
export async function runParticipant(params: RunParams): Promise<void> {
  const { db, roomId, mode } = params;
  const ctx = await loadContext(db, roomId);
  const roomContext = renderRoomContext(ctx);

  const { data: placeholder, error } = await db
    .from("chat_messages")
    .insert({
      room_id: roomId,
      kind: "ai",
      status: "streaming",
      ai_mode: mode,
      content: mode === "decisions" ? "Reviewing the conversation for decisions…" : "",
    })
    .select("id")
    .single();
  if (error) throw error;
  const messageId = placeholder.id as string;

  try {
    if (mode === "decisions") {
      const extraction = await extract(roomContext, params.invokedBy, params.prompt);
      const recorded = await recordExtraction(db, roomId, ctx, extraction, params.triggerMessageId);
      await db
        .from("chat_messages")
        .update({ content: describeRecorded(recorded), status: "done" })
        .eq("id", messageId);
      return;
    }

    const text = await streamReply(db, messageId, roomContext, params);

    if (mode === "summarize") {
      await db
        .from("rooms")
        .update({ summary: text, summary_updated_at: new Date().toISOString() })
        .eq("id", roomId);
      // Summaries are a natural checkpoint: quietly update the tracker too.
      const extraction = await extract(roomContext, params.invokedBy, "");
      await recordExtraction(db, roomId, ctx, extraction, params.triggerMessageId);
    }
  } catch (err) {
    console.error("[kreuu] AI turn failed", err);
    await db
      .from("chat_messages")
      .update({ content: friendlyError(err), status: "error" })
      .eq("id", messageId);
  }
}

async function streamReply(
  db: SupabaseClient,
  messageId: string,
  roomContext: string,
  params: RunParams,
): Promise<string> {
  const stream = anthropic.beta.messages.stream({
    model: MODEL,
    max_tokens: 8000,
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    // Chat-style turns: low effort keeps replies quick; summaries and
    // brainstorms get a little more room to think.
    output_config: { effort: params.mode === "reply" ? "low" : "medium" },
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: buildUserTurn(roomContext, params.mode, params.invokedBy, params.prompt),
      },
    ],
  });

  let text = "";
  let lastFlush = 0;
  let pending: Promise<unknown> = Promise.resolve();

  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      text += event.delta.text;
      const now = Date.now();
      if (now - lastFlush >= FLUSH_INTERVAL_MS) {
        lastFlush = now;
        const snapshot = text;
        // Serialize updates so an older snapshot never overwrites a newer one.
        pending = pending.then(() =>
          db.from("chat_messages").update({ content: snapshot }).eq("id", messageId),
        );
      }
    }
  }
  await pending;

  const final = await stream.finalMessage();
  if (final.stop_reason === "refusal") {
    text = "I can't help with that one. Try rephrasing, or ask me something else about the discussion.";
  } else if (final.stop_reason === "max_tokens") {
    text += "\n\n_(cut short — ask me to continue)_";
  }

  await db.from("chat_messages").update({ content: text, status: "done" }).eq("id", messageId);
  return text;
}

async function extract(roomContext: string, invokedBy: string, request: string): Promise<Extraction> {
  const response = await anthropic.beta.messages.parse({
    model: MODEL,
    max_tokens: 8000,
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(ExtractionSchema) },
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: `${buildUserTurn(roomContext, "decisions", invokedBy, request)}\n\n${EXTRACTION_INSTRUCTIONS}`,
      },
    ],
  });
  if (response.stop_reason === "refusal" || !response.parsed_output) {
    return { decisions: [], action_items: [] };
  }
  return response.parsed_output;
}

interface Recorded {
  newDecisions: string[];
  updatedDecisions: string[];
  newActions: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

async function recordExtraction(
  db: SupabaseClient,
  roomId: string,
  ctx: RoomContext,
  extraction: Extraction,
  sourceMessageId: string | null,
): Promise<Recorded> {
  const out: Recorded = { newDecisions: [], updatedDecisions: [], newActions: [] };
  const byTitle = new Map(ctx.decisions.map((d) => [norm(d.title), d]));

  for (const d of extraction.decisions) {
    const title = d.title.trim().slice(0, 300);
    if (!title) continue;
    const existing = byTitle.get(norm(title));
    if (existing) {
      if (existing.status !== d.status) {
        await db.from("decisions").update({ status: d.status, rationale: d.rationale || existing.rationale }).eq("id", existing.id);
        out.updatedDecisions.push(`${title} → ${d.status}`);
      }
      continue;
    }
    const { error } = await db.from("decisions").insert({
      room_id: roomId,
      title,
      rationale: d.rationale,
      status: d.status,
      source_message_id: sourceMessageId,
      created_by_ai: true,
    });
    if (!error) {
      out.newDecisions.push(`${title} (${d.status})`);
      byTitle.set(norm(title), { title, status: d.status } as Decision);
    }
  }

  const seenActions = new Set(ctx.actionItems.map((a) => norm(a.description)));
  for (const a of extraction.action_items) {
    const description = a.description.trim().slice(0, 500);
    if (!description || seenActions.has(norm(description))) continue;
    const { error } = await db.from("action_items").insert({
      room_id: roomId,
      description,
      owner_name: a.owner || null,
      due: a.due || null,
      created_by_ai: true,
    });
    if (!error) {
      seenActions.add(norm(description));
      out.newActions.push(`${description}${a.owner ? ` — ${a.owner}` : ""}${a.due ? ` (${a.due})` : ""}`);
    }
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
  if (err instanceof Anthropic.AuthenticationError) return "I'm not configured correctly (invalid API key). Ask the room owner to check the server setup.";
  if (err instanceof Anthropic.APIError) return `Something went wrong on my side (${err.status ?? "network"}). Try again.`;
  return "Something went wrong on my side. Try again.";
}
