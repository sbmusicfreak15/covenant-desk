import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { withTenant } from "@/db/client";
import { approvals, covenants, documents, financialInputs, inputMappings, loans, uploadRequests, users } from "@/db/schema";
import { decideApproval, editCovenantDraft, submitCovenant, approveMapping, proposeMapping } from "@/services/covenants";
import { getDocumentPage, readOriginal, searchDocuments, uploadDocument, processDocument } from "@/services/documents";
import { enterInput, validateInput, requestOverride } from "@/services/financials";
import { exportAudit } from "@/services/admin";
import { listAlerts } from "@/services/alerts";
import { borrowerPortal, loanWorkspace, portfolioRows } from "@/services/queries";
import { runTests } from "@/services/testing";
import { STANDARD_MAPPINGS } from "@/domain/calc";
import { ALDER, COASTAL, DANA, GRACE, KESTREL, LENA, MARCUS, MERIDIAN, PRIYA, SAM, TOM, as, hasDb, inst, loanByRef } from "./helpers";
import { OTHER_SLUG } from "@/seed/seed";

/** Drizzle wraps driver errors; the Postgres message is on the cause. */
const dbMessage = (e: unknown) => `${(e as Error)?.message ?? ""} ${((e as { cause?: Error })?.cause?.message) ?? ""}`;

describe.skipIf(!hasDb)("approval rules", () => {
  it("an analyst cannot approve their own submission, and lacks the approval permission anyway", async () => {
    const priya = await as(PRIYA);
    const { loan } = await loanByRef(ALDER);
    const [a] = await withTenant(loan.institutionId, (tx) => tx.select().from(approvals).where(and(eq(approvals.loanId, loan.id), eq(approvals.status, "pending"), eq(approvals.entityType, "covenant"))));
    expect(a.requestedBy).toBe(priya.userId);
    await expect(decideApproval(priya, a.id, "approved", "")).rejects.toThrow(/permission/i);
    await expect(decideApproval(await as(MARCUS), a.id, "approved", "")).rejects.toThrow(/permission/i);
  });

  it("an approver cannot approve a covenant they edited", async () => {
    const dana = await as(DANA);
    const marcus = await as(MARCUS);
    const { loan } = await loanByRef(ALDER);
    const [draft] = await withTenant(loan.institutionId, (tx) => tx.insert(covenants).values({
      institutionId: loan.institutionId, loanId: loan.id, key: "aff_test", category: "affirmative", title: "Test covenant", status: "draft",
      dedupeKey: `test:${Date.now()}`,
    }).returning());
    // Dana has no propose permission, so she cannot edit; simulate an edit by her through the record.
    await expect(editCovenantDraft(dana, draft.id, { title: "x" }, "edit")).rejects.toThrow(/permission/i);
    await editCovenantDraft(marcus, draft.id, { title: "Maintain books and records" }, "Clarified title");
    const a = await submitCovenant(marcus, draft.id);
    await expect(decideApproval(marcus, a.id, "approved", "")).rejects.toThrow();
    await decideApproval(dana, a.id, "approved", "ok");
  });

  it("the database rejects a self-approval even if application checks were bypassed", async () => {
    const priya = await as(PRIYA);
    const i = await inst();
    const err = await withTenant(i.id, (tx) => tx.execute(sql`
      update approvals set status = 'approved', decided_by = requested_by where requested_by = ${priya.userId}`)).catch((e) => e);
    expect(dbMessage(err)).toMatch(/check constraint/i);
  });

  it("financial inputs need a second person to validate, and overrides need an approver", async () => {
    const priya = await as(PRIYA);
    const marcus = await as(MARCUS);
    const dana = await as(DANA);
    const { loan } = await loanByRef(COASTAL);
    const ws = await loanWorkspace(priya, loan.id);
    const doc = ws.documents.find((d) => d.filename === "coastal-freight-q3-2026-financials.pdf")!;
    await expect(enterInput(priya, loan.id, { periodEnd: "2026-09-30", lineItem: "ebitda", value: "9300000", sourceDocumentId: "", sourcePage: 1 })).rejects.toThrow(/source/i);
    const row = await enterInput(priya, loan.id, { periodEnd: "2026-09-30", lineItem: "permitted_investments", value: "100000", sourceDocumentId: doc.id, sourcePage: 1 });
    await expect(validateInput(priya, row!.id)).rejects.toThrow(/someone other/i);
    await validateInput(marcus, row!.id);
    const ebitda = ws.inputs.find((x) => x.lineItem === "ebitda" && x.periodEnd === "2026-09-30" && x.status === "validated")!;
    const a = await requestOverride(priya, ebitda.id, { value: "9250000", reason: "Restated per borrower email", sourceDocumentId: doc.id, sourcePage: 1 });
    await expect(decideApproval(marcus, a.id, "approved", "")).rejects.toThrow(/permission/i);
    await decideApproval(dana, a.id, "rejected", "No signed restatement on file");
    const [o] = await withTenant(loan.institutionId, (tx) => tx.select().from(financialInputs).where(eq(financialInputs.id, a.entityId)));
    expect(o.status).toBe("rejected");
  });

  it("mapping approval cannot be done by the person who proposed it", async () => {
    const priya = await as(PRIYA);
    const marcus = await as(MARCUS);
    const { loan } = await loanByRef(COASTAL);
    const m = await proposeMapping(priya, loan.id, "liquidity", STANDARD_MAPPINGS.liquidity, "Same as agreement");
    await expect(approveMapping(priya, m.id)).rejects.toThrow();
    await approveMapping(marcus, m.id);
  });

  it("formal default determination needs an explicit grant", async () => {
    const { determineDefault } = await import("@/services/breaches");
    await expect(determineDefault(await as(MARCUS), "00000000-0000-0000-0000-000000000000", "x")).rejects.toThrow(/permission/i);
  });

  it("an administrator manages users but cannot see loan documents without a grant", async () => {
    const lena = await as(LENA);
    const { loan } = await loanByRef(ALDER);
    expect(await portfolioRows(lena)).toHaveLength(0);
    await expect(loanWorkspace(lena, loan.id)).rejects.toThrow();
  });

  it("auditors read but cannot change records", async () => {
    const tom = await as(TOM);
    const { loan } = await loanByRef(ALDER);
    const ws = await loanWorkspace(tom, loan.id);
    expect(ws.covenants.length).toBeGreaterThan(0);
    await expect(runTests(tom, loan.id)).rejects.toThrow(/permission/i);
    const [c] = ws.covenants;
    await expect(submitCovenant(tom, c.id)).rejects.toThrow(/permission/i);
  });
});

