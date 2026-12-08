import Link from "next/link";
import { Upload } from "lucide-react";
import type { Ctx } from "@/auth/context";
import type { Workspace } from "@/services/queries";
import { DOC_KIND_LABELS, DOC_KINDS } from "@/services/documents";
import { Cite } from "@/components/cite";
import { DocStatus, RecordStatus } from "@/components/status";
import { METRIC_LABELS, SOURCE_LABELS, cap, fmtBytes, fmtDateTime, fmtMetric, formatDate, lineItem, quarterLabel } from "@/components/format";
import { LINE_ITEMS, formulaText } from "@/domain/calc";
import { ApprovalForm } from "./approval-form";
import {
  approveMappingAction, enterInputAction, importCsvAction, overrideAction, processQueueAction, reprocessAction, resolveFlagAction, submitWaiverAction,
  uploadAction, uploadRequestAction, validateInputAction,
} from "@/app/actions";

const nameOf = (ws: Workspace, id: string | null) => ws.people.find((p) => p.id === id)?.name ?? (id ? "Unknown" : "System");

// ---------------- Reporting ----------------
export function ReportingTab({ ws, ctx, base }: { ws: Workspace; ctx: Ctx; base: string }) {
  const tone: Record<string, string> = { overdue: "red", pending: "", received: "accent", waived: "" };
  const label: Record<string, string> = { overdue: "Reporting Overdue", pending: "Due", received: "Received", waived: "Waived" };
  return (
    <div className="stack-12">
      <div className="card table-wrap">
        <table className="data">
          <thead><tr><th>Requirement</th><th>Period</th><th>Due</th><th>Status</th><th>Received</th></tr></thead>
          <tbody>
            {ws.obligations.map((o) => {
              const doc = ws.documents.find((d) => d.id === o.receivedDocumentId);
              return (
                <tr key={o.id}>
                  <td>{o.title}</td>
                  <td className="tabular">{quarterLabel(o.periodEnd)}</td>
                  <td className="tabular">{formatDate(o.dueDate)}</td>
                  <td><span className={`pill ${tone[o.status]}`}>{label[o.status]}</span></td>
                  <td>{doc ? <Link className="cite" href={`${base}&src=${doc.id}&p=1`} scroll={false}>{doc.title}</Link> : <span className="muted">—</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!ws.obligations.length ? <div className="empty"><strong>No reporting calendar yet</strong>It is built from active reporting covenants.</div> : null}
      </div>
      <div className="card card-pad stack-12">
        <h2>Requests to the borrower</h2>
        {ws.uploadRequests.length ? (
          <table className="data">
            <thead><tr><th>Document</th><th>Period</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>
              {ws.uploadRequests.map((r) => (
                <tr key={r.id}><td>{DOC_KIND_LABELS[r.docKind]}{r.note ? <span className="sub">{r.note}</span> : null}</td><td className="tabular">{r.periodEnd ? quarterLabel(r.periodEnd) : "—"}</td><td className="tabular">{formatDate(r.dueDate)}</td><td><RecordStatus value={r.status === "open" ? "pending_approval" : "active"} /></td></tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted" style={{ margin: 0 }}>No requests sent.</p>}
        {ctx.perms.has("upload_request.manage") ? (
          <details className="disclose"><summary>Request a document from the borrower</summary>
            <form action={uploadRequestAction} className="form-grid">
              <input type="hidden" name="loanId" value={ws.loan.id} /><input type="hidden" name="back" value={base} />
              <div className="field"><label htmlFor="rk">Document</label>
                <select id="rk" className="input" name="docKind">{["compliance_certificate", "financial_statements", "reporting_package", "other"].map((k) => <option key={k} value={k}>{DOC_KIND_LABELS[k as keyof typeof DOC_KIND_LABELS]}</option>)}</select></div>
              <div className="field"><label htmlFor="rp">Period end</label><input id="rp" className="input" type="date" name="periodEnd" /></div>
              <div className="field"><label htmlFor="rd">Due date</label><input id="rd" className="input" type="date" name="dueDate" /></div>
              <div className="field"><label htmlFor="rn">Note</label><input id="rn" className="input" name="note" /></div>
              <div><button className="btn" type="submit">Send request</button></div>
            </form>
          </details>
        ) : null}
      </div>
    </div>
  );
}

// ---------------- Documents ----------------
export function DocumentsTab({ ws, ctx, base }: { ws: Workspace; ctx: Ctx; base: string }) {
  const runs = new Map(ws.extractionRuns.map((r) => [r.documentId, r]));
  const busy = ws.documents.some((d) => d.status === "quarantined" || d.status === "processing" || d.status === "clean");
  return (
    <div className="stack-12">
      {ctx.perms.has("document.upload") ? (
        <form action={uploadAction} className="card card-pad stack-12">
          <input type="hidden" name="loanId" value={ws.loan.id} /><input type="hidden" name="back" value={base} />
          <div className="form-grid">
            <div className="field"><label htmlFor="uk">Type</label>
              <select id="uk" className="input" name="kind" defaultValue="agreement">{DOC_KINDS.map((k) => <option key={k} value={k}>{DOC_KIND_LABELS[k]}</option>)}</select></div>
            <div className="field"><label htmlFor="ut">Title</label><input id="ut" className="input" name="title" placeholder="e.g. Amendment No. 2" /></div>
            <div className="field"><label htmlFor="uf">File (PDF, text or scanned)</label><input id="uf" className="input" type="file" name="file" accept="application/pdf,.pdf" required style={{ paddingTop: 4 }} /></div>
            <div><button className="btn primary" type="submit"><Upload aria-hidden="true" />Upload</button></div>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>Files are stored privately and quarantined until screening clears them. Extraction creates drafts only.</p>
        </form>
      ) : null}
      {busy ? (
        <div className="notice warn spread">
          <span>Some files are still being screened or processed.</span>
          <form action={processQueueAction}><input type="hidden" name="back" value={base} /><button className="btn sm" type="submit">Process now</button></form>
        </div>
      ) : null}
      <div className="card table-wrap">
        <table className="data">
          <thead><tr><th>Document</th><th>Type</th><th>Effective / period</th><th>Uploaded</th><th>Status</th><th>Review flags</th></tr></thead>
          <tbody>
            {ws.documents.map((d) => {
              const run = runs.get(d.id);
              const warn = (run?.warnings ?? []) as { type: string; message: string }[];
              return (
                <tr key={d.id}>
                  <td>
                    {d.status === "processed" ? <Link className="row-link" href={`${base}&src=${d.id}&p=1`} scroll={false}>{d.title}</Link> : <span style={{ fontWeight: 500 }}>{d.title}</span>}
                    <span className="sub mono">{d.filename} · {fmtBytes(d.sizeBytes)}{d.pageCount ? ` · ${d.pageCount} pp` : ""}{d.ocrUsed ? " · OCR" : ""}</span>
                  </td>
                  <td>{DOC_KIND_LABELS[d.kind]}</td>
                  <td className="tabular">{d.effectiveDate ? formatDate(d.effectiveDate) : d.periodEnd ? quarterLabel(d.periodEnd) : "—"}</td>
                  <td>{nameOf(ws, d.uploadedBy)}<span className="sub">{fmtDateTime(d.uploadedAt)}</span></td>
                  <td>
                    <DocStatus value={d.status} />
                    {d.status === "rejected" ? <span className="sub">{((d.scanResult as { reasons?: string[] }).reasons ?? []).join("; ")}</span> : null}
                    {d.status === "failed" ? <span className="sub">{d.error}</span> : null}
                    {d.status === "failed" && ctx.perms.has("document.upload") ? (
                      <form action={reprocessAction} style={{ marginTop: 6 }}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="back" value={base} /><button className="btn sm" type="submit">Retry processing</button></form>
                    ) : null}
                  </td>
                  <td>{warn.length ? warn.map((w, i) => <span key={i} className="sub" style={{ color: w.type === "untrusted_instruction" ? "var(--red)" : "var(--amber)" }}>{w.message}</span>) : <span className="muted">None</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!ws.documents.length ? <div className="empty"><strong>No documents</strong>Upload the signed agreement to start.</div> : null}
      </div>
    </div>
  );
}

// ---------------- Inputs and mappings ----------------
export function InputsTab({ ws, ctx, base }: { ws: Workspace; ctx: Ctx; base: string }) {
  const periods = [...new Set(ws.inputs.map((i) => i.periodEnd))].sort().reverse();
  const docs = ws.documents.filter((d) => d.status === "processed" && d.mimeType === "application/pdf");
  const visible = ws.inputs.filter((i) => i.status !== "superseded");
  return (
    <div className="stack-12">
      <div className="card card-pad stack-12">
        <h2>Input mappings</h2>
        <p className="secondary" style={{ margin: 0 }}>How each agreement definition maps to reported line items. Analyst-approved; the approver must not be the proposer.</p>
        <table className="data">
          <thead><tr><th>Metric</th><th>Formula</th><th>Version</th><th>Status</th><th /></tr></thead>
          <tbody>
            {ws.mappings.filter((m) => m.status !== "superseded").map((m) => (
              <tr key={m.id}>
                <td>{METRIC_LABELS[m.metric] ?? m.metric}</td>
                <td className="mono">{formulaText(m.spec)}</td>
                <td className="mono">v{m.version}</td>
                <td><RecordStatus value={m.status === "draft" ? "pending_approval" : "active"} /><span className="sub">{m.status === "active" ? `Approved by ${nameOf(ws, m.approvedBy)}` : m.proposedBySystem ? "Proposed from the agreement definitions" : `Proposed by ${nameOf(ws, m.proposedBy)}`}</span></td>
                <td>
                  {m.status === "draft" && ctx.perms.has("mapping.approve") && m.proposedBy !== ctx.userId ? (
                    <form action={approveMappingAction}><input type="hidden" name="id" value={m.id} /><input type="hidden" name="loanId" value={ws.loan.id} /><input type="hidden" name="back" value={base} /><button className="btn sm" type="submit">Approve mapping</button></form>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!ws.mappings.length ? <p className="muted" style={{ margin: 0 }}>Mappings are proposed when a financial covenant is activated.</p> : null}
      </div>

      {periods.map((p) => (
        <div key={p} className="card">
          <div className="spread" style={{ padding: "12px 16px", borderBottom: "1px solid var(--hairline)" }}>
            <h2 style={{ margin: 0 }}>{quarterLabel(p)} figures</h2>
            <span className="muted">Period ended {formatDate(p)}</span>
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Line item</th><th className="num">Value</th><th>Source</th><th>Entered</th><th>Status</th><th /></tr></thead>
              <tbody>
                {visible.filter((i) => i.periodEnd === p).map((i) => (
                  <tr key={i.id}>
                    <td>{lineItem(i.lineItem)}{i.overrideReason ? <span className="sub">Override: {i.overrideReason}</span> : null}</td>
                    <td className="num">{fmtMetric(i.value, "usd")}</td>
                    <td>{i.sourceDocumentId ? <Link className="cite" href={`${base}&src=${i.sourceDocumentId}&p=${i.sourcePage ?? 1}${i.sourceQuote ? `&q=${encodeURIComponent(i.sourceQuote)}` : ""}`} scroll={false}>p.{i.sourcePage}</Link> : "—"}</td>
                    <td>{i.entryMethod === "extracted" ? "Extracted" : i.entryMethod === "csv" ? "CSV import" : i.entryMethod === "override" ? "Override" : "Manual"}<span className="sub">{i.enteredBy ? nameOf(ws, i.enteredBy) : "Document pipeline"}</span></td>
                    <td>
                      <span className={`pill ${i.status === "validated" ? "accent" : i.status === "rejected" ? "red" : "amber"}`}>{i.status === "pending_approval" ? "Awaiting approver" : i.status[0].toUpperCase() + i.status.slice(1)}</span>
                      {i.validatedBy ? <span className="sub">by {nameOf(ws, i.validatedBy)}</span> : null}
                    </td>
                    <td>
                      {i.status === "pending" && ctx.perms.has("input.validate") && i.enteredBy !== ctx.userId ? (
                        <form action={validateInputAction} className="inline-form">
                          <input type="hidden" name="id" value={i.id} /><input type="hidden" name="back" value={base} />
                          <button className="btn sm" name="decision" value="validated" type="submit">Validate</button>
                          <button className="btn ghost sm" name="decision" value="rejected" type="submit">Reject</button>
                        </form>
                      ) : i.status === "validated" && ctx.perms.has("override.request") ? (
                        <details className="disclose"><summary>Override</summary>
                          <form action={overrideAction} className="stack-8" style={{ minWidth: 260 }}>
                            <input type="hidden" name="id" value={i.id} /><input type="hidden" name="back" value={base} />
                            <input className="input" name="value" placeholder="New value" inputMode="decimal" aria-label="New value" required />
                            <select className="input" name="sourceDocumentId" aria-label="Source document" required>{docs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select>
                            <input className="input" name="sourcePage" type="number" min={1} defaultValue={1} aria-label="Source page" />
                            <input className="input" name="reason" placeholder="Reason" aria-label="Reason" required />
                            <button className="btn sm" type="submit">Send to approver</button>
                          </form>
                        </details>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      {ctx.perms.has("input.enter") ? (
        <div className="grid-2">
          <form action={enterInputAction} className="card card-pad stack-12">
            <h2>Enter a figure</h2>
            <input type="hidden" name="loanId" value={ws.loan.id} /><input type="hidden" name="back" value={base} />
            <div className="form-grid">
              <div className="field"><label htmlFor="ip">Period end</label><input id="ip" className="input" type="date" name="periodEnd" required /></div>
              <div className="field"><label htmlFor="il">Line item</label><select id="il" className="input" name="lineItem">{Object.entries(LINE_ITEMS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div className="field"><label htmlFor="iv">Value (USD)</label><input id="iv" className="input" name="value" inputMode="decimal" required /></div>
              <div className="field"><label htmlFor="id">Source document</label><select id="id" className="input" name="sourceDocumentId" required>{docs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select></div>
              <div className="field"><label htmlFor="ipg">Page</label><input id="ipg" className="input" type="number" min={1} name="sourcePage" defaultValue={1} required /></div>
            </div>
            <div><button className="btn" type="submit">Add figure</button></div>
          </form>
          <form action={importCsvAction} className="card card-pad stack-12">
            <h2>Import CSV</h2>
            <input type="hidden" name="loanId" value={ws.loan.id} /><input type="hidden" name="back" value={base} />
            <p className="secondary" style={{ margin: 0 }}>Columns: <span className="mono">period_end, line_item, value, source_document, source_page</span>. The source is a file name already on this loan. Rows without a source are rejected.</p>
            <input className="input" type="file" name="file" accept=".csv,text/csv" required style={{ paddingTop: 4 }} aria-label="CSV file" />
            <div><button className="btn" type="submit">Import</button></div>
          </form>
        </div>
      ) : null}
    </div>
  );
}

// ---------------- History: amendments, waivers, audit ----------------
const DIFF_FIELDS: [string, string][] = [
  ["threshold", "Threshold"], ["comparator", "Comparator"], ["effectiveFrom", "Effective from"], ["effectiveTo", "Effective to"],
  ["frequency", "Frequency"], ["curePeriodDays", "Cure period (days)"], ["exceptions", "Exceptions"], ["status", "Record status"],
];

export function HistoryTab({ ws, ctx, base }: { ws: Workspace; ctx: Ctx; base: string }) {
  const amended = ws.covenants.filter((c) => c.supersedesId);
  const timeline = ws.documents.filter((d) => ["agreement", "amendment", "waiver"].includes(d.kind));
  return (
    <div className="stack-12">
      <div className="card card-pad">
        <h2>Agreement history</h2>
        <table className="data">
          <thead><tr><th>Document</th><th>Effective</th><th>Affects</th></tr></thead>
          <tbody>
            {timeline.sort((a, b) => (a.effectiveDate ?? "").localeCompare(b.effectiveDate ?? "")).map((d) => {
              const affects = d.kind === "agreement"
                ? `${ws.covenants.filter((c) => c.sourceDocumentId === d.id && !c.supersedesId).length} covenants`
                : d.kind === "amendment"
                  ? ws.covenants.filter((c) => c.sourceDocumentId === d.id).map((c) => `${c.title} (v${c.version})`).join(", ") || "No covenant changes recognized"
                  : ws.waivers.filter((w) => w.sourceDocumentId === d.id).map((w) => `${w.clauseRef} for ${w.waivedPeriods.map(quarterLabel).join(", ")}`).join(", ") || "—";
              return (
                <tr key={d.id}>
                  <td><Link className="row-link" href={`${base}&src=${d.id}&p=1`} scroll={false}>{d.title}</Link><span className="sub">{DOC_KIND_LABELS[d.kind]}</span></td>
                  <td className="tabular">{formatDate(d.effectiveDate)}</td>
                  <td>{affects}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {amended.map((v2) => {
        const v1 = ws.covenants.find((c) => c.id === v2.supersedesId);
        if (!v1) return null;
        const approval = ws.pendingApprovals.find((a) => a.entityType === "covenant" && a.entityId === v2.id);
        return (
          <div key={v2.id} className="card card-pad stack-12">
            <div className="spread"><h2 style={{ margin: 0 }}>{v2.title}: v{v1.version} and v{v2.version}</h2><RecordStatus value={v2.status} /></div>
            <table className="data diff">
              <thead><tr><th>Term</th><th>v{v1.version} · {v1.clauseRef}</th><th>v{v2.version} · proposed by amendment</th></tr></thead>
              <tbody>
                {DIFF_FIELDS.map(([f, label]) => {
                  const a = (v1 as Record<string, unknown>)[f] ?? null;
                  const b = (v2 as Record<string, unknown>)[f] ?? null;
                  const show = (x: unknown) => (x == null ? "—" : f === "threshold" ? fmtMetric(String(x), v2.thresholdUnit) : f === "comparator" ? (x === ">=" ? "Minimum" : "Maximum") : f === "status" ? cap(String(x)) : f === "frequency" ? cap(String(x)) : f.startsWith("effective") ? formatDate(String(x)) : String(x));
                  return <tr key={f}><td>{label}</td><td className="tabular">{show(a)}</td><td className={`tabular ${String(a) !== String(b) ? "changed" : ""}`}>{show(b)}</td></tr>;
                })}
              </tbody>
            </table>
            <div className="row">
              <span className="muted">Evidence</span>
              <Cite c={v2.citations.clause} label="Amended clause" base={base} />
              <Cite c={v2.citations.effectiveDate} label="Effective date" base={base} />
              {v2.citations.effectiveDateAlt1 ? <Cite c={v2.citations.effectiveDateAlt1} label="Execution date" base={base} /> : null}
              <Link className="btn ghost sm" href={base.replace("tab=history", "tab=register") + `&cov=${v2.id}`}>Open in register</Link>
            </div>
            {approval && ctx.perms.has("covenant.approve") && approval.requestedBy !== ctx.userId && !v2.edits.some((e) => e.by === ctx.userId) ? (
              <ApprovalForm approvalId={approval.id} back={base} />
            ) : null}
          </div>
        );
      })}

      <div className="card card-pad stack-12">
        <h2>Waivers</h2>
        {ws.waivers.length ? ws.waivers.map((w) => {
          const approval = ws.pendingApprovals.find((a) => a.entityType === "waiver" && a.entityId === w.id);
          return (
            <div key={w.id} className="stack-8" style={{ paddingBottom: 12, borderBottom: "1px solid var(--hairline)" }}>
              <div className="spread">
                <span><b style={{ fontWeight: 500 }}>{w.clauseRef}</b> for {w.waivedPeriods.map(quarterLabel).join(", ")}</span>
                <RecordStatus value={w.status === "active" && w.expiresOn && w.expiresOn < new Date().toISOString().slice(0, 10) ? "expired" : w.status} />
              </div>
              <div className="secondary">{w.scopeText}</div>
              <div className="row tabular">
                <span>Dated {formatDate(w.effectiveDate)}</span><Cite c={w.citations.effectiveDate} base={base} />
                <span>Expires {formatDate(w.expiresOn)}</span><Cite c={w.citations.expiresOn} base={base} />
                <Cite c={w.citations.clause} label="Waiver clause" base={base} />
              </div>
              {w.flags.filter((f) => !f.resolved).map((f, i) => (
                <form key={i} action={resolveFlagAction} className="flag">
                  <span style={{ flex: 1 }}>{f.message}</span>
                  <input type="hidden" name="kind" value="waiver" /><input type="hidden" name="id" value={w.id} /><input type="hidden" name="index" value={w.flags.indexOf(f)} /><input type="hidden" name="back" value={base} />
                  <input className="input" name="resolution" aria-label="Resolution" placeholder="Resolution" required /><button className="btn sm" type="submit">Resolve</button>
                </form>
              ))}
              {w.status === "draft" && ctx.perms.has("waiver.record") ? (
                <form action={submitWaiverAction} className="row">
                  <input type="hidden" name="id" value={w.id} /><input type="hidden" name="back" value={base} />
                  <select className="input" name="covenantKey" defaultValue={w.covenantKey} aria-label="Covenant">
                    {[...new Set(ws.covenants.filter((c) => c.category === "financial").map((c) => c.key))].map((k) => <option key={k} value={k}>{ws.covenants.find((c) => c.key === k)?.title}</option>)}
                  </select>
                  <button className="btn primary sm" type="submit">Submit waiver for approval</button>
                </form>
              ) : null}
              {approval && ctx.perms.has("waiver.approve") && approval.requestedBy !== ctx.userId ? <ApprovalForm approvalId={approval.id} back={base} /> : null}
              {w.approvedBy ? <span className="muted">Approved by {nameOf(ws, w.approvedBy)} on {fmtDateTime(w.approvedAt)}</span> : null}
            </div>
          );
        }) : <p className="muted" style={{ margin: 0 }}>No waivers on file.</p>}
      </div>

      <div className="card">
        <div className="spread" style={{ padding: "12px 16px", borderBottom: "1px solid var(--hairline)" }}>
          <h2 style={{ margin: 0 }}>Audit history</h2>
          {ctx.perms.has("audit.export") ? <a className="btn sm" href={`/api/export/audit?loan=${ws.loan.id}`}>Export CSV</a> : null}
        </div>
        <div className="table-wrap" style={{ maxHeight: 480, overflowY: "auto" }}>
          <table className="data">
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Reason</th></tr></thead>
            <tbody>
              {ws.history.map((e) => (
                <tr key={e.id}>
                  <td className="tabular" style={{ whiteSpace: "nowrap" }}>{fmtDateTime(e.createdAt)}</td>
                  <td>{e.actorLabel}</td>
                  <td className="mono">{e.action}</td>
                  <td>{e.reason ?? <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function AlertsTab({ ws, base }: { ws: Workspace; base: string }) {
  void base;
  if (ws.borrower.publicFeed === "none") {
    return <div className="card empty"><strong>No public coverage</strong>{ws.borrower.name} has no confirmed public identifier. Monitoring continues on borrower-provided data.</div>;
  }
  return (
    <div className="card table-wrap">
      <table className="data">
        <thead><tr><th>Published</th><th>Item</th><th>Matched entity</th><th>Status</th></tr></thead>
        <tbody>
          {ws.alerts.map((a) => (
            <tr key={a.id}>
              <td className="tabular">{formatDate(a.publishedAt)}</td>
              <td><Link className="row-link" href={`/watchlist?alert=${a.id}`}>{a.title}</Link><span className="sub">{a.isSample ? "Sample feed · " : ""}{SOURCE_LABELS[a.source] ?? a.source}{a.relatedCount ? ` · ${a.relatedCount} related` : ""}</span></td>
              <td>{a.matchedEntity}{a.matchNeedsReview ? <span className="sub" style={{ color: "var(--amber)" }}>Match needs review</span> : null}</td>
              <td><span className="pill">{cap(a.status)}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      {!ws.alerts.length ? <div className="empty"><strong>No alerts</strong>Nothing new from public sources in the monitoring window.</div> : null}
    </div>
  );
}
