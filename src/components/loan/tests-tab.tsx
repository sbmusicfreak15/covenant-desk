import Link from "next/link";
import type { Ctx } from "@/auth/context";
import type { Workspace } from "@/services/queries";
import { reproduceTest } from "@/services/testing";
import { Status } from "@/components/status";
import { fmtHeadroom, fmtMetric, fmtPct, fmtThreshold, formatDate, fmtDateTime, lineItem, quarterLabel } from "@/components/format";
import { ApprovalForm } from "./approval-form";
import { determineDefaultAction, proposeBreachAction, resolveBreachAction, runTestsAction } from "@/app/actions";
import { Play } from "lucide-react";

type Test = Workspace["tests"][number];

export async function TestsTab({ ws, ctx, base, selected, verify }: { ws: Workspace; ctx: Ctx; base: string; selected?: string; verify?: boolean }) {
  const covById = new Map(ws.covenants.map((c) => [c.id, c]));
  const current = ws.tests.filter((t) => t.isCurrent);
  const earlier = ws.tests.filter((t) => !t.isCurrent);
  const periods = [...new Set(current.map((t) => t.periodEnd))].sort().reverse();
  const sel = ws.tests.find((t) => t.id === selected) ?? current.find((t) => t.status === "potential_breach") ?? current[0];
  const order = ["dscr_min", "leverage_max", "liquidity_min"];

  return (
    <div className="stack-12">
      <div className="spread">
        <p className="secondary" style={{ margin: 0 }}>Each result uses the covenant version in force on the test date and validated inputs only.</p>
        {ctx.perms.has("test.run") ? (
          <form action={runTestsAction}>
            <input type="hidden" name="loanId" value={ws.loan.id} /><input type="hidden" name="back" value={base} />
            <button className="btn sm" type="submit"><Play aria-hidden="true" />Run tests</button>
          </form>
        ) : null}
      </div>
      {sel ? <Worksheet t={sel} ws={ws} ctx={ctx} base={base} verify={verify} /> : null}
      {!current.length ? (
        <div className="card empty"><strong>No results yet</strong>Tests run once financial covenants are active, an input mapping is approved and validated figures exist.</div>
      ) : (
        <div className="card table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Period</th><th scope="col">Covenant</th><th scope="col" className="num">Result</th><th scope="col">Requirement</th>
                <th scope="col" className="num">Headroom</th><th scope="col">Status</th><th scope="col">Terms</th>
              </tr>
            </thead>
            <tbody>
              {periods.flatMap((p) =>
                current.filter((t) => t.periodEnd === p).sort((a, b) => order.indexOf(a.covenantKey) - order.indexOf(b.covenantKey)).map((t) => {
                  const c = covById.get(t.covenantId);
                  return (
                    <tr key={t.id} aria-selected={sel?.id === t.id ? "true" : undefined}>
                      <td className="tabular">{quarterLabel(t.periodEnd)}</td>
                      <td><Link className="row-link" href={`${base}&test=${t.id}`} scroll={false}>{c?.title ?? t.covenantKey}</Link></td>
                      <td className="num">{fmtMetric(t.result, c?.thresholdUnit)}</td>
                      <td className="tabular">{fmtThreshold(t.comparator, t.threshold, c?.thresholdUnit ?? null)}</td>
                      <td className="num">{fmtHeadroom(t.headroom, c?.thresholdUnit ?? null)}</td>
                      <td><Status value={t.status} /></td>
                      <td className="mono muted">v{c?.version}</td>
                    </tr>
                  );
                }))}
            </tbody>
          </table>
        </div>
      )}
      {earlier.length ? (
        <details className="disclose card card-pad">
          <summary>{earlier.length} earlier result{earlier.length > 1 ? "s" : ""}, kept for reproduction</summary>
          <table className="data">
            <thead><tr><th>Period</th><th>Covenant</th><th className="num">Result</th><th>Requirement</th><th>Status then</th><th>Computed</th></tr></thead>
            <tbody>
              {earlier.map((t) => {
                const c = covById.get(t.covenantId);
                return (
                  <tr key={t.id} className="not-current">
                    <td className="tabular">{quarterLabel(t.periodEnd)}</td>
                    <td><Link href={`${base}&test=${t.id}`} scroll={false}>{c?.title} (v{c?.version})</Link></td>
                    <td className="num">{fmtMetric(t.result, c?.thresholdUnit)}</td>
                    <td className="tabular">{fmtThreshold(t.comparator, t.threshold, c?.thresholdUnit ?? null)}</td>
                    <td><Status value={t.status} /></td>
                    <td>{fmtDateTime(t.computedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </details>
      ) : null}
    </div>
  );
}

/** Moment 2: the covenant test worksheet. */
async function Worksheet({ t, ws, ctx, base, verify }: { t: Test; ws: Workspace; ctx: Ctx; base: string; verify?: boolean }) {
  const c = ws.covenants.find((x) => x.id === t.covenantId);
  const unit = c?.thresholdUnit ?? null;
  const back = `${base}&test=${t.id}`;
  const breach = ws.breaches.find((b) => b.covenantKey === t.covenantKey && b.periodEnd === t.periodEnd);
  const breachApproval = breach ? ws.pendingApprovals.find((a) => a.entityType === "breach" && a.entityId === breach.id) : undefined;
  const waiver = t.waiverId ? ws.waivers.find((w) => w.id === t.waiverId) : undefined;
  const docTitle = (id: string | null) => ws.documents.find((d) => d.id === id)?.title ?? "Source";
  const name = (id: string | null) => ws.people.find((p) => p.id === id)?.name ?? "—";
  const rep = verify ? await reproduceTest(ctx, t.id) : null;
  const inputRow = (inputId: string | null) => ws.inputs.find((i) => i.id === inputId);

  const result = t.result != null ? Number(t.result) : null;
  const thr = t.threshold != null ? Number(t.threshold) : null;
  let gauge = null;
  if (result != null && thr != null) {
    const band = Number(c?.approachingBand ?? 0.1);
    const lo = Math.min(result, thr) * 0.8;
    const hi = Math.max(result, thr) * 1.15;
    const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
    const isMin = t.comparator === ">=";
    const bandEdge = isMin ? thr * (1 + band) : thr * (1 - band);
    gauge = (
      <div className="track" aria-hidden="true">
        <div className="rail" />
        <div className="pass" style={isMin ? { left: pos(bandEdge), right: 0 } : { left: 0, width: pos(bandEdge) }} />
        <div className="band" style={isMin ? { left: pos(thr), width: `calc(${pos(bandEdge)} - ${pos(thr)})` } : { left: pos(bandEdge), width: `calc(${pos(thr)} - ${pos(bandEdge)})` }} />
        <div className="tick" style={{ left: pos(thr) }}><span>{isMin ? "min" : "max"} {fmtMetric(String(thr), unit)}</span></div>
        <div className={`dot ${t.rawStatus === "potential_breach" ? "breach" : t.rawStatus === "approaching" ? "approaching" : ""}`} style={{ left: pos(result) }} />
      </div>
    );
  }

  return (
    <div className="card card-pad" id="worksheet">
      <div className="spread" style={{ marginBottom: 16 }}>
        <div>
          <h2 style={{ margin: 0 }}>{c?.title} · {quarterLabel(t.periodEnd)}</h2>
          <span className="muted">Covenant v{c?.version} in force on {formatDate(t.periodEnd)} · {t.calcVersion} · computed {fmtDateTime(t.computedAt)}{t.computedBy ? ` by ${name(t.computedBy)}` : ""}</span>
        </div>
        <Status value={t.status} />
      </div>
      <div className="worksheet">
        <div className="stack-12">
          <div className="formula">{t.formula}</div>
          <table className="data">
            <thead><tr><th>Input</th><th className="num">Value</th><th>Source</th></tr></thead>
            <tbody>
              {t.inputs.map((i) => {
                const row = inputRow(i.inputId);
                const q = row?.sourceQuote ? `&q=${encodeURIComponent(row.sourceQuote)}` : "";
                return (
                  <tr key={i.item}>
                    <td>{i.sign === -1 ? "less " : ""}{lineItem(i.item)}</td>
                    <td className="num">{i.value == null ? <span className="status insufficient_evidence">Missing</span> : fmtMetric(i.value, "usd")}</td>
                    <td>
                      {i.sourceDocumentId ? (
                        <Link className="cite" href={`${back}&src=${i.sourceDocumentId}&p=${i.sourcePage ?? 1}${q}`} scroll={false} title={docTitle(i.sourceDocumentId)}>
                          {docTitle(i.sourceDocumentId).replace(/ reporting package| financial statements/i, "")} · p.{i.sourcePage}
                        </Link>
                      ) : <span className="muted">{i.missingReason}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="secondary" style={{ margin: 0 }}>{t.explanation}</p>
          {waiver ? <p className="secondary" style={{ margin: 0 }}>Waiver on file: {waiver.scopeText ?? waiver.clauseRef}{waiver.expiresOn ? ` Expires ${formatDate(waiver.expiresOn)}.` : ""}</p> : null}
          {rep ? (
            <div className={`notice ${rep.matches ? "" : "error"}`}>
              {rep.matches ? "Recomputed from the stored inputs, mapping and covenant version: the result matches." : "Recomputed result differs from the stored result. Investigate before relying on it."}
            </div>
          ) : (
            <div><Link className="btn sm" href={`${back}&verify=1`} scroll={false}>Reproduce this result</Link></div>
          )}
        </div>
        <div className="gauge">
          <div className="big">{fmtMetric(t.result, unit)}</div>
          <div className="vs tabular">{fmtThreshold(t.comparator, t.threshold, unit)} · headroom {fmtHeadroom(t.headroom, unit)} ({fmtPct(t.headroomPct)})</div>
          {gauge}
          <div className="stack-8" style={{ marginTop: 16 }}>
            {breach ? (
              <div className="stack-8">
                <div className="row"><span className="muted">Breach record</span><span className={`pill ${breach.status === "confirmed" ? "red" : "amber"}`}>{breach.status === "proposed" ? "Awaiting confirmation" : breach.status === "not_a_breach" ? "Not a breach" : breach.status[0].toUpperCase() + breach.status.slice(1)}</span></div>
                {breach.noticeDate ? <div className="tabular">Notice {formatDate(breach.noticeDate)} · cure by {breach.cureDeadline ? formatDate(breach.cureDeadline) : "—"}</div> : null}
                {breach.defaultStatus === "event_of_default" ? <div className="pill red">Event of Default determined by {name(breach.defaultDeterminedBy)}</div> : null}
                {breachApproval && ctx.perms.has("breach.confirm") && breachApproval.requestedBy !== ctx.userId ? (
                  <ApprovalForm approvalId={breachApproval.id} back={back} breach />
                ) : breachApproval ? <span className="muted">Awaiting confirmation by a Credit Approver</span> : null}
                {breach.status === "confirmed" && ctx.perms.has("breach.confirm") ? (
                  <form action={resolveBreachAction} className="stack-8">
                    <input type="hidden" name="id" value={breach.id} /><input type="hidden" name="back" value={back} />
                    <input className="input" name="note" placeholder="How was it cured or resolved?" aria-label="Resolution note" required />
                    <div className="row"><button className="btn sm" name="outcome" value="cured" type="submit">Record cure</button><button className="btn sm" name="outcome" value="resolved" type="submit">Mark resolved</button></div>
                  </form>
                ) : null}
                {breach.status === "confirmed" && breach.defaultStatus === "none" && ctx.perms.has("default.determine") ? (
                  <details className="disclose"><summary>Formal default determination</summary>
                    <form action={determineDefaultAction} className="stack-8">
                      <input type="hidden" name="id" value={breach.id} /><input type="hidden" name="back" value={back} />
                      <input className="input" name="note" placeholder="Basis for the determination" aria-label="Basis" required />
                      <button className="btn danger sm" type="submit">Determine Event of Default</button>
                    </form>
                  </details>
                ) : null}
              </div>
            ) : t.status === "potential_breach" && ctx.perms.has("breach.propose") && t.isCurrent ? (
              <form action={proposeBreachAction} className="stack-8">
                <input type="hidden" name="testId" value={t.id} /><input type="hidden" name="back" value={back} />
                <input className="input" name="note" placeholder="Note for the approver" aria-label="Note for the approver" />
                <button className="btn primary sm" type="submit">Propose breach for confirmation</button>
              </form>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
