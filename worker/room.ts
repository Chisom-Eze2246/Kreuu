import { DurableObject } from "cloudflare:workers";
import { parseInvocation } from "../shared/commands.ts";
import type { ActionItem, ChatMessage, Decision, DecisionStatus, Member, RoomEvent } from "../shared/types.ts";
import { runTurn } from "./ai.ts";
import { getActionItem, getDecision, insertMessage, loadRoomState, toActionItem, toDecision } from "./db.ts";
import type { Env } from "./env.ts";
import { HttpError, json, newId, now, readJson, str } from "./http.ts";

/** Who is calling. Set by the Worker after it has checked the session and membership. */
export interface Caller {
  roomId: string;
  userId: string;
  displayName: string;
}
export const CALLER_HEADER = "X-Kreuu-Caller";

const DECISION_STATUSES: DecisionStatus[] = ["proposed", "agreed", "rejected", "superseded"];

/**
 * One instance per room. It owns the room's WebSockets, so every write that
 * goes through it is broadcast to everyone in the room instantly, and it runs
 * at most one KREUU turn at a time.
 */
export class RoomHub extends DurableObject<Env> {
  private aiBusy = false;

  async fetch(request: Request): Promise<Response> {
    const caller = JSON.parse(request.headers.get(CALLER_HEADER) ?? "null") as Caller | null;
    if (!caller) return json({ error: "Forbidden" }, { status: 403 });

    try {
      return await this.route(request, caller);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, { status: err.status });
      console.error("[kreuu] room error", err);
      return json({ error: "Internal error" }, { status: 500 });
    }
  }

  private async route(request: Request, caller: Caller): Promise<Response> {
    const url = new URL(request.url);
    // Path after /api/rooms/:id
    const rest = url.pathname.split("/").slice(4);
    const [resource, id] = rest;
    const method = request.method;
    const db = this.env.DB;

    if (resource === "ws" && request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], [caller.userId]);
      this.broadcastPresence();
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (resource === "state" && method === "GET") {
      const state = await loadRoomState(db, caller.roomId);
      if (!state) throw new HttpError(404, "Room not found");
      return json({ ...state, aiBusy: this.aiBusy });
    }

    if (resource === "member-joined" && method === "POST") {
      const member = await readJson<Member>(request);
      this.broadcast({ type: "member", member });
      return json({ ok: true });
    }

    if (resource === "messages" && method === "POST") {
      const body = await readJson(request);
      const content = str(body.content, "Message", { max: 20000 });
      const invocation = parseInvocation(content);
      if (invocation && this.aiBusy) throw new HttpError(409, "KREUU is still answering. Give it a moment.");

      const message: ChatMessage = {
        id: newId(), room_id: caller.roomId, author_id: caller.userId, kind: "user",
        content, status: "done", ai_mode: null, created_at: now(),
      };
      await insertMessage(db, message);
      this.broadcast({ type: "message", message });

      if (invocation) {
        this.aiBusy = true;
        this.ctx.waitUntil(
          runTurn({
            env: this.env,
            roomId: caller.roomId,
            mode: invocation.mode,
            prompt: invocation.prompt,
            invokedBy: caller.displayName,
            triggerMessageId: message.id,
            broadcast: (e) => this.broadcast(e),
          }).finally(() => {
            this.aiBusy = false;
          }),
        );
      }
      return json({ message, invokedAi: !!invocation });
    }

    if (resource === "messages" && id && method === "DELETE") {
      const res = await db.prepare("DELETE FROM chat_messages WHERE id = ? AND room_id = ? AND author_id = ?")
        .bind(id, caller.roomId, caller.userId).run();
      if (!res.meta.changes) throw new HttpError(404, "Message not found");
      this.broadcast({ type: "message_deleted", id });
      return json({ ok: true });
    }

    if (resource === "decisions" && !id && method === "POST") {
      const body = await readJson(request);
      const t = now();
      const status = DECISION_STATUSES.includes(body.status as DecisionStatus) ? (body.status as DecisionStatus) : "agreed";
      const row = {
        id: newId(), room_id: caller.roomId, title: str(body.title, "Title", { max: 300 }),
        rationale: typeof body.rationale === "string" ? body.rationale.slice(0, 1000) : "",
        status, source_message_id: null, created_by_ai: 0, created_at: t, updated_at: t,
      };
      await db.prepare(
        `INSERT INTO decisions (id, room_id, title, rationale, status, source_message_id, created_by_ai, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(row.id, row.room_id, row.title, row.rationale, row.status, row.source_message_id, row.created_by_ai, row.created_at, row.updated_at).run();
      const decision = toDecision(row);
      this.broadcast({ type: "decision", decision });
      return json({ decision });
    }

    if (resource === "decisions" && id && method === "PATCH") {
      const body = await readJson(request);
      const existing = await getDecision(db, id, caller.roomId);
      if (!existing) throw new HttpError(404, "Decision not found");
      const status = body.status as DecisionStatus;
      if (!DECISION_STATUSES.includes(status)) throw new HttpError(400, "Invalid status");
      const decision: Decision = { ...existing, status, updated_at: now() };
      await db.prepare("UPDATE decisions SET status = ?, updated_at = ? WHERE id = ?").bind(status, decision.updated_at, id).run();
      this.broadcast({ type: "decision", decision });
      return json({ decision });
    }

    if (resource === "actions" && !id && method === "POST") {
      const body = await readJson(request);
      const row = {
        id: newId(), room_id: caller.roomId, description: str(body.description, "Description", { max: 500 }),
        owner_name: typeof body.owner_name === "string" && body.owner_name.trim() ? body.owner_name.trim().slice(0, 80) : null,
        due: typeof body.due === "string" && body.due.trim() ? body.due.trim().slice(0, 80) : null,
        done: 0, decision_id: null, created_by_ai: 0, created_at: now(),
      };
      await db.prepare(
        `INSERT INTO action_items (id, room_id, description, owner_name, due, done, decision_id, created_by_ai, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(row.id, row.room_id, row.description, row.owner_name, row.due, row.done, row.decision_id, row.created_by_ai, row.created_at).run();
      const actionItem = toActionItem(row);
      this.broadcast({ type: "action_item", actionItem });
      return json({ actionItem });
    }

    if (resource === "actions" && id && method === "PATCH") {
      const body = await readJson(request);
      const existing = await getActionItem(db, id, caller.roomId);
      if (!existing) throw new HttpError(404, "Action item not found");
      const actionItem: ActionItem = { ...existing, done: !!body.done };
      await db.prepare("UPDATE action_items SET done = ? WHERE id = ?").bind(actionItem.done ? 1 : 0, id).run();
      this.broadcast({ type: "action_item", actionItem });
      return json({ actionItem });
    }

    throw new HttpError(404, "Not found");
  }

  // Clients only send keep-alive pings; all writes go through HTTP.
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") ws.send("pong");
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // already closed
    }
    this.broadcastPresence(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcastPresence(ws);
  }

  private broadcast(event: RoomEvent, exclude?: WebSocket): void {
    const data = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(data);
      } catch {
        // Socket is closing; webSocketClose will clean up.
      }
    }
  }

  private broadcastPresence(closing?: WebSocket): void {
    const online = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws !== closing) for (const tag of this.ctx.getTags(ws)) online.add(tag);
    }
    this.broadcast({ type: "presence", online: [...online] }, closing);
  }
}
