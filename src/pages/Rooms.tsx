import { useEffect, useState } from "react";
import type { Room, User } from "../../shared/types.ts";
import { api } from "../api.ts";
import { Link, navigate } from "../router.tsx";

type RoomSummary = Pick<Room, "id" | "name" | "purpose" | "created_at">;

export function TopBar({ me, onSignedOut }: { me: User; onSignedOut: () => void }) {
  return (
    <div className="topbar">
      <Link to="/rooms" className="brand" style={{ textDecoration: "none", color: "inherit" }}>KREUU</Link>
      <div className="row">
        <span className="muted small">{me.display_name}</span>
        <button onClick={async () => { await api("/api/auth/logout", { method: "POST" }); onSignedOut(); navigate("/", true); }}>
          Sign out
        </button>
      </div>
    </div>
  );
}

export function Rooms({ me, onSignedOut }: { me: User; onSignedOut: () => void }) {
  const [rooms, setRooms] = useState<RoomSummary[] | null>(null);
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<{ create?: string; join?: string }>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ rooms: RoomSummary[] }>("/api/rooms").then((r) => setRooms(r.rooms)).catch(() => setRooms([]));
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { room } = await api<{ room: Room }>("/api/rooms", { body: { name, purpose } });
      navigate(`/rooms/${room.id}`);
    } catch (err) {
      setError({ create: (err as Error).message });
      setBusy(false);
    }
  }

  async function join(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { roomId } = await api<{ roomId: string }>("/api/rooms/join", { body: { code } });
      navigate(`/rooms/${roomId}`);
    } catch (err) {
      setError({ join: (err as Error).message });
      setBusy(false);
    }
  }

  return (
    <>
      <TopBar me={me} onSignedOut={onSignedOut} />
      <main className="page stack" style={{ gap: "1.5rem" }}>
        <section className="stack">
          <h2 style={{ margin: 0 }}>Your rooms</h2>
          {rooms === null ? (
            <p className="muted">Loading…</p>
          ) : rooms.length ? (
            <ul className="roomlist">
              {rooms.map((r) => (
                <li key={r.id}>
                  <Link to={`/rooms/${r.id}`}>
                    <strong>{r.name}</strong>
                    {r.purpose && <div className="muted small">{r.purpose}</div>}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No rooms yet. Create one or join with an invite code.</p>
          )}
        </section>
        <div className="grid2">
          <form className="card stack" style={{ maxWidth: "none" }} onSubmit={create}>
            <strong>New room</strong>
            <input placeholder="Room name, e.g. Q1 launch planning" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
            <textarea placeholder="Purpose (helps KREUU understand the context)" value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={500} rows={2} />
            {error.create && <p className="error small" style={{ margin: 0 }}>{error.create}</p>}
            <button className="primary" disabled={busy || !name.trim()}>Create room</button>
          </form>
          <form className="card stack" style={{ maxWidth: "none" }} onSubmit={join}>
            <strong>Join with an invite code</strong>
            <input placeholder="e.g. 3f9a1c22b0d4" value={code} onChange={(e) => setCode(e.target.value)} required />
            {error.join && <p className="error small" style={{ margin: 0 }}>{error.join}</p>}
            <button disabled={busy || !code.trim()}>Join room</button>
          </form>
        </div>
      </main>
    </>
  );
}
