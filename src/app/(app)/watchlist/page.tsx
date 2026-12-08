import Link from "next/link";
import { requireCtx } from "@/auth/session";
import { listAlerts } from "@/services/alerts";
import { portfolioRows } from "@/services/queries";
import { withTenant } from "@/db/client";
import { users } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { Notices, one, type SP } from "@/components/notices";
import { SOURCE_LABELS, cap, formatDate } from "@/components/format";
import { alertAction, pollFeedsAction, cikAction } from "@/app/actions";
import { RefreshCw } from "lucide-react";

export const dynamic = "force-dynamic";

const STATUSES = ["open", "assigned", "escalated", "dismissed", "all"] as const;

export default async function WatchlistPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const ctx = await requireCtx();
  const status = (STATUSES as readonly string[]).includes(one(sp.status) ?? "") ? one(sp.status)! : "open";
  const all = await listAlerts(ctx, { status: "all" });
  const rows = status === "all" ? all : all.filter((r) => (status === "open" ? ["open", "assigned"].includes(r.alert.status) : r.alert.status === status));
  const groups = new Map<string, typeof rows>();
  for (const r of rows) groups.set(r.alert.groupKey, [...(groups.get(r.alert.groupKey) ?? []), r]);
  const loans = await portfolioRows(ctx);
  const noCoverage = loans.filter((l) => l.borrower.publicFeed === "none");
  const people = await withTenant(ctx.institutionId, (tx) => tx.select({ id: users.id, name: users.name, role: users.role }).from(users)
    .where(inArray(users.role, ["credit_analyst", "credit_approver"])));
  const selected = one(sp.alert);
  const back = `/watchlist?status=${status}`;

  return (
    <>
      <div className="page-head">
        <div><h1>Watchlist</h1><p>Public-source signals for borrowers with confirmed identifiers. Signals never change covenant status on their own.</p></div>
        {ctx.perms.has("alert.manage") ? (
          <form action={pollFeedsAction}><input type="hidden" name="back" value={back} /><button className="btn" type="submit"><RefreshCw aria-hidden="true" />Check sources now</button></form>
        ) : null}
      </div>
      <Notices sp={sp} />
      <nav className="tabs" aria-label="Alert status">
        {STATUSES.map((s) => (
          <Link key={s} href={`/watchlist?status=${s}`} aria-current={status === s ? "page" : undefined}>
            {s === "open" ? "Open" : s === "all" ? "All" : s[0].toUpperCase() + s.slice(1)}
            <span className="count">{s === "all" ? all.length : all.filter((r) => (s === "open" ? ["open", "assigned"].includes(r.alert.status) : r.alert.status === s)).length}</span>
          </Link>
        ))}
      </nav>
      {!rows.length ? <div className="card empty"><strong>No alerts here</strong>Nothing in this view. Borrowers without public coverage are listed below.</div> : null}
      <div className="stack-12">
        {[...groups.values()].map((g) => {
          const primary = [...g].sort((a, b) => b.alert.relatedCount - a.alert.relatedCount)[0];
          const a = primary.alert;
          const related = g.filter((x) => x.alert.id !== a.id);
          return (
            <article key={a.groupKey} className="card card-pad stack-12" aria-current={selected && g.some((x) => x.alert.id === selected) ? "true" : undefined}>
              <div className="spread">
                <div>
                  <div className="row">
                    <span className={`pill ${a.signalType === "breach_disclosure" ? "red" : "amber"}`}>{a.signalType === "breach_disclosure" ? "Breach disclosure" : "Risk signal"}</span>
                    {a.isSample ? <span className="pill">Sample feed, not live</span> : <span className="pill accent">Live: SEC EDGAR</span>}
                    <span className="muted">{SOURCE_LABELS[a.source] ?? a.source} · {formatDate(a.publishedAt)}</span>
                  </div>
                  <h2 style={{ margin: "8px 0 0" }}>{a.title}</h2>
                  <span className="sub"><Link href={`/loans/${a.loanId}?tab=alerts`}>{primary.borrowerName} · {primary.loanRef}</Link></span>
                </div>
                <span className="pill">{cap(a.status)}</span>
              </div>
              {a.excerpt ? <blockquote className="paper" style={{ minHeight: 0, padding: "12px 16px", margin: 0, lineHeight: "22px", backgroundImage: "none" }}>{a.excerpt}</blockquote> : null}
              <div className="detail" style={{ padding: 0, background: "none", borderTop: 0 }}>
                <dl>
                  <dt>Why it surfaced</dt><dd>{a.reason}</dd>
                  <dt>Matched entity</dt><dd>{a.matchedEntity}<span className="sub">{a.matchBasis}{a.matchNeedsReview ? ". Confirm the match applies to this borrower." : ""}</span></dd>
                  {a.url ? <><dt>Source</dt><dd><a href={a.url} target="_blank" rel="noopener noreferrer">{a.url}</a></dd></> : null}
                  {related.length ? <><dt>Related items</dt><dd>{related.map((r) => <span key={r.alert.id} className="sub">{r.alert.isSample ? "Sample · " : ""}{SOURCE_LABELS[r.alert.source] ?? r.alert.source}: {r.alert.title} ({formatDate(r.alert.publishedAt)})</span>)}</dd></> : null}
                  {a.reviewNote ? <><dt>Review note</dt><dd>{a.reviewNote}</dd></> : null}
                </dl>
              </div>
              {ctx.perms.has("alert.manage") ? (
                <form action={alertAction} className="row">
                  <input type="hidden" name="id" value={a.id} /><input type="hidden" name="back" value={back} />
                  <input className="input" name="note" placeholder="Note (required to dismiss or escalate)" aria-label="Review note" style={{ flex: 1, minWidth: 260 }} />
                  <select className="input" name="assignee" aria-label="Assign to" defaultValue={a.assignedTo ?? ctx.userId}>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <button className="btn sm" name="action" value="assign" type="submit">Assign</button>
                  <button className="btn sm" name="action" value="escalate" type="submit">Escalate</button>
                  <button className="btn ghost sm" name="action" value="dismiss" type="submit">Dismiss</button>
                </form>
              ) : null}
            </article>
          );
        })}
      </div>
      <section className="section">
        <div className="section-head"><h2>Borrowers and public identifiers</h2></div>
        <div className="card table-wrap">
          <table className="data">
            <thead><tr><th>Borrower</th><th>Coverage</th><th>Identifier</th></tr></thead>
            <tbody>
              {loans.map((l) => (
                <tr key={l.loan.id}>
                  <td>{l.borrower.name}</td>
                  <td>{l.borrower.publicFeed === "none" ? "No public coverage" : l.borrower.publicFeed === "sample" ? "Sample feeds" : "SEC EDGAR (live)"}<span className="sub">{l.borrower.publicRelationship === "subsidiary" ? `Subsidiary of ${l.borrower.publicIssuerName}; matches need review` : ""}</span></td>
                  <td>
                    {ctx.perms.has("alert.manage") ? (
                      <form action={cikAction} className="inline-form">
                        <input type="hidden" name="borrowerId" value={l.borrower.id} /><input type="hidden" name="back" value="/watchlist" />
                        <input className="input mono" name="cik" defaultValue={l.borrower.cik ?? ""} placeholder="CIK" aria-label="CIK" style={{ width: 120 }} />
                        <select className="input" name="relationship" defaultValue={l.borrower.publicRelationship ?? "issuer"} aria-label="Relationship"><option value="issuer">Borrower is issuer</option><option value="subsidiary">Subsidiary of issuer</option></select>
                        <input className="input" name="issuerName" defaultValue={l.borrower.publicIssuerName ?? ""} placeholder="Issuer name" aria-label="Issuer name" style={{ width: 180 }} />
                        <label className="row" style={{ gap: 4 }}><input type="checkbox" name="confirm" defaultChecked={l.borrower.cikStatus === "confirmed"} />Confirmed</label>
                        <button className="btn sm" type="submit">Save</button>
                      </form>
                    ) : <span className="mono">{l.borrower.cik ?? "—"}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {noCoverage.length ? <p className="muted">{noCoverage.length} borrower(s) have no public coverage; monitoring continues on borrower-provided data.</p> : null}
      </section>
    </>
  );
}
