import { and, eq } from "drizzle-orm";
import { withTenant } from "@/db/client";
import { approvals, breachRecords, covenantTests, covenants } from "@/db/schema";
import { quarterLabel } from "@/domain/periods";
import { assertLoanAccess, assertPerm, type Ctx } from "@/auth/context";
import { NotFoundError, SelfApprovalError, ValidationError } from "@/auth/errors";
import { audit } from "./audit";
import { runTestsInTx } from "./testing";

/** Analyst proposes that a Potential Breach be confirmed. A Credit Approver confirms it. */
export async function proposeBreach(ctx: Ctx, testId: string, note: string) {
  assertPerm(ctx, "breach.propose");
  return withTenant(ctx.institutionId, async (tx) => {
    const [t] = await tx.select().from(covenantTests).where(eq(covenantTests.id, testId));
    if (!t) throw new NotFoundError();
    await assertLoanAccess(tx, ctx, t.loanId, "breach.propose");
    if (t.status !== "potential_breach") throw new ValidationError("Only a Potential Breach can be proposed for confirmation");
    const [cov] = await tx.select({ title: covenants.title }).from(covenants).where(eq(covenants.id, t.covenantId));
    const [b] = await tx.insert(breachRecords).values({
      institutionId: ctx.institutionId, loanId: t.loanId, covenantTestId: t.id, covenantKey: t.covenantKey, periodEnd: t.periodEnd,
      status: "proposed", proposedBy: ctx.userId, proposalNote: note?.slice(0, 1000) || null,
    }).onConflictDoNothing().returning();
    if (!b) throw new ValidationError("A breach record already exists for this covenant and period");
    const [a] = await tx.insert(approvals).values({
      institutionId: ctx.institutionId, loanId: t.loanId, entityType: "breach", entityId: b.id,
      summary: `Confirm breach of ${cov?.title ?? t.covenantKey}, ${quarterLabel(t.periodEnd)}`, requestedBy: ctx.userId, reason: note || null,
    }).returning();
    await audit(tx, ctx, { action: "breach.proposed", entityType: "breach", entityId: b.id, loanId: t.loanId, reason: note, metadata: { approval: a.id, test: t.id } });
    return b;
  });
}

/** Formal default determination: only users explicitly granted default.determine. */
export async function determineDefault(ctx: Ctx, breachId: string, note: string) {
  assertPerm(ctx, "default.determine");
  if (!note?.trim()) throw new ValidationError("Record the basis for the determination");
  return withTenant(ctx.institutionId, async (tx) => {
    const [b] = await tx.select().from(breachRecords).where(eq(breachRecords.id, breachId));
    if (!b) throw new NotFoundError();
    await assertLoanAccess(tx, ctx, b.loanId, "default.determine");
    if (b.status !== "confirmed") throw new ValidationError("Only a confirmed breach can be determined an Event of Default");
    if (b.proposedBy === ctx.userId) throw new SelfApprovalError();
    await tx.update(breachRecords).set({ defaultStatus: "event_of_default", defaultDeterminedBy: ctx.userId, defaultDeterminedAt: new Date() })
      .where(eq(breachRecords.id, breachId));
    await audit(tx, ctx, { action: "breach.default_determined", entityType: "breach", entityId: breachId, loanId: b.loanId, reason: note });
  });
}

/** Approver records a cure or resolution; the test result then reads Resolved. */
export async function resolveBreach(ctx: Ctx, breachId: string, outcome: "cured" | "resolved", note: string) {
  assertPerm(ctx, "breach.confirm");
  if (!note?.trim()) throw new ValidationError("Describe how the breach was cured or resolved");
  return withTenant(ctx.institutionId, async (tx) => {
    const [b] = await tx.select().from(breachRecords).where(eq(breachRecords.id, breachId));
    if (!b) throw new NotFoundError();
    await assertLoanAccess(tx, ctx, b.loanId, "breach.confirm");
    if (b.status !== "confirmed") throw new ValidationError("Only a confirmed breach can be resolved");
    await tx.update(breachRecords).set({ status: outcome, resolutionNote: note.slice(0, 1000) }).where(eq(breachRecords.id, breachId));
    await tx.update(covenantTests).set({ status: "resolved" }).where(and(eq(covenantTests.id, b.covenantTestId)));
    await audit(tx, ctx, { action: `breach.${outcome}`, entityType: "breach", entityId: breachId, loanId: b.loanId, reason: note });
    await runTestsInTx(tx, { system: false, ctx }, b.loanId);
  });
}
