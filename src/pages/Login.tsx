import { useState } from "react";
import { api } from "../api.ts";
import { navigate } from "../router.tsx";

export function Login({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "signin") await api("/api/auth/login", { body: { email, password } });
      else await api("/api/auth/signup", { body: { email, password, display_name: name } });
      await onSignedIn();
      const next = new URLSearchParams(location.search).get("next");
      navigate(next?.startsWith("/rooms") ? next : "/rooms", true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center">
      <form className="card stack" onSubmit={submit}>
        <div className="brand" style={{ fontSize: "1.5rem" }}>KREUU</div>
        <p className="muted" style={{ margin: 0 }}>{mode === "signin" ? "Sign in to your rooms" : "Create your account"}</p>
        {mode === "signup" && (
          <input placeholder="Display name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
        )}
        <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        <input type="password" placeholder={mode === "signup" ? "Password (8+ characters)" : "Password"} value={password}
          onChange={(e) => setPassword(e.target.value)} required minLength={mode === "signup" ? 8 : 1}
          autoComplete={mode === "signin" ? "current-password" : "new-password"} />
        {error && <p className="error small" style={{ margin: 0 }}>{error}</p>}
        <button className="primary" disabled={busy}>{busy ? "…" : mode === "signin" ? "Sign in" : "Sign up"}</button>
        <button type="button" onClick={() => { setMode(mode === "signin" ? "signup" : "signin"); setError(null); }}>
          {mode === "signin" ? "New here? Create an account" : "Have an account? Sign in"}
        </button>
      </form>
    </main>
  );
}
