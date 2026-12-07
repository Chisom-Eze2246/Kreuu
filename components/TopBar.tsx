import Link from "next/link";

export function TopBar({ name }: { name: string }) {
  return (
    <div className="topbar">
      <Link href="/rooms" className="brand" style={{ textDecoration: "none", color: "inherit" }}>KREUU</Link>
      <form action="/auth/signout" method="post" className="row">
        <span className="muted small">{name}</span>
        <button>Sign out</button>
      </form>
    </div>
  );
}
