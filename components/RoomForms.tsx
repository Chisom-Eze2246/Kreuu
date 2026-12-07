"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export function CreateRoomForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { data, error } = await createClient().rpc("create_room", { p_name: name.trim(), p_purpose: purpose.trim() });
    setBusy(false);
    if (error) return setError(error.message);
    router.push(`/rooms/${data.id}`);
  }

  return (
    <form className="card stack" style={{ maxWidth: "none" }} onSubmit={submit}>
      <strong>New room</strong>
      <input placeholder="Room name, e.g. Q1 launch planning" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
      <textarea placeholder="Purpose (helps KREUU understand the context)" value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={500} rows={2} />
      {error && <p className="error small" style={{ margin: 0 }}>{error}</p>}
      <button className="primary" disabled={busy || !name.trim()}>Create room</button>
    </form>
  );
}

export function JoinRoomForm() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { data, error } = await createClient().rpc("join_room", { p_invite_code: code.trim() });
    setBusy(false);
    if (error) return setError(error.message);
    router.push(`/rooms/${data}`);
  }

  return (
    <form className="card stack" style={{ maxWidth: "none" }} onSubmit={submit}>
      <strong>Join with an invite code</strong>
      <input placeholder="e.g. 3f9a1c22b0d4" value={code} onChange={(e) => setCode(e.target.value)} required />
      {error && <p className="error small" style={{ margin: 0 }}>{error}</p>}
      <button disabled={busy || !code.trim()}>Join room</button>
    </form>
  );
}
