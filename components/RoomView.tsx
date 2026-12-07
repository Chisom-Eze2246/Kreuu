"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { parseInvocation } from "@/lib/ai/commands";
import type { ActionItem, ChatMessage, Decision, DecisionStatus, Room } from "@/lib/supabase/types";
import { Markdown } from "./Markdown";

interface Member { id: string; display_name: string; role: string }

interface Props {
  me: string;
  room: Room;
  members: Member[];
  initialMessages: ChatMessage[];
  initialDecisions: Decision[];
  initialActions: ActionItem[];
}

type Row = { id: string };
function upsert<T extends Row>(list: T[], row: T): T[] {
  const i = list.findIndex((x) => x.id === row.id);
  if (i === -1) return [...list, row];
  const copy = list.slice();
  copy[i] = row;
  return copy;
}

export function RoomView({ me, room: initialRoom, members: initialMembers, initialMessages, initialDecisions, initialActions }: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [room, setRoom] = useState(initialRoom);
  const [members, setMembers] = useState(initialMembers);
  const [messages, setMessages] = useState(initialMessages);
  const [decisions, setDecisions] = useState(initialDecisions);
  const [actions, setActions] = useState(initialActions);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSide, setShowSide] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const names = useMemo(() => new Map(members.map((m) => [m.id, m.display_name])), [members]);
  const aiBusy = messages.some((m) => m.kind === "ai" && m.status === "streaming");

  // Live updates for messages (including KREUU's streaming edits), decisions, and action items.
  useEffect(() => {
    const filter = `room_id=eq.${room.id}`;
    const channel = supabase
      .channel(`room:${room.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "chat_messages", filter }, (p) => {
        if (p.eventType === "DELETE") setMessages((l) => l.filter((m) => m.id !== (p.old as Row).id));
        else setMessages((l) => upsert(l, p.new as ChatMessage));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "decisions", filter }, (p) => {
        if (p.eventType === "DELETE") setDecisions((l) => l.filter((d) => d.id !== (p.old as Row).id));
        else setDecisions((l) => upsert(l, p.new as Decision));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "action_items", filter }, (p) => {
        if (p.eventType === "DELETE") setActions((l) => l.filter((a) => a.id !== (p.old as Row).id));
        else setActions((l) => upsert(l, p.new as ActionItem));
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [supabase, room.id]);

  // Someone new posted: look up their name.
  useEffect(() => {
    const unknown = [...new Set(messages.map((m) => m.author_id).filter((id): id is string => !!id && !names.has(id)))];
    if (!unknown.length) return;
    supabase.from("profiles").select("id, display_name").in("id", unknown).then(({ data }) => {
      if (data?.length) setMembers((ms) => [...ms, ...data.map((p) => ({ ...p, role: "member" }))]);
    });
  }, [messages, names, supabase]);

  // Refresh the summary when KREUU finishes one.
  const lastSummaryDone = messages.findLast((m) => m.ai_mode === "summarize" && m.status === "done")?.id;
  useEffect(() => {
    if (!lastSummaryDone) return;
    supabase.from("rooms").select("*").eq("id", room.id).single().then(({ data }) => data && setRoom(data as Room));
  }, [lastSummaryDone, supabase, room.id]);

  const lastContent = messages.at(-1)?.content;
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, lastContent]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || sending) return;
    const invocation = parseInvocation(content);
    if (invocation && aiBusy) {
      setError("KREUU is still answering. Give it a moment.");
      return;
    }
    setSending(true);
    setError(null);
    const { data, error } = await supabase
      .from("chat_messages")
      .insert({ room_id: room.id, author_id: me, content })
      .select("*")
      .single();
    setSending(false);
    if (error) return setError(error.message);
    setDraft("");
    setMessages((l) => upsert(l, data as ChatMessage));

    if (invocation) {
      const res = await fetch(`/api/rooms/${room.id}/ai`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId: data.id }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error ?? "KREUU couldn't respond.");
      }
    }
  }

  async function setDecisionStatus(id: string, status: DecisionStatus) {
    setDecisions((l) => l.map((d) => (d.id === id ? { ...d, status } : d)));
    await supabase.from("decisions").update({ status }).eq("id", id);
  }
  async function toggleAction(item: ActionItem) {
    setActions((l) => l.map((a) => (a.id === item.id ? { ...a, done: !a.done } : a)));
    await supabase.from("action_items").update({ done: !item.done }).eq("id", item.id);
  }
  async function addDecision() {
    const title = window.prompt("Decision");
    if (!title?.trim()) return;
    await supabase.from("decisions").insert({ room_id: room.id, title: title.trim(), status: "agreed" });
  }
  async function addAction() {
    const description = window.prompt("Action item");
    if (!description?.trim()) return;
    const owner = window.prompt("Owner (optional)") || null;
    await supabase.from("action_items").insert({ room_id: room.id, description: description.trim(), owner_name: owner });
  }

  return (
    <div className={`room${showSide ? " show-side" : ""}`}>
      <div className="chat">
        <header>
          <div>
            <Link href="/rooms" className="muted small" style={{ textDecoration: "none" }}>← Rooms</Link>
            <div><strong>{room.name}</strong> <span className="muted small">· {members.length} people + KREUU</span></div>
          </div>
          <button onClick={() => setShowSide(true)} className="small">Tracker</button>
        </header>

        <div className="messages">
          {messages.map((m) => {
            if (m.kind === "system") return <div key={m.id} className="msg system">{m.content}</div>;
            const mine = m.author_id === me;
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

        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            send(draft);
          }}
        >
          <div className="chips">
            <button type="button" disabled={aiBusy || sending} onClick={() => send("/summarize")}>Summarize</button>
            <button type="button" disabled={aiBusy || sending} onClick={() => setDraft("/brainstorm ")}>Brainstorm…</button>
            <button type="button" disabled={aiBusy || sending} onClick={() => send("/decisions")}>Track decisions</button>
            <button type="button" onClick={() => setDraft((d) => (d.includes("@kreuu") ? d : `@kreuu ${d}`))}>@kreuu</button>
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
              placeholder="Message the room — mention @kreuu to bring in the AI"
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
          <h3>Invite</h3>
          <div className="small">Share this code: <code>{room.invite_code}</code></div>
          {room.purpose && <p className="muted small" style={{ marginBottom: 0 }}>{room.purpose}</p>}
        </section>

        <section>
          <h3>Summary</h3>
          {room.summary ? (
            <div className="summary">
              <Markdown text={room.summary} />
              {room.summary_updated_at && (
                <div className="muted small">Updated {new Date(room.summary_updated_at).toLocaleString()}</div>
              )}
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
                    <select value={d.status} onChange={(e) => setDecisionStatus(d.id, e.target.value as DecisionStatus)} aria-label="Decision status">
                      <option value="proposed">proposed</option>
                      <option value="agreed">agreed</option>
                      <option value="rejected">rejected</option>
                      <option value="superseded">superseded</option>
                    </select>
                  </div>
                  <div className="title">{d.title}</div>
                  {d.rationale && <div className="muted small">{d.rationale}</div>}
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
                      {(a.owner_name || a.due) && (
                        <span className="muted small"> — {[a.owner_name, a.due].filter(Boolean).join(", ")}</span>
                      )}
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
