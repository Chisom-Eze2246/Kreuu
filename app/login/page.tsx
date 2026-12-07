"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next") || "/rooms";
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const supabase = createClient();
    const result =
      mode === "signin"
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password, options: { data: { display_name: name.trim() } } });
    setBusy(false);
    if (result.error) return setError(result.error.message);
    if (mode === "signup" && !result.data.session) {
      return setNotice("Check your email to confirm your account, then sign in.");
    }
    router.replace(next.startsWith("/") ? next : "/rooms");
    router.refresh();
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
        <input type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6}
          autoComplete={mode === "signin" ? "current-password" : "new-password"} />
        {error && <p className="error small" style={{ margin: 0 }}>{error}</p>}
        {notice && <p className="small" style={{ margin: 0 }}>{notice}</p>}
        <button className="primary" disabled={busy}>{busy ? "…" : mode === "signin" ? "Sign in" : "Sign up"}</button>
        <button type="button" onClick={() => setMode(mode === "signin" ? "signup" : "signin")}>
          {mode === "signin" ? "New here? Create an account" : "Have an account? Sign in"}
        </button>
      </form>
    </main>
  );
}
