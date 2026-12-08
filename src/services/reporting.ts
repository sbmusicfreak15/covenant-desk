import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { covenants, documents, extractionRuns, loans, reportingObligations, waivers } from "@/db/schema";
import { addDays, quarterEndsBetween, todayISO, yearEndsBetween } from "@/domain/periods";
import type { ExtractionResult } from "./extraction/types";

export function asOfDate(): string {
  return process.env.APP_AS_OF ?? todayISO();
}

/** Rebuilds the reporting calendar for a loan from its active reporting covenants and the
 * documents received. Idempotent: one row per (loan, covenant, period). */
export async function refreshReportingObligations(tx: Tx, loanId: string, asOf = asOfDate()) {
  const [loan] = await tx.select().from(loans).where(eq(loans.id, loanId));
  if (!loan) return;
  const rpt = await tx.select().from(covenants).where(and(
    eq(covenants.loanId, loanId), eq(covenants.category, "reporting"), eq(covenants.status, "active"),
  ));
  const docs = await tx.select().from(documents).where(and(eq(documents.loanId, loanId), eq(documents.status, "processed")));
  const runs = docs.length
    ? await tx.select({ documentId: extractionRuns.documentId, output: extractionRuns.output }).from(extractionRuns)
      .where(inArray(extractionRuns.documentId, docs.map((d) => d.id)))
    : [];
  const certPage = new Map(runs.map((r) => [r.documentId, (r.output as ExtractionResult)?.financials?.certificatePage ?? null]));
  const activeWaivers = await tx.select().from(waivers).where(and(eq(waivers.loanId, loanId), eq(waivers.status, "active")));

  for (const c of rpt) {
    if (!c.deadlineDays) continue;
    const periods = c.frequency === "annual"
      ? yearEndsBetween(addDays(loan.monitoringStart, -400), addDays(asOf, 92))
      : quarterEndsBetween(addDays(loan.monitoringStart, -120), addDays(asOf, 92));
    for (const period of periods) {
      const due = addDays(period, c.deadlineDays);
      if (due < loan.monitoringStart) continue;
      const received = docs.find((d) => {
        if (d.periodEnd !== period) return false;
        if (c.key === "rpt_compliance_certificate") return d.kind === "compliance_certificate" || (d.kind === "reporting_package" && certPage.get(d.id) != null);
        if (c.key === "rpt_annual_fs") return d.kind === "financial_statements" && period.endsWith("12-31") && /annual|audited/i.test(d.title);
        return d.kind === "reporting_package" || d.kind === "financial_statements";
      });
      const waived = activeWaivers.some((w) => w.covenantKey === c.key && w.waivedPeriods.includes(period));
      const status = received ? "received" : waived ? "waived" : asOf > due ? "overdue" : "pending";
      await tx.insert(reportingObligations).values({
        institutionId: loan.institutionId, loanId, covenantKey: c.key, title: c.title, periodEnd: period, dueDate: due, status,
        receivedDocumentId: received?.id ?? null, receivedAt: received?.uploadedAt ?? null,
      }).onConflictDoUpdate({
        target: [reportingObligations.loanId, reportingObligations.covenantKey, reportingObligations.periodEnd],
        set: { status, dueDate: due, title: c.title, receivedDocumentId: received?.id ?? null, receivedAt: received?.uploadedAt ?? null },
      });
    }
  }
  // Obligations of covenants that are no longer active are removed from the calendar.
  const activeKeys = rpt.map((c) => c.key);
  await tx.delete(reportingObligations).where(and(
    eq(reportingObligations.loanId, loanId),
    activeKeys.length ? sql`${reportingObligations.covenantKey} not in (${sql.join(activeKeys.map((k) => sql`${k}`), sql`, `)})` : sql`true`,
  ));
}
