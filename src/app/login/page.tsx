import { asc, eq } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { institutions, users } from "@/db/schema";
import { ROLE_LABELS } from "@/auth/permissions";
import { demoModeEnabled } from "@/auth/session";
import { demoLogin } from "@/app/actions";
import { Notices, type SP } from "@/components/notices";
import { ChevronRight, Lock } from "lucide-react";

export const dynamic = "force-dynamic";

const ROLE_ORDER = ["credit_analyst", "credit_approver", "auditor", "institution_admin", "borrower_contributor"];
const ROLE_NOTE: Record<string, string> = {
  credit_analyst: "Reviews extractions, enters inputs, proposes findings",
  credit_approver: "Independently approves activations, waivers, overrides and breaches",
  auditor: "Read-only, with audit export",
  institution_admin: "Users, roles, access and settings; no loan documents",
  borrower_contributor: "Uploads requested documents for one loan",
};

async function demoPeople() {
  if (!demoModeEnabled() || !(process.env.DATABASE_URL || process.env.POSTGRES_URL)) return null;
  try {
    return await systemDb().select({ id: users.id, name: users.name, role: users.role, inst: institutions.name, slug: institutions.slug })
      .from(users).innerJoin(institutions, eq(institutions.id, users.institutionId))
      .where(eq(institutions.isDemo, true)).orderBy(asc(institutions.name), asc(users.name));
  } catch {
    return [];
  }
}

export default async function LoginPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const people = await demoPeople();
  const byInst = new Map<string, NonNullable<typeof people>>();
  for (const p of people ?? []) byInst.set(p.inst, [...(byInst.get(p.inst) ?? []), p]);
  return (
    <div className="login">
      <section className="login-side">
        <div className="brand"><span className="brand-mark" aria-hidden="true">§</span>Covenant Desk</div>
        <div>
          <h1>Covenant registers your credit team can trace to the signed page</h1>
          <p>Extract covenants from loan agreements, approve them with a second set of eyes, test compliance from approved figures and keep the evidence for every result.</p>
        </div>
        <p className="muted" style={{ fontSize: 13 }}>Every figure, borrower and document in this environment is synthetic.</p>
      </section>
      <section className="login-main">
        <Notices sp={sp} />
        <div className="card card-pad stack-12">
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 500 }}>Sign in with your institution</h2>
          <form action="/api/auth/oidc/start" method="get" className="row">
            <input className="input" name="institution" placeholder="Institution ID" aria-label="Institution ID" required style={{ flex: 1 }} />
            <button className="btn" type="submit"><Lock aria-hidden="true" />Continue with SSO</button>
          </form>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>Uses your institution&apos;s OpenID Connect provider. MFA is enforced there.</p>
        </div>
        {people === null ? (
          <p className="muted">Demo sign-in is off in this environment.</p>
        ) : people.length === 0 ? (
          <div className="card empty"><strong>No demo data yet</strong>Connect the database and redeploy with DEMO_MODE=true to load the synthetic loans.</div>
        ) : (
          [...byInst.entries()].map(([inst, list]) => (
            <div key={inst} className="stack-8">
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 500 }}>Demo accounts · {inst}</h2>
              {[...list].sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role)).map((p) => (
                <form key={p.id} action={demoLogin}>
                  <input type="hidden" name="userId" value={p.id} />
                  <button className="persona" type="submit">
                    <span><strong>{p.name}</strong><span className="muted">{ROLE_LABELS[p.role]}. {ROLE_NOTE[p.role]}</span></span>
                    <ChevronRight aria-hidden="true" width={16} height={16} />
                  </button>
                </form>
              ))}
            </div>
          ))
        )}
      </section>
    </div>
  );
}
