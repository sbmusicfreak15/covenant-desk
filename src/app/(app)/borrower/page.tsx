import { requireCtx } from "@/auth/session";
import { borrowerPortal } from "@/services/queries";
import { DOC_KIND_LABELS } from "@/services/documents";
import { Notices, type SP } from "@/components/notices";
import { DocStatus } from "@/components/status";
import { fmtBytes, fmtDateTime, formatDate, quarterLabel } from "@/components/format";
import { uploadAction } from "@/app/actions";
import { Upload } from "lucide-react";

export const dynamic = "force-dynamic";

export default async function BorrowerPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const ctx = await requireCtx();
  if (!ctx.perms.has("borrower.upload")) return <div className="card empty"><strong>This page is for borrower contributors</strong></div>;
  const { borrower, requests, receipts } = await borrowerPortal(ctx);
  const open = requests.filter((r) => r.req.status === "open");
  return (
    <>
      <div className="page-head"><div><h1>Requested uploads</h1><p>{borrower?.name ? `${borrower.name.replace(/\.$/, "")}. ` : ""}Upload only what your lender requested. Files are screened before anyone opens them.</p></div></div>
      <Notices sp={sp} />
      {!open.length ? <div className="card empty"><strong>No open requests</strong>Your lender will send a request when a document is due.</div> : null}
      <div className="stack-12">
        {open.map(({ req, ref }) => (
          <form key={req.id} action={uploadAction} className="card card-pad stack-12">
            <div className="spread">
              <div><strong style={{ fontWeight: 500 }}>{DOC_KIND_LABELS[req.docKind]}{req.periodEnd ? ` · ${quarterLabel(req.periodEnd)}` : ""}</strong><span className="sub">Loan {ref}{req.note ? ` · ${req.note}` : ""}</span></div>
              <span className={`pill ${req.dueDate && req.dueDate < new Date().toISOString().slice(0, 10) ? "red" : "amber"}`}>Due {formatDate(req.dueDate)}</span>
            </div>
            <input type="hidden" name="loanId" value={req.loanId} />
            <input type="hidden" name="uploadRequestId" value={req.id} />
            <input type="hidden" name="kind" value={req.docKind} />
            <input type="hidden" name="back" value="/borrower" />
            <div className="row">
              <input className="input" type="file" name="file" accept="application/pdf,.pdf" required aria-label="PDF file" style={{ paddingTop: 4, flex: 1 }} />
              <button className="btn primary" type="submit"><Upload aria-hidden="true" />Upload</button>
            </div>
          </form>
        ))}
      </div>
      <section className="section">
        <div className="section-head"><h2>Upload receipts</h2></div>
        <div className="card table-wrap">
          <table className="data">
            <thead><tr><th>File</th><th>Received</th><th>Fingerprint (SHA-256)</th><th>Status</th></tr></thead>
            <tbody>
              {receipts.map((r) => (
                <tr key={r.id}><td>{r.filename}<span className="sub">{fmtBytes(r.sizeBytes)}</span></td><td>{fmtDateTime(r.uploadedAt)}</td><td className="mono" style={{ wordBreak: "break-all" }}>{r.sha256}</td><td><DocStatus value={r.status} /></td></tr>
              ))}
            </tbody>
          </table>
          {!receipts.length ? <div className="empty">No uploads yet.</div> : null}
        </div>
      </section>
    </>
  );
}
