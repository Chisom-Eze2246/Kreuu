# KREUU

Group chat with a context-aware AI participant. KREUU sits in the room with your team and, when asked, brainstorms, summarizes the discussion, and keeps a shared tracker of decisions and action items.

## What it does

| In the chat | What KREUU does |
|---|---|
| `@kreuu <anything>` | Replies in the thread with the whole conversation, the room's purpose, the decision log and open action items in mind. |
| `/brainstorm <topic>` | 6–10 concrete ideas that build on (and credit) what people already said, ending with a question to narrow down. |
| `/summarize` | A catch-up summary. It becomes the room's rolling memory (shown in the sidebar and fed into future turns), and KREUU quietly updates the tracker. |
| `/decisions` | Pulls decisions (proposed / agreed / rejected) and action items (owner, due date) out of the conversation into the shared tracker, skipping ones already there. |

KREUU's answers stream into the chat live for everyone in the room. Anyone can edit decision status, tick off action items, or add items by hand.

## Stack

- **Next.js 16** (App Router) — UI and the API route that wakes KREUU
- **Supabase** — Postgres, Auth, Realtime (live messages, streaming AI edits, tracker updates), Row Level Security
- **Claude API** (`@anthropic-ai/sdk`, model `claude-opus-5-5`) — streaming replies, structured outputs for decision extraction, server-side refusal fallback

```
app/
  api/rooms/[roomId]/ai/route.ts   POST: validate caller + message, start an AI turn in the background
  rooms/                           room list, create / join by invite code
  rooms/[roomId]/                  the room (chat + tracker)
components/RoomView.tsx            realtime chat, composer, tracker sidebar
lib/ai/
  commands.ts                      which messages wake KREUU, and in which mode
  context.ts                       renders room context + transcript for the model
  prompts.ts                       system prompt and per-mode instructions
  participant.ts                   runs one AI turn: stream → DB, summaries, decision extraction
supabase/migrations/               schema, RLS policies, RPCs, realtime publication
```

### How an AI turn works

1. A member posts a message containing `@kreuu` or a command (normal insert, RLS-checked).
2. The client calls `POST /api/rooms/:id/ai` with the message id. The route re-reads the message as that user (proving membership and authorship), allows one AI turn per room at a time, and returns `202`.
3. In the background (`after()`), KREUU inserts a `streaming` message and streams Claude's output into it every ~350 ms. Realtime pushes each update to every member.
4. Summaries are saved to `rooms.summary`; decision extraction uses a Zod schema with structured outputs and de-duplicates against the existing tracker.

## Setup

1. **Create a Supabase project** (use a fresh one — the schema creates `profiles`, `rooms`, `room_members`, `chat_messages`, `decisions`, `action_items`).
2. **Apply the schema**: paste `supabase/migrations/20261207000000_kreuu_init.sql` into the SQL editor and run it, or with the Supabase CLI:

   ```bash
   supabase link --project-ref <your-ref>
   ```

   ```bash
   supabase db push
   ```

3. **Environment**: copy `.env.example` to `.env.local` and fill in the Supabase URL, anon key, service role key, and your Anthropic API key.
4. **Run**:

   ```bash
   npm install
   ```

   ```bash
   npm run dev
   ```

   Open http://localhost:3000, sign up, create a room, and share the invite code.

If email confirmation is on in Supabase Auth (the default), new users confirm by email before signing in.

## Scripts

- `npm run dev` / `npm run build` / `npm start`
- `npm run typecheck`
- `npm test` — unit tests for command parsing and context rendering

## Notes and next steps

- **Cost control**: one AI turn per room at a time; replies use low effort, summaries/brainstorms/extraction medium. History is capped at the last 120 messages plus the rolling summary.
- **Security**: all user reads/writes go through RLS. The service-role key is used only on the server, after membership is verified, for KREUU's own messages and tracker writes. Chat content is rendered with a small React-based Markdown renderer (no raw HTML).
- Ideas: auto-summarize after N messages, threads, file/image attachments, Slack/Meet export of the tracker, per-room AI personas, presence/typing indicators.
