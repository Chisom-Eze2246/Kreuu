import type { Member, Room, User } from "../shared/types.ts";
import { createSession, destroySession, getUser, hashPassword, requireUser, verifyPassword } from "./auth.ts";
import { memberRole } from "./db.ts";
import type { Env } from "./env.ts";
import { HttpError, json, newId, now, readJson, str } from "./http.ts";
import { CALLER_HEADER, type Caller } from "./room.ts";

export { RoomHub } from "./room.ts";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, { status: err.status });
      console.error("[kreuu] api error", err);
      return json({ error: "Internal error" }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  const method = request.method;

  // Basic CSRF protection for cookie-authenticated writes.
  if (method !== "GET" && method !== "HEAD") {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) throw new HttpError(403, "Cross-origin request blocked");
  }

  // ---------------------------------------------------------------- auth
  if (path === "/api/auth/signup" && method === "POST") {
    const body = await readJson(request);
    const email = str(body.email, "Email", { max: 254 }).toLowerCase();
    if (!EMAIL.test(email)) throw new HttpError(400, "Enter a valid email");
    const password = str(body.password, "Password", { min: 8, max: 200 });
    const displayName = str(body.display_name, "Display name", { max: 60 });
    const exists = await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first();
    if (exists) throw new HttpError(409, "An account with that email already exists");
    const { hash, salt } = await hashPassword(password);
    const user: User = { id: newId(), email, display_name: displayName };
    await env.DB.prepare("INSERT INTO users (id, email, display_name, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)")
      .bind(user.id, user.email, user.display_name, hash, salt).run();
    return json({ user }, { headers: { "Set-Cookie": await createSession(env, user.id, request) } });
  }

  if (path === "/api/auth/login" && method === "POST") {
    const body = await readJson(request);
    const email = str(body.email, "Email", { max: 254 }).toLowerCase();
    const password = str(body.password, "Password", { max: 200 });
    const row = await env.DB.prepare("SELECT id, email, display_name, password_hash, password_salt FROM users WHERE email = ?")
      .bind(email).first<User & { password_hash: string; password_salt: string }>();
    if (!row || !(await verifyPassword(password, row.password_hash, row.password_salt))) {
      throw new HttpError(401, "Wrong email or password");
    }
    const user: User = { id: row.id, email: row.email, display_name: row.display_name };
    return json({ user }, { headers: { "Set-Cookie": await createSession(env, user.id, request) } });
  }

  if (path === "/api/auth/logout" && method === "POST") {
    return json({ ok: true }, { headers: { "Set-Cookie": await destroySession(env, request) } });
  }

  if (path === "/api/me" && method === "GET") {
    return json({ user: await getUser(env, request) });
  }

  // ---------------------------------------------------------------- rooms
  const user = await requireUser(env, request);

  if (path === "/api/rooms" && method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT r.id, r.name, r.purpose, r.created_at,
              (SELECT MAX(created_at) FROM chat_messages c WHERE c.room_id = r.id) AS last_activity
       FROM rooms r JOIN room_members m ON m.room_id = r.id
       WHERE m.user_id = ? ORDER BY COALESCE(last_activity, r.created_at) DESC`,
    ).bind(user.id).all();
    return json({ rooms: results });
  }

  if (path === "/api/rooms" && method === "POST") {
    const body = await readJson(request);
    const room: Room = {
      id: newId(),
      name: str(body.name, "Room name", { max: 80 }),
      purpose: typeof body.purpose === "string" ? body.purpose.trim().slice(0, 500) : "",
      invite_code: inviteCode(),
      summary: "",
      summary_updated_at: null,
      ai_enabled: true,
      ai_instructions: "",
      daily_ai_limit: 50,
      created_by: user.id,
      created_at: now(),
    };
    await env.DB.batch([
      env.DB.prepare("INSERT INTO rooms (id, name, purpose, invite_code, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(room.id, room.name, room.purpose, room.invite_code, room.created_by, room.created_at),
      env.DB.prepare("INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, 'owner')").bind(room.id, user.id),
      env.DB.prepare("INSERT INTO chat_messages (id, room_id, kind, content) VALUES (?, ?, 'system', ?)")
        .bind(newId(), room.id, "Room created. Mention @kreuu to bring the AI into the conversation."),
    ]);
    return json({ room });
  }

  if (path === "/api/rooms/join" && method === "POST") {
    const body = await readJson(request);
    const code = str(body.code, "Invite code", { max: 40 }).toLowerCase();
    const room = await env.DB.prepare("SELECT id FROM rooms WHERE invite_code = ?").bind(code).first<{ id: string }>();
    if (!room) throw new HttpError(404, "That invite code doesn't match a room");
    const res = await env.DB.prepare("INSERT OR IGNORE INTO room_members (room_id, user_id) VALUES (?, ?)").bind(room.id, user.id).run();
    if (res.meta.changes) {
      const member: Member = { id: user.id, display_name: user.display_name, role: "member" };
      await forward(env, room.id, user, new Request(`${url.origin}/api/rooms/${room.id}/member-joined`, {
        method: "POST",
        body: JSON.stringify(member),
      }));
    }
    return json({ roomId: room.id });
  }

  // Everything under /api/rooms/:id/... is handled by that room's Durable Object.
  const match = /^\/api\/rooms\/([0-9a-f-]{36})\/(.+)$/.exec(path);
  if (match) {
    const [, roomId, sub] = match;
    if (sub === "member-joined") throw new HttpError(404, "Not found");
    const role = await memberRole(env.DB, roomId, user.id);
    if (!role) throw new HttpError(404, "Room not found");
    return forward(env, roomId, user, request, role);
  }

  throw new HttpError(404, "Not found");
}

function forward(env: Env, roomId: string, user: User, request: Request, role: Member["role"] = "member"): Promise<Response> {
  const caller: Caller = { roomId, userId: user.id, displayName: user.display_name, role };
  const headers = new Headers(request.headers);
  headers.set(CALLER_HEADER, JSON.stringify(caller));
  const stub = env.ROOMS.get(env.ROOMS.idFromName(roomId));
  return stub.fetch(new Request(request, { headers }));
}

function inviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
