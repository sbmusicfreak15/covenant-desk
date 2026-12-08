import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { withTenant } from "@/db/client";
import {
  alerts, approvals, borrowers, breachRecords, covenantTests, covenants, documents, financialInputs, inputMappings, loans,
  reportingObligations, uploadRequests, users, waivers, auditEvents, extractionRuns,
} from "@/db/schema";
import { accessibleLoanIds, assertLoanAccess, assertPerm, type Ctx } from "@/auth/context";
import { NotFoundError } from "@/auth/errors";
import { loanStatusSummary } from "./testing";

// pg does not allow concurrent queries on one client (a transaction). Drizzle queries are lazy
// thenables, so awaiting them one at a time runs them in order.
async function sequential<T extends readonly unknown[]>(queries: { [K in keyof T]: PromiseLike<T[K]> }): Promise<T> {
  const out: unknown[] = [];
  for (const q of queries as readonly PromiseLike<unknown>[]) out.push(await q);
  return out as unknown as T;
}

export async function portfolioRows(ctx: Ctx) {
  return withTenant(ctx.institutionId, async (tx) => {
    const ids = await accessibleLoanIds(tx, ctx);
    if (!ids.length) return [];
    const rows = await tx.select({ loan: loans, borrower: borrowers, analyst: users.name })
      .from(loans).innerJoin(borrowers, eq(borrowers.id, loans.borrowerId)).leftJoin(users, eq(users.id, loans.primaryAnalystId))
      .where(inArray(loans.id, ids)).orderBy(borrowers.name);
    const summary = await loanStatusSummary(tx, ids);
    const openAlerts = await tx.select({ loanId: alerts.loanId, status: alerts.status, relatedCount: alerts.relatedCount, groupKey: alerts.groupKey })
      .from(alerts).where(and(inArray(alerts.loanId, ids), inArray(alerts.status, ["open", "assigned", "escalated"])));
    return rows.map((r) => {
      const s = summary.get(r.loan.id)!;
      const groups = new Set(openAlerts.filter((a) => a.loanId === r.loan.id).map((a) => a.groupKey));
      return { ...r, status: s.status, nextDue: s.nextDue, overdue: s.overdue, latest: s.latest, openAlerts: groups.size };
    });
  });
}

export async function loanWorkspace(ctx: Ctx, loanId: string) {
  return withTenant(ctx.institutionId, async (tx) => {
    await assertLoanAccess(tx, ctx, loanId);
    const [row] = await tx.select({ loan: loans, borrower: borrowers }).from(loans)
      .innerJoin(borrowers, eq(borrowers.id, loans.borrowerId)).where(eq(loans.id, loanId));
    if (!row) throw new NotFoundError("Loan not found");
    const covs = await tx.select().from(covenants).where(eq(covenants.loanId, loanId)).orderBy(covenants.category, covenants.key, covenants.version);
    const tests = await tx.select().from(covenantTests).where(eq(covenantTests.loanId, loanId)).orderBy(desc(covenantTests.periodEnd), desc(covenantTests.computedAt));
    const obligations = await tx.select().from(reportingObligations).where(eq(reportingObligations.loanId, loanId)).orderBy(desc(reportingObligations.dueDate));
    const docs = await tx.select().from(documents).where(eq(documents.loanId, loanId)).orderBy(desc(documents.uploadedAt));
    const inputs = await tx.select().from(financialInputs).where(eq(financialInputs.loanId, loanId)).orderBy(desc(financialInputs.periodEnd), financialInputs.lineItem);
    const maps = await tx.select().from(inputMappings).where(eq(inputMappings.loanId, loanId)).orderBy(inputMappings.metric, desc(inputMappings.version));
    const ws = await tx.select().from(waivers).where(eq(waivers.loanId, loanId)).orderBy(desc(waivers.createdAt));
    const pend = await tx.select().from(approvals).where(and(eq(approvals.loanId, loanId), eq(approvals.status, "pending")));
    const breaches = await tx.select().from(breachRecords).where(eq(breachRecords.loanId, loanId));
    const loanAlerts = await tx.select().from(alerts).where(eq(alerts.loanId, loanId)).orderBy(desc(alerts.publishedAt));
    const people = await tx.select({ id: users.id, name: users.name, role: users.role }).from(users);
    const history = await (ctx.perms.has("audit.read") || ctx.perms.has("loan.read")
        ? tx.select().from(auditEvents).where(eq(auditEvents.loanId, loanId)).orderBy(desc(auditEvents.id)).limit(200)
        : Promise.resolve([]));
    const requests = await tx.select().from(uploadRequests).where(eq(uploadRequests.loanId, loanId)).orderBy(desc(uploadRequests.createdAt));
    const runs = await tx.select({ id: extractionRuns.id, documentId: extractionRuns.documentId, extractor: extractionRuns.extractor, warnings: extractionRuns.warnings, createdAt: extractionRuns.createdAt })
        .from(extractionRuns).innerJoin(documents, eq(documents.id, extractionRuns.documentId)).where(eq(documents.loanId, loanId));
    const [analyst] = row.loan.primaryAnalystId ? people.filter((p) => p.id === row.loan.primaryAnalystId) : [];
    const summary = (await loanStatusSummary(tx, [loanId])).get(loanId)!;
    return {
      ...row, analyst, covenants: covs, tests, obligations, documents: docs, inputs, mappings: maps, waivers: ws, pendingApprovals: pend,
      breaches, alerts: loanAlerts, people, history, uploadRequests: requests, extractionRuns: runs, summary,
    };
  });
}