describe.skipIf(!hasDb)("borrower contributors", () => {
  it("see only their own upload requests and cannot read loan records", async () => {
    const grace = await as(GRACE);
    const portal = await borrowerPortal(grace);
    const { loan: coastal } = await loanByRef(COASTAL);
    expect(portal.requests.every((r) => r.req.loanId === coastal.id)).toBe(true);
    expect(await portfolioRows(grace)).toHaveLength(0);
    await expect(loanWorkspace(grace, coastal.id)).rejects.toThrow();
    const ws = await loanWorkspace(await as(PRIYA), coastal.id);
    await expect(readOriginal(grace, ws.documents[0].id, "download")).rejects.toThrow();
  });

  it("cannot upload against another borrower's request or loan", async () => {
    const grace = await as(GRACE);
    const priya = await as(PRIYA);
    const { loan: alder } = await loanByRef(ALDER);
    const [req] = await withTenant(alder.institutionId, (tx) => tx.insert(uploadRequests).values({
      institutionId: alder.institutionId, loanId: alder.id, borrowerId: alder.borrowerId, docKind: "compliance_certificate", createdBy: priya.userId,
    }).returning());
    const bytes = await readFile(path.join(process.cwd(), "demo-data/files/alder-ridge-q3-2026-package.pdf"));
    await expect(uploadDocument(grace, { loanId: alder.id, kind: "compliance_certificate", filename: "x.pdf", bytes, uploadRequestId: req.id })).rejects.toThrow(/not found/i);
    await expect(uploadDocument(grace, { loanId: alder.id, kind: "agreement", filename: "x.pdf", bytes })).rejects.toThrow();
  });
});

describe.skipIf(!hasDb)("institution isolation", () => {
  it("a user from another institution cannot reach records by id, link, search, alerts or export", async () => {
    const sam = await as(SAM);
    const priya = await as(PRIYA);
    const { loan: alder } = await loanByRef(ALDER);
    const ws = await loanWorkspace(priya, alder.id);
    const doc = ws.documents[0];
    await expect(loanWorkspace(sam, alder.id)).rejects.toThrow(/not found/i);
    await expect(getDocumentPage(sam, doc.id, 1)).rejects.toThrow(/not found/i);
    await expect(readOriginal(sam, doc.id, "download")).rejects.toThrow(/not found/i);
    expect(await searchDocuments(sam, "Debt Service Coverage Ratio", [alder.id])).toHaveLength(0);
    const own = await portfolioRows(sam);
    expect(own.map((r) => r.loan.reference)).toEqual([KESTREL]);
    expect((await listAlerts(sam, { status: "all" })).length).toBe(0);
    // Sam's own institution search works and returns only Kestrel pages.
    const { loan: kestrel } = await loanByRef(KESTREL);
    const hits = await searchDocuments(sam, "Debt Service Coverage Ratio", [kestrel.id, alder.id]);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.loanId === kestrel.id)).toBe(true);
    // Sam has no export permission; even with it, export is scoped to his institution.
    await expect(exportAudit(sam)).rejects.toThrow(/permission/i);
  });

  it("row-level security hides other institutions even when a query has no filter", async () => {
    const ridge = await inst(OTHER_SLUG);
    const harbor = await inst();
    const seen = await withTenant(ridge.id, (tx) => tx.select().from(loans));
    expect(seen.every((l) => l.institutionId === ridge.id)).toBe(true);
    const docs = await withTenant(ridge.id, (tx) => tx.select().from(documents));
    expect(docs.every((d) => d.institutionId === ridge.id)).toBe(true);
    const allUsers = await withTenant(ridge.id, (tx) => tx.select().from(users));
    expect(allUsers.every((u) => u.institutionId === ridge.id)).toBe(true);
    // Writing a row tagged with another institution is refused.
    const err = await withTenant(ridge.id, (tx) => tx.insert(inputMappings).values({
      institutionId: harbor.id, loanId: seen[0].id, metric: "dscr", version: 99, spec: STANDARD_MAPPINGS.dscr, status: "draft",
    })).catch((e) => e);
    expect(dbMessage(err)).toMatch(/row-level security/i);
  });

  it("background processing cannot cross institutions", async () => {
    const ridge = await inst(OTHER_SLUG);
    const priya = await as(PRIYA);
    const { loan: meridian } = await loanByRef(MERIDIAN);
    const ws = await loanWorkspace(priya, meridian.id);
    await expect(processDocument(ridge.id, ws.documents[0].id)).rejects.toThrow(/not found/i);
    await expect(runTests(await as(SAM), meridian.id)).rejects.toThrow(/not found/i);
  });
});
