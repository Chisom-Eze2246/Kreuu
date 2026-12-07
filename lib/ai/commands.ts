import type { AiMode } from "../supabase/types.ts";

export interface AiInvocation {
  mode: AiMode;
  /** What the person asked for, with the mention / command stripped. */
  prompt: string;
}

const MENTION = /(^|\s)@kreuu\b/i;
const COMMANDS: Record<string, AiMode> = {
  "/summarize": "summarize",
  "/summary": "summarize",
  "/brainstorm": "brainstorm",
  "/decisions": "decisions",
  "/decide": "decisions",
  "/ask": "reply",
};

/**
 * Decides whether a chat message should wake KREUU, and in which mode.
 *   "/summarize"            → summarize recent discussion
 *   "/brainstorm <topic>"   → generate ideas
 *   "/decisions"            → extract and record decisions + action items
 *   "@kreuu <anything>"     → a normal reply in the thread
 * Returns null when the message is ordinary chat.
 */
export function parseInvocation(text: string): AiInvocation | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const [first, ...rest] = trimmed.split(/\s+/);
  const command = COMMANDS[first.toLowerCase()];
  if (command) {
    return { mode: command, prompt: rest.join(" ").trim() };
  }

  if (MENTION.test(trimmed)) {
    const prompt = trimmed.replace(/@kreuu\b[,:]?/gi, "").replace(/\s+/g, " ").trim();
    // "@kreuu summarize this" / "@kreuu brainstorm X" route to the richer modes.
    const lead = prompt.split(" ")[0]?.toLowerCase() ?? "";
    if (/^summari[sz]e$/.test(lead)) return { mode: "summarize", prompt: prompt.slice(lead.length).trim() };
    if (lead === "brainstorm") return { mode: "brainstorm", prompt: prompt.slice(lead.length).trim() };
    return { mode: "reply", prompt };
  }
  return null;
}
