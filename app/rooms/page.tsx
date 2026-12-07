import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { TopBar } from "@/components/TopBar";
import { CreateRoomForm, JoinRoomForm } from "@/components/RoomForms";

export default async function RoomsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [{ data: profile }, { data: rooms }] = await Promise.all([
    supabase.from("profiles").select("display_name").eq("id", user.id).single(),
    supabase.from("rooms").select("id, name, purpose, created_at").order("created_at", { ascending: false }),
  ]);

  return (
    <>
      <TopBar name={profile?.display_name ?? user.email ?? ""} />
      <main className="page stack" style={{ gap: "1.5rem" }}>
        <section className="stack">
          <h2 style={{ margin: 0 }}>Your rooms</h2>
          {rooms?.length ? (
            <ul className="roomlist">
              {rooms.map((r) => (
                <li key={r.id}>
                  <Link href={`/rooms/${r.id}`}>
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
          <CreateRoomForm />
          <JoinRoomForm />
        </div>
      </main>
    </>
  );
}