export async function reviewQueue(ctx: Ctx) {
  return withTenant(ctx.institutionId, async (tx) => {
    const ids = await accessibleLoanIds(tx, ctx);
    if (!ids.length) return { approvals: [], drafts: [], mappings: [], inputs: [], waivers: [], overdue: [], loans: new Map<string, string>() };
    const loanNames = new Map((await tx.select({ id: loans.id, ref: loans.reference, name: borrowers.name }).from(loans)
      .innerJoin(borrowers, eq(borrowers.id, loans.borrowerId)).where(inArray(loans.id, ids))).map((l) => [l.id, `${l.name} · ${l.ref}`]));
    const [ap, drafts, maps, inputs, ws, overdue, people] = await sequential([
      tx.select().from(approvals).where(and(inArray(approvals.loanId, ids), eq(approvals.status, "pending"))).orderBy(approvals.requestedAt),
      tx.select().from(covenants).where(and(inArray(covenants.loanId, ids), eq(covenants.status, "draft"))).orderBy(covenants.createdAt),
      tx.select().from(inputMappings).where(and(inArray(inputMappings.loanId, ids), eq(inputMappings.status, "draft"))),
      tx.select().from(financialInputs).where(and(inArray(financialInputs.loanId, ids), eq(financialInputs.status, "pending"))),
      tx.select().from(waivers).where(and(inArray(waivers.loanId, ids), eq(waivers.status, "draft"))),
      tx.select().from(reportingObligations).where(and(inArray(reportingObligations.loanId, ids), eq(reportingObligations.status, "overdue"))),
      tx.select({ id: users.id, name: users.name }).from(users),
    ]);
    const nameOf = new Map(people.map((p) => [p.id, p.name]));
    return { approvals: ap.map((a) => ({ ...a, requester: nameOf.get(a.requestedBy) ?? "Unknown" })), drafts, mappings: maps, inputs, waivers: ws, overdue, loans: loanNames };
  });
}

export async function borrowerPortal(ctx: Ctx) {
  assertPerm(ctx, "borrower.upload");
  if (!ctx.borrowerId) return { borrower: null, requests: [], receipts: [] };
  const borrowerId = ctx.borrowerId;
  return withTenant(ctx.institutionId, async (tx) => {
    const [b] = await tx.select({ id: borrowers.id, name: borrowers.name }).from(borrowers).where(eq(borrowers.id, borrowerId));
    const requests = await tx.select({ req: uploadRequests, ref: loans.reference }).from(uploadRequests)
      .innerJoin(loans, eq(loans.id, uploadRequests.loanId))
      .where(and(eq(uploadRequests.borrowerId, borrowerId), ne(uploadRequests.status, "cancelled"))).orderBy(desc(uploadRequests.createdAt));
    const reqIds = requests.map((r) => r.req.id);
    const receipts = reqIds.length
      ? await tx.select({
        id: documents.id, filename: documents.filename, sha256: documents.sha256, sizeBytes: documents.sizeBytes,
        uploadedAt: documents.uploadedAt, status: documents.status, uploadRequestId: documents.uploadRequestId,
      }).from(documents).where(and(inArray(documents.uploadRequestId, reqIds), eq(documents.uploadedBy, ctx.userId))).orderBy(desc(documents.uploadedAt))
      : [];
    return { borrower: b ?? null, requests, receipts };
  });
}

export type Workspace = Awaited<ReturnType<typeof loanWorkspace>>;
