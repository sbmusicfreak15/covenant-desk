import Link from "next/link";
import { Flag as FlagIcon } from "lucide-react";
import type { Ctx } from "@/auth/context";
import type { Workspace } from "@/services/queries";
import { Cite, clauseLabel } from "@/components/cite";
import { RecordStatus, Status } from "@/components/status";
import { fmtMetric, fmtThreshold, formatDate, fmtDateTime } from "@/components/format";
import { ApprovalForm } from "./approval-form";
import { editCovenantAction, resolveFlagAction, returnToDraftAction, submitCovenantAction } from "@/app/actions";

type Cov = Workspace["covenants"][number];

const FIELD_LABELS: [keyof Cov & string, string][] = [
  ["obligatedEntity", "Obligated entity"],
  ["threshold", "Threshold"],
  ["frequency", "Testing frequency"],
  ["deadlineDays", "Reporting deadline"],
  ["applicability", "Applicability"],
  ["exceptions", "Exceptions"],
  ["noticeRequirement", "Notice requirement"],
  ["curePeriodDays", "Cure period"],
];

function fieldValue(c: Cov, f: string) {
  switch (f) {
    case "threshold": return fmtThreshold(c.comparator, c.threshold, c.thresholdUnit);
    case "deadlineDays": return c.deadlineDays != null ? `${c.deadlineDays} days after period end` : null;
    case "curePeriodDays": return c.curePeriodDays != null ? `${c.curePeriodDays} days after written notice` : null;
    case "frequency": return c.frequency ? c.frequency[0].toUpperCase() + c.frequency.slice(1) : null;
    default: return (c as Record<string, unknown>)[f] as string | null;
  }
}

function currentVersion(versions: Cov[]) {
  return versions.find((v) => v.status === "active") ?? versions.find((v) => v.status === "pending_approval") ?? versions.find((v) => v.status === "draft") ?? versions[versions.length - 1];
}

