import Link from "next/link";
import { requireCtx } from "@/auth/session";
import { reviewQueue } from "@/services/queries";
import { ApprovalForm } from "@/components/loan/approval-form";
import { Notices, type SP } from "@/components/notices";
import { METRIC_LABELS, fmtDateTime, formatDate, lineItem, quarterLabel } from "@/components/format";
import { formulaText } from "@/domain/calc";

export const dynamic = "force-dynamic";

const PERM: Record<string, string> = { covenant: "covenant.approve", waiver: "waiver.approve", override: "override.approve", breach: "breach.confirm", mapping: "mapping.approve" };
const KIND: Record<string, string> = { covenant: "Covenant activation", waiver: "Waiver record", override: "Input override", breach: "Breach determination", mapping: "Input mapping" };
const TAB: Record<string, string> = { covenant: "register", waiver: "history", override: "inputs", breach: "tests", mapping: "inputs" };

export default async function ReviewPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const ctx = await requireCtx();
  const q = await reviewQueue(ctx);
  const mine = q.approvals.filter((a) => a.requestedBy === ctx.userId);
  const forMe = q.approvals.filter((a) => a.requestedBy !== ctx.userId && ctx.perms.has(PERM[a.entityType] as never));
  const others = q.approvals.filter((a) => a.requestedBy !== ctx.userId && !ctx.perms.has(PERM[a.entityType] as never));
  const flagged = q.drafts.filter((d) => d.flags.some((f) => !f.resolved));
  const loanLink = (loanId: string | null, tab: string) => (loanId ? `/loans/${loanId}?tab=${tab}` : "#");
  const total = forMe.length + q.drafts.length + q.mappings.length + q.inputs.length + q.overdue.length;

  return (
    <>
      <div className="page-head"><div><h1>Review queue</h1><p>Work waiting on a decision, across loans you can access.</p></div></div>
      <Notices sp={sp} />
      {total === 0 && !mine.length && !others.length ? (
        <div className="card empty"><strong>Nothing waiting</strong>New extractions, inputs and approval requests appear here.</div>
      ) : null}

      {forMe.length ? (
        <section className="section">
          <div className="section-head"><h2>Awaiting your decision</h2><span className="muted">{forMe.length}</span></div>
          <div className="stack-12">
            {forMe.map((a) => (
              <div key={a.id} className="card card-pad stack-12">
                <div className="spread">
                  <div>
                    <span className="pill">{KIND[a.entityType]}</span>{" "}
                    <Link className="row-link" href={loanLink(a.loanId, TAB[a.entityType])}>{a.summary}</Link>
                    <span className="sub">{q.loans.get(a.loanId ?? "")} · requested by {a.requester} {fmtDateTime(a.requestedAt)}{a.reason ? ` · “${a.reason}”` : ""}</span>
                  </div>
                </div>
                <ApprovalForm approvalId={a.id} back="/review" breach={a.entityType === "breach"} />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {q.drafts.length ? (
        <section className="section">
          <div className="section-head"><h2>Extracted drafts to review</h2><span className="muted">{q.drafts.length}, {flagged.length} with open flags</span></div>
          <div className="card table-wrap">
            <table className="data">
              <thead><tr><th>Covenant</th><th>Loan</th><th>Open flags</th><th>Extracted</th></tr></thead>
              <tbody>
                {q.drafts.map((d) => (
                  <tr key={d.id}>
                    <td><Link className="row-link" href={`/loans/${d.loanId}?tab=register&cov=${d.id}`}>{d.title}</Link><span className="sub mono">{d.clauseRef}{d.version > 1 ? ` · amendment v${d.version}` : ""}</span></td>
                    <td>{q.loans.get(d.loanId)}</td>
                    <td>{d.flags.filter((f) => !f.resolved).map((f, i) => <span key={i} className="sub" style={{ color: "var(--amber)" }}>{f.message}</span>)}{!d.flags.some((f) => !f.resolved) ? <span className="muted">None</span> : null}</td>
                    <td>{fmtDateTime(d.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {q.mappings.length || q.inputs.length ? (
        <section className="section">
          <div className="section-head"><h2>Inputs and mappings to validate</h2><span className="muted">{q.mappings.length + q.inputs.length}</span></div>
          <div className="card table-wrap">
            <table className="data">
              <thead><tr><th>Item</th><th>Loan</th><th>Detail</th></tr></thead>
              <tbody>
                {q.mappings.map((m) => (
                  <tr key={m.id}><td><Link className="row-link" href={`/loans/${m.loanId}?tab=inputs`}>{METRIC_LABELS[m.metric] ?? m.metric} mapping v{m.version}</Link></td><td>{q.loans.get(m.loanId)}</td><td className="mono">{formulaText(m.spec)}</td></tr>
                ))}
                {q.inputs.map((i) => (
                  <tr key={i.id}><td><Link className="row-link" href={`/loans/${i.loanId}?tab=inputs`}>{lineItem(i.lineItem)}</Link></td><td>{q.loans.get(i.loanId)}</td><td>{quarterLabel(i.periodEnd)} · {i.entryMethod === "csv" ? "CSV import" : i.entryMethod === "extracted" ? "Extracted" : i.entryMethod === "override" ? "Override" : "Manual"}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {q.overdue.length ? (
        <section className="section">
          <div className="section-head"><h2>Overdue reporting</h2><span className="muted">{q.overdue.length}</span></div>
          <div className="card table-wrap">
            <table className="data">
              <thead><tr><th>Requirement</th><th>Loan</th><th>Period</th><th>Was due</th></tr></thead>
              <tbody>
                {q.overdue.map((o) => (
                  <tr key={o.id}><td><Link className="row-link" href={`/loans/${o.loanId}?tab=reporting`}>{o.title}</Link></td><td>{q.loans.get(o.loanId)}</td><td>{quarterLabel(o.periodEnd)}</td><td className="tabular">{formatDate(o.dueDate)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {mine.length || others.length ? (
        <section className="section">
          <div className="section-head"><h2>Waiting on someone else</h2><span className="muted">{mine.length + others.length}</span></div>
          <div className="card table-wrap">
            <table className="data">
              <thead><tr><th>Request</th><th>Loan</th><th>Requested</th></tr></thead>
              <tbody>
                {[...mine, ...others].map((a) => (
                  <tr key={a.id}><td><span className="pill">{KIND[a.entityType]}</span> {a.summary}{a.requestedBy === ctx.userId ? <span className="sub">You submitted this; another person must decide</span> : null}</td><td>{q.loans.get(a.loanId ?? "")}</td><td>{a.requester} · {fmtDateTime(a.requestedAt)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}
