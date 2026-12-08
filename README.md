# KREUU

Group chat with a context-aware AI participant. KREUU sits in the room with your team and, when asked, brainstorms, summarizes the discussion, and keeps a shared tracker of decisions and action items.

Runs entirely on **Cloudflare**: Workers (API + static app), D1 (database), and Durable Objects (one per room for live WebSockets).

## What it does

| In the chat | What KREUU does |
|---|---|
| `@kreuu <anything>` | Replies with the whole conversation, the room's purpose, the decision log and open action items in mind. |
| `/brainstorm <topic>` | 6–10 concrete ideas that build on (and credit) what people already said, ending with a question to narrow down. |
| `/summarize` | A catch-up summary. It becomes the room's rolling memory (shown in the sidebar and fed into future turns), and KREUU quietly refreshes the tracker. |
| `/decisions` | Pulls decisions (proposed / agreed / rejected) and action items (owner, due date) into the shared tracker, skipping ones already there. |

KREUU's answers stream live to everyone in the room. Anyone can change a decision's status or owner, tick off action items, or add items by hand. The sidebar shows who's online.

**Room owners** control KREUU per room: switch it on or off, give it standing instructions (role, tone, focus — like a custom agent), and set a daily reply limit. A site-wide daily cap (`KREUU_GLOBAL_DAILY_LIMIT` in `wrangler.jsonc`, default 500) protects your API bill on a public deployment.

**Live deployment:** https://kreuu.ceze12334.workers.dev

## Architecture

```
Browser (React SPA) ──HTTP──▶ Worker  (worker/index.ts)
        ▲                      │  auth (D1 sessions), membership check
        │ WebSocket            ▼
        └──────────────── RoomHub Durable Object (worker/room.ts), one per room
                               │  writes to D1, broadcasts every change,
                               │  runs one KREUU turn at a time
                               ▼
                         Claude API (worker/ai.ts) ── streaming + structured outputs
```

```
worker/
  index.ts     routes: auth, room list/create/join; forwards /api/rooms/:id/* to the room's Durable Object
  room.ts      RoomHub: WebSockets (hibernation API), messages, decisions, action items, presence
  ai.ts        one KREUU turn: stream to the room, save summaries, extract decisions (Zod schema)
  auth.ts      email + password (PBKDF2), HttpOnly session cookies stored hashed in D1
  db.ts        D1 queries
shared/        code used by both sides: command parsing, prompts, context rendering, types
src/           React front end (Vite)
migrations/    D1 schema
```

- **Model**: `claude-opus-5-5` (change with the `KREUU_MODEL` var in `wrangler.jsonc`). Replies run at low effort for speed; summaries, brainstorms and extraction at medium. If a safety classifier declines a request, the API retries it on a fallback model automatically.
- **Access control**: every room request is checked against `room_members` in the Worker before reaching the Durable Object; non-members get 404.

## Run locally

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars
```

Put your Anthropic API key in `.dev.vars` (or set `KREUU_MOCK_AI=1` to try the app with canned AI answers), then:

```bash
npm run dev
```

Open http://localhost:8787 **on the same machine** where you ran the command.

## Deploy to Cloudflare

1. Log in and create the database:

   ```bash
   npx wrangler login
   ```

   ```bash
   npx wrangler d1 create kreuu
   ```

2. Copy the `database_id` it prints into `wrangler.jsonc`.
3. Add your Claude API key as a secret:

   ```bash
   npx wrangler secret put ANTHROPIC_API_KEY
   ```

4. Build, migrate and deploy:

   ```bash
   npm run deploy
   ```

Wrangler prints your public URL (`https://kreuu.<your-subdomain>.workers.dev`).

## Scripts

- `npm run dev` — build the app, migrate local D1, start `wrangler dev`
- `npm run deploy` — build, migrate remote D1, deploy
- `npm run typecheck` · `npm test`

## Ideas

Auto-summarize every N messages, typing indicators, threads, file attachments, export the tracker to Slack, per-room AI personas, password reset by email.
