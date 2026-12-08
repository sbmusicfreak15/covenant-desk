import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { withTenant } from "@/db/client";
import { alerts, approvals, breachRecords, covenantTests, covenants, financialInputs, reportingObligations, waivers } from "@/db/schema";
import { portfolioRows, loanWorkspace } from "@/services/queries";
import { reproduceTest, runTests } from "@/services/testing";
import { decideApproval } from "@/services/covenants";
import { exportAudit } from "@/services/admin";
import { verifyAuditChain } from "@/services/audit";
import { importCsv, validateInput } from "@/services/financials";
import { uploadDocument, processDocument } from "@/services/documents";
import { ALDER, COASTAL, DANA, GRACE, MARCUS, MERIDIAN, PRIYA, TOM, as, hasDb, inst, loanByRef } from "./helpers";

describe.skipIf(!hasDb)("seeded scenarios", () => {
  it("portfolio shows one compliant loan, one with a breach and overdue reporting, one amended", async () => {
    const rows = await portfolioRows(await as(PRIYA));
    const by = Object.fromEntries(rows.map((r) => [r.loan.reference, r]));
    expect(Object.keys(by).sort()).toEqual([COASTAL, ALDER, MERIDIAN].sort());
    expect(by[ALDER].status).toBe("compliant");
    expect(by[COASTAL].status).toBe("potential_breach");
    expect(by[COASTAL].overdue).toBe(1);
    expect(by[ALDER].openAlerts).toBe(1); // three related public items grouped into one
  });

  it("Coastal: 1.10x DSCR vs 1.25x minimum is a potential breach with calculation and source citations", async () => {
    const priya = await as(PRIYA);
    const { loan } = await loanByRef(COASTAL);
    const ws = await loanWorkspace(priya, loan.id);
    const t = ws.tests.find((x) => x.covenantKey === "dscr_min" && x.periodEnd === "2026-09-30" && x.isCurrent)!;
    expect(t.status).toBe("potential_breach");
    expect(t.result).toBe("1.10000000");
    expect(t.threshold).toBe("1.250000");
    expect(t.headroom).toBe("-0.15000000");
    expect(t.formula).toContain("EBITDA");
    const q3doc = ws.documents.find((d) => d.filename === "coastal-freight-q3-2026-financials.pdf")!;
    expect(t.inputs.every((i) => i.sourceDocumentId === q3doc.id && i.sourcePage === 1)).toBe(true);
    const cov = ws.covenants.find((c) => c.id === t.covenantId)!;
    expect(cov.citations.threshold.quote).toContain("not less than 1.25 to 1.00");
    expect(cov.clauseRef).toBe("Section 7.1(a)");
    const rep = await reproduceTest(priya, t.id);
    expect(rep?.matches).toBe(true);
  });

  it("Coastal: the Q3 compliance certificate is overdue and requested from the borrower", async () => {
    const { loan } = await loanByRef(COASTAL);
    const i = await inst();
    const obs = await withTenant(i.id, (tx) => tx.select().from(reportingObligations).where(eq(reportingObligations.loanId, loan.id)));
    const cert = obs.find((o) => o.covenantKey === "rpt_compliance_certificate" && o.periodEnd === "2026-09-30")!;
    expect(cert.status).toBe("overdue");
    expect(cert.dueDate).toBe("2026-11-14");
    const fs = obs.find((o) => o.covenantKey === "rpt_quarterly_fs" && o.periodEnd === "2026-09-30")!;
    expect(fs.status).toBe("received");
  });

  it("Coastal: an approver confirms the breach with notice and cure dates; the analyst could not", async () => {
    const { loan } = await loanByRef(COASTAL);
    const i = await inst();
    const [a] = await withTenant(i.id, (tx) => tx.select().from(approvals).where(and(eq(approvals.loanId, loan.id), eq(approvals.entityType, "breach"), eq(approvals.status, "pending"))));
    expect(a).toBeTruthy();
    await expect(decideApproval(await as(PRIYA), a.id, "approved", "self")).rejects.toThrow();
    await decideApproval(await as(DANA), a.id, "approved", "Confirmed against Q3 statements", { noticeDate: "2026-12-01" });
    const [b] = await withTenant(i.id, (tx) => tx.select().from(breachRecords).where(eq(breachRecords.id, a.entityId)));
    expect(b.status).toBe("confirmed");
    expect(b.noticeDate).toBe("2026-12-01");
    expect(b.cureDeadline).toBe("2026-12-31");
    expect(b.defaultStatus).toBe("none");
  });

  it("Meridian: amendment and waiver take effect on the right dates and earlier results stay reproducible", async () => {
    const marcus = await as(MARCUS);
    const { loan } = await loanByRef(MERIDIAN);
    const ws = await loanWorkspace(marcus, loan.id);
    const lev = ws.covenants.filter((c) => c.key === "leverage_max").sort((a, b) => a.version - b.version);
    expect(lev.map((c) => [c.version, c.status, c.threshold, c.effectiveFrom, c.effectiveTo])).toEqual([
      [1, "superseded", "4.000000", "2025-01-20", "2026-06-30"],
      [2, "active", "4.500000", "2026-07-01", null],
    ]);
    expect(lev[1].originalExtraction).toBeTruthy();
    const cur = (p: string, k: string) => ws.tests.find((t) => t.periodEnd === p && t.covenantKey === k && t.isCurrent)!;
    expect(cur("2026-03-31", "leverage_max").covenantId).toBe(lev[0].id);
    expect(cur("2026-06-30", "leverage_max").covenantId).toBe(lev[0].id);
    expect(cur("2026-09-30", "leverage_max").covenantId).toBe(lev[1].id);
    expect(cur("2026-09-30", "leverage_max").status).toBe("approaching");
    // The Q3 result computed before the amendment was approved is kept, no longer current.
    const old = ws.tests.find((t) => t.periodEnd === "2026-09-30" && t.covenantKey === "leverage_max" && !t.isCurrent)!;
    expect(old.status).toBe("potential_breach");
    expect((await reproduceTest(marcus, old.id))?.matches).toBe(true);
    // Waiver covers Q2 liquidity only.
    expect(cur("2026-06-30", "liquidity_min").status).toBe("waived");
    expect(cur("2026-06-30", "liquidity_min").rawStatus).toBe("potential_breach");
    expect(cur("2026-09-30", "liquidity_min").status).toBe("compliant");
    const [w] = await withTenant(loan.institutionId, (tx) => tx.select().from(waivers).where(eq(waivers.loanId, loan.id)));
    expect(w.expiresOn).toBe("2026-09-30");
    expect(w.status).toBe("active");
  });

  it("Alder: a public filing creates a risk signal and does not change covenant status", async () => {
    const priya = await as(PRIYA);
    const { loan } = await loanByRef(ALDER);
    const ws = await loanWorkspace(priya, loan.id);
    expect(ws.summary.status).toBe("compliant");
    const filing = ws.alerts.find((a) => a.source === "edgar")!;
    expect(filing.signalType).toBe("risk_signal");
    expect(filing.isSample).toBe(true);
    expect(filing.matchNeedsReview).toBe(true); // borrower is a subsidiary of the issuer
    expect(filing.relatedCount).toBe(2);
    expect(filing.reason).toContain("covenant status is unchanged");
  });

  it("borrower upload: receipt, screening, fulfilment of the request", async () => {
    const grace = await as(GRACE);
    const { loan } = await loanByRef(COASTAL);
    const { borrowerPortal } = await import("@/services/queries");
    const portal = await borrowerPortal(grace);
    const req = portal.requests.find((r) => r.req.status === "open")!;
    const bytes = await readFile(path.join(process.cwd(), "demo-data/files/coastal-freight-q3-2026-compliance-certificate.pdf"));
    const { document } = await uploadDocument(grace, { loanId: loan.id, kind: "other", filename: "q3-cert.pdf", bytes, uploadRequestId: req.req.id });
    expect(document.kind).toBe("compliance_certificate");
    expect(document.status).toBe("quarantined");
    await processDocument(loan.institutionId, document.id);
    const after = await borrowerPortal(grace);
    expect(after.receipts.find((r) => r.id === document.id)?.status).toBe("processed");
    expect(after.requests.find((r) => r.req.id === req.req.id)?.req.status).toBe("fulfilled");
    const obs = await withTenant(loan.institutionId, (tx) => tx.select().from(reportingObligations).where(and(
      eq(reportingObligations.loanId, loan.id), eq(reportingObligations.covenantKey, "rpt_compliance_certificate"), eq(reportingObligations.periodEnd, "2026-09-30"))));
    expect(obs[0].status).toBe("received");
  });

  it("audit export is permission-controlled and the hash chain verifies", async () => {
    await expect(exportAudit(await as(PRIYA))).rejects.toThrow();
    const rows = await exportAudit(await as(TOM));
    expect(rows.length).toBeGreaterThan(50);
    expect(rows.some((r) => r.action === "approval.approved")).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/9200000|not less than 1\.25/); // no document text or figures in audit metadata
    const i = await inst();
    const chain = await withTenant(i.id, (tx) => verifyAuditChain(tx, i.id));
    expect(chain.ok).toBe(true);
  });

  it("audit history is append-only", async () => {
    const i = await inst();
    await expect(withTenant(i.id, (tx) => tx.execute(sql`update audit_events set reason = 'x'`))).rejects.toThrow();
  });

  it("covenant rows remain linked to approvals and extraction", async () => {
    const i = await inst();
    const active = await withTenant(i.id, (tx) => tx.select().from(covenants).where(eq(covenants.status, "active")));
    expect(active.every((c) => c.approvedBy && c.submittedBy && c.approvedBy !== c.submittedBy)).toBe(true);
    const t = await withTenant(i.id, (tx) => tx.select().from(covenantTests));
    expect(t.length).toBeGreaterThan(10);
    void alerts;
  });
  it("(runs last: moves the as-of date) missing financial inputs produce Insufficient Evidence", async () => {
    const priya = await as(PRIYA);
    const marcus = await as(MARCUS);
    const { loan } = await loanByRef(ALDER);
    // Q2 package values imported for Q4 except cash interest, via CSV with source references.
    const csv = [
      "period_end,line_item,value,source_document,source_page",
      "2026-12-31,ebitda,6300000,alder-ridge-q3-2026-package.pdf,1",
      "2026-12-31,unfinanced_capex,600000,alder-ridge-q3-2026-package.pdf,1",
      "2026-12-31,cash_taxes,400000,alder-ridge-q3-2026-package.pdf,1",
      "2026-12-31,scheduled_principal,2100000,alder-ridge-q3-2026-package.pdf,1",
      "2026-12-31,bogus_item,1,alder-ridge-q3-2026-package.pdf,1",
      "2026-12-31,funded_debt,15000000,not-on-this-loan.pdf,1",
    ].join("\n");
    const r = await importCsv(priya, loan.id, csv);
    expect(r.accepted).toBe(4);
    expect(r.rejected).toHaveLength(2);
    const pending = await withTenant(loan.institutionId, (tx) => tx.select().from(financialInputs).where(and(eq(financialInputs.loanId, loan.id), eq(financialInputs.periodEnd, "2026-12-31"))));
    for (const p of pending) await validateInput(marcus, p.id);
    const results = await runTests(priya, loan.id, "2027-03-01");
    const q4 = results.find((t) => t.periodEnd === "2026-12-31" && t.covenantKey === "dscr_min")!;
    expect(q4.status).toBe("insufficient_evidence");
    expect(q4.explanation).toContain("Cash interest");
  });

});
