import Link from "next/link";
import { LogOut } from "lucide-react";
import { requireCtx } from "@/auth/session";
import { ROLE_LABELS } from "@/auth/permissions";
import { Nav } from "@/components/nav";
import { logout } from "@/app/actions";
import { withTenant } from "@/db/client";
import { institutions } from "@/db/schema";
import { eq } from "drizzle-orm";
import { reviewQueue } from "@/services/queries";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  const [inst] = await withTenant(ctx.institutionId, (tx) => tx.select().from(institutions).where(eq(institutions.id, ctx.institutionId)));
  const show: string[] = [];
  if (ctx.perms.has("loan.read")) show.push("portfolio", "review", "watchlist");
  if (ctx.perms.has("users.manage")) show.push("admin");
  if (ctx.perms.has("borrower.upload")) show.push("borrower");
  let reviewCount = 0;
  if (ctx.perms.has("loan.read")) {
    const q = await reviewQueue(ctx);
    reviewCount = q.approvals.filter((a) => a.requestedBy !== ctx.userId).length + q.drafts.length + q.mappings.length + q.inputs.length;
  }
  return (
    <div className="shell">
      <aside className="sidebar">
        <Link href="/" className="brand"><span className="brand-mark" aria-hidden="true">§</span>Covenant Desk</Link>
        <Nav show={show} counts={{ review: reviewCount }} />
        <div className="sidebar-foot">
          <div className="who">
            <strong>{ctx.name}</strong>
            <span className="muted">{ROLE_LABELS[ctx.role]}</span>
            <span className="muted">{inst?.name}</span>
          </div>
          {ctx.isDemo ? <span className="demo-note">Demo environment. Synthetic data only</span> : null}
          <form action={logout}>
            <button className="btn ghost sm" type="submit"><LogOut aria-hidden="true" />Sign out</button>
          </form>
        </div>
      </aside>
      <main className="main" id="main">{children}</main>
    </div>
  );
}
