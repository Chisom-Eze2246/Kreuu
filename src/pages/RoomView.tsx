import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseInvocation } from "../../shared/commands.ts";
import type { ActionItem, AiUsage, ChatMessage, Decision, DecisionStatus, Member, Room, RoomEvent, RoomState, User } from "../../shared/types.ts";
import { api } from "../api.ts";
import { Markdown } from "../components/Markdown.tsx";
import { Link } from "../router.tsx";

type Row = { id: string };
function upsert<T extends Row>(list: T[], row: T): T[] {
  const i = list.findIndex((x) => x.id === row.id);
  if (i === -1) return [...list, row];
  const copy = list.slice();
  copy[i] = row;
  return copy;
}

export function RoomView({ me, roomId }: { me: User; roomId: string }) {
  const [room, setRoom] = useState<Room | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [actions, setActions] = useState<ActionItem[]>([]);
  const [online, setOnline] = useState<string[]>([]);
  const [myRole, setMyRole] = useState<Member["role"]>("member");
  const [aiUsage, setAiUsage] = useState<AiUsage | null>(null);
  const [connected, setConnected] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSide, setShowSide] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const base = `/api/rooms/${roomId}`;
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.display_name])), [members]);
  const aiBusy = messages.some((m) => m.kind === "ai" && m.status === "streaming");
  const aiOff = room ? !room.ai_enabled : false;
  const aiLimitReached = !!aiUsage && aiUsage.today >= aiUsage.limit;
  const aiUnavailable = aiBusy || aiOff || aiLimitReached;

  const loadState = useCallback(async () => {
    try {
      const s = await api<RoomState>(`${base}/state`);
      setRoom(s.room);
      setMyRole(s.myRole);
      setAiUsage(s.aiUsage);
      setMembers(s.members);
      setMessages(s.messages);
      setDecisions(s.decisions);
      setActions(s.actionItems);
    } catch {
      setNotFound(true);
    }
  }, [base]);

  // Live connection to the room. Reconnects with backoff and reloads state
  // after a reconnect so nothing sent while offline is missed.
  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let attempt = 0;
    let ping: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const apply = (e: RoomEvent) => {
      switch (e.type) {
        case "message": return setMessages((l) => upsert(l, e.message));
        case "message_deleted": return setMessages((l) => l.filter((m) => m.id !== e.id));
        case "decision": return setDecisions((l) => upsert(l, e.decision));
        case "action_item": return setActions((l) => upsert(l, e.actionItem));
        case "room": return setRoom(e.room);
        case "member": return setMembers((l) => upsert(l, e.member));
        case "presence": return setOnline(e.online);
        case "ai_usage": return setAiUsage(e.aiUsage);
      }
    };

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}${base}/ws`);
      ws.onopen = () => {
        setConnected(true);
        if (attempt > 0) loadState();
        attempt = 0;
        ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 30_000);
      };
      ws.onmessage = (ev) => {
        if (ev.data === "pong") return;
        apply(JSON.parse(ev.data as string) as RoomEvent);
      };
      ws.onclose = () => {
        setConnected(false);
        clearInterval(ping);
        if (closed) return;
        attempt++;
        retry = setTimeout(connect, Math.min(1000 * 2 ** attempt, 15_000));
      };
    };

    loadState().then(connect);
    return () => {
      closed = true;
      clearInterval(ping);
      clearTimeout(retry);
      ws?.close();
    };
  }, [base, loadState]);

  const lastContent = messages.at(-1)?.content;
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, lastContent]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || sending) return;
    if (parseInvocation(content)) {
      if (aiBusy) return setError("KREUU is still answering. Give it a moment.");
      if (aiOff) return setError("KREUU is switched off in this room.");
      if (aiLimitReached) return setError("KREUU has reached this room's daily limit. It resets at midnight UTC.");
    }
    setSending(true);
    setError(null);
    try {
      const { message } = await api<{ message: ChatMessage }>(`${base}/messages`, { body: { content } });
      setMessages((l) => upsert(l, message));
      setDraft("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function mutate(path: string, method: string, body: unknown) {
    try {
      await api(`${base}/${path}`, { method, body });
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const setDecisionStatus = (d: Decision, status: DecisionStatus) => {
    setDecisions((l) => upsert(l, { ...d, status }));
    mutate(`decisions/${d.id}`, "PATCH", { status });
  };
  const setDecisionOwner = (d: Decision) => {
    const owner = window.prompt("Who owns this decision?", d.owner ?? "");
    if (owner === null) return;
    setDecisions((l) => upsert(l, { ...d, owner: owner.trim() || null }));
    mutate(`decisions/${d.id}`, "PATCH", { owner });
  };
  const toggleAction = (a: ActionItem) => {
    setActions((l) => upsert(l, { ...a, done: !a.done }));
    mutate(`actions/${a.id}`, "PATCH", { done: !a.done });
  };
  const addDecision = () => {
    const title = window.prompt("Decision");
    if (title?.trim()) mutate("decisions", "POST", { title, status: "agreed" });
  };
  const addAction = () => {
    const description = window.prompt("Action item");
    if (!description?.trim()) return;
    const owner_name = window.prompt("Owner (optional)") ?? "";
    mutate("actions", "POST", { description, owner_name });
  };

  if (notFound) {
    return (
      <div className="center stack">
        <p>This room doesn't exist or you're not a member.</p>
        <Link to="/rooms">Back to your rooms</Link>
      </div>
    );
  }
  if (!room) return <div className="center muted">Loading room…</div>;

  return (
    <div className={`room${showSide ? " show-side" : ""}`}>
      <div className="chat">
        <header>
          <div>
            <Link to="/rooms" className="muted small" style={{ textDecoration: "none" }}>← Rooms</Link>
            <div>
              <strong>{room.name}</strong>{" "}
              <span className="muted small">· {online.length} online of {members.length} + KREUU</span>
              {!connected && <span className="conn"> · reconnecting…</span>}
            </div>
          </div>
          <button onClick={() => setShowSide(true)} className="small">Tracker</button>
        </header>

        <div className="messages">
          {messages.map((m) => {
            if (m.kind === "system") return <div key={m.id} className="msg system">{m.content}</div>;
            const mine = m.author_id === me.id;
            const who = m.kind === "ai" ? "KREUU" : (m.author_id && names.get(m.author_id)) || "Someone";
            return (
              <div key={m.id} className={`msg${mine ? " mine" : ""}${m.kind === "ai" ? " ai" : ""}${m.status === "error" ? " error" : ""}`}>
                <div className="meta">
                  {who} · {new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  {m.ai_mode && m.ai_mode !== "reply" ? ` · ${m.ai_mode}` : ""}
                </div>
                <div className={`body${m.status === "streaming" ? " typing" : ""}`}>
                  {m.content ? <Markdown text={m.content} /> : <span className="muted">thinking…</span>}
                </div>
              </div>
            );
          })}
          <div ref={bottom} />
        </div>

        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
          <div className="chips">
            <button type="button" disabled={aiUnavailable || sending} onClick={() => send("/summarize")}>Summarize</button>
            <button type="button" disabled={aiUnavailable || sending} onClick={() => setDraft("/brainstorm ")}>Brainstorm…</button>
            <button type="button" disabled={aiUnavailable || sending} onClick={() => send("/decisions")}>Track decisions</button>
            <button type="button" disabled={aiOff} onClick={() => setDraft((d) => (d.includes("@kreuu") ? d : `@kreuu ${d}`))}>@kreuu</button>
            {aiOff && <span className="muted small">KREUU is off in this room</span>}
            {!aiOff && aiLimitReached && <span className="muted small">KREUU's daily limit reached</span>}
          </div>
          <div className="row">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(draft);
                }
              }}
              placeholder={aiOff ? "Message the room" : "Message the room — mention @kreuu to bring in the AI"}
              rows={1}
              maxLength={20000}
            />
            <button className="primary" disabled={sending || !draft.trim()}>Send</button>
          </div>
          {error && <span className="error small">{error}</span>}
        </form>
      </div>

      <aside className="side">
        <section className="row" style={{ justifyContent: "space-between" }}>
          <strong>Team tracker</strong>
          <button className="small" onClick={() => setShowSide(false)} style={{ display: showSide ? undefined : "none" }}>Back to chat</button>
        </section>

        <section className="invite">
          <h3>People</h3>
          <div className="people">
            {members.map((m) => (
              <span key={m.id} className={online.includes(m.id) ? "" : "off"}>
                {online.includes(m.id) && <i className="dot" />}{m.display_name}
              </span>
            ))}
          </div>
          <div className="small" style={{ marginTop: "0.75rem" }}>Invite code: <code>{room.invite_code}</code></div>
          {room.purpose && <p className="muted small" style={{ marginBottom: 0 }}>{room.purpose}</p>}
        </section>

        <AiSettings
          room={room}
          isOwner={myRole === "owner"}
          usage={aiUsage}
          onSave={(patch) => {
            setRoom((r) => (r ? { ...r, ...patch } : r));
            return mutate("settings", "PATCH", patch);
          }}
        />

        <section>
          <h3>Summary</h3>
          {room.summary ? (
            <div className="summary">
              <Markdown text={room.summary} />
              {room.summary_updated_at && <div className="muted small">Updated {new Date(room.summary_updated_at).toLocaleString()}</div>}
            </div>
          ) : (
            <p className="muted small" style={{ margin: 0 }}>No summary yet. Use /summarize.</p>
          )}
        </section>

        <section>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3>Decisions</h3>
            <button className="small" onClick={addDecision}>+ Add</button>
          </div>
          {decisions.length ? (
            <ul className="tracker">
              {decisions.map((d) => (
                <li key={d.id}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span className={`badge ${d.status}`}>{d.status}</span>
                    <select value={d.status} onChange={(e) => setDecisionStatus(d, e.target.value as DecisionStatus)} aria-label="Decision status">
                      <option value="proposed">proposed</option>
                      <option value="agreed">agreed</option>
                      <option value="rejected">rejected</option>
                      <option value="superseded">superseded</option>
                    </select>
                  </div>
                  <div className="title">{d.title}</div>
                  {d.rationale && <div className="muted small">{d.rationale}</div>}
                  <button className="linkish small" onClick={() => setDecisionOwner(d)}>
                    {d.owner ? `Owner: ${d.owner}` : "Set owner"}
                  </button>
                  {d.created_by_ai && <div className="muted small">captured by KREUU</div>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small" style={{ margin: 0 }}>Nothing tracked yet. Use /decisions.</p>
          )}
        </section>

        <section>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3>Action items</h3>
            <button className="small" onClick={addAction}>+ Add</button>
          </div>
          {actions.length ? (
            <ul className="tracker">
              {actions.map((a) => (
                <li key={a.id}>
                  <label className="row" style={{ alignItems: "flex-start" }}>
                    <input type="checkbox" checked={a.done} onChange={() => toggleAction(a)} style={{ width: "auto", marginTop: 3 }} />
                    <span className={a.done ? "done" : ""}>
                      {a.description}
                      {(a.owner_name || a.due) && <span className="muted small"> — {[a.owner_name, a.due].filter(Boolean).join(", ")}</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small" style={{ margin: 0 }}>No action items yet.</p>
          )}
        </section>
      </aside>
    </div>
  );
}

function AiSettings({
  room,
  isOwner,
  usage,
  onSave,
}: {
  room: Room;
  isOwner: boolean;
  usage: AiUsage | null;
  onSave: (patch: Partial<Pick<Room, "ai_enabled" | "ai_instructions" | "daily_ai_limit">>) => Promise<void>;
}) {
  const [instructions, setInstructions] = useState(room.ai_instructions);
  const [limit, setLimit] = useState(String(room.daily_ai_limit));
  const [saved, setSaved] = useState(false);
  useEffect(() => setInstructions(room.ai_instructions), [room.ai_instructions]);
  useEffect(() => setLimit(String(room.daily_ai_limit)), [room.daily_ai_limit]);

  const dirty = instructions !== room.ai_instructions || limit !== String(room.daily_ai_limit);
  const usageLine = usage && (
    <div className="muted small">AI replies today: {usage.today} / {usage.limit}</div>
  );

  if (!isOwner) {
    return (
      <section>
        <h3>KREUU</h3>
        <div className="small">{room.ai_enabled ? "On in this room" : "Switched off by the room owner"}</div>
        {room.ai_instructions && <p className="muted small" style={{ margin: "0.4rem 0" }}>Instructions: {room.ai_instructions}</p>}
        {usageLine}
      </section>
    );
  }

  return (
    <section className="stack" style={{ gap: "0.5rem" }}>
      <h3 style={{ margin: 0 }}>KREUU settings</h3>
      <label className="row small">
        <input type="checkbox" checked={room.ai_enabled} style={{ width: "auto" }}
          onChange={(e) => onSave({ ai_enabled: e.target.checked })} />
        KREUU can answer in this room
      </label>
      <textarea
        rows={3}
        maxLength={2000}
        placeholder="Instructions for KREUU here, e.g. “Act as our product strategist. Be blunt. Focus on the Q1 launch.”"
        value={instructions}
        onChange={(e) => { setInstructions(e.target.value); setSaved(false); }}
      />
      <label className="row small">
        Daily reply limit
        <input type="number" min={0} max={1000} value={limit} onChange={(e) => { setLimit(e.target.value); setSaved(false); }} style={{ width: 90 }} />
      </label>
      <div className="row">
        <button className="small" disabled={!dirty}
          onClick={async () => { await onSave({ ai_instructions: instructions, daily_ai_limit: Number(limit) || 0 }); setSaved(true); }}>
          Save
        </button>
        {saved && !dirty && <span className="muted small">Saved</span>}
      </div>
      {usageLine}
    </section>
  );
}
