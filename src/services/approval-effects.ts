import { and, eq, ne } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { approvals, breachRecords, covenantTests, covenants, financialInputs, waivers } from "@/db/schema";
import type { Ctx } from "@/auth/context";
import { NotFoundError, SelfApprovalError, ValidationError } from "@/auth/errors";
import { addDays } from "@/domain/periods";
import { activateCovenant } from "./covenants";
import { runTestsInTx } from "./testing";

type Approval = typeof approvals.$inferSelect;

export async function applyApprovalDecision(tx: Tx, ctx: Ctx, a: Approval, decision: "approved" | "rejected", extra: { noticeDate?: string | null }) {
  const ok = decision === "approved";
  switch (a.entityType) {
    case "covenant": {
      if (ok) await activateCovenant(tx, ctx, a.entityId);
      else await tx.update(covenants).set({ status: "rejected" }).where(eq(covenants.id, a.entityId));
      break;
    }
    case "waiver": {
      const [w] = await tx.select().from(waivers).where(eq(waivers.id, a.entityId));
      if (!w) throw new NotFoundError();
      if (w.submittedBy === ctx.userId) throw new SelfApprovalError();
      await tx.update(waivers).set(ok ? { status: "active", approvedBy: ctx.userId, approvedAt: new Date() } : { status: "rejected" })
        .where(eq(waivers.id, a.entityId));
      break;
    }
    case "override": {
      const [inp] = await tx.select().from(financialInputs).where(eq(financialInputs.id, a.entityId));
      if (!inp) throw new NotFoundError();
      if (inp.enteredBy === ctx.userId) throw new SelfApprovalError();
      if (ok) {
        await tx.update(financialInputs).set({ status: "superseded" }).where(and(
          eq(financialInputs.loanId, inp.loanId), eq(financialInputs.periodEnd, inp.periodEnd), eq(financialInputs.lineItem, inp.lineItem),
          eq(financialInputs.status, "validated"), ne(financialInputs.id, inp.id),
        ));
        await tx.update(financialInputs).set({ status: "validated", validatedBy: ctx.userId, validatedAt: new Date() }).where(eq(financialInputs.id, inp.id));
      } else {
        await tx.update(financialInputs).set({ status: "rejected" }).where(eq(financialInputs.id, inp.id));
      }
      break;
    }
    case "breach": {
      const [b] = await tx.select().from(breachRecords).where(eq(breachRecords.id, a.entityId));
      if (!b) throw new NotFoundError();
      if (b.proposedBy === ctx.userId) throw new SelfApprovalError();
      if (ok) {
        const notice = extra.noticeDate ?? null;
        if (notice && !/^\d{4}-\d{2}-\d{2}$/.test(notice)) throw new ValidationError("Notice date must be YYYY-MM-DD");
        const [t] = await tx.select().from(covenantTests).where(eq(covenantTests.id, b.covenantTestId));
        const [cov] = t ? await tx.select().from(covenants).where(eq(covenants.id, t.covenantId)) : [];
        const cure = notice && cov?.curePeriodDays != null ? addDays(notice, cov.curePeriodDays) : null;
        await tx.update(breachRecords).set({ status: "confirmed", confirmedBy: ctx.userId, confirmedAt: new Date(), noticeDate: notice, cureDeadline: cure })
          .where(eq(breachRecords.id, b.id));
      } else {
        await tx.update(breachRecords).set({ status: "not_a_breach", confirmedBy: ctx.userId, confirmedAt: new Date() }).where(eq(breachRecords.id, b.id));
      }
      break;
    }
    case "mapping":
      throw new ValidationError("Mappings are approved from the loan workspace");
  }
  if (a.loanId && ["covenant", "waiver", "override"].includes(a.entityType) && ok) {
    await runTestsInTx(tx, { system: false, ctx }, a.loanId);
  }
}
