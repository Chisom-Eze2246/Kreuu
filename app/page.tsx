import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export default async function Home() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) redirect("/rooms");

  return (
    <main className="center">
      <div className="card stack" style={{ maxWidth: 560 }}>
        <div className="brand" style={{ fontSize: "2rem" }}>KREUU</div>
        <p style={{ fontSize: "1.1rem", margin: 0 }}>
          Group chat with an AI teammate in the room.
        </p>
        <ul className="muted" style={{ margin: 0, paddingLeft: "1.2rem", lineHeight: 1.7 }}>
          <li>Mention <b>@kreuu</b> and it answers with the whole conversation in mind.</li>
          <li><b>/brainstorm</b> to generate ideas that build on what the team already said.</li>
          <li><b>/summarize</b> to catch up anyone who missed the thread.</li>
          <li><b>/decisions</b> to capture decisions and action items in a shared tracker.</li>
        </ul>
        <div className="row">
          <Link href="/login"><button className="primary">Get started</button></Link>
        </div>
      </div>
    </main>
  );
}
