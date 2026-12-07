import { useCallback, useEffect, useState } from "react";
import type { User } from "../shared/types.ts";
import { api } from "./api.ts";
import { navigate, usePath } from "./router.tsx";
import { Landing } from "./pages/Landing.tsx";
import { Login } from "./pages/Login.tsx";
import { Rooms } from "./pages/Rooms.tsx";
import { RoomView } from "./pages/RoomView.tsx";

export function App() {
  const path = usePath();
  const [user, setUser] = useState<User | null | undefined>(undefined);

  const refreshUser = useCallback(async () => {
    const { user } = await api<{ user: User | null }>("/api/me");
    setUser(user);
  }, []);
  useEffect(() => {
    refreshUser().catch(() => setUser(null));
  }, [refreshUser]);

  const roomMatch = /^\/rooms\/([0-9a-f-]{36})$/.exec(path);
  const needsAuth = path.startsWith("/rooms");

  useEffect(() => {
    if (user === null && needsAuth) navigate(`/login?next=${encodeURIComponent(path)}`, true);
    if (user && (path === "/" || path === "/login")) navigate("/rooms", true);
  }, [user, needsAuth, path]);

  if (user === undefined) return <div className="center muted">Loading…</div>;

  if (path === "/login") return <Login onSignedIn={refreshUser} />;
  if (user && roomMatch) return <RoomView key={roomMatch[1]} me={user} roomId={roomMatch[1]} />;
  if (user && path === "/rooms") return <Rooms me={user} onSignedOut={() => setUser(null)} />;
  if (!user) return <Landing />;
  return <div className="center muted">Not found</div>;
}
