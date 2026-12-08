import Link from "next/link";

export default function NotFound() {
  return (
    <main className="main" style={{ margin: "64px auto" }}>
      <div className="card empty"><strong>Page not found</strong><p style={{ margin: "4px 0 16px" }}>Check the address, or start from the portfolio.</p><Link className="btn" href="/">Go to Covenant Desk</Link></div>
    </main>
  );
}
