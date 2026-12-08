import { requireCtx } from "@/auth/session";
import { adminOverview, MODELS } from "@/services/admin";
import { ROLE_LABELS, GRANTABLE } from "@/auth/permissions";
import { Notices, type SP } from "@/components/notices";
import { fmtDateTime } from "@/components/format";
import {
  assignmentAction, grantAction, legalHoldAction, portfolioAccessAction, processQueueAction, roleAction, settingsAction,
} from "@/app/actions";
import { Download, Play } from "lucide-react";

export const dynamic = "force-dynamic";

export default async function AdminPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const ctx = await requireCtx();
  if (!ctx.perms.has("users.manage")) {
    return <div className="card empty"><strong>Administration is limited to institution administrators</strong>Ask an administrator to change roles or access.</div>;
  }
  const o = await adminOverview(ctx);
  const s = o.institution.settings ?? {};
  const back = "/admin";
  const staff = o.users.filter((u) => u.role !== "borrower_contributor");
  return (
    <>
      <div className="page-head"><div><h1>Administration</h1><p>{o.institution.name}. Users, access, processing settings and controls.</p></div></div>
      <Notices sp={sp} />

      <section className="section">
        <div className="section-head"><h2>Users and roles</h2><span className="muted">Administrators do not get loan documents through their role</span></div>
        <div className="card table-wrap">
          <table className="data">
            <thead><tr><th>Person</th><th>Role</th><th>Extra permissions</th><th>Portfolio access</th></tr></thead>
            <tbody>
              {o.users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}<span className="sub mono">{u.email}</span></td>
                  <td>
                    {u.id === ctx.userId ? ROLE_LABELS[u.role] : (
                      <form action={roleAction} className="inline-form">
                        <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="back" value={back} />
                        <select className="input" name="role" defaultValue={u.role} aria-label={`Role for ${u.name}`}>{Object.entries(ROLE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                        <button className="btn sm" type="submit">Save</button>
                      </form>
                    )}
                  </td>
                  <td>
                    {u.role === "borrower_contributor" ? <span className="muted">Own upload requests only</span> : GRANTABLE.map((g) => {
                      const on = u.grants.includes(g);
                      return (
                        <form key={g} action={grantAction} className="inline-form" style={{ marginRight: 8 }}>
                          <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="grant" value={g} /><input type="hidden" name="on" value={on ? "0" : "1"} /><input type="hidden" name="back" value={back} />
                          <button className={`btn sm ${on ? "" : "ghost"}`} type="submit" disabled={u.id === ctx.userId} aria-pressed={on}>{g === "audit.export" ? "Export" : "Default determination"}: {on ? "on" : "off"}</button>
                        </form>
                      );
                    })}
                  </td>
                  <td>
                    {u.role === "borrower_contributor" ? null : o.portfolios.map((p) => {
                      const on = o.access.some((a) => a.portfolioId === p.id && a.userId === u.id);
                      return (
                        <form key={p.id} action={portfolioAccessAction} className="inline-form">
                          <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="portfolioId" value={p.id} /><input type="hidden" name="on" value={on ? "0" : "1"} /><input type="hidden" name="back" value={back} />
                          <button className={`btn sm ${on ? "" : "ghost"}`} type="submit" aria-pressed={on}>{p.name}: {on ? "granted" : "none"}</button>
                        </form>
                      );
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <div className="section-head"><h2>Loan assignments</h2></div>
        <div className="card table-wrap">
          <table className="data">
            <thead><tr><th>Loan</th>{staff.map((u) => <th key={u.id}>{u.name}</th>)}</tr></thead>
            <tbody>
              {o.loans.map((l) => (
                <tr key={l.id}>
                  <td>{l.borrower}<span className="sub mono">{l.reference}</span></td>
                  {staff.map((u) => {
                    const on = o.assignments.some((a) => a.loanId === l.id && a.userId === u.id);
                    return (
                      <td key={u.id}>
                        <form action={assignmentAction}>
                          <input type="hidden" name="userId" value={u.id} /><input type="hidden" name="loanId" value={l.id} /><input type="hidden" name="on" value={on ? "0" : "1"} /><input type="hidden" name="back" value={back} />
                          <button className={`btn sm ${on ? "" : "ghost"}`} type="submit" aria-pressed={on} aria-label={`${on ? "Unassign" : "Assign"} ${u.name} on ${l.reference}`}>{on ? "Assigned" : "—"}</button>
                        </form>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid-2 section">
        <form action={settingsAction} className="card card-pad stack-12">
          <h2>Processing settings</h2>
          <input type="hidden" name="back" value={back} />
          <div className="field"><label htmlFor="ai">AI-assisted extraction</label>
            <select id="ai" className="input" name="aiProvider" defaultValue={s.aiProvider ?? "none"}><option value="none">Off: deterministic extractor only</option><option value="gateway">Vercel AI Gateway</option></select></div>
          <div className="field"><label htmlFor="model">Approved model</label>
            <select id="model" className="input" name="aiModel" defaultValue={s.aiModel ?? MODELS[0]}>{MODELS.map((m) => <option key={m} value={m}>{m}</option>)}</select></div>
          <label className="row"><input type="checkbox" name="aiApproved" defaultChecked={s.aiApproved ?? false} />Provider reviewed and approved by the institution (retention, training terms, residency, subprocessors)</label>
          <div className="field"><label htmlFor="chars">Maximum document characters sent per call</label><input id="chars" className="input" name="aiMaxCharsPerCall" defaultValue={s.aiMaxCharsPerCall ?? 24000} inputMode="numeric" /></div>
          <label className="row"><input type="checkbox" name="mfaRequired" defaultChecked={s.mfaRequired ?? false} />Require MFA from the identity provider (checked on each SSO sign-in)</label>
          <div className="field"><label htmlFor="ret">Retention (years)</label><input id="ret" className="input" name="retentionYears" defaultValue={s.retentionYears ?? 7} inputMode="numeric" /></div>
          <div className="field"><label htmlFor="sr">Reason for change</label><input id="sr" className="input" name="reason" required /></div>
          <div><button className="btn primary" type="submit">Save settings</button></div>
        </form>

        <div className="stack-12">
          <div className="card card-pad stack-12">
            <h2>Legal holds</h2>
            <form action={legalHoldAction} className="row">
              <input type="hidden" name="back" value={back} />
              <select className="input" name="loanId" aria-label="Loan"><option value="">Whole institution</option>{o.loans.map((l) => <option key={l.id} value={l.id}>{l.borrower}</option>)}</select>
              <input className="input" name="reason" placeholder="Matter or reason" aria-label="Reason" required style={{ flex: 1 }} />
              <button className="btn sm" type="submit">Place hold</button>
            </form>
            {o.holds.map((h) => (
              <div key={h.id} className="spread">
                <span>{h.reason}<span className="sub">{h.loanId ? o.loans.find((l) => l.id === h.loanId)?.borrower : "Whole institution"} · {fmtDateTime(h.createdAt)}{h.releasedAt ? ` · released ${fmtDateTime(h.releasedAt)}` : ""}</span></span>
                {!h.releasedAt ? <form action={legalHoldAction}><input type="hidden" name="holdId" value={h.id} /><input type="hidden" name="back" value={back} /><button className="btn ghost sm" type="submit">Release</button></form> : null}
              </div>
            ))}
          </div>
          <div className="card card-pad stack-12">
            <h2>Audit history</h2>
            <p className="secondary" style={{ margin: 0 }}>
              {o.chain.ok ? `${o.chain.count} events; hash chain verified.` : `Hash chain broken at event ${o.chain.brokenAt}. Investigate before relying on the log.`}
            </p>
            {ctx.perms.has("audit.export") ? <a className="btn sm" href="/api/export/audit"><Download aria-hidden="true" />Export CSV</a> : <span className="muted">Export is a separate permission.</span>}
          </div>
          <div className="card card-pad stack-12">
            <div className="spread"><h2 style={{ margin: 0 }}>Background jobs</h2>
              <form action={processQueueAction}><input type="hidden" name="back" value={back} /><button className="btn sm" type="submit"><Play aria-hidden="true" />Run queued jobs</button></form></div>
            <table className="data">
              <thead><tr><th>Job</th><th>Status</th><th>Attempts</th><th>Created</th></tr></thead>
              <tbody>{o.jobs.map((j) => <tr key={j.id}><td className="mono">{j.kind}</td><td>{j.status}{j.lastError ? <span className="sub">{j.lastError}</span> : null}</td><td className="num">{j.attempts}</td><td>{fmtDateTime(j.createdAt)}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