export function Register({ ws, ctx, base, selected }: { ws: Workspace; ctx: Ctx; base: string; selected?: string }) {
  const byKey = new Map<string, Cov[]>();
  for (const c of ws.covenants) byKey.set(c.key, [...(byKey.get(c.key) ?? []), c]);
  const rows = [...byKey.values()].map((vs) => ({ current: currentVersion(vs), versions: vs.sort((a, b) => a.version - b.version) }));
  const latestTest = (key: string) => ws.tests.find((t) => t.covenantKey === key && t.isCurrent);
  const drafts = ws.covenants.filter((c) => c.status === "draft" || c.status === "pending_approval");
  const sel = ws.covenants.find((c) => c.id === selected);
  const link = (id: string) => `${base}&cov=${id}`;
  const groups: [string, string[]][] = [
    ["Financial covenants", ["financial"]],
    ["Reporting covenants", ["reporting"]],
    ["Affirmative and negative covenants", ["affirmative", "negative"]],
  ];

  if (!ws.covenants.length) {
    return (
      <div className="card empty">
        <strong>No covenants yet</strong>
        Upload the signed credit agreement in Documents. Extracted covenants arrive here as drafts for review.
      </div>
    );
  }

  return (
    <div className="stack-12">
      {drafts.length ? (
        <div className="notice warn" role="status">
          <FlagIcon aria-hidden="true" />
          <span>{drafts.length} record{drafts.length > 1 ? "s" : ""} not yet active. Drafts need analyst review; submitted items need a Credit Approver who did not submit or edit them.</span>
        </div>
      ) : null}
      {groups.map(([label, cats]) => {
        const list = rows.filter((r) => cats.includes(r.current.category));
        if (!list.length) return null;
        const financial = cats.includes("financial");
        return (
          <div key={label} className="card cov-group">
            <div className="table-wrap">
              <table className="data">
                <caption className="sr-only">{label}</caption>
                <thead>
                  <tr>
                    <th scope="col">{label}</th>
                    <th scope="col">Requirement</th>
                    <th scope="col">Version</th>
                    <th scope="col">Record</th>
                    {financial ? <th scope="col">Latest result</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {list.map(({ current: c, versions }) => {
                    const t = latestTest(c.key);
                    const isSel = sel && versions.some((v) => v.id === sel.id);
                    const open = c.flags.filter((f) => !f.resolved).length;
                    return (
                      <tr key={c.key} aria-selected={isSel ? "true" : undefined}>
                        <td>
                          <Link className="row-link" href={link(c.id)} scroll={false}>{c.title}</Link>
                          <span className="sub row" style={{ gap: 6, marginTop: 4 }}>
                            <Cite c={c.citations.clause} label={clauseLabel(c.clauseRef, c.page)} base={base} />
                            {open ? <span className="pill amber">{open} flag{open > 1 ? "s" : ""}</span> : null}
                          </span>
                        </td>
                        <td className="tabular">
                          {financial ? fmtThreshold(c.comparator, c.threshold, c.thresholdUnit) : c.deadlineDays != null ? `${c.deadlineDays} days` : "—"}
                          <span className="sub">{c.frequency ? `Tested ${c.frequency}` : c.category === "negative" ? "Negative covenant" : c.category === "affirmative" ? "Affirmative covenant" : ""}</span>
                        </td>
                        <td className="tabular">
                          v{c.version}
                          <span className="sub">{c.effectiveFrom ? `From ${formatDate(c.effectiveFrom)}` : ""}{versions.length > 1 ? ` · ${versions.length} versions` : ""}</span>
                        </td>
                        <td><RecordStatus value={c.status} /></td>
                        {financial ? (
                          <td>{t ? <><Status value={t.status} /><span className="sub tabular">{fmtMetric(t.result, c.thresholdUnit)} · {formatDate(t.periodEnd)}</span></> : <span className="muted">Not tested</span>}</td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {sel && list.some((r) => r.versions.some((v) => v.id === sel.id)) ? (
              <CovenantDetail c={sel} versions={list.find((r) => r.versions.some((v) => v.id === sel.id))!.versions} ws={ws} ctx={ctx} base={base} />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function CovenantDetail({ c, versions, ws, ctx, base }: { c: Cov; versions: Cov[]; ws: Workspace; ctx: Ctx; base: string }) {
  const back = `${base}&cov=${c.id}`;
  const approval = ws.pendingApprovals.find((a) => a.entityType === "covenant" && a.entityId === c.id);
  const name = (id: string | null) => ws.people.find((p) => p.id === id)?.name ?? (id ? "Unknown" : "Extraction");
  const canEdit = c.status === "draft" && ctx.perms.has("covenant.propose");
  const sourceDoc = ws.documents.find((d) => d.id === c.sourceDocumentId);
  return (
    <div className="detail stack-12" id="covenant-detail">
      <div className="spread">
        <div>
          <strong style={{ fontWeight: 500 }}>{c.title}</strong>{" "}
          <span className="muted">v{c.version} · from {sourceDoc?.title ?? "source document"}</span>
        </div>
        <RecordStatus value={c.status} />
      </div>

      {c.flags.length ? (
        <div className="stack-8">
          {c.flags.map((f, i) => (
            <div key={i} className={`flag ${f.resolved ? "resolved" : ""}`}>
              <FlagIcon aria-hidden="true" />
              <div style={{ flex: 1 }}>
                <div>{f.message}</div>
                {f.resolved ? <div className="muted" style={{ marginTop: 4 }}>Resolved by {name(f.resolvedBy ?? null)}: {f.resolution}</div> : null}
                {!f.resolved && canEdit ? (
                  <form action={resolveFlagAction} className="row" style={{ marginTop: 8 }}>
                    <input type="hidden" name="id" value={c.id} />
                    <input type="hidden" name="index" value={i} />
                    <input type="hidden" name="back" value={back} />
                    <input className="input" name="resolution" placeholder="How was this resolved?" aria-label="Resolution" required style={{ flex: 1, minWidth: 240 }} />
                    <button className="btn sm" type="submit">Resolve</button>
                  </form>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <dl>
        <dt>Clause</dt>
        <dd className="row"><Cite c={c.citations.clause} label={clauseLabel(c.clauseRef, c.page)} base={back} /></dd>
        {FIELD_LABELS.map(([f, label]) => {
          const v = fieldValue(c, f);
          if (c.category !== "financial" && ["threshold", "applicability", "exceptions", "curePeriodDays"].includes(f) && !v) return null;
          if (c.category === "financial" && f === "deadlineDays" && !v) return null;
          const cite = c.citations[f];
          return (
            <div key={f} style={{ display: "contents" }}>
              <dt>{label}</dt>
              <dd className="row" style={{ alignItems: "baseline" }}>
                <span>{v ?? <span className="muted">Not stated</span>}</span>
                {v ? <Cite c={cite} base={back} /> : null}
              </dd>
            </div>
          );
        })}
        <dt>Effective</dt>
        <dd className="tabular">{c.effectiveFrom ? formatDate(c.effectiveFrom) : "—"}{c.effectiveTo ? ` to ${formatDate(c.effectiveTo)}` : ""}</dd>
        {c.definitions.length ? (
          <>
            <dt>Definitions</dt>
            <dd className="stack-8">
              {c.definitions.map((d) => (
                <div key={d.term} className="row" style={{ alignItems: "baseline" }}>
                  <span><b style={{ fontWeight: 500 }}>{d.term}</b></span>
                  <Cite c={d.citation} base={back} />
                </div>
              ))}
            </dd>
          </>
        ) : null}
        <dt>Approval</dt>
        <dd>
          {c.approvedBy
            ? `Approved by ${name(c.approvedBy)} on ${fmtDateTime(c.approvedAt)}; submitted by ${name(c.submittedBy)}`
            : c.submittedBy ? `Submitted by ${name(c.submittedBy)} on ${fmtDateTime(c.submittedAt)}` : "Not submitted"}
        </dd>
      </dl>

      {c.edits.length ? (
        <details className="disclose">
          <summary>{c.edits.length} analyst edit{c.edits.length > 1 ? "s" : ""}; original extraction preserved</summary>
          <table className="data">
            <thead><tr><th>Field</th><th>Extracted</th><th>Changed to</th><th>By</th><th>Reason</th></tr></thead>
            <tbody>
              {c.edits.map((e, i) => (
                <tr key={i}><td>{e.field}</td><td className="mono">{String(e.from ?? "—")}</td><td className="mono">{String(e.to ?? "—")}</td><td>{name(e.by)}</td><td>{e.reason}</td></tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}

      {versions.length > 1 ? (
        <div className="row">
          <span className="muted">Versions</span>
          {versions.map((v) => (
            <Link key={v.id} className="pill" href={`${base}&cov=${v.id}`} scroll={false} aria-current={v.id === c.id ? "true" : undefined}>
              v{v.version} · {v.status === "superseded" ? "superseded" : v.status}
            </Link>
          ))}
          <Link className="btn ghost sm" href={base.replace("tab=register", "tab=history")}>Compare versions</Link>
        </div>
      ) : null}

      {canEdit ? (
        <details className="disclose">
          <summary>Edit draft fields</summary>
          <form action={editCovenantAction} className="stack-12">
            <input type="hidden" name="id" value={c.id} />
            <input type="hidden" name="back" value={back} />
            <div className="form-grid">
              {c.category === "financial" ? (
                <>
                  <div className="field"><label htmlFor="cmp">Comparator</label>
                    <select id="cmp" className="input" name="comparator" defaultValue={c.comparator ?? ""}><option value=">=">Minimum (≥)</option><option value="<=">Maximum (≤)</option></select></div>
                  <div className="field"><label htmlFor="thr">Threshold</label><input id="thr" className="input" name="threshold" defaultValue={c.threshold ?? ""} inputMode="decimal" /></div>
                  <div className="field"><label htmlFor="band">Approaching band</label><input id="band" className="input" name="approachingBand" defaultValue={c.approachingBand} inputMode="decimal" /></div>
                  <div className="field"><label htmlFor="cure">Cure period (days)</label><input id="cure" className="input" name="curePeriodDays" defaultValue={c.curePeriodDays ?? ""} inputMode="numeric" /></div>
                </>
              ) : (
                <div className="field"><label htmlFor="dl">Deadline (days)</label><input id="dl" className="input" name="deadlineDays" defaultValue={c.deadlineDays ?? ""} inputMode="numeric" /></div>
              )}
              <div className="field"><label htmlFor="eff">Effective from</label><input id="eff" className="input" type="date" name="effectiveFrom" defaultValue={c.effectiveFrom ?? ""} /></div>
            </div>
            <div className="field"><label htmlFor="reason">Reason for the edit</label><input id="reason" className="input" name="reason" required /></div>
            <div><button className="btn" type="submit">Save edits</button></div>
          </form>
        </details>
      ) : null}

      {c.status === "draft" && ctx.perms.has("covenant.propose") ? (
        <form action={submitCovenantAction} className="row">
          <input type="hidden" name="id" value={c.id} />
          <input type="hidden" name="back" value={back} />
          <input className="input" name="note" placeholder="Note for the approver" aria-label="Note for the approver" style={{ flex: 1, minWidth: 240 }} />
          <button className="btn primary" type="submit">Submit for approval</button>
        </form>
      ) : null}

      {c.status === "pending_approval" && approval ? (
        approval.requestedBy === ctx.userId || c.edits.some((e) => e.by === ctx.userId) ? (
          <div className="row">
            <span className="muted">Awaiting approval by a Credit Approver other than you.</span>
            {approval.requestedBy === ctx.userId ? (
              <form action={returnToDraftAction}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="back" value={back} /><button className="btn sm" type="submit">Withdraw</button></form>
            ) : null}
          </div>
        ) : ctx.perms.has("covenant.approve") ? (
          <ApprovalForm approvalId={approval.id} back={back} />
        ) : (
          <span className="muted">Awaiting approval by a Credit Approver.</span>
        )
      ) : null}
    </div>
  );
}
